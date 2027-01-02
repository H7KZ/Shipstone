// CurseForge upload API: https://support.curseforge.com/en/support/solutions/articles/9000197321
// Bukkit plugins and mods live on different hosts with different game version types.
import { isUnclear, labels, list, multipart, need, releaseType, versionsFrom } from './common.mjs'

const host = (ctx) => (ctx.config.platforms.curseforge.type === 'bukkit' ? 'https://dev.bukkit.org' : 'https://minecraft.curseforge.com')
const auth = (ctx) => ({ 'x-api-token': need(ctx, 'CURSEFORGE_TOKEN') })
const projectId = (ctx) => ctx.config.platforms.curseforge.projectId
const LOADER_NAMES = { fabric: 'Fabric', neoforge: 'NeoForge', forge: 'Forge', quilt: 'Quilt' }

function wanted(ctx, artifact, gameVersions) {
    const from = versionsFrom(ctx, artifact)
    if (ctx.config.platforms.curseforge.type === 'bukkit') return gameVersions.map((name) => ({ name, type: /^bukkit$/, from }))
    if (!artifact.environment?.length) throw new Error(`curseforge: artifact ${artifact.id} needs "environment": ["Server"] and/or "Client"`)
    return [
        ...gameVersions.map((name) => ({ name, type: /^minecraft-/, from })),
        ...artifact.loaders.filter((l) => LOADER_NAMES[l]).map((l) => ({ name: LOADER_NAMES[l], type: /^modloader$/, from: `"loaders" of ${artifact.id}` })),
        ...artifact.environment.map((name) => ({ name, type: /^environment$/, from: `"environment" of ${artifact.id}` })),
        ...(ctx.config.java ?? []).map((v) => ({ name: `Java ${v}`, type: /^java$/, from: '"java"' })),
    ]
}

async function ids(ctx, wants) {
    const headers = auth(ctx)
    // Without the types a name that is in no list at all is still unknown for certain.
    let types = []
    let unread
    try {
        types = list(await ctx.http.request('GET', `${host(ctx)}/api/game/version-types`, { headers }), 'curseforge version types')
    } catch (error) {
        if (!isUnclear(error)) throw error
        unread = error
    }
    // The Bukkit type is missing from some answers; its id is fixed.
    if (!types.some((t) => t.slug === 'bukkit')) types.push({ id: 1, slug: 'bukkit' })
    const all = list(await ctx.http.request('GET', `${host(ctx)}/api/game/versions`, { headers }), 'curseforge versions')
    const missing = []
    const found = wants.map(({ name, type, from }) => {
        const allowed = new Set(types.filter((t) => type.test(t.slug)).map((t) => t.id))
        const hit = all.find((v) => v.name === name && (unread || allowed.has(v.gameVersionTypeID)))
        if (!hit) missing.push(`${name} (${from})`)
        return hit?.id
    })
    if (missing.length) throw new Error(`curseforge does not know: ${missing.join(', ')}. Wait until it does, or change what is named`)
    if (unread) throw unread
    return [...new Set(found)]
}

/** Keyless listing of a Bukkit project's approved files. Files still in moderation are not in it. */
export async function files(ctx) {
    return list(await ctx.http.request('GET', `https://api.curseforge.com/servermods/files?projectIds=${projectId(ctx)}`), 'curseforge files')
}

export const curseforge = {
    id: 'curseforge',
    token: 'CURSEFORGE_TOKEN',
    // Moderation hides fresh uploads, so "not listed" never proves "not uploaded".
    authoritative: false,
    // Only the Bukkit side has a public list of files; about a mod nobody can be asked.
    readable: (ctx) => ctx.config.platforms.curseforge.type === 'bukkit',
    supports: (ctx, artifact) => (ctx.config.platforms.curseforge.type === 'bukkit') === (artifact.kind === 'plugin'),

    async preflight(ctx, artifact, gameVersions) {
        const wants = wanted(ctx, artifact, gameVersions)
        // Ids need the token; a dry run without one shows the names.
        const gameVersionIds = ctx.env.CURSEFORGE_TOKEN ? await ids(ctx, wants) : wants.map((w) => `<id of ${w.name}>`)
        return { gameVersions, gameVersionIds }
    },

    async find(ctx, artifact, plan, file) {
        if (ctx.config.platforms.curseforge.type !== 'bukkit') return { state: 'absent' }
        const all = await files(ctx)
        const same = all.find((f) => f.md5 === file.md5)
        if (same) {
            // The download path is the file id split in two: /files/10450/922/ is file 10450922.
            const path = /\/files\/(\d+)\/(\d+)\//.exec(same.downloadUrl ?? '')
            return { state: 'present', id: path ? Number(path[1]) * 1000 + Number(path[2]) : undefined }
        }
        if (all.some((f) => f.fileName === file.name)) return { state: 'conflict', reason: `${file.name} already exists with a different content` }
        return { state: 'absent' }
    },

    request(ctx, artifact, plan, file) {
        const relations = (ctx.config.dependencies ?? [])
            .filter((d) => d.curseforge)
            .map((d) => ({ slug: d.curseforge, type: d.required ? 'requiredDependency' : 'optionalDependency' }))
        return {
            method: 'POST',
            url: `${host(ctx)}/api/projects/${projectId(ctx)}/upload-file`,
            parts: [
                {
                    name: 'metadata',
                    json: {
                        changelog: ctx.changelog,
                        changelogType: 'markdown',
                        displayName: labels(ctx, artifact).display,
                        gameVersions: plan.gameVersionIds,
                        releaseType: releaseType(ctx.version),
                        ...(relations.length ? { relations: { projects: relations } } : {}),
                    },
                },
                { name: 'file', file },
            ],
        }
    },

    async upload(ctx, artifact, plan, file) {
        const headers = auth(ctx)
        const { method, url, parts } = this.request(ctx, artifact, plan, file)
        const answer = await ctx.http.request(method, url, { headers, body: multipart(parts) })
        if (!Number.isInteger(answer.id)) throw Object.assign(new Error('curseforge: upload answered without a file id'), { kind: 'ambiguous' })
        return { id: answer.id }
    },

    /** update-file replaces the version list, so the full tested list is sent. */
    async addGameVersion(ctx, artifact, id, gameVersion, tested) {
        const gameVersions = await ids(ctx, wanted(ctx, artifact, [...new Set([...tested, gameVersion])]))
        const form = multipart([{ name: 'metadata', json: { fileID: id, gameVersions } }])
        const answer = await ctx.http.request('POST', `${host(ctx)}/api/projects/${projectId(ctx)}/update-file`, {
            headers: auth(ctx), body: form,
        })
        if (!answer.id) throw new Error('curseforge: update-file answered without an id')
        return true
    },
}
