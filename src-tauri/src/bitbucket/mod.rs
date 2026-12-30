//! Bitbucket Cloud (api.bitbucket.org/2.0) client.
//!
//! Auth uses an Atlassian account email + scoped API token (HTTP Basic), which
//! replaced app passwords in 2026. Credentials live in the OS keychain and are
//! cached in memory; the token itself is never sent to the webview.
//!
//! Responses are passed through to the UI as JSON (`serde_json::Value`) and
//! typed on the TypeScript side, which keeps this layer thin.

use crate::error::{AppError, AppResult};
use reqwest::{Method, StatusCode};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::sync::Mutex;
use std::time::Duration;

const API: &str = "https://api.bitbucket.org/2.0";
const KEYRING_SERVICE: &str = "io.github.marxldev.gitterminal";
const KEYRING_USER: &str = "bitbucket-cloud";
const MAX_LOG_BYTES: usize = 1_500_000;

#[derive(Serialize, Deserialize, Clone)]
struct Creds {
    email: String,
    token: String,
}

pub struct BbState {
    http: reqwest::Client,
    creds: Mutex<Option<Option<Creds>>>, // None = not loaded from keychain yet
}

impl BbState {
    pub fn new() -> Self {
        let http = reqwest::Client::builder()
            .user_agent(concat!("gitterminal/", env!("CARGO_PKG_VERSION")))
            .timeout(Duration::from_secs(60))
            .build()
            .expect("http client");
        Self {
            http,
            creds: Mutex::new(None),
        }
    }

    fn entry() -> AppResult<keyring::Entry> {
        Ok(keyring::Entry::new(KEYRING_SERVICE, KEYRING_USER)?)
    }

    fn load(&self) -> Option<Creds> {
        let mut guard = self.creds.lock().unwrap();
        if guard.is_none() {
            let loaded = Self::entry()
                .ok()
                .and_then(|e| e.get_password().ok())
                .and_then(|s| serde_json::from_str::<Creds>(&s).ok());
            *guard = Some(loaded);
        }
        guard.clone().flatten()
    }

    fn save(&self, creds: Option<Creds>) -> AppResult<()> {
        let entry = Self::entry()?;
        match &creds {
            Some(c) => entry.set_password(&serde_json::to_string(c)?)?,
            None => match entry.delete_credential() {
                Ok(()) | Err(keyring::Error::NoEntry) => {}
                Err(e) => return Err(e.into()),
            },
        }
        *self.creds.lock().unwrap() = Some(creds);
        Ok(())
    }

    /// Token for HTTPS git operations against bitbucket.org.
    pub fn token(&self) -> Option<String> {
        self.load().map(|c| c.token)
    }

    fn creds(&self) -> AppResult<Creds> {
        self.load().ok_or_else(|| {
            AppError::Auth("Not signed in to Bitbucket. Add your API token in Settings.".into())
        })
    }

    async fn send_with(
        &self,
        creds: &Creds,
        method: Method,
        url: &str,
        query: &[(&str, String)],
        body: Option<Value>,
        accept: &str,
    ) -> AppResult<reqwest::Response> {
        let mut req = self
            .http
            .request(method, url)
            .basic_auth(&creds.email, Some(&creds.token))
            .header("Accept", accept);
        if !query.is_empty() {
            req = req.query(query);
        }
        if let Some(b) = body {
            req = req.json(&b);
        }
        let resp = req.send().await?;
        if resp.status().is_success() {
            Ok(resp)
        } else {
            Err(error_from(resp).await)
        }
    }

    async fn send(
        &self,
        method: Method,
        path: &str,
        query: &[(&str, String)],
        body: Option<Value>,
        accept: &str,
    ) -> AppResult<reqwest::Response> {
        let creds = self.creds()?;
        let url = if path.starts_with("https://") {
            path.to_string()
        } else {
            format!("{API}{path}")
        };
        self.send_with(&creds, method, &url, query, body, accept).await
    }

    async fn get_json(&self, path: &str, query: &[(&str, String)]) -> AppResult<Value> {
        Ok(self
            .send(Method::GET, path, query, None, "application/json")
            .await?
            .json()
            .await?)
    }

    async fn get_text(&self, path: &str, query: &[(&str, String)]) -> AppResult<String> {
        Ok(self.send(Method::GET, path, query, None, "text/plain").await?.text().await?)
    }

    /// Follow `next` links up to `max_pages` and concatenate `values`.
    async fn get_all(&self, path: &str, query: &[(&str, String)], max_pages: usize) -> AppResult<Vec<Value>> {
        let mut out = Vec::new();
        let mut page = self.get_json(path, query).await?;
        for _ in 0..max_pages {
            if let Some(values) = page["values"].as_array() {
                out.extend(values.iter().cloned());
            }
            match page["next"].as_str() {
                Some(next) => page = self.get_json(next, &[]).await?,
                None => break,
            }
        }
        Ok(out)
    }

    async fn write(&self, method: Method, path: &str, body: Option<Value>) -> AppResult<Value> {
        let resp = self.send(method, path, &[], body, "application/json").await?;
        if resp.status() == StatusCode::NO_CONTENT {
            return Ok(Value::Null);
        }
        if resp.status() == StatusCode::ACCEPTED {
            return Ok(json!({ "pending": true }));
        }
        let text = resp.text().await?;
        if text.trim().is_empty() {
            return Ok(Value::Null);
        }
        Ok(serde_json::from_str(&text).unwrap_or(Value::String(text)))
    }
}

async fn error_from(resp: reqwest::Response) -> AppError {
    let status = resp.status();
    let text = resp.text().await.unwrap_or_default();
    let detail = serde_json::from_str::<Value>(&text)
        .ok()
        .and_then(|v| {
            let msg = v["error"]["message"].as_str()?.to_string();
            Some(match v["error"]["detail"].as_str() {
                Some(d) if !d.is_empty() => format!("{msg} — {d}"),
                _ => msg,
            })
        })
        .unwrap_or_else(|| text.chars().take(300).collect());
    match status.as_u16() {
        401 => AppError::Auth(format!(
            "Bitbucket rejected your credentials (401). Check the email and API token in Settings. {detail}"
        )),
        403 => AppError::Bitbucket(format!(
            "Permission denied (403): {detail}. Your API token may be missing a scope."
        )),
        404 => AppError::Bitbucket(format!("Not found (404): {detail}")),
        _ => AppError::Bitbucket(format!("Bitbucket error {status}: {detail}")),
    }
}

/// Percent-encode one path segment (slugs, UUIDs with braces, branch names).
fn enc(s: &str) -> String {
    urlencoding::encode(s).into_owned()
}

fn repo_path(ws: &str, repo: &str) -> String {
    format!("/repositories/{}/{}", enc(ws), enc(repo))
}

// ---------------------------------------------------------------- account

#[derive(Serialize)]
pub struct Account {
    email: String,
    user: Value,
}

#[tauri::command]
pub async fn bb_account(state: tauri::State<'_, BbState>) -> AppResult<Option<Account>> {
    let Some(creds) = state.load() else {
        return Ok(None);
    };
    let user = state.get_json("/user", &[]).await?;
    Ok(Some(Account {
        email: creds.email,
        user,
    }))
}

#[tauri::command]
pub async fn bb_sign_in(state: tauri::State<'_, BbState>, email: String, token: String) -> AppResult<Account> {
    let creds = Creds {
        email: email.trim().to_string(),
        token: token.trim().to_string(),
    };
    let user: Value = state
        .send_with(&creds, Method::GET, &format!("{API}/user"), &[], None, "application/json")
        .await?
        .json()
        .await?;
    state.save(Some(creds.clone()))?;
    Ok(Account {
        email: creds.email,
        user,
    })
}

#[tauri::command]
pub async fn bb_sign_out(state: tauri::State<'_, BbState>) -> AppResult<()> {
    state.save(None)
}

// ---------------------------------------------------------------- workspaces & repos

#[tauri::command]
pub async fn bb_workspaces(state: tauri::State<'_, BbState>) -> AppResult<Vec<Value>> {
    state.get_all("/user/workspaces", &[("pagelen", "100".into())], 10).await
}

#[tauri::command]
pub async fn bb_repositories(
    state: tauri::State<'_, BbState>,
    workspace: String,
    query: Option<String>,
    page: u32,
) -> AppResult<Value> {
    let mut q = vec![
        ("pagelen", "50".to_string()),
        ("page", page.max(1).to_string()),
        ("sort", "-updated_on".to_string()),
    ];
    if let Some(text) = query.filter(|s| !s.trim().is_empty()) {
        let escaped = text.trim().replace('\\', "\\\\").replace('"', "\\\"");
        q.push(("q", format!("name ~ \"{escaped}\"")));
    }
    state
        .get_json(&format!("/repositories/{}", enc(&workspace)), &q)
        .await
}

#[tauri::command]
pub async fn bb_repository(state: tauri::State<'_, BbState>, workspace: String, repo: String) -> AppResult<Value> {
    state.get_json(&repo_path(&workspace, &repo), &[]).await
}

// ---------------------------------------------------------------- pull requests

#[tauri::command]
pub async fn bb_pull_requests(
    state: tauri::State<'_, BbState>,
    workspace: String,
    repo: String,
    states: Vec<String>,
    query: Option<String>,
) -> AppResult<Vec<Value>> {
    let mut q: Vec<(&str, String)> = vec![
        ("pagelen", "50".into()),
        ("fields", "+values.participants,+values.reviewers".into()),
    ];
    for s in states {
        q.push(("state", s));
    }
    if let Some(text) = query.filter(|s| !s.trim().is_empty()) {
        q.push(("q", text));
    }
    state
        .get_all(&format!("{}/pullrequests", repo_path(&workspace, &repo)), &q, 4)
        .await
}

#[tauri::command]
pub async fn bb_pull_request(
    state: tauri::State<'_, BbState>,
    workspace: String,
    repo: String,
    id: u64,
) -> AppResult<Value> {
    state
        .get_json(&format!("{}/pullrequests/{id}", repo_path(&workspace, &repo)), &[])
        .await
}

#[tauri::command]
pub async fn bb_pr_diff(state: tauri::State<'_, BbState>, workspace: String, repo: String, id: u64) -> AppResult<String> {
    state
        .get_text(&format!("{}/pullrequests/{id}/diff", repo_path(&workspace, &repo)), &[])
        .await
}

#[tauri::command]
pub async fn bb_pr_diffstat(
    state: tauri::State<'_, BbState>,
    workspace: String,
    repo: String,
    id: u64,
) -> AppResult<Vec<Value>> {
    state
        .get_all(
            &format!("{}/pullrequests/{id}/diffstat", repo_path(&workspace, &repo)),
            &[("pagelen", "500".into())],
            10,
        )
        .await
}

#[tauri::command]
pub async fn bb_pr_comments(
    state: tauri::State<'_, BbState>,
    workspace: String,
    repo: String,
    id: u64,
) -> AppResult<Vec<Value>> {
    state
        .get_all(
            &format!("{}/pullrequests/{id}/comments", repo_path(&workspace, &repo)),
            &[("pagelen", "100".into())],
            20,
        )
        .await
}

#[tauri::command]
pub async fn bb_pr_statuses(
    state: tauri::State<'_, BbState>,
    workspace: String,
    repo: String,
    id: u64,
) -> AppResult<Vec<Value>> {
    state
        .get_all(
            &format!("{}/pullrequests/{id}/statuses", repo_path(&workspace, &repo)),
            &[("pagelen", "50".into())],
            4,
        )
        .await
}

#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub async fn bb_pr_comment(
    state: tauri::State<'_, BbState>,
    workspace: String,
    repo: String,
    id: u64,
    raw: String,
    path: Option<String>,
    line_to: Option<u32>,
    line_from: Option<u32>,
    parent: Option<u64>,
) -> AppResult<Value> {
    let mut body = json!({ "content": { "raw": raw } });
    if let Some(p) = path {
        let mut inline = json!({ "path": p });
        if let Some(t) = line_to {
            inline["to"] = json!(t);
        }
        if let Some(f) = line_from {
            inline["from"] = json!(f);
        }
        body["inline"] = inline;
    }
    if let Some(pid) = parent {
        body["parent"] = json!({ "id": pid });
    }
    state
        .write(
            Method::POST,
            &format!("{}/pullrequests/{id}/comments", repo_path(&workspace, &repo)),
            Some(body),
        )
        .await
}

#[tauri::command]
pub async fn bb_pr_delete_comment(
    state: tauri::State<'_, BbState>,
    workspace: String,
    repo: String,
    id: u64,
    comment_id: u64,
) -> AppResult<()> {
    state
        .write(
            Method::DELETE,
            &format!("{}/pullrequests/{id}/comments/{comment_id}", repo_path(&workspace, &repo)),
            None,
        )
        .await?;
    Ok(())
}

/// action: approve | unapprove | request-changes | unrequest-changes
#[tauri::command]
pub async fn bb_pr_review(
    state: tauri::State<'_, BbState>,
    workspace: String,
    repo: String,
    id: u64,
    action: String,
) -> AppResult<Value> {
    let base = format!("{}/pullrequests/{id}", repo_path(&workspace, &repo));
    let (method, path) = match action.as_str() {
        "approve" => (Method::POST, format!("{base}/approve")),
        "unapprove" => (Method::DELETE, format!("{base}/approve")),
        "request-changes" => (Method::POST, format!("{base}/request-changes")),
        "unrequest-changes" => (Method::DELETE, format!("{base}/request-changes")),
        other => return Err(AppError::Bitbucket(format!("Unknown review action {other}"))),
    };
    state.write(method, &path, None).await
}

#[tauri::command]
pub async fn bb_pr_merge(
    state: tauri::State<'_, BbState>,
    workspace: String,
    repo: String,
    id: u64,
    strategy: String,
    close_source_branch: bool,
    message: Option<String>,
) -> AppResult<Value> {
    if !strategy.chars().all(|c| c.is_ascii_lowercase() || c == '_') {
        return Err(AppError::Bitbucket(format!("Invalid merge strategy {strategy}")));
    }
    let mut body = json!({
        "type": "pullrequest",
        "merge_strategy": strategy,
        "close_source_branch": close_source_branch,
    });
    if let Some(m) = message.filter(|m| !m.trim().is_empty()) {
        body["message"] = json!(m);
    }
    state
        .write(
            Method::POST,
            &format!("{}/pullrequests/{id}/merge", repo_path(&workspace, &repo)),
            Some(body),
        )
        .await
}

#[tauri::command]
pub async fn bb_pr_decline(
    state: tauri::State<'_, BbState>,
    workspace: String,
    repo: String,
    id: u64,
) -> AppResult<Value> {
    state
        .write(
            Method::POST,
            &format!("{}/pullrequests/{id}/decline", repo_path(&workspace, &repo)),
            None,
        )
        .await
}

#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub async fn bb_pr_create(
    state: tauri::State<'_, BbState>,
    workspace: String,
    repo: String,
    title: String,
    description: String,
    source: String,
    destination: String,
    close_source_branch: bool,
    reviewers: Vec<String>,
) -> AppResult<Value> {
    let reviewers: Vec<Value> = reviewers.into_iter().map(|uuid| json!({ "uuid": uuid })).collect();
    let body = json!({
        "title": title,
        "description": description,
        "source": { "branch": { "name": source } },
        "destination": { "branch": { "name": destination } },
        "close_source_branch": close_source_branch,
        "reviewers": reviewers,
    });
    state
        .write(
            Method::POST,
            &format!("{}/pullrequests", repo_path(&workspace, &repo)),
            Some(body),
        )
        .await
}

#[tauri::command]
pub async fn bb_default_reviewers(
    state: tauri::State<'_, BbState>,
    workspace: String,
    repo: String,
) -> AppResult<Vec<Value>> {
    state
        .get_all(
            &format!("{}/effective-default-reviewers", repo_path(&workspace, &repo)),
            &[("pagelen", "100".into())],
            3,
        )
        .await
}

/// The repository's branching model (Repository settings → Branching model):
/// development/production branches and enabled branch-type prefixes.
#[tauri::command]
pub async fn bb_branching_model(
    state: tauri::State<'_, BbState>,
    workspace: String,
    repo: String,
) -> AppResult<Value> {
    state
        .get_json(&format!("{}/branching-model", repo_path(&workspace, &repo)), &[])
        .await
}

#[tauri::command]
pub async fn bb_commit_statuses(
    state: tauri::State<'_, BbState>,
    workspace: String,
    repo: String,
    sha: String,
) -> AppResult<Vec<Value>> {
    state
        .get_all(
            &format!("{}/commit/{}/statuses", repo_path(&workspace, &repo), enc(&sha)),
            &[("pagelen", "50".into())],
            2,
        )
        .await
}

// ---------------------------------------------------------------- pipelines

#[tauri::command]
pub async fn bb_pipelines(
    state: tauri::State<'_, BbState>,
    workspace: String,
    repo: String,
    page: u32,
) -> AppResult<Value> {
    state
        .get_json(
            &format!("{}/pipelines", repo_path(&workspace, &repo)),
            &[
                ("pagelen", "30".into()),
                ("page", page.max(1).to_string()),
                ("sort", "-created_on".into()),
            ],
        )
        .await
}

#[tauri::command]
pub async fn bb_pipeline(
    state: tauri::State<'_, BbState>,
    workspace: String,
    repo: String,
    uuid: String,
) -> AppResult<Value> {
    state
        .get_json(&format!("{}/pipelines/{}", repo_path(&workspace, &repo), enc(&uuid)), &[])
        .await
}

#[tauri::command]
pub async fn bb_pipeline_steps(
    state: tauri::State<'_, BbState>,
    workspace: String,
    repo: String,
    uuid: String,
) -> AppResult<Vec<Value>> {
    state
        .get_all(
            &format!("{}/pipelines/{}/steps", repo_path(&workspace, &repo), enc(&uuid)),
            &[("pagelen", "100".into())],
            3,
        )
        .await
}

#[tauri::command]
pub async fn bb_step_log(
    state: tauri::State<'_, BbState>,
    workspace: String,
    repo: String,
    pipeline: String,
    step: String,
) -> AppResult<String> {
    let path = format!(
        "{}/pipelines/{}/steps/{}/log",
        repo_path(&workspace, &repo),
        enc(&pipeline),
        enc(&step)
    );
    match state.send(Method::GET, &path, &[], None, "application/octet-stream").await {
        Ok(resp) => {
            let bytes = resp.bytes().await?;
            let text = String::from_utf8_lossy(&bytes).into_owned();
            if text.len() > MAX_LOG_BYTES {
                let mut cut = text.len() - MAX_LOG_BYTES;
                while !text.is_char_boundary(cut) {
                    cut += 1;
                }
                Ok(format!("… log truncated, showing the last {} KB …\n{}", MAX_LOG_BYTES / 1000, &text[cut..]))
            } else {
                Ok(text)
            }
        }
        // No log yet (step pending) is not an error for the UI.
        Err(AppError::Bitbucket(msg)) if msg.starts_with("Not found") => Ok(String::new()),
        Err(e) => Err(e),
    }
}

/// Start a pipeline. `target` is a Bitbucket pipeline target object, e.g.
/// `{ "type": "pipeline_ref_target", "ref_type": "branch", "ref_name": "main" }`.
#[tauri::command]
pub async fn bb_run_pipeline(
    state: tauri::State<'_, BbState>,
    workspace: String,
    repo: String,
    target: Value,
) -> AppResult<Value> {
    state
        .write(
            Method::POST,
            &format!("{}/pipelines", repo_path(&workspace, &repo)),
            Some(json!({ "target": target })),
        )
        .await
}

#[tauri::command]
pub async fn bb_stop_pipeline(
    state: tauri::State<'_, BbState>,
    workspace: String,
    repo: String,
    uuid: String,
) -> AppResult<()> {
    state
        .write(
            Method::POST,
            &format!("{}/pipelines/{}/stopPipeline", repo_path(&workspace, &repo), enc(&uuid)),
            None,
        )
        .await?;
    Ok(())
}
