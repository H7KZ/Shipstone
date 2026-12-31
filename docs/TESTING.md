# How it is tested

`node --test "test/*.test.mjs"`: 140 tests, no network, no token. They run the real command line against a local mock of
every store (`test/mock.mjs`) and check the whole requests against schemas taken from the official Modrinth and Hangar
specifications (`test/specs/extract.py`); unknown fields fail. The CurseForge and GitHub schemas are written by hand from
their documentation.

The mock can fail in each way that matters: the upload arrives and the answer is lost, 500 before or after acting,
429, refusal, garbage, an empty body, a hang, a redirect.

**What the mock cannot show:** that the real stores behave as documented. A first real release is the first real upload.
Its read side has been run against the live stores (`check`, `plan`), which found two mistakes the mock had agreed with.

## Planted bugs

`node scripts/mutations.mjs` breaks the code one way at a time and requires red tests. Last run: 53 of 53.

| Planted bug | Tests that turned red |
|---|---|
| nothing is written down before an upload | 9 |
| a lost answer counts as refused | 7 |
| CurseForge "not listed" is believed | 5 |
| no waiting before "absent" is believed | 4 |
| the store is not asked first | 1 |
| a different file under the same version is overwritten | 2 |
| an unclear answer from the store means absent | 3 |
| writes are retried like reads | 18 |
| a rate limit is never retried | 3 |
| the rebuilt jar replaces the released one | 1 |
| the checksum of the build job is ignored | 1 |
| the version inside the jar is not checked | 2 |
| tokens reach the log | 2 |
| redirects are followed with the token | 1 |
| any host may be called | 1 |
| any listing field is overwritten | 1 |
| an empty source wipes the store | 1 |
| a beta Paper build counts as ready | 1 |
| a red test run still claims the version | 2 |
| adding a game version drops the old ones | 2 |
| the upload request lacks the loaders | 65 |
| prepare rewrites some other version | 1 |
| the announcement is posted again | 1 |
| publishing does not look at the checks | 17 |
| a skipped check counts as green | 1 |
| a cancelled check counts as green | 3 |
| a running check counts as green | 2 |
| a missing check counts as green | 3 |
| any app may vouch for a commit | 1 |
| only the first page of checks is read | 1 |
| any asset on the release is trusted | 1 |
| a failed state write counts as a refusal | 1 |
| a re-run repeats --retry | 1 |
| a hand-made release is added to | 1 |
| verify looks for the rebuilt file | 1 |
| a tag on another commit is accepted | 3 |
| one name hides the other workflow | 1 |
| the switch is not needed | 6 |
| a red declared version is called unlisted | 1 |
| an unsigned record is trusted | 1 |
| a draft may be published under a foreign tag | 1 |
| a new file joins a release of another commit | 1 |
| a listing may shrink | 6 |
| the previous release is forgotten | 1 |
| one refusal leaves the others to publish | 2 |
| a hand-made draft is taken over | 2 |
| a stale draft keeps its commit | 1 |
| a draft is born without state | 1 |
| superseded runs still count | 3 |
| any newer run hides an old check | 3 |
| a replaced green vouches for an unfinished run | 1 |
| a replaced green vouches for a red run | 1 |
| CI publishes without the GitHub state | 1 |
