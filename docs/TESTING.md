# How it is tested

`npm test` (`node --test "test/*.test.mjs"`; this is the count that counts, a plain `node --test` also lists the helper files): 265 tests, no network, no token. They run the real command line against a local mock of
every store (`test/mock.mjs`) and check the whole requests against schemas taken from the official Modrinth and Hangar
specifications (`test/specs/extract.py`); unknown fields fail. The CurseForge and GitHub schemas are written by hand from
their documentation.

The mock can fail in each way that matters: the upload arrives and the answer is lost, 500 before or after acting,
429, refusal, garbage, an empty body, a hang, a redirect.

**What the mock cannot show:** that the real stores behave as documented. A first real release is the first real upload.
Its read side has been run against the live stores (`check`, `plan`), which found two mistakes the mock had agreed with.

## Planted bugs

`node scripts/mutations.mjs` breaks the code one way at a time and requires red tests. Last full run: 55 of 55, before the
release safety changes; those added 22 more, run only against the tests they concern (all red) and not in the table. The full list has not run since.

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
| the upload request lacks the loaders | 63 |
| prepare rewrites some other version | 1 |
| the announcement is posted again | 1 |
| publishing does not look at the checks | 15 |
| any asset on the release is trusted | 1 |
| a failed state write counts as a refusal | 1 |
| a re-run repeats --retry | 1 |
| a hand-made release is added to | 1 |
| verify looks for the rebuilt file | 1 |
| a tag on another commit is accepted | 3 |
| the switch is not needed | 6 |
| a red declared version is called unlisted | 1 |
| an unsigned record is trusted | 1 |
| a draft may be published under a foreign tag | 2 |
| a new file joins a release of another commit | 1 |
| a listing may shrink | 6 |
| the previous release is forgotten | 1 |
| one refusal leaves the others to publish | 6 |
| a hand-made draft is taken over | 2 |
| a stale draft keeps its commit | 1 |
| a draft is born without state | 1 |
| a failed job counts as green | 4 |
| a skip in this run is fine | 1 |
| a running job counts | 1 |
| an unfinished run vouches | 1 |
| a re-run is not waited for | 1 |
| a missing job counts as green | 2 |
| only the current run is read | 3 |
| only the first page is read | 1 |
| wildcards are accepted | 1 |
| a refused token is ignored | 3 |
| a missing token is ignored | 1 |
| Modrinth is not asked about the token | 1 |
| Hangar is not asked about the key | 1 |
| polling never slows down | 1 |
| CI publishes without the GitHub state | 1 |
