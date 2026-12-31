// A bad token stops the whole release before anything exists; a store that is down does not.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { setup, stored } from './helpers.mjs'

const none = { modrinth: 0, hangar: 0, curseforge: 0 }
for (const [name, host] of [['Modrinth', 'api.modrinth.com'], ['Hangar', 'hangar.papermc.io'], ['CurseForge', 'dev.bukkit.org']]) {
    test(`a token ${name} refuses stops everything before the release is created`, async (t) => {
        const w = await setup(t)
        w.store.badTokens.add(host)
        await assert.rejects(w.cli(['publish', '--fewer-versions', 'allow']), /nothing was published: .*was refused/)
        assert.deepEqual(stored(w.store), none)
        assert.equal(w.store.github.releases.length, 0)
    })
}

test('a token that is not there stops everything too', async (t) => {
    const w = await setup(t)
    await assert.rejects(w.cli(['publish'], { extraEnv: { HANGAR_API_KEY: '' } }), /nothing was published: HANGAR_API_KEY is not set/)
    assert.deepEqual(stored(w.store), none)
})

test('a store that is only down does not hold the others back', async (t) => {
    const w = await setup(t)
    w.mock.fault(/api\.modrinth\.com/, '500-before', 99)
    assert.equal((await w.cli(['publish'])).code, 1)
    assert.deepEqual(stored(w.store), { modrinth: 0, hangar: 1, curseforge: 1 })
})
