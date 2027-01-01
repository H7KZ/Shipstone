// Loads shipstone.json, the one source of truth, and everything it points at.
import { existsSync, readFileSync, realpathSync } from 'node:fs'
import { isAbsolute, join, relative, resolve } from 'node:path'
import { CONFIG_FILE } from './brand.mjs'

const KINDS = ['plugin', 'fabric', 'neoforge', 'forge']
const KEYS = {
    '': ['$schema', 'name', 'version', 'tag', 'changelog', 'artifacts', 'supportedVersions', 'java', 'dependencies', 'listing', 'platforms', 'sync', 'requiredChecks', 'releaseChecks', 'releaseChecksJob'],
    version: ['file', 'pattern', 'files'],
    listing: ['name', 'summary', 'description', 'links', 'license', 'icon', 'gallery', 'overrides'],
    platforms: ['github', 'modrinth', 'hangar', 'curseforge', 'spigot'],
    sync: ['overwrite', 'maxWrites'],
    'platforms.github': ['repository'],
    'platforms.modrinth': ['project', 'categories'],
    'platforms.hangar': ['project', 'channel', 'category'],
    'platforms.curseforge': ['projectId', 'type', 'slug'],
    'platforms.spigot': ['resourceId'],
}

function known(object, path) {
    if (object === undefined) return
    if (typeof object !== 'object' || object === null || Array.isArray(object)) throw new Error(`${path || 'config'} must be an object`)
    for (const key of Object.keys(object)) {
        if (!KEYS[path].includes(key)) throw new Error(`unknown key "${path ? path + '.' : ''}${key}" in ${CONFIG_FILE}`)
    }
}

const need = (condition, message) => {
    if (!condition) throw new Error(`${CONFIG_FILE}: ${message}`)
}

/** A path named by the config, which must stay inside the repository (links included). */
export function inside(root, path) {
    const full = resolve(root, path)
    const real = existsSync(full) ? realpathSync(full) : full
    const base = existsSync(full) ? realpathSync(root) : resolve(root)
    const rel = relative(base, real)
    need(rel !== '' && !rel.startsWith('..') && !isAbsolute(rel), `path leaves the repository: ${path}`)
    return full
}

export const read = (root, path) => readFileSync(inside(root, path), 'utf8')

export function loadConfig(root, file = CONFIG_FILE) {
    const config = JSON.parse(read(root, file))
    known(config, '')
    for (const path of ['version', 'listing', 'sync']) known(config[path], path)
    known(config.platforms, 'platforms')
    for (const name of Object.keys(config.platforms ?? {})) known(config.platforms[name], `platforms.${name}`)

    need(config.name, '"name" is required')
    need(config.version?.file && config.version?.pattern, '"version.file" and "version.pattern" are required')
    need(Array.isArray(config.artifacts), '"artifacts" is required (empty for a library that only prepares releases)')
    const ids = new Set()
    for (const artifact of config.artifacts) {
        need(/^[a-z0-9-]+$/.test(artifact.id ?? ''), 'every artifact needs an "id" of a-z, 0-9 and -')
        need(!ids.has(artifact.id), `two artifacts have the id ${artifact.id}`)
        ids.add(artifact.id)
        need(artifact.path, `artifact ${artifact.id} needs a "path"`)
        need(KINDS.includes(artifact.kind), `artifact ${artifact.id}: "kind" is one of ${KINDS.join(', ')}`)
        need(artifact.loaders?.length, `artifact ${artifact.id} needs "loaders"`)
    }
    need((config.listing?.gallery ?? []).every((g) => g.title && g.file), 'every "listing.gallery" entry needs "file" and "title"')
    const checks = config.requiredChecks
    need(checks === undefined || (Array.isArray(checks) && checks.every((c) => typeof c === 'string' && c && !c.includes('*'))),
        '"requiredChecks" is a list of exact job names, e.g. "e2e / e2e paper@26.3"; there are no wildcards')
    const releaseChecks = config.releaseChecks
    need(releaseChecks === undefined || (Array.isArray(releaseChecks) && releaseChecks.length), '"releaseChecks" is a list of checks')
    for (const check of releaseChecks ?? []) {
        for (const key of Object.keys(check ?? {})) need(['name', 'preset', 'tool', 'run', 'args', 'onFail', 'minutes', 'env'].includes(key), `unknown key "releaseChecks.${key}"`)
        need(check.env === undefined || (Array.isArray(check.env) && check.env.every((n) => typeof n === 'string')), '"releaseChecks.env" is a list of variable names')
        need(check?.preset ? ['configstone', 'jarstone'].includes(check.preset) : check?.name, 'every release check needs a "name", or a "preset": configstone or jarstone')
        need(check.preset ? check.tool && !check.run : Array.isArray(check.run) && check.run.length && check.run.every((a) => typeof a === 'string'),
            `release check ${check.name ?? check.preset}: a preset needs "tool" (the checker's file in the repository), any other check needs "run" as a list, e.g. ["node", "check.mjs"]`)
        // A string would be spread into single letters, and a checker that ignores them passes.
        need(check.args === undefined || (check.preset && Array.isArray(check.args) && check.args.every((a) => typeof a === 'string')),
            `release check ${check.name ?? check.preset}: "args" is a list of texts for a preset; any other check puts them in "run"`)
        need(check.preset || check.tool === undefined, `release check ${check.name}: "tool" is only for a preset`)
        need(check.minutes === undefined || (typeof check.minutes === 'number' && check.minutes > 0), `release check ${check.name ?? check.preset}: "minutes" is a positive number`)
        need([undefined, 'block', 'warn'].includes(check.onFail),`release check ${check.name ?? check.preset}: "onFail" is "block" or "warn"`)
    }
    need(config.releaseChecksJob === undefined || (typeof config.releaseChecksJob === 'string' && config.releaseChecksJob), '"releaseChecksJob" is a job name')
    need(config.releaseChecksJob === undefined || releaseChecks, '"releaseChecksJob" does nothing without "releaseChecks"')
    const platforms = config.platforms ?? {}
    need(!platforms.modrinth || platforms.modrinth.project, 'platforms.modrinth needs "project"')
    need(!platforms.hangar || /^[A-Za-z0-9_-]+$/.test(platforms.hangar.project ?? ''), 'platforms.hangar needs "project"')
    need(!platforms.curseforge || (Number.isInteger(platforms.curseforge.projectId) && ['mod', 'bukkit'].includes(platforms.curseforge.type)),
        'platforms.curseforge needs a numeric "projectId" and "type": "mod" or "bukkit"')
    need(!platforms.spigot || Number.isInteger(platforms.spigot.resourceId), 'platforms.spigot needs a numeric "resourceId"')
    return { ...config, platforms, tag: config.tag ?? 'v{version}' }
}

/** Every match of a one-group pattern, as [start, end] of the group. */
export function matches(text, pattern) {
    const found = [...text.matchAll(new RegExp(pattern, 'gmd'))]
    if (!found.length || found.some((m) => !m.indices[1])) throw new Error(`pattern ${pattern} matched nothing`)
    return found.map((m) => ({ value: m[1], at: m.indices[1] }))
}

export const VERSION_SHAPE = /^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$/

export function currentVersion(root, config) {
    const { file, pattern } = config.version
    const value = matches(read(root, file), pattern)[0].value
    if (!VERSION_SHAPE.test(value)) throw new Error(`${file} holds "${value}", which is not a release version`)
    return value
}

export const tagFor = (config, version) => config.tag.replace('{version}', version)

/** The Minecraft versions the maintainer declares supported. A new one is added only by a green run. */
export function supportedVersions(root, config, artifact) {
    if (artifact?.gameVersions) return artifact.gameVersions
    const file = config.supportedVersions ?? 'supported-versions.json'
    const list = JSON.parse(read(root, file)).declared
    if (!Array.isArray(list) || !list.length || !list.every((v) => /^\d+(\.\d+){1,2}$/.test(v))) {
        throw new Error(`${file} must hold {"declared": ["1.21.11", ...]}`)
    }
    return list
}

/** The CHANGELOG section of one version, without its heading. */
export function changelogFor(root, config, version) {
    const file = config.changelog ?? 'CHANGELOG.md'
    if (!existsSync(join(root, file))) return undefined
    const lines = read(root, file).split(/\r?\n/)
    const start = lines.findIndex((l) => /^## /.test(l) && l.replace(/^## \[?v?/, '').split(/[\]\s]/)[0] === version)
    if (start < 0) return undefined
    const end = lines.findIndex((l, i) => i > start && /^## /.test(l))
    return lines.slice(start + 1, end < 0 ? undefined : end).join('\n').trim() || undefined
}

export function artifactPath(root, artifact, version) {
    return inside(root, artifact.path.replaceAll('{version}', version))
}
