import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { createHttp } from '../src/http.mjs'
import { checkJar } from '../src/jar.mjs'
import { bbcode } from '../src/render.mjs'
import { readState, writeState } from '../src/github.mjs'
import { setup, zip } from './helpers.mjs'

test('only the known hosts are ever called, only over https', async () => {
    const http = createHttp()
    await assert.rejects(http.request('GET', 'https://evil.example/x'), /refusing/)
    await assert.rejects(http.request('GET', 'http://api.modrinth.com/x'), /refusing/)
    await assert.rejects(http.request('GET', 'https://api.modrinth.com.evil.example/x'), /refusing/)
})

test('the mock redirect can only point at this machine', () => {
    for (const bad of ['http://evil.example', 'http://127.0.0.1.evil.example:1', 'http://127.0.0.1:1@evil.example', 'https://127.0.0.1:1']) {
        assert.throws(() => createHttp({ env: { SHIPSTONE_MOCK: bad } }), /SHIPSTONE_MOCK/)
    }
})

test('a redirect is not followed, so no header can leave with it', async (t) => {
    const { mock } = await setup(t)
    const http = createHttp({ env: { SHIPSTONE_MOCK: mock.url }, retryDelayMs: 1 })
    mock.fault(/GET api\.modrinth\.com/, 'redirect')
    await assert.rejects(http.request('GET', 'https://api.modrinth.com/v2/x', { headers: { authorization: 'secret' } }), /HTTP 302/)
    assert.equal(mock.requests.length, 1)
})

test('a store that repeats the token in its error does not get it into the message', async (t) => {
    t.mock.method(globalThis, 'fetch', async () => new Response('bad token sekrit-token-123', { status: 401 }))
    const http = createHttp({ secrets: ['sekrit-token-123'] })
    const error = await http.request('GET', 'https://api.modrinth.com/v2/project/x').catch((e) => e)
    assert.match(error.message, /HTTP 401 bad token \*\*\*/)
    assert.doesNotMatch(error.message, /sekrit/)
})

test('a webhook with a query does not leak its token into an error', async (t) => {
    t.mock.method(globalThis, 'fetch', async () => new Response('no', { status: 404 }))
    const hook = 'https://discord.com/api/webhooks/1/tokentokentoken?wait=true'
    const http = createHttp({ secrets: [hook] })
    const error = await http.request('POST', hook, { json: {} }).catch((e) => e)
    assert.doesNotMatch(error.message, /tokentoken/)
})

test('markdown becomes the BBCode SpigotMC takes', () => {
    const source = [
        '## Title', '**bold** and *it* with `a*b` [link](https://e.org)', '![img](https://e.org/i.png)', '- one', '- two', '', '1. first',
        '```', '**raw**', '```', '| a | b |', '|---|---|', '| 1 | 2 |',
    ].join('\n')
    assert.equal(bbcode(source), [
        '[SIZE=5][B]Title[/B][/SIZE]', '[B]bold[/B] and [I]it[/I] with [FONT=courier new]a*b[/FONT] [URL=https://e.org]link[/URL]',
        '[IMG]https://e.org/i.png[/IMG]', '[LIST]', '[*]one', '[*]two', '[/LIST]', '', '[LIST=1]', '[*]first', '[/LIST]',
        '[CODE]', '**raw**', '[/CODE]', 'a | b', '1 | 2',
    ].join('\n'))
})

test('the state survives release notes that try to break out of a comment', () => {
    const state = { entries: { 'modrinth:plugin': { status: 'done', id: '-->' } } }
    const body = writeState('notes -->', state)
    assert.deepEqual(readState(writeState(body, state)), state)
    assert.equal(body.match(/shipstone-state/g).length, 1)
})

test('jar metadata: quoted, suffixed and placeholder versions', () => {
    checkJar(zip({ 'plugin.yml': 'version: "1.0.0" # x\n' }), 'plugin', '1.0.0')
    checkJar(zip({ 'fabric.mod.json': '{"version":"1.0.0+26.3"}' }), 'fabric', '1.0.0')
    checkJar(zip({ 'META-INF/neoforge.mods.toml': 'version="${file.jarVersion}"' }), 'neoforge', '1.0.0')
    assert.throws(() => checkJar(zip({ 'plugin.yml': 'version: ${project.version}\n' }), 'plugin', '1.0.0'), /version/)
    assert.throws(() => checkJar(Buffer.from('nope'), 'plugin', '1.0.0'), /not a jar/)
})

test('the action entry runs the command line and writes outputs', async (t) => {
    const { root } = await setup(t, { files: { 'CHANGELOG.md': '# Changelog\n' } })
    const out = join(root, 'output')
    const entry = fileURLToPath(new URL('../src/action.mjs', import.meta.url))
    const env = { PATH: process.env.PATH, INPUT_COMMAND: 'prepare', 'INPUT_WORKING-DIRECTORY': root, GITHUB_OUTPUT: out }
    const run = () => execFileSync(process.execPath, [entry], { env, encoding: 'utf8' })
    execFileSync('git', ['init', '-q'], { cwd: root })
    execFileSync('git', ['add', '-A'], { cwd: root })
    execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.org', 'commit', '-qm', 'feat: first'], { cwd: root })
    assert.match(run(), /next: 1\.2\.0/)
    assert.match(readFileSync(out, 'utf8'), /^next=1\.2\.0$/m)
})

test('every template and workflow pins actions to a full commit', () => {
    for (const file of ['../templates/release.yml', '../templates/weekly.yml', '../templates/versions.yml', '../.github/workflows/ci.yml', '../.github/workflows/release.yml']) {
        const text = readFileSync(new URL(file, import.meta.url), 'utf8')
        for (const [, ref] of text.matchAll(/uses:\s*(\S+)/g)) {
            assert.match(ref, /^\.\/|@([0-9a-f]{40}|SHIPSTONE_SHA)$/, `${file}: ${ref}`)
        }
        assert.doesNotMatch(text, /pull_request_target/)
    }
})
