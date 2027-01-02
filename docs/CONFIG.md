# shipstone.json

Unknown top-level and platform keys are errors, and so is a store under `platforms` that takes none of the artifacts. Paths stay inside the repository.

| Key | Meaning |
|---|---|
| `name` | Display name. A release is called `<name> v<version>`. |
| `version.file`, `version.pattern` | Where the version is read. The pattern is a regular expression with one group. |
| Released versions | `1.2.3`, or with `-alpha`, `-beta`, `-rc` or `-pre` and a number (`-beta.2`). Any other suffix, such as `-SNAPSHOT`, is refused. |
| `version.files` | More `{file, pattern}` to bump. Every match of a pattern must equal the current version. |
| `tag` | Git tag shape, default `v{version}`. |
| `changelog` | Default `CHANGELOG.md`. |
| `artifacts[]` | `id`, `path` (`{version}` allowed), `kind` (`plugin`, `fabric`, `neoforge`, `forge`), `loaders`; `environment` (`Server`, `Client`; mods on CurseForge), `gameVersions` (overrides the shared list). Empty for a project that only prepares releases; `publish` then refuses if a store is configured. |
| `requiredChecks` | Exact names of the jobs that must be green on the released commit, e.g. `["test", "e2e / e2e paper@26.3"]` (a called workflow's job is `caller / job`; no wildcards, list every matrix cell). Every job of that name in every run on the commit counts: one red or unfinished blocks until that run is re-run. Limit: a job another run has not created yet cannot block; a required job still needs a real success. Required in Actions (with `actions: read`); `[]` releases untested and says so. Outside Actions the same jobs are demanded for the checked-out commit, unless `--untested allow`. |
| `releaseChecks[]` | Optional checkers that may stop a release, see [Release checks](#release-checks). |
| `releaseChecksJob` | Name of the workflow job that runs them, default `release checks`. |
| `supportedVersions` | File holding `{"declared": [...], "tested": {...}}`, default `supported-versions.json`. `declared` is what every listing claims and is yours to edit; `tested` records the green runs that added a version. A red version is reported, never removed. A release that would list fewer versions than the store does today is refused (`--fewer-versions allow`). |
| `java` | Java versions, listed on CurseForge mod files. |
| `dependencies[]` | `name`, `required`, `modrinth` (slug), `curseforge` (slug), `url` (for Hangar). |
| `listing` | `name`, `summary`, `description` (file), `links` (`source`, `issues`, `wiki`, `discord`), `license`, `icon`, `gallery[]` (`file`, `title`, `description`, `featured`), `overrides.<platform>`. |
| `platforms.github` | `repository` (`owner/name`); in Actions it is found by itself. |
| `platforms.modrinth` | `project`, `categories`. |
| `platforms.hangar` | `project`, `channel` (default `Release`), `category`. |
| `platforms.curseforge` | `projectId`, `type` (`bukkit` for plugins, `mod`), `slug`. |
| `platforms.spigot` | `resourceId`. |
| `sync.overwrite` | Fields the repository may overwrite, e.g. `["modrinth.description", "hangar.description"]`. Everything else is only reported. |
| `sync.maxWrites` | Default 5 per run. |

A SpigotMC description is converted from Markdown to BBCode, unless the file ends in `.bbcode`.

## Release checks

Off unless set. Each check is a program in your workflow; no shell is involved.

```json
"releaseChecks": [
  { "preset": "configstone", "tool": "build/configstone/bin/configstone.mjs", "args": ["--strict"] },
  { "preset": "jarstone", "tool": "build/jarstone.jar" },
  { "name": "licences", "run": ["node", "scripts/licences.mjs"], "onFail": "warn", "minutes": 5 }
]
```

| Ends with | Result |
|---|---|
| exit 0 | passed |
| exit 1 | found something: blocks, or only warns with `"onFail": "warn"` |
| anything else, a timeout, a missing program or file | could not run: always blocks |

- Presets also demand the checker's JSON report, and that it agrees with the exit code, so a crash that ends with 1
  counts as "could not run", and so does a Configstone report that does not say it read a file. Everything in the report is shown. `jarstone`
  checks every artifact of kind `plugin` and warns by default, because that checker calls itself early. `configstone`
  blocks by default.
- A check of your own must print what it found to stdout: exit 1 with nothing there (a missing script, a
  traceback) is "could not run". A check that prints first and crashes later still looks like a finding, and so
  does a missing script behind a wrapper that prints a banner (`npm run`, Gradle): run the program directly, or
  keep `onFail` at `block`.
- Keep checkers under `build/`, or another folder they do not read, and run them from a full clone with tags.
- `tool` is a file inside the repository: check the checker out or download it in the job. Neither checker is published yet.
- In Actions, run `command: checks` in a job of its own without store tokens (see the template). `publish` then demands
  that job, green, on the released commit, like any `requiredChecks` entry. Outside Actions `publish` runs the checks itself.
- A check gets only the basic variables (path, home, temp, Java, the commit). `"env": ["NAME"]` passes one more;
  a name that looks like a token, key, secret, password or webhook is never passed.
- A GitHub Action used as a check needs no entry here: put its job name in `requiredChecks`.
