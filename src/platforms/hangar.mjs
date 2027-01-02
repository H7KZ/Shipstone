// Hangar public API v1: https://hangar.papermc.io/api-docs . The internal API is deliberately not used.
import { PLUGIN_LOADERS, labels, list, multipart, need, releaseType, unclear, versionsFrom } from './common.mjs'

export const API = 'https://hangar.papermc.io/api/v1'

export async function session(ctx) {
    const key = need(ctx, 'HANGAR_API_KEY')
    const answer = await ctx.http.request('POST', `${API}/authenticate?apiKey=${encodeURIComponent(key)}`, { idempotent: true })
    if (!answer.token) throw unclear('hangar: authentication answered without a token')
    ctx.secrets.push(answer.token)
    return { authorization: answer.token }
}

const reading = async (ctx) => (ctx.env.HANGAR_API_KEY ? session(ctx) : {})
const slug = (ctx) => ctx.config.platforms.hangar.project

function platformOf(artifact) {
    if (artifact.loaders.includes('velocity')) return 'VELOCITY'
    if (artifact.loaders.includes('waterfall')) return 'WATERFALL'
    return 'PAPER'
}

export const hangar = {
    id: 'hangar',
    token: 'HANGAR_API_KEY',
    authoritative: true,
    supports: (ctx, artifact) =>
        artifact.kind === 'plugin' && artifact.loaders.some((l) => [...PLUGIN_LOADERS, 'velocity', 'waterfall'].includes(l)),

    async preflight(ctx, artifact, gameVersions) {
        const platform = platformOf(artifact)
        // Velocity and Waterfall have their own version lines, so they need "gameVersions" on the artifact.
        if (platform !== 'PAPER' && !artifact.gameVersions) throw new Error(`hangar: set "gameVersions" on ${artifact.id} to ${platform} versions`)
        const answer = list(await ctx.http.request('GET', `${API}/platforms/${platform}/versions`), 'hangar platform versions')
        const known = new Set(answer.flatMap((v) => [v.version, ...(v.subVersions ?? [])]))
        const unknown = gameVersions.filter((v) => !known.has(v))
        if (unknown.length) throw new Error(`hangar does not know the ${platform} versions ${unknown.join(', ')}: wait until it does, or change ${versionsFrom(ctx, artifact)}`)
        return { platform, gameVersions }
    },

    async authorize(ctx) {
        await session(ctx)
    },

    async claimed(ctx, artifact) {
        const headers = await reading(ctx)
        const newest = await ctx.http.find(`${API}/projects/${slug(ctx)}/latestrelease`, { headers: { ...headers, accept: '*/*' }, expect: 'text' })
        if (!newest?.trim() || newest.trim() === labels(ctx, artifact).number) return undefined
        const found = await ctx.http.find(`${API}/projects/${slug(ctx)}/versions/${encodeURIComponent(newest.trim())}`, { headers })
        return found?.platformDependencies?.[platformOf(artifact)]
    },

    async find(ctx, artifact, plan, file) {
        const { number } = labels(ctx, artifact)
        const headers = await reading(ctx)
        const found = await ctx.http.find(`${API}/projects/${slug(ctx)}/versions/${encodeURIComponent(number)}`, { headers })
        if (!found) {
            // A wrong project name also answers 404; make sure the project itself is there.
            if (!(await ctx.http.find(`${API}/projects/${slug(ctx)}`, { headers }))) {
                throw new Error(`hangar has no project "${slug(ctx)}": correct platforms.hangar.project`)
            }
            return { state: 'absent' }
        }
        if (!found.name) throw unclear('hangar: the version answer has no name')
        const download = found.downloads?.[plan.platform]
        if (!download) return { state: 'conflict', reason: `version ${number} exists without a ${plan.platform} file` }
        if (download.fileInfo?.sha256Hash !== file.sha256) return { state: 'conflict', reason: `version ${number} already exists with a different file` }
        return { state: 'present', id: found.name, gameVersions: found.platformDependencies?.[plan.platform] ?? [] }
    },

    request(ctx, artifact, plan, file) {
        const { number } = labels(ctx, artifact)
        const config = ctx.config.platforms.hangar
        const byType = { release: config.channel ?? 'Release', beta: 'Beta', alpha: 'Alpha' }
        return {
            method: 'POST',
            url: `${API}/projects/${slug(ctx)}/upload`,
            parts: [
                {
                    name: 'versionUpload',
                    json: {
                        version: number,
                        channel: byType[releaseType(ctx.version)],
                        description: ctx.changelog,
                        files: [{ platforms: [plan.platform] }],
                        platformDependencies: { [plan.platform]: plan.gameVersions },
                        pluginDependencies: {
                            [plan.platform]: (ctx.config.dependencies ?? []).map((d) => ({
                                name: d.name,
                                required: !!d.required,
                                platform: plan.platform,
                                ...(d.url ? { externalUrl: d.url } : {}),
                            })),
                        },
                    },
                },
                { name: 'files', file },
            ],
        }
    },

    async upload(ctx, artifact, plan, file) {
        const headers = await session(ctx)
        const { method, url, parts } = this.request(ctx, artifact, plan, file)
        const answer = await ctx.http.request(method, url, { headers, body: multipart(parts) })
        if (!answer.url) throw Object.assign(new Error('hangar: upload answered without a url'), { kind: 'ambiguous' })
        return { id: labels(ctx, artifact).number }
    },
}
