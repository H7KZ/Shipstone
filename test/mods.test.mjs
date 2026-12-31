// Fabric and NeoForge mods, on Modrinth and CurseForge's mod side.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { setup, zip } from './helpers.mjs'

const config = {
    artifacts: ['fabric', 'neoforge'].map((kind) => ({
        id: kind, path: `build/MyMod-${kind}-{version}.jar`, kind, loaders: [kind], environment: ['Server'],
    })),
    java: [25],
    dependencies: [],
    platforms: {
        github: { repository: 'o/r' },
        modrinth: { project: 'my-plugin' },
        curseforge: { projectId: 99, type: 'mod' },
        hangar: { project: 'MyPlugin' },
        spigot: { resourceId: 110741 },
    },
}
const files = {
    'build/MyMod-fabric-1.2.0.jar': zip({ 'fabric.mod.json': '{"id":"mymod","version":"1.2.0"}' }),
    'build/MyMod-neoforge-1.2.0.jar': zip({ 'META-INF/neoforge.mods.toml': '[[mods]]\nmodId="mymod"\nversion="1.2.0"\n' }),
}

test('each loader gets its own version; plugin-only stores are left out', async (t) => {
    const { cli, store, mock } = await setup(t, { config, files })
    const run = await cli(['publish'])
    assert.equal(run.code, 0, run.text)
    assert.deepEqual(store.modrinth.versions.map((v) => [v.version_number, v.loaders]).sort(), [
        ['1.2.0+fabric', ['fabric']], ['1.2.0+neoforge', ['neoforge']],
    ])
    assert.equal(store.hangar.versions.size, 0)
    assert.equal(store.github.issues.length, 0)
    assert.deepEqual(mock.violations(), [])
    assert.equal((await cli(['publish'])).code, 0)
    assert.equal(mock.uploads('modrinth').length, 2)
    assert.equal(mock.uploads('curseforge').length, 2)
})

test('curseforge mods: minecraft, loader, environment and Java ids, on the mod host', async (t) => {
    const { cli, store } = await setup(t, { config, files })
    await cli(['publish'])
    const sent = Object.fromEntries(store.curseforge.files.map((f) => [f.fileName, [f.host, f.gameVersions]]))
    assert.deepEqual(sent, {
        'MyMod-fabric-1.2.0.jar': ['minecraft.curseforge.com', [2001, 3001, 4001, 5001]],
        'MyMod-neoforge-1.2.0.jar': ['minecraft.curseforge.com', [2001, 3002, 4001, 5001]],
    })
})

test('a fabric jar handed over as neoforge is refused', async (t) => {
    const swapped = { ...files, 'build/MyMod-neoforge-1.2.0.jar': files['build/MyMod-fabric-1.2.0.jar'] }
    const { cli, mock } = await setup(t, { config, files: swapped })
    await assert.rejects(cli(['publish']), /not a neoforge/)
    assert.equal(mock.requests.length, 0)
})

test('a mod artifact without an environment is not guessed', async (t) => {
    const bare = { ...config, artifacts: config.artifacts.map(({ environment, ...a }) => a) }
    const { cli, mock } = await setup(t, { config: bare, files })
    const run = await cli(['publish'])
    assert.equal(run.code, 1)
    assert.match(run.text, /environment/)
    assert.equal(mock.uploads('curseforge').length, 0)
})
