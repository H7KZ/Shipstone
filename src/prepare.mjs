// The release pull request writes itself: next version from the commits, version bumped everywhere,
// changelog section added. Merging it is the release.
import { execFileSync } from 'node:child_process'
import { existsSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { changelogFor, currentVersion, inside, matches, read, tagFor } from './config.mjs'
import * as github from './github.mjs'
import { list } from './platforms/common.mjs'
import { compareVersions } from './watch.mjs'

export const BRANCH = 'release/next'
const SUBJECT = 'chore(release):'

const git = (root, ...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8', maxBuffer: 32e6 })

function lastRelease(ctx) {
    const prefix = ctx.config.tag.split('{version}')[0]
    const versions = git(ctx.root, 'tag', '--merged', 'HEAD').split('\n')
        .filter((t) => t.startsWith(prefix))
        .map((t) => t.slice(prefix.length))
        .filter((v) => /^\d+\.\d+\.\d+$/.test(v))
    return versions.sort(compareVersions).at(-1)
}

function commitsSince(ctx, version) {
    const range = version ? [`${tagFor(ctx.config, version)}..HEAD`] : ['HEAD']
    return git(ctx.root, 'log', '--no-merges', '--format=%s%x1f%b%x1e', ...range)
        .split('\x1e')
        .map((entry) => entry.trim())
        .filter(Boolean)
        .map((entry) => {
            const [subject, body = ''] = entry.split('\x1f')
            const parsed = /^(\w+)(?:\(([^)]*)\))?(!)?:\s*(.+)$/.exec(subject)
            return parsed && {
                type: parsed[1], text: parsed[4], breaking: !!parsed[3] || /^BREAKING[ -]CHANGE:/m.test(body),
            }
        })
        .filter(Boolean)
}

export function nextVersion(version, commits) {
    const [major, minor, patch] = version.split('.').map(Number)
    if (commits.some((c) => c.breaking)) return major ? `${major + 1}.0.0` : `0.${minor + 1}.0`
    if (commits.some((c) => c.type === 'feat')) return `${major}.${minor + 1}.0`
    if (commits.some((c) => c.type === 'fix' || c.type === 'perf')) return `${major}.${minor}.${patch + 1}`
    return undefined
}

function section(commits) {
    // A backtick keeps GitHub from notifying whoever a commit message mentions.
    const clean = (text) => text.replace(/(^|\s)@([\w-]+)/g, '$1`@$2`').replace(/<!--/g, '&lt;!--')
    const part = (title, wanted) => {
        const lines = commits.filter(wanted).map((c) => `- ${clean(c.text)}`)
        return lines.length ? [`### ${title}`, '', ...lines, ''] : []
    }
    return [
        ...part('Breaking changes', (c) => c.breaking),
        ...part('Features', (c) => c.type === 'feat' && !c.breaking),
        ...part('Fixes', (c) => (c.type === 'fix' || c.type === 'perf') && !c.breaking),
    ].join('\n').trim()
}

/** The changed files of the next release, or a reason why there is none. Writes nothing. */
export function prepare(ctx, { today = new Date().toISOString().slice(0, 10) } = {}) {
    const released = lastRelease(ctx)
    const current = currentVersion(ctx.root, ctx.config)
    // Bumped but not tagged yet: a release is on its way, so do not stack a second one on it.
    // Also before the very first tag exists: the publish job makes it after this job has looked.
    if ((!released || compareVersions(current, released) > 0) && changelogFor(ctx.root, ctx.config, current)) {
        return { reason: `${current} is waiting to be released` }
    }
    const commits = commitsSince(ctx, released)
    const next = released ? nextVersion(released, commits) : commits.length ? current : undefined
    if (!next) return { reason: 'no feat, fix, perf or breaking commit since the last release' }

    const files = {}
    const targets = [ctx.config.version, ...(ctx.config.version.files ?? [])]
    for (const { file, pattern } of targets) {
        let text = files[file] ?? read(ctx.root, file)
        for (const match of matches(text, pattern).reverse()) {
            // A pattern that also hits a dependency's version would silently rewrite it.
            if (match.value !== current) throw new Error(`${file}: ${pattern} matches "${match.value}", not the current ${current}`)
            text = text.slice(0, match.at[0]) + next + text.slice(match.at[1])
        }
        files[file] = text
    }

    const changelog = ctx.config.changelog ?? 'CHANGELOG.md'
    const old = existsSync(join(ctx.root, changelog)) ? read(ctx.root, changelog) : '# Changelog\n'
    const lines = old.replace(/\r\n/g, '\n').split('\n')
    const start = lines.findIndex((l) => /^## \[?Unreleased/i.test(l))
    const after = lines.findIndex((l, i) => i > start && /^(## |\[[^\]]+\]: )/.test(l))
    const end = after < 0 ? lines.length : after
    const written = start < 0 ? '' : lines.slice(start + 1, end).join('\n').trim()
    // Notes somebody wrote under "Unreleased" win over the commit subjects, and move into the version's section.
    const notes = written || section(commits) || 'First release.'
    const bracketed = /^## \[/m.test(old)
    const entry = [`## ${bracketed ? `[${next}]` : next} - ${today}`, '', ...notes.split('\n'), '']
    let at
    if (start >= 0) {
        lines.splice(start + 1, end - start - 1, '')
        at = start + 2
    } else at = lines.findIndex((l) => /^## /.test(l))
    if (at < 0) lines.push('', ...entry)
    else lines.splice(at, 0, ...entry)
    files[changelog] = `${lines.join('\n').trimEnd()}\n`
    return { next, notes, files }
}

export function write(ctx, files) {
    for (const [file, content] of Object.entries(files)) writeFileSync(inside(ctx.root, file), content)
}

export async function openPullRequest(ctx, plan, base) {
    const { call, find } = github.gh(ctx)
    const head = await find(`/git/ref/heads/${BRANCH}`)
    if (head) {
        const commit = await call('GET', `/git/commits/${head.object.sha}`)
        if (!commit.message.startsWith(SUBJECT)) return { result: `left alone: somebody committed to ${BRANCH} by hand` }
    }
    const title = `${SUBJECT} ${tagFor(ctx.config, plan.next)}`
    await github.commitFiles(ctx, { base, branch: BRANCH, message: title, files: plan.files, force: true })
    const owner = github.repository(ctx).split('/')[0]
    const open = list(await call('GET', `/pulls?state=open&head=${owner}:${BRANCH}`), 'pull requests')
    const body = `Merging this releases ${plan.next} to every configured store.\n\n${plan.notes}`
    if (open.length) {
        await call('PATCH', `/pulls/${open[0].number}`, { json: { title, body }, idempotent: true })
        return { result: 'updated', number: open[0].number }
    }
    const created = await call('POST', '/pulls', { json: { title, body, head: BRANCH, base } })
    return { result: 'opened', number: created.number }
}
