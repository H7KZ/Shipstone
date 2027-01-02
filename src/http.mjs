// All network access. Tokens can only travel to the hosts listed here, redirects are never followed with headers,
// and a write is sent exactly once: deciding whether to send it again is the publisher's job.
import { USER_AGENT } from './brand.mjs'

const HOSTS = new Set([
    'api.github.com', 'uploads.github.com', 'api.modrinth.com', 'hangar.papermc.io', 'minecraft.curseforge.com',
    'dev.bukkit.org', 'api.curseforge.com', 'api.spigotmc.org', 'fill.papermc.io', 'meta.fabricmc.net',
    'maven.neoforged.net', 'discord.com',
])

/** `rejected` = the server did not act. `ambiguous` = it may or may not have acted. */
export class HttpError extends Error {
    constructor(kind, message, status = 0, retryAfter = 0) {
        super(message)
        this.kind = kind
        this.status = status
        this.retryAfter = retryAfter
    }
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

export function mockBase(env) {
    const base = env.SHIPSTONE_MOCK
    if (!base) return undefined
    // A redirect target anywhere else would receive the tokens.
    if (!/^http:\/\/127\.0\.0\.1:\d+$/.test(base)) throw new Error('SHIPSTONE_MOCK must be http://127.0.0.1:<port>')
    return base
}

export function createHttp({ env = {}, secrets = [], timeoutMs = 60_000, retryDelayMs = 2000 } = {}) {
    const mock = mockBase(env)
    const hidden = () => secrets.filter((s) => typeof s === 'string' && s.length > 3)
    const redact = (text) => hidden().reduce((out, secret) => out.replaceAll(secret, '***'), String(text))

    function target(url) {
        const parsed = new URL(url)
        if (parsed.protocol !== 'https:' || !HOSTS.has(parsed.hostname)) throw new Error(`refusing to call ${parsed.host}`)
        return mock ? `${mock}/${parsed.host}${parsed.pathname}${parsed.search}` : parsed.href
    }

    async function once(method, url, { headers = {}, body, json, expect = 'json', deadline = Infinity }) {
        // Whoever reads a 401 or 403 has to know whether a token was there to be refused, and whose.
        const { hostname, searchParams } = new URL(url)
        const signedIn = Boolean(headers.authorization || headers['x-api-token'] || searchParams.has('apiKey'))
        const where = `${method} ${redact(url).replace(/\?.*/, '')}`
        const left = Math.min(timeoutMs, deadline - Date.now())
        if (left <= 0) throw new HttpError('ambiguous', `${where}: no answer in the time given`)
        const init = {
            method,
            headers: { 'user-agent': USER_AGENT, accept: expect === 'text' ? '*/*' : 'application/json', ...headers },
            redirect: 'manual',
            signal: AbortSignal.timeout(Math.ceil(left)),
        }
        if (json !== undefined) {
            init.headers['content-type'] = 'application/json'
            init.body = JSON.stringify(json)
        } else if (body !== undefined) init.body = body

        const address = target(url)
        let response, text
        try {
            response = await fetch(address, init)
            text = await response.text()
        } catch (error) {
            throw new HttpError('ambiguous', `${where}: no answer (${error.name})`)
        }
        const status = response.status
        if (status === 429) {
            const wait = Number(response.headers.get('retry-after') ?? response.headers.get('x-ratelimit-reset') ?? 0)
            throw new HttpError('rejected', `${where}: rate limited`, 429, wait)
        }
        if (status >= 500 || status === 408) throw new HttpError('ambiguous', `${where}: HTTP ${status}`, status)
        if (status >= 300) {
            throw Object.assign(new HttpError('rejected', `${where}: HTTP ${status} ${redact(text).slice(0, 300)}`, status), { signedIn, host: hostname })
        }
        if (expect === 'none') return undefined
        if (expect === 'text') return text
        try {
            const parsed = JSON.parse(text)
            if (parsed === null || typeof parsed !== 'object') throw new Error('not an object')
            return parsed
        } catch {
            throw new HttpError('ambiguous', `${where}: HTTP ${status} with an unreadable body`, status)
        }
    }

    return {
        redact,
        /** Reads retry on rate limits and server errors; writes never do unless the caller says they are idempotent. */
        async request(method, url, options = {}) {
            const attempts = method === 'GET' || options.idempotent ? 3 : 1
            const left = () => (options.deadline ?? Infinity) - Date.now()
            for (let attempt = 1; ; attempt++) {
                try {
                    return await once(method, url, options)
                } catch (error) {
                    const again = error.kind === 'ambiguous' || error.status === 429
                    if (attempt >= attempts || !again || left() <= 0) throw error
                    await sleep(Math.min(error.retryAfter * 1000 || retryDelayMs * attempt, 60_000, left()))
                }
            }
        },
        /** The same access for a limited time: `eachMs` for one request with its retries, and nothing after `deadline`. */
        until(deadline, eachMs) {
            return { ...this, request: (method, url, options) => this.request(method, url, { ...options, deadline: Math.min(deadline, Date.now() + eachMs) }) }
        },
        /** GET that answers undefined for "does not exist". */
        async find(url, options) {
            try {
                return await this.request('GET', url, options)
            } catch (error) {
                if (error.status === 404) return undefined
                throw error
            }
        },
        /** Public download (release assets): follows redirects without any credential. */
        async download(url, headers = {}) {
            const first = await fetch(target(url), {
                headers: { 'user-agent': USER_AGENT, accept: 'application/octet-stream', ...headers },
                redirect: 'manual',
                signal: AbortSignal.timeout(timeoutMs),
            })
            let response = first
            const location = first.headers.get('location')
            if (first.status >= 300 && first.status < 400 && location) {
                const next = new URL(location, url)
                if (next.protocol !== 'https:' && !mock) throw new Error('insecure redirect')
                response = await fetch(next, { headers: { 'user-agent': USER_AGENT }, signal: AbortSignal.timeout(timeoutMs) })
            }
            if (!response.ok) throw new HttpError('rejected', `download failed: HTTP ${response.status}`, response.status)
            return Buffer.from(await response.arrayBuffer())
        },
        /** Is a link from the listing alive? No credentials, any https host. */
        async probe(url) {
            const address = mock ? `${mock}/probe?url=${encodeURIComponent(url)}` : url
            for (const method of ['HEAD', 'GET']) {
                try {
                    const response = await fetch(address, {
                        method, headers: { 'user-agent': USER_AGENT }, signal: AbortSignal.timeout(20_000),
                    })
                    await response.body?.cancel()
                    if (response.ok) return { ok: true, type: response.headers.get('content-type') ?? '' }
                    if (method === 'GET') return { ok: false, status: response.status }
                } catch {
                    if (method === 'GET') return { ok: false, status: 0 }
                }
            }
        },
    }
}
