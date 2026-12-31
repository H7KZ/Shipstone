// Writes the listing where a public API allows it. It never deletes, only overwrites a field the owner has
// listed in "sync.overwrite" (until then a difference is just shown), and changes a few fields per run.
import { readFileSync } from 'node:fs'
import { extname } from 'node:path'
import { check } from './check.mjs'
import { inside } from './config.mjs'
import { need } from './platforms/common.mjs'
import { API as HANGAR, session } from './platforms/hangar.mjs'
import { limitErrors, listingFor } from './render.mjs'

const MODRINTH = 'https://api.modrinth.com/v2'
const PATCH_FIELD = {
    name: 'title', summary: 'description', description: 'body', license: 'license_id', source: 'source_url',
    issues: 'issues_url', wiki: 'wiki_url', discord: 'discord_url', categories: 'categories',
}
// Only fills in what is missing, so there is nothing to agree to beyond configuring it.
const ADDITIVE = /^(icon$|gallery )/

async function writeModrinth(ctx, item) {
    const headers = { authorization: need(ctx, 'MODRINTH_TOKEN') }
    const base = `${MODRINTH}/project/${ctx.config.platforms.modrinth.project}`
    const listing = listingFor(ctx, 'modrinth')
    const image = (path) => ({ body: readFileSync(inside(ctx.root, path)), ext: extname(path).slice(1).toLowerCase() })
    if (item.field === 'icon') {
        const { body, ext } = image(listing.icon)
        return ctx.http.request('PATCH', `${base}/icon?ext=${ext}`, {
            headers: { ...headers, 'content-type': `image/${ext}` }, body, expect: 'none',
        })
    }
    if (item.field.startsWith('gallery ')) {
        const entry = listing.gallery.find((g) => `gallery ${g.title}` === item.field)
        const { body, ext } = image(entry.file)
        const query = new URLSearchParams({ ext, featured: String(!!entry.featured), title: entry.title })
        if (entry.description) query.set('description', entry.description)
        return ctx.http.request('POST', `${base}/gallery?${query}`, {
            headers: { ...headers, 'content-type': `image/${ext}` }, body, expect: 'none',
        })
    }
    const value = item.field === 'categories' ? ctx.config.platforms.modrinth.categories : item.expected
    return ctx.http.request('PATCH', base, { headers, json: { [PATCH_FIELD[item.field]]: value }, expect: 'none', idempotent: true })
}

async function writeHangar(ctx) {
    return ctx.http.request('PATCH', `${HANGAR}/pages/editmain/${ctx.config.platforms.hangar.project}`, {
        headers: await session(ctx), json: { content: listingFor(ctx, 'hangar').text }, expect: 'none', idempotent: true,
    })
}

export async function sync(ctx, { dryRun = false } = {}) {
    const overwrite = ctx.config.sync?.overwrite ?? []
    const max = ctx.config.sync?.maxWrites ?? 5
    const result = await check(ctx)
    const broken = new Set(result.errors.map((e) => e.platform))
    for (const platform of ['modrinth', 'hangar']) {
        if (ctx.config.platforms[platform] && ctx.config.listing) {
            for (const error of limitErrors(platform, listingFor(ctx, platform))) {
                broken.add(platform)
                ctx.log(error)
            }
        }
    }
    const done = []
    let writes = 0
    for (const item of result.items.filter((i) => i.how === 'sync')) {
        const key = `${item.platform}.${item.field.split(' ')[0]}`
        const outcome = (action, extra = {}) => done.push({ key, field: item.field, platform: item.platform, action, ...extra })
        // A store that answered oddly is not written to; an empty source never wipes a store.
        if (broken.has(item.platform)) outcome('skipped: the store could not be read cleanly')
        else if (!String(item.expected).trim()) outcome('skipped: the source is empty')
        else if (!ADDITIVE.test(item.field) && !overwrite.includes(key)) {
            outcome(`difference only: add "${key}" to sync.overwrite to let the repository win`)
        } else if (writes >= max) outcome(`postponed: ${max} writes per run`)
        else {
            writes++
            if (dryRun) outcome('would write', { previous: item.actual })
            else {
                try {
                    if (item.platform === 'modrinth') await writeModrinth(ctx, item)
                    else await writeHangar(ctx)
                    // Kept in the log so an overwritten manual edit can be restored.
                    outcome('written', { previous: item.actual })
                } catch (error) {
                    outcome(`failed: ${ctx.http.redact(error.message)}`)
                }
            }
        }
    }
    return { ok: !done.some((d) => d.action.startsWith('failed')) && !result.errors.length, writes: done, errors: result.errors }
}
