//! Bitbucket Cloud (api.bitbucket.org/2.0) client.
//!
//! Two ways to sign in:
//! - **OAuth 2.0** ("Connect to Bitbucket", see [`oauth`]): a Bearer access
//!   token that is refreshed shortly before it expires, or once after a 401.
//!   Only offered by builds that have an OAuth consumer compiled in.
//! - **API token** (the fallback): Atlassian account email + scoped API token
//!   over HTTP Basic, which replaced app passwords in 2026.
//!
//! Credentials live in the OS keychain and are cached in memory; tokens are
//! never sent to the webview.
//!
//! Responses are passed through to the UI as JSON (`serde_json::Value`) and
//! typed on the TypeScript side, which keeps this layer thin.

mod oauth;
#[cfg(test)]
mod test_server;

use crate::error::{AppError, AppResult};
use oauth::Consumer;
use reqwest::{Method, StatusCode};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::sync::Mutex;
use std::time::Duration;
use tauri::Manager;
use tauri_plugin_opener::OpenerExt;

const API: &str = "https://api.bitbucket.org/2.0";
const KEYRING_SERVICE: &str = "io.github.marxldev.gitterminal";
const KEYRING_USER: &str = "bitbucket-cloud";
const MAX_LOG_BYTES: usize = 1_500_000;
/// HTTPS git usernames Bitbucket expects for each kind of token.
const GIT_USER_API_TOKEN: &str = "x-bitbucket-api-token-auth";
const GIT_USER_OAUTH: &str = "x-token-auth";

#[derive(Serialize, Deserialize, Clone, PartialEq)]
#[serde(tag = "kind", rename_all = "snake_case")]
enum Creds {
    /// Atlassian account email + scoped API token (HTTP Basic).
    ApiToken { email: String, token: String },
    /// OAuth 2.0 access token (Bearer), its refresh token and expiry (Unix seconds).
    Oauth {
        access_token: String,
        refresh_token: String,
        expires_at: u64,
    },
}

/// Never print tokens, not even in a failed test assertion.
impl std::fmt::Debug for Creds {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(self.method())
    }
}

impl Creds {
    /// Parse what the keychain holds, including the untagged
    /// `{ "email", "token" }` that versions before OAuth stored.
    fn parse(stored: &str) -> Option<Self> {
        #[derive(Deserialize)]
        struct Legacy {
            email: String,
            token: String,
        }
        serde_json::from_str(stored).ok().or_else(|| {
            serde_json::from_str::<Legacy>(stored)
                .ok()
                .map(|l| Creds::ApiToken {
                    email: l.email,
                    token: l.token,
                })
        })
    }

    fn method(&self) -> &'static str {
        match self {
            Creds::ApiToken { .. } => "api_token",
            Creds::Oauth { .. } => "oauth",
        }
    }

    fn authorize(&self, req: reqwest::RequestBuilder) -> reqwest::RequestBuilder {
        match self {
            Creds::ApiToken { email, token } => req.basic_auth(email, Some(token)),
            Creds::Oauth { access_token, .. } => req.bearer_auth(access_token),
        }
    }

    /// (username, password) for HTTPS git against bitbucket.org.
    fn git_credential(&self) -> (String, String) {
        match self {
            Creds::ApiToken { token, .. } => (GIT_USER_API_TOKEN.into(), token.clone()),
            Creds::Oauth { access_token, .. } => (GIT_USER_OAUTH.into(), access_token.clone()),
        }
    }
}

const NO_CONSUMER: &str = "This build of Gitterminal has no Bitbucket OAuth consumer. \
     Sign in with an API token instead, or build with GITTERMINAL_BB_OAUTH_KEY and GITTERMINAL_BB_OAUTH_SECRET.";

pub struct BbState {
    http: reqwest::Client,
    api: String,
    token_url: String,
    consumer: Option<Consumer>,
    /// False in tests: credentials then live only in memory.
    keychain: bool,
    creds: Mutex<Option<Option<Creds>>>, // None = not loaded from keychain yet
    /// Serializes OAuth refreshes, so concurrent requests refresh only once.
    refresh_lock: tokio::sync::Mutex<()>,
    /// The OAuth sign-in waiting for the browser, if any.
    login: Mutex<Option<oauth::Canceller>>,
}

impl BbState {
    pub fn new() -> Self {
        Self::build(API.into(), oauth::TOKEN_URL.into(), Consumer::from_build(), true, None)
    }

    fn build(api: String, token_url: String, consumer: Option<Consumer>, keychain: bool, creds: Option<Option<Creds>>) -> Self {
        let http = reqwest::Client::builder()
            .user_agent(concat!("gitterminal/", env!("CARGO_PKG_VERSION")))
            .timeout(Duration::from_secs(60))
            .build()
            .expect("http client");
        Self {
            http,
            api,
            token_url,
            consumer,
            keychain,
            creds: Mutex::new(creds),
            refresh_lock: tokio::sync::Mutex::new(()),
            login: Mutex::new(None),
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
                .and_then(|s| Creds::parse(&s));
            *guard = Some(loaded);
        }
        guard.clone().flatten()
    }

    fn save(&self, creds: Option<Creds>) -> AppResult<()> {
        if self.keychain {
            let entry = Self::entry()?;
            match &creds {
                Some(c) => entry.set_password(&serde_json::to_string(c)?)?,
                None => match entry.delete_credential() {
                    Ok(()) | Err(keyring::Error::NoEntry) => {}
                    Err(e) => return Err(e.into()),
                },
            }
        }
        *self.creds.lock().unwrap() = Some(creds);
        Ok(())
    }

    fn creds(&self) -> AppResult<Creds> {
        self.load().ok_or_else(|| {
            AppError::Auth("Not signed in to Bitbucket. Connect your account in Settings.".into())
        })
    }

    /// The current credentials, with an OAuth access token refreshed first if
    /// it is about to expire.
    async fn fresh_creds(&self) -> AppResult<Creds> {
        let creds = self.creds()?;
        match &creds {
            Creds::Oauth { expires_at, .. } if oauth::needs_refresh(*expires_at, oauth::now()) => {
                self.refresh(&creds).await
            }
            _ => Ok(creds),
        }
    }

    /// Trade the refresh token in `stale` for a new access token, unless
    /// another request already did while this one waited for the lock.
    async fn refresh(&self, stale: &Creds) -> AppResult<Creds> {
        let _guard = self.refresh_lock.lock().await;
        let current = self.creds()?;
        if &current != stale {
            return Ok(current);
        }
        let Creds::Oauth { refresh_token, .. } = &current else {
            return Ok(current);
        };
        let consumer = self.consumer.as_ref().ok_or_else(|| AppError::Auth(NO_CONSUMER.into()))?;
        let tokens = oauth::refresh(&self.http, &self.token_url, consumer, refresh_token)
            .await
            .map_err(|e| match e {
                AppError::Auth(msg) => AppError::Auth(format!(
                    "Your Bitbucket sign-in has expired. Connect again in Settings. ({msg})"
                )),
                other => other,
            })?;
        // Signed out (or in again) while the refresh was in flight: keep that.
        if self.load().as_ref() != Some(&current) {
            return self.creds();
        }
        let fresh = Creds::Oauth {
            access_token: tokens.access_token,
            refresh_token: tokens.refresh_token,
            expires_at: tokens.expires_at,
        };
        self.save(Some(fresh.clone()))?;
        Ok(fresh)
    }

    /// Username and password for HTTPS git against bitbucket.org, or None when
    /// signed out. An OAuth access token close to expiry is refreshed first.
    pub async fn git_credential(&self) -> AppResult<Option<(String, String)>> {
        if self.load().is_none() {
            return Ok(None);
        }
        Ok(Some(self.fresh_creds().await?.git_credential()))
    }

    fn cancel_login(&self) {
        if let Some(c) = self.login.lock().unwrap().take() {
            c.cancel();
        }
    }

    async fn request(
        &self,
        creds: &Creds,
        method: Method,
        url: &str,
        query: &[(&str, String)],
        body: Option<Value>,
        accept: &str,
    ) -> AppResult<reqwest::Response> {
        let mut req = creds.authorize(self.http.request(method, url)).header("Accept", accept);
        if !query.is_empty() {
            req = req.query(query);
        }
        if let Some(b) = body {
            req = req.json(&b);
        }
        Ok(req.send().await?)
    }

    async fn send(
        &self,
        method: Method,
        path: &str,
        query: &[(&str, String)],
        body: Option<Value>,
        accept: &str,
    ) -> AppResult<reqwest::Response> {
        let url = if path.starts_with("https://") {
            path.to_string()
        } else {
            format!("{}{path}", self.api)
        };
        let creds = self.fresh_creds().await?;
        let resp = self
            .request(&creds, method.clone(), &url, query, body.clone(), accept)
            .await?;
        if resp.status() == StatusCode::UNAUTHORIZED && matches!(creds, Creds::Oauth { .. }) {
            // Revoked or expired early: refresh once and retry. A 401 means the
            // request was not carried out, so retrying a write is safe.
            let creds = self.refresh(&creds).await?;
            let resp = self.request(&creds, method, &url, query, body, accept).await?;
            return checked(resp, &creds).await;
        }
        checked(resp, &creds).await
    }

    /// GET /user with `creds`, which need not be the stored ones (sign-in).
    async fn fetch_user(&self, creds: &Creds) -> AppResult<Value> {
        let url = format!("{}/user", self.api);
        let resp = self
            .request(creds, Method::GET, &url, &[], None, "application/json")
            .await?;
        Ok(checked(resp, creds).await?.json().await?)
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

    /// Finish an OAuth sign-in on `listener`: `open_browser` gets the authorize
    /// URL, then the code from the callback is exchanged for tokens.
    async fn oauth_sign_in(
        &self,
        listener: tokio::net::TcpListener,
        open_browser: impl FnOnce(&str) -> AppResult<()>,
    ) -> AppResult<Account> {
        let consumer = self.consumer.clone().ok_or_else(|| AppError::Auth(NO_CONSUMER.into()))?;
        let state = oauth::random_state()?;
        let login = oauth::Login::new();
        let canceller = login.canceller();
        *self.login.lock().unwrap() = Some(canceller.clone());
        let code = match open_browser(&oauth::authorize_url(consumer.key, &state)) {
            Ok(()) => login.wait(listener, state, oauth::LOGIN_TIMEOUT).await,
            Err(e) => Err(e),
        };
        {
            let mut pending = self.login.lock().unwrap();
            if pending.as_ref().is_some_and(|c| c.same(&canceller)) {
                *pending = None;
            }
        }
        let tokens = oauth::exchange_code(&self.http, &self.token_url, &consumer, &code?).await?;
        let creds = Creds::Oauth {
            access_token: tokens.access_token,
            refresh_token: tokens.refresh_token,
            expires_at: tokens.expires_at,
        };
        let user = self.fetch_user(&creds).await?;
        self.save(Some(creds.clone()))?;
        Ok(Account::new(&creds, user))
    }
}

async fn checked(resp: reqwest::Response, creds: &Creds) -> AppResult<reqwest::Response> {
    if resp.status().is_success() {
        Ok(resp)
    } else {
        Err(error_from(resp, creds).await)
    }
}

async fn error_from(resp: reqwest::Response, creds: &Creds) -> AppError {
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
    let oauth = matches!(creds, Creds::Oauth { .. });
    match status.as_u16() {
        401 if oauth => AppError::Auth(format!(
            "Bitbucket rejected the sign-in (401). Connect again in Settings. {detail}"
        )),
        401 => AppError::Auth(format!(
            "Bitbucket rejected your credentials (401). Check the email and API token in Settings. {detail}"
        )),
        403 if oauth => AppError::Bitbucket(format!(
            "Permission denied (403): {detail}. The OAuth consumer may be missing a permission."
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
    /// "oauth" or "api_token".
    method: &'static str,
    /// Only known for API token sign-ins.
    email: Option<String>,
    user: Value,
}

impl Account {
    fn new(creds: &Creds, user: Value) -> Self {
        Self {
            method: creds.method(),
            email: match creds {
                Creds::ApiToken { email, .. } => Some(email.clone()),
                Creds::Oauth { .. } => None,
            },
            user,
        }
    }
}

#[tauri::command]
pub async fn bb_account(state: tauri::State<'_, BbState>) -> AppResult<Option<Account>> {
    let Some(creds) = state.load() else {
        return Ok(None);
    };
    let user = state.get_json("/user", &[]).await?;
    Ok(Some(Account::new(&creds, user)))
}

#[tauri::command]
pub async fn bb_sign_in(state: tauri::State<'_, BbState>, email: String, token: String) -> AppResult<Account> {
    let creds = Creds::ApiToken {
        email: email.trim().to_string(),
        token: token.trim().to_string(),
    };
    let user = state.fetch_user(&creds).await?;
    // An OAuth sign-in still waiting for the browser must not replace this later.
    state.cancel_login();
    state.save(Some(creds.clone()))?;
    Ok(Account::new(&creds, user))
}

/// Whether this build can offer "Connect to Bitbucket" (OAuth).
#[tauri::command]
pub fn bb_oauth_available(state: tauri::State<'_, BbState>) -> bool {
    state.consumer.is_some()
}

/// Sign in with OAuth: open bitbucket.org in the system browser and wait for
/// its redirect to the loopback callback. Starting again cancels a sign-in
/// that is still waiting.
#[tauri::command]
pub async fn bb_oauth_sign_in(app: tauri::AppHandle, state: tauri::State<'_, BbState>) -> AppResult<Account> {
    if state.consumer.is_none() {
        return Err(AppError::Auth(NO_CONSUMER.into()));
    }
    state.cancel_login();
    let listener = oauth::bind(oauth::port()).await?;
    let account = state
        .oauth_sign_in(listener, |url| {
            app.opener()
                .open_url(url, None::<&str>)
                .map_err(|e| AppError::Other(format!("Could not open your browser: {e}")))
        })
        .await;
    if account.is_ok()
        && let Some(window) = app.get_webview_window("main")
    {
        let _ = window.set_focus();
    }
    account
}

#[tauri::command]
pub fn bb_oauth_cancel(state: tauri::State<'_, BbState>) {
    state.cancel_login();
}

#[tauri::command]
pub async fn bb_sign_out(state: tauri::State<'_, BbState>) -> AppResult<()> {
    state.cancel_login();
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

#[cfg(test)]
mod tests {
    use super::test_server::{FakeServer, Request, TEST_BASIC_AUTH, test_consumer};
    use super::*;
    use std::sync::Arc;
    use tokio::io::{AsyncReadExt, AsyncWriteExt};

    fn oauth_creds(access: &str, expires_at: u64) -> Creds {
        Creds::Oauth {
            access_token: access.into(),
            refresh_token: "refresh-1".into(),
            expires_at,
        }
    }

    /// Credentials in memory only: tests never touch the real keychain.
    fn state_for(server: &FakeServer, creds: Option<Creds>) -> BbState {
        BbState::build(
            format!("{}/2.0", server.url),
            format!("{}/site/oauth2/access_token", server.url),
            Some(test_consumer()),
            false,
            Some(creds),
        )
    }

    /// Token endpoint that hands out access-2 (no new refresh token), and a
    /// /2.0/user that only accepts `valid` Authorization headers.
    async fn bitbucket(valid: &'static [&'static str]) -> FakeServer {
        FakeServer::start(move |req: &Request| match req.path.as_str() {
            "/site/oauth2/access_token" if req.body.contains("grant_type=refresh_token") => {
                (200, r#"{"access_token":"access-2","expires_in":7200}"#.into())
            }
            "/site/oauth2/access_token" => (
                200,
                r#"{"access_token":"access-1","refresh_token":"refresh-1","expires_in":7200}"#.into(),
            ),
            "/2.0/user" if valid.contains(&req.header("authorization").unwrap_or("")) => {
                (200, r#"{"uuid":"{u1}","display_name":"Test User"}"#.into())
            }
            "/2.0/user" => (401, r#"{"error":{"message":"Access token expired"}}"#.into()),
            _ => (404, "{}".into()),
        })
        .await
    }

    fn token_requests(server: &FakeServer) -> Vec<Request> {
        server
            .requests()
            .into_iter()
            .filter(|r| r.path == "/site/oauth2/access_token")
            .collect()
    }

    #[test]
    fn creds_parse_current_and_legacy_entries() {
        let legacy = Creds::parse(r#"{"email":"a@b.c","token":"t"}"#).unwrap();
        assert_eq!(
            legacy,
            Creds::ApiToken {
                email: "a@b.c".into(),
                token: "t".into()
            }
        );
        let oauth = oauth_creds("x", 42);
        let stored = serde_json::to_string(&oauth).unwrap();
        assert!(stored.contains(r#""kind":"oauth""#), "{stored}");
        assert_eq!(Creds::parse(&stored).unwrap(), oauth);
        assert_eq!(Creds::parse(&serde_json::to_string(&legacy).unwrap()).unwrap(), legacy);
        assert!(Creds::parse("not json").is_none());
    }

    #[test]
    fn git_credential_per_sign_in_method() {
        tauri::async_runtime::block_on(async {
            let server = bitbucket(&[]).await;
            let api = Creds::ApiToken {
                email: "a@b.c".into(),
                token: "tok".into(),
            };
            let state = state_for(&server, Some(api));
            assert_eq!(
                state.git_credential().await.unwrap(),
                Some(("x-bitbucket-api-token-auth".into(), "tok".into()))
            );

            // An OAuth token that is about to expire is refreshed for git first.
            let state = state_for(&server, Some(oauth_creds("access-1", oauth::now() + 60)));
            assert_eq!(
                state.git_credential().await.unwrap(),
                Some(("x-token-auth".into(), "access-2".into()))
            );
            assert_eq!(token_requests(&server).len(), 1);

            assert_eq!(state_for(&server, None).git_credential().await.unwrap(), None);
        });
    }

    #[test]
    fn expiring_token_is_refreshed_before_the_request() {
        tauri::async_runtime::block_on(async {
            let server = bitbucket(&["Bearer access-2"]).await;
            let state = state_for(&server, Some(oauth_creds("access-1", oauth::now() + 30)));
            let user = state.get_json("/user", &[]).await.unwrap();
            assert_eq!(user["display_name"], "Test User");

            let requests = server.requests();
            assert_eq!(requests.len(), 2, "one refresh, one API call");
            assert_eq!(requests[0].header("authorization"), Some(TEST_BASIC_AUTH));
            assert_eq!(requests[0].body, "grant_type=refresh_token&refresh_token=refresh-1");
            match state.load().unwrap() {
                Creds::Oauth {
                    access_token,
                    refresh_token,
                    expires_at,
                } => {
                    assert_eq!((access_token.as_str(), refresh_token.as_str()), ("access-2", "refresh-1"));
                    assert!(expires_at > oauth::now() + 3600);
                }
                other => panic!("unexpected {other:?}"),
            }
        });
    }

    #[test]
    fn unauthorized_triggers_one_refresh_and_retry() {
        tauri::async_runtime::block_on(async {
            let server = bitbucket(&["Bearer access-2"]).await;
            let state = state_for(&server, Some(oauth_creds("access-1", oauth::now() + 7200)));
            let user = state.get_json("/user", &[]).await.unwrap();
            assert_eq!(user["display_name"], "Test User");
            let paths: Vec<String> = server.requests().into_iter().map(|r| r.path).collect();
            assert_eq!(paths, ["/2.0/user", "/site/oauth2/access_token", "/2.0/user"]);

            // Still rejected after the refresh: an auth error, and no loop.
            let server = bitbucket(&[]).await;
            let state = state_for(&server, Some(oauth_creds("access-1", oauth::now() + 7200)));
            let err = state.get_json("/user", &[]).await.err().unwrap();
            assert!(matches!(&err, AppError::Auth(m) if m.contains("Connect again")), "{err}");
            assert_eq!(server.requests().len(), 3);
        });
    }

    #[test]
    fn concurrent_requests_share_one_refresh() {
        tauri::async_runtime::block_on(async {
            let server = bitbucket(&["Bearer access-2"]).await;
            let state = Arc::new(state_for(&server, Some(oauth_creds("access-1", 0))));
            let calls: Vec<_> = (0..4)
                .map(|_| {
                    let state = state.clone();
                    tokio::spawn(async move { state.get_json("/user", &[]).await })
                })
                .collect();
            for call in calls {
                call.await.unwrap().unwrap();
            }
            assert_eq!(token_requests(&server).len(), 1);
        });
    }

    #[test]
    fn api_token_sign_in_uses_basic_auth_and_never_refreshes() {
        tauri::async_runtime::block_on(async {
            // Basic base64("a@b.c:tok")
            let server = bitbucket(&["Basic YUBiLmM6dG9r"]).await;
            let creds = Creds::ApiToken {
                email: "a@b.c".into(),
                token: "tok".into(),
            };
            let state = state_for(&server, Some(creds));
            state.get_json("/user", &[]).await.unwrap();

            let state = state_for(
                &server,
                Some(Creds::ApiToken {
                    email: "a@b.c".into(),
                    token: "wrong".into(),
                }),
            );
            let err = state.get_json("/user", &[]).await.err().unwrap();
            assert!(err.to_string().contains("API token"), "{err}");
            assert!(token_requests(&server).is_empty());
        });
    }

    #[test]
    fn oauth_sign_in_end_to_end() {
        tauri::async_runtime::block_on(async {
            let server = bitbucket(&["Bearer access-1"]).await;
            let state = state_for(&server, None);
            let listener = oauth::bind(0).await.unwrap();
            let port = listener.local_addr().unwrap().port();

            // Plays the browser: the user approves, Bitbucket redirects back.
            let browser = |url: &str| {
                let parsed = reqwest::Url::parse(url).unwrap();
                assert_eq!(parsed.host_str(), Some("bitbucket.org"));
                let param = |k: &str| {
                    parsed
                        .query_pairs()
                        .find(|(name, _)| name == k)
                        .map(|(_, v)| v.into_owned())
                        .unwrap()
                };
                assert_eq!(param("client_id"), "test-key");
                assert_eq!(param("response_type"), "code");
                let state = param("state");
                tokio::spawn(async move {
                    let mut s = tokio::net::TcpStream::connect(("127.0.0.1", port)).await.unwrap();
                    let req = format!("GET /callback?code=the-code&state={state} HTTP/1.1\r\nHost: x\r\n\r\n");
                    s.write_all(req.as_bytes()).await.unwrap();
                    let mut page = String::new();
                    s.read_to_string(&mut page).await.unwrap();
                    assert!(page.contains("Connected to Bitbucket"));
                });
                Ok(())
            };

            let account = state.oauth_sign_in(listener, browser).await.unwrap();
            assert_eq!(account.method, "oauth");
            assert_eq!(account.email, None);
            assert_eq!(account.user["display_name"], "Test User");
            let exchange = &token_requests(&server)[0];
            assert_eq!(exchange.header("authorization"), Some(TEST_BASIC_AUTH));
            assert_eq!(exchange.body, "grant_type=authorization_code&code=the-code");
            assert_eq!(server.last().header("authorization"), Some("Bearer access-1"));
            assert!(matches!(state.load(), Some(Creds::Oauth { .. })));
            assert!(state.login.lock().unwrap().is_none());
        });
    }

    #[test]
    fn oauth_sign_in_can_be_cancelled() {
        tauri::async_runtime::block_on(async {
            let server = bitbucket(&[]).await;
            let state = Arc::new(state_for(&server, None));
            let listener = oauth::bind(0).await.unwrap();
            let pending = {
                let state = state.clone();
                tokio::spawn(async move { state.oauth_sign_in(listener, |_| Ok(())).await })
            };
            while state.login.lock().unwrap().is_none() {
                tokio::time::sleep(Duration::from_millis(5)).await;
            }
            state.cancel_login();
            assert!(matches!(pending.await.unwrap(), Err(AppError::Cancelled)));
            assert!(state.load().is_none());
            assert!(server.requests().is_empty());
        });
    }
}
