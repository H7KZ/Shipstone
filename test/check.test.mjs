// Drift check, issues, listing sync.
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { CONFIG, TOKENS, setup } from './helpers.mjs'

/** A published release, then whatever the test changes. */
async function released(t, options) {
    const world = await setup(t, options)
    const run = await world.cli(['publish'])
    assert.equal(run.code, 0, run.text)
    const { store } = world
    store.spigot.current_version = '1.2.0'
    store.modrinth.project.body = '# MyPlugin\n\nDoes things.'
    store.modrinth.project.title = 'MyPlugin'
    store.modrinth.project.source_url = 'https://example.org/src'
    store.hangar.page = '# MyPlugin\n\nDoes things.'
    world.run = async () => {
        const out = join(world.root, 'drift.json')
        const before = world.mock.requests.length
        const result = await world.cli(['check', '--out', out])
        world.checkRequests = world.mock.requests.slice(before)
        return { ...result, drift: JSON.parse(readFileSync(out, 'utf8')) }
    }
    return world
}
const fields = (drift) => drift.items.map((i) => `${i.platform} ${i.field}`)

test('stores that match the repository have no differences', async (t) => {
    const { run } = await released(t)
    const { code, drift, text } = await run()
    assert.equal(code, 0, text)
    assert.deepEqual(fields(drift), [])
})

test('the check reads only and holds no store token', async (t) => {
    const world = await released(t)
    await world.run()
    for (const request of world.checkRequests) {
        assert.ok(['GET', 'HEAD'].includes(request.method), `${request.method} ${request.host}`)
        for (const name of ['MODRINTH_TOKEN', 'HANGAR_API_KEY', 'CURSEFORGE_TOKEN']) {
            assert.ok(!JSON.stringify(request.headers).includes(TOKENS[name]))
        }
        assert.ok(!JSON.stringify(request.headers).includes('mock-session-token'))
    }
})

test('missing files, untested versions, stale texts and dead links are found', async (t) => {
    const world = await released(t)
    const { store } = world
    store.hangar.versions.clear()
    store.modrinth.versions[0].game_versions = ['26.3', '26.4']
    store.modrinth.project.description = 'Old summary.'
    store.spigot.current_version = '1.1.0'
    store.spigot.supported_minecraft_versions = ['26.3', '26.4']
    store.dead.add('https://example.org/src')
    const { drift } = await world.run()
    assert.deepEqual(fields(drift).sort(), [
        'hangar file MyPlugin-1.2.0.jar', 'links https://example.org/src', 'modrinth summary',
        'modrinth untested versions listed', 'spigot untested versions listed', 'spigot version',
    ])
})

test('an odd answer is an error and not a difference', async (t) => {
    const world = await released(t)
    world.mock.fault(/GET api\.modrinth\.com/, 'odd', 9)
    const { code, drift } = await world.run()
    assert.equal(code, 1)
    assert.ok(drift.errors.some((e) => e.platform === 'modrinth'))
    assert.ok(!fields(drift).some((f) => f.startsWith('modrinth')))
})

test('one issue: opened, left alone when nothing changes, closed when fixed', async (t) => {
    const world = await released(t)
    const { store, cli, mock } = world
    const drifted = () => store.github.issues.filter((i) => i.body.includes('shipwright-issue drift'))
    const report = async () => {
        await world.run()
        return cli(['report', '--in', join(world.root, 'drift.json')])
    }
    store.modrinth.project.description = 'Old summary.'
    await report()
    const writes = () => mock.requests.filter((r) => r.method === 'PATCH' && r.path.includes('/issues/')).length
    const before = writes()
    await report()
    assert.equal(drifted().length, 1)
    assert.equal(writes(), before)
    store.modrinth.project.description = 'Summary.'
    await report()
    assert.equal(drifted()[0].state, 'closed')
})

test('sync shows a difference and leaves it until the owner allows the field', async (t) => {
    const world = await released(t)
    world.store.modrinth.project.description = 'Edited on the site.'
    const run = await world.cli(['sync'])
    assert.equal(run.code, 0, run.text)
    assert.match(run.text, /difference only: add "modrinth.summary"/)
    assert.equal(world.store.modrinth.project.description, 'Edited on the site.')
})

const allow = (...keys) => ({ config: { sync: { overwrite: keys } } })

test('sync writes allowed fields, says what was there before, and a dry run writes nothing', async (t) => {
    const world = await released(t, allow('modrinth.summary', 'hangar.description'))
    world.store.modrinth.project.description = 'Edited on the site.'
    world.store.hangar.page = 'Old page.'
    const dry = await world.cli(['sync', '--dry-run'])
    assert.match(dry.text, /would write/)
    assert.equal(world.store.modrinth.project.description, 'Edited on the site.')
    const run = await world.cli(['sync'])
    assert.equal(run.code, 0, run.text)
    assert.match(run.text, /Edited on the site/)
    assert.equal(world.store.modrinth.project.description, 'Summary.')
    assert.equal(world.store.hangar.page, '# MyPlugin\n\nDoes things.')
    assert.deepEqual(world.mock.violations(), [])
    assert.ok(!world.mock.requests.some((r) => r.method === 'DELETE'))
})

test('sync stops after the allowed number of writes', async (t) => {
    const world = await released(t, {
        config: { sync: { overwrite: ['modrinth.summary', 'modrinth.name', 'modrinth.source'], maxWrites: 2 } },
    })
    Object.assign(world.store.modrinth.project, { description: 'x', title: 'x', source_url: 'https://example.org/x' })
    const run = await world.cli(['sync'])
    assert.equal(world.store.modrinth.patches.length, 2)
    assert.match(run.text, /postponed/)
})

test('sync never writes an empty source over a store', async (t) => {
    const world = await released(t, { ...allow('modrinth.description'), files: { 'store/description.md': '' } })
    world.store.modrinth.project.body = 'Written on the site.'
    const run = await world.cli(['sync'])
    assert.equal(world.store.modrinth.patches.length, 0, run.text)
    assert.equal(world.store.modrinth.project.body, 'Written on the site.')
})

test('an empty link in the source does not wipe the link on the store', async (t) => {
    const links = { source: 'https://example.org/src', wiki: '' }
    const world = await released(t, {
        config: {
            listing: { summary: 'Summary.', description: 'store/description.md', license: 'MIT', links },
            sync: { overwrite: ['modrinth.wiki'] },
        },
    })
    world.store.modrinth.project.wiki_url = 'https://example.org/wiki'
    const run = await world.cli(['sync'])
    assert.match(run.text, /skipped: the source is empty/)
    assert.equal(world.store.modrinth.patches.length, 0, run.text)
})

test('sync writes nothing to a store whose answer was odd', async (t) => {
    const world = await released(t, allow('modrinth.summary'))
    world.store.modrinth.project.description = 'x'
    world.mock.fault(/GET api\.modrinth\.com\/v2\/project\/my-plugin\/version/, '500-before', 9)
    const run = await world.cli(['sync'])
    assert.equal(run.code, 1)
    assert.equal(world.store.modrinth.patches.length, 0)
})

test('a text over the store limit is not written', async (t) => {
    const world = await released(t, {
        config: { sync: { overwrite: ['modrinth.summary'] }, listing: { ...CONFIG.listing, summary: 'x'.repeat(300) } },
    })
    const run = await world.cli(['sync'])
    assert.equal(world.store.modrinth.patches.length, 0)
    assert.match(run.text, /300 characters/)
})

test('a missing icon and gallery image are added', async (t) => {
    const world = await released(t, {
        config: { listing: { ...CONFIG.listing, icon: 'assets/icon.png', gallery: [{ file: 'assets/a.png', title: 'Anvil' }] } },
        files: { 'assets/icon.png': 'png', 'assets/a.png': 'png' },
    })
    world.store.modrinth.project.icon_url = null
    const run = await world.cli(['sync'])
    assert.equal(run.code, 0, run.text)
    assert.equal(world.store.modrinth.project.icon_url, 'set')
    assert.deepEqual(world.store.modrinth.project.gallery, [{ title: 'Anvil' }])
})

test('a config path cannot reach outside the repository', async (t) => {
    const world = await setup(t, { config: { listing: { ...CONFIG.listing, description: '../secret.md' } } })
    await assert.rejects(world.cli(['manual']), /leaves the repository/)
})
