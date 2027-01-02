// "Merging releases" is only safe if the merged commit passed its tests. Publishing therefore asks GitHub for the
// workflow jobs of exactly that commit. The rule is deliberately blunt, so that it can only err towards "not green":
// jobs are named exactly (no patterns), every job of that name in every run counts, none hides another, and a red
// one stays red until its own run is re-run.
// One limit: a job another run has not created yet cannot block. A required job still needs a real success.
import { gh } from './github.mjs'
import { list } from './platforms/common.mjs'
import { DEFAULT_JOB } from './releasechecks.mjs'

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

async function pages(ctx, path, key) {
    const all = []
    for (let page = 1; page <= 20; page++) {
        const answer = await gh(ctx).call('GET', `${path}per_page=100&page=${page}`)
        const found = list(answer[key], key.replace('_', ' '))
        all.push(...found)
        if (!found.length || all.length >= answer.total_count) return all
    }
    throw new Error(`too many ${key.replace('_', ' ')} to judge`)
}

async function commitRuns(ctx, sha) {
    const runs = await pages(ctx, `/actions/runs?head_sha=${sha}&`, 'workflow_runs')
    for (const run of runs) run.jobs = await pages(ctx, `/actions/runs/${run.id}/jobs?filter=latest&`, 'jobs')
    return runs
}

/** Every look costs a request per workflow run, so a long wait looks less often: up to every two minutes. */
export const nextPoll = (ms) => Math.min(ms * 1.5, Math.max(ms, 120_000))

/** `waiting` may still turn green, `failed` will not without somebody re-running something. */
export function judge(required, runs, currentRun) {
    const waiting = []
    const failed = []
    const current = (run) => String(run.id) === String(currentRun)
    // A run that is being re-run has not yet created all its jobs again: what is missing could be anything.
    for (const run of runs) {
        if (!current(run) && run.status !== 'completed' && run.run_attempt > 1) waiting.push(`run ${run.id} is being re-run`)
    }
    for (const name of required) {
        let passed = false
        const open = waiting.length + failed.length
        for (const run of runs) {
            for (const job of run.jobs.filter((j) => j.name === name)) {
                // Another run vouches only once it is over; in this one "needs" decides what has finished.
                if (job.status !== 'completed' || (!current(run) && run.status !== 'completed')) {
                    waiting.push(`"${name}": still running in run ${run.id}`)
                } else if (job.conclusion === 'success') passed = true
                // Skipped elsewhere says nothing either way; skipped here means this release did not run it.
                else if (job.conclusion !== 'skipped' || current(run)) failed.push(`"${name}": ${job.conclusion} in run ${run.id}`)
            }
        }
        if (!passed && open === waiting.length + failed.length) waiting.push(`"${name}": no successful job of this name on this commit`)
    }
    return { green: !waiting.length && !failed.length, waiting, failed }
}

export async function requireChecks(ctx, { checksWaitMs = 30 * 60_000, checksPollMs = 20_000, untested } = {}) {
    const local = !ctx.env.GITHUB_ACTIONS
    if (untested && !local) throw new Error('--untested is only for a publish outside Actions; there, "requiredChecks": [] releases untested')
    if (!ctx.config.requiredChecks && !local) throw new Error('set "requiredChecks" to the jobs that must be green before a release ([] releases untested)')
    const named = ctx.config.requiredChecks ?? []
    if (untested && named.length) return ctx.log(`WARNING: releasing without asking for: ${named.join(', ')}`)
    // The job that ran the release checks (no store tokens there) must be as green as any test. Outside Actions they ran here.
    const required = ctx.config.releaseChecks && !local ? [...new Set([...named, ctx.config.releaseChecksJob ?? DEFAULT_JOB])] : named
    if (!named.length) ctx.log('WARNING: "requiredChecks" is empty or not set, releasing without demanding any test')
    if (!required.length) return
    const sha = ctx.commit
    const until = Date.now() + checksWaitMs
    for (let delay = checksPollMs; ; delay = nextPoll(delay)) {
        const verdict = judge(required, await commitRuns(ctx, sha), ctx.env.GITHUB_RUN_ID)
        if (verdict.green) return ctx.log(`required checks are green on ${sha.slice(0, 7)}`)
        if (verdict.failed.length) {
            throw new Error(`nothing released, checks failed on ${sha.slice(0, 7)}: ${verdict.failed.join('; ')}. Re-run the failed jobs of that run`)
        }
        if (Date.now() >= until) throw new Error(`nothing released, checks not green on ${sha.slice(0, 7)}: ${verdict.waiting.join('; ')}`)
        await sleep(Math.min(delay, until - Date.now()))
    }
}
