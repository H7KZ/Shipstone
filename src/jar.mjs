// Reads the version and loader metadata out of a built jar, to refuse publishing the wrong file.
import { createHash } from 'node:crypto'
import { inflateRawSync } from 'node:zlib'

export function hashes(buffer) {
    return Object.fromEntries(['md5', 'sha1', 'sha256', 'sha512'].map((a) => [a, createHash(a).update(buffer).digest('hex')]))
}

export function readEntry(zip, wanted) {
    const end = zip.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]))
    if (end < 0) throw new Error('not a jar (no zip directory)')
    const count = zip.readUInt16LE(end + 10)
    let at = zip.readUInt32LE(end + 16)
    if (count === 0xffff || at === 0xffffffff) throw new Error('zip64 jars are not supported')
    for (let i = 0; i < count; i++) {
        const method = zip.readUInt16LE(at + 10)
        const size = zip.readUInt32LE(at + 20)
        const nameLength = zip.readUInt16LE(at + 28)
        const skip = zip.readUInt16LE(at + 30) + zip.readUInt16LE(at + 32)
        const local = zip.readUInt32LE(at + 42)
        if (zip.toString('utf8', at + 46, at + 46 + nameLength) === wanted) {
            const start = local + 30 + zip.readUInt16LE(local + 26) + zip.readUInt16LE(local + 28)
            const data = zip.subarray(start, start + size)
            return (method === 0 ? data : inflateRawSync(data, { maxOutputLength: 5_000_000 })).toString('utf8')
        }
        at += 46 + nameLength + skip
    }
    return undefined
}

const DESCRIPTORS = {
    plugin: [['paper-plugin.yml', /^version:\s*['"]?([^'"\r\n#]+)/m], ['plugin.yml', /^version:\s*['"]?([^'"\r\n#]+)/m]],
    fabric: [['fabric.mod.json', /"version"\s*:\s*"([^"]+)"/]],
    neoforge: [['META-INF/neoforge.mods.toml', /^\s*version\s*=\s*"([^"]+)"/m]],
    forge: [['META-INF/mods.toml', /^\s*version\s*=\s*"([^"]+)"/m]],
}

/** Throws unless the jar is of the given kind and carries the release version. */
export function checkJar(buffer, kind, version) {
    for (const [file, pattern] of DESCRIPTORS[kind]) {
        const text = readEntry(buffer, file)
        if (text === undefined) continue
        const found = pattern.exec(text)?.[1].trim()
        // Forge-style "${file.jarVersion}" is resolved by the loader, so there is nothing to compare.
        if (found?.startsWith('${file.')) return
        if (found !== version && found?.split('+')[0] !== version) {
            throw new Error(`the jar says version ${found ?? 'nothing'} in ${file}, the release is ${version}`)
        }
        return
    }
    throw new Error(`the jar has no ${DESCRIPTORS[kind].map(([f]) => f).join(' or ')}, so it is not a ${kind}`)
}
