// Checkers that may stop a release. Every one ends in one of three ways:
//   0 clean, 1 found something (blocks, or only warns), anything else "could not run", which always blocks.
// They are other people's programs, so they never see a store token.
import { spawnSync } from 'node:child_process'
import { appendFileSync, existsSync } from 'node:fs'
import { artifactPath, inside } from './config.mjs'

const SECRET = /TOKEN|SECRET|PASSWORD|PASSWD|CREDENTIAL|WEBHOOK|(^|_)(API_?)?KEY($|_)|^ACTIONS_|^INPUT_|^GITHUB_(ENV|PATH|OUTPUT|STATE|STEP_SUMMARY)$/i
export const DEFAULT_JOB = 'release checks'

const json = (text) => {
    try {
        return JSON.parse(text)
    } catch {
        return undefined
    }
}

// A preset knows its checker's command line and that a real answer is JSON. A crash that happens to end with 1
// ("cannot find module", "unable to access jarfile") is therefore not taken for a finding.
export const PRESETS = {
    truestone: {
        onFail: 'block',
        commands: (ctx, check) => [{ run: [process.execPath, tool(ctx, check), ctx.root, '--json', ...(check.args ?? [])] }],
        answered: (stdout) => Array.isArray(json(stdout)?.findings),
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
        answered: (stdout) => json(stdout) !== undefined,
    },
}

function tool(ctx, check) {
    const path = inside(ctx.root, check.tool)
    if (!existsSync(path)) throw new Error(`${check.tool} does not exist`)
    return path
}

const childEnv = (env) => Object.fromEntries(Object.entries({ PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, ...env })
    .filter(([name, value]) => value !== undefined && !SECRET.test(name)))

/** The end of the output: enough to see why, short enough for a log. */
const tail = (text) => text.trim().split(/\r?\n/).slice(-40).join('\n')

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
    return commands.map(({ label, run: [program, ...args] }) => {
        const done = spawnSync(program, args, {
            // A preset's output is read as JSON, so the checker must not add Actions annotations to it.
            cwd: ctx.root, env: { ...childEnv(ctx.env), ...(preset ? { GITHUB_ACTIONS: '' } : {}) },encoding: 'utf8', maxBuffer: 16e6, timeout: (check.minutes ?? 10) * 60_000,
        })
        const full = label ? `${name} (${label})` : name
        const output = tail(`${done.stdout ?? ''}\n${done.stderr ?? ''}`)
        const answered = !preset || preset.answered(done.stdout ?? '')
        if (!done.error && done.status === 0 && answered) return { name: full, state: 'passed', detail: '', blocks: false }
        if (!done.error && done.status === 1 && answered) {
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
            // Checker output may contain "::" lines; Actions must not read them as commands.
            ctx.log(r.detail.replace(/^\s*(::|##\[)/gm, '  > $1'))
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
