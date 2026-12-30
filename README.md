<div align="center">
  <img src="src-tauri/icons/128x128@2x.png" width="128" height="128" alt="Gitterminal app icon">
  <h1>Gitterminal</h1>
  <p><strong>A fast, dense desktop Git client for teams on Bitbucket Cloud.</strong></p>
</div>

Commit graph, line-by-line staging, git-flow, pull requests and Pipelines in one window. Gitterminal runs your own `git`, keeps your Bitbucket sign-in in the system keychain, and ships as a small native app built with [Tauri](https://tauri.app) and Rust.

![Gitterminal: commit graph with branches, tags, a stash and uncommitted changes](docs/screenshots/graph.png)

> **Status:** early (0.1). Used daily on macOS. Windows and Linux builds should work but are untested. Expect rough edges, and please [open an issue](../../issues) when you hit one.

## Why

Most Git clients treat Bitbucket as an afterthought, or as one of a dozen integrations. Gitterminal does one thing: it makes the everyday loop of a Bitbucket Cloud team fast. Branch, commit, push, open a pull request, watch the pipeline, merge, tag the release. All without leaving the graph.

## Features

**Git**
- **Commit graph:** colored lanes, merges, branch, tag and remote labels, a WIP row for uncommitted work, day separators, and keyboard navigation.
- **Staging:** stage, unstage or discard whole files, single hunks or individual lines (click or shift-click the gutter). Unified and split diffs with adjustable context.
- **Commit:** amend with the message prefilled, skip hooks, and a draft kept per repository. `⌘↵` commits, `⌘⇧↵` commits and pushes.
- **Branches, tags, stashes, remotes:** checkout, create, rename, delete, merge, rebase, cherry-pick, revert and reset from context menus. Merge, rebase and cherry-pick conflicts can be resolved, continued or aborted.
- **Tags:** suggests the next version (patch, minor, major) from your existing tags. Lightweight or annotated. Push a tag, or delete it on the remote.
- **Fetch, pull, push** with live progress and ahead/behind counts.
- **Tabs** for several repositories. Light and dark theme.

![Diff view with two lines selected for staging](docs/screenshots/diff.png)

**Git-flow**
- Start features, bugfixes, releases and hotfixes from the right base branch, with version suggestions for releases.
- **Finish via pull request** (the default): push, open the PR with your default reviewers, then tag the merge commit and merge `main` back into `develop`. Every step shows its state, so reviews and branch permissions keep working.
- **Or finish locally**, like the git-flow command line: merge, tag, delete and push, with a clear list of the remaining steps if a merge stops on a conflict.
- Settings live in the standard `gitflow.*` git config keys, shared with the git-flow CLI, Tower and Sourcetree. The first setup is pre-filled from the repository's Bitbucket branching model.

<img src="docs/screenshots/gitflow.png" width="580" alt="Git-flow dialog: start a feature, bugfix, release or hotfix, and finish branches in progress">

**Bitbucket Cloud**
- **Pull requests:** list, filter and read: description, activity, reviewers, builds, files. Comment in the diff, approve or request changes, merge with a strategy, decline, check out, or create one with default reviewers.
- **Pipelines:** list and filter runs, start one on a branch (custom pipelines too), stop or re-run, and follow step logs live. You get a desktop notification when a run finishes. Build status also shows next to each commit in the graph.
- **Clone:** browse your workspaces and repositories, then clone over SSH or HTTPS.

**Keyboard-first**
- A command palette (`⌘P`): type to search commands, `@` for branches, `#` for any commit in the history.

<img src="docs/screenshots/palette.png" width="600" alt="Command palette with commands and branches">

<sub>Screenshots show a made-up demo repository.</sub>

## Getting started

**Requirements**
- macOS (Windows and Linux untested)
- Git 2.25 or newer on your `PATH`. The app reads your login shell's `PATH`, so Homebrew's git is found.

**Download**

Download `Gitterminal_<version>_universal.dmg` from the [latest release](../../releases/latest). It runs on Apple Silicon and Intel Macs. Open the `.dmg` and drag Gitterminal to `Applications`.

The builds are not signed with an Apple Developer ID yet, so macOS blocks the first launch. Right-click the app and choose **Open**. On macOS 15 and later, open it once, then click **Open Anyway** in **System Settings → Privacy & Security**. Or run:

```bash
xattr -dr com.apple.quarantine /Applications/Gitterminal.app
```

**Or build from source**

You need [Rust](https://rustup.rs) (stable), [Node.js](https://nodejs.org) 22+ and [pnpm](https://pnpm.io). Clone this repository, then:

```bash
pnpm install
pnpm tauri dev            # run with hot reload
pnpm tauri build          # release build: src-tauri/target/release/bundle/
```

Copy `Gitterminal.app` to `/Applications`. If you share your own build with colleagues, the first-launch note above applies to it too.

You can also open a repository from the command line (when the app isn't already running):

```bash
open -a Gitterminal --args /path/to/repo
```

## Connecting Bitbucket Cloud

Open **Settings → Bitbucket** (`⌘,`). There are two ways to sign in:

- **Connect to Bitbucket** (OAuth, recommended): you approve Gitterminal on bitbucket.org in your browser. The app never sees your password, and its access token renews itself. This needs a build that has an OAuth consumer compiled in (see below). Builds without one don't show the button.
- **API token** (fallback): your Atlassian account email and a scoped API token. Use this with any build, or if your workspace has no OAuth consumer.

Signing in with one method replaces the other. **Sign out** removes the stored tokens from the keychain.

Repositories are matched to Bitbucket by their remote URL (`bitbucket.org`, `ssh.bitbucket.org` and `altssh.bitbucket.org` are all recognized). SSH remotes keep using your SSH keys. HTTPS remotes use your Bitbucket sign-in (on by default; turn it off in Settings to use your own git credential helper).

### Connect to Bitbucket (OAuth)

**1. Create an OAuth consumer.** A workspace admin does this once per workspace:

1. In Bitbucket, open **Workspace settings → Apps and features → OAuth consumers** and choose **Add consumer**.
2. Set the **Callback URL** to exactly `http://127.0.0.1:47613/callback`. Use `127.0.0.1`, not `localhost`.
3. Grant these permissions:
   - Account: **Read**
   - Workspace membership: **Read**
   - Projects: **Read**
   - Repositories: **Write**
   - Pull requests: **Write**
   - Pipelines: **Write**
4. Save, then open the consumer to see its **Key** and **Secret**.

**2. Build Gitterminal with the consumer.** The key and secret are read when the app is compiled and are never stored in this repository:

```bash
export GITTERMINAL_BB_OAUTH_KEY="<consumer key>"
export GITTERMINAL_BB_OAUTH_SECRET="<consumer secret>"
pnpm tauri build          # or: pnpm tauri dev
```

Never commit the key or secret. Keep them in your shell, a password manager, or CI secrets. Files ending in `.local` are git-ignored, so `source oauth.env.local` also works. Changing either variable triggers a rebuild, and building without them produces a build without the button.

If port 47613 is taken on your machines, set `GITTERMINAL_BB_OAUTH_PORT` at build time and use the same port in the callback URL.

**How it works.** Gitterminal listens on `127.0.0.1` only while a sign-in is waiting (up to five minutes). It opens bitbucket.org's authorize page in your browser and accepts the redirect only with the random `state` it sent. It exchanges the code for an access token, which is valid for two hours, and a refresh token, and stores both in the system keychain. The access token is refreshed automatically shortly before it expires, or after Bitbucket answers 401. Git over HTTPS uses it with the username `x-token-auth`.

> Bitbucket Cloud doesn't support PKCE, so the consumer secret is compiled into the app and anyone who has the binary can extract it. It doesn't grant access on its own, because every user still has to sign in and approve. Even so, share builds only with people in your workspace, and regenerate the secret in the consumer settings if a build leaks.

### API token (fallback)

1. Open [Atlassian account → Security → API tokens](https://id.atlassian.com/manage-profile/security/api-tokens) and choose **Create API token with scopes**.
2. Pick the app **Bitbucket** and grant:
   - `read:user:bitbucket`, `read:workspace:bitbucket`
   - `read:repository:bitbucket`, `write:repository:bitbucket`
   - `read:pullrequest:bitbucket`, `write:pullrequest:bitbucket`
   - `read:pipeline:bitbucket`, `write:pipeline:bitbucket`
3. In **Settings → Bitbucket**, choose **Use an API token instead** (if the build offers OAuth) and enter your email and the token.

Bitbucket retired app passwords in 2026, so these scoped API tokens are what replaced them.

## Keyboard shortcuts

On Windows and Linux, use `Ctrl` instead of `⌘`.

| Shortcut | Action |
| --- | --- |
| `⌘P` / `⌘K` | Command palette (`@` branches, `#` commits) |
| `⌘B` | Switch branch |
| `⌘O` | Open repository |
| `⌘1` / `⌘2` / `⌘3` | Commit graph / Pull requests / Pipelines |
| `⌘,` | Settings |
| `⌃Tab` / `⌃⇧Tab` | Next / previous repository tab |
| `⌘↵` | Commit |
| `⌘⇧↵` | Commit and push |
| `↑` / `↓` | Move through the commit graph |
| `Esc` | Close the diff or dialog |

## Security and privacy

- **Tokens stay in the OS keychain.** OAuth and API tokens are sent only to Bitbucket (`api.bitbucket.org`, and `bitbucket.org` for HTTPS remotes and the OAuth token endpoint). The web UI never sees them. For git they're passed through an inline credential helper scoped to `https://bitbucket.org`, without touching your git config.
- **The OAuth callback listens on `127.0.0.1` only,** and only while a sign-in is waiting. It accepts nothing but the redirect carrying the `state` it generated.
- **Only typed commands reach git.** The backend exposes one command per operation and no "run any git command" escape hatch, so nothing rendered in the UI can turn into arbitrary git calls. Names that git would read as options are rejected.
- **Bitbucket content is sanitized** (DOMPurify), and the app runs under a strict Content Security Policy.
- **No account, no telemetry, no analytics.** Gitterminal talks only to Bitbucket, plus the image hosts Bitbucket uses for user avatars (Atlassian's CDN, Gravatar).
- **Discarded untracked files go to the Trash,** not into oblivion.

## Development

```bash
pnpm test                               # frontend unit tests + git integration tests (vitest)
pnpm typecheck                          # TypeScript for app and tests
(cd src-tauri && cargo test)            # Rust tests, including git-flow against real repos
(cd src-tauri && cargo clippy --all-targets)
```

```
src-tauri/src/
  git/runner.rs       spawns the system git (no prompts, no optional locks), streams progress
  git/mod.rs          porcelain parsers: log, status v2, refs, numstat
  git/commands.rs     typed Tauri commands, one per operation, including git-flow
  bitbucket/mod.rs    Bitbucket Cloud REST 2.0 client, credentials and token refresh
  bitbucket/oauth.rs  OAuth sign-in: loopback callback, code exchange, refresh
  shell_env.rs        loads the login shell PATH for apps started from Finder
src/
  lib/                IPC wrappers, graph layout, diff parsing and partial patches, git-flow logic
  hooks/              data hooks (TanStack Query), git actions, pipeline notifications
  components/         graph, diff viewer, panels, sidebar, palette, git-flow, Bitbucket views
```

Line and hunk staging builds a partial patch in the frontend (`src/lib/diff.ts`), and the backend applies it with `git apply --recount`.

**Releasing:** bump the version in `package.json`, `src-tauri/tauri.conf.json` and `src-tauri/Cargo.toml`, then push a matching tag (`v0.2.0`). The [release workflow](.github/workflows/release.yml) builds a universal `.dmg` and attaches it to a draft GitHub Release for you to review and publish. Code signing and notarization turn on once the Apple secrets listed in that workflow are set. To build an existing tag again, run the workflow by hand: `gh workflow run release.yml -f tag=v0.2.0`.

## Contributing

Issues and pull requests are welcome. Please run the tests and the type check before opening a PR, and keep the scope on Bitbucket Cloud: support for other forges is out of scope by design.

## Acknowledgements

The dense, keyboard-driven UI was inspired by [Gitilla](https://gitilla.github.io). Gitterminal is built with [Tauri](https://tauri.app), [React](https://react.dev), [TanStack Query](https://tanstack.com/query) and [Virtual](https://tanstack.com/virtual), [zustand](https://zustand.docs.pmnd.rs), [Lucide](https://lucide.dev) and [DOMPurify](https://github.com/cure53/DOMPurify).

## Disclaimer

Gitterminal is an independent project and is not affiliated with, endorsed by or sponsored by Atlassian. Bitbucket and Atlassian are trademarks of Atlassian Pty Ltd.

## License

[MIT](LICENSE) © 2026 Marc Liechti
