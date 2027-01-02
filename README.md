# Shipstone

> New: tested against mock stores, not yet used for a real upload.

Merge a pull request; your Minecraft plugin or mod is released to GitHub, Modrinth, Hangar and CurseForge. A weekly
job says where the store pages have drifted from your repository, and a new Minecraft version is listed only after your
tests are green on it. No dependencies, Node 22 or newer.

| | Release upload | Listing text | New Minecraft version | 
|---|---|---|---|
| GitHub | yes | - | - |
| Modrinth | yes | yes | added to the file |
| Hangar (plugins) | yes | description only | by hand |
| CurseForge (mods and Bukkit plugins) | yes | by hand (no API) | added to the file |
| SpigotMC | by hand: an issue with the text to paste (no API) | by hand | by hand |

## Ten minutes

1. **Config.** In your repository:

   ```bash
   npx github:H7KZ/Shipstone init
   ```

   Edit `shipstone.json` ([every key](docs/CONFIG.md), [examples](examples/)).
2. **Versions.** Add `supported-versions.json` with the versions you declare supported (new ones are added only after a green run):

   ```json
   { "declared": ["1.21.10", "1.21.11"] }
   ```
3. **Changelog.** `CHANGELOG.md` with a `## 1.0.0` section for your current version, or let the release pull request
   write it.
4. **See what would be sent**, without any token (build first):

   ```bash
   npx github:H7KZ/Shipstone plan
   npx github:H7KZ/Shipstone check
   ```
5. **Workflows.** Copy [templates/](templates/) into `.github/workflows/`, replace `SHIPSTONE_SHA` with the commit you
   reviewed, and adjust the branch and build lines.
6. **Tokens.** Follow [SETUP.md](SETUP.md).

## How a release runs

1. Commits named `feat:`, `fix:`, `perf:` (or with `!`) update a pull request from `release/next`: next version, every
   file that holds it, the changelog. Notes you write under `## [Unreleased]` replace the generated list.
2. Merging it builds and tests (jobs without store tokens). Publishing starts only if every check in
   `requiredChecks` is green on that exact commit, and sends only the file whose checksum the build job wrote.
   Because the tests run after the merge, the release pull request needs no extra token and no click on its checks.
3. Before the GitHub release exists, every store is asked whether it would take the files: an unknown Minecraft version,
   a wrong token or a version that is already there stops the whole release and says what to change. A store that is
   only down does not hold the others back. If a store does not know a new Minecraft version yet, start the workflow by
   hand with `skip: curseforge` (or `--skip`); the next push tries the store that is missing again,
   and is red until it takes the file.
4. If anything stops half way, run it again. Each store is asked first; an upload whose answer was lost is never sent
   again blindly. CurseForge hides files under review, so there you are asked to look, then run with
   `retry: curseforge:<artifact id>`. A retry counts once per workflow run.
   No release is ever deleted: a draft from an earlier commit that reached no store moves to the new one.

**One click instead of none:** add a required reviewer to the GitHub environment `release`.

**From your own computer:** `publish` tags the commit you have checked out. So everything must be committed and pushed, the
jar built after that, and the `requiredChecks` green on that commit. `--untested allow` leaves the checks out. What it cannot
see: a jar built with changes you took back afterwards. Build last, or let the build write checksums and pass `--expect`.
Never start both, a local `publish` and one in Actions: side by side they could send CurseForge the same file twice.

**`verify`** is green only for what a store confirmed. CurseForge cannot be asked about mods: that line says
"not checked" and the command fails unless you pass `--unchecked allow`. Files waiting for moderation are fine.

## Commands

`status`, `checks`, `plan`, `publish`, `verify`, `prepare`, `check`, `report`, `sync`, `detect`, `record`, `manual`, `hide`,
`init`. `npx github:H7KZ/Shipstone --help` describes them.

## What it does not do

- Create accounts, projects or listings.
- Use undocumented or internal store APIs, or automate a website.
- Change a listing field you did not name in `sync.overwrite` (an icon or gallery image that is missing is added).
- Claim a Minecraft version nobody tested.

## Develop

```bash
npm test
node scripts/mutations.mjs
```

[Changelog](CHANGELOG.md). [How it is tested](docs/TESTING.md). [Security](SECURITY.md). MIT.

Not affiliated with or endorsed by Mojang, Microsoft, Modrinth, PaperMC/Hangar, CurseForge or SpigotMC.
