// Modrinth API v2: https://docs.modrinth.com/api/
import { askAll, labels, list, multipart, need, releaseType, unclear, versionsFrom } from './common.mjs'

const API = 'https://api.modrinth.com/v2'
const auth = (ctx) => (ctx.env.MODRINTH_TOKEN ? { authorization: ctx.env.MODRINTH_TOKEN } : {})

/** Something below the own project; "not there" always means the project itself. */
async function ofProject(ctx, path = '') {
    const name = ctx.config.platforms.modrinth.project
    const found = await ctx.http.find(`${API}/project/${name}${path}`, { headers: auth(ctx) })
    if (!found) throw new Error(`modrinth has no project "${name}", or hides it from this token: correct platforms.modrinth.project`)
    return found
}

export async function project(ctx) {
    const found = await ofProject(ctx)
    if (!found.id) throw unclear('modrinth: the project answer has no id')
    return found
}

export const versions = async (ctx) => list(await ofProject(ctx, '/version'), 'modrinth versions')

export const modrinth = {
    id: 'modrinth',
    token: 'MODRINTH_TOKEN',
    // With a token the version list includes hidden versions, so "absent" can be believed.
    authoritative: true,
    supports: () => true,

    async preflight(ctx, artifact, gameVersions) {
        const versionsKnown = async () => {
            const known = new Set(list(await ctx.http.request('GET', `${API}/tag/game_version`), 'modrinth game versions').map((v) => v.version))
            const unknown = gameVersions.filter((v) => !known.has(v))
            if (unknown.length) throw new Error(`modrinth does not know the Minecraft versions ${unknown.join(', ')}: wait until it does, or change ${versionsFrom(ctx, artifact)}`)
        }
        const loadersKnown = async () => {
            const loaders = new Set(list(await ctx.http.request('GET', `${API}/tag/loader`), 'modrinth loaders').map((l) => l.name))
            const strange = artifact.loaders.filter((l) => !loaders.has(l))
            if (strange.length) throw new Error(`modrinth does not know the loaders ${strange.join(', ')}: correct "loaders" of ${artifact.id}`)
        }
        const needed = (ctx.config.dependencies ?? []).filter((d) => d.modrinth).map((dependency) => async () => {
            const found = await ctx.http.find(`${API}/project/${dependency.modrinth}`)
            if (!found) throw new Error(`modrinth has no project "${dependency.modrinth}": correct "dependencies"`)
            return { project_id: found.id, dependency_type: dependency.required ? 'required' : 'optional' }
        })
        const [, , { id }, ...dependencies] = await askAll(versionsKnown, loadersKnown, () => project(ctx), ...needed)
        return { projectId: id, gameVersions, dependencies }
    },

    /** Public reads ignore a bad token, so ask something only its owner may see. */
    async authorize(ctx) {
        await ctx.http.request('GET', `${API}/user`, { headers: auth(ctx) })
    },

    /** The game versions of the newest listed file for the same loaders. */
    async claimed(ctx, artifact) {
        const own = labels(ctx, artifact).number
        const newest = (await versions(ctx)).find((v) => v.version_number !== own && v.loaders?.some((l) => artifact.loaders.includes(l)))
        return newest && list(newest.game_versions, 'modrinth version')
    },

    async find(ctx, artifact, plan, file) {
        const all = await versions(ctx)
        const same = all.find((v) => v.files?.some((f) => f.hashes?.sha1 === file.sha1))
        if (same) return { state: 'present', id: same.id, gameVersions: same.game_versions, loaders: same.loaders }
        const { number } = labels(ctx, artifact)
        const clash = all.find((v) => v.version_number === number && v.loaders?.some((l) => artifact.loaders.includes(l)))
        if (clash) return { state: 'conflict', reason: `version ${number} already exists with a different file` }
        return { state: 'absent' }
    },

    request(ctx, artifact, plan, file) {
        const { display, number } = labels(ctx, artifact)
        return {
            method: 'POST',
            url: `${API}/version`,
            parts: [
                {
                    name: 'data',
                    json: {
                        project_id: plan.projectId,
                        version_number: number,
                        name: display,
                        changelog: ctx.changelog,
                        dependencies: plan.dependencies,
                        game_versions: plan.gameVersions,
                        version_type: releaseType(ctx.version),
                        loaders: artifact.loaders,
                        featured: true,
                        primary_file: 'file',
                        file_parts: ['file'],
                    },
                },
                { name: 'file', file },
            ],
        }
    },

    async upload(ctx, artifact, plan, file) {
        need(ctx, 'MODRINTH_TOKEN')
        const { method, url, parts } = this.request(ctx, artifact, plan, file)
        const answer = await ctx.http.request(method, url, { headers: auth(ctx), body: multipart(parts) })
        if (!answer.id) throw Object.assign(new Error('modrinth: upload answered without an id'), { kind: 'ambiguous' })
        return { id: answer.id }
    },

    /** Adds Minecraft versions to an uploaded version. The list is replaced, so the old ones are sent too. */
    async addGameVersion(ctx, artifact, id, gameVersion) {
        need(ctx, 'MODRINTH_TOKEN')
        const current = await ctx.http.request('GET', `${API}/version/${id}`, { headers: auth(ctx) })
        const all = list(current.game_versions, 'modrinth version')
        if (!all.length) throw new Error('modrinth: the version has no game versions, not touching it')
        if (all.includes(gameVersion)) return false
        await ctx.http.request('PATCH', `${API}/version/${id}`, {
            headers: auth(ctx), json: { game_versions: [...all, gameVersion] }, expect: 'none', idempotent: true,
        })
        return true
    },

    async hide(ctx, id) {
        need(ctx, 'MODRINTH_TOKEN')
        await ctx.http.request('PATCH', `${API}/version/${id}`, {
            headers: auth(ctx), json: { status: 'unlisted' }, expect: 'none', idempotent: true,
        })
    },
}
