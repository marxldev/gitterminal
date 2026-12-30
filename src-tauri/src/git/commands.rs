//! Tauri commands for local git operations. Every command runs git on a
//! blocking thread so the UI never stalls. Commands are deliberately typed
//! (no generic "run git with these args" escape hatch) so that content rendered
//! in the webview can never turn into arbitrary git invocations.

use super::runner::{self, Auth};
use super::*;
use crate::bitbucket::BbState;
use crate::error::{AppError, AppResult};
use serde::Serialize;
use std::path::Path;
use tauri::{AppHandle, Emitter, State};

async fn blocking<T: Send + 'static>(
    f: impl FnOnce() -> AppResult<T> + Send + 'static,
) -> AppResult<T> {
    tauri::async_runtime::spawn_blocking(f)
        .await
        .map_err(|e| AppError::Other(e.to_string()))?
}

/// Refuse ref names that git would parse as options.
fn safe(s: &str) -> AppResult<&str> {
    if s.is_empty() || s.starts_with('-') {
        return Err(AppError::Git(format!("Invalid name: {s:?}")));
    }
    Ok(s)
}

fn nul_list(paths: &[String]) -> Vec<u8> {
    let mut v = Vec::new();
    for p in paths {
        v.extend_from_slice(p.as_bytes());
        v.push(0);
    }
    v
}

fn has_head(repo: &str) -> bool {
    runner::run(repo, &["rev-parse", "--verify", "-q", "HEAD"]).is_ok()
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RepoInfo {
    pub root: String,
    pub name: String,
    pub git_dir: String,
}

fn open_repo(path: &str) -> AppResult<RepoInfo> {
    let out = runner::run(path, &["rev-parse", "--show-toplevel", "--absolute-git-dir"])
        .map_err(|_| AppError::Git(format!("{path} is not a git repository")))?;
    let mut lines = out.lines();
    let root = lines.next().unwrap_or(path).to_string();
    let git_dir = lines.next().unwrap_or_default().to_string();
    let name = Path::new(&root)
        .file_name()
        .map(|n| n.to_string_lossy().into_owned())
        .unwrap_or_else(|| root.clone());
    Ok(RepoInfo { root, name, git_dir })
}

#[tauri::command]
pub async fn git_version() -> AppResult<String> {
    blocking(|| {
        let out = runner::run_raw(None, &["--version"], None)?;
        Ok(out.stdout.trim().to_string())
    })
    .await
}

/// Directories passed on the command line (`gitterminal ~/code/repo`), opened as tabs at startup.
#[tauri::command]
pub fn launch_paths() -> Vec<String> {
    std::env::args()
        .skip(1)
        .filter(|a| !a.starts_with('-') && Path::new(a).is_dir())
        .collect()
}

#[tauri::command]
pub async fn repo_open(path: String) -> AppResult<RepoInfo> {
    blocking(move || open_repo(&path)).await
}

#[tauri::command]
pub async fn repo_log(repo: String, limit: u32) -> AppResult<Vec<Commit>> {
    blocking(move || {
        let fmt = format!("--format={LOG_FORMAT}");
        let max = format!("--max-count={limit}");
        let out = runner::run_raw(
            Some(&repo),
            &[
                "log",
                "--date-order",
                "--exclude=refs/stash",
                "--all",
                "--decorate=full",
                &max,
                &fmt,
            ],
            None,
        )?;
        if out.code != 0 {
            if out.stderr.contains("does not have any commits") || out.stderr.contains("bad default revision") {
                return Ok(vec![]);
            }
            return Err(AppError::Git(out.stderr.trim().to_string()));
        }
        Ok(parse_log(&out.stdout))
    })
    .await
}

#[tauri::command]
pub async fn repo_status(repo: String) -> AppResult<Status> {
    blocking(move || {
        let out = runner::run(
            &repo,
            &[
                "status",
                "--porcelain=v2",
                "--branch",
                "--show-stash",
                "--untracked-files=all",
                "-z",
            ],
        )?;
        let mut st = parse_status(&out);
        if let Ok(git_dir) = runner::run(&repo, &["rev-parse", "--absolute-git-dir"]) {
            let g = Path::new(git_dir.trim());
            st.operation = if g.join("rebase-merge").exists() || g.join("rebase-apply").exists() {
                Some("rebase".into())
            } else if g.join("MERGE_HEAD").exists() {
                Some("merge".into())
            } else if g.join("CHERRY_PICK_HEAD").exists() {
                Some("cherry-pick".into())
            } else if g.join("REVERT_HEAD").exists() {
                Some("revert".into())
            } else if g.join("BISECT_LOG").exists() {
                Some("bisect".into())
            } else {
                None
            };
        }
        Ok(st)
    })
    .await
}

#[tauri::command]
pub async fn repo_refs(repo: String) -> AppResult<Refs> {
    blocking(move || {
        let mut refs = Refs::default();
        let fmt = format!("--format={REF_FORMAT}");
        let out = runner::run(
            &repo,
            &["for-each-ref", &fmt, "refs/heads", "refs/remotes", "refs/tags"],
        )?;
        parse_refs(&out, &mut refs);

        let stash = runner::run_raw(
            Some(&repo),
            &["stash", "list", "--format=%gd%x1f%H%x1f%ct%x1f%gs"],
            None,
        )?;
        for line in stash.stdout.lines() {
            let f: Vec<&str> = line.splitn(4, '\u{1f}').collect();
            if f.len() == 4 {
                refs.stashes.push(Stash {
                    name: f[0].into(),
                    sha: f[1].into(),
                    time: f[2].parse().unwrap_or(0),
                    message: f[3].into(),
                });
            }
        }

        let remotes = runner::run(&repo, &["remote", "-v"])?;
        for line in remotes.lines() {
            let mut parts = line.split_whitespace();
            if let (Some(name), Some(url), Some("(fetch)")) = (parts.next(), parts.next(), parts.next()) {
                refs.remotes.push(Remote {
                    name: name.into(),
                    url: url.into(),
                });
            }
        }
        Ok(refs)
    })
    .await
}

/// Unified diff of one working-tree file. `kind` is staged | unstaged | untracked | conflicted.
#[tauri::command]
pub async fn diff_working(
    repo: String,
    path: String,
    old_path: Option<String>,
    kind: String,
    context: u32,
) -> AppResult<String> {
    blocking(move || {
        let u = format!("-U{context}");
        let out = match kind.as_str() {
            "staged" => {
                let mut args = vec!["diff", "--cached", "-M", "--no-ext-diff", &u, "--"];
                if let Some(o) = &old_path {
                    args.push(o);
                }
                args.push(&path);
                runner::run(&repo, &args)?
            }
            "untracked" => {
                // --no-index exits 1 when files differ, which is always the case here.
                let out = runner::run_raw(
                    Some(&repo),
                    &["diff", "--no-index", "--no-ext-diff", &u, "--", "/dev/null", &path],
                    None,
                )?;
                if out.code > 1 {
                    return Err(AppError::Git(out.stderr));
                }
                out.stdout
            }
            _ => runner::run(&repo, &["diff", "--no-ext-diff", &u, "--", &path])?,
        };
        Ok(out)
    })
    .await
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CommitDetail {
    pub hash: String,
    pub parents: Vec<String>,
    pub author_name: String,
    pub author_email: String,
    pub author_time: i64,
    pub committer_name: String,
    pub committer_email: String,
    pub commit_time: i64,
    pub message: String,
    pub files: Vec<FileChange>,
    pub stats: Vec<NumStat>,
}

#[tauri::command]
pub async fn commit_detail(repo: String, sha: String) -> AppResult<CommitDetail> {
    blocking(move || {
        let sha = safe(&sha)?.to_string();
        let out = runner::run(
            &repo,
            &[
                "show",
                "-s",
                "--format=%H%x1f%P%x1f%an%x1f%ae%x1f%at%x1f%cn%x1f%ce%x1f%ct%x1f%B",
                &sha,
            ],
        )?;
        let f: Vec<&str> = out.splitn(9, '\u{1f}').collect();
        if f.len() < 9 {
            return Err(AppError::Git("Unexpected git show output".into()));
        }
        let parents: Vec<String> = f[1].split_whitespace().map(String::from).collect();
        let (files, stats) = if let Some(p) = parents.first() {
            let ns = runner::run(&repo, &["diff", "-M", "--name-status", "-z", p, &sha])?;
            let num = runner::run(&repo, &["diff", "-M", "--numstat", "-z", p, &sha])?;
            (parse_name_status(&ns), parse_numstat(&num))
        } else {
            let ns = runner::run(
                &repo,
                &["diff-tree", "-r", "--root", "--no-commit-id", "-M", "--name-status", "-z", &sha],
            )?;
            let num = runner::run(
                &repo,
                &["diff-tree", "-r", "--root", "--no-commit-id", "-M", "--numstat", "-z", &sha],
            )?;
            (parse_name_status(&ns), parse_numstat(&num))
        };
        Ok(CommitDetail {
            hash: f[0].into(),
            parents,
            author_name: f[2].into(),
            author_email: f[3].into(),
            author_time: f[4].parse().unwrap_or(0),
            committer_name: f[5].into(),
            committer_email: f[6].into(),
            commit_time: f[7].parse().unwrap_or(0),
            message: f[8].trim_end().into(),
            files,
            stats,
        })
    })
    .await
}

#[tauri::command]
pub async fn diff_commit_file(
    repo: String,
    sha: String,
    parent: Option<String>,
    path: String,
    old_path: Option<String>,
    context: u32,
) -> AppResult<String> {
    blocking(move || {
        let sha = safe(&sha)?.to_string();
        let u = format!("-U{context}");
        let mut args: Vec<&str> = match &parent {
            Some(p) => vec!["diff", "-M", "--no-ext-diff", &u, safe(p)?, &sha, "--"],
            None => vec!["diff-tree", "-p", "--root", "-M", "--no-ext-diff", &u, &sha, "--"],
        };
        if let Some(o) = &old_path {
            args.push(o);
        }
        args.push(&path);
        runner::run(&repo, &args)
    })
    .await
}

#[tauri::command]
pub async fn stage_paths(repo: String, paths: Vec<String>) -> AppResult<()> {
    blocking(move || {
        runner::run_stdin(
            &repo,
            &["add", "-A", "--pathspec-from-file=-", "--pathspec-file-nul"],
            &nul_list(&paths),
        )?;
        Ok(())
    })
    .await
}

#[tauri::command]
pub async fn unstage_paths(repo: String, paths: Vec<String>) -> AppResult<()> {
    blocking(move || {
        if has_head(&repo) {
            runner::run_stdin(
                &repo,
                &["restore", "--staged", "--pathspec-from-file=-", "--pathspec-file-nul"],
                &nul_list(&paths),
            )?;
        } else {
            runner::run_stdin(
                &repo,
                &["rm", "--cached", "-r", "-q", "--pathspec-from-file=-", "--pathspec-file-nul"],
                &nul_list(&paths),
            )?;
        }
        Ok(())
    })
    .await
}

/// Discard working-tree changes. Tracked files are restored from the index;
/// untracked files are moved to the system Trash rather than deleted.
#[tauri::command]
pub async fn discard_paths(repo: String, paths: Vec<String>, untracked: Vec<String>) -> AppResult<()> {
    blocking(move || {
        if !paths.is_empty() {
            runner::run_stdin(
                &repo,
                &["restore", "--worktree", "--pathspec-from-file=-", "--pathspec-file-nul"],
                &nul_list(&paths),
            )?;
        }
        let root = Path::new(&repo);
        let files: Vec<_> = untracked.iter().map(|p| root.join(p)).collect();
        if !files.is_empty() {
            trash::delete_all(&files).map_err(|e| AppError::Other(format!("Could not move to Trash: {e}")))?;
        }
        Ok(())
    })
    .await
}

/// Apply a (partial) patch built by the UI for line/hunk staging.
#[tauri::command]
pub async fn apply_patch(repo: String, patch: String, cached: bool, reverse: bool) -> AppResult<()> {
    blocking(move || {
        let mut args = vec!["apply", "--recount", "--whitespace=nowarn"];
        if cached {
            args.push("--cached");
        }
        if reverse {
            args.push("--reverse");
        }
        args.push("-");
        runner::run_stdin(&repo, &args, patch.as_bytes())?;
        Ok(())
    })
    .await
}

#[tauri::command]
pub async fn commit(repo: String, message: String, amend: bool, no_verify: bool) -> AppResult<String> {
    blocking(move || {
        let mut args = vec!["commit", "-F", "-"];
        if amend {
            args.push("--amend");
        }
        if no_verify {
            args.push("--no-verify");
        }
        runner::run_stdin(&repo, &args, message.as_bytes())?;
        Ok(runner::run(&repo, &["rev-parse", "HEAD"])?.trim().to_string())
    })
    .await
}

#[tauri::command]
pub async fn last_commit_message(repo: String) -> AppResult<String> {
    blocking(move || Ok(runner::run(&repo, &["log", "-1", "--format=%B"])?.trim_end().to_string())).await
}

/// kind: local | remote | detached
#[tauri::command]
pub async fn checkout(repo: String, target: String, kind: String) -> AppResult<()> {
    blocking(move || {
        let t = safe(&target)?;
        match kind.as_str() {
            "remote" => {
                // origin/feature/x -> local feature/x tracking it (or switch if it exists)
                let local = t.split_once('/').map(|(_, b)| b).unwrap_or(t);
                let exists = runner::run(&repo, &["rev-parse", "--verify", "-q", &format!("refs/heads/{local}")]).is_ok();
                if exists {
                    runner::run(&repo, &["switch", local])?;
                } else {
                    runner::run(&repo, &["switch", "--track", t])?;
                }
            }
            "detached" => {
                runner::run(&repo, &["switch", "--detach", t])?;
            }
            _ => {
                runner::run(&repo, &["switch", t])?;
            }
        }
        Ok(())
    })
    .await
}

#[tauri::command]
pub async fn create_branch(repo: String, name: String, start: Option<String>, checkout: bool) -> AppResult<()> {
    blocking(move || {
        let n = safe(&name)?;
        let mut args = if checkout { vec!["switch", "-c", n] } else { vec!["branch", n] };
        if let Some(s) = &start {
            args.push(safe(s)?);
        }
        runner::run(&repo, &args)?;
        Ok(())
    })
    .await
}

#[tauri::command]
pub async fn delete_branch(repo: String, name: String, force: bool) -> AppResult<()> {
    blocking(move || {
        runner::run(&repo, &["branch", if force { "-D" } else { "-d" }, safe(&name)?])?;
        Ok(())
    })
    .await
}

#[tauri::command]
pub async fn rename_branch(repo: String, old: String, new: String) -> AppResult<()> {
    blocking(move || {
        runner::run(&repo, &["branch", "-m", safe(&old)?, safe(&new)?])?;
        Ok(())
    })
    .await
}

/// action: merge | rebase | cherry-pick | revert | reset ; mode for reset: soft | mixed | hard
#[tauri::command]
pub async fn history_action(repo: String, action: String, target: String, mode: Option<String>) -> AppResult<String> {
    blocking(move || {
        let t = safe(&target)?;
        let out = match action.as_str() {
            "merge" => runner::run(&repo, &["merge", "--no-edit", t])?,
            "rebase" => runner::run(&repo, &["rebase", t])?,
            "cherry-pick" => runner::run(&repo, &["cherry-pick", t])?,
            "revert" => runner::run(&repo, &["revert", "--no-edit", t])?,
            "reset" => {
                let m = match mode.as_deref() {
                    Some("soft") => "--soft",
                    Some("hard") => "--hard",
                    _ => "--mixed",
                };
                runner::run(&repo, &["reset", m, t])?
            }
            other => return Err(AppError::Git(format!("Unknown action {other}"))),
        };
        Ok(out)
    })
    .await
}

#[tauri::command]
pub async fn create_tag(repo: String, name: String, sha: String, message: Option<String>) -> AppResult<()> {
    blocking(move || {
        let n = safe(&name)?;
        let s = safe(&sha)?;
        match message.as_deref().filter(|m| !m.trim().is_empty()) {
            Some(m) => runner::run(&repo, &["tag", "-a", n, "-m", m, s])?,
            None => runner::run(&repo, &["tag", n, s])?,
        };
        Ok(())
    })
    .await
}

#[tauri::command]
pub async fn delete_tag(repo: String, name: String) -> AppResult<()> {
    blocking(move || {
        runner::run(&repo, &["tag", "-d", safe(&name)?])?;
        Ok(())
    })
    .await
}

// ---------------------------------------------------------------- git-flow

/// Branch names and prefixes, stored under the same `gitflow.*` keys the
/// git-flow CLI, Tower and Sourcetree use, so all of them share one setup.
#[derive(Serialize, serde::Deserialize, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct FlowConfig {
    pub production: String,
    pub development: String,
    pub feature: String,
    pub bugfix: String,
    pub release: String,
    pub hotfix: String,
    pub version_tag: String,
    /// "pr" (finish through a Bitbucket pull request) or "local" (merge locally).
    pub finish: String,
}

/// Parse `git config --get-regexp` output. git lowercases the keys it prints.
/// None unless both main branches are configured.
pub(crate) fn parse_flow_config(out: &str) -> Option<FlowConfig> {
    let mut map = std::collections::HashMap::new();
    for line in out.lines() {
        let (k, v) = line.split_once(' ').unwrap_or((line, ""));
        map.insert(k.to_ascii_lowercase(), v.to_string());
    }
    let get = |k: &str, d: &str| map.get(k).cloned().unwrap_or_else(|| d.to_string());
    let production = map.get("gitflow.branch.master")?.clone();
    let development = map.get("gitflow.branch.develop")?.clone();
    if production.is_empty() || development.is_empty() {
        return None;
    }
    let finish = match map.get("gitterminal.flowfinish").map(String::as_str) {
        Some("local") => "local",
        _ => "pr",
    };
    Some(FlowConfig {
        production,
        development,
        feature: get("gitflow.prefix.feature", "feature/"),
        bugfix: get("gitflow.prefix.bugfix", "bugfix/"),
        release: get("gitflow.prefix.release", "release/"),
        hotfix: get("gitflow.prefix.hotfix", "hotfix/"),
        version_tag: get("gitflow.prefix.versiontag", ""),
        finish: finish.to_string(),
    })
}

fn valid_branch(repo: &str, name: &str) -> bool {
    !name.is_empty()
        && !name.starts_with('-')
        && runner::run(repo, &["check-ref-format", "--branch", name]).is_ok()
}

#[tauri::command]
pub async fn flow_config(repo: String) -> AppResult<Option<FlowConfig>> {
    blocking(move || {
        let out = runner::run_raw(Some(&repo), &["config", "--get-regexp", r"^(gitflow|gitterminal)\."], None)?;
        // Exit code 1 just means "no matching keys".
        Ok(if out.code == 0 { parse_flow_config(&out.stdout) } else { None })
    })
    .await
}

#[tauri::command]
pub async fn flow_save(repo: String, config: FlowConfig) -> AppResult<()> {
    blocking(move || {
        let c = &config;
        for (label, b) in [("Main branch", &c.production), ("Develop branch", &c.development)] {
            if !valid_branch(&repo, b) {
                return Err(AppError::Git(format!("{label}: {b:?} is not a valid branch name")));
            }
        }
        if c.production == c.development {
            return Err(AppError::Git("Main and develop branch must be different".into()));
        }
        for (label, p) in [("Feature", &c.feature), ("Bugfix", &c.bugfix), ("Release", &c.release), ("Hotfix", &c.hotfix)] {
            if !valid_branch(&repo, &format!("{p}x")) || p.starts_with('-') {
                return Err(AppError::Git(format!("{label} prefix {p:?} is not valid in a branch name")));
            }
        }
        if !c.version_tag.is_empty()
            && (c.version_tag.starts_with('-')
                || runner::run(&repo, &["check-ref-format", &format!("refs/tags/{}1.0.0", c.version_tag)]).is_err())
        {
            return Err(AppError::Git(format!("Version tag prefix {:?} is not valid in a tag name", c.version_tag)));
        }
        let finish = if c.finish == "local" { "local" } else { "pr" };
        let pairs = [
            ("gitflow.branch.master", c.production.as_str()),
            ("gitflow.branch.develop", c.development.as_str()),
            ("gitflow.prefix.feature", c.feature.as_str()),
            ("gitflow.prefix.bugfix", c.bugfix.as_str()),
            ("gitflow.prefix.release", c.release.as_str()),
            ("gitflow.prefix.hotfix", c.hotfix.as_str()),
            ("gitflow.prefix.versiontag", c.version_tag.as_str()),
            ("gitterminal.flowfinish", finish),
        ];
        for (k, v) in pairs {
            runner::run(&repo, &["config", "--local", k, v])?;
        }
        Ok(())
    })
    .await
}

/// Create a flow branch from `base` and check it out. `--no-track` keeps a
/// remote-tracking base (origin/develop) from becoming the new branch's upstream.
#[tauri::command]
pub async fn flow_start(repo: String, branch: String, base: String) -> AppResult<()> {
    blocking(move || {
        if !valid_branch(&repo, &branch) {
            return Err(AppError::Git(format!("{branch:?} is not a valid branch name")));
        }
        runner::run(&repo, &["switch", "--no-track", "-c", &branch, safe(&base)?])?;
        Ok(())
    })
    .await
}

fn worktree_clean(repo: &str) -> AppResult<bool> {
    Ok(runner::run(repo, &["status", "--porcelain", "--untracked-files=no"])?.trim().is_empty())
}

/// Classic git-flow finish without a pull request:
/// feature/bugfix: merge into develop.
/// release/hotfix: merge into main, tag, merge into develop.
/// Local branches are first fast-forwarded to their upstream (fetch beforehand).
#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub async fn flow_finish_local(
    repo: String,
    kind: String,
    branch: String,
    production: String,
    development: String,
    tag: Option<String>,
    tag_message: Option<String>,
    delete_branch: bool,
) -> AppResult<()> {
    blocking(move || {
        let b = safe(&branch)?;
        let prod = safe(&production)?;
        let dev = safe(&development)?;
        if !worktree_clean(&repo)? {
            return Err(AppError::Git("Commit or stash your changes before finishing.".into()));
        }
        let to_release = matches!(kind.as_str(), "release" | "hotfix");
        let tag = tag.filter(|t| !t.trim().is_empty());

        let mut steps: Vec<(String, Vec<String>)> = Vec::new();
        let merge_into = |target: &str, steps: &mut Vec<(String, Vec<String>)>| {
            steps.push((format!("Switch to {target}"), vec!["switch".into(), target.into()]));
            steps.push((format!("Update {target} from its upstream"), vec!["#ff-upstream".into()]));
            steps.push((
                format!("Merge {b} into {target}"),
                vec!["merge".into(), "--no-ff".into(), "--no-edit".into(), b.into()],
            ));
        };
        if to_release {
            merge_into(prod, &mut steps);
            if let Some(t) = &tag {
                let msg = tag_message.clone().filter(|m| !m.trim().is_empty()).unwrap_or_else(|| t.clone());
                steps.push((format!("Tag {t}"), vec!["tag".into(), "-a".into(), safe(t)?.into(), "-m".into(), msg]));
            }
        }
        merge_into(dev, &mut steps);
        if delete_branch {
            steps.push((format!("Delete branch {b}"), vec!["branch".into(), "-d".into(), b.into()]));
        }

        for (i, (label, args)) in steps.iter().enumerate() {
            let result = if args[0] == "#ff-upstream" {
                let has_upstream = runner::run(&repo, &["rev-parse", "--abbrev-ref", "--symbolic-full-name", "@{u}"]).is_ok();
                if has_upstream {
                    runner::run(&repo, &["merge", "--ff-only", "@{u}"]).map_err(|_| {
                        AppError::Git("The local branch has diverged from its upstream. Pull or rebase it first.".into())
                    })
                } else {
                    Ok(String::new())
                }
            } else {
                let a: Vec<&str> = args.iter().map(String::as_str).collect();
                runner::run(&repo, &a)
            };
            if let Err(e) = result {
                let remaining: Vec<&str> = steps[i + 1..]
                    .iter()
                    .filter(|(_, a)| a[0] != "#ff-upstream")
                    .map(|(l, _)| l.as_str())
                    .collect();
                let rest = if remaining.is_empty() { String::new() } else { format!("\n\nStill to do: {}.", remaining.join(", ")) };
                return Err(AppError::Git(format!("{label} failed: {e}{rest}")));
            }
        }
        Ok(())
    })
    .await
}

/// action: push | pop | apply | drop
#[tauri::command]
pub async fn stash_action(
    repo: String,
    action: String,
    name: Option<String>,
    message: Option<String>,
    include_untracked: bool,
) -> AppResult<()> {
    blocking(move || {
        match action.as_str() {
            "push" => {
                let mut args = vec!["stash", "push"];
                if include_untracked {
                    args.push("--include-untracked");
                }
                if let Some(m) = message.as_deref().filter(|m| !m.trim().is_empty()) {
                    args.push("-m");
                    args.push(m);
                }
                runner::run(&repo, &args)?;
            }
            "pop" | "apply" | "drop" => {
                let mut args = vec!["stash", action.as_str()];
                if let Some(n) = &name {
                    args.push(safe(n)?);
                }
                runner::run(&repo, &args)?;
            }
            other => return Err(AppError::Git(format!("Unknown stash action {other}"))),
        }
        Ok(())
    })
    .await
}

/// Abort/continue/skip an in-progress merge, rebase, cherry-pick or revert.
#[tauri::command]
pub async fn operation_control(repo: String, operation: String, action: String) -> AppResult<()> {
    blocking(move || {
        let flag = match action.as_str() {
            "abort" => "--abort",
            "continue" => "--continue",
            "skip" => "--skip",
            other => return Err(AppError::Git(format!("Unknown action {other}"))),
        };
        let op = match operation.as_str() {
            "merge" | "rebase" | "cherry-pick" | "revert" => operation.as_str(),
            other => return Err(AppError::Git(format!("Unknown operation {other}"))),
        };
        let mut cmd = runner::command(Some(&repo));
        // Continue would otherwise open an editor for the commit message.
        cmd.env("GIT_EDITOR", "true").args([op, flag]);
        let out = cmd.output()?;
        if !out.status.success() {
            let err = String::from_utf8_lossy(&out.stderr).trim().to_string();
            let msg = if err.is_empty() { String::from_utf8_lossy(&out.stdout).trim().to_string() } else { err };
            return Err(AppError::Git(msg));
        }
        Ok(())
    })
    .await
}

/// side: ours | theirs (take that version and mark resolved) | mark (stage as-is)
#[tauri::command]
pub async fn resolve_conflict(repo: String, path: String, side: String) -> AppResult<()> {
    blocking(move || {
        match side.as_str() {
            "ours" => {
                runner::run(&repo, &["checkout", "--ours", "--", &path])?;
            }
            "theirs" => {
                runner::run(&repo, &["checkout", "--theirs", "--", &path])?;
            }
            _ => {}
        }
        runner::run(&repo, &["add", "--", &path])?;
        Ok(())
    })
    .await
}

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
struct Progress {
    op_id: String,
    line: String,
}

/// Credentials for HTTPS git against bitbucket.org when the UI asks for them
/// (OAuth access token or API token, whichever the user signed in with).
async fn auth_for(state: &BbState, use_token: bool) -> AppResult<Auth> {
    if !use_token {
        return Ok(Auth::default());
    }
    Ok(Auth {
        credential: state.git_credential().await?,
    })
}

async fn network_op(
    app: AppHandle,
    repo: Option<String>,
    args: Vec<String>,
    auth: Auth,
    op_id: String,
) -> AppResult<String> {
    blocking(move || {
        runner::run_streaming(repo.as_deref(), &args, &auth, |line| {
            let _ = app.emit(
                "git-progress",
                Progress {
                    op_id: op_id.clone(),
                    line: line.to_string(),
                },
            );
        })
    })
    .await
}

#[tauri::command]
pub async fn git_fetch(
    app: AppHandle,
    state: State<'_, BbState>,
    repo: String,
    op_id: String,
    use_token: bool,
) -> AppResult<String> {
    let auth = auth_for(&state, use_token).await?;
    let args = ["fetch", "--all", "--prune", "--progress"].map(String::from).to_vec();
    network_op(app, Some(repo), args, auth, op_id).await
}

/// mode: ff-only | merge | rebase
#[tauri::command]
pub async fn git_pull(
    app: AppHandle,
    state: State<'_, BbState>,
    repo: String,
    op_id: String,
    use_token: bool,
    mode: String,
) -> AppResult<String> {
    let auth = auth_for(&state, use_token).await?;
    let flag = match mode.as_str() {
        "rebase" => "--rebase",
        "merge" => "--no-rebase",
        _ => "--ff-only",
    };
    let args = ["pull", "--progress", flag].map(String::from).to_vec();
    network_op(app, Some(repo), args, auth, op_id).await
}

#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub async fn git_push(
    app: AppHandle,
    state: State<'_, BbState>,
    repo: String,
    op_id: String,
    use_token: bool,
    remote: String,
    set_upstream: bool,
    force: bool,
) -> AppResult<String> {
    let auth = auth_for(&state, use_token).await?;
    let mut args: Vec<String> = vec!["push".into(), "--progress".into()];
    if force {
        args.push("--force-with-lease".into());
    }
    if set_upstream {
        args.push("-u".into());
        args.push(safe(&remote)?.to_string());
        args.push("HEAD".into());
    }
    network_op(app, Some(repo), args, auth, op_id).await
}

#[tauri::command]
pub async fn git_delete_remote_branch(
    app: AppHandle,
    state: State<'_, BbState>,
    repo: String,
    op_id: String,
    use_token: bool,
    remote: String,
    branch: String,
) -> AppResult<String> {
    let auth = auth_for(&state, use_token).await?;
    let args = vec![
        "push".into(),
        "--progress".into(),
        safe(&remote)?.to_string(),
        "--delete".into(),
        safe(&branch)?.to_string(),
    ];
    network_op(app, Some(repo), args, auth, op_id).await
}

/// A ref the UI may push by name: a branch, or `refs/tags/<name>`. No
/// `src:dst` refspecs and no leading `+`, so this can never force-push or
/// overwrite a differently named remote ref.
pub(crate) fn plain_ref(r: &str) -> AppResult<&str> {
    let r = safe(r)?;
    if r.starts_with('+') || r.contains(':') || r.chars().any(char::is_whitespace) {
        return Err(AppError::Git(format!("Invalid ref: {r:?}")));
    }
    Ok(r)
}

/// Push specific branches and/or tags, e.g. `develop main refs/tags/v1.2.0`.
#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub async fn git_push_refs(
    app: AppHandle,
    state: State<'_, BbState>,
    repo: String,
    op_id: String,
    use_token: bool,
    remote: String,
    refs: Vec<String>,
    set_upstream: bool,
) -> AppResult<String> {
    let auth = auth_for(&state, use_token).await?;
    let args = push_refs_args(&remote, &refs, set_upstream)?;
    network_op(app, Some(repo), args, auth, op_id).await
}

#[tauri::command]
pub async fn git_delete_remote_tag(
    app: AppHandle,
    state: State<'_, BbState>,
    repo: String,
    op_id: String,
    use_token: bool,
    remote: String,
    tag: String,
) -> AppResult<String> {
    let auth = auth_for(&state, use_token).await?;
    let args = delete_remote_tag_args(&remote, &tag)?;
    network_op(app, Some(repo), args, auth, op_id).await
}

pub(crate) fn delete_remote_tag_args(remote: &str, tag: &str) -> AppResult<Vec<String>> {
    Ok(vec![
        "push".into(),
        "--progress".into(),
        safe(remote)?.to_string(),
        "--delete".into(),
        format!("refs/tags/{}", plain_ref(tag)?),
    ])
}

pub(crate) fn push_refs_args(remote: &str, refs: &[String], set_upstream: bool) -> AppResult<Vec<String>> {
    if refs.is_empty() {
        return Err(AppError::Git("Nothing to push".into()));
    }
    let mut args: Vec<String> = vec!["push".into(), "--progress".into()];
    if set_upstream {
        args.push("-u".into());
    }
    args.push(safe(remote)?.to_string());
    for r in refs {
        args.push(plain_ref(r)?.to_string());
    }
    Ok(args)
}

#[tauri::command]
pub async fn git_clone(
    app: AppHandle,
    state: State<'_, BbState>,
    url: String,
    dest: String,
    op_id: String,
    use_token: bool,
) -> AppResult<RepoInfo> {
    if Path::new(&dest).exists() && std::fs::read_dir(&dest).map(|mut d| d.next().is_some()).unwrap_or(false) {
        return Err(AppError::Git(format!("{dest} already exists and is not empty")));
    }
    let auth = auth_for(&state, use_token).await?;
    let args = vec!["clone".into(), "--progress".into(), "--".into(), url, dest.clone()];
    network_op(app, None, args, auth, op_id).await?;
    blocking(move || open_repo(&dest)).await
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::process::Command;

    #[test]
    fn flow_config_needs_both_main_branches() {
        assert_eq!(parse_flow_config("gitflow.prefix.feature feature/\n"), None);
        let out = "gitflow.branch.master master\ngitflow.branch.develop develop\ngitflow.prefix.feature feat/\ngitflow.prefix.versiontag v\ngitterminal.flowfinish local\n";
        let c = parse_flow_config(out).unwrap();
        assert_eq!((c.production.as_str(), c.development.as_str()), ("master", "develop"));
        assert_eq!(c.feature, "feat/");
        assert_eq!(c.release, "release/"); // default when unset
        assert_eq!(c.version_tag, "v");
        assert_eq!(c.finish, "local");
        // An empty version tag prefix is a real value, not "unset".
        let c = parse_flow_config("gitflow.branch.master main\ngitflow.branch.develop dev\ngitflow.prefix.versiontag \n").unwrap();
        assert_eq!(c.version_tag, "");
        assert_eq!(c.finish, "pr");
    }

    #[test]
    fn plain_ref_rejects_refspecs() {
        assert!(plain_ref("develop").is_ok());
        assert!(plain_ref("refs/tags/v1.2.0").is_ok());
        assert!(plain_ref("+main").is_err());
        assert!(plain_ref("main:refs/heads/other").is_err());
        assert!(plain_ref("--delete").is_err());
        assert!(plain_ref("a b").is_err());
    }

    fn sh(dir: &Path, args: &[&str]) -> String {
        let out = Command::new("git").current_dir(dir).args(args).output().unwrap();
        assert!(out.status.success(), "git {args:?}: {}", String::from_utf8_lossy(&out.stderr));
        String::from_utf8_lossy(&out.stdout).trim().to_string()
    }

    fn temp_repo(name: &str) -> std::path::PathBuf {
        let dir = std::env::temp_dir().join(format!("gitterminal-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        sh(&dir, &["init", "-q", "-b", "main"]);
        sh(&dir, &["config", "user.name", "Test"]);
        sh(&dir, &["config", "user.email", "test@example.com"]);
        sh(&dir, &["config", "commit.gpgsign", "false"]);
        sh(&dir, &["config", "tag.gpgsign", "false"]);
        std::fs::write(dir.join("a.txt"), "one\n").unwrap();
        sh(&dir, &["add", "."]);
        sh(&dir, &["commit", "-qm", "init"]);
        sh(&dir, &["branch", "develop"]);
        dir
    }

    #[test]
    fn local_release_finish_merges_tags_and_cleans_up() {
        let dir = temp_repo("flow-release");
        let repo = dir.to_string_lossy().to_string();
        tauri::async_runtime::block_on(flow_start(repo.clone(), "release/1.0.0".into(), "develop".into())).unwrap();
        std::fs::write(dir.join("a.txt"), "one\ntwo\n").unwrap();
        sh(&dir, &["commit", "-qam", "bump"]);
        let release_tip = sh(&dir, &["rev-parse", "HEAD"]);

        tauri::async_runtime::block_on(flow_finish_local(
            repo.clone(),
            "release".into(),
            "release/1.0.0".into(),
            "main".into(),
            "develop".into(),
            Some("v1.0.0".into()),
            Some("Release 1.0.0".into()),
            true,
        ))
        .unwrap();

        // Ends on develop, release branch gone, both main branches contain the release.
        assert_eq!(sh(&dir, &["branch", "--show-current"]), "develop");
        assert!(sh(&dir, &["branch", "--list", "release/1.0.0"]).is_empty());
        sh(&dir, &["merge-base", "--is-ancestor", &release_tip, "main"]);
        sh(&dir, &["merge-base", "--is-ancestor", &release_tip, "develop"]);
        // Annotated tag on main's merge commit.
        assert_eq!(sh(&dir, &["cat-file", "-t", "v1.0.0"]), "tag");
        assert_eq!(sh(&dir, &["rev-parse", "v1.0.0^{commit}"]), sh(&dir, &["rev-parse", "main"]));
        assert_eq!(sh(&dir, &["tag", "-l", "--format=%(contents:subject)", "v1.0.0"]), "Release 1.0.0");
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn pushes_and_deletes_tags_on_a_remote() {
        let dir = temp_repo("flow-tags");
        let origin = dir.with_extension("origin.git");
        let _ = std::fs::remove_dir_all(&origin);
        sh(&dir, &["init", "-q", "--bare", origin.to_str().unwrap()]);
        sh(&dir, &["remote", "add", "origin", origin.to_str().unwrap()]);
        sh(&dir, &["tag", "-a", "v2.0.0", "-m", "Release 2.0.0"]);
        let run = |args: Vec<String>| {
            let a: Vec<&str> = args.iter().map(String::as_str).collect();
            runner::run(dir.to_str().unwrap(), &a).unwrap();
        };
        let remote_tags = || sh(&origin, &["tag", "-l"]);

        run(push_refs_args("origin", &["main".into(), "develop".into(), "refs/tags/v2.0.0".into()], true).unwrap());
        assert_eq!(remote_tags(), "v2.0.0");
        assert_eq!(sh(&dir, &["rev-parse", "--abbrev-ref", "develop@{u}"]), "origin/develop");

        run(delete_remote_tag_args("origin", "v2.0.0").unwrap());
        assert_eq!(remote_tags(), "");
        // The local tag is untouched.
        assert_eq!(sh(&dir, &["tag", "-l"]), "v2.0.0");
        assert!(push_refs_args("origin", &[], false).is_err());
        let _ = std::fs::remove_dir_all(&dir);
        let _ = std::fs::remove_dir_all(&origin);
    }

    #[test]
    fn local_finish_refuses_dirty_tree_and_reports_remaining_steps() {
        let dir = temp_repo("flow-dirty");
        let repo = dir.to_string_lossy().to_string();
        tauri::async_runtime::block_on(flow_start(repo.clone(), "feature/x".into(), "develop".into())).unwrap();
        std::fs::write(dir.join("a.txt"), "dirty\n").unwrap();
        let err = tauri::async_runtime::block_on(flow_finish_local(
            repo.clone(), "feature".into(), "feature/x".into(), "main".into(), "develop".into(), None, None, true,
        ))
        .unwrap_err();
        assert!(err.to_string().contains("Commit or stash"));

        // A conflicting change on develop stops the merge and lists what is left.
        sh(&dir, &["commit", "-qam", "feature change"]);
        sh(&dir, &["switch", "-q", "develop"]);
        std::fs::write(dir.join("a.txt"), "other\n").unwrap();
        sh(&dir, &["commit", "-qam", "develop change"]);
        sh(&dir, &["switch", "-q", "feature/x"]);
        let err = tauri::async_runtime::block_on(flow_finish_local(
            repo, "feature".into(), "feature/x".into(), "main".into(), "develop".into(), None, None, true,
        ))
        .unwrap_err()
        .to_string();
        assert!(err.contains("Merge feature/x into develop failed"), "{err}");
        assert!(err.contains("Still to do: Delete branch feature/x"), "{err}");
        let _ = std::fs::remove_dir_all(&dir);
    }
}
