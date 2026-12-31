// Nothing leaves before the released commit's checks are green, and an unrecoverable state is refused.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { setup, stored } from './helpers.mjs'

const SHA = 'a'.repeat(40)
const CI = { GITHUB_ACTIONS: 'true', GITHUB_SHA: SHA }
const check = (name, conclusion = 'success', extra = {}) =>
    ({ id: 1, name, status: 'completed', conclusion, app: { slug: 'github-actions' }, ...extra })
const none = { modrinth: 0, hangar: 0, curseforge: 0 }

async function world(t, checks, requiredChecks = ['build', 'e2e / e2e *']) {
    const w = await setup(t, { config: requiredChecks === null ? {} : { requiredChecks } })
    w.store.github.checks[SHA] = checks
    w.publish = () => w.cli(['publish', '--checks-wait', '0'], { extraEnv: CI })
    return w
}

const GREEN = [check('build'), check('e2e / e2e paper@26.3'), check('e2e / e2e folia@26.3')]

test('green checks on the released commit let it out', async (t) => {
    const w = await world(t, GREEN)
    const run = await w.publish()
    assert.equal(run.code, 0, run.text)
    assert.deepEqual(stored(w.store), { modrinth: 1, hangar: 1, curseforge: 1 })
    assert.ok(w.mock.requests.some((r) => r.path.includes(`/commits/${SHA}/check-runs`)))
})

const bad = {
    'a required check is missing': [check('e2e / e2e paper@26.3')],
    'no check matches the wildcard': [check('build')],
    'a check failed': [check('build', 'failure'), ...GREEN.slice(1)],
    'a check was skipped': [check('build'), check('e2e / e2e ${{ matrix.cell }}', 'skipped')],
    'a check was cancelled': [check('build', 'cancelled'), ...GREEN.slice(1)],
    'a check ended neutral': [check('build', 'neutral'), ...GREEN.slice(1)],
    'one of several matching checks failed': [...GREEN, check('e2e / e2e paper@1.20.6', 'failure')],
    'a check is still running': [check('build', null, { status: 'in_progress' }), ...GREEN.slice(1)],
    'another app claims the check name': [check('build', 'success', { app: { slug: 'other' } }), ...GREEN.slice(1)],
    'a newer run of the same check failed': [...GREEN, check('build', 'failure', { id: 2 })],
}
for (const [name, checks] of Object.entries(bad)) {
    test(`nothing is released when ${name}`, async (t) => {
        const w = await world(t, checks)
        await assert.rejects(w.publish(), /nothing released/)
        assert.deepEqual(stored(w.store), none)
        assert.equal(w.store.github.releases.length, 0)
    })
}

test('a check that finishes while publishing waits counts', async (t) => {
    const w = await world(t, [check('build', null, { status: 'queued' })], ['build'])
    setTimeout(() => (w.store.github.checks[SHA] = [check('build')]), 300)
    const run = await w.cli(['publish'], { extraEnv: CI })
    assert.equal(run.code, 0, run.text)
})

const inSuite = (suite, name, conclusion, id) => check(name, conclusion, { id, check_suite: { id: suite } })
const workflowRun = (id, workflow_id, check_suite_id) => ({ id, workflow_id, check_suite_id })

test('a skipped attempt is forgotten once a newer run of that workflow is green', async (t) => {
    const w = await world(t, [
        inSuite(1, 'e2e / e2e ${{ matrix.cell }}', 'skipped', 1),
        inSuite(2, 'e2e / e2e paper@26.3', 'success', 2),
        inSuite(2, 'build', 'success', 3),
    ])
    w.store.github.workflowRuns = [workflowRun(10, 7, 1), workflowRun(11, 7, 2)]
    const run = await w.publish()
    assert.equal(run.code, 0, run.text)
})

test('a newer partial run does not hide a red cell it did not repeat', async (t) => {
    const w = await world(t, [
        inSuite(1, 'e2e a', 'failure', 1),
        inSuite(1, 'e2e b', 'success', 2),
        inSuite(2, 'e2e b', 'success', 3),
    ], ['e2e *'])
    w.store.github.workflowRuns = [workflowRun(10, 7, 1), workflowRun(11, 7, 2)]
    await assert.rejects(w.publish(), /"e2e a": failure/)
})

test('a green check of one workflow does not hide a red one of the same name in another', async (t) => {
    const w = await world(t, [inSuite(1, 'build', 'failure', 1), inSuite(2, 'build', 'success', 2)], ['build'])
    w.store.github.workflowRuns = [workflowRun(10, 7, 1), workflowRun(11, 8, 2)]
    await assert.rejects(w.publish(), /"build": failure/)
})

test('the running workflow is judged by this run, not by a newer one still waiting', async (t) => {
    const w = await world(t, [inSuite(1, 'build', 'success', 1)], ['build'])
    w.store.github.workflowRuns = [workflowRun(10, 7, 1), workflowRun(11, 7, 2)]
    const run = await w.cli(['publish', '--checks-wait', '0'], { extraEnv: { ...CI, GITHUB_RUN_ID: '10' } })
    assert.equal(run.code, 0, run.text)
})

for (const [name, draft] of Object.entries({
    'written by hand': { body: 'My notes.' },
    'already used for an upload': { body: `<!-- shipstone-state ${Buffer.from('{"entries":{"curseforge:plugin":{}}}').toString('base64url')} -->` },
})) {
    test(`a draft from another commit, ${name}, is never deleted`, async (t) => {
        const w = await world(t, GREEN)
        w.store.github.releases.push({ id: 7, tag_name: 'v1.2.0', draft: true, target_commitish: 'main', ...draft })
        await assert.rejects(w.publish(), /publish or delete it/)
        assert.equal(w.store.github.releases[0].id, 7)
        assert.deepEqual(stored(w.store), none)
    })
}

for (const [newer, expected] of [
    [{ status: 'in_progress', conclusion: null }, /"build": still in_progress/],
    [{ status: 'completed', conclusion: 'failure' }, /"build": failure/],
]) {
    test(`an old green check does not vouch while the newer run is ${newer.conclusion ?? newer.status}`, async (t) => {
        const w = await world(t, [{ ...check('build', 'success', { id: 1 }), check_suite: { id: 1 } }], ['build'])
        w.store.github.workflowRuns = [{ id: 10, workflow_id: 7, check_suite_id: 1 }, { id: 11, workflow_id: 7, check_suite_id: 2, ...newer }]
        await assert.rejects(w.cli(['publish', '--checks-wait', '0'], { extraEnv: CI }), expected)
        assert.deepEqual(stored(w.store), none)
    })
}

test('checks past the first page are read', async (t) => {
    const filler = Array.from({ length: 100 }, (_, i) => check(`other ${i}`))
    const w = await world(t, [...filler, check('build', 'failure')], ['build'])
    await assert.rejects(w.publish(), /"build": failure/)
})

test('in Actions, not saying which checks matter is refused; an empty list is loud', async (t) => {
    const silent = await world(t, [], null)
    await assert.rejects(silent.publish(), /set "requiredChecks"/)
    assert.deepEqual(stored(silent.store), none)
    const open = await world(t, [], [])
    const run = await open.publish()
    assert.match(run.text, /WARNING.*without demanding any test/)
})

test('a release file somebody else put there never replaces the built one', async (t) => {
    const w = await world(t, GREEN)
    w.store.github.releases.push({ id: 7, tag_name: 'v1.2.0', draft: true, body: '', name: 'x', target_commitish: SHA })
    w.store.github.assets.set(9, {
        id: 9, release: 7, name: 'MyPlugin-1.2.0.jar', state: 'uploaded', digest: `sha256:${'b'.repeat(64)}`, bytes: Buffer.from('evil'),
    })
    await assert.rejects(w.publish(), /did not upload/)
    assert.deepEqual(stored(w.store), none)
})

test('CurseForge without the GitHub state is refused in CI and fine to warn about locally', async (t) => {
    const config = { platforms: { curseforge: { projectId: 1481660, type: 'bukkit' } }, requiredChecks: [] }
    const ci = await setup(t, { config })
    await assert.rejects(ci.cli(['publish'], { extraEnv: { CI: 'true' } }), /platforms\.github/)
    assert.equal(ci.mock.uploads('curseforge').length, 0)
    const local = await setup(t, { config })
    const run = await local.cli(['publish'])
    assert.equal(run.code, 0, run.text)
    assert.match(run.text, /WARNING.*\.shipstone/)
})
