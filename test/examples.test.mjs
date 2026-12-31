import assert from 'node:assert/strict'
import { readdirSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { loadConfig, matches } from '../src/config.mjs'

const examples = fileURLToPath(new URL('../examples', import.meta.url))
const HOLDERS = {
    'pom.xml': '<revision>1.2.3</revision>',
    'src/main/resources/plugin.yml': 'name: x\nversion: 1.2.3\n',
    'gradle.properties': 'version=1.2.3\r\nmod_version=1.2.3\r\n',
}

test('every example config loads and its version patterns find a version', () => {
    const names = readdirSync(examples, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name)
    assert.equal(names.length, 4)
    for (const name of names) {
        const config = loadConfig(join(examples, name))
        for (const { file, pattern } of [config.version, ...(config.version.files ?? [])]) {
            assert.equal(matches(HOLDERS[file], pattern)[0].value, '1.2.3', `${name} ${file}`)
        }
    }
})
