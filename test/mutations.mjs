// Plants one bug at a time in a copy of the code and demands that the tests turn red. `node test/mutations.mjs`
import { spawnSync } from 'node:child_process'
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

export const MUTATIONS = [
    ['nothing is written down before an upload', 'src/publish.mjs', "state.data.entries[key] = { status: 'sending', at: Date.now() }\n        // If this write fails, nothing is sent.\n        await state.save()", ''],
    ['a lost answer counts as refused', 'src/publish.mjs', "if (error.kind === 'rejected') {", 'if (true) {'],
    ['CurseForge "not listed" is believed', 'src/platforms/curseforge.mjs', 'authoritative: false,', 'authoritative: true,'],
    ['no waiting before "absent" is believed', 'src/publish.mjs', 'if (age < (options.settleMs ?? SETTLE_MS)) {', 'if (false) {'],
    ['the store is not asked first', 'src/publish.mjs', "if (found.state === 'present') return done(found.id, 'already there')", ''],
    ['a different file under the same version is overwritten', 'src/publish.mjs', "if (found.state === 'conflict') throw new Error(found.reason)", "if (found.state === 'conflict') found.state = 'absent'"],
    ['an unclear answer from the store means absent', 'src/platforms/common.mjs', 'if (!Array.isArray(value)) throw', 'if (!Array.isArray(value)) return []; if (0) throw'],
    ['writes are retried like reads', 'src/http.mjs', "const attempts = method === 'GET' || options.idempotent ? 3 : 1", 'const attempts = 3'],
    ['a rate limit is never retried', 'src/publish.mjs', 'if (error.status === 429 && attempt === 1 && error.retryAfter <= 120) {', 'if (false) {'],
    ['the rebuilt jar replaces the released one', 'src/publish.mjs', 'item.file = fileOf(item.file.name, await github.downloadAsset(ctx, asset))', ''],
    ['the checksum of the build job is ignored', 'src/context.mjs', 'if (sums && sums.get(file.name) !== file.sha256)', 'if (false)'],
    ['the version inside the jar is not checked', 'src/context.mjs', 'checkJar(file.bytes, artifact.kind, ctx.version)', ''],
    ['tokens reach the log', 'src/http.mjs', "const redact = (text) => hidden().reduce((out, secret) => out.replaceAll(secret, '***'), String(text))", 'const redact = (text) => String(text)'],
    ['redirects are followed with the token', 'src/http.mjs', "redirect: 'manual',\n            signal", "redirect: 'follow',\n            signal"],
    ['any host may be called', 'src/http.mjs', "|| !HOSTS.has(parsed.hostname)", ''],
    ['any listing field is overwritten', 'src/sync.mjs', 'else if (!ADDITIVE.test(item.field) && !overwrite.includes(key)) {', 'else if (false) {'],
    ['an empty source wipes the store', 'src/sync.mjs', "else if (!String(item.expected).trim()) outcome('skipped: the source is empty')", ''],
    ['a beta Paper build counts as ready', 'src/watch.mjs', "if (build?.channel === 'STABLE') out.set", 'if (build) out.set'],
    ['a red test run still claims the version', 'src/watch.mjs', "if (result === 'red') {", 'if (false) {'],
    ['adding a game version drops the old ones', 'src/platforms/modrinth.mjs', 'json: { game_versions: [...all, gameVersion] }', 'json: { game_versions: [gameVersion] }'],
    ['the upload request lacks the loaders', 'src/platforms/modrinth.mjs', 'loaders: artifact.loaders,\n                        featured', 'featured'],
    ['prepare rewrites some other version', 'src/prepare.mjs', 'if (match.value !== current) throw', 'if (false) throw'],
    ['the announcement is posted again', 'src/publish.mjs', 'if (!hook || state.data.announced) return', 'if (!hook) return'],
]

const root = fileURLToPath(new URL('..', import.meta.url))
let survived = 0
for (const [name, file, find, replace] of MUTATIONS) {
    const copy = mkdtempSync(join(tmpdir(), 'mutant-'))
    for (const entry of ['src', 'test', 'bin', 'templates', 'examples', '.github', 'action.yml', 'package.json']) {
        cpSync(join(root, entry), join(copy, entry), { recursive: true })
    }
    const source = readFileSync(join(copy, file), 'utf8').replace(/\r\n/g, '\n')
    if (!source.includes(find)) {
        console.log(`STALE     ${name}: the text to break is not in ${file}`)
        survived++
    } else {
        writeFileSync(join(copy, file), source.replace(find, () => replace))
        const run = spawnSync(process.execPath, ['--test', 'test/*.test.mjs'], { cwd: copy, encoding: 'utf8', timeout: 300_000 })
        const failing = [...new Set([...(run.stdout ?? '').matchAll(/^✖ (.+?) \(\d/gm)].map((m) => m[1]))]
        if (run.status === 0) survived++
        console.log(run.status === 0 ? `SURVIVED  ${name}` : `red       ${name} <- ${failing.length} tests, e.g. "${failing[0] ?? 'crash'}"`)
    }
    rmSync(copy, { recursive: true, force: true })
}
console.log(`${MUTATIONS.length - survived} of ${MUTATIONS.length} planted bugs turned the tests red`)
process.exit(survived ? 1 : 0)
