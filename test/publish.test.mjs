import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { hashes } from '../src/jar.mjs'
import { readState } from '../src/github.mjs'
import { jar, setup, stored, write } from './helpers.mjs'

const UPLOAD = {
    modrinth: /POST api\.modrinth\.com\/v2\/version$/,
    hangar: /POST hangar\.papermc\.io\/.*\/upload$/,
    curseforge: /POST dev\.bukkit\.org\/.*\/upload-file$/,
}
const once = { modrinth: 1, hangar: 1, curseforge: 1 }
const state = (store) => readState(store.github.releases[0].body).entries

test('a release reaches every store once, and running it again sends nothing', async (t) => {
    const { cli, store, mock } = await setup(t)
    const first = await cli(['publish'])
    assert.equal(first.code, 0, first.text)
    assert.deepEqual(stored(store), once)
    assert.deepEqual(mock.violations(), [])
    assert.equal(store.github.releases[0].draft, false)
    assert.equal(store.github.assets.size, 1)
    assert.match(store.github.issues[0].body, /add-version/)
    assert.equal(state(store)['curseforge:plugin'].id, store.curseforge.files[0].id)

    const before = mock.requests.length
    const second = await cli(['publish'])
    assert.equal(second.code, 0, second.text)
    assert.deepEqual(stored(store), once)
    assert.deepEqual(mock.requests.slice(before).filter((r) => r.method === 'POST'), [])
})

test('every store gets the request its API describes', async (t) => {
    const { cli, store } = await setup(t)
    await cli(['publish'])
    const [modrinth] = store.modrinth.versions
    assert.deepEqual(
        { ...modrinth, files: undefined, id: undefined },
        {
            id: undefined, files: undefined, project_id: 'PROJ1', version_number: '1.2.0', name: 'MyPlugin v1.2.0', changelog: '- a change',
            dependencies: [{ project_id: 'DEP1', dependency_type: 'optional' }], game_versions: ['26.3'], version_type: 'release',
            loaders: ['paper', 'spigot', 'folia'], featured: true, primary_file: 'file', file_parts: ['file'],
        },
    )
    assert.deepEqual(store.hangar.versions.get('1.2.0').platformDependencies, { PAPER: ['26.3'] })
    const [file] = store.curseforge.files
    assert.deepEqual([file.host, file.name, file.gameVersions], ['dev.bukkit.org', 'MyPlugin v1.2.0', [1006]])
})

test('each token goes only to its own store and never into the log', async (t) => {
    const { cli, mock } = await setup(t)
    mock.fault(UPLOAD.modrinth, 'reject')
    const run = await cli(['publish'])
    assert.equal(run.code, 1)
    assert.doesNotMatch(run.text, /secret/)
    const owners = {
        'gh-secret-token': ['api.github.com', 'uploads.github.com'], 'mr-secret-token': ['api.modrinth.com'],
        'hg-secret-key': ['hangar.papermc.io'], 'mock-session-token': ['hangar.papermc.io'], 'cf-secret-token': ['dev.bukkit.org'],
    }
    for (const request of mock.requests) {
        const sent = JSON.stringify(request.headers)
        for (const [secret, hosts] of Object.entries(owners)) {
            if (sent.includes(secret)) assert.ok(hosts.includes(request.host), `${secret} was sent to ${request.host}`)
        }
    }
})

// The heart of it: whatever goes wrong around an upload, a store never ends up with two.
for (const platform of ['modrinth', 'hangar', 'curseforge']) {
    for (const kind of ['lost', '500-after', 'garbage', 'empty', 'hang']) {
        test(`${platform}: the upload arrives but the answer is ${kind}`, async (t) => {
            const { cli, store, mock } = await setup(t)
            mock.fault(UPLOAD[platform], kind)
            await cli(['publish'])
            const again = await cli(['publish'])
            assert.equal(again.code, 0, again.text)
            assert.equal(mock.uploads(platform).length, 1)
            assert.deepEqual(stored(store), once)
            assert.equal(state(store)[`${platform}:plugin`].status, 'done')
        })
    }
    for (const kind of ['429', 'reject']) {
        test(`${platform}: ${kind} means not accepted, so it is sent again`, async (t) => {
            const { cli, store, mock } = await setup(t)
            mock.fault(UPLOAD[platform], kind)
            const first = await cli(['publish'])
            // A rate limit is waited out in the same run.
            assert.equal(first.code, kind === '429' ? 0 : 1, first.text)
            const again = await cli(['publish'])
            assert.equal(again.code, 0, again.text)
            assert.deepEqual(stored(store), once)
            assert.equal(mock.uploads(platform).length, 2)
        })
    }
}

for (const platform of ['modrinth', 'hangar']) {
    for (const kind of ['lost-before', '500-before']) {
        test(`${platform}: ${kind} is retried only after the store has had time to show the version`, async (t) => {
            const { cli, store, mock } = await setup(t)
            mock.fault(UPLOAD[platform], kind)
            await cli(['publish'])
            const soon = await cli(['publish'], { settleMs: 600_000 })
            assert.equal(soon.code, 1)
            assert.match(soon.text, /waiting/)
            assert.equal(mock.uploads(platform).length, 1)
            const later = await cli(['publish'], { settleMs: 0 })
            assert.equal(later.code, 0, later.text)
            assert.deepEqual(stored(store), once)
        })
    }
}

test('curseforge in moderation: a lost answer is never sent again without a person saying so', async (t) => {
    const { cli, store, mock } = await setup(t)
    store.curseforge.moderated = true
    mock.fault(UPLOAD.curseforge, 'lost')
    await cli(['publish'])
    const again = await cli(['publish'])
    assert.equal(again.code, 1)
    assert.match(again.text, /--retry curseforge:plugin/)
    assert.equal(mock.uploads('curseforge').length, 1)
})

test('curseforge in moderation: an accepted upload is remembered although no read shows it', async (t) => {
    const { cli, store, mock } = await setup(t)
    store.curseforge.moderated = true
    assert.equal((await cli(['publish'])).code, 0)
    assert.equal((await cli(['publish'])).code, 0)
    assert.equal(mock.uploads('curseforge').length, 1)
})

test('curseforge: --retry sends again after the person looked', async (t) => {
    const { cli, store, mock } = await setup(t)
    mock.fault(UPLOAD.curseforge, 'lost-before')
    await cli(['publish'])
    assert.equal((await cli(['publish'])).code, 1)
    assert.equal((await cli(['publish', '--retry', 'curseforge:plugin'])).code, 0)
    assert.equal(store.curseforge.files.length, 1)
})

test('a run killed right after an upload does not upload it again', async (t) => {
    const { cli, store, mock } = await setup(t)
    // The state write after the upload fails for good: the same as the job being stopped there.
    await cli(['publish', '--skip', 'hangar,curseforge'])
    const release = store.github.releases[0]
    release.body = release.body.replace(/<!-- shipwright-state \S+ -->/, `<!-- shipwright-state ${Buffer.from(
        JSON.stringify({ entries: { 'modrinth:plugin': { status: 'sending', at: Date.now() } } })).toString('base64url')} -->`)
    assert.equal((await cli(['publish', '--skip', 'hangar,curseforge'])).code, 0)
    assert.equal(mock.uploads('modrinth').length, 1)
})

test('nothing is sent when the state cannot be written first', async (t) => {
    const { cli, mock } = await setup(t)
    await cli(['publish', '--skip', 'modrinth,hangar,curseforge'])
    mock.fault(/PATCH api\.github\.com\/.*\/releases\/\d+$/, 'reject', 99)
    await assert.rejects(cli(['publish']), /HTTP 400/)
    for (const platform of ['modrinth', 'hangar', 'curseforge']) assert.equal(mock.uploads(platform).length, 0)
})

test('a state write refused between two stores stops the next upload', async (t) => {
    const { cli, mock } = await setup(t)
    await cli(['publish', '--skip', 'modrinth,hangar,curseforge'])
    mock.fault(UPLOAD.modrinth, 'lost-before')
    // The first write of the run is the unchanged state; fail everything after it.
    mock.fault(/PATCH api\.github\.com/, 'pass', 1)
    mock.fault(/PATCH api\.github\.com/, 'reject', 99)
    await cli(['publish'])
    for (const platform of ['modrinth', 'hangar', 'curseforge']) assert.equal(mock.uploads(platform).length, 0)
})

for (const [platform, read] of [
    ['modrinth', /GET api\.modrinth\.com\/v2\/project\/my-plugin\/version$/],
    ['hangar', /GET hangar\.papermc\.io\/api\/v1\/projects\/MyPlugin\/versions\//],
    ['curseforge', /GET api\.curseforge\.com/],
]) {
    for (const kind of ['odd', '500-before']) {
        test(`${platform}: a ${kind} answer to "is it there?" uploads nothing`, async (t) => {
            const { cli, mock } = await setup(t)
            mock.fault(read, kind, 9)
            assert.equal((await cli(['publish'])).code, 1)
            assert.equal(mock.uploads(platform).length, 0)
        })
    }
}

test('the same version with other content is a conflict, not a second upload', async (t) => {
    const { cli, store, mock, root } = await setup(t, { config: { platforms: { modrinth: { project: 'my-plugin' } } } })
    store.modrinth.versions.push({ id: 'OLD', version_number: '1.2.0', loaders: ['paper'], files: [{ hashes: { sha1: 'other' } }] })
    const run = await cli(['publish'])
    assert.equal(run.code, 1)
    assert.match(run.text, /different file/)
    assert.equal(mock.uploads('modrinth').length, 0)
})

test('a rebuilt jar is replaced by the one already released', async (t) => {
    const { cli, store, root } = await setup(t)
    await cli(['publish', '--skip', 'hangar'])
    const released = hashes(readFileSync(join(root, 'target/MyPlugin-1.2.0.jar'))).sha256
    write(root, 'target/MyPlugin-1.2.0.jar', jar('1.2.0', '# built again\n'))
    const run = await cli(['publish'])
    assert.equal(run.code, 0, run.text)
    assert.equal(store.hangar.versions.get('1.2.0').downloads.PAPER.fileInfo.sha256Hash, released)
})

test('a file the build job did not produce is refused before any request', async (t) => {
    const { cli, mock, root } = await setup(t)
    write(root, 'SHA256SUMS', `${'0'.repeat(64)}  MyPlugin-1.2.0.jar\n`)
    await assert.rejects(cli(['publish', '--expect', join(root, 'SHA256SUMS')]), /not the file the build job produced/)
    assert.equal(mock.requests.length, 0)
})

test('the checksum from the build job is accepted', async (t) => {
    const { cli, root } = await setup(t)
    const sum = hashes(readFileSync(join(root, 'target/MyPlugin-1.2.0.jar'))).sha256
    write(root, 'SHA256SUMS', `${sum} *target/MyPlugin-1.2.0.jar\n`)
    assert.equal((await cli(['publish', '--expect', join(root, 'SHA256SUMS')])).code, 0)
})

test('a jar of another version is refused', async (t) => {
    const { cli, mock } = await setup(t, { files: { 'target/MyPlugin-1.2.0.jar': jar('1.1.0') } })
    await assert.rejects(cli(['publish']), /version 1\.1\.0/)
    assert.equal(mock.requests.length, 0)
})

test('a missing token is a failure, and the other stores still get the release', async (t) => {
    const { cli, store } = await setup(t)
    const run = await cli(['publish'], { extraEnv: { HANGAR_API_KEY: '' } })
    assert.equal(run.code, 1)
    assert.match(run.text, /HANGAR_API_KEY is not set/)
    assert.deepEqual(stored(store), { modrinth: 1, hangar: 0, curseforge: 1 })
})

test('an untested version a store does not know stops that store before upload', async (t) => {
    const { cli, mock } = await setup(t, { files: { 'supported-versions.json': '{"declared":["26.3","26.9"]}' } })
    const run = await cli(['publish'])
    assert.equal(run.code, 1)
    for (const platform of ['modrinth', 'hangar', 'curseforge']) assert.equal(mock.uploads(platform).length, 0)
})

test('plan shows the three requests and writes nothing', async (t) => {
    const { cli, mock } = await setup(t)
    const run = await cli(['plan'])
    assert.equal(run.code, 0, run.text)
    assert.deepEqual(JSON.parse(run.text).map((r) => r.platform), ['modrinth', 'hangar', 'curseforge'])
    assert.ok(mock.requests.every((r) => r.method === 'GET'))
})

test('status: release a new version, resume a half-done one, leave a finished or foreign one', async (t) => {
    const { cli, store, mock } = await setup(t)
    assert.match((await cli(['status'])).text, /not released yet/)
    mock.fault(UPLOAD.hangar, 'reject')
    await cli(['publish'])
    assert.match((await cli(['status'])).text, /unfinished: hangar:plugin/)
    await cli(['publish'])
    assert.match((await cli(['status'])).text, /already released everywhere/)
    store.github.releases[0].body = 'made by hand'
    assert.match((await cli(['status'])).text, /left alone/)
})

test('verify reports what is visible and treats moderation as waiting', async (t) => {
    const { cli, store } = await setup(t)
    store.curseforge.moderated = true
    await cli(['publish'])
    const run = await cli(['verify'])
    assert.equal(run.code, 0, run.text)
    assert.match(run.text, /modrinth:plugin: ok/)
    assert.match(run.text, /curseforge:plugin: waiting for moderation/)
    store.modrinth.versions.length = 0
    assert.equal((await cli(['verify'])).code, 1)
})

test('the announcement is posted once', async (t) => {
    const { cli, store } = await setup(t)
    const env = { DISCORD_WEBHOOK: 'https://discord.com/api/webhooks/1/x' }
    await cli(['publish'], { extraEnv: env })
    await cli(['publish'], { extraEnv: env })
    assert.equal(store.discord.length, 1)
    assert.deepEqual(store.discord[0].allowed_mentions, { parse: [] })
})

test('hide unlists the version on Modrinth', async (t) => {
    const { cli, store } = await setup(t)
    await cli(['publish'])
    assert.equal((await cli(['hide'])).code, 0)
    assert.equal(store.modrinth.versions[0].status, 'unlisted')
    assert.equal(store.github.releases[0].prerelease, true)
})
