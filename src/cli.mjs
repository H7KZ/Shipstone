import { appendFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { parseArgs } from 'node:util'
import { CONFIG_FILE, NAME, VERSION } from './brand.mjs'
import { check, report, reportMarkdown } from './check.mjs'
import { createContext, gameVersionsOf, loadArtifacts, workFile } from './context.mjs'
import * as github from './github.mjs'
import { pasteTexts } from './manual.mjs'
import { modrinth } from './platforms/modrinth.mjs'
import { openPullRequest, prepare, write } from './prepare.mjs'
import { plan, publish, releasedFiles, status, storesFor } from './publish.mjs'
import { runReleaseChecks } from './releasechecks.mjs'
import { sync } from './sync.mjs'
import { detect, record } from './watch.mjs'

export const HELP = `${NAME} ${VERSION} - one release for every Minecraft store

  status                      is there a release to make?
  plan                        the exact requests a release would send (writes nothing)
  checks                      run "releaseChecks"; fails when one blocks or could not run (writes nothing)
  publish [--expect SHA256SUMS] [--only a,b] [--skip a,b] [--retry store:artifact] [--fewer-versions allow] [--checks-wait MINUTES]
                              in Actions, only once "requiredChecks" are green on the commit
  verify [--wait MINUTES]     do all stores show this version with the right file?
  prepare [--write | --pr --base BRANCH]   the next release: version, changelog, pull request
  check [--out FILE]          drift between the stores and the repository (reads only)
  report --in FILE            keep one issue in step with a check result
  sync [--dry-run]            write the listing where an API allows it
  detect                      new Minecraft versions worth testing
  record --version V --result green|red --tag TAG [--paper-build N] [--run-url URL]
  manual                      ready-to-paste texts for what no API can write
  hide                        unlist this version on Modrinth and mark the GitHub release
  init                        write a starter ${CONFIG_FILE}

  --root DIR  --config FILE  --release VERSION`

const STARTER = {
    name: 'MyPlugin',
    version: { file: 'pom.xml', pattern: '<revision>([^<]+)</revision>' },
    artifacts: [{ id: 'plugin', path: 'target/MyPlugin-{version}.jar', kind: 'plugin', loaders: ['paper', 'spigot'] }],
    requiredChecks: ['test'],
    platforms: { github: {}, modrinth: { project: 'my-plugin' } },
}

const options = {
    root: { type: 'string', default: '.' }, config: { type: 'string' }, release: { type: 'string' },
    expect: { type: 'string' }, only: { type: 'string' }, skip: { type: 'string' }, retry: { type: 'string' }, 'fewer-versions': { type: 'string' },
    wait: { type: 'string', default: '0' }, write: { type: 'boolean' }, pr: { type: 'boolean' }, base: { type: 'string' },
    out: { type: 'string' }, in: { type: 'string' }, 'dry-run': { type: 'boolean' }, version: { type: 'string' },
    result: { type: 'string' }, tag: { type: 'string' }, 'paper-build': { type: 'string' }, 'run-url': { type: 'string' },
    help: { type: 'boolean' }, 'checks-wait': { type: 'string' },
}

const many = (value) => value?.split(/[,\s]+/).filter(Boolean)

async function verify(ctx, values, publishOptions) {
    const artifacts = await releasedFiles(ctx, loadArtifacts(ctx, publishOptions))
    const until = Date.now() + Number(values.wait) * 60_000
    for (;;) {
        const rows = []
        for (const { artifact, file } of artifacts) {
            for (const store of storesFor(ctx, artifact, publishOptions)) {
                try {
                    const plan = await store.preflight(ctx, artifact, gameVersionsOf(ctx, artifact))
                    const found = await store.find(ctx, artifact, plan, file)
                    const missing = found.gameVersions && plan.gameVersions.filter((v) => !found.gameVersions.includes(v))
                    const state = found.state !== 'present' ? (found.reason ?? 'not visible yet')
                        : missing?.length ? `missing versions ${missing.join(', ')}` : 'ok'
                    rows.push({ key: `${store.id}:${artifact.id}`, state, pending: !store.authoritative && found.state === 'absent' })
                } catch (error) {
                    rows.push({ key: `${store.id}:${artifact.id}`, state: ctx.http.redact(error.message) })
                }
            }
        }
        const open = rows.filter((r) => r.state !== 'ok')
        if (!open.length || Date.now() >= until) {
            for (const row of rows) ctx.log(`${row.key}: ${row.pending ? 'waiting for moderation' : row.state}`)
            // Moderation is not a failure; the weekly check keeps looking.
            return open.every((r) => r.pending)
        }
        await new Promise((resolve) => setTimeout(resolve, 30_000))
    }
}

function output(env, values) {
    if (!env.GITHUB_OUTPUT) return
    for (const [key, value] of Object.entries(values)) {
        const text = typeof value === 'string' ? value : JSON.stringify(value)
        appendFileSync(env.GITHUB_OUTPUT, `${key}=${text.replace(/[\r\n]+/g, ' ')}\n`)
    }
}

/** Returns the exit code. */
export async function run(argv, { env = process.env, log = console.log, httpOptions, publishDefaults = {} } = {}) {
    const { values, positionals } = parseArgs({ args: argv, options, allowPositionals: true })
    const command = positionals[0]
    if (!command || values.help) {
        log(HELP)
        return command || values.help ? 0 : 2
    }
    if (command === 'init') {
        const path = join(values.root, values.config ?? CONFIG_FILE)
        if (existsSync(path)) throw new Error(`${path} exists already`)
        writeFileSync(path, `${JSON.stringify(STARTER, null, 2)}\n`)
        log(`wrote ${path}`)
        return 0
    }
    const ctx = createContext({ root: values.root, config: values.config, env, log, version: values.release, httpOptions })
    const publishOptions = { ...publishDefaults, only: many(values.only), skip: many(values.skip), retry: many(values.retry), expect: values.expect, fewerVersions: values['fewer-versions'] === 'allow' }
    if (values['checks-wait'] !== undefined) publishOptions.checksWaitMs = Number(values['checks-wait']) * 60_000

    switch (command) {
        case 'status': {
            const result = await status(ctx)
            ctx.log(`${result.version}: ${result.reason}`)
            output(env, { release: String(result.release), version: result.version })
            return 0
        }
        case 'checks':
            return runReleaseChecks(ctx).ok ? 0 : 1
        case 'plan': {
            const requests = await plan(ctx, publishOptions)
            ctx.log(JSON.stringify(requests, null, 2))
            return requests.some((r) => r.error) ? 1 : 0
        }
        case 'publish': {
            const result = await publish(ctx, publishOptions)
            return result.ok ? 0 : 1
        }
        case 'verify':
            return (await verify(ctx, values, publishOptions)) ? 0 : 1
        case 'prepare': {
            const next = prepare(ctx)
            if (!next.next) {
                ctx.log(next.reason)
                return 0
            }
            if (values.pr) {
                const base = values.base ?? env.GITHUB_REF_NAME
                if (!base) throw new Error('--base is needed')
                const pr = await openPullRequest(ctx, next, base)
                ctx.log(`${next.next}: pull request ${pr.result}${pr.number ? ` #${pr.number}` : ''}`)
            } else if (values.write) {
                write(ctx, next.files)
                ctx.log(`${next.next}: wrote ${Object.keys(next.files).join(', ')}`)
            } else ctx.log(`next: ${next.next}\nfiles: ${Object.keys(next.files).join(', ')}\n\n${next.notes}`)
            output(env, { next: next.next })
            return 0
        }
        case 'check': {
            const result = await check(ctx)
            if (values.out) writeFileSync(values.out, JSON.stringify(result, null, 2))
            ctx.log(reportMarkdown(result))
            // Differences are reported, not failed; an unreadable store is a failure.
            return result.errors.length ? 1 : 0
        }
        case 'report': {
            const result = JSON.parse(readFileSync(values.in, 'utf8'))
            ctx.log((await report(ctx, result)).join(', '))
            return 0
        }
        case 'sync': {
            const result = await sync(ctx, { dryRun: values['dry-run'] })
            for (const w of result.writes) ctx.log(`${w.platform} ${w.field}: ${w.action}${w.previous !== undefined ? ` (was: ${JSON.stringify(w.previous)})` : ''}`)
            for (const e of result.errors) ctx.log(`${e.platform}: ${e.error}`)
            return result.ok ? 0 : 1
        }
        case 'detect': {
            const result = await detect(ctx)
            ctx.log(JSON.stringify(result, null, 2))
            output(env, { candidates: result.candidates, any: String(result.candidates.length > 0), tag: result.tag ?? '' })
            return 0
        }
        case 'record': {
            const result = await record(ctx, {
                version: values.version, result: values.result, tag: values.tag,
                paperBuild: values['paper-build'], runUrl: values['run-url'],
            })
            for (const note of result.notes) ctx.log(note)
            return result.ok ? 0 : 1
        }
        case 'manual': {
            for (const [name, text] of Object.entries(pasteTexts(ctx))) ctx.log(workFile(ctx, name, text))
            return 0
        }
        case 'hide': {
            const release = await github.findRelease(ctx, ctx.tag)
            const state = github.readState(release?.body)
            if (!state) throw new Error(`no published state for ${ctx.tag}`)
            for (const [key, entry] of Object.entries(state.entries)) {
                if (key.startsWith('modrinth:') && entry.id) await modrinth.hide(ctx, entry.id)
            }
            await github.patchRelease(ctx, release.id, { prerelease: true })
            ctx.log(`${ctx.version}: unlisted on Modrinth, GitHub release marked as pre-release. Hangar, CurseForge and SpigotMC: by hand`)
            return 0
        }
        default:
            log(HELP)
            return 2
    }
}
