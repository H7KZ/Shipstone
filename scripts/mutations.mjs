// Plants one bug at a time in a copy of the code and demands that the tests turn red. `node scripts/mutations.mjs`
import { spawnSync } from 'node:child_process'
import { cpSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

export const MUTATIONS = [
    ['nothing is written down before an upload', 'src/publish.mjs', "state.data.entries[key] = { status: 'sending', at: Date.now(), ...(forced && run ? { run } : {}) }\n        // If this write fails, nothing is sent.\n        await state.save()", ''],
    ['a lost answer counts as refused', 'src/publish.mjs', "if (error.kind === 'rejected') {", 'if (true) {'],
    ['CurseForge "not listed" is believed', 'src/platforms/curseforge.mjs', 'authoritative: false,', 'authoritative: true,'],
    ['no waiting before "absent" is believed', 'src/publish.mjs', 'if (age < (options.settleMs ?? SETTLE_MS)) {', 'if (false) {'],
    ['the store is not asked first', 'src/publish.mjs', "if (found.state === 'present') return done(found.id, 'already there')", ''],
    ['a different file under the same version is overwritten', 'src/publish.mjs', "if (found.state === 'conflict') throw new Error(found.reason)", "if (found.state === 'conflict') found.state = 'absent'"],
    ['an unclear answer from the store means absent', 'src/platforms/common.mjs', 'if (!Array.isArray(value)) throw', 'if (!Array.isArray(value)) return []; if (0) throw'],
    ['writes are retried like reads', 'src/http.mjs', "const attempts = method === 'GET' || options.idempotent ? 3 : 1", 'const attempts = 3'],
    ['a rate limit is never retried', 'src/publish.mjs', 'if (error.status === 429 && attempt === 1 && error.retryAfter <= 120) {', 'if (false) {'],
    ['the rebuilt jar replaces the released one', 'src/publish.mjs', 'item.file = fileOf(name, await github.downloadAsset(ctx, asset))\n            if (item.file.sha256 !== data.assets[name])', 'if (false)'],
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

MUTATIONS.push(
    ['publishing does not look at the checks', 'src/publish.mjs', 'await requireChecks(ctx, options)', ''],
    ['any asset on the release is trusted', 'src/publish.mjs', 'if (!data.assets[name]) {', 'if (false) {'],
    ['a failed state write counts as a refusal', 'src/publish.mjs', 'uploaded = await store.upload(ctx, artifact, prepared, file)\n', 'uploaded = await store.upload(ctx, artifact, prepared, file)\n            await done(uploaded.id)\n'],
    ['a re-run repeats --retry', 'src/publish.mjs', 'const forced = asked && !(run && entry?.run === run)', 'const forced = asked'],
    ['a hand-made release is added to', 'src/publish.mjs', 'if (release && !release.draft && !github.readState(release.body)) {', 'if (false) {'],
    ['verify looks for the rebuilt file', 'src/cli.mjs', 'await releasedFiles(ctx, loadArtifacts(ctx, publishOptions))', 'loadArtifacts(ctx, publishOptions)'],
    ['a tag on another commit is accepted', 'src/publish.mjs', 'const elsewhere = Boolean(tagged && sha && tagged !== sha)', 'const elsewhere = false'],
    ['the switch is not needed', 'src/cli.mjs', "fewerVersions: values['fewer-versions'] === 'allow'", 'fewerVersions: true'],
    ['a red declared version is called unlisted', 'src/watch.mjs', 'const kept = gameVersionsOf(ctx).includes(version)', 'const kept = false'],
    ['an unsigned record is trusted', 'src/publish.mjs', 'if (mine.length && !mine.some(', 'if (false && !mine.some('],
    ['a draft may be published under a foreign tag', 'src/publish.mjs', 'if (elsewhere && (!release || release.draft)) {', 'if (elsewhere && !release) {'],
    ['a new file joins a release of another commit', 'src/publish.mjs', 'if (elsewhere) throw new Error(', 'if (false) throw new Error('],
    ['a listing may shrink', 'src/publish.mjs', 'if (lost.length) {', 'if (false) {'],
    ['the previous release is forgotten', 'src/publish.mjs', ', () => listedBefore(ctx, store, artifact)]', ']'],
    ['one refusal leaves the others to publish', 'src/publish.mjs', 'if (!refused.length) return', 'return'],
    ['a hand-made draft is taken over', 'src/publish.mjs', 'if (!state || Object.keys(state.entries).length || !present.every(ours)) {', 'if (false) {'],
    ['a stale draft keeps its commit', 'src/publish.mjs', 'return github.patchRelease(ctx, release.id, { target_commitish: sha })', 'return release'],
    ['a draft is born without state', 'src/publish.mjs', 'github.writeState(ctx.changelog, { entries: {} })', 'ctx.changelog'],
    ['a failed job counts as green', 'src/gate.mjs', "else if (job.conclusion !== 'skipped' || current(run)) failed.push(", 'else if (false) failed.push('],
    ['a skip in this run is fine', 'src/gate.mjs', "|| current(run)) failed.push(", ') failed.push('],
    ['a running job counts', 'src/gate.mjs', "if (job.status !== 'completed' || ", 'if ('],
    ['an unfinished run vouches', 'src/gate.mjs', " || (!current(run) && run.status !== 'completed')", ''],
    ['a re-run is not waited for', 'src/gate.mjs', 'run.run_attempt > 1) waiting.push', 'false) waiting.push'],
    ['a missing job counts as green', 'src/gate.mjs', 'if (!passed && open ===', 'if (false && open ==='],
    ['only the current run is read', 'src/gate.mjs', 'for (const job of run.jobs.filter((j) => j.name === name)) {', 'for (const job of run.jobs.filter((j) => current(run) && j.name === name)) {'],
    ['only the first page is read', 'src/gate.mjs', 'if (!found.length || all.length >= answer.total_count) return all', 'return all'],
    ['wildcards are accepted', 'src/config.mjs', "c && !c.includes('*')", 'c'],
    ['a refused token is ignored', 'src/publish.mjs', 'if (isUnclear(error)) {', 'if (isUnclear(error) || error.status) {'],
    ['a missing token is ignored', 'src/publish.mjs', 'refused.push(`${store.token} is not set`)\n', '\n'],
    ['Modrinth is not asked about the token', 'src/platforms/modrinth.mjs', 'await ctx.http.request(\'GET\', `${API}/user`, { headers: auth(ctx) })', ''],
    ['Hangar is not asked about the key', 'src/platforms/hangar.mjs', 'find: (ctx, artifact, plan, file) => reading(ctx, ', 'find: (ctx, artifact, plan, file) => ((_, ask) => ask({}))(ctx, '],
    ['polling never slows down', 'src/gate.mjs', 'Math.min(ms * 1.5, Math.max(ms, 120_000))', 'ms'],
    ['CI publishes without the GitHub state', 'src/publish.mjs', 'if (ctx.env.CI || ctx.env.GITHUB_ACTIONS) throw', 'if (false) throw'],
)

MUTATIONS.push(
    ['a refusal without an HTTP status is taken for a store that is down', 'src/publish.mjs', 'if (isUnclear(error)) {', 'if (!error.status) {'],
    ['a store that is down stops the others', 'src/publish.mjs', 'if (isUnclear(error)) {', 'if (false) {'],
    ['a conflict is found only after the release', 'src/publish.mjs', "if (found.state === 'conflict') throw new Error(`", "if (false) throw new Error(`"],
    ['the stores are asked about the rebuilt file', 'src/publish.mjs', 'const asked = stale ? artifacts : ', 'const asked = true ? artifacts : '],
    ['the released file is judged before its signature', 'src/publish.mjs', 'artifacts.map((item) => ({ ...item }))', 'artifacts'],
    ['a store that fits nothing is silent', 'src/context.mjs', '    everyStoreFits(config)\n', ''],
    ['a misspelt store is ignored', 'src/cli.mjs', '    checkNames(ctx, publishOptions)\n', ''],
    ['a mod nobody can check is green', 'src/cli.mjs', "good: values.unchecked === 'allow'", 'good: true'],
    ['a file never sent waits for moderation', 'src/cli.mjs', "const accepted = sent[key]?.status === 'done'", 'const accepted = true'],
    ['versions on a side branch are forgotten', 'src/watch.mjs', 'for (const { ref } of side) out', 'for (const { ref } of []) out'],
    ['a local release skips the required checks', 'src/gate.mjs', 'if (untested && named.length)', 'if (local && named.length)'],
    ['a local release does not look at changed files', 'src/commit.mjs', 'if (changed.length) {', 'if (false) {'],
    ['a local release takes an old jar', 'src/commit.mjs', 'mtimeMs / 1000) < since', 'mtimeMs / 1000) < 0'],
    ['a commit GitHub lacks is tagged', 'src/commit.mjs', 'if (!(await gh(ctx).find(`/git/commits/${sha}`))) {', 'if (false) {'],
    ['one question without an answer hides the others', 'src/publish.mjs', 'unclear ??= error\n                continue', 'unclear ??= error\n                break'],
    ['a store that never answers has no limit', 'src/publish.mjs', 'ctx.http.until(Date.now() + askMs, askMs / 4)', 'ctx.http'],
    ['one question may use up the time of all', 'src/publish.mjs', 'askMs / 4)', 'askMs)'],
    ['record commits before it has told anybody', 'src/watch.mjs', '    await tell()\n    if (', '    if ('],
    ['one list without an answer hides the others', 'src/platforms/common.mjs', 'failed.find((error) => !isUnclear(error)) ?? failed[0]', 'failed[0]'],
    ['a hidden project is called missing', 'src/platforms/hangar.mjs', 'ask({}).catch(() => undefined)', 'ask({})'],
    ['the first checkout of a clone counts for every commit', 'src/commit.mjs', 'if (commit !== sha) break', 'if (!commit) break'],
    ['a version proven for another release is claimed', 'src/watch.mjs', 'run?.release === tag', 'run'],
    ['record runs on any branch', 'templates/versions.yml', "github.ref == 'refs/heads/main' &&", "github.ref == 'refs/heads/main' ||"],
    ['counts nobody understands are believed', 'src/releasechecks.mjs', '(value) => count(value) === undefined', '() => false'],
    ['any suffix goes out as stable', 'src/platforms/common.mjs', 'if (!known) throw', "if (!known) return 'release'; if (0) throw"],
)

const root = fileURLToPath(new URL('..', import.meta.url))
// One file at a time, the slow ones last, and no further than the first red test: that is all a planted bug has to show.
const SLOW = ['publish', 'releasechecks', 'safety'].map((name) => `${name}.test.mjs`)
const FILES = readdirSync(join(root, 'test')).filter((name) => name.endsWith('.test.mjs')).sort((a, b) => SLOW.indexOf(a) - SLOW.indexOf(b))

/** The first test that turns red, or undefined. */
function firstRed(cwd) {
    for (const file of FILES) {
        const run = spawnSync(process.execPath, ['--test', '--test-timeout=120000', join('test', file)], { cwd, encoding: 'utf8', timeout: 900_000 })
        if (run.status === 0) continue
        // Stopped from outside: a slow machine looks the same, so it proves nothing.
        if (run.status === null) return { stopped: file }
        return { file, name: /^✖ (.+?) \(\d/m.exec(run.stdout)?.[1] ?? 'crash' }
    }
    return undefined
}

let survived = 0
for (const [name, file, find, replace] of MUTATIONS) {
    const copy = mkdtempSync(join(tmpdir(), 'mutant-'))
    for (const entry of ['scripts', 'src', 'test', 'bin', 'templates', 'examples', '.github', 'action.yml', 'package.json']) {
        cpSync(join(root, entry), join(copy, entry), { recursive: true })
    }
    const source = readFileSync(join(copy, file), 'utf8').replace(/\r\n/g, '\n')
    if (!source.includes(find)) {
        console.log(`STALE     ${name}: the text to break is not in ${file}`)
        survived++
    } else {
        writeFileSync(join(copy, file), source.replace(find, () => replace))
        const red = firstRed(copy)
        if (!red?.name) survived++
        console.log(!red ? `SURVIVED  ${name}` : red.stopped ? `STOPPED   ${name}: ${red.stopped} took too long` : `red       ${name} <- "${red.name}" (${red.file})`)
    }
    rmSync(copy, { recursive: true, force: true })
}
console.log(`${MUTATIONS.length - survived} of ${MUTATIONS.length} planted bugs turned the tests red`)
process.exit(survived ? 1 : 0)
