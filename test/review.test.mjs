// One test per finding of the code review.
import assert from 'node:assert/strict'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { jar, setup, stored } from './helpers.mjs'

const CF = ['publish', '--only', 'curseforge']

for (const status of [400, 429]) {
    test(`a state write refused with ${status} after an accepted upload does not upload again`, async (t) => {
        const w = await setup(t)
        w.store.curseforge.moderated = true
        const original = globalThis.fetch
        let refuse = true
        t.mock.method(globalThis, 'fetch', (url, init) => {
            const after = w.store.curseforge.files.length > 0
            if (refuse && after && init?.method === 'PATCH' && String(url).includes('api.github.com')) {
                refuse = false
                return Promise.resolve(new Response('no', { status, headers: { 'retry-after': '1' } }))
            }
            return original(url, init)
        })
        // A rate limit is retried and succeeds; a refusal fails the run. Neither may cost a second upload.
        assert.equal((await w.cli(CF)).code, status === 429 ? 0 : 1)
        await w.cli(CF)
        assert.equal(w.store.curseforge.files.length, 1)
    })
}

test('re-running a retry run does not upload again', async (t) => {
    const w = await setup(t)
    w.store.curseforge.moderated = true
    const upload = /POST dev\.bukkit\.org\/api\/projects\/.*upload-file/
    w.mock.fault(upload, 'lost')
    await w.cli(CF)
    w.mock.fault(upload, 'lost')
    const retry = [...CF, '--retry', 'curseforge:plugin']
    await w.cli(retry, { extraEnv: { GITHUB_RUN_ID: '1' } })
    await w.cli(retry, { extraEnv: { GITHUB_RUN_ID: '1' } })
    // The first try and the one permitted retry; "Re-run failed jobs" adds nothing.
    assert.equal(w.store.curseforge.files.length, 2)
})

test('a release made without the tool is not added to', async (t) => {
    const w = await setup(t)
    w.store.github.releases.push({ id: 7, tag_name: 'v1.2.0', draft: false, body: 'by hand' })
    await assert.rejects(w.cli(['publish']), /released without this tool/)
    assert.deepEqual(stored(w.store), { modrinth: 0, hangar: 0, curseforge: 0 })
})

test('verify asks about the released file, not a rebuilt one', async (t) => {
    const w = await setup(t)
    assert.equal((await w.cli(['publish'])).code, 0)
    writeFileSync(join(w.root, 'target/MyPlugin-1.2.0.jar'), jar('1.2.0', 'description: rebuilt\n'))
    const run = await w.cli(['verify'])
    assert.equal(run.code, 0, run.text)
})

const A = { GITHUB_SHA: 'a'.repeat(40) }

test('a draft left by an earlier commit is made again, so the tag names the released commit', async (t) => {
    const w = await setup(t)
    w.store.github.releases.push({ id: 7, tag_name: 'v1.2.0', draft: true, body: `<!-- shipwright-state ${Buffer.from('{"entries":{}}').toString('base64url')} -->`, target_commitish: 'b'.repeat(40) })
    assert.equal((await w.cli(['publish'], { extraEnv: A })).code, 0)
    assert.equal(w.store.github.releases.length, 1)
    assert.equal(w.store.github.releases[0].target_commitish, A.GITHUB_SHA)
})

test('a tag that already names another commit stops the release', async (t) => {
    const w = await setup(t)
    w.store.github.tags = { 'v1.2.0': 'b'.repeat(40) }
    await assert.rejects(w.cli(['publish'], { extraEnv: A }), /already points at/)
    assert.equal(w.store.github.releases.length, 0)
})

test('a gallery image without a title is refused', async (t) => {
    const w = await setup(t, { config: { listing: { gallery: [{ file: 'a.png' }] } } })
    await assert.rejects(w.cli(['publish']), /needs "file" and "title"/)
})

test('before the first tag, a written release is not prepared a second time', async (t) => {
    const w = await setup(t)
    w.git('init', '-q')
    w.git('add', '-A')
    w.git('commit', '-qm', 'feat: first')
    assert.match((await w.cli(['prepare'])).text, /waiting to be released/)
})
