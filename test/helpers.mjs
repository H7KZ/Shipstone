// A throwaway plugin repository and a way to run the real command line against the mock.
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { run } from '../src/cli.mjs'
import { startMock } from './mock.mjs'

/** An uncompressed zip is enough for a jar: names and contents. */
export function zip(entries) {
    const locals = []
    const central = []
    let offset = 0
    for (const [name, content] of Object.entries(entries)) {
        const n = Buffer.from(name)
        const data = Buffer.from(content)
        const local = Buffer.alloc(30)
        local.writeUInt32LE(0x04034b50, 0)
        local.writeUInt32LE(data.length, 18)
        local.writeUInt32LE(data.length, 22)
        local.writeUInt16LE(n.length, 26)
        const entry = Buffer.alloc(46)
        entry.writeUInt32LE(0x02014b50, 0)
        entry.writeUInt32LE(data.length, 20)
        entry.writeUInt32LE(data.length, 24)
        entry.writeUInt16LE(n.length, 28)
        entry.writeUInt32LE(offset, 42)
        locals.push(local, n, data)
        central.push(entry, n)
        offset += 30 + n.length + data.length
    }
    const directory = Buffer.concat(central)
    const end = Buffer.alloc(22)
    end.writeUInt32LE(0x06054b50, 0)
    end.writeUInt16LE(central.length / 2, 8)
    end.writeUInt16LE(central.length / 2, 10)
    end.writeUInt32LE(directory.length, 12)
    end.writeUInt32LE(offset, 16)
    return Buffer.concat([...locals, directory, end])
}

export const jar = (version, extra = '') => zip({ 'plugin.yml': `name: MyPlugin\nversion: '${version}'\n${extra}` })

export const CONFIG = {
    name: 'MyPlugin',
    version: { file: 'pom.xml', pattern: '<revision>(.+?)</revision>' },
    artifacts: [{ id: 'plugin', path: 'target/MyPlugin-{version}.jar', kind: 'plugin', loaders: ['paper', 'spigot', 'folia'] }],
    dependencies: [{ name: 'Vault', required: false, modrinth: 'dep', curseforge: 'vault', url: 'https://example.org/vault' }],
    listing: { summary: 'Summary.', description: 'store/description.md', license: 'MIT', links: { source: 'https://example.org/src' } },
    platforms: {
        github: { repository: 'o/r' },
        modrinth: { project: 'my-plugin' },
        hangar: { project: 'MyPlugin', category: 'gameplay' },
        curseforge: { projectId: 1000001, type: 'bukkit' },
        spigot: { resourceId: 100001 },
    },
    requiredChecks: [],
}

/** A release runs in Actions, on this commit, unless a test says otherwise. */
export const ACTIONS = { GITHUB_ACTIONS: 'true', GITHUB_SHA: 'a'.repeat(40) }

export const TOKENS = {
    GITHUB_TOKEN: 'gh-secret-token', MODRINTH_TOKEN: 'mr-secret-token',
    HANGAR_API_KEY: 'hg-secret-key', CURSEFORGE_TOKEN: 'cf-secret-token',
}

export function write(root, path, content) {
    mkdirSync(dirname(join(root, path)), { recursive: true })
    writeFileSync(join(root, path), content)
}

/**
 * `local`: a person's computer instead of Actions, with everything but the build output committed.
 * `actions: false` is the same without the repository, for commands that do not ask git.
 */
export async function setup(t, { config = {}, files = {}, version = '1.2.0', local = false, actions = !local } = {}) {
    const root = mkdtempSync(join(tmpdir(), 'shipstone-'))
    const mock = await startMock()
    t.after(() => {
        mock.close()
        rmSync(root, { recursive: true, force: true })
    })
    const merged = { ...structuredClone(CONFIG), ...config }
    const all = {
        'shipstone.json': JSON.stringify(merged),
        'pom.xml': `<project><properties><revision>${version}</revision></properties></project>\n`,
        'CHANGELOG.md': `# Changelog\n\n## ${version} - 2026-12-31\n\n- a change\n\n## 1.1.0 - 2026-11-01\n\n- older\n`,
        'supported-versions.json': JSON.stringify({ declared: ['26.3'] }),
        'store/description.md': '# MyPlugin\n\nDoes things.',
        [`target/MyPlugin-${version}.jar`]: jar(version),
        ...files,
    }
    for (const [path, content] of Object.entries(all)) write(root, path, content)
    mock.store.github.files['supported-versions.json'] = all['supported-versions.json']

    const git = (...args) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.org', ...args], { cwd: root, encoding: 'utf8' })
    if (local) {
        write(root, '.gitignore', 'target/\nbuild/\n')
        git('init', '-q', '-b', 'main')
        git('add', '-A')
        git('commit', '-qm', 'feat: first')
        // Built after the commit, as a person would.
        for (const [path, content] of Object.entries(all)) if (/^(target|build)\//.test(path)) write(root, path, content)
    }

    const env = { ...TOKENS, SHIPSTONE_MOCK: mock.url, GITHUB_REF_NAME: 'main', ...(actions ? ACTIONS : {}) }
    const output = []
    const cli = async (argv, { extraEnv = {}, settleMs = 0, timeoutMs = 15_000, checksPollMs, askMs } = {}) => {
        output.length = 0
        const code = await run(['--root', root, ...argv], {
            env: { ...env, ...extraEnv },
            log: (line) => output.push(line),
            httpOptions: { timeoutMs, retryDelayMs: 5 },
            publishDefaults: { lookDelayMs: 1, retryDelayMs: 1, settleMs, checksPollMs, askMs },
        })
        return { code, text: output.join('\n') }
    }
    return { root, mock, store: mock.store, env, cli, git }
}

export const stored = (store) => ({
    modrinth: store.modrinth.versions.length,
    hangar: store.hangar.versions.size,
    curseforge: store.curseforge.files.length,
})
