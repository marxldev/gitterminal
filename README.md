<div align="center">
  <img src="src-tauri/icons/128x128@2x.png" width="128" height="128" alt="Gitterminal app icon">
  <h1>Gitterminal</h1>
  <p><strong>A fast, dense desktop Git client for teams on Bitbucket Cloud.</strong></p>
</div>

Commit graph, line-by-line staging, git-flow, pull requests and Pipelines in one window. Gitterminal runs your own `git`, keeps your Bitbucket token in the system keychain, and ships as a small native app built with [Tauri](https://tauri.app) and Rust.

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

Gitterminal signs in with your Atlassian account email and an **API token with scopes**. Bitbucket retired app passwords in 2026.

1. Open [Atlassian account → Security → API tokens](https://id.atlassian.com/manage-profile/security/api-tokens) and choose **Create API token with scopes**.
2. Pick the app **Bitbucket** and grant:
   - `read:user:bitbucket`, `read:workspace:bitbucket`
   - `read:repository:bitbucket`, `write:repository:bitbucket`
   - `read:pullrequest:bitbucket`, `write:pullrequest:bitbucket`
   - `read:pipeline:bitbucket`, `write:pipeline:bitbucket`
3. In Gitterminal, open **Settings → Bitbucket** (`⌘,`) and enter your email and the token.

Repositories are matched to Bitbucket by their remote URL (`bitbucket.org`, `ssh.bitbucket.org` and `altssh.bitbucket.org` are all recognized). SSH remotes keep using your SSH keys. HTTPS remotes can use the token, which is on by default.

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

- **The token stays in the OS keychain.** It's sent only to `api.bitbucket.org` and, for HTTPS remotes, to `bitbucket.org`. The web UI never sees it. For git it's passed through an inline credential helper scoped to `https://bitbucket.org`, without touching your git config.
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
  bitbucket/mod.rs    Bitbucket Cloud REST 2.0 client
  shell_env.rs        loads the login shell PATH for apps started from Finder
src/
  lib/                IPC wrappers, graph layout, diff parsing and partial patches, git-flow logic
  hooks/              data hooks (TanStack Query), git actions, pipeline notifications
  components/         graph, diff viewer, panels, sidebar, palette, git-flow, Bitbucket views
```

Line and hunk staging builds a partial patch in the frontend (`src/lib/diff.ts`), and the backend applies it with `git apply --recount`.

**Releasing:** bump the version in `package.json`, `src-tauri/tauri.conf.json` and `src-tauri/Cargo.toml`, then push a matching tag (`v0.2.0`). The [release workflow](.github/workflows/release.yml) builds a universal `.dmg` and attaches it to a draft GitHub Release for you to review and publish. Code signing and notarization turn on once the Apple secrets listed in that workflow are set.

## Contributing

Issues and pull requests are welcome. Please run the tests and the type check before opening a PR, and keep the scope on Bitbucket Cloud: support for other forges is out of scope by design.

## Acknowledgements

The dense, keyboard-driven UI was inspired by [Gitilla](https://gitilla.github.io). Gitterminal is built with [Tauri](https://tauri.app), [React](https://react.dev), [TanStack Query](https://tanstack.com/query) and [Virtual](https://tanstack.com/virtual), [zustand](https://zustand.docs.pmnd.rs), [Lucide](https://lucide.dev) and [DOMPurify](https://github.com/cure53/DOMPurify).

## Disclaimer

Gitterminal is an independent project and is not affiliated with, endorsed by or sponsored by Atlassian. Bitbucket and Atlassian are trademarks of Atlassian Pty Ltd.

## License

[MIT](LICENSE) © 2026 Marc Liechti
