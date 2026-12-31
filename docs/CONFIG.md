# shipstone.json

Unknown top-level and platform keys are errors. Paths stay inside the repository.

| Key | Meaning |
|---|---|
| `name` | Display name. A release is called `<name> v<version>`. |
| `version.file`, `version.pattern` | Where the version is read. The pattern is a regular expression with one group. |
| `version.files` | More `{file, pattern}` to bump. Every match of a pattern must equal the current version. |
| `tag` | Git tag shape, default `v{version}`. |
| `changelog` | Default `CHANGELOG.md`. |
| `artifacts[]` | `id`, `path` (`{version}` allowed), `kind` (`plugin`, `fabric`, `neoforge`, `forge`), `loaders`; `environment` (`Server`, `Client`; mods on CurseForge), `gameVersions` (overrides the shared list). Empty for a project that only prepares releases. |
| `requiredChecks` | Exact names of the jobs that must be green on the released commit, e.g. `["test", "e2e / e2e paper@26.3"]` (a called workflow's job is `caller / job`; no wildcards, list every matrix cell). Every job of that name in every run on the commit counts: one red or unfinished blocks until that run is re-run. Limit: a job another run has not created yet cannot block; a required job still needs a real success. Required in Actions (with `actions: read`); `[]` releases untested and says so. |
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
