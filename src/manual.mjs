// What no store API allows: one prepared text, one issue, closed by itself once the public read shows it done.
import { tagFor } from './config.mjs'
import * as github from './github.mjs'
import { bbcode, listingFor } from './render.mjs'

/** SpigotMC's own read API, published for use by other programs. spigotmc.org itself is never fetched. */
export async function spigotResource(ctx) {
    const id = ctx.config.platforms.spigot.resourceId
    const found = await ctx.http.request('GET', `https://api.spigotmc.org/simple/0.2/index.php?action=getResource&id=${id}`)
    if (String(found.id) !== String(id) || !found.current_version) throw new Error('spigot: the answer is not the resource')
    return found
}

const fence = (text) => `~~~~\n${text}\n~~~~`

export function spigotSteps(ctx, fileNames) {
    const id = ctx.config.platforms.spigot.resourceId
    const download = fileNames
        .map((name) => `https://github.com/${github.repository(ctx)}/releases/download/${tagFor(ctx.config, ctx.version)}/${encodeURIComponent(name)}`)
    return [
        `SpigotMC has no upload API. Post ${ctx.version} by hand (about 3 minutes):`,
        '',
        `1. Download ${download.join(' and ')}`,
        `2. Open https://www.spigotmc.org/resources/${id}/add-version`,
        `3. Version: \`${ctx.version}\`. Upload the file, paste this message:`,
        fence(bbcode(ctx.changelog ?? `Version ${ctx.version}`)),
        '',
        'This issue closes by itself when SpigotMC shows the version.',
    ].join('\n')
}

export async function manualIssue(ctx, artifacts) {
    if (!ctx.config.platforms.spigot) return
    const names = artifacts.filter((a) => a.artifact.kind === 'plugin').map((a) => a.file.name)
    if (!names.length) return
    const live = await spigotResource(ctx)
    if (live.current_version === ctx.version) return github.closeIssue(ctx, 'spigot')
    return github.upsertIssue(ctx, 'spigot', `Manual step: post ${ctx.version} on SpigotMC`, spigotSteps(ctx, names))
}

/** Ready-to-paste texts for the fields a store's API cannot write. */
export function pasteTexts(ctx) {
    const out = {}
    for (const platform of ['spigot', 'hangar', 'curseforge']) {
        if (!ctx.config.platforms[platform]) continue
        const listing = listingFor(ctx, platform)
        out[`${platform}-fields.txt`] = [
            `name: ${listing.name}`,
            `summary: ${listing.summary ?? ''}`,
            ...Object.entries(listing.links).map(([k, v]) => `link ${k}: ${v}`),
            `license: ${listing.license ?? ''}`,
        ].join('\n')
        if (listing.text) out[`${platform}-description.${platform === 'spigot' ? 'bbcode' : 'md'}`] = listing.text
    }
    return out
}
