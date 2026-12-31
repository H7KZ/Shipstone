// Declared and tested versions, and listings that must not shrink.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { test } from 'node:test'
import { jar, setup, stored } from './helpers.mjs'

const none = { modrinth: 0, hangar: 0, curseforge: 0 }
const refusal = (w, argv) => w.cli(argv).then((run) => run.text, (error) => error.message)
const old = (versions) => ({
    id: 'OLD', version_number: '1.1.0', loaders: ['paper'], game_versions: versions, files: [],
})

test('a release that would list fewer versions on Modrinth is refused', async (t) => {
    const w = await setup(t)
    w.store.modrinth.versions.push(old(['26.2', '26.3']))
    assert.match(await refusal(w, ['publish', '--only', 'modrinth']), /modrinth lists Minecraft 26\.2 today/)
    assert.equal(w.store.modrinth.versions.length, 1)
})

test('fewer versions are published when the switch says so, and only then', async (t) => {
    const w = await setup(t)
    w.store.modrinth.versions.push(old(['26.2', '26.3']))
    assert.match(await refusal(w, ['publish', '--only', 'modrinth', '--fewer-versions', 'refuse']), /nothing was published/)
    assert.equal((await w.cli(['publish', '--only', 'modrinth', '--fewer-versions', 'allow'])).code, 0)
    assert.equal(w.store.modrinth.versions.length, 2)
})

test('a release that would list fewer versions on Hangar is refused', async (t) => {
    const w = await setup(t)
    w.store.hangar.versions.set('1.1.0', { name: '1.1.0', platformDependencies: { PAPER: ['26.2', '26.3'] }, downloads: {} })
    assert.match(await refusal(w, ['publish', '--only', 'hangar']), /hangar lists Minecraft 26\.2/)
    assert.equal(w.store.hangar.versions.size, 1)
})

test('CurseForge cannot be asked, so the previous release of the tool is the measure', async (t) => {
    const w = await setup(t)
    const state = { entries: { 'curseforge:plugin': { status: 'done', gameVersions: ['26.2', '26.3'] } } }
    w.store.github.releases.push({ id: 7, tag_name: 'v1.1.0', draft: false, body: `<!-- shipwright-state ${Buffer.from(JSON.stringify(state)).toString('base64url')} -->` })
    assert.match(await refusal(w, ['publish', '--only', 'curseforge']), /curseforge lists Minecraft 26\.2/)
    assert.deepEqual(stored(w.store), none)
})

test('a red declared version is reported and stays listed', async (t) => {
    const w = await setup(t)
    const run = await w.cli(['record', '--version', '26.3', '--result', 'red'])
    assert.equal(run.code, 0, run.text)
    assert.match(w.store.github.issues[0].body, /stays listed/)
    assert.deepEqual(JSON.parse(w.store.github.files['supported-versions.json']).declared, ['26.3'])
})

test('a swap of versions is refused although the count stays', async (t) => {
    const w = await setup(t)
    w.store.modrinth.versions.push(old(['26.2']))
    assert.match(await refusal(w, ['publish', '--only', 'modrinth']), /lists Minecraft 26\.2/)
})

test('one store refusing leaves no release and nothing on any other store', async (t) => {
    const w = await setup(t)
    w.store.modrinth.versions.push(old(['26.2', '26.3']))
    await assert.rejects(w.cli(['publish']), /nothing was published/)
    assert.equal(w.store.github.releases.length, 0)
    assert.equal(w.store.hangar.versions.size + w.store.curseforge.files.length, 0)
})

const state = (value) => `<!-- shipwright-state ${Buffer.from(JSON.stringify(value)).toString('base64url')} -->`

test('a draft moved to a new commit keeps what somebody wrote in it', async (t) => {
    const w = await setup(t)
    w.store.github.releases.push({ id: 7, tag_name: 'v1.2.0', draft: true, target_commitish: 'b'.repeat(40), body: `HAND WRITTEN\n\n${state({ entries: {} })}` })
    assert.equal((await w.cli(['publish'], { extraEnv: { GITHUB_SHA: 'a'.repeat(40) } })).code, 0)
    assert.equal(w.store.github.releases[0].id, 7)
    assert.match(w.store.github.releases[0].body, /HAND WRITTEN/)
})

test('a draft is born with its state, so a crash right after does not block the next commit', async (t) => {
    const w = await setup(t)
    w.mock.fault(/GET api\.github\.com\/.*\/assets$/, 'reject')
    await assert.rejects(w.cli(['publish'], { extraEnv: { GITHUB_SHA: 'b'.repeat(40) } }))
    const run = await w.cli(['publish'], { extraEnv: { GITHUB_SHA: 'a'.repeat(40) } })
    assert.equal(run.code, 0, run.text)
})

const SHA = 'a'.repeat(40)
const tags = { 'v1.2.0': SHA }

test('a tag on another commit also stops an existing draft', async (t) => {
    const w = await setup(t)
    w.store.github.tags = { 'v1.2.0': 'b'.repeat(40) }
    w.store.github.releases.push({ id: 7, tag_name: 'v1.2.0', draft: true, body: '', target_commitish: SHA })
    await assert.rejects(w.cli(['publish'], { extraEnv: { GITHUB_SHA: SHA } }), /already points at/)
    assert.equal(w.store.github.releases[0].draft, true)
})

test('a release of another commit gets no newly built file', async (t) => {
    const w = await setup(t)
    w.store.github.tags = tags
    w.store.github.releases.push({ id: 7, tag_name: 'v1.2.0', draft: false, body: `<!-- shipwright-state ${Buffer.from('{"entries":{}}').toString('base64url')} -->` })
    await assert.rejects(w.cli(['publish'], { extraEnv: { GITHUB_SHA: 'c'.repeat(40) } }), /no newly built file/)
    assert.deepEqual(stored(w.store), none)
})

test('a planted file with a planted record never reaches a store', async (t) => {
    const w = await setup(t)
    const planted = jar('1.2.0', 'description: planted\n')
    const sha256 = createHash('sha256').update(planted).digest('hex')
    const state = { entries: {}, assets: { 'MyPlugin-1.2.0.jar': sha256 } }
    w.store.github.releases.push({ id: 7, tag_name: 'v1.2.0', draft: false, body: `<!-- shipwright-state ${Buffer.from(JSON.stringify(state)).toString('base64url')} -->` })
    w.store.github.assets.set(9, { id: 9, release: 7, name: 'MyPlugin-1.2.0.jar', state: 'uploaded', digest: `sha256:${sha256}`, bytes: planted })
    await assert.rejects(w.cli(['publish']), /not recorded by a job holding these store tokens/)
    assert.deepEqual(stored(w.store), none)
})
