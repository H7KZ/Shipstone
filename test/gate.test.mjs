// Nothing leaves before the released commit's jobs are green, and an unrecoverable state is refused.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { nextPoll } from '../src/gate.mjs'
import { setup, stored } from './helpers.mjs'

const SHA = 'a'.repeat(40)
const CI = { GITHUB_ACTIONS: 'true', GITHUB_SHA: SHA, GITHUB_RUN_ID: '10' }
const job = (name, conclusion = 'success', status = 'completed') => ({ name, conclusion, status })
/** Run 10 is the one that is publishing; it is still in progress. */
const thisRun = (...jobs) => ({ id: 10, status: 'in_progress', run_attempt: 1, jobs })
const run = (id, jobs, extra = {}) => ({ id, status: 'completed', run_attempt: 1, jobs, ...extra })
const none = { modrinth: 0, hangar: 0, curseforge: 0 }
const REQUIRED = ['build', 'e2e / e2e paper@26.3', 'e2e / e2e folia@26.3']
const GREEN = REQUIRED.map((name) => job(name))

async function world(t, runs, requiredChecks = REQUIRED) {
    const w = await setup(t, { config: { requiredChecks: requiredChecks ?? undefined } })
    w.store.github.runs = { [SHA]: runs }
    w.publish = () => w.cli(['publish', '--checks-wait', '0'], { extraEnv: CI })
    return w
}

test('green jobs on the released commit let it out', async (t) => {
    const w = await world(t, [thisRun(...GREEN)])
    const result = await w.publish()
    assert.equal(result.code, 0, result.text)
    assert.deepEqual(stored(w.store), { modrinth: 1, hangar: 1, curseforge: 1 })
})

const [build, paper, folia] = GREEN
const bad = {
    'a required job is missing': [thisRun(build, paper)],
    'a job failed': [thisRun(job('build', 'failure'), paper, folia)],
    'a job of this run was skipped': [thisRun(job('build', 'skipped'), paper, folia)],
    'a job was cancelled': [thisRun(job('build', 'cancelled'), paper, folia)],
    'a job ended neutral': [thisRun(job('build', 'neutral'), paper, folia)],
    'a job of this run is still running': [thisRun(job('build', null, 'in_progress'), paper, folia)],
    'another run failed the same job': [thisRun(...GREEN), run(9, [job('build', 'failure')])],
    'a newer run failed while an older one is re-run': [thisRun(...GREEN), run(11, [job('build', 'failure')])],
    'a re-run elsewhere still shows green from its first attempt': [run(9, [build], { status: 'in_progress', run_attempt: 2 }), thisRun(paper, folia)],
    'a re-run elsewhere has not created its jobs again': [thisRun(...GREEN), run(9, [], { status: 'in_progress', run_attempt: 2 })],
    'the only green belongs to a run that is not over': [run(9, [build], { status: 'in_progress' }), thisRun(paper, folia)],
    'this run skipped a job that another run passed': [run(9, [build]), thisRun(job('build', 'skipped'), paper, folia)],
    'the only green of a job is in a run that skipped it': [run(9, [job('build', 'skipped')]), thisRun(paper, folia)],
}
for (const [name, runs] of Object.entries(bad)) {
    test(`nothing is released when ${name}`, async (t) => {
        const w = await world(t, runs)
        await assert.rejects(w.publish(), /nothing released/)
        assert.deepEqual(stored(w.store), none)
        assert.equal(w.store.github.releases.length, 0)
    })
}

test('a job skipped by another run does not block a green one', async (t) => {
    const w = await world(t, [thisRun(...GREEN), run(9, [job('build', 'skipped'), job('e2e', 'skipped')])])
    const result = await w.publish()
    assert.equal(result.code, 0, result.text)
})

test('a pattern is not a job name', async (t) => {
    const w = await world(t, [thisRun(...GREEN)], ['e2e / e2e *'])
    await assert.rejects(w.publish(), /exact job names/)
})

test('a job that finishes while publishing waits counts', async (t) => {
    const w = await world(t, [thisRun(job('build', null, 'queued'))], ['build'])
    // The job is done from the second look on: no clock decides which look sees it.
    const looks = () => w.mock.requests.filter((r) => r.path.endsWith('/actions/runs')).length
    const queued = job('build', null, 'queued')
    Object.defineProperty(w.store.github.runs, SHA, { enumerable: true, get: () => [thisRun(looks() < 2 ? queued : build)] })
    const result = await w.cli(['publish'], { extraEnv: CI, checksPollMs: 1 })
    assert.equal(result.code, 0, result.text)
    assert.equal(looks(), 2)
})

test('a long wait looks less often, but at least every two minutes', () => {
    const delays = [20_000]
    while (delays.length < 8) delays.push(nextPoll(delays.at(-1)))
    assert.deepEqual(delays.slice(0, 3), [20_000, 30_000, 45_000])
    assert.equal(delays.at(-1), 120_000)
})

test('runs and jobs past the first page are read', async (t) => {
    const filler = Array.from({ length: 100 }, (_, i) => job(`other ${i}`))
    const jobs = await world(t, [thisRun(...filler, job('build', 'failure'))], ['build'])
    await assert.rejects(jobs.publish(), /"build": failure/)
    const many = Array.from({ length: 100 }, (_, i) => run(100 + i, []))
    const runs = await world(t, [thisRun(build), ...many, run(9, [job('build', 'failure')])], ['build'])
    await assert.rejects(runs.publish(), /"build": failure/)
})

for (const [name, draft] of Object.entries({
    'written by hand': { body: 'My notes.' },
    'already used for an upload': { body: `<!-- shipstone-state ${Buffer.from('{"entries":{"curseforge:plugin":{}}}').toString('base64url')} -->` },
})) {
    test(`a draft from another commit, ${name}, is never deleted`, async (t) => {
        const w = await world(t, [thisRun(...GREEN)])
        w.store.github.releases.push({ id: 7, tag_name: 'v1.2.0', draft: true, target_commitish: 'main', ...draft })
        await assert.rejects(w.publish(), /publish or delete it/)
        assert.equal(w.store.github.releases[0].id, 7)
        assert.deepEqual(stored(w.store), none)
    })
}

test('in Actions, not saying which checks matter is refused; an empty list is loud', async (t) => {
    const silent = await world(t, [], null)
    await assert.rejects(silent.publish(), /set "requiredChecks"/)
    assert.deepEqual(stored(silent.store), none)
    const open = await world(t, [], [])
    const run = await open.publish()
    assert.match(run.text, /WARNING.*without demanding any test/)
})

test('a release file somebody else put there never replaces the built one', async (t) => {
    const w = await world(t, [thisRun(...GREEN)])
    w.store.github.releases.push({ id: 7, tag_name: 'v1.2.0', draft: true, body: '', name: 'x', target_commitish: SHA })
    w.store.github.assets.set(9, {
        id: 9, release: 7, name: 'MyPlugin-1.2.0.jar', state: 'uploaded', digest: `sha256:${'b'.repeat(64)}`, bytes: Buffer.from('evil'),
    })
    await assert.rejects(w.publish(), /did not upload/)
    assert.deepEqual(stored(w.store), none)
})

test('CurseForge without the GitHub state is refused in CI and fine to warn about locally', async (t) => {
    const config = { platforms: { curseforge: { projectId: 1000001, type: 'bukkit' } }, requiredChecks: [] }
    const ci = await setup(t, { config })
    await assert.rejects(ci.cli(['publish'], { extraEnv: { CI: 'true' } }), /platforms\.github/)
    assert.equal(ci.mock.uploads('curseforge').length, 0)
    const local = await setup(t, { config, local: true })
    const run = await local.cli(['publish'])
    assert.equal(run.code, 0, run.text)
    assert.match(run.text, /WARNING.*\.shipstone/)
})
