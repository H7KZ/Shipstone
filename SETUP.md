# Setup, once per project

Paste tokens only into GitHub's secret fields. Never into a chat, an issue, a file or a command line.

## 1. GitHub

1. Repository → Settings → Environments → **New environment** → `release`. Under "Deployment branches" choose
   "Selected branches" and add your default branch. For a one-click release also tick **Required reviewers** and add
   yourself.
2. Settings → Actions → General → Workflow permissions → tick **Allow GitHub Actions to create and approve pull
   requests** (needed for the release pull request).
3. Not needed: GitHub does not start checks by itself on a pull request made with the workflow token, and the release
   does not rely on them, because the tests run on the merged commit. Just merge. Only if branch protection demands
   checks on every pull request: github.com → your avatar → Settings →
   Developer settings → Fine-grained tokens → Generate. Repository access: this repository only. Permissions:
   Contents read and write, Pull requests read and write. Expiry: up to a year. Save it as the **repository** secret
   `RELEASE_PR_TOKEN` (Settings → Secrets and variables → Actions → New repository secret).

## 2. Store tokens

Save each as a secret of the **environment** `release` (Settings → Environments → release → Add environment secret),
so that only jobs of that environment see it.

| Secret | Where to create it | Rights to give |
|---|---|---|
| `MODRINTH_TOKEN` | modrinth.com → Settings → Personal access tokens → New | Read user data, Read projects, Read versions, Create versions, Write versions, Write projects. Set an expiry. |
| `HANGAR_API_KEY` | hangar.papermc.io → your avatar → Settings → API keys | `create_version`, `edit_page`, limited to this project |
| `CURSEFORGE_TOKEN` | authors.curseforge.com → account → API tokens (older page: legacy.curseforge.com/account/api-tokens) | CurseForge has no scopes: the token can upload to all your projects |
| `DISCORD_WEBHOOK` (optional) | Discord channel → Edit → Integrations → Webhooks → New → Copy URL | posts to that one channel |

If a site's menu has moved, its help page is the authority; the rights to give stay the same. Note the expiry dates:
a missing, wrong or expired token stops the release before
anything is published. A token that lacks a right shows only at upload, when other stores may already be published:
fix the token and run the release again. The same goes for a wrong CurseForge `projectId` or dependency slug, which no
question before the upload can show.

Remove store tokens that were saved as plain **repository** secrets once the environment holds them.

## 3. Once

- A Modrinth project that publishes by itself should mention automated or AI-assisted page text if Modrinth's content
  rules require it for yours; read https://modrinth.com/legal/rules once.

## 4. First release

1. Actions → Release → Run workflow is not needed: merge the release pull request.
2. Read the publish job's log: one line per store. For mods on CurseForge, add `--unchecked` and `allow` to the `verify`
   step (see the comment in the template): nobody can ask CurseForge about them.
3. CurseForge files appear after moderation. SpigotMC: follow the issue the run opened.
