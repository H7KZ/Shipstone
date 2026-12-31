// New Minecraft versions and the self-writing release pull request.
import assert from 'node:assert/strict'
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { nextVersion } from '../src/prepare.mjs'
import { compareVersions } from '../src/watch.mjs'
import { CONFIG, setup, write } from './helpers.mjs'

test('detect offers only newer versions with a stable Paper build', async (t) => {
    const { cli, store } = await setup(t)
    store.fill = { '1.21.11': 'STABLE', '26.3': 'STABLE', '26.4': 'ALPHA', '26.4.1': 'STABLE', '26.5-rc-1': 'STABLE' }
    const run = await cli(['detect'])
    assert.deepEqual(JSON.parse(run.text).candidates, [{ version: '26.4.1', paperBuild: 7 }])
})

test('detect for mods needs every loader of the project to be ready', async (t) => {
    const artifacts = ['fabric', 'neoforge'].map((kind) => ({ id: kind, path: `target/${kind}-{version}.jar`, kind, loaders: [kind], environment: ['Server'] }))
    const { cli, store } = await setup(t, { config: { artifacts, platforms: { modrinth: { project: 'my-plugin' } } } })
    store.fabric = ['26.3', '26.4', '26.4.1']
    store.neoforge = ['26.3.0.5', '26.4.0.2', '26.4.1.1-beta']
    const run = await cli(['detect'])
    assert.deepEqual(JSON.parse(run.text).candidates.map((c) => c.version), ['26.4'])
})

test('versions sort by their numbers', () => {
    assert.deepEqual(['26.10', '26.2', '1.21.11', '1.21.9'].sort(compareVersions), ['1.21.9', '1.21.11', '26.2', '26.10'])
})

const record = (result, tag = 'v1.2.0', version = '26.4') =>
    ['record', '--version', version, '--result', result, '--tag', tag, '--paper-build', '31', '--run-url', 'https://example.org/run']

async function released(t) {
    const world = await setup(t)
    assert.equal((await world.cli(['publish'])).code, 0)
    return world
}

test('red: one issue, nothing claimed, repeated runs stay quiet', async (t) => {
    const world = await released(t)
    await world.cli(record('red'))
    await world.cli(record('red'))
    const issues = world.store.github.issues.filter((i) => i.body.includes('watch-26.4'))
    assert.equal(issues.length, 1)
    assert.equal(world.store.modrinth.patches.length, 0)
    assert.equal(world.store.curseforge.updates.length, 0)
    assert.equal(world.store.github.head, 'c0')
})

test('green: the version is recorded and added to the released files', async (t) => {
    const world = await released(t)
    const run = await world.cli(record('green'))
    assert.equal(run.code, 0, run.text)
    const data = JSON.parse(world.store.github.files['supported-versions.json'])
    assert.deepEqual(data.declared, ['26.3', '26.4'])
    assert.equal(data.tested['26.4'].paperBuild, 31)
    assert.deepEqual(world.store.modrinth.versions[0].game_versions, ['26.3', '26.4'])
    assert.deepEqual(world.store.curseforge.updates[0], { fileID: world.store.curseforge.files[0].id, gameVersions: [1006, 1007] })
    assert.match(run.text, /hangar: no public API/)
    assert.deepEqual(world.mock.violations(), [])
})

test('green for two versions keeps both', async (t) => {
    const world = await released(t)
    await world.cli(record('green'))
    await world.cli(record('green', 'v1.2.0', '26.4.1'))
    assert.deepEqual(JSON.parse(world.store.github.files['supported-versions.json']).declared, ['26.3', '26.4', '26.4.1'])
    assert.deepEqual(world.store.modrinth.versions[0].game_versions, ['26.3', '26.4', '26.4.1'])
})

test('green against an older release does not touch the newest files', async (t) => {
    const world = await released(t)
    const run = await world.cli(record('green', 'v1.1.0'))
    assert.match(run.text, /files not touched/)
    assert.equal(world.store.modrinth.patches.length, 0)
})

test('a protected branch gets a side branch and says so', async (t) => {
    const world = await released(t)
    world.store.github.protected = true
    const run = await world.cli(record('green'))
    assert.match(run.text, /merge the branch shipwright\/mc-26\.4/)
    assert.ok(world.store.github.refs.has('shipwright/mc-26.4'))
})

// ---- release pull request

const FOUR = {
    version: {
        file: 'pom.xml', pattern: '<revision>(.+?)</revision>',
        files: [
            { file: 'plugin.yml', pattern: '^version: (.+)$' },
            { file: 'e2e.xml', pattern: '<plugin.version>(.+?)</plugin.version>' },
            { file: 'bug.yml', pattern: 'placeholder: "(\\d+\\.\\d+\\.\\d+)"' },
        ],
    },
}

async function repo(t, ...commits) {
    const world = await setup(t, {
        config: FOUR,
        files: {
            'plugin.yml': 'name: x\nversion: 1.2.0\n',
            'e2e.xml': '<plugin.version>1.2.0</plugin.version>\n',
            'bug.yml': 'placeholder: "1.2.0"\n',
        },
    })
    world.git('init', '-q', '-b', 'main')
    world.git('add', '-A')
    world.git('commit', '-q', '-m', 'chore: start')
    world.git('tag', 'v1.2.0')
    for (const message of commits) world.git('commit', '-q', '--allow-empty', '-m', message)
    return world
}

test('the next version follows the commits', () => {
    const of = (...types) => types.map((type) => ({ type: type.replace('!', ''), breaking: type.endsWith('!') }))
    assert.equal(nextVersion('1.2.3', of('fix', 'docs')), '1.2.4')
    assert.equal(nextVersion('1.2.3', of('fix', 'feat')), '1.3.0')
    assert.equal(nextVersion('1.2.3', of('feat!')), '2.0.0')
    assert.equal(nextVersion('0.2.3', of('fix!')), '0.3.0')
    assert.equal(nextVersion('1.2.3', of('chore', 'docs')), undefined)
})

test('prepare bumps every file and writes the changelog; a mention does not notify', async (t) => {
    const world = await repo(t, 'feat(anvil): grindstone mode, thanks @someone', 'fix: keep lore', 'docs: words')
    const run = await world.cli(['prepare', '--write'])
    assert.equal(run.code, 0, run.text)
    for (const file of ['pom.xml', 'plugin.yml', 'e2e.xml', 'bug.yml']) {
        assert.match(readFileSync(join(world.root, file), 'utf8'), /1\.3\.0/, file)
    }
    const changelog = readFileSync(join(world.root, 'CHANGELOG.md'), 'utf8')
    assert.match(changelog, /## 1\.3\.0 - [\d-]+\n\n### Features\n\n- grindstone mode, thanks `@someone`\n\n### Fixes\n\n- keep lore/)
    assert.ok(changelog.indexOf('## 1.3.0') < changelog.indexOf('## 1.2.0'))
    // Bumped but not yet tagged: a second run must not bump again.
    assert.match((await world.cli(['prepare'])).text, /waiting to be released/)
})

test('notes written under Unreleased become the release notes and leave that section', async (t) => {
    const world = await repo(t, 'fix: one')
    const path = join(world.root, 'CHANGELOG.md')
    writeFileSync(path, '# Changelog\n\n## [Unreleased]\n\n### Added\n- hand written\n\n## [1.2.0] - 2026-01-01\n\n- old\n')
    assert.equal((await world.cli(['prepare', '--write'])).code, 0)
    const changelog = readFileSync(path, 'utf8')
    assert.match(changelog, /## \[Unreleased\]\n\n## \[1\.2\.1\] - [\d-]+\n\n### Added\n- hand written\n\n## \[1\.2\.0\]/)
    assert.equal(changelog.match(/hand written/g).length, 1)
})

test('a pattern that hits some other version stops prepare before anything is written', async (t) => {
    const world = await repo(t, 'fix: one')
    const path = join(world.root, 'pom.xml')
    const before = `${readFileSync(path, 'utf8')}\n<revision>9.9.9</revision>\n`
    writeFileSync(path, before)
    await assert.rejects(world.cli(['prepare', '--write']), /not the current/)
    assert.equal(readFileSync(path, 'utf8'), before)
})

test('nothing releasable, nothing prepared', async (t) => {
    const world = await repo(t, 'docs: words', 'chore: tidy')
    assert.match((await world.cli(['prepare', '--write'])).text, /no feat, fix/)
})

test('prepare --pr opens one pull request, updates it, and respects a hand edit', async (t) => {
    const world = await repo(t, 'fix: one')
    await world.cli(['prepare', '--pr', '--base', 'main'])
    await world.cli(['prepare', '--pr', '--base', 'main'])
    const { github } = world.store
    assert.equal(github.pulls.length, 1)
    assert.equal(github.pulls[0].title, 'chore(release): v1.2.1')
    assert.equal(github.head, 'c0', 'the base branch must not move')
    github.commits.set('human', { message: 'docs: my own wording' })
    github.refs.set('release/next', 'human')
    assert.match((await world.cli(['prepare', '--pr', '--base', 'main'])).text, /left alone/)
    assert.equal(github.refs.get('release/next'), 'human')
})
