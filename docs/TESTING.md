# How it is tested

`npm test` (`node --test "test/*.test.mjs"`; this is the count that counts, a plain `node --test` also lists the helper files): 266 tests, no network, no token. They run the real command line against a local mock of
every store (`test/mock.mjs`) and check the whole requests against schemas taken from the official Modrinth and Hangar
specifications (`test/specs/extract.py`); unknown fields fail. The CurseForge and GitHub schemas are written by hand from
their documentation.

The mock can fail in each way that matters: the upload arrives and the answer is lost, 500 before or after acting,
429, refusal, garbage, an empty body, a hang, a redirect.

**What the mock cannot show:** that the real stores behave as documented. A first real release is the first real upload.
Its read side has been run against the live stores (`check`, `plan`), which found two mistakes the mock had agreed with.

## Planted bugs

`node scripts/mutations.mjs` breaks the code one way at a time and requires a red test. It stops at the first one, so the
table names one test per bug. Last full run: 79 of 81. The two that survived were closed afterwards, one with a new test, one
by removing a question that another one asks already; both turned red when they alone were run again.

| Planted bug | First test that turned red | File |
|---|---|---|
| nothing is written down before an upload | a state write refused with 400 after an accepted upload does not upload again | `review` |
| a lost answer counts as refused | re-running a retry run does not upload again | `review` |
| CurseForge "not listed" is believed | a state write refused with 400 after an accepted upload does not upload again | `review` |
| no waiting before "absent" is believed | modrinth: lost-before is retried only after the store has had time to show the version | `publish` |
| the store is not asked first | a run killed right after an upload does not upload it again | `publish` |
| a different file under the same version is overwritten | a different file that shows only after the release is out is not uploaded over | `safety` |
| an unclear answer from the store means absent | an odd answer is an error and not a difference | `check` |
| writes are retried like reads | modrinth: the upload arrives but the answer is lost | `publish` |
| a rate limit is never retried | modrinth: 429 means not accepted, so it is sent again | `publish` |
| the rebuilt jar replaces the released one | a rebuilt jar is replaced by the one already released | `publish` |
| the checksum of the build job is ignored | a file the build job did not produce is refused before any request | `publish` |
| the version inside the jar is not checked | a fabric jar handed over as neoforge is refused | `mods` |
| tokens reach the log | a store that repeats the token in its error does not get it into the message | `units` |
| redirects are followed with the token | a redirect is not followed, so no header can leave with it | `units` |
| any host may be called | only the known hosts are ever called, only over https | `units` |
| any listing field is overwritten | sync shows a difference and leaves it until the owner allows the field | `check` |
| an empty source wipes the store | an empty link in the source does not wipe the link on the store | `check` |
| a beta Paper build counts as ready | detect offers only newer versions with a stable Paper build | `watch` |
| a red test run still claims the version | a red declared version is reported and stays listed | `versions` |
| adding a game version drops the old ones | green: the version is recorded and added to the released files | `watch` |
| the upload request lacks the loaders | stores that match the repository have no differences | `check` |
| prepare rewrites some other version | a pattern that hits some other version stops prepare before anything is written | `watch` |
| the announcement is posted again | the announcement is posted once | `publish` |
| publishing does not look at the checks | nothing is released when a required job is missing | `gate` |
| any asset on the release is trusted | a release file somebody else put there never replaces the built one | `gate` |
| a failed state write counts as a refusal | a state write refused with 400 after an accepted upload does not upload again | `review` |
| a re-run repeats --retry | re-running a retry run does not upload again | `review` |
| a hand-made release is added to | a release made without the tool is not added to | `review` |
| verify looks for the rebuilt file | verify asks about the released file, not a rebuilt one | `review` |
| a tag on another commit is accepted | a tag that already names another commit stops the release | `review` |
| the switch is not needed | a release that would list fewer versions on Modrinth is refused | `versions` |
| a red declared version is called unlisted | a red declared version is reported and stays listed | `versions` |
| an unsigned record is trusted | a planted file with a planted record never reaches a store | `versions` |
| a draft may be published under a foreign tag | a tag on another commit also stops an existing draft | `versions` |
| a new file joins a release of another commit | a release of another commit gets no newly built file | `versions` |
| a listing may shrink | a release that would list fewer versions on Modrinth is refused | `versions` |
| the previous release is forgotten | CurseForge cannot be asked, so the previous release of the tool is the measure | `versions` |
| one refusal leaves the others to publish | a mod artifact without an environment is not guessed | `mods` |
| a hand-made draft is taken over | a draft from another commit, written by hand, is never deleted | `gate` |
| a stale draft keeps its commit | a draft left by an earlier commit is made again, so the tag names the released commit | `review` |
| a draft is born without state | a draft is born with its state, so a crash right after does not block the next commit | `versions` |
| a failed job counts as green | nothing is released when another run failed the same job | `gate` |
| a skip in this run is fine | nothing is released when this run skipped a job that another run passed | `gate` |
| a running job counts | a job that finishes while publishing waits counts | `gate` |
| an unfinished run vouches | nothing is released when the only green belongs to a run that is not over | `gate` |
| a re-run is not waited for | nothing is released when a re-run elsewhere has not created its jobs again | `gate` |
| a missing job counts as green | nothing is released when a required job is missing | `gate` |
| only the current run is read | nothing is released when another run failed the same job | `gate` |
| only the first page is read | runs and jobs past the first page are read | `gate` |
| wildcards are accepted | a pattern is not a job name | `gate` |
| a refused token is ignored | a token Modrinth refuses stops everything before the release is created | `tokens` |
| a missing token is ignored | a token that is not there stops everything too | `tokens` |
| Modrinth is not asked about the token | a token Modrinth refuses stops everything before the release is created | `tokens` |
| Hangar is not asked about the key | a token Hangar refuses stops everything before the release is created | `tokens` |
| polling never slows down | a long wait looks less often, but at least every two minutes | `gate` |
| CI publishes without the GitHub state | CurseForge without the GitHub state is refused in CI and fine to warn about locally | `gate` |
| a refusal without an HTTP status is taken for a store that is down | a mod artifact without an environment is not guessed | `mods` |
| a store that is down stops the others | a store that is only down does not hold the others back | `tokens` |
| a conflict is found only after the release | the same version with other content is a conflict, not a second upload | `publish` |
| the stores are asked about the rebuilt file | a rebuilt jar is no conflict with the file that was released | `safety` |
| the released file is judged before its signature | a planted file with a planted record never reaches a store | `versions` |
| a store that fits nothing is silent | CurseForge for mods with a plugin is refused by every command | `safety` |
| a misspelt store is ignored | publish --only modrnth is refused before anything is asked | `safety` |
| a mod nobody can check is green | verify says a mod on CurseForge was not checked, at once, and is green only when that is allowed | `safety` |
| a file never sent waits for moderation | verify does not call a mod that was never sent to CurseForge green | `safety` |
| versions on a side branch are forgotten | on a protected branch a second version keeps the first, which is still on its side branch | `safety` |
| a local release skips the required checks | a local publish demands the required checks of its commit | `safety` |
| a local release does not look at changed files | a local publish with a changed file is refused | `safety` |
| a local release takes an old jar | a local publish with a jar older than the commit is refused | `safety` |
| a commit GitHub lacks is tagged | a local publish with a commit GitHub does not have is refused | `safety` |
| one question without an answer hides the others | nothing at all is published when Hangar cannot sign in and does not know a version | `safety` |
| a store that never answers has no limit | a store that never answers holds the release up only for the time it is given | `safety` |
| one question may use up the time of all | a sign-in that never answers does not use up the time in which Hangar has this version with another file | `safety` |
| record commits before it has told anybody | wherever record dies, the next night makes up for it | `safety` |
| one list without an answer hides the others | nothing at all is published when Modrinth has no version list now and lacks a loader | `safety` |
| a hidden project is called missing | a project only its owner sees is not called missing while the sign-in is down | `safety` |
| the first checkout of a clone counts for every commit | a jar built before the newest commit is refused, also when the clone is older than the jar | `safety` |
| a version proven for another release is claimed | a version proven for another release is not claimed for this one | `safety` |
| record runs on any branch | a run started by hand on another branch neither publishes nor records | `units` |
| counts nobody understands are believed | counts of Configstone that nobody understands are no answer | `releasechecks` |
| any suffix goes out as stable | 1.2.0-SNAPSHOT is no release | `safety` |
