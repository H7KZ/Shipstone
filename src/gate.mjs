// "Merging releases" is only safe if the merged commit passed its tests. Publishing therefore asks GitHub for the
// check runs of exactly that commit. Missing, skipped, cancelled, neutral and unfinished are all "not green".
import { gh } from './github.mjs'
import { list } from './platforms/common.mjs'

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

async function pages(ctx, path, key) {
    const all = []
    for (let page = 1; page <= 20; page++) {
        const answer = await gh(ctx).call('GET', `${path}&per_page=100&page=${page}`)
        const found = list(answer[key], key.replace('_', ' '))
        all.push(...found)
        if (!found.length || all.length >= answer.total_count) return all
    }
    throw new Error(`too many ${key.replace('_', ' ')} to judge`)
}

/** For every check suite a newer run of the same workflow replaced: that newer run. */
export function superseded(workflowRuns, currentRun) {
    const newest = new Map()
    const rank = (run) => (String(run.id) === String(currentRun) ? Infinity : run.id)
    for (const run of workflowRuns) {
        if (!newest.has(run.workflow_id) || rank(run) > rank(newest.get(run.workflow_id))) newest.set(run.workflow_id, run)
    }
    return new Map(workflowRuns
        .map((run) => [run.check_suite_id, newest.get(run.workflow_id)])
        .filter(([old, now]) => old !== now.check_suite_id))
}

async function checkRuns(ctx, sha) {
    const replaced = superseded(await pages(ctx, `/actions/runs?head_sha=${sha}`, 'workflow_runs'), ctx.env.GITHUB_RUN_ID)
    const checks = await pages(ctx, `/commits/${sha}/check-runs?filter=latest`, 'check_runs')
    return checks.flatMap((check) => {
        const newer = replaced.get(check.check_suite?.id)
        if (!newer) return [check]
        // A skipped matrix has its name unexpanded: any cell of it in the newer run stands for it.
        const [stem, unexpanded] = check.name.split('${{')
        const repeated = checks.some((c) => c.check_suite?.id === newer.check_suite_id && (unexpanded ? c.name.startsWith(stem) : c.name === check.name))
        if (repeated) return []
        // A replaced run can block, but its green vouches only once the newer run finished green.
        if (check.conclusion !== 'success') return [check]
        if (newer.status !== 'completed') return [{ ...check, status: newer.status ?? 'queued', conclusion: null }]
        return [{ ...check, conclusion: newer.conclusion }]
    })
}

/** `waiting` may still turn green, `failed` will not. A trailing * matches several checks, which must all pass. */
export function judge(required, runs) {
    const newest = new Map()
    // Only GitHub Actions: another app must not be able to vouch for a commit by naming its check the same.
    for (const run of runs.filter((r) => r.app?.slug === 'github-actions')) {
        // Two workflows may use one name: each suite has its own say.
        const key = `${run.check_suite?.id} ${run.name}`
        if (!(newest.get(key)?.id > run.id)) newest.set(key, run)
    }
    const waiting = []
    const failed = []
    for (const want of required) {
        const prefix = want.endsWith('*') ? want.slice(0, -1) : undefined
        const all = [...newest.values()].filter((r) => (prefix === undefined ? r.name === want : r.name.startsWith(prefix)))
        // A skipped matrix leaves one check with its name unexpanded; later real cells of that suite replace it.
        const found = all.filter((r) => !(r.name.includes('${{') && all.some((o) => o.check_suite?.id === r.check_suite?.id && o.id > r.id)))
        if (!found.length) waiting.push(`"${want}": no such check on this commit`)
        for (const run of found) {
            if (run.status !== 'completed') waiting.push(`"${run.name}": still ${run.status}`)
            else if (run.conclusion !== 'success') failed.push(`"${run.name}": ${run.conclusion}`)
        }
    }
    return { green: !waiting.length && !failed.length, waiting, failed }
}

export async function requireChecks(ctx, { checksWaitMs = 30 * 60_000, checksPollMs = 20_000 } = {}) {
    if (!ctx.env.GITHUB_ACTIONS) return
    const required = ctx.config.requiredChecks
    if (!required) throw new Error('set "requiredChecks" to the checks that must be green before a release ([] releases untested)')
    if (!required.length) return ctx.log('WARNING: "requiredChecks" is empty, releasing without demanding any test')
    const sha = ctx.env.GITHUB_SHA
    if (!/^[0-9a-f]{40}$/.test(sha ?? '')) throw new Error('GITHUB_SHA is not a commit')
    const until = Date.now() + checksWaitMs
    for (;;) {
        const verdict = judge(required, await checkRuns(ctx, sha))
        if (verdict.green) return ctx.log(`required checks are green on ${sha.slice(0, 7)}`)
        if (verdict.failed.length) throw new Error(`nothing released, checks failed on ${sha.slice(0, 7)}: ${verdict.failed.join('; ')}`)
        if (Date.now() >= until) throw new Error(`nothing released, checks not green on ${sha.slice(0, 7)}: ${verdict.waiting.join('; ')}`)
        await sleep(checksPollMs)
    }
}
