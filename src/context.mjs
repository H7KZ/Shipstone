// Everything one command needs, and the files it works on.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { basename, join, resolve } from 'node:path'
import { CONFIG_FILE, WORK_DIR } from './brand.mjs'
import { artifactPath, changelogFor, currentVersion, loadConfig, supportedVersions, tagFor } from './config.mjs'
import { createHttp } from './http.mjs'
import { checkJar, hashes } from './jar.mjs'
import { curseforge } from './platforms/curseforge.mjs'
import { hangar } from './platforms/hangar.mjs'
import { modrinth } from './platforms/modrinth.mjs'

export const STORES = [modrinth, hangar, curseforge]
const SECRET_NAMES = ['GITHUB_TOKEN', 'MODRINTH_TOKEN', 'HANGAR_API_KEY', 'CURSEFORGE_TOKEN', 'DISCORD_WEBHOOK']

/** A store that fits no artifact would never get a file, and every command would stay green about it. */
function everyStoreFits(config) {
    const takes = { ...Object.fromEntries(STORES.map((s) => [s.id, (a) => s.supports({ config }, a)])), spigot: (a) => a.kind === 'plugin' }
    for (const [id, fits] of Object.entries(takes)) {
        // Without any artifact the project only prepares releases; `loadArtifacts` refuses to publish it.
        if (!config.platforms[id] || !config.artifacts.length || config.artifacts.some(fits)) continue
        throw new Error(`${CONFIG_FILE}: platforms.${id} fits no artifact, so it would never get a file: ` +
            (id === 'curseforge' ? '"type" is "bukkit" for plugins and "mod" for mods' : 'take it out, or correct "kind" and "loaders" of the artifact'))
    }
}

export function createContext({ root = '.', config: file, env = process.env, version, log = console.log, httpOptions } = {}) {
    const base = resolve(root)
    const config = loadConfig(base, file)
    everyStoreFits(config)
    const secrets = SECRET_NAMES.map((n) => env[n]).filter(Boolean)
    const release = version ?? currentVersion(base, config)
    // A webhook address is a secret in its parts too: with the query cut off, and its last path segment.
    const hook = env.DISCORD_WEBHOOK?.split('?')[0]
    if (hook) secrets.push(hook, hook.split('/').at(-1))
    return {
        root: base,
        config,
        env,
        secrets,
        http: createHttp({ env, secrets, ...httpOptions }),
        version: release,
        tag: tagFor(config, release),
        changelog: changelogFor(base, config, release),
        log: (line) => log(secrets.reduce((out, s) => out.replaceAll(s, '***'), line)),
    }
}

export function fileOf(name, bytes) {
    return { name, bytes, ...hashes(bytes) }
}

/** `sha256sum` output from the build job: the publish job accepts only exactly these files. */
function expected(path) {
    const map = new Map()
    for (const line of readFileSync(path, 'utf8').split(/\r?\n/)) {
        const found = /^([0-9a-f]{64})[ *]+(.+)$/.exec(line.trim())
        if (found) map.set(basename(found[2]), found[1])
    }
    return map
}

export function loadArtifacts(ctx, { expect } = {}) {
    if (!ctx.config.artifacts.length && STORES.some((s) => ctx.config.platforms[s.id])) {
        throw new Error('"artifacts" is empty, so there is no file for the stores under "platforms"')
    }
    const sums = expect ? expected(expect) : undefined
    return ctx.config.artifacts.map((artifact) => {
        const path = artifactPath(ctx.root, artifact, ctx.version)
        if (!existsSync(path)) throw new Error(`the built file is missing: ${path}`)
        const file = fileOf(basename(path), readFileSync(path))
        if (sums && sums.get(file.name) !== file.sha256) throw new Error(`${file.name} is not the file the build job produced`)
        checkJar(file.bytes, artifact.kind, ctx.version)
        return { artifact, file }
    })
}

export const gameVersionsOf = (ctx, artifact) => supportedVersions(ctx.root, ctx.config, artifact)

export function workFile(ctx, name, content) {
    const dir = join(ctx.root, WORK_DIR)
    mkdirSync(dir, { recursive: true })
    const path = join(dir, name)
    writeFileSync(path, content)
    return path
}
