// Publishing that is safe to stop and run again at any point. The rule for every store:
//   1. ask whether the file is already there;
//   2. write "sending" to the state, then send exactly once;
//   3. an answer that proves nothing (timeout, 5xx, garbage) leaves "sending" behind, and it is only sent
//      again when the store can be trusted to say "absent" and enough time has passed.
import { createHmac } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { WORK_DIR } from './brand.mjs'
import { releasedCommit } from './commit.mjs'
import { STORES, fileOf, gameVersionsOf, loadArtifacts, workFile } from './context.mjs'
import { requireChecks } from './gate.mjs'
import * as github from './github.mjs'
import { runReleaseChecks } from './releasechecks.mjs'
import { checkJar } from './jar.mjs'
import { manualIssue } from './manual.mjs'
import { isUnclear, labels, releaseType } from './platforms/common.mjs'

export const SETTLE_MS = 10 * 60_000
/** What one store may take to answer the questions before the release. */
const ASK_MS = 3 * 60_000

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

export function storesFor(ctx, artifact, { only, skip } = {}) {
    return STORES.filter((s) => ctx.config.platforms[s.id] && s.supports(ctx, artifact))
        .filter((s) => (!only || only.includes(s.id)) && !skip?.includes(s.id))
}

/** What `storesFor` does not return, and why: a store that gets nothing is named, never just missing. */
export function leftOut(ctx, artifact, options) {
    const chosen = storesFor(ctx, artifact, options)
    return STORES.filter((s) => ctx.config.platforms[s.id] && !chosen.includes(s)).map((s) => ({
        key: `${s.id}:${artifact.id}`,
        why: s.supports(ctx, artifact) ? 'left out by --only or --skip'
            : `left out, it takes no ${artifact.kind === 'plugin' ? `${artifact.loaders.join('/')} plugin` : artifact.kind}`,
    }))
}

/** A misspelt store would select nothing, and the release would be public on GitHub alone. */
export function checkNames(ctx, { only, skip, retry }) {
    const configured = STORES.filter((s) => ctx.config.platforms[s.id])
    const uploads = configured.flatMap((s) => ctx.config.artifacts.filter((a) => s.supports(ctx, a)).map((a) => `${s.id}:${a.id}`))
    for (const [flag, names, known] of [
        ['--only', only, configured.map((s) => s.id)],
        ['--skip', skip, ['none', ...STORES.map((s) => s.id)]],
        ['--retry', retry, ['none', ...configured.map((s) => s.id), ...uploads]],
    ]) {
        if (!names) continue
        const wrong = names.find((name) => !known.includes(name))
        if (wrong !== undefined) throw new Error(`${flag}: unknown name "${wrong}"; here it takes ${known.join(', ') || 'nothing'}`)
        if (!names.length) throw new Error(`${flag} names nothing; here it takes ${known.join(', ') || 'nothing'}`)
    }
    if (only?.every((name) => skip?.includes(name))) throw new Error('--only and --skip leave no store')
}

/** The exact requests a release would send. Reads only. What a store holds already is asked by `publish` alone. */
export async function plan(ctx, options = {}) {
    if (!ctx.changelog) throw new Error(`the changelog has no section for ${ctx.version}`)
    const out = []
    for (const { artifact, file } of loadArtifacts(ctx, options)) {
        for (const { key, why } of leftOut(ctx, artifact, options)) out.push({ platform: key.split(':')[0], artifact: artifact.id, leftOut: why })
        for (const store of storesFor(ctx, artifact, options)) {
            const entry = { platform: store.id, artifact: artifact.id }
            // The other stores show their versions to everybody.
            if (store.id === 'curseforge' && !ctx.env[store.token]) entry.notChecked = `whether it knows the versions: ${store.token} is not set`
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

/** The release of this version, on the commit being released, or a reason to stop. */
async function ownRelease(ctx) {
    const sha = ctx.commit
    let release = await github.findRelease(ctx, ctx.tag)
    // GitHub ignores the target commit when the tag is already there, so ask before a draft is published too.
    const tagged = await github.tagCommit(ctx, ctx.tag)
    const elsewhere = Boolean(tagged && sha && tagged !== sha)
    if (elsewhere && (!release || release.draft)) {
        throw new Error(`the tag ${ctx.tag} already points at ${tagged.slice(0, 7)}, not at ${sha.slice(0, 7)}`)
    }
    if (release && !release.draft && !github.readState(release.body)) {
        throw new Error(`${ctx.tag} was released without this tool; nothing is added to it`)
    }
    if (release?.draft && sha && release.target_commitish !== sha) {
        release = await adopt(ctx, release, sha)
    }
    release ??= await github.ensureRelease(ctx, ctx.tag, `${ctx.config.name} ${ctx.version}`, github.writeState(ctx.changelog, { entries: {} }))
    return { release, elsewhere }
}

/**
 * A draft an earlier commit left behind. Releases are never deleted: the draft keeps its notes and moves here,
 * if it is this tool's, reached no store and holds only files it recorded itself. Those are built again.
 */
async function adopt(ctx, release, sha) {
    const state = github.readState(release.body)
    const present = state ? await github.assets(ctx, release.id) : []
    const ours = (a) => a.state !== 'uploaded' || a.digest === `sha256:${state.assets?.[a.name]}`
    if (!state || Object.keys(state.entries).length || !present.every(ours)) {
        throw new Error(`a draft ${ctx.tag} from another commit exists, written by hand or already used; publish or delete it`)
    }
    for (const asset of present) await github.gh(ctx).call('DELETE', `/releases/assets/${asset.id}`, { expect: 'none' })
    return github.patchRelease(ctx, release.id, { target_commitish: sha })
}

/**
 * The release notes can be written by any job with "contents: write", so they cannot vouch for a file. The
 * store tokens exist only in the publishing job: a signature made with them can.
 */
function signatures(ctx, name, sha256) {
    const out = {}
    for (const store of STORES) {
        const key = ctx.config.platforms[store.id] && ctx.env[store.token]
        if (key) out[store.id] = createHmac('sha256', key).update([github.repository(ctx), ctx.tag, name, sha256].join('\n')).digest('hex')
    }
    return out
}

/** 6: what was released first is the file every later question is about. */
export async function releasedFiles(ctx, artifacts) {
    if (!ctx.config.platforms.github) return artifacts
    const release = await github.findRelease(ctx, ctx.tag)
    const recorded = github.readState(release?.body)?.assets
    if (!recorded) return artifacts
    const present = await github.assets(ctx, release.id)
    for (const item of artifacts) {
        // An upload that was cut off is no released file; `openState` sends it again.
        const asset = present.find((a) => a.name === item.file.name && a.state === 'uploaded')
        if (asset && recorded[asset.name] && asset.digest !== `sha256:${item.file.sha256}`) {
            item.file = fileOf(asset.name, await github.downloadAsset(ctx, asset))
            if (item.file.sha256 !== recorded[asset.name]) throw new Error(`${asset.name} on the release is not the file first released`)
        }
    }
    return artifacts
}

const localName = (ctx) => `state-${ctx.version}.json`

/** What earlier runs wrote down about this version, or undefined. */
export async function recordedState(ctx) {
    if (ctx.config.platforms.github) return github.readState((await github.findRelease(ctx, ctx.tag))?.body)
    const path = join(ctx.root, WORK_DIR, localName(ctx))
    return existsSync(path) ? JSON.parse(readFileSync(path, 'utf8')) : undefined
}

/** State lives in the GitHub release notes; without GitHub (a local run) in the work folder. */
async function openState(ctx, artifacts) {
    if (!ctx.config.platforms.github) {
        const data = (await recordedState(ctx)) ?? { entries: {} }
        return { data, save: async () => workFile(ctx, localName(ctx), JSON.stringify(data, null, 2)) }
    }

    let { release, elsewhere } = await ownRelease(ctx)
    const present = await github.assets(ctx, release.id)
    const data = github.readState(release.body) ?? { entries: {} }
    data.assets ??= {}
    data.signed ??= {}
    const save = async () => {
        release = await github.patchRelease(ctx, release.id, { body: github.writeState(release.body, data) })
    }
    for (const item of artifacts) {
        const { name, sha256 } = item.file
        let asset = present.find((a) => a.name === name)
        if (asset && asset.state !== 'uploaded') {
            await github.gh(ctx).call('DELETE', `/releases/assets/${asset.id}`, { expect: 'none' })
            asset = undefined
        }
        if (!asset) {
            if (elsewhere) throw new Error(`${ctx.tag} was released from another commit; no newly built file is added to it`)
            // Written down first, so a run that stops after the upload still recognises its own file.
            data.assets[name] = sha256
            data.signed[name] = signatures(ctx, name, sha256)
            await save()
            await github.uploadAsset(ctx, release.id, item.file)
        } else if (asset.digest !== `sha256:${sha256}`) {
            // A rebuild of the same version gives other bytes. What was released first is what every store gets.
            if (!data.assets[name]) {
                throw new Error(`the release already holds a different ${name} that this tool did not upload; delete that file or the release`)
            }
            item.file = fileOf(name, await github.downloadAsset(ctx, asset))
            if (item.file.sha256 !== data.assets[name]) throw new Error(`${name} on the release is not the file first released`)
            const mine = Object.entries(signatures(ctx, name, item.file.sha256))
            if (mine.length && !mine.some(([store, signature]) => data.signed[name]?.[store] === signature)) {
                throw new Error(`${name} on the release was not recorded by a job holding these store tokens (or all of them ` +
                    'were replaced since). Compare it with what you released, then delete the release to publish a new build')
            }
            checkJar(item.file.bytes, item.artifact.kind, ctx.version)
            ctx.log(`using the already released ${name}, not the rebuilt one`)
        }
    }
    await save()
    if (release.draft) release = await github.patchRelease(ctx, release.id, { draft: false, prerelease: releaseType(ctx.version) !== 'release' })
    return { data, save, url: release.html_url }
}

/** What the previous release of this tool listed in that store. */
async function listedBefore(ctx, store, artifact) {
    if (!ctx.config.platforms.github) return undefined
    const previous = (await github.releases(ctx)).find((r) => !r.draft && r.tag_name !== ctx.tag && github.readState(r.body))
    return github.readState(previous?.body)?.entries[`${store.id}:${artifact.id}`]?.gameVersions
}

/** Refuses a release that would drop a Minecraft version the listing claims today. */
async function keepsVersions(ctx, store, artifact, gameVersions, options) {
    // An artifact with its own "gameVersions" is a list somebody wrote for that file alone.
    if (artifact.gameVersions || options.fewerVersions) return
    const listed = []
    let unread
    for (const read of [() => store.claimed?.(ctx, artifact), () => listedBefore(ctx, store, artifact)]) {
        try {
            listed.push(...((await read()) ?? []))
        } catch (error) {
            if (!isUnclear(error)) throw error
            unread = error
        }
    }
    const lost = [...new Set(listed)].filter((v) => !gameVersions.includes(v))
    if (lost.length) {
        throw new Error(`${store.id} lists Minecraft ${lost.join(', ')} today and this release would not. ` +
            'Add them to the supported versions, or publish with --fewer-versions allow if that is meant')
    }
    if (unread) throw unread
}

/** One certain refusal, in words that say whose it is. */
function refusal(ctx, store, error) {
    const message = ctx.http.redact(error.message)
    if (error.signedIn && (error.status === 401 || error.status === 403)) {
        return `${error.host === 'api.github.com' ? 'GITHUB_TOKEN' : store.token} was refused: ${message}`
    }
    return message.startsWith(store.id) ? message : `${store.id}: ${message}`
}

/**
 * All stores at once, before the release exists: a refusal that is certain must not leave half a release behind.
 * Only a store that gives no clear answer now (down, rate limited) concerns itself alone: its turn comes later. Every
 * question is asked on its own, because one endpoint that is down must not hide what another says for certain. They are
 * asked at the same time and within a limit, so a store that never answers does not hold the others up for long.
 */
async function checkStores(ctx, artifacts, options) {
    const release = ctx.config.platforms.github ? await github.findRelease(ctx, ctx.tag) : undefined
    const sent = (ctx.config.platforms.github ? github.readState(release?.body) : await recordedState(ctx))?.entries ?? {}
    // The stores are asked about the file that was released first, not about a rebuild of it. Copies, because
    // `openState` has yet to judge that file. A draft of another commit is built again, so its file does not count.
    const stale = release?.draft && release.target_commitish !== ctx.commit
    const asked = stale ? artifacts : await releasedFiles(ctx, artifacts.map((item) => ({ ...item })))
    const refused = []
    let trouble = false
    const askMs = options.askMs ?? ASK_MS
    for (const store of STORES) {
        const open = asked.filter(({ artifact }) => storesFor(ctx, artifact, options).includes(store) && sent[`${store.id}:${artifact.id}`]?.status !== 'done')
        if (!open.length) continue
        if (!ctx.env[store.token]) {
            refused.push(`${store.token} is not set`)
            continue
        }
        // No answer needs more than four requests one after the other (Hangar: sign in, newest version, its versions).
        const brief = { ...ctx, http: ctx.http.until(Date.now() + askMs, askMs / 4) }
        const answers = await Promise.allSettled([
            // Hangar and CurseForge need no question of their own: another one shows the token already.
            async () => store.authorize?.(brief),
            ...open.flatMap(({ artifact, file }) => {
                const gameVersions = gameVersionsOf(ctx, artifact)
                return [
                    () => store.preflight(brief, artifact, gameVersions),
                    () => keepsVersions(brief, store, artifact, gameVersions, options),
                    async () => {
                        const found = await store.find(brief, artifact, undefined, file)
                        if (found.state === 'conflict') throw new Error(`${found.reason}: release a new version, or delete that one in the store`)
                    },
                ]
            }),
        ].map((question) => question()))
        let unclear
        for (const { reason: error } of answers.filter((a) => a.status === 'rejected')) {
            if (isUnclear(error)) {
                unclear ??= error
                continue
            }
            refused.push(refusal(ctx, store, error))
            trouble ||= Boolean(error.status)
        }
        if (unclear) ctx.log(`${store.id}: no clear answer before the release, asked again when its turn comes: ${ctx.http.redact(unclear.message)}`)
    }
    if (!refused.length) return
    const begun = (release && !release.draft) || Object.values(sent).some((entry) => entry.status === 'done')
    throw new Error(`nothing ${begun ? 'more ' : ''}was published: ${[...new Set(refused)].join('; ')}. ` +
        'Correct that and run again, or leave a store out with --skip' +
        // A maintenance page looks like this too, and nobody can tell the two apart.
        (trouble ? '. An HTTP answer like this can also come from a store in trouble: then there is nothing to correct, run again later' : ''))
}

async function send(ctx, store, item, state, options) {
    const { artifact, file } = item
    const key = `${store.id}:${artifact.id}`
    const entry = state.data.entries[key]
    if (entry?.status === 'done') return { key, result: 'already done', id: entry.id }
    // "Re-run failed jobs" repeats the input; it must not repeat the permission.
    const run = ctx.env.GITHUB_RUN_ID
    const asked = options.retry?.includes(key) || options.retry?.includes(store.id)
    const forced = asked && !(run && entry?.run === run)

    if (!ctx.env[store.token]) throw new Error(`${store.token} is not set`)
    const prepared = await store.preflight(ctx, artifact, gameVersionsOf(ctx, artifact))
    const found = await store.find(ctx, artifact, prepared, file)
    const done = async (id, result) => {
        state.data.entries[key] = { status: 'done', id, file: file.sha256, gameVersions: prepared.gameVersions }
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

    await keepsVersions(ctx, store, artifact, prepared.gameVersions, options)

    for (let attempt = 1; ; attempt++) {
        state.data.entries[key] = { status: 'sending', at: Date.now(), ...(forced && run ? { run } : {}) }
        // If this write fails, nothing is sent.
        await state.save()
        let uploaded
        try {
            uploaded = await store.upload(ctx, artifact, prepared, file)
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
        // Outside the try: a failed state write here must leave "sending" behind.
        return done(uploaded.id, 'uploaded')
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
    releaseType(ctx.version)
    const artifacts = loadArtifacts(ctx, options)
    // CurseForge cannot be asked what it already has, so the state in the GitHub release is the only memory.
    if (ctx.config.platforms.curseforge && !ctx.config.platforms.github) {
        const lost = `without "platforms.github" the publish state lives in ${WORK_DIR}/ and CurseForge could get a file twice`
        if (ctx.env.CI || ctx.env.GITHUB_ACTIONS) throw new Error(`refused: ${lost}. Add "github": {} to "platforms"`)
        ctx.log(`WARNING: ${lost}; keep that folder`)
    }
    ctx.commit = await releasedCommit(ctx, artifacts, options)
    // Before the release and its tag exist: a red commit leaves nothing behind.
    // In Actions the checks ran in their own job, which the gate demands; elsewhere they run here.
    if (ctx.config.releaseChecks && !ctx.env.GITHUB_ACTIONS) {
        const checked = runReleaseChecks(ctx)
        if (!checked.ok) throw new Error(`nothing was published: ${checked.verdict}`)
    }
    await requireChecks(ctx, options)
    await checkStores(ctx, artifacts, options)
    const state = await openState(ctx, artifacts)
    const results = []
    for (const item of artifacts) {
        for (const { key, why } of leftOut(ctx, item.artifact, options)) ctx.log(`${key}: ${why}`)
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
