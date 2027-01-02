// New Minecraft versions: notice them, have them tested, and claim them only after a green run.
import { gameVersionsOf } from './context.mjs'
import { VERSION_SHAPE } from './config.mjs'
import * as github from './github.mjs'
import { list } from './platforms/common.mjs'
import { curseforge } from './platforms/curseforge.mjs'
import { modrinth } from './platforms/modrinth.mjs'

const RELEASE = /^\d+\.\d+(\.\d+)?$/
const SIDE = 'shipstone/mc-'

export function compareVersions(a, b) {
    const [x, y] = [a, b].map((v) => v.split('.').map(Number))
    for (let i = 0; i < Math.max(x.length, y.length); i++) {
        const d = (x[i] ?? 0) - (y[i] ?? 0)
        if (d) return d
    }
    return 0
}

const supportedFile = (ctx) => ctx.config.supportedVersions ?? 'supported-versions.json'

async function paperReady(ctx, newest) {
    const answer = await ctx.http.request('GET', 'https://fill.papermc.io/v3/projects/paper/versions')
    const out = new Map()
    for (const { version } of list(answer.versions, 'paper versions')) {
        if (!RELEASE.test(version?.id ?? '') || compareVersions(version.id, newest) <= 0) continue
        const build = await ctx.http.find(`https://fill.papermc.io/v3/projects/paper/versions/${version.id}/builds/latest`)
        // Only a stable Paper build can turn into a "supported" claim.
        if (build?.channel === 'STABLE') out.set(version.id, build.id)
    }
    return out
}

async function fabricReady(ctx, newest) {
    const answer = list(await ctx.http.request('GET', 'https://meta.fabricmc.net/v2/versions/game'), 'fabric versions')
    return new Map(answer.filter((v) => v.stable && RELEASE.test(v.version) && compareVersions(v.version, newest) > 0).map((v) => [v.version, undefined]))
}

async function neoforgeReady(ctx, newest) {
    const answer = await ctx.http.request('GET', 'https://maven.neoforged.net/api/maven/versions/releases/net/neoforged/neoforge')
    const out = new Map()
    for (const name of list(answer.versions, 'neoforge versions')) {
        const parts = /^(\d+)\.(\d+)\.(\d+)(\.\d+)?$/.exec(name)
        if (!parts) continue
        const [, a, b, c] = parts.map(Number)
        // 21.1.x is Minecraft 1.21.1; from 26 on the first three numbers are the Minecraft version.
        const mc = (a >= 26 ? [a, b, ...(c ? [c] : [])] : [1, a, ...(b ? [b] : [])]).join('.')
        if (compareVersions(mc, newest) > 0) out.set(mc, undefined)
    }
    return out
}

/** Versions newer than the newest tested one that every kind of artifact can run on. */
export async function detect(ctx) {
    const tested = gameVersionsOf(ctx)
    const newest = [...tested].sort(compareVersions).at(-1)
    const sources = new Set(ctx.config.artifacts.map((a) => ({ plugin: paperReady, fabric: fabricReady, neoforge: neoforgeReady, forge: undefined })[a.kind]))
    const ready = []
    for (const source of sources) if (source) ready.push(await source(ctx, newest))
    if (!ready.length) throw new Error('watch: no version feed for these artifact kinds')
    const candidates = [...ready[0].keys()].filter((v) => ready.every((m) => m.has(v))).sort(compareVersions)
    const builds = ready.find((m) => candidates.some((v) => m.get(v)))
    let release
    if (ctx.config.platforms.github) {
        release = (await ctx.http.find(`https://api.github.com/repos/${github.repository(ctx)}/releases/latest`, { headers: github.headers(ctx) }))?.tag_name
    }
    return { newestTested: newest, tag: release, candidates: candidates.map((version) => ({ version, paperBuild: builds?.get(version) ?? 0 })) }
}

/**
 * The versions earlier runs proved for this release: on the branch, or on a side branch nobody has merged yet. They are
 * read from there and not noted in the release, because its one comment belongs to `publish`: GitHub cannot refuse a
 * write that is based on an old read, so with two writers one would undo the other.
 */
async function provenFor(ctx, file, tag) {
    const proven = (data) => Object.entries(data.tested ?? {}).filter(([, run]) => run?.release === tag).map(([version]) => version)
    const at = async (branch) => JSON.parse(Buffer.from(
        (await github.gh(ctx).call('GET', `/contents/${file}?ref=${encodeURIComponent(branch)}`)).content, 'base64').toString('utf8'))
    const side = list(await github.gh(ctx).call('GET', `/git/matching-refs/heads/${SIDE}`), 'side branches')
    const out = proven(await at(ctx.env.GITHUB_REF_NAME))
    for (const { ref } of side) out.push(...proven(await at(ref.replace('refs/heads/', ''))))
    return out
}

async function claimOnStores(ctx, latest, version, tag, previouslyTested) {
    // The tests ran against one release; only that release's files may gain the version.
    if (latest.tag_name !== tag) return [`files not touched: the tests ran against ${tag}, the newest release is ${latest.tag_name}`]
    const state = github.readState(latest.body)
    if (!state) return ['files not touched: this release was made before the tool, add the version by hand']
    const notes = []
    // "added" is what an older Shipstone noted; nothing writes it any more.
    const tested = [...new Set([...previouslyTested, ...(state.added ?? [])])]
    for (const artifact of ctx.config.artifacts) {
        // Its own version list was not what the test ran on.
        if (artifact.gameVersions) {
            notes.push(`${artifact.id}: has its own "gameVersions", left alone`)
            continue
        }
        for (const store of [modrinth, curseforge]) {
            const id = state.entries[`${store.id}:${artifact.id}`]?.id
            if (!ctx.config.platforms[store.id] || !store.supports(ctx, artifact)) continue
            if (!id) {
                notes.push(`${store.id}: file id unknown, add ${version} by hand`)
                continue
            }
            // The store replaces the list: what the file was uploaded with goes along.
            const uploaded = state.entries[`${store.id}:${artifact.id}`].gameVersions ?? []
            try {
                await store.addGameVersion(ctx, artifact, id, version, [...new Set([...tested, ...uploaded])])
                notes.push(`${store.id}: ${version} added to ${artifact.id}`)
            } catch (error) {
                notes.push(`${store.id}: FAILED ${ctx.http.redact(error.message)}`)
            }
        }
    }
    for (const store of ['hangar', 'spigot']) {
        if (ctx.config.platforms[store]) notes.push(`${store}: no public API for this, tick ${version} by hand (or it comes with the next release)`)
    }
    return notes
}

export async function record(ctx, { version, result, tag, paperBuild, runUrl, today }) {
    if (!RELEASE.test(version ?? '')) throw new Error('--version must be a Minecraft release version')
    if (!['green', 'red'].includes(result)) throw new Error('--result must be green or red')
    const key = `watch-${version}`
    if (result === 'red') {
        const kept = gameVersionsOf(ctx).includes(version)
            ? 'It is declared supported and stays listed: nothing is removed automatically, you decide.'
            : 'Nothing is listed as supported.'
        await github.upsertIssue(ctx, key, `Minecraft ${version}: tests fail`,
            `The tests are red on Minecraft ${version}. ${kept}\n\nReport: ${runUrl ?? '(local run)'}`)
        return { notes: ['issue kept open'], ok: true }
    }
    const prefix = ctx.config.tag.split('{version}')[0]
    if (!tag?.startsWith(prefix) || !VERSION_SHAPE.test(tag.slice(prefix.length))) throw new Error('--tag must be the tested release tag')
    const file = supportedFile(ctx)
    const base = ctx.env.GITHUB_REF_NAME
    if (!base) throw new Error('GITHUB_REF_NAME is not set')
    // Read the branch, not the checkout: an earlier record of the same run has already committed to it.
    const current = await github.gh(ctx).call('GET', `/contents/${file}?ref=${encodeURIComponent(base)}`)
    const data = JSON.parse(Buffer.from(current.content, 'base64').toString('utf8'))
    const previous = list(data.declared, file).slice()
    const proven = [...previous, ...(await provenFor(ctx, file, tag))]
    const latest = await github.gh(ctx).call('GET', '/releases/latest')
    // The commit comes last: after it `detect` no longer offers the version, so what a run that died had left undone
    // would stay undone. Doing the stores and the issue a second time changes nothing.
    const notes = await claimOnStores(ctx, latest, version, tag, proven)
    const ok = !notes.some((n) => n.includes('FAILED'))
    const tell = async () => {
        if (ok && !notes.some((n) => /by hand|merge the branch/.test(n))) await github.closeIssue(ctx, key)
        else await github.upsertIssue(ctx, key, `Minecraft ${version}: tests pass, finish the listing`, notes.map((n) => `- ${n}`).join('\n'))
    }
    await tell()
    if (!previous.includes(version) || !data.tested?.[version]) {
        data.declared = [...new Set([...previous, version])].sort(compareVersions)
        data.tested = { ...data.tested, [version]: { paperBuild: Number(paperBuild) || undefined, release: tag, date: today ?? new Date().toISOString().slice(0, 10) } }
        const files = { [file]: `${JSON.stringify(data, null, 2)}\n` }
        const message = `chore: support Minecraft ${version}`
        try {
            await github.commitFiles(ctx, { base, branch: base, message, files })
        } catch (error) {
            // A protected branch: leave it on a side branch and say so.
            await github.commitFiles(ctx, { base, branch: `${SIDE}${version}`, message, files, force: true })
            notes.push(`merge the branch ${SIDE}${version} (${base} refused the commit)`)
            await tell()
        }
    }
    return { notes, ok }
}
