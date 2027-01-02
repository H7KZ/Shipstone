// What every store adapter shares.
export const PLUGIN_LOADERS = ['bukkit', 'spigot', 'paper', 'purpur', 'folia']

export function labels(ctx, artifact) {
    const many = ctx.config.artifacts.length > 1
    return {
        display: `${ctx.config.name} v${ctx.version}${many ? ` (${artifact.id})` : ''}`,
        // Stores that key on the version string need one per jar.
        number: many ? `${ctx.version}+${artifact.id}` : ctx.version,
    }
}

/** A suffix nobody can place (-SNAPSHOT, -dev, -1) must not go out as a stable release. */
export function releaseType(version) {
    const suffix = version.replace(/^[^-]*/, '')
    if (!suffix) return 'release'
    const known = /^-(alpha|beta|rc|pre)([.-]?\d+)*$/i.exec(suffix)
    if (!known) throw new Error(`"${version}" is not a version to release: after the numbers only alpha, beta, rc or pre with a number may follow`)
    return known[1].toLowerCase() === 'alpha' ? 'alpha' : 'beta'
}

export function need(ctx, name) {
    const value = ctx.env[name]
    if (!value) throw new Error(`${name} is not set`)
    return value
}

/** An answer that proves nothing: the store may well say something else in a minute. */
export const unclear = (message) => Object.assign(new Error(message), { kind: 'ambiguous' })

/** No clear answer now: down, unreadable or rate limited. Anything else is certain. */
export const isUnclear = (error) => error.kind === 'ambiguous' || error.status === 429

/** Asks every question, so that one without an answer does not hide a certain refusal behind it. */
export async function askAll(...questions) {
    const answers = []
    const failed = []
    for (const question of questions) {
        try {
            answers.push(await question())
        } catch (error) {
            failed.push(error)
        }
    }
    if (failed.length) throw failed.find((error) => !isUnclear(error)) ?? failed[0]
    return answers
}

/** Where the Minecraft versions of an artifact are written, for a message that says what to change. */
export const versionsFrom = (ctx, artifact) =>
    artifact.gameVersions ? `"gameVersions" of ${artifact.id}` : `"declared" in ${ctx.config.supportedVersions ?? 'supported-versions.json'}`

/** A list is only trusted when it is a list: an odd answer must never read as "nothing there". */
export function list(value, what) {
    if (!Array.isArray(value)) throw unclear(`${what}: expected a list, got something else`)
    return value
}

export function multipart(parts) {
    const form = new FormData()
    for (const part of parts) {
        if (part.file) form.append(part.name, new Blob([part.file.bytes], { type: 'application/java-archive' }), part.file.name)
        else form.append(part.name, new Blob([JSON.stringify(part.json)], { type: 'application/json' }))
    }
    return form
}
