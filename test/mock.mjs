// A stateful stand-in for every service the tool talks to. It stores what is uploaded, checks bodies against the
// specs and can misbehave on demand. The first path segment is the real host.
import { createHash } from 'node:crypto'
import { createServer } from 'node:http'
import { spec, violations } from './schema.mjs'

const hash = (algorithm, bytes) => createHash(algorithm).update(bytes).digest('hex')

export const GAME = ['1.20', '1.20.6', '1.21', '1.21.11', '26.1', '26.2', '26.3', '26.4', '26.4.1']
const BUKKIT_ID = (name) => 1000 + GAME.indexOf(name)
const MOD_IDS = { '26.3': 2001, '26.4': 2002, Fabric: 3001, NeoForge: 3002, Server: 4001, Client: 4002, 'Java 25': 5001 }
const MOD_TYPE = (name) => (name.startsWith('26') ? 10 : /Fabric|NeoForge/.test(name) ? 11 : /Server|Client/.test(name) ? 12 : 13)

async function parts(body, type) {
    const form = await new Response(body, { headers: { 'content-type': type } }).formData()
    const out = {}
    for (const [name, value] of form) {
        if (value.name !== undefined && value.type !== 'application/json') {
            const bytes = Buffer.from(await value.arrayBuffer())
            out[name] = { filename: value.name, bytes }
        } else out[name] = JSON.parse(typeof value === 'string' ? value : await value.text())
    }
    return out
}

export async function startMock() {
    const store = {
        modrinth: {
            project: { id: 'PROJ1', title: 'MyPlugin', description: 'Summary.', body: '', categories: [], gallery: [], icon_url: 'x', license: { id: 'MIT' } },
            versions: [], patches: [],
        },
        hangar: { project: { name: 'MyPlugin', description: 'Summary.', category: 'gameplay' }, page: '', versions: new Map(), pages: [] },
        curseforge: { files: [], moderated: false, nextId: 10450000, updates: [] },
        github: { releases: [], issues: [], nextId: 1, assets: new Map(), head: 'c0', commits: new Map(), trees: new Map(), refs: new Map(), pulls: [], files: {} },
        spigot: { id: 100001, title: 'MyPlugin', tag: 'Summary.', current_version: '0.0.1', supported_minecraft_versions: ['26.3'] },
        fill: { '26.3': 'STABLE' },
        fabric: [], neoforge: [], discord: [], dead: new Set(), badTokens: new Set(),
        // What one host alone does not know (versions, loaders), and paths that are not there.
        unknown: {}, missing: new Set(),
    }
    const requests = []
    const faults = []
    const sockets = new Set()

    function github(method, path, query, json, raw) {
        const g = store.github
        const release = (id) => g.releases.find((r) => r.id === Number(id))
        const view = (r) => ({ ...r, assets: [...g.assets.values()].filter((a) => a.release === r.id).map(({ bytes, release, ...a }) => a) })
        const rest = path.replace(/^\/repos\/[^/]+\/[^/]+/, '')
        let m
        if (method === 'GET' && (m = /^\/releases\/tags\/(.+)$/.exec(rest))) {
            const found = g.releases.find((r) => !r.draft && r.tag_name === decodeURIComponent(m[1]))
            return found ? [200, view(found)] : [404, {}]
        }
        if (method === 'GET' && rest === '/releases/latest') {
            const found = g.releases.filter((r) => !r.draft && !r.prerelease).at(-1)
            return found ? [200, view(found)] : [404, {}]
        }
        if (method === 'GET' && rest === '/releases') return [200, [...g.releases].reverse().map(view)]
        if (method === 'POST' && rest === '/releases') {
            const created = { id: g.nextId++, html_url: 'https://github.com/o/r/releases/1', prerelease: false, ...json }
            g.releases.push(created)
            return [201, view(created), violations(spec('github-release'), json)]
        }
        if ((m = /^\/releases\/assets\/(\d+)$/.exec(rest))) {
            const asset = g.assets.get(Number(m[1]))
            if (method === 'DELETE') {
                g.assets.delete(asset.id)
                return [204]
            }
            return [200, asset.bytes]
        }
        if ((m = /^\/releases\/(\d+)\/assets$/.exec(rest))) {
            if (method === 'GET') return [200, view(release(m[1])).assets]
            const id = g.nextId++
            g.assets.set(id, { id, release: Number(m[1]), name: query.get('name'), state: 'uploaded', size: raw.length, digest: `sha256:${hash('sha256', raw)}`, bytes: raw })
            return [201, { id }]
        }
        if (method === 'DELETE' && (m = /^\/releases\/(\d+)$/.exec(rest))) {
            g.releases.splice(g.releases.indexOf(release(m[1])), 1)
            for (const [key, a] of g.assets) if (a.release === Number(m[1])) g.assets.delete(key)
            return [204]
        }
        if ((m = /^\/git\/ref\/tags\/(.+)$/.exec(rest))) {
            const sha = g.tags?.[decodeURIComponent(m[1])]
            return sha ? [200, { object: { sha, type: 'commit' } }] : [404, {}]
        }
        if (method === 'PATCH' && (m = /^\/releases\/(\d+)$/.exec(rest))) {
            Object.assign(release(m[1]), json)
            return [200, view(release(m[1]))]
        }
        if (rest === '/issues' && method === 'GET') return [200, g.issues]
        if (rest === '/issues' && method === 'POST') {
            g.issues.push({ number: g.issues.length + 1, state: 'open', ...json })
            return [201, g.issues.at(-1)]
        }
        if ((m = /^\/issues\/(\d+)$/.exec(rest))) {
            Object.assign(g.issues[m[1] - 1], json)
            return [200, g.issues[m[1] - 1]]
        }
        if ((m = /^\/contents\/(.+)$/.exec(rest))) {
            const side = g.trees.get(g.commits.get(g.refs.get(query.get('ref')))?.tree)?.find((f) => f.path === decodeURIComponent(m[1]))
            return [200, { content: Buffer.from(side?.content ?? g.files[decodeURIComponent(m[1])]).toString('base64') }]
        }
        if ((m = /^\/git\/matching-refs\/heads\/(.+)$/.exec(rest))) {
            return [200, [...g.refs].filter(([name]) => name.startsWith(m[1])).map(([name, sha]) => ({ ref: `refs/heads/${name}`, object: { sha } }))]
        }
        if ((m = /^\/git\/ref\/heads\/(.+)$/.exec(rest))) {
            const sha = m[1] === 'main' ? g.head : g.refs.get(m[1])
            return sha ? [200, { object: { sha } }] : [404, {}]
        }
        if (g.unpushed && /^\/git\/commits\/[0-9a-f]{40}$/.test(rest)) return [404, {}]
        if ((m = /^\/git\/commits\/(.+)$/.exec(rest))) return [200, { sha: m[1], tree: { sha: 't0' }, message: g.commits.get(m[1])?.message ?? 'base' }]
        if (rest === '/git/trees') {
            const sha = `t${g.nextId++}`
            g.trees.set(sha, json.tree)
            return [201, { sha }]
        }
        if (rest === '/git/commits') {
            const sha = `c${g.nextId++}`
            g.commits.set(sha, json)
            return [201, { sha }]
        }
        if (rest === '/git/refs') {
            g.refs.set(json.ref.replace('refs/heads/', ''), json.sha)
            return [201, {}]
        }
        if ((m = /^\/git\/refs\/heads\/(.+)$/.exec(rest))) {
            if (m[1] === 'main' && g.protected) return [422, { message: 'protected' }]
            if (m[1] === 'main') {
                g.head = json.sha
                for (const f of g.trees.get(g.commits.get(json.sha).tree)) g.files[f.path] = f.content
            } else g.refs.set(m[1], json.sha)
            return [200, {}]
        }
        if (rest === '/pulls' && method === 'GET') return [200, g.pulls]
        if (rest === '/pulls') {
            g.pulls.push({ number: g.pulls.length + 1, ...json })
            return [201, g.pulls.at(-1)]
        }
        if ((m = /^\/pulls\/(\d+)$/.exec(rest))) {
            Object.assign(g.pulls[m[1] - 1], json)
            return [200, g.pulls[m[1] - 1]]
        }
        return [404, { message: `mock github: ${method} ${rest}` }]
    }

    async function answer(method, host, url, body, headers) {
        const path = url.pathname
        const type = headers['content-type'] ?? ''
        const json = type.startsWith('application/json') && body.length ? JSON.parse(body) : undefined
        const form = type.startsWith('multipart/') ? await parts(body, type) : undefined
        let m
        if (host === 'api.github.com' && /\/actions\/runs(\/\d+\/jobs)?$/.test(path)) {
            const runs = Object.values(store.github.runs ?? {}).flat()
            const id = /\/runs\/(\d+)\/jobs$/.exec(path)?.[1]
            const all = id ? runs.find((r) => r.id === Number(id)).jobs
                : (store.github.runs?.[url.searchParams.get('head_sha')] ?? []).map(({ jobs, ...run }) => run)
            const page = Number(url.searchParams.get('page') ?? 1)
            return [200, { total_count: all.length, [id ? 'jobs' : 'workflow_runs']: all.slice((page - 1) * 100, page * 100) }]
        }
        const game = GAME.filter((v) => !store.unknown[host]?.includes(v))
        if (store.missing.has(path)) return [404, {}]
        const guarded = method !== 'GET' || path === '/v2/user' || host === 'dev.bukkit.org'
        if (store.badTokens.has(host) && guarded) return [401, {}]
        if (host === 'api.github.com' || host === 'uploads.github.com') return github(method, path, url.searchParams, json, body)

        if (host === 'api.modrinth.com') {
            const s = store.modrinth
            const version = (id) => s.versions.find((v) => v.id === id)
            if (path === '/v2/user') return headers.authorization ? [200, { id: 'USER1' }] : [401, {}]
            if (path === '/v2/tag/game_version') return [200, game.map((v) => ({ version: v }))]
            if (path === '/v2/tag/loader') return [200, ['bukkit', 'spigot', 'paper', 'purpur', 'folia', 'fabric', 'neoforge'].filter((l) => !store.unknown[host]?.includes(l)).map((name) => ({ name }))]
            if (method === 'POST' && path === '/v2/version') {
                const bad = violations(spec('modrinth-create-version'), form.data)
                if (!headers.authorization) return [401, {}]
                if (bad.length) return [400, { bad }, bad]
                const file = form.file.bytes
                const id = `VER${s.versions.length + 1}`
                s.versions.unshift({ id, ...form.data, files: [{ filename: form.file.filename, hashes: { sha1: hash('sha1', file), sha512: hash('sha512', file) } }] })
                return [200, { id }]
            }
            if (/^\/v2\/project\/[^/]+\/version$/.test(path)) return [200, s.versions]
            if ((m = /^\/v2\/version\/([^/]+)$/.exec(path))) {
                if (method === 'GET') return [200, version(m[1])]
                s.patches.push({ id: m[1], ...json })
                Object.assign(version(m[1]), json)
                return [204, undefined, violations(spec('modrinth-edit-version'), json)]
            }
            if (/\/icon$/.test(path)) {
                s.project.icon_url = 'set'
                return [204]
            }
            if (/\/gallery$/.test(path)) {
                s.project.gallery.push({ title: url.searchParams.get('title') })
                return [204]
            }
            if (/^\/v2\/project\/[^/]+$/.test(path)) {
                if (method === 'GET') return [200, path.endsWith('/dep') ? { id: 'DEP1' } : s.project]
                s.patches.push(json)
                Object.assign(s.project, json)
                return [204, undefined, violations(spec('modrinth-edit-project'), json)]
            }
        }

        if (host === 'hangar.papermc.io') {
            const s = store.hangar
            if (path === '/api/v1/authenticate') return [200, { token: 'mock-session-token', expiresIn: 1000 }]
            if ((m = /^\/api\/v1\/platforms\/(\w+)\/versions$/.exec(path))) return [200, game.map((v) => ({ version: v, subVersions: [] }))]
            if (/\/upload$/.test(path)) {
                const bad = violations(spec('hangar-version-upload'), form.versionUpload)
                if (!headers.authorization) return [401, {}]
                if (bad.length) return [400, { bad }, bad]
                const data = form.versionUpload
                if (s.versions.has(data.version)) return [400, { message: 'version exists' }]
                const platform = data.files[0].platforms[0]
                s.versions.set(data.version, {
                    name: data.version, platformDependencies: data.platformDependencies,
                    downloads: { [platform]: { fileInfo: { sha256Hash: hash('sha256', form.files.bytes) } } },
                })
                return [200, { url: 'https://hangar.papermc.io/x' }]
            }
            if (/\/latestrelease$/.test(path)) return [200, [...s.versions.keys()].at(-1) ?? '']
            if ((m = /\/versions\/([^/]+)$/.exec(path))) {
                const found = s.versions.get(decodeURIComponent(m[1]))
                return found ? [200, found] : [404, {}]
            }
            if (/\/pages\/main\//.test(path)) return [200, s.page]
            if (/\/pages\/editmain\//.test(path)) {
                s.page = json.content
                s.pages.push(json)
                return [200, {}, violations(spec('hangar-page'), json)]
            }
            if (/^\/api\/v1\/projects\/[^/]+$/.test(path)) return [200, s.project]
        }

        if (host === 'dev.bukkit.org' || host === 'minecraft.curseforge.com') {
            const s = store.curseforge
            const bukkit = host === 'dev.bukkit.org'
            if (!headers['x-api-token']) return [401, {}]
            if (path === '/api/game/version-types') {
                return [200, bukkit ? [{ id: 1, slug: 'bukkit' }]
                    : [{ id: 10, slug: 'minecraft-26' }, { id: 11, slug: 'modloader' }, { id: 12, slug: 'environment' }, { id: 13, slug: 'java' }]]
            }
            if (path === '/api/game/versions') {
                return [200, bukkit ? game.map((name) => ({ id: BUKKIT_ID(name), name, gameVersionTypeID: 1 }))
                    : Object.entries(MOD_IDS).map(([name, id]) => ({ id, name, gameVersionTypeID: MOD_TYPE(name) }))]
            }
            const known = new Set(bukkit ? GAME.map(BUKKIT_ID) : Object.values(MOD_IDS))
            const wrong = (ids) => ids.find((id) => !known.has(id))
            if (/\/upload-file$/.test(path)) {
                const data = form.metadata
                const bad = violations(spec('curseforge-upload-file'), data)
                if (bad.length) return [400, { bad }, bad]
                if (wrong(data.gameVersions)) return [400, { errorCode: 1009, errorMessage: 'Invalid game version ID' }]
                const id = s.nextId++
                const bytes = form.file.bytes
                const listing = {
                    id, md5: hash('md5', bytes), fileName: form.file.filename, name: data.displayName,
                    downloadUrl: `https://edge.forgecdn.net/files/${Math.floor(id / 1000)}/${id % 1000}/${form.file.filename}`,
                    gameVersions: data.gameVersions, hidden: s.moderated, host,
                }
                s.files.push(listing)
                return [200, { id }]
            }
            if (/\/update-file$/.test(path)) {
                s.updates.push(form.metadata)
                return [200, { id: form.metadata.fileID }]
            }
        }
        if (host === 'api.curseforge.com') return [200, store.curseforge.files.filter((f) => !f.hidden)]
        if (host === 'api.spigotmc.org') return [200, store.spigot]
        if (host === 'fill.papermc.io') {
            if (path === '/v3/projects/paper/versions') return [200, { versions: Object.keys(store.fill).map((id) => ({ version: { id } })) }]
            const id = path.split('/')[5]
            return store.fill[id] ? [200, { id: 7, channel: store.fill[id] }] : [404, {}]
        }
        if (host === 'meta.fabricmc.net') return [200, store.fabric.map((version) => ({ version, stable: true }))]
        if (host === 'maven.neoforged.net') return [200, { versions: store.neoforge }]
        if (host === 'discord.com') {
            store.discord.push(json)
            return [204]
        }
        return [404, { message: `mock: no route ${method} ${host}${path}` }]
    }

    const server = createServer((req, res) => {
        const chunks = []
        req.on('data', (c) => chunks.push(c))
        req.on('end', async () => {
            const url = new URL(req.url, 'http://mock')
            if (url.pathname === '/probe') {
                const target = url.searchParams.get('url')
                res.writeHead(store.dead.has(target) ? 404 : 200, { 'content-type': /\.(png|gif|jpg)$/.test(target) ? 'image/png' : 'text/html' })
                return res.end()
            }
            const [, host, ...rest] = url.pathname.split('/')
            const real = new URL(`/${rest.join('/')}${url.search}`, 'http://mock')
            const entry = { method: req.method, host, path: real.pathname, headers: req.headers }
            requests.push(entry)
            let fault = faults.find((f) => f.times > 0 && f.match.test(`${req.method} ${host}${real.pathname}`))
            if (fault) fault.times--
            if (fault?.kind === 'pass') fault = undefined
            const send = (status, value, extra = {}) => {
                const binary = Buffer.isBuffer(value)
                res.writeHead(status, { 'content-type': binary ? 'application/octet-stream' : 'application/json', ...extra })
                res.end(value === undefined ? undefined : binary || typeof value === 'string' ? value : JSON.stringify(value))
            }
            // Faults that keep the server from acting. A number is that HTTP status.
            if (typeof fault?.kind === 'number') return send(fault.kind, { message: 'fault' })
            if (fault?.kind === 'lost-before') return res.socket.destroy()
            if (fault?.kind === '500-before') return send(500, {})
            if (fault?.kind === '429') return send(429, {}, { 'retry-after': '0' })
            if (fault?.kind === 'reject') return send(400, { message: 'rejected' })
            if (fault?.kind === 'redirect') return send(302, {}, { location: 'http://mock.invalid/' })
            if (fault?.kind === 'odd') return send(200, fault.value ?? {})
            try {
                const [status, value, bad] = await answer(req.method, host, real, Buffer.concat(chunks), req.headers)
                if (bad?.length) entry.violations = bad
                // Faults after the server has done the work.
                if (fault?.kind === 'lost') return res.socket.destroy()
                if (fault?.kind === 'hang') return
                if (fault?.kind === '500-after') return send(502, {})
                if (fault?.kind === 'garbage') return send(200, '<html>oops</html>')
                if (fault?.kind === 'empty') return send(200, {})
                send(status, value)
            } catch (error) {
                send(599, { mockBug: error.stack })
            }
        })
    })
    server.on('connection', (socket) => {
        sockets.add(socket)
        socket.on('close', () => sockets.delete(socket))
    })
    const listen = () => new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
    await listen()
    // `fetch` refuses this port ("bad port"), and a system may be set up to hand it out.
    while (server.address().port === 10080) {
        await new Promise((resolve) => server.close(resolve))
        await listen()
    }

    return {
        url: `http://127.0.0.1:${server.address().port}`,
        store,
        requests,
        fault: (match, kind, times = 1, value) => faults.push({ match, kind, times, value }),
        uploads: (platform) => requests.filter((r) => r.method === 'POST' && {
            modrinth: () => r.host === 'api.modrinth.com' && r.path === '/v2/version',
            hangar: () => r.path.endsWith('/upload'),
            curseforge: () => r.path.endsWith('/upload-file'),
        }[platform]()),
        violations: () => requests.flatMap((r) => r.violations ?? []),
        close: () => {
            for (const socket of sockets) socket.destroy()
            server.close()
        },
    }
}
