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
import { VERSION } from '../src/brand.mjs'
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

const text = (file) => readFileSync(new URL(file, import.meta.url), 'utf8').replace(/\r\n/g, '\n')
/** The jobs of a workflow by id; enough of YAML for files of our own. */
const jobs = (file) => Object.fromEntries(text(file).split('\njobs:\n')[1].split(/\n(?=  [\w-]+:\n)/).map((job) => [/^\s*([\w-]+):/.exec(job)[1], job]))

test('a run started by hand on another branch neither publishes nor records', () => {
    const MAIN = "github.ref == 'refs/heads/main'"
    const release = jobs('../templates/release.yml')
    assert.ok(release.gate.includes(`\n    if: ${MAIN}`))
    assert.match(release.build, /needs: gate\n    if: needs\.gate\.outputs\.release == 'true'/)
    assert.match(release.publish, /needs\.build\.result == 'success'/)
    for (const job of [release.gate, jobs('../templates/versions.yml').record, jobs('../templates/weekly.yml').sync]) {
        // Joined with "and" to everything else, so nothing can get around it.
        const condition = /\n    if: (?:\$\{\{ )?(.+?)(?: \}\})?(?: #.*)?\n/.exec(job)[1]
        assert.ok(condition.split(' && ').includes(MAIN), condition)
        assert.doesNotMatch(condition, /\|\|/)
    }
})

test('a store can be left out from the page that starts the release, in publish and in verify', () => {
    assert.match(text('../templates/release.yml').split('\njobs:\n')[0], /\n      skip:\n/)
    const steps = jobs('../templates/release.yml').publish.split(/\n      - /)
    for (const command of ['publish', 'verify']) {
        const step = steps.find((s) => s.includes(`command: ${command}\n`))
        assert.match(step, /--skip\n            \$\{\{ inputs\.skip \|\| 'none' \}\}\n/, command)
    }
})

test('no checkout in a template or workflow leaves a credential behind', () => {
    for (const file of ['../templates/release.yml', '../templates/weekly.yml', '../templates/versions.yml', '../.github/workflows/ci.yml', '../.github/workflows/release.yml']) {
        const steps = text(file).split(/\n *(?:# *)?- (?=uses:|name:|id:|if:|run:)/).filter((step) => step.includes('actions/checkout@'))
        assert.ok(steps.length, file)
        for (const step of steps) assert.match(step, /persist-credentials: false/, `${file}: ${step}`)
    }
})

test('a release of Shipstone itself: tag on main, the version in the code, tests without write access', () => {
    assert.equal(JSON.parse(text('../package.json')).version, VERSION)
    const { test: tests, release } = jobs('../.github/workflows/release.yml')
    assert.match(tests, /git merge-base --is-ancestor "\$GITHUB_SHA" origin\/main/)
    assert.match(tests, /"v\$version" = "\$GITHUB_REF_NAME"/)
    assert.doesNotMatch(tests, /contents: write/)
    assert.match(release, /needs: test/)
    assert.doesNotMatch(release, /node --test/)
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
