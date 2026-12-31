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

export function releaseType(version) {
    if (/-alpha/i.test(version)) return 'alpha'
    return /-(beta|rc|pre)/i.test(version) ? 'beta' : 'release'
}

export function need(ctx, name) {
    const value = ctx.env[name]
    if (!value) throw new Error(`${name} is not set`)
    return value
}

/** A list is only trusted when it is a list: an odd answer must never read as "nothing there". */
export function list(value, what) {
    if (!Array.isArray(value)) throw Object.assign(new Error(`${what}: expected a list, got something else`), { kind: 'ambiguous' })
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
