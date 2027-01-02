# Changelog

## [Unreleased]

### What you may have to change

- `verify` fails for mods on CurseForge, which cannot be asked about them. Add `--unchecked` and `allow` to its `args` to
  accept that. It also fails when an upload was never recorded.
- A store under `platforms` that takes none of your artifacts is an error in every command: correct `curseforge.type`, or
  take the store out (Hangar or SpigotMC in a project that has only mods).
- Unknown or empty names in `--only`, `--skip` and `--retry` are errors.
- `publish` outside Actions needs a git clone with everything committed and pushed, a jar built after the checkout, and
  green `requiredChecks`. `--untested allow` leaves out the checks.
- A version with a suffix other than alpha, beta, rc or pre (`-SNAPSHOT`, `-dev`) is not published.
- Copy the templates again, or add to your copies: the input `skip`, passed to `publish` and `verify`; the `github.ref` condition on the jobs `gate`, `record` and `sync`,
  and `persist-credentials: false` on every checkout.

### Fixed

- A refusal that is certain before the release (a Minecraft version, loader, dependency or project a store does not know,
  or a version it already has with another file) stops the whole release before the tag exists, and says what to change.
  Each question is asked on its own, so an endpoint that is down hides nothing. A redirect or an HTTP 400, 403 or 404
  stops everything too, even if the store is only in trouble: run it again later. Not seen before the upload: a wrong
  CurseForge project id or CurseForge dependency slug.
- `record` no longer writes the GitHub release. It could undo what a `publish` at the same time had written there, and
  the same file was then uploaded twice. The versions it needs are read from `supported-versions.json`.
- `record` commits last, after the stores and the issue, so a run that stops at any point is made up for the next night.
  If a newer Minecraft version was recorded in between, use "Re-run failed jobs" instead.
- A store that never answers delays the release by 3 minutes at most.
- A local `publish` tagged the head of the default branch instead of the commit it was built from, and skipped
  `requiredChecks` without a word.
- A release file whose upload was cut off no longer stops `verify`.
- A Jarstone report that contradicts its exit code, and a Configstone report that does not say it read a file, count as "could not run".
  What Jarstone found is shown even when it only warns.
- Every store that gets nothing is named in the log and in `plan`.
