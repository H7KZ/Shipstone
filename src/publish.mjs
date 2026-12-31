// Publishing that is safe to stop and run again at any point. The rule for every store:
//   1. ask whether the file is already there;
//   2. write "sending" to the state, then send exactly once;
//   3. an answer that proves nothing (timeout, 5xx, garbage) leaves "sending" behind, and it is only sent
//      again when the store can be trusted to say "absent" and enough time has passed.
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { WORK_DIR } from './brand.mjs'
import { STORES, fileOf, gameVersionsOf, loadArtifacts, workFile } from './context.mjs'
import * as github from './github.mjs'
import { manualIssue } from './manual.mjs'
import { labels, releaseType } from './platforms/common.mjs'

export const SETTLE_MS = 10 * 60_000

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

export function storesFor(ctx, artifact, { only, skip } = {}) {
    return STORES.filter((s) => ctx.config.platforms[s.id] && s.supports(ctx, artifact))
        .filter((s) => (!only || only.includes(s.id)) && !skip?.includes(s.id))
}

/** The exact requests a release would send. Reads only. */
export async function plan(ctx, options = {}) {
    if (!ctx.changelog) throw new Error(`the changelog has no section for ${ctx.version}`)
    const out = []
    for (const { artifact, file } of loadArtifacts(ctx, options)) {
        for (const store of storesFor(ctx, artifact, options)) {
            const entry = { platform: store.id, artifact: artifact.id }
            try {
                const prepared = await store.preflight(ctx, artifact, gameVersionsOf(ctx, artifact))
                const request = store.request(ctx, artifact, prepared, file)
                entry.method = request.method
                entry.url = request.url
                entry.parts = request.parts.map((p) =>
                    p.file ? { name: p.name, file: p.file.name, size: p.file.bytes.length, sha256: p.file.sha256 } : p)
            } catch (error) {
                entry.error = ctx.http.redact(error.message)
            }
            out.push(entry)
        }
    }
    return out
}

/** State lives in the GitHub release notes; without GitHub (a local run) in the work folder. */
async function openState(ctx, artifacts) {
    if (!ctx.config.platforms.github) {
        const name = `state-${ctx.version}.json`
        const path = join(ctx.root, WORK_DIR, name)
        const data = existsSync(path) ? JSON.parse(readFileSync(path, 'utf8')) : { entries: {} }
        return { data, save: async () => workFile(ctx, name, JSON.stringify(data, null, 2)), finish: async () => {} }
    }

    let release = await github.ensureRelease(ctx, ctx.tag, `${ctx.config.name} ${ctx.version}`, ctx.changelog)
    const present = await github.assets(ctx, release.id)
    for (const item of artifacts) {
        let asset = present.find((a) => a.name === item.file.name)
        if (asset && asset.state !== 'uploaded') {
            await github.gh(ctx).call('DELETE', `/releases/assets/${asset.id}`, { expect: 'none' })
            asset = undefined
        }
        if (!asset) await github.uploadAsset(ctx, release.id, item.file)
        else if (asset.digest !== `sha256:${item.file.sha256}`) {
            // A rebuild of the same version gives other bytes. What was released first is what every store gets.
            item.file = fileOf(item.file.name, await github.downloadAsset(ctx, asset))
            if (asset.digest && asset.digest !== `sha256:${item.file.sha256}`) throw new Error(`download of ${asset.name} is corrupt`)
            ctx.log(`using the already released ${item.file.name}, not the rebuilt one`)
        }
    }
    const data = github.readState(release.body) ?? { entries: {} }
    const save = async () => {
        release = await github.patchRelease(ctx, release.id, { body: github.writeState(release.body, data) })
    }
    await save()
    if (release.draft) release = await github.patchRelease(ctx, release.id, { draft: false, prerelease: releaseType(ctx.version) !== 'release' })
    return { data, save, url: release.html_url }
}

async function send(ctx, store, item, state, options) {
    const { artifact, file } = item
    const key = `${store.id}:${artifact.id}`
    const forced = options.retry?.includes(key) || options.retry?.includes(store.id)
    const entry = state.data.entries[key]
    if (entry?.status === 'done' && !forced) return { key, result: 'already done', id: entry.id }

    if (!ctx.env[store.token]) throw new Error(`${store.token} is not set`)
    const prepared = await store.preflight(ctx, artifact, gameVersionsOf(ctx, artifact))
    const found = await store.find(ctx, artifact, prepared, file)
    const done = async (id, result) => {
        state.data.entries[key] = { status: 'done', id, file: file.sha256 }
        await state.save()
        return { key, result, id }
    }
    if (found.state === 'present') return done(found.id, 'already there')
    if (found.state === 'conflict') throw new Error(found.reason)
    if (found.state !== 'absent') throw new Error('the store gave no clear answer, nothing was sent')

    if (entry?.status === 'sending' && !forced) {
        if (!store.authoritative) {
            throw new Error(`an earlier upload got no answer and ${store.id} hides files in moderation. ` +
                `Look at the project's files page; if ${file.name} is not there, run again with --retry ${key}`)
        }
        const age = Date.now() - entry.at
        if (age < (options.settleMs ?? SETTLE_MS)) {
            throw new Error(`an earlier upload got no answer; waiting ${Math.ceil((SETTLE_MS - age) / 60_000)} more minutes before trusting "absent"`)
        }
    }

    for (let attempt = 1; ; attempt++) {
        state.data.entries[key] = { status: 'sending', at: Date.now() }
        // If this write fails, nothing is sent.
        await state.save()
        try {
            const { id } = await store.upload(ctx, artifact, prepared, file)
            return await done(id, 'uploaded')
        } catch (error) {
            if (error.kind === 'rejected') {
                delete state.data.entries[key]
                await state.save()
                if (error.status === 429 && attempt === 1 && error.retryAfter <= 120) {
                    await sleep(options.retryDelayMs ?? Math.max(error.retryAfter, 1) * 1000)
                    continue
                }
                throw error
            }
            // Ambiguous: the upload may well have arrived.
            await sleep(options.lookDelayMs ?? 15_000)
            const now = await store.find(ctx, artifact, prepared, file).catch(() => undefined)
            if (now?.state === 'present') return done(now.id, 'uploaded (the answer was lost)')
            throw new Error(`${error.message}. Unknown whether it arrived, so it is not sent again now; run the job again later`)
        }
    }
}

async function announce(ctx, state, url) {
    const hook = ctx.env.DISCORD_WEBHOOK
    if (!hook || state.data.announced) return
    if (!hook.startsWith('https://discord.com/api/webhooks/')) throw new Error('DISCORD_WEBHOOK must be a discord.com webhook')
    // Marked first: a lost answer must not post the same announcement twice.
    state.data.announced = true
    await state.save()
    await ctx.http.request('POST', hook, {
        json: { content: `**${labels(ctx, ctx.config.artifacts[0] ?? {}).display}** is out. ${url ?? ''}`, allowed_mentions: { parse: [] } },
        expect: 'none',
    })
}

export async function publish(ctx, options = {}) {
    if (!ctx.changelog) throw new Error(`the changelog has no section for ${ctx.version}`)
    const artifacts = loadArtifacts(ctx, options)
    const state = await openState(ctx, artifacts)
    const results = []
    for (const item of artifacts) {
        for (const store of storesFor(ctx, item.artifact, options)) {
            const key = `${store.id}:${item.artifact.id}`
            try {
                results.push(await send(ctx, store, item, state, options))
            } catch (error) {
                results.push({ key, result: 'failed', error: ctx.http.redact(error.message) })
            }
            const last = results.at(-1)
            ctx.log(`${last.key}: ${last.result}${last.error ? ` - ${last.error}` : ''}`)
        }
    }

    const failed = results.filter((r) => r.result === 'failed')
    // Follow-ups never turn a finished upload into a failed release, but they are reported.
    const after = async (what, run) => {
        try {
            await run()
        } catch (error) {
            results.push({ key: what, result: 'failed', error: ctx.http.redact(error.message) })
            ctx.log(`${what}: failed - ${results.at(-1).error}`)
        }
    }
    if (ctx.config.platforms.github) await after('manual-steps', () => manualIssue(ctx, artifacts))
    if (!failed.length) await after('announce', () => announce(ctx, state, state.url))
    return { ok: !results.some((r) => r.result === 'failed'), results }
}

/** Is there a release to make? Yes for a new version with a changelog section, or one that stopped half way. */
export async function status(ctx) {
    const version = ctx.version
    if (!ctx.changelog) return { release: false, version, reason: 'no changelog section for this version' }
    const release = await github.findRelease(ctx, ctx.tag)
    if (!release) return { release: true, version, reason: 'not released yet' }
    const state = github.readState(release.body)
    if (!state) return { release: false, version, reason: 'released before this tool; left alone' }
    const open = ctx.config.artifacts.flatMap((a) => storesFor(ctx, a).map((s) => `${s.id}:${a.id}`))
        .filter((key) => state.entries[key]?.status !== 'done')
    if (release.draft || open.length) return { release: true, version, reason: `unfinished: ${open.join(', ') || 'draft'}` }
    return { release: false, version, reason: 'already released everywhere' }
}
