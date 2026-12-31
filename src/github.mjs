// GitHub REST: the release (source of truth for the files and the publish state), issues and commits.
import { list } from './platforms/common.mjs'

const API = 'https://api.github.com'
const STATE = /\n*<!-- shipwright-state ([A-Za-z0-9_-]+) -->/

export function repository(ctx) {
    const repo = ctx.config.platforms.github?.repository ?? ctx.env.GITHUB_REPOSITORY
    if (!/^[\w.-]+\/[\w.-]+$/.test(repo ?? '')) throw new Error('set platforms.github.repository or GITHUB_REPOSITORY to owner/name')
    return repo
}

export function headers(ctx) {
    const token = ctx.env.GITHUB_TOKEN
    return { 'x-github-api-version': '2022-11-28', ...(token ? { authorization: `Bearer ${token}` } : {}) }
}

export function gh(ctx) {
    const base = `${API}/repos/${repository(ctx)}`
    const call = (method, path, options = {}) => ctx.http.request(method, base + path, { headers: headers(ctx), ...options })
    const find = (path) => ctx.http.find(base + path, { headers: headers(ctx) })
    return { base, call, find }
}

export async function findRelease(ctx, tag) {
    const { find, call } = gh(ctx)
    const published = await find(`/releases/tags/${encodeURIComponent(tag)}`)
    if (published) return published
    // Drafts are only visible in the list, and only with a token that may write.
    return list(await call('GET', '/releases?per_page=100'), 'releases').find((r) => r.tag_name === tag)
}

export async function ensureRelease(ctx, tag, name, body) {
    const existing = await findRelease(ctx, tag)
    if (existing) return existing
    try {
        return await gh(ctx).call('POST', '/releases', {
            json: {
                tag_name: tag, name, body, draft: true,
                ...(ctx.env.GITHUB_SHA ? { target_commitish: ctx.env.GITHUB_SHA } : {}),
            },
        })
    } catch (error) {
        const created = error.kind === 'ambiguous' ? await findRelease(ctx, tag) : undefined
        if (created) return created
        throw error
    }
}

export const releases = async (ctx) => list(await gh(ctx).call('GET', '/releases?per_page=30'), 'releases')

/** The commit a tag names, or undefined without such a tag. */
export async function tagCommit(ctx, tag) {
    const { find, call } = gh(ctx)
    const ref = await find(`/git/ref/tags/${encodeURIComponent(tag)}`)
    if (!ref) return undefined
    return ref.object.type === 'tag' ? (await call('GET', `/git/tags/${ref.object.sha}`)).object.sha : ref.object.sha
}

export const assets = async (ctx, releaseId) =>
    list(await gh(ctx).call('GET', `/releases/${releaseId}/assets?per_page=100`), 'release assets')

export async function uploadAsset(ctx, releaseId, file) {
    const url = `https://uploads.github.com/repos/${repository(ctx)}/releases/${releaseId}/assets?name=${encodeURIComponent(file.name)}`
    try {
        await ctx.http.request('POST', url, {
            headers: { ...headers(ctx), 'content-type': 'application/java-archive' }, body: file.bytes,
        })
    } catch (error) {
        const there = (await assets(ctx, releaseId)).find((a) => a.name === file.name && a.state === 'uploaded')
        if (there?.digest !== `sha256:${file.sha256}`) throw error
    }
}

export const downloadAsset = (ctx, asset) =>
    ctx.http.download(`${gh(ctx).base}/releases/assets/${asset.id}`, headers(ctx))

export const patchRelease = (ctx, id, json) => gh(ctx).call('PATCH', `/releases/${id}`, { json, idempotent: true })

export const readState = (body) => {
    const found = STATE.exec(body ?? '')
    return found ? JSON.parse(Buffer.from(found[1], 'base64url').toString()) : undefined
}

export const writeState = (body, state) =>
    `${(body ?? '').replace(STATE, '')}\n\n<!-- shipwright-state ${Buffer.from(JSON.stringify(state)).toString('base64url')} -->`

// ---- issues: one per subject, updated in place and closed again

const marker = (key) => `<!-- shipwright-issue ${key} -->`

async function issueFor(ctx, key) {
    const all = list(await gh(ctx).call('GET', '/issues?labels=shipwright&state=all&per_page=100'), 'issues')
    return all.find((i) => !i.pull_request && i.body?.includes(marker(key)))
}

export async function upsertIssue(ctx, key, title, text) {
    const body = `${text.slice(0, 60_000)}\n\n${marker(key)}`
    const existing = await issueFor(ctx, key)
    if (!existing) {
        await gh(ctx).call('POST', '/issues', { json: { title, body, labels: ['shipwright'] } })
        return 'opened'
    }
    // Unchanged means silent, also when a person closed it.
    if (existing.body.replace(/\r\n/g, '\n').trim() === body.trim()) return 'unchanged'
    await gh(ctx).call('PATCH', `/issues/${existing.number}`, { json: { title, body, state: 'open' }, idempotent: true })
    return 'updated'
}

export async function closeIssue(ctx, key) {
    const existing = await issueFor(ctx, key)
    if (!existing || existing.state === 'closed') return 'none'
    await gh(ctx).call('PATCH', `/issues/${existing.number}`, { json: { state: 'closed', state_reason: 'completed' }, idempotent: true })
    return 'closed'
}

// ---- commits without a git credential

/** Commits `files` ({path: content}) onto `branch`, based on `base`. Returns the commit sha. */
export async function commitFiles(ctx, { base, branch, message, files, force = false }) {
    const { call, find } = gh(ctx)
    const head = await call('GET', `/git/ref/heads/${base}`)
    const parent = await call('GET', `/git/commits/${head.object.sha}`)
    const tree = await call('POST', '/git/trees', {
        json: {
            base_tree: parent.tree.sha,
            tree: Object.entries(files).map(([path, content]) => ({ path, mode: '100644', type: 'blob', content })),
        },
    })
    const commit = await call('POST', '/git/commits', { json: { message, tree: tree.sha, parents: [head.object.sha] } })
    if (branch !== base && !(await find(`/git/ref/heads/${branch}`))) {
        await call('POST', '/git/refs', { json: { ref: `refs/heads/${branch}`, sha: commit.sha } })
    } else {
        await call('PATCH', `/git/refs/heads/${branch}`, { json: { sha: commit.sha, force }, idempotent: true })
    }
    return commit.sha
}
