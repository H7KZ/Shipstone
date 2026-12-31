// The drift check: every store against the source of truth. Reads only, and needs no store token.
import { basename } from 'node:path'
import { fileOf, gameVersionsOf } from './context.mjs'
import { artifactPath, tagFor } from './config.mjs'
import * as github from './github.mjs'
import { spigotResource } from './manual.mjs'
import { curseforge, files as curseforgeFiles } from './platforms/curseforge.mjs'
import { API as HANGAR, hangar } from './platforms/hangar.mjs'
import { modrinth, project, versions } from './platforms/modrinth.mjs'
import { list } from './platforms/common.mjs'
import { imagesIn, limitErrors, listingFor, urlsIn } from './render.mjs'

const clean = (text) => (text ?? '').replace(/\r\n/g, '\n').trim()
const sameSet = (a, b) => a.length === b.length && a.every((v) => b.includes(v))
// These refuse automated visitors or forbid them.
const NOT_PROBED = /(^|\.)(spigotmc\.org|curseforge\.com)$/

/** The newest published GitHub release decides which version and files every store should show. */
async function reference(ctx) {
    const latest = await github.gh(ctx).call('GET', '/releases/latest')
    const prefix = ctx.config.tag.split('{version}')[0]
    if (!latest.tag_name?.startsWith(prefix)) throw new Error('the latest GitHub release has an unexpected tag')
    const version = latest.tag_name.slice(prefix.length)
    const releaseAssets = list(latest.assets, 'release assets')
    const found = []
    for (const artifact of ctx.config.artifacts) {
        const name = basename(artifactPath(ctx.root, artifact, version))
        const asset = releaseAssets.find((a) => a.name === name)
        if (!asset) throw new Error(`release ${tagFor(ctx.config, version)} has no ${name}`)
        found.push({ artifact, file: fileOf(name, await github.downloadAsset(ctx, asset)) })
    }
    return { version, artifacts: found }
}

export async function check(ctx) {
    const items = []
    const unchecked = []
    const errors = []
    const differ = (platform, field, expected, actual, how) => items.push({ platform, field, expected, actual, how })
    const guard = async (platform, run) => {
        try {
            await run()
        } catch (error) {
            errors.push({ platform, error: ctx.http.redact(error.message) })
        }
    }
    // Reads are anonymous on purpose: the check job holds no store token.
    const anonymous = { ...ctx, env: { GITHUB_TOKEN: ctx.env.GITHUB_TOKEN, GITHUB_REPOSITORY: ctx.env.GITHUB_REPOSITORY } }

    let ref
    await guard('github', async () => (ref = await reference(anonymous)))
    if (!ref) return { version: undefined, items, unchecked, errors }
    const at = { ...anonymous, version: ref.version }
    const platforms = ctx.config.platforms

    const compareVersions = (platform, artifact, actual, how) => {
        const tested = gameVersionsOf(ctx, artifact)
        const claimed = actual.filter((v) => !tested.includes(v))
        const missing = tested.filter((v) => !actual.includes(v))
        if (claimed.length) differ(platform, 'untested versions listed', 'none', claimed.join(', '), 'manual')
        if (missing.length) differ(platform, 'tested versions missing', missing.join(', '), 'not listed', how)
    }

    for (const store of [modrinth, hangar, curseforge]) {
        if (!platforms[store.id]) continue
        await guard(store.id, async () => {
            for (const { artifact, file } of ref.artifacts.filter((a) => store.supports(at, a.artifact))) {
                if (store === curseforge && platforms.curseforge.type !== 'bukkit') {
                    unchecked.push('curseforge (mods): no keyless read; its files are checked at publish time only')
                    continue
                }
                if (store === curseforge) {
                    const all = await curseforgeFiles(at)
                    if (!all.some((f) => f.md5 === file.md5)) {
                        differ('curseforge', `file ${file.name}`, `${ref.version} (md5 ${file.md5})`, all.at(-1)?.fileName ?? 'nothing', 'manual')
                    }
                    unchecked.push('curseforge: game versions and page text have no keyless read')
                    continue
                }
                const plan = { platform: 'PAPER' }
                const found = await store.find(at, artifact, plan, file)
                if (found.state !== 'present') {
                    const newest = store === modrinth
                        ? (await versions(at))[0]?.version_number
                        : await at.http.request('GET', `${HANGAR}/projects/${platforms.hangar.project}/latestrelease`, { expect: 'text' })
                    differ(store.id, `file ${file.name}`, ref.version, found.reason ?? `newest is ${newest ?? 'none'}`, 'manual')
                } else compareVersions(store.id, artifact, found.gameVersions, store === modrinth ? 'auto' : 'manual')
            }
        })
    }

    if (platforms.modrinth && ctx.config.listing) {
        await guard('modrinth', async () => {
            const listing = listingFor(ctx, 'modrinth')
            errors.push(...limitErrors('modrinth', listing).map((error) => ({ platform: 'modrinth', error })))
            const live = await project(at)
            const field = (name, expected, actual) => {
                if (expected !== undefined && clean(expected) !== clean(actual)) differ('modrinth', name, clean(expected), clean(actual), 'sync')
            }
            field('name', listing.name, live.title)
            field('summary', listing.summary, live.description)
            field('description', listing.text, live.body)
            field('license', listing.license, live.license?.id)
            field('source', listing.links.source, live.source_url)
            field('issues', listing.links.issues, live.issues_url)
            field('wiki', listing.links.wiki, live.wiki_url)
            field('discord', listing.links.discord, live.discord_url)
            const wanted = platforms.modrinth.categories
            if (wanted && !sameSet(wanted, live.categories ?? [])) {
                differ('modrinth', 'categories', wanted.join(', '), (live.categories ?? []).join(', '), 'sync')
            }
            if (listing.icon && !live.icon_url) differ('modrinth', 'icon', listing.icon, 'none', 'sync')
            const titles = new Set((live.gallery ?? []).map((g) => g.title))
            for (const image of listing.gallery ?? []) {
                if (!titles.has(image.title)) differ('modrinth', `gallery ${image.title}`, image.file, 'missing', 'sync')
            }
        })
    }

    if (platforms.hangar && ctx.config.listing) {
        await guard('hangar', async () => {
            const listing = listingFor(ctx, 'hangar')
            errors.push(...limitErrors('hangar', listing).map((error) => ({ platform: 'hangar', error })))
            const live = await at.http.request('GET', `${HANGAR}/projects/${platforms.hangar.project}`)
            if (!live.name) throw new Error('unexpected project answer')
            // The page is not part of the project answer; it has its own endpoint and comes back as Markdown.
            if (listing.text !== undefined) {
                const page = await at.http.request('GET', `${HANGAR}/pages/main/${platforms.hangar.project}`, { expect: 'text' })
                if (clean(listing.text) !== clean(page)) differ('hangar', 'description', clean(listing.text), clean(page), 'sync')
            }
            if (listing.summary && listing.summary !== live.description) differ('hangar', 'summary', listing.summary, live.description, 'manual')
            const category = platforms.hangar.category
            if (category && category !== live.category) differ('hangar', 'category', category, live.category, 'manual')
        })
    }

    if (platforms.spigot) {
        await guard('spigot', async () => {
            const live = await spigotResource(at)
            const listing = listingFor(ctx, 'spigot')
            if (live.current_version !== ref.version) differ('spigot', 'version', ref.version, live.current_version, 'manual')
            if (ctx.config.listing) {
                if (live.title !== listing.name) differ('spigot', 'title', listing.name, live.title, 'manual')
                if (listing.summary && live.tag !== listing.summary) differ('spigot', 'tag line', listing.summary, live.tag, 'manual')
            }
            const plugin = ref.artifacts.find((a) => a.artifact.kind === 'plugin')
            if (plugin && live.supported_minecraft_versions) {
                const tested = gameVersionsOf(ctx, plugin.artifact)
                const claimed = list(live.supported_minecraft_versions, 'spigot versions')
                    .filter((line) => !tested.some((v) => v === line || v.startsWith(`${line}.`)))
                if (claimed.length) differ('spigot', 'untested versions listed', 'none', claimed.join(', '), 'manual')
            }
            unchecked.push('spigot: description is not compared, and there is no file hash')
        })
    }

    await guard('links', async () => {
        if (!ctx.config.listing) return
        const texts = Object.keys(platforms).map((p) => listingFor(ctx, p))
        const images = new Set(texts.flatMap((t) => imagesIn(t.text)))
        const all = new Set(texts.flatMap((t) => [...urlsIn(t.text), ...Object.values(t.links)]))
        for (const url of [...new Set([...images, ...all])].slice(0, 100)) {
            let host
            try {
                host = new URL(url)
            } catch {
                continue
            }
            if (host.protocol !== 'https:' || NOT_PROBED.test(host.hostname)) continue
            const answer = await ctx.http.probe(url)
            if (!answer.ok) differ('links', url, 'reachable', `HTTP ${answer.status || 'no answer'}`, 'manual')
            else if (images.has(url) && !answer.type.startsWith('image/')) differ('links', url, 'an image', answer.type, 'manual')
        }
    })

    return { version: ref.version, items, unchecked: [...new Set(unchecked)], errors }
}

const short = (value) => {
    const line = String(value).replace(/\s+/g, ' ').replace(/\|/g, '\\|').replace(/@/g, '@\u200b')
    return line.length > 80 ? `${line.slice(0, 77)}...` : line
}

export function reportMarkdown(result) {
    const lines = [`Compared with release ${result.version ?? '(unknown)'}.`, '']
    if (result.items.length) {
        lines.push('| Store | Field | Should be | Is | Fix |', '|---|---|---|---|---|')
        for (const i of result.items) {
            const how = { sync: '`sync`', auto: 'automatic', manual: 'by hand' }[i.how]
            lines.push(`| ${i.platform} | ${short(i.field)} | ${short(i.expected)} | ${short(i.actual)} | ${how} |`)
        }
    } else lines.push('No differences.')
    if (result.errors.length) lines.push('', '**Could not check:**', ...result.errors.map((e) => `- ${e.platform}: ${short(e.error)}`))
    if (result.unchecked.length) lines.push('', '**Not checkable:**', ...result.unchecked.map((u) => `- ${u}`))
    return lines.join('\n')
}

/** The job with issue rights and nothing else turns the check result into one issue. */
export async function report(ctx, result) {
    const done = []
    if (result.items.length || result.errors.length) {
        done.push(await github.upsertIssue(ctx, 'drift', 'Store pages differ from the repository', reportMarkdown(result)))
    } else done.push(await github.closeIssue(ctx, 'drift'))
    if (ctx.config.platforms.spigot && result.version && !result.errors.some((e) => e.platform === 'spigot')) {
        if (!result.items.some((i) => i.platform === 'spigot' && i.field === 'version')) done.push(await github.closeIssue(ctx, 'spigot'))
    }
    return done
}
