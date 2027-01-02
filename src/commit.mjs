// Which commit a release is made from. In Actions the run says it. On a person's computer it is the one that is checked
// out, and only if the files are exactly that commit's: a tag must not name other source than the jar was built from.
import { execFileSync } from 'node:child_process'
import { statSync } from 'node:fs'
import { isAbsolute, relative, resolve } from 'node:path'
import { WORK_DIR } from './brand.mjs'
import { artifactPath } from './config.mjs'
import { gh } from './github.mjs'

export const git = (root, ...args) =>
    execFileSync('git', args, { cwd: root, encoding: 'utf8', maxBuffer: 32e6, stdio: ['ignore', 'pipe', 'pipe'] })

/** Since when this commit is checked out, in seconds. Another branch on the same commit changes nothing. */
function checkedOutSince(root, sha) {
    let since
    for (const line of git(root, 'log', '-g', '-100', '--date=unix', '--format=%H %gd', 'HEAD').split('\n')) {
        const [, commit, time] = /^(\S+) .*@\{(\d+)\}$/.exec(line) ?? []
        if (commit !== sha) break
        since = Number(time)
    }
    // Without a reflog the commit's own date has to do.
    return since ?? Number(git(root, 'log', '-1', '--format=%ct', 'HEAD'))
}

export async function releasedCommit(ctx, artifacts, { expect, untested } = {}) {
    if (ctx.env.GITHUB_ACTIONS) {
        if (!/^[0-9a-f]{40}$/.test(ctx.env.GITHUB_SHA ?? '')) throw new Error('GITHUB_SHA is not a commit')
        return ctx.env.GITHUB_SHA
    }
    // Without a tag to make and without checks to ask for, no commit is named anywhere.
    if (!ctx.config.platforms.github && (untested || !ctx.config.requiredChecks?.length)) return undefined

    let sha
    try {
        sha = git(ctx.root, 'rev-parse', '--verify', 'HEAD').trim()
    } catch {
        throw new Error('nothing was published: cannot tell which commit this is, publish from a git clone of the repository')
    }
    const jars = artifacts.map(({ artifact }) => artifactPath(ctx.root, artifact, ctx.version))
    const own = [WORK_DIR, ...jars, ...(expect ? [expect] : [])]
        .map((path) => relative(ctx.root, resolve(ctx.root, path)).replaceAll('\\', '/'))
        .filter((path) => !path.startsWith('..') && !isAbsolute(path))
    const changed = git(ctx.root, 'status', '--porcelain', '--untracked-files=all', '--', ':/', ...own.map((path) => `:(exclude,literal)${path}`))
        .split('\n').filter(Boolean).map((line) => line.slice(3))
    if (changed.length) {
        throw new Error(`nothing was published: not committed, so the tag would name other source than the jar: ${changed.slice(0, 5).join(', ')}` +
            `${changed.length > 5 ? ` and ${changed.length - 5} more` : ''}. Commit or remove it, then build again`)
    }
    // With --expect the build itself vouches for the file.
    const since = expect ? 0 : checkedOutSince(ctx.root, sha)
    for (const [i, jar] of jars.entries()) {
        if (Math.floor(statSync(jar).mtimeMs / 1000) < since) {
            throw new Error(`nothing was published: ${artifacts[i].file.name} is older than the checkout of ${sha.slice(0, 7)}; build it again from a clean build folder`)
        }
    }
    if (!(await gh(ctx).find(`/git/commits/${sha}`))) {
        throw new Error(`nothing was published: GitHub does not have the commit ${sha.slice(0, 7)}; push it first`)
    }
    return sha
}
