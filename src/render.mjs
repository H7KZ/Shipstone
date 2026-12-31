// Turns the one listing source into each store's text, within its limits.
import { read } from './config.mjs'

export function listingFor(ctx, platform) {
    const listing = ctx.config.listing ?? {}
    const merged = { ...listing, ...listing.overrides?.[platform] }
    merged.name ??= ctx.config.name
    merged.links ??= {}
    merged.text = merged.description ? read(ctx.root, merged.description).replace(/\r\n/g, '\n').trim() : undefined
    if (platform === 'spigot' && merged.text && !merged.description.endsWith('.bbcode')) merged.text = bbcode(merged.text)
    return merged
}

// Published limits; where a store publishes none, nothing is checked.
const LIMITS = {
    modrinth: { name: [3, 64], summary: [3, 255], text: [1, 65536] },
    hangar: { name: [3, 28], summary: [1, 120], text: [15, 75000] },
}

export function limitErrors(platform, listing) {
    const errors = []
    for (const [field, [min, max]] of Object.entries(LIMITS[platform] ?? {})) {
        const value = listing[field]
        if (value !== undefined && (value.length < min || value.length > max)) {
            errors.push(`${platform} ${field}: ${value.length} characters, allowed ${min}-${max}`)
        }
    }
    return errors
}

function inline(line) {
    const code = []
    // Code spans keep their characters; they are put back after the other rules.
    let out = line.replace(/`([^`]+)`/g, (_, c) => `\u0000${code.push(c) - 1}\u0000`)
    out = out
        .replace(/\[!\[[^\]]*\]\(([^)\s]+)[^)]*\)\]\(([^)\s]+)\)/g, '[URL=$2][IMG]$1[/IMG][/URL]')
        .replace(/!\[[^\]]*\]\(([^)\s]+)[^)]*\)/g, '[IMG]$1[/IMG]')
        .replace(/\[([^\]]+)\]\(([^)\s]+)[^)]*\)/g, '[URL=$2]$1[/URL]')
        .replace(/\*\*([^*]+)\*\*/g, '[B]$1[/B]')
        .replace(/(^|[^*\w])\*([^*\s][^*]*)\*(?!\w)/g, '$1[I]$2[/I]')
    return out.replace(/\u0000(\d+)\u0000/g, (_, i) => `[FONT=courier new]${code[i]}[/FONT]`)
}

/** The Markdown that listings use (headings, emphasis, links, images, lists, code, tables) as XenForo BBCode. */
export function bbcode(markdown) {
    const out = []
    let fence = false
    let listing
    const endList = () => {
        if (listing) out.push('[/LIST]')
        listing = undefined
    }
    for (const line of markdown.replace(/\r\n/g, '\n').split('\n')) {
        if (/^\s*```/.test(line)) {
            endList()
            out.push(fence ? '[/CODE]' : '[CODE]')
            fence = !fence
            continue
        }
        if (fence) {
            out.push(line)
            continue
        }
        const item = /^\s*([-*+]|\d+\.)\s+(.*)$/.exec(line)
        if (item) {
            const kind = /\d/.test(item[1]) ? '[LIST=1]' : '[LIST]'
            if (listing !== kind) {
                endList()
                out.push(kind)
                listing = kind
            }
            out.push(`[*]${inline(item[2])}`)
            continue
        }
        endList()
        const heading = /^(#{1,6})\s+(.*)$/.exec(line)
        if (heading) out.push(`[SIZE=${[6, 5, 4, 4, 4, 4][heading[1].length - 1]}][B]${inline(heading[2])}[/B][/SIZE]`)
        else if (/^\s*\|?[\s:|-]+\|[\s:|-]*$/.test(line)) continue
        else if (/^\s*\|.*\|\s*$/.test(line)) out.push(line.trim().slice(1, -1).split('|').map((c) => inline(c.trim())).join(' | '))
        else if (/^\s*(---|\*\*\*)\s*$/.test(line)) out.push('')
        else out.push(inline(line.replace(/^>\s?/, '')))
    }
    endList()
    return out.join('\n').trim()
}

export function urlsIn(text) {
    const found = [...(text ?? '').matchAll(/https?:\/\/[^\s)\]"'<>\[`]+/g)].map((m) => m[0].replace(/[.,;:]+$/, ''))
    return [...new Set(found)]
}

export function imagesIn(markdown) {
    const found = [...(markdown ?? '').matchAll(/!\[[^\]]*\]\(([^)\s]+)|<img[^>]+src="([^"]+)"|\[IMG\]([^[]+)\[\/IMG\]/gi)]
    return [...new Set(found.map((m) => m[1] ?? m[2] ?? m[3]))]
}
