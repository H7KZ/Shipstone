// Checkers that may stop a release. Every one ends in one of three ways:
//   0 clean, 1 found something (blocks, or only warns), anything else "could not run", which always blocks.
// They are other people's programs, so they never see a store token.
import { spawnSync } from 'node:child_process'
import { appendFileSync, existsSync } from 'node:fs'
import { artifactPath, inside } from './config.mjs'

// A checker gets only what it needs to run. Anything else it wants, its "env" has to name.
const PASSED = /^(PATH|PATHEXT|HOME|USER|SHELL|LANG|LC_\w+|TZ|TERM|CI|TEMP|TMP|TMPDIR|SystemRoot|SystemDrive|ComSpec|USERPROFILE|APPDATA|LOCALAPPDATA|JAVA_HOME(_\w+)?|NODE_OPTIONS|GITHUB_(ACTIONS|WORKSPACE|REPOSITORY|SHA|REF|REF_NAME|EVENT_NAME|RUN_ID)|RUNNER_(OS|ARCH|TEMP|TOOL_CACHE))$/i
// Never passed, named or not. A CREDENTIAL's value is also kept out under any other name.
const CREDENTIAL = /TOKEN|SECRET|PASSWORD|PASSWD|PASSPHRASE|CREDENTIAL|WEBHOOK|KEY($|_)|_PAT($|_)/i
const SECRET = new RegExp(`${CREDENTIAL.source}|^ACTIONS_|^INPUT_`, 'i')
export const DEFAULT_JOB = 'release checks'

/** The findings of a checker's JSON report, or undefined when this is no such report. */
const report = (text) => {
    try {
        const findings = JSON.parse(text)?.findings
        return Array.isArray(findings) && findings.every((f) => f && typeof f === 'object') ? findings : undefined
    } catch {
        return undefined
    }
}

const parsed = (text, key) => JSON.parse(text)[key]

/** A count, as a number or split up in an object of numbers; undefined for anything else. */
function count(value) {
    const parts = value && typeof value === 'object' && !Array.isArray(value) ? Object.values(value) : [value]
    return parts.length && parts.every((n) => Number.isInteger(n) && n >= 0) ? parts.reduce((a, b) => a + b, 0) : undefined
}

/** Did Configstone read a file? A report whose counts are missing or not understood does not say so. */
function readFiles(stats) {
    if (Object.values(stats ?? {}).some((value) => count(value) === undefined)) return false
    const files = ['sources', 'configs', 'languages', 'docs'].map((name) => count(stats?.[name]))
    return files.every((n) => n !== undefined) && files.some((n) => n > 0)
}

// A preset knows its checker's command line and that a real answer is JSON. A crash that happens to end with 1
// ("cannot find module", "unable to access jarfile") is therefore not taken for a finding.
export const PRESETS = {
    configstone: {
        onFail: 'block',
        commands: (ctx, check) => [{ run: [process.execPath, tool(ctx, check), ctx.root, '--json', ...(check.args ?? [])] }],
        // A report that contradicts the exit code is no answer: errors with 0, or nothing found with 1. Neither is
        // one that does not say that it read a file.
        answered: (stdout, status) => {
            const findings = report(stdout)
            return Boolean(findings) && readFiles(parsed(stdout, 'stats')) && (status === 0 ? !findings.some((f) => f.level === 'error') : findings.length > 0)
        },
        // Also what does not fail the run is shown: a warning nobody sees protects nothing.
        describe: (stdout) => report(stdout).map((f) => `${f.level} ${f.id} ${f.file}:${f.line} ${f.message}`),
    },
    jarstone: {
        // Jarstone says itself that a release should not depend on it yet.
        onFail: 'warn',
        commands: (ctx, check) => {
            const jars = ctx.config.artifacts.filter((a) => a.kind === 'plugin')
            if (!jars.length) throw new Error('there is no artifact of kind "plugin" to check')
            const java = tool(ctx, check)
            return jars.map((artifact) => {
                const jar = artifactPath(ctx.root, artifact, ctx.version)
                if (!existsSync(jar)) throw new Error(`${artifact.path.replaceAll('{version}', ctx.version)} is not built`)
                return { label: artifact.id, run: ['java', '-jar', java, jar, '--json', ...(check.args ?? [])] }
            })
        },
        // The same rule: something that breaks, or a server that was not checked, does not end with 0.
        answered: (stdout, status) => {
            const findings = report(stdout)
            return Boolean(findings) && (status === 0 ? !findings.some((f) => f.level === 'BREAKS') && !parsed(stdout, 'notChecked')?.length : findings.length > 0)
        },
        describe: (stdout) => [
            ...report(stdout).map((f) => `${f.level} ${f.check} ${f.where} on ${f.server}: ${f.what}`),
            ...(parsed(stdout, 'notChecked') ?? []).map((s) => `NOT CHECKED ${s.server}: ${s.why}`),
        ],
    },
}

function tool(ctx, check) {
    const path = inside(ctx.root, check.tool)
    if (!existsSync(path)) throw new Error(`${check.tool} does not exist`)
    return path
}

function childEnv(env, named = []) {
    // A token copied into a variable with another name is still the token.
    const secrets = Object.entries(env).filter(([name, value]) => CREDENTIAL.test(name) && value?.length >= 6).map(([, value]) => value)
    return Object.fromEntries(Object.entries({ PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, ...env })
        .filter(([name, value]) => value !== undefined && (PASSED.test(name) || named.includes(name)) && !SECRET.test(name)
            && !secrets.some((secret) => value.includes(secret))))
}

/**
 * The end of the output: enough to see why, short enough for a log. It is somebody else's text, so nothing in it
 * may reach Actions as a command, wherever in a line it stands.
 */
const tail = (text) => text.trim().split(/\r\n|[\r\n\u0085\u2028\u2029]/).slice(-40)
    .map((line) => line.replace(/[\x00-\x08\x0b-\x1f\x7f-\x9f]/g, '').replace(/::/g, ': :').replace(/##\[/g, '## [')).join('\n')

function runOne(ctx, check) {
    const name = check.name ?? check.preset
    const preset = PRESETS[check.preset]
    const onFail = check.onFail ?? preset?.onFail ?? 'block'
    let commands
    try {
        commands = preset ? preset.commands(ctx, check) : [{ run: check.run }]
    } catch (error) {
        return [{ name, state: 'could not run', detail: error.message, blocks: true }]
    }
    const env = childEnv(ctx.env, check.env)
    const dropped = (check.env ?? []).filter((n) => ctx.env[n] !== undefined && env[n] === undefined)
    if (dropped.length) ctx.log(`${name}: not passed, it is or holds a secret: ${dropped.join(', ')}`)
    return commands.map(({ label, run: [program, ...args] }) => {
        const done = spawnSync(program, args, {
            // A preset's output is read as JSON, so the checker must not add Actions annotations to it.
            cwd: ctx.root, env: { ...env, ...(preset ? { GITHUB_ACTIONS: '' } : {}) }, encoding: 'utf8', maxBuffer: 16e6,
            timeout: Math.ceil((check.minutes ?? 10) * 60_000),
        })
        const full = label ? `${name} (${label})` : name
        const output = tail(`${done.stdout ?? ''}\n${done.stderr ?? ''}`)
        // A program that never started its work ("cannot find module", a traceback) says so on stderr only. So a
        // finding needs a report on stdout: the preset's JSON, or at least one line.
        const answered = preset ? preset.answered(done.stdout ?? '', done.status) :done.status === 0 || Boolean(done.stdout?.trim())
        const listed = answered && preset?.describe ? preset.describe(done.stdout) : undefined
        if (!done.error && done.status === 0 && answered) {
            return { name: full, state: listed?.length ? 'warning' : 'passed', detail: listed?.length ? tail(listed.join('\n')) : '', blocks: false }
        }
        if (!done.error && done.status === 1 && answered) {
            if (listed) return { name: full, state: onFail === 'warn' ? 'warning' : 'failed', detail: tail(listed.join('\n')), blocks: onFail !== 'warn' }
            return { name: full, state: onFail === 'warn' ? 'warning' : 'failed', detail: output, blocks: onFail !== 'warn' }
        }
        const why = done.error?.code === 'ETIMEDOUT' ? 'took too long'
            : done.error ? done.error.message
                : done.status === null ? `stopped by ${done.signal}`
                    : !answered && done.status <= 1 ? `exit ${done.status} without the checker's report` : `exit ${done.status}`
        return { name: full, state: 'could not run', detail: `${why}\n${output}`.trim(), blocks: true }
    })
}

const oneLine = (text) => text.replace(/[\r\n]+/g, ' | ').slice(0, 300)

/** Runs every check, so one red does not hide the next, then says what happened. */
export function runReleaseChecks(ctx) {
    const checks = ctx.config.releaseChecks
    if (!checks?.length) throw new Error('"releaseChecks" is not set, there is nothing to check')
    const results = checks.flatMap((check) => runOne(ctx, check))
    const actions = Boolean(ctx.env.GITHUB_ACTIONS)
    for (const r of results) {
        ctx.log(`${r.state.toUpperCase().padEnd(13)} ${r.name}`)
        if (r.detail) {
            ctx.log(r.detail)
            if (actions) ctx.log(`::${r.blocks ? 'error' : 'warning'} title=release check::${r.name}: ${r.state}: ${oneLine(r.detail).replace(/%/g, '%25')}`)
        }
    }
    const blocked = results.filter((r) => r.blocks)
    const verdict = blocked.length
        ? `Release blocked by ${blocked.map((r) => `${r.name} (${r.state})`).join(', ')}`
        : `Release checks passed${results.some((r) => r.state === 'warning') ? ' with warnings' : ''}`
    ctx.log(verdict)
    if (ctx.env.GITHUB_STEP_SUMMARY) {
        const rows = results.map((r) => `| ${r.name.replace(/\|/g, '/')} | ${r.state} |`).join('\n')
        appendFileSync(ctx.env.GITHUB_STEP_SUMMARY, `## Release checks\n\n| check | result |\n|---|---|\n${rows}\n\n${verdict}\n`)
    }
    return { ok: !blocked.length, results, verdict }
}
