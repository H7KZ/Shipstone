// One half of a release is worse than none, and silence is not a green light: the findings of the release safety audit.
import assert from 'node:assert/strict'
import { utimesSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { readState, writeState } from '../src/github.mjs'
import { CONFIG, jar, setup, stored, write, zip } from './helpers.mjs'

const none = { modrinth: 0, hangar: 0, curseforge: 0 }
const VERSIONS = (...declared) => ({ 'supported-versions.json': JSON.stringify({ declared }) })
const entries = (w) => readState(w.store.github.releases[0].body).entries

// ---- a refusal that is certain comes before the release, not in the middle of it

const other = { id: 'OLD', version_number: '1.2.0', loaders: ['paper'], game_versions: ['26.3'], files: [{ hashes: { sha1: 'other' } }] }
const certain = {
    'CurseForge does not know a Minecraft version': [(w) => w.store.unknown['dev.bukkit.org'] = ['26.4'], /curseforge does not know: 26\.4.*"declared" in supported-versions\.json/],
    'Modrinth does not know a Minecraft version': [(w) => w.store.unknown['api.modrinth.com'] = ['26.4'], /modrinth does not know .*26\.4.*"declared" in supported-versions\.json/],
    'Hangar does not know a Minecraft version': [(w) => w.store.unknown['hangar.papermc.io'] = ['26.4'], /hangar does not know .*26\.4.*"declared" in supported-versions\.json/],
    'Modrinth does not know a loader': [(w) => w.store.unknown['api.modrinth.com'] = ['folia'], /modrinth does not know the loaders folia.*"loaders"/],
    'a dependency is not on Modrinth': [(w) => w.store.missing.add('/v2/project/dep'), /no project "dep".*"dependencies"/],
    'the Modrinth project is not there': [(w) => w.store.missing.add('/v2/project/my-plugin'), /modrinth has no project "my-plugin".*platforms\.modrinth\.project/],
    'the Hangar project is not there': [(w) => w.store.missing.add('/api/v1/projects/MyPlugin'), /hangar has no project "MyPlugin".*platforms\.hangar\.project/],
    'Modrinth has this version with another file': [(w) => w.store.modrinth.versions.push(other), /modrinth: version 1\.2\.0 already exists with a different file/],
    'Hangar has this version with another file': [(w) => w.store.hangar.versions.set('1.2.0', {
        name: '1.2.0', platformDependencies: { PAPER: ['26.3'] }, downloads: { PAPER: { fileInfo: { sha256Hash: 'other' } } },
    }), /hangar: version 1\.2\.0 already exists with a different file/],
    'CurseForge has this file with another content': [(w) => w.store.curseforge.files.push({ fileName: 'MyPlugin-1.2.0.jar', md5: 'other' }),
        /curseforge: MyPlugin-1\.2\.0\.jar already exists with a different content/],
}
for (const [name, [arrange, says]] of Object.entries(certain)) {
    test(`nothing at all is published when ${name}`, async (t) => {
        const w = await setup(t, { files: VERSIONS('26.3', '26.4') })
        arrange(w)
        await assert.rejects(w.cli(['publish']), (error) => {
            assert.match(error.message, /^nothing was published: /)
            assert.match(error.message, says)
            assert.match(error.message, /--skip/)
            return true
        })
        assert.equal(w.store.github.releases.length, 0)
        for (const platform of ['modrinth', 'hangar', 'curseforge']) assert.equal(w.mock.uploads(platform).length, 0)
    })
}

test('every refusal is named at once', async (t) => {
    const w = await setup(t, { files: VERSIONS('26.3', '26.4') })
    w.store.unknown['dev.bukkit.org'] = ['26.4']
    w.store.unknown['hangar.papermc.io'] = ['26.4']
    await assert.rejects(w.cli(['publish']), /hangar does not know.*curseforge does not know/)
})

for (const [name, kind] of [['is rate limited', '429'], ['answers nonsense', 'odd']]) {
    test(`a store that only ${name} does not hold the others back`, async (t) => {
        const w = await setup(t)
        w.mock.fault(/hangar\.papermc\.io/, kind, 99)
        assert.equal((await w.cli(['publish'])).code, 1)
        assert.deepEqual(stored(w.store), { modrinth: 1, hangar: 0, curseforge: 1 })
    })
}

// One endpoint that is down must not hide what the others say for certain.
const partly = {
    'Hangar cannot sign in and does not know a version': [/authenticate/, (w) => w.store.unknown['hangar.papermc.io'] = ['26.4'], /hangar does not know .*26\.4/],
    'Hangar cannot sign in and has this version with another file': [/authenticate/, certain['Hangar has this version with another file'][0], /hangar: version 1\.2\.0 already exists/],
    'Hangar cannot sign in and lists more versions today': [/authenticate/, (w) => w.store.hangar.versions.set('1.1.0', { name: '1.1.0', platformDependencies: { PAPER: ['26.2'] }, downloads: {} }), /hangar lists Minecraft 26\.2/],
    'Modrinth has no version list now and lacks a loader': [/tag\/game_version/, (w) => w.store.unknown['api.modrinth.com'] = ['folia'], /modrinth does not know the loaders folia/],
    'Modrinth has no version list now and a conflict': [/tag\/game_version/, (w) => w.store.modrinth.versions.push(other), /modrinth: version 1\.2\.0 already exists/],
    'CurseForge has no version types now and does not know a version': [/version-types/, (w) => w.store.unknown['dev.bukkit.org'] = ['26.4'], /curseforge does not know: 26\.4/],
    'CurseForge has no version types now and a conflict': [/version-types/, certain['CurseForge has this file with another content'][0], /curseforge: MyPlugin-1\.2\.0\.jar already exists/],
}
for (const [name, [down, arrange, says]] of Object.entries(partly)) {
    test(`nothing at all is published when ${name}`, async (t) => {
        const w = await setup(t, { files: VERSIONS('26.3', '26.4') })
        arrange(w)
        w.mock.fault(down, '500-before', 999)
        await assert.rejects(w.cli(['publish']), says)
        assert.equal(w.store.github.releases.length, 0)
        assert.deepEqual([w.mock.uploads('modrinth'), w.mock.uploads('hangar'), w.mock.uploads('curseforge')], [[], [], []])
    })
}

test('a store that never answers holds the release up only for the time it is given', { timeout: 120_000 }, async (t) => {
    const w = await setup(t)
    w.mock.fault(/hangar\.papermc\.io/, 'hang', 999)
    const original = globalThis.fetch
    let first
    let released
    t.mock.method(globalThis, 'fetch', (url, init) => {
        if (String(url).includes('hangar.papermc.io')) first ??= Date.now()
        if (init?.method === 'POST' && String(url).endsWith('/releases')) released = Date.now()
        return original(url, init)
    })
    // Without a limit: eight questions or so, each three times two seconds.
    const run = await w.cli(['publish'], { timeoutMs: 2000, askMs: 400 })
    assert.equal(run.code, 1)
    assert.ok(released - first < 10_000, `${released - first} ms`)
    assert.deepEqual(stored(w.store), { modrinth: 1, hangar: 0, curseforge: 1 })
    assert.match(run.text, /^hangar: no clear answer before the release/m)
})

for (const name of ['Hangar does not know a Minecraft version', 'Hangar has this version with another file']) {
    test(`a sign-in that never answers does not use up the time in which ${name}`, { timeout: 120_000 }, async (t) => {
        const w = await setup(t, { files: VERSIONS('26.3', '26.4') })
        const [arrange, says] = certain[name]
        arrange(w)
        w.mock.fault(/authenticate/, 'hang', 999)
        await assert.rejects(w.cli(['publish'], { askMs: 8000 }), says)
        assert.equal(w.store.github.releases.length, 0)
    })
}

test('a different file that shows only after the release is out is not uploaded over', async (t) => {
    const w = await setup(t)
    w.store.modrinth.versions.push(other)
    // Both questions about the versions, three tries each, get no answer; the look right before the upload does.
    w.mock.fault(/GET api\.modrinth\.com\/v2\/project\/my-plugin\/version$/, '500-before', 6)
    const run = await w.cli(['publish'])
    assert.equal(run.code, 1)
    assert.match(run.text, /^modrinth:plugin: failed - version 1\.2\.0 already exists with a different file$/m)
    assert.equal(w.mock.uploads('modrinth').length, 0)
})

test('a project only its owner sees is not called missing while the sign-in is down', async (t) => {
    const w = await setup(t)
    w.store.missing.add('/api/v1/projects/MyPlugin')
    w.mock.fault(/authenticate/, '500-before', 999)
    assert.equal((await w.cli(['publish'])).code, 1)
    assert.deepEqual(stored(w.store), { modrinth: 1, hangar: 0, curseforge: 1 })
})

for (const status of [302, 400, 403, 404]) {
    test(`HTTP ${status} stops everything, blames no token that was not sent, and says a rerun can help`, async (t) => {
        const w = await setup(t)
        w.mock.fault(/api\.curseforge\.com/, status, 99)
        await assert.rejects(w.cli(['publish']), (error) => {
            assert.match(error.message, new RegExp(`^nothing was published: curseforge: GET \\S+ HTTP ${status}`))
            assert.match(error.message, /store in trouble.*run again later/)
            assert.doesNotMatch(error.message, /CURSEFORGE_TOKEN/)
            return true
        })
        assert.equal(w.store.github.releases.length, 0)
    })
}

test('a refusal of GitHub is not blamed on the token of a store', async (t) => {
    const w = await setup(t)
    w.mock.fault(/GET api\.github\.com\/repos\/o\/r\/releases$/, 'pass', 2)
    // Twice to look for this release; the third is about what the previous one listed.
    w.mock.fault(/GET api\.github\.com\/repos\/o\/r\/releases$/, 403, 99)
    await assert.rejects(w.cli(['publish']), (error) => /GITHUB_TOKEN was refused/.test(error.message) && !/MODRINTH_TOKEN/.test(error.message))
})

test('a rebuilt jar is no conflict with the file that was released', async (t) => {
    const w = await setup(t)
    assert.equal((await w.cli(['publish', '--skip', 'hangar,curseforge'])).code, 0)
    // The run died between the upload and writing it down.
    const release = w.store.github.releases[0]
    const state = readState(release.body)
    state.entries['modrinth:plugin'] = { status: 'sending', at: Date.now() }
    release.body = writeState(release.body, state)
    write(w.root, 'target/MyPlugin-1.2.0.jar', jar('1.2.0', '# built again\n'))
    const run = await w.cli(['publish'])
    assert.equal(run.code, 0, run.text)
    assert.deepEqual(stored(w.store), { modrinth: 1, hangar: 1, curseforge: 1 })
})

test('without GitHub, what the work folder says is done is not asked again', async (t) => {
    const w = await setup(t, { config: { platforms: { modrinth: { project: 'my-plugin' } } } })
    assert.equal((await w.cli(['publish'])).code, 0)
    write(w.root, 'target/MyPlugin-1.2.0.jar', jar('1.2.0', '# built again\n'))
    const run = await w.cli(['publish'])
    assert.equal(run.code, 0, run.text)
    assert.match(run.text, /already done/)
})

test('a refusal after half a release does not claim that nothing is out', async (t) => {
    const w = await setup(t, { files: VERSIONS('26.3', '26.4') })
    assert.equal((await w.cli(['publish', '--only', 'modrinth'])).code, 0)
    w.store.unknown['dev.bukkit.org'] = ['26.4']
    await assert.rejects(w.cli(['publish']), /^Error: nothing more was published: curseforge/)
    assert.deepEqual(stored(w.store), { modrinth: 1, hangar: 0, curseforge: 0 })
})

// ---- a store that gets nothing is not silent

const mod = { id: 'fabric', path: 'build/MyMod-{version}.jar', kind: 'fabric', loaders: ['fabric'], environment: ['Server'] }
const MOD_JAR = { 'build/MyMod-1.2.0.jar': zip({ 'fabric.mod.json': '{"id":"mymod","version":"1.2.0"}' }) }
const only = (platforms) => ({ github: { repository: 'o/r' }, modrinth: { project: 'my-plugin' }, ...platforms })

for (const [name, config, says] of [
    ['CurseForge for mods with a plugin', { platforms: only({ curseforge: { projectId: 1, type: 'mod' } }) }, /platforms\.curseforge.*fits no artifact.*"type"/],
    ['CurseForge for plugins with a mod', { artifacts: [mod], platforms: only({ curseforge: { projectId: 1, type: 'bukkit' } }) }, /platforms\.curseforge.*fits no artifact.*"type"/],
    ['Hangar with a mod', { artifacts: [mod], platforms: only({ hangar: { project: 'MyPlugin' } }) }, /platforms\.hangar.*fits no artifact/],
    ['SpigotMC with a mod', { artifacts: [mod], platforms: only({ spigot: { resourceId: 1 } }) }, /platforms\.spigot.*fits no artifact/],
]) {
    test(`${name} is refused by every command`, async (t) => {
        const w = await setup(t, { config, files: MOD_JAR })
        for (const command of ['publish', 'verify', 'status', 'plan', 'check']) await assert.rejects(w.cli([command]), says)
        assert.equal(w.mock.requests.length, 0)
    })
}

for (const [argv, says] of [
    [['--only', 'modrnth'], /--only: unknown name "modrnth".*modrinth, hangar, curseforge/],
    [['--only', ''], /--only names nothing/],
    [['--only', 'modrinth,github'], /--only: unknown name "github"/],
    [['--skip', 'hanger'], /--skip: unknown name "hanger"/],
    [['--retry', 'curseforge:plugn'], /--retry: unknown name "curseforge:plugn".*curseforge:plugin/],
]) {
    test(`publish ${argv.join(' ') || '""'} is refused before anything is asked`, async (t) => {
        const w = await setup(t)
        for (const command of ['publish', 'verify', 'plan']) await assert.rejects(w.cli([command, ...argv]), says)
        assert.equal(w.mock.requests.length, 0)
    })
}

test('a store that is not configured cannot be the only one', async (t) => {
    const w = await setup(t, { config: { platforms: only({}) } })
    await assert.rejects(w.cli(['publish', '--only', 'hangar']), /--only: unknown name "hangar"/)
    // Leaving out what is not there, and the template's "--retry none", change nothing.
    assert.equal((await w.cli(['publish', '--skip', 'hangar', '--retry', 'none'])).code, 0)
})

test('"--skip none" skips nothing, for publish and verify', async (t) => {
    const w = await setup(t)
    for (const command of ['publish', 'verify']) {
        const run = await w.cli([command, '--skip', 'none'])
        assert.equal(run.code, 0, run.text)
    }
    assert.deepEqual(stored(w.store), { modrinth: 1, hangar: 1, curseforge: 1 })
})

test('--only and --skip that leave no store are refused', async (t) => {
    const w = await setup(t)
    await assert.rejects(w.cli(['publish', '--only', 'modrinth', '--skip', 'modrinth']), /--only and --skip leave no store/)
    assert.equal(w.mock.requests.length, 0)
})

test('a project without artifacts may name a store, but has nothing to publish there', async (t) => {
    const w = await setup(t, { config: { artifacts: [] } })
    assert.equal((await w.cli(['status'])).code, 0)
    for (const command of ['publish', 'verify']) await assert.rejects(w.cli([command]), /"artifacts" is empty/)
    assert.equal(w.store.github.releases.length, 0)
})

test('plan names what it leaves out and what it could not look up', async (t) => {
    const w = await setup(t, { config: { artifacts: [...CONFIG.artifacts, mod] }, files: MOD_JAR })
    const run = await w.cli(['plan', '--skip', 'modrinth'], { extraEnv: { CURSEFORGE_TOKEN: '' } })
    const rows = JSON.parse(run.text)
    const of = (platform, artifact) => rows.find((r) => r.platform === platform && r.artifact === artifact)
    assert.match(of('modrinth', 'plugin').leftOut, /--only or --skip/)
    assert.match(of('hangar', 'fabric').leftOut, /takes no fabric/)
    assert.match(of('curseforge', 'plugin').notChecked, /CURSEFORGE_TOKEN is not set/)
    assert.equal(of('hangar', 'plugin').notChecked, undefined)
})

test('whatever is left out is said', async (t) => {
    const w = await setup(t, { config: { artifacts: [...CONFIG.artifacts, mod] }, files: MOD_JAR })
    const run = await w.cli(['publish', '--skip', 'modrinth'])
    assert.equal(run.code, 0, run.text)
    assert.match(run.text, /^modrinth:plugin: left out by --only or --skip$/m)
    assert.match(run.text, /^hangar:fabric: left out, it takes no fabric$/m)
    assert.match(run.text, /^curseforge:fabric: left out, it takes no fabric$/m)
})

// ---- verify: not asked is not green

const MODS = { config: { artifacts: [mod], dependencies: [], platforms: only({ curseforge: { projectId: 99, type: 'mod' } }) }, files: MOD_JAR }

test('verify does not call a mod that was never sent to CurseForge green', async (t) => {
    const w = await setup(t, MODS)
    for (const more of [[], ['--unchecked', 'allow']]) {
        const run = await w.cli(['verify', '--only', 'curseforge', ...more])
        assert.equal(run.code, 1, run.text)
        assert.match(run.text, /curseforge:fabric: not checked, and no upload is recorded/)
    }
})

test('verify says a mod on CurseForge was not checked, at once, and is green only when that is allowed', { timeout: 60_000 }, async (t) => {
    const w = await setup(t, MODS)
    assert.equal((await w.cli(['publish'])).code, 0)
    const run = await w.cli(['verify', '--wait', '10'])
    assert.equal(run.code, 1, run.text)
    assert.match(run.text, /modrinth:fabric: ok/)
    assert.match(run.text, new RegExp(`curseforge:fabric: not checked, accepted as file ${w.store.curseforge.files[0].id}`))
    assert.match(run.text, /--unchecked allow/)
    assert.equal((await w.cli(['verify', '--unchecked', 'allow'])).code, 0)
    // The permission is about what cannot be asked, not about what was asked and is missing.
    w.store.modrinth.versions.length = 0
    assert.equal((await w.cli(['verify', '--unchecked', 'allow'])).code, 1)
})

test('a Bukkit file that was never uploaded is not "waiting for moderation"', async (t) => {
    const w = await setup(t)
    assert.equal((await w.cli(['publish', '--skip', 'curseforge'])).code, 0)
    const run = await w.cli(['verify'])
    assert.equal(run.code, 1, run.text)
    assert.match(run.text, /curseforge:plugin: not visible, and no upload is recorded/)
})

test('verify that asks no store is not green', async (t) => {
    const w = await setup(t)
    assert.equal((await w.cli(['publish'])).code, 0)
    const all = await w.cli(['verify', '--skip', 'modrinth,hangar,curseforge'])
    assert.equal(all.code, 1, all.text)
    const some = await w.cli(['verify', '--only', 'modrinth'])
    assert.equal(some.code, 0, some.text)
    assert.match(some.text, /hangar:plugin: not checked, left out by --only or --skip/)
})

// ---- record and publish at the same time

const record = (version) => ['record', '--version', version, '--result', 'green', '--tag', 'v1.2.0', '--paper-build', '31']

test('an upload finished while record runs stays written down', async (t) => {
    const w = await setup(t)
    w.store.curseforge.moderated = true
    assert.equal((await w.cli(['publish', '--skip', 'curseforge'])).code, 0)
    const original = globalThis.fetch
    let published
    t.mock.method(globalThis, 'fetch', async (url, init) => {
        // record has read the release; before its next store call, a rerun of publish finishes CurseForge.
        if (!published && init?.method === 'PATCH' && String(url).includes('api.modrinth.com')) {
            published = true
            const release = w.store.github.releases[0]
            const state = readState(release.body)
            state.entries['curseforge:plugin'] = { status: 'done', id: 42 }
            release.body = writeState(release.body, state)
        }
        return original(url, init)
    })
    await w.cli(record('26.4'))
    assert.equal(published, true)
    assert.equal(entries(w)['curseforge:plugin']?.id, 42)
    // So the next push does not send the file again.
    await w.cli(['publish', '--only', 'curseforge'])
    assert.equal(w.mock.uploads('curseforge').length, 0)
})

test('record never writes the release, so publish cannot lose or undo what it knows', async (t) => {
    const w = await setup(t)
    assert.equal((await w.cli(['publish'])).code, 0)
    const before = w.mock.requests.length
    assert.equal((await w.cli(record('26.4'))).code, 0)
    assert.deepEqual(w.mock.requests.slice(before).filter((r) => r.method !== 'GET' && r.path.includes('/releases')), [])
})

test('on a protected branch a second version keeps the first, which is still on its side branch', async (t) => {
    const w = await setup(t)
    assert.equal((await w.cli(['publish'])).code, 0)
    w.store.github.protected = true
    await w.cli(record('26.4'))
    await w.cli(record('26.4.1'))
    assert.deepEqual(w.store.curseforge.updates.at(-1).gameVersions.sort(), [1006, 1007, 1008])
})

test('what an older Shipstone noted in the release still counts', async (t) => {
    const w = await setup(t)
    assert.equal((await w.cli(['publish'])).code, 0)
    const release = w.store.github.releases[0]
    release.body = writeState(release.body, { ...readState(release.body), added: ['26.4'] })
    await w.cli(record('26.4.1'))
    assert.deepEqual(w.store.curseforge.updates.at(-1).gameVersions.sort(), [1006, 1007, 1008])
})

test('a version proven for another release is not claimed for this one', async (t) => {
    const tested = { '26.2': { release: 'v1.1.0' }, '26.1': { release: 'v1.2.0' } }
    const w = await setup(t, { files: { 'supported-versions.json': JSON.stringify({ declared: ['26.3'], tested }) } })
    assert.equal((await w.cli(['publish'])).code, 0)
    await w.cli(record('26.4'))
    // 26.1, 26.3 and 26.4, not 26.2.
    assert.deepEqual(w.store.curseforge.updates.at(-1).gameVersions.sort(), [1004, 1006, 1007])
})

for (const [what, read] of [['the side branches', /matching-refs/], ['the newest release', /releases\/latest/]]) {
    test(`record that cannot read ${what} commits nothing, so the next night does it all`, async (t) => {
        const w = await setup(t)
        assert.equal((await w.cli(['publish'])).code, 0)
        w.mock.fault(read, '500-before', 3)
        await assert.rejects(w.cli(record('26.4')), /HTTP 500/)
        assert.equal(w.store.github.head, 'c0')
        assert.equal((await w.cli(record('26.4'))).code, 0)
        assert.deepEqual(w.store.modrinth.versions[0].game_versions, ['26.3', '26.4'])
    })
}

/** Runs a command, publish by default, with the process "dying" at its n-th write: that one and everything after it get no answer. */
async function dying(w, t, n, reaches, argv = ['publish']) {
    const original = globalThis.fetch
    let seen = 0
    const mocked = t.mock.method(globalThis, 'fetch', async (url, init) => {
        if (seen >= n) throw new TypeError('the process is gone')
        // Signing in at Hangar changes nothing.
        if (init?.method !== 'GET' && !String(url).includes('/authenticate')) seen++
        if (seen === n && !reaches) throw new TypeError('the process is gone')
        const answer = await original(url, init)
        if (seen === n) throw new TypeError('the process is gone')
        return answer
    })
    await w.cli(argv).catch(() => {})
    mocked.mock.restore()
    return seen >= n
}

test('wherever a run dies, the reruns send nothing twice', { timeout: 300_000 }, async (t) => {
    for (const moderated of [false, true]) {
        for (const reaches of [false, true]) {
            for (let n = 1; ; n++) {
                const w = await setup(t)
                w.store.curseforge.moderated = moderated
                const died = await dying(w, t, n, reaches)
                await w.cli(['publish']).catch(() => {})
                await w.cli(['publish']).catch(() => {})
                const where = `request ${n}, ${reaches ? 'after' : 'before'} it arrived, moderated ${moderated}`
                for (const [store, count] of Object.entries(stored(w.store))) assert.ok(count <= 1, `${store} has ${count}: ${where}`)
                assert.equal(w.store.github.releases.length, 1, where)
                assert.equal(stored(w.store).modrinth + stored(w.store).hangar, 2, where)
                w.mock.close()
                if (!died) break
            }
        }
    }
})

test('wherever record dies, the next night makes up for it', { timeout: 300_000 }, async (t) => {
    for (const reaches of [false, true]) {
        for (let n = 1; ; n++) {
            const w = await setup(t)
            w.store.fill['26.4'] = 'STABLE'
            assert.equal((await w.cli(['publish'])).code, 0)
            const died = await dying(w, t, n, reaches, record('26.4'))
            // The next night looks at the branch as it is now.
            write(w.root, 'supported-versions.json', w.store.github.files['supported-versions.json'])
            if (JSON.parse((await w.cli(['detect'])).text).candidates.length) await w.cli(record('26.4'))
            const where = `write ${n}, ${reaches ? 'after' : 'before'} it arrived`
            assert.deepEqual(JSON.parse(w.store.github.files['supported-versions.json']).declared, ['26.3', '26.4'], where)
            assert.deepEqual(w.store.modrinth.versions[0].game_versions, ['26.3', '26.4'], where)
            assert.deepEqual(w.store.curseforge.updates.at(-1)?.gameVersions, [1006, 1007], where)
            // Hangar is left to a person, who has to hear of it.
            assert.equal(w.store.github.issues.filter((i) => i.body.includes('watch-26.4')).length, 1, where)
            w.mock.close()
            if (!died) break
        }
    }
})

test('a release file whose upload was cut off is sent again', async (t) => {
    const w = await setup(t)
    assert.equal((await w.cli(['publish', '--skip', 'modrinth,hangar,curseforge'])).code, 0)
    const [asset] = w.store.github.assets.values()
    Object.assign(asset, { state: 'starter', digest: null, bytes: Buffer.alloc(0) })
    const run = await w.cli(['publish'])
    assert.equal(run.code, 0, run.text)
    assert.deepEqual([...w.store.github.assets.values()].map((a) => a.state), ['uploaded'])
})

// ---- a release from a person's computer

const LOCAL = { local: true }
const red = (w) => ({ [w.git('rev-parse', 'HEAD').trim()]: [{ id: 9, status: 'completed', run_attempt: 1, jobs: [{ name: 'test', status: 'completed', conclusion: 'failure' }] }] })
const green = (w) => JSON.parse(JSON.stringify(red(w)).replace('failure', 'success'))

test('a local publish tags the commit it was built from', async (t) => {
    const w = await setup(t, LOCAL)
    // A variable left over from somewhere else does not decide it.
    const run = await w.cli(['publish'], { extraEnv: { GITHUB_SHA: 'f'.repeat(40) } })
    assert.equal(run.code, 0, run.text)
    assert.equal(w.store.github.releases[0].target_commitish, w.git('rev-parse', 'HEAD').trim())
})

for (const [name, arrange, says] of [
    ['a changed file', (w) => write(w.root, 'pom.xml', '<revision>1.2.0</revision> changed'), /not committed.*pom\.xml/],
    ['a new file', (w) => write(w.root, 'src/New.java', 'class New {}'), /not committed.*src\/New\.java/],
    ['a commit GitHub does not have', (w) => w.store.github.unpushed = true, /GitHub does not have.*push it/],
    ['a jar older than the commit', (w) => utimesSync(join(w.root, 'target/MyPlugin-1.2.0.jar'), 1e9, 1e9), /MyPlugin-1\.2\.0\.jar is older.*build it again/],
]) {
    test(`a local publish with ${name} is refused`, async (t) => {
        const w = await setup(t, LOCAL)
        arrange(w)
        await assert.rejects(w.cli(['publish']), says)
        assert.equal(w.store.github.releases.length, 0)
        assert.deepEqual(stored(w.store), none)
    })
}

/** Git as it will be in an hour. */
function later(w, ...args) {
    process.env.GIT_COMMITTER_DATE = `${Math.floor(Date.now() / 1000) + 3600} +0000`
    try {
        w.git(...args)
    } finally {
        delete process.env.GIT_COMMITTER_DATE
    }
}

test('a jar built before the newest commit is refused, also when the clone is older than the jar', async (t) => {
    const w = await setup(t, LOCAL)
    later(w, 'commit', '-q', '--allow-empty', '-m', 'fix: after the build')
    await assert.rejects(w.cli(['publish']), /MyPlugin-1\.2\.0\.jar is older.*build it again/)
    assert.equal(w.store.github.releases.length, 0)
})

test('another branch on the same commit does not make the jar old', async (t) => {
    const w = await setup(t, LOCAL)
    later(w, 'switch', '-q', '-c', 'other')
    const run = await w.cli(['publish'])
    assert.equal(run.code, 0, run.text)
})

test('a publish outside a git repository is refused when it would make a tag', async (t) => {
    const w = await setup(t)
    await assert.rejects(w.cli(['publish'], { extraEnv: { GITHUB_ACTIONS: '', GITHUB_SHA: '' } }), /cannot tell which commit/)
    assert.equal(w.store.github.releases.length, 0)
})

test('in Actions a release without a commit is refused', async (t) => {
    const w = await setup(t)
    await assert.rejects(w.cli(['publish'], { extraEnv: { GITHUB_SHA: '' } }), /GITHUB_SHA is not a commit/)
    assert.equal(w.store.github.releases.length, 0)
})

test('a local publish demands the required checks of its commit', async (t) => {
    const w = await setup(t, { ...LOCAL, config: { requiredChecks: ['test'] } })
    const publish = ['publish', '--checks-wait', '0']
    await assert.rejects(w.cli(publish), /nothing released, checks not green/)
    w.store.github.runs = red(w)
    await assert.rejects(w.cli(publish), /nothing released, checks failed/)
    assert.equal(w.store.github.releases.length, 0)
    w.store.github.runs = green(w)
    const run = await w.cli(publish)
    assert.equal(run.code, 0, run.text)
})

test('only an explicit switch releases untested from here, and it says so', async (t) => {
    const w = await setup(t, { ...LOCAL, config: { requiredChecks: ['test'] } })
    const run = await w.cli(['publish', '--untested', 'allow'])
    assert.equal(run.code, 0, run.text)
    assert.match(run.text, /WARNING: .*without asking for: test/)
    const ci = await setup(t, { config: { requiredChecks: ['test'] } })
    await assert.rejects(ci.cli(['publish', '--untested', 'allow']), /--untested is only for a publish outside Actions/)
    assert.deepEqual(stored(ci.store), none)
})

test('a local publish without "requiredChecks" says that no test was demanded', async (t) => {
    const w = await setup(t, { ...LOCAL, config: { requiredChecks: undefined } })
    const run = await w.cli(['publish'])
    assert.equal(run.code, 0, run.text)
    assert.match(run.text, /WARNING: .*without demanding any test/)
})

// ---- versions

for (const version of ['1.2.0-SNAPSHOT', '1.2.0-dev', '1.2.0-beta-SNAPSHOT', '1.2.0-1']) {
    test(`${version} is no release`, async (t) => {
        const w = await setup(t, { version })
        await assert.rejects(w.cli(['publish']), /alpha, beta, rc or pre/)
        assert.equal(w.mock.requests.length, 0)
    })
}

for (const [version, type] of [['1.2.0-beta.2', 'beta'], ['1.2.0-RC1', 'beta'], ['1.2.0-pre-3', 'beta'], ['1.2.0-alpha', 'alpha']]) {
    test(`${version} goes out as ${type}`, async (t) => {
        const w = await setup(t, { version })
        const run = await w.cli(['publish'])
        assert.equal(run.code, 0, run.text)
        assert.equal(w.store.modrinth.versions[0].version_type, type)
        assert.equal(w.store.github.releases[0].prerelease, true)
    })
}
