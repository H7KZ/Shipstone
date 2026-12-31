# How it is tested

`node --test "test/*.test.mjs"`: 94 tests, no network, no token. They run the real command line against a local mock of
every store (`test/mock.mjs`) and check the whole requests against schemas taken from the official Modrinth and Hangar
specifications (`test/specs/extract.py`); unknown fields fail. The CurseForge and GitHub schemas are written by hand from
their documentation.

The mock can fail in each way that matters: the upload arrives and the answer is lost, 500 before or after acting,
429, refusal, garbage, an empty body, a hang, a redirect.

**What the mock cannot show:** that the real stores behave as documented. A first real release is the first real upload.
Its read side has been run against the live stores (`check`, `plan`), which found two mistakes the mock had agreed with.

## Planted bugs

`node test/mutations.mjs` breaks the code one way at a time and requires red tests. Last run: 23 of 23.

| Planted bug | Tests that turned red |
|---|---|
| nothing is written down before an upload | 7 |
| a lost answer counts as refused | 6 |
| CurseForge "not listed" is believed | 3 |
| no waiting before "absent" is believed | 4 |
| the store is not asked first | 1 |
| a different file under the same version is overwritten | 2 |
| an unclear answer from a store means absent | 3 |
| writes are retried like reads | 18 |
| a rate limit is never retried | 3 |
| the rebuilt jar replaces the released one | 1 |
| the build job's checksum is ignored | 1 |
| the version inside the jar is not checked | 2 |
| a token reaches an error message | 1 |
| redirects are followed with the token | 1 |
| any host may be called | 1 |
| any listing field is overwritten | 1 |
| an empty source wipes a store field | 1 |
| a beta Paper build counts as ready | 1 |
| a red test run still claims the version | 1 |
| adding a game version drops the old ones | 2 |
| the upload request lacks the loaders | 56 |
| `prepare` rewrites some other version | 1 |
| the announcement is posted again | 1 |
