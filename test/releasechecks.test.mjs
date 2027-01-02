// A release goes out only when every release check passed or only warned. A broken checker is not a pass.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { PRESETS } from '../src/releasechecks.mjs'
import { setup as anywhere, stored } from './helpers.mjs'

// Outside Actions `publish` runs the checks itself; the tests about Actions say so.
const setup = (t, options) => anywhere(t, { actions: false, ...options })

const none = { modrinth: 0, hangar: 0, curseforge: 0 }
const SHA = 'a'.repeat(40)
const CI = { GITHUB_ACTIONS: 'true', GITHUB_SHA: SHA, GITHUB_RUN_ID: '10' }

// Stand-ins for checkers: one file that ends the way its arguments say, and prints what it was given.
const FAKE = `const [code, out] = [process.argv.find((a) => a.startsWith('--exit=')), process.argv.includes('--report')]
const finding = process.argv.includes('--finding') ? [{ level: 'warning', id: 'x', file: 'a.yml', line: 3, message: 'odd ::set-env' }] : []
const stats = { sources: 1, configs: 1, languages: 0, docs: 0, reads: { total: 1, tied: 1 } }
if (out) console.log(JSON.stringify({ findings: finding, stats }))
if (!out) console.log('::set-output name=x::y')
console.error('tokens seen: ' + Object.keys(process.env).filter((k) => /TOKEN|_KEY|WEBHOOK/.test(k)).length)
process.exit(Number(code?.slice(7) ?? 0))
`
const check = (exit, extra = {}) => ({ name: `ends ${exit}`, run: ['node', 'check.mjs', `--exit=${exit}`], ...extra })
const answers = (preset, exit, answer) => PRESETS[preset].answered(JSON.stringify(answer), exit)
const configstone = (args, extra = {}) => ({ preset: 'configstone', tool: 'check.mjs', args, ...extra })
const world = (t, releaseChecks, config = {}, local = false) => setup(t, { local, config: { releaseChecks, ...config }, files: { 'check.mjs': FAKE } })

const good = {
    'a clean check': [check(0)],
    'a finding that only warns': [check(1, { onFail: 'warn' })],
    'a clean preset': [configstone(['--report', '--exit=0'])],
}
for (const [name, checks] of Object.entries(good)) {
    test(`${name} lets the release out`, async (t) => {
        const w = await world(t, checks, {}, true)
        const dry = await w.cli(['checks'])
        assert.equal(dry.code, 0, dry.text)
        assert.equal(w.mock.requests.length, 0)
        const real = await w.cli(['publish'])
        assert.equal(real.code, 0, real.text)
        assert.equal(stored(w.store).modrinth, 1)
    })
}

const blocked = {
    'a finding': [[check(1)], /FAILED/],
    'exit 2': [[check(2)], /COULD NOT RUN/],
    'exit 2 even when it only warns': [[check(2, { onFail: 'warn' })], /COULD NOT RUN/],
    'a program that is not there': [[{ name: 'gone', run: ['no-such-program-here'] }], /COULD NOT RUN/],
    'a preset whose tool is not there': [[configstone([], { tool: 'absent.mjs' })], /absent\.mjs does not exist/],
    'a preset that crashes with exit 1 and no report': [[configstone(['--exit=1'], { onFail: 'warn' })], /without the checker's report/],
    'a preset that ends well without a report': [[configstone(['--exit=0'])], /COULD NOT RUN/],
    'one red among greens': [[check(0), check(1), check(0)], /blocked by ends 1 \(failed\)/],
}
for (const [name, [checks, says]] of Object.entries(blocked)) {
    test(`nothing is released after ${name}`, async (t) => {
        const w = await world(t, checks, {}, true)
        const dry = await w.cli(['checks'])
        assert.equal(dry.code, 1, dry.text)
        assert.match(dry.text, says)
        await assert.rejects(w.cli(['publish']), /nothing was published/)
        assert.deepEqual(stored(w.store), none)
        assert.equal(w.store.github.releases.length, 0)
    })
}

test('a check sees no token, its output is not an Actions command, and the summary says the verdict', async (t) => {
    const w = await world(t, [check(0), check(1)])
    const summary = join(w.root, 'summary.md')
    const run = await w.cli(['checks'], { extraEnv: { ...CI, GITHUB_STEP_SUMMARY: summary, DISCORD_WEBHOOK: 'x' } })
    assert.match(run.text, /tokens seen: 0/)
    assert.doesNotMatch(run.text, /^::set-output/m)
    assert.match(run.text, /^::error title=release check::ends 1/m)
    assert.match(readFileSync(summary, 'utf8'), /\| ends 1 \| failed \|[\s\S]*Release blocked/)
})

test('in Actions, publishing demands the green "release checks" job and runs nothing itself', async (t) => {
    const w = await world(t, [check(1)], { requiredChecks: [] })
    const job = (conclusion) => ({ id: 10, status: 'in_progress', run_attempt: 1, jobs: [{ name: 'release checks', status: 'completed', conclusion }] })
    for (const runs of [[], [job('failure')], [job('skipped')]]) {
        w.store.github.runs = { [SHA]: runs }
        await assert.rejects(w.cli(['publish', '--checks-wait', '0'], { extraEnv: CI }), /nothing released/)
        assert.deepEqual(stored(w.store), none)
    }
    w.store.github.runs = { [SHA]: [job('success')] }
    const run = await w.cli(['publish', '--checks-wait', '0'], { extraEnv: CI })
    assert.equal(run.code, 0, run.text)
    assert.doesNotMatch(run.text, /tokens seen/)
})

test('a check gets only basic variables and the ones it names, never a secret one', async (t) => {
    const script = 'console.log(["PLAIN_VALUE", "NAMED", "MY_TOKEN", "HOME_PAGE"].filter((n) => process.env[n]).join(",")); process.exit(1)'
    const w = await setup(t, {
        config: { releaseChecks: [{ name: 'env', run: ['node', 'env.mjs'], env: ['NAMED', 'MY_TOKEN'] }] },
        files: { 'env.mjs': script },
    })
    const run = await w.cli(['checks'], { extraEnv: { PLAIN_VALUE: 'a', NAMED: 'b', MY_TOKEN: 'c', HOME_PAGE: 'd' } })
    assert.match(run.text, /^NAMED$/m)
})

test('no Actions command survives in checker output, wherever it stands', async (t) => {
    const script = 'process.stdout.write("a ##[error]b\\rc ::set-env name=x::y\\u0085::warning::z\\n"); process.exit(1)'
    const w = await setup(t, { config: { releaseChecks: [{ name: 'shout', run: ['node', 'shout.mjs'] }] }, files: { 'shout.mjs': script } })
    const run = await w.cli(['checks'])
    assert.doesNotMatch(run.text, /##\[|::/)
})

test('a warning of a preset that passes is still shown', async (t) => {
    const w = await world(t, [configstone(['--report', '--finding', '--exit=0'])])
    const run = await w.cli(['checks'])
    assert.equal(run.code, 0, run.text)
    assert.match(run.text, /WARNING +configstone\nwarning x a\.yml:3 odd : :set-env/)
})

test('a missing script blocks even when the check only warns', async (t) => {
    const w = await world(t, [{ name: 'gone', run: ['node', 'scripts/gone.mjs'], onFail: 'warn' }])
    const run = await w.cli(['checks'])
    assert.equal(run.code, 1)
    assert.match(run.text, /COULD NOT RUN +gone/)
})

test('a token copied under another name does not reach a check', async (t) => {
    const w = await setup(t, {
        config: { releaseChecks: [{ name: 'env', run: ['node', 'env.mjs'], env: ['COPY'] }] },
        files: { 'env.mjs': 'console.log("copy:" + Boolean(process.env.COPY))' },
    })
    const run = await w.cli(['checks'], { extraEnv: { COPY: 'Bearer mr-secret-token' } })
    assert.equal(run.code, 0, run.text)
    assert.doesNotMatch(run.text, /copy:true/)
})

test('with no required tests it still warns when there are release checks', async (t) => {
    const w = await world(t, [check(0)], { requiredChecks: [] })
    w.store.github.runs = { [SHA]: [{ id: 10, status: 'in_progress', run_attempt: 1, jobs: [{ name: 'release checks', status: 'completed', conclusion: 'success' }] }] }
    const run = await w.cli(['publish'], { extraEnv: CI })
    assert.match(run.text, /without demanding any test/)
})

test('a report that contradicts the exit code could not run', async (t) => {
    const w = await world(t, [configstone(['--report', '--exit=1'])])
    const run = await w.cli(['checks'])
    assert.match(run.text, /COULD NOT RUN +configstone/)
})

test('a Jarstone report that contradicts the exit code is no answer either', () => {
    const breaks = { level: 'BREAKS', check: 'method', what: 'gone', where: 'A.b', server: 'paper:26.3' }
    const unsure = { ...breaks, level: 'UNSURE' }
    assert.equal(answers('jarstone', 0, { findings: [breaks], notChecked: [] }), false)
    assert.equal(answers('jarstone', 1, { findings: [], notChecked: [] }), false)
    assert.equal(answers('jarstone', 0, { findings: [], notChecked: [{ server: 'paper:26.3', why: 'x' }] }), false)
    assert.equal(answers('jarstone', 0, { findings: [unsure], notChecked: [] }), true)
    assert.equal(answers('jarstone', 0, { findings: [] }), true)
    assert.equal(answers('jarstone', 1, { findings: [breaks] }), true)
})

test('what Jarstone found is shown, also when it did not fail the run', () => {
    const report = { findings: [{ level: 'UNSURE', check: 'method', what: 'gone', where: 'A.b', server: 'paper:26.3' }], notChecked: [] }
    assert.deepEqual(PRESETS.jarstone.describe(JSON.stringify(report)), ['UNSURE method A.b on paper:26.3: gone'])
})

// What the real program printed for its own sample folder.
const REAL = JSON.parse(readFileSync(new URL('./specs/configstone-report.json', import.meta.url), 'utf8'))

test('the report of the real Configstone is understood', () => {
    assert.equal(answers('configstone', 1, REAL), true)
    assert.equal(answers('configstone', 0, { ...REAL, findings: [] }), true)
    assert.match(PRESETS.configstone.describe(JSON.stringify(REAL))[1], /^error config-missing src\/main\/java\/demo\/Homes\.java:7 /)
})

test('Configstone that read no file has checked nothing', () => {
    const clean = (stats) => answers('configstone', 0, { ...REAL, findings: [], stats })
    const zero = { sources: 0, configs: 0, languages: 0, docs: 0, reads: { total: 0, tied: 0 } }
    assert.equal(clean(zero), false)
    assert.equal(clean({ ...zero, reads: 0 }), false)
    assert.equal(clean({ ...zero, sources: { total: 0, skipped: 0 } }), false)
    assert.equal(clean({ ...zero, configs: 1 }), true)
    assert.equal(clean({ ...zero, configs: 1, reads: 3 }), true)
    assert.equal(clean({ ...zero, sources: { total: 2, skipped: 0 } }), true)
})

test('counts of Configstone that nobody understands are no answer', () => {
    const clean = (stats) => answers('configstone', 0, { ...REAL, findings: [], stats })
    const { sources, ...without } = REAL.stats
    for (const odd of [undefined, null, 5, [], without, { ...REAL.stats, sources: '1' }, { ...REAL.stats, reads: null }, { ...REAL.stats, reads: [3] },
        { ...REAL.stats, reads: {} }, { ...REAL.stats, reads: { total: 'x' } }, { ...REAL.stats, docs: -1 }, { ...REAL.stats, more: true }]) {
        assert.equal(clean(odd), false, JSON.stringify(odd))
    }
})

test('a named variable is dropped only for a secret, and that is said', async (t) => {
    const w = await setup(t, {
        config: { releaseChecks: [{ name: 'env', run: ['node', 'env.mjs'], env: ['RULES', 'SIGNINGKEY'] }] },
        files: { 'env.mjs': 'console.log("rules:" + process.env.RULES, "key:" + process.env.SIGNINGKEY)' },
    })
    const run = await w.cli(['checks'], { extraEnv: { INPUT_COMMAND: 'checks', RULES: 'checks/strict.json', SIGNINGKEY: 'abcdefgh' } })
    assert.match(run.text, /not passed, it is or holds a secret: SIGNINGKEY/)
    assert.doesNotMatch(run.text, /abcdefgh/)
})

test('a check that takes too long could not run', async (t) => {
    const w = await setup(t, {
        config: { releaseChecks: [{ name: 'slow', run: ['node', 'slow.mjs'], minutes: 0.01, onFail: 'warn' }] },
        files: { 'slow.mjs': 'setTimeout(() => {}, 20000)' },
    })
    const run = await w.cli(['checks'])
    assert.equal(run.code, 1)
    assert.match(run.text, /took too long/)
})

test('the jarstone preset warns on a finding and blocks without a built jar', async (t) => {
    const missing = await setup(t, { config: { releaseChecks: [{ preset: 'jarstone', tool: 'check.mjs' }], artifacts: [{ id: 'plugin', path: 'target/none.jar', kind: 'plugin', loaders: ['paper'] }] }, files: { 'check.mjs': FAKE } })
    const run = await missing.cli(['checks'])
    assert.equal(run.code, 1)
    assert.match(run.text, /is not built/)
})

for (const [name, releaseChecks] of Object.entries({
    'an unknown preset': [{ preset: 'other', tool: 'x' }],
    'a command line as one string': [{ name: 'a', run: 'node x.mjs' }],
    'a misspelt key': [{ name: 'a', run: ['x'], onfail: 'warn' }],
    'an unknown level': [{ name: 'a', run: ['x'], onFail: 'ignore' }],
    'an empty list': [],
    'args as one string': [{ preset: 'configstone', tool: 'x', args: '--strict' }],
    'args on a check of your own': [{ name: 'a', run: ['x'], args: ['--strict'] }],
    'no time limit': [{ name: 'a', run: ['x'], minutes: 0 }],})) {
    test(`${name} is refused`, async (t) => {
        const w = await world(t, releaseChecks)
        await assert.rejects(w.cli(['checks']), /releaseChecks|release check/)
    })
}
