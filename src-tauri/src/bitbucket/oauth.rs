//! OAuth 2.0 "Connect to Bitbucket": the authorization code grant with a
//! loopback redirect.
//!
//! Bind 127.0.0.1:<port>, open bitbucket.org's authorize page in the system
//! browser with a random `state`, wait for the browser to come back to
//! `http://127.0.0.1:<port>/callback?code=…&state=…`, then exchange the code
//! for an access token (valid for 2 hours) and a refresh token. Bitbucket Cloud
//! doesn't document PKCE, so the token endpoint authenticates the consumer with
//! its key and secret (HTTP Basic), for the code exchange and every refresh.
//!
//! The key and secret are injected at build time (`GITTERMINAL_BB_OAUTH_KEY`,
//! `GITTERMINAL_BB_OAUTH_SECRET`) and never live in this public repository.
//! A build without them doesn't offer OAuth; the API token sign-in remains.

use crate::error::{AppError, AppResult};
use serde::Deserialize;
use serde_json::Value;
use std::fmt::Write as _;
use std::net::Ipv4Addr;
use std::time::{Duration, SystemTime, UNIX_EPOCH};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::{TcpListener, TcpStream};
use tokio::sync::mpsc;

const AUTHORIZE_URL: &str = "https://bitbucket.org/site/oauth2/authorize";
pub const TOKEN_URL: &str = "https://bitbucket.org/site/oauth2/access_token";
const CALLBACK_PATH: &str = "/callback";
const DEFAULT_PORT: u16 = 47613;
/// Refresh an access token this long before it expires. Bitbucket's last two
/// hours; the margin also covers a long clone or push that starts just before.
const REFRESH_MARGIN_SECS: u64 = 10 * 60;
/// How long a sign-in waits for the user to approve in the browser.
pub const LOGIN_TIMEOUT: Duration = Duration::from_secs(5 * 60);
/// A connection to the loopback listener must send its request head in time.
const REQUEST_TIMEOUT: Duration = Duration::from_secs(10);
const MAX_REQUEST_BYTES: usize = 16 * 1024;

/// The OAuth consumer registered in a Bitbucket workspace.
#[derive(Clone)]
pub struct Consumer {
    pub key: &'static str,
    pub secret: &'static str,
}

impl Consumer {
    /// The consumer compiled into this build, if any.
    pub fn from_build() -> Option<Self> {
        let key = option_env!("GITTERMINAL_BB_OAUTH_KEY")?.trim();
        let secret = option_env!("GITTERMINAL_BB_OAUTH_SECRET")?.trim();
        (!key.is_empty() && !secret.is_empty()).then_some(Self { key, secret })
    }
}

/// Loopback port for the callback. It must match the consumer's callback URL.
pub fn port() -> u16 {
    option_env!("GITTERMINAL_BB_OAUTH_PORT")
        .and_then(|p| p.trim().parse().ok())
        .unwrap_or(DEFAULT_PORT)
}

fn callback_url(port: u16) -> String {
    format!("http://127.0.0.1:{port}{CALLBACK_PATH}")
}

/// No `redirect_uri`: Bitbucket sends the browser to the consumer's registered
/// callback URL, which is what the token exchange expects too.
pub fn authorize_url(client_id: &str, state: &str) -> String {
    format!(
        "{AUTHORIZE_URL}?client_id={}&response_type=code&state={}",
        urlencoding::encode(client_id),
        urlencoding::encode(state)
    )
}

/// 256 random bits as hex: the `state` that ties the callback to this sign-in.
pub fn random_state() -> AppResult<String> {
    let mut buf = [0u8; 32];
    getrandom::fill(&mut buf).map_err(|e| AppError::Other(format!("No secure random source: {e}")))?;
    let mut hex = String::with_capacity(64);
    for b in buf {
        let _ = write!(hex, "{b:02x}");
    }
    Ok(hex)
}

pub fn now() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0)
}

/// Whether an access token expiring at `expires_at` should be refreshed now.
pub fn needs_refresh(expires_at: u64, now: u64) -> bool {
    now + REFRESH_MARGIN_SECS >= expires_at
}

// ---------------------------------------------------------------- loopback callback

/// Bind the loopback listener. A sign-in that was just cancelled may still be
/// letting go of the port, so retry briefly before reporting it as taken.
pub async fn bind(port: u16) -> AppResult<TcpListener> {
    let mut tries = 0;
    loop {
        match TcpListener::bind((Ipv4Addr::LOCALHOST, port)).await {
            Ok(listener) => return Ok(listener),
            Err(e) if e.kind() == std::io::ErrorKind::AddrInUse && tries < 20 => {
                tries += 1;
                tokio::time::sleep(Duration::from_millis(100)).await;
            }
            Err(e) if e.kind() == std::io::ErrorKind::AddrInUse => {
                return Err(AppError::Auth(format!(
                    "Port {port} on 127.0.0.1 is in use, so the browser can't hand the sign-in back to Gitterminal. \
                     Quit whatever is using it and try again."
                )));
            }
            Err(e) => return Err(e.into()),
        }
    }
}

type Outcome = AppResult<String>;

/// A sign-in waiting for the browser. Its [`Canceller`] ends the wait early.
pub struct Login {
    tx: mpsc::Sender<Outcome>,
    rx: mpsc::Receiver<Outcome>,
}

#[derive(Clone)]
pub struct Canceller(mpsc::Sender<Outcome>);

impl Canceller {
    pub fn cancel(&self) {
        let _ = self.0.try_send(Err(AppError::Cancelled));
    }

    pub fn same(&self, other: &Canceller) -> bool {
        self.0.same_channel(&other.0)
    }
}

/// Aborts the task when dropped, so a cancelled sign-in frees the port.
struct AbortOnDrop(tokio::task::JoinHandle<()>);

impl Drop for AbortOnDrop {
    fn drop(&mut self) {
        self.0.abort();
    }
}

impl Login {
    pub fn new() -> Self {
        let (tx, rx) = mpsc::channel(1);
        Self { tx, rx }
    }

    pub fn canceller(&self) -> Canceller {
        Canceller(self.tx.clone())
    }

    /// Serve `listener` until the browser brings back the authorization code
    /// for `expected_state`, the sign-in is cancelled, or `timeout` passes.
    /// Each connection is served on its own task, so a browser's idle
    /// speculative connection can't hold up the real callback.
    pub async fn wait(self, listener: TcpListener, expected_state: String, timeout: Duration) -> AppResult<String> {
        let Login { tx, mut rx } = self;
        let port = listener.local_addr().map(|a| a.port()).unwrap_or_default();
        let acceptor = AbortOnDrop(tokio::spawn(async move {
            loop {
                match listener.accept().await {
                    Ok((stream, _)) => {
                        let tx = tx.clone();
                        let state = expected_state.clone();
                        tokio::spawn(async move {
                            if let Some(outcome) = serve(stream, &state).await {
                                let _ = tx.try_send(outcome);
                            }
                        });
                    }
                    Err(_) => tokio::time::sleep(Duration::from_millis(50)).await,
                }
            }
        }));
        let outcome = tokio::time::timeout(timeout, rx.recv()).await;
        drop(acceptor);
        match outcome {
            Ok(Some(result)) => result,
            Ok(None) => Err(AppError::Cancelled),
            Err(_) => Err(AppError::Auth(format!(
                "Timed out waiting for the Bitbucket sign-in in your browser. \
                 Check that the OAuth consumer's callback URL is {}.",
                callback_url(port)
            ))),
        }
    }
}

#[derive(Debug, PartialEq)]
enum Callback {
    /// Not a request for the callback (a favicon, a probe): 404.
    Other,
    /// The callback, but carrying another sign-in's `state` (or a forged one).
    ForeignState,
    Code(String),
    Denied(String),
}

/// Classify a request by its request line, e.g. `GET /callback?code=…&state=… HTTP/1.1`.
fn classify(request_line: &str, expected_state: &str) -> Callback {
    let mut parts = request_line.split_whitespace();
    let (Some("GET"), Some(target)) = (parts.next(), parts.next()) else {
        return Callback::Other;
    };
    if !target.starts_with('/') {
        return Callback::Other;
    }
    let Ok(url) = reqwest::Url::parse(&format!("http://127.0.0.1{target}")) else {
        return Callback::Other;
    };
    if url.path() != CALLBACK_PATH {
        return Callback::Other;
    }
    let param = |name: &str| {
        url.query_pairs()
            .find(|(k, _)| k == name)
            .map(|(_, v)| v.into_owned())
    };
    let state = param("state");
    let error = param("error");
    // An error redirect without a state still ends the wait, so the user isn't
    // left looking at a spinner; the worst a forged one can do is the same.
    if state.as_deref() != Some(expected_state) && !(state.is_none() && error.is_some()) {
        return Callback::ForeignState;
    }
    if error.is_none()
        && let Some(code) = param("code").filter(|c| !c.is_empty())
    {
        return Callback::Code(code);
    }
    let error = error.unwrap_or_else(|| "no authorization code".into());
    Callback::Denied(match param("error_description") {
        Some(d) if !d.is_empty() => format!("{error}: {d}"),
        _ => error,
    })
}

/// Read the request head (all of it, so closing the socket doesn't reset the
/// connection before the browser reads our page) and return its first line.
async fn read_request_line(stream: &mut TcpStream) -> std::io::Result<String> {
    let mut buf = Vec::new();
    let mut chunk = [0u8; 2048];
    loop {
        let n = stream.read(&mut chunk).await?;
        if n == 0 {
            break;
        }
        buf.extend_from_slice(&chunk[..n]);
        if buf.windows(4).any(|w| w == b"\r\n\r\n") || buf.len() >= MAX_REQUEST_BYTES {
            break;
        }
    }
    Ok(String::from_utf8_lossy(&buf).lines().next().unwrap_or("").to_string())
}

async fn respond(stream: &mut TcpStream, status: &str, body: &str) {
    let response = format!(
        "HTTP/1.1 {status}\r\nContent-Type: text/html; charset=utf-8\r\nContent-Length: {}\r\n\
         Cache-Control: no-store\r\nReferrer-Policy: no-referrer\r\nConnection: close\r\n\r\n{body}",
        body.len()
    );
    let _ = stream.write_all(response.as_bytes()).await;
    let _ = stream.shutdown().await;
}

fn escape_html(s: &str) -> String {
    s.replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
        .replace('"', "&quot;")
}

fn page(title: &str, message: &str) -> String {
    format!(
        "<!doctype html><html><head><meta charset=\"utf-8\"><title>Gitterminal</title><style>\
         body{{margin:0;height:100vh;display:grid;place-items:center;background:#15171c;color:#e6e7ea;\
         font:15px -apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif}}\
         main{{max-width:440px;padding:24px;text-align:center}}h1{{font-size:18px}}p{{color:#9da3ae;line-height:1.5}}\
         </style></head><body><main><h1>{}</h1><p>{}</p></main></body></html>",
        escape_html(title),
        escape_html(message)
    )
}

/// Answer one connection. Returns the outcome when it settles the sign-in.
async fn serve(mut stream: TcpStream, expected_state: &str) -> Option<Outcome> {
    let line = tokio::time::timeout(REQUEST_TIMEOUT, read_request_line(&mut stream))
        .await
        .ok()?
        .ok()?;
    match classify(&line, expected_state) {
        Callback::Other => {
            respond(&mut stream, "404 Not Found", &page("Not found", "")).await;
            None
        }
        Callback::ForeignState => {
            let body = page(
                "This sign-in link has expired",
                "It doesn't belong to the sign-in Gitterminal is waiting for. Start again from Settings → Bitbucket.",
            );
            respond(&mut stream, "400 Bad Request", &body).await;
            None
        }
        Callback::Code(code) => {
            let body = page("Connected to Bitbucket", "You can close this tab and return to Gitterminal.");
            respond(&mut stream, "200 OK", &body).await;
            Some(Ok(code))
        }
        Callback::Denied(reason) => {
            respond(&mut stream, "200 OK", &page("Bitbucket sign-in was not completed", &reason)).await;
            Some(Err(AppError::Auth(format!("Bitbucket sign-in was not completed ({reason})."))))
        }
    }
}

// ---------------------------------------------------------------- token endpoint

pub struct Tokens {
    pub access_token: String,
    pub refresh_token: String,
    /// Unix seconds.
    pub expires_at: u64,
}

#[derive(Deserialize)]
struct TokenResponse {
    access_token: String,
    #[serde(default)]
    refresh_token: Option<String>,
    #[serde(default)]
    expires_in: Option<u64>,
}

pub async fn exchange_code(http: &reqwest::Client, token_url: &str, consumer: &Consumer, code: &str) -> AppResult<Tokens> {
    let form = [("grant_type", "authorization_code"), ("code", code)];
    token_request(http, token_url, consumer, &form, None).await
}

pub async fn refresh(
    http: &reqwest::Client,
    token_url: &str,
    consumer: &Consumer,
    refresh_token: &str,
) -> AppResult<Tokens> {
    let form = [("grant_type", "refresh_token"), ("refresh_token", refresh_token)];
    token_request(http, token_url, consumer, &form, Some(refresh_token)).await
}

async fn token_request(
    http: &reqwest::Client,
    token_url: &str,
    consumer: &Consumer,
    form: &[(&str, &str)],
    previous_refresh_token: Option<&str>,
) -> AppResult<Tokens> {
    let resp = http
        .post(token_url)
        .basic_auth(consumer.key, Some(consumer.secret))
        .header("Accept", "application/json")
        .form(form)
        .send()
        .await?;
    let status = resp.status();
    let text = resp.text().await?;
    if !status.is_success() {
        return Err(AppError::Auth(format!(
            "Bitbucket refused the sign-in ({}): {}",
            status.as_u16(),
            token_error(&text)
        )));
    }
    let t: TokenResponse = serde_json::from_str(&text)
        .map_err(|_| AppError::Auth("Bitbucket's token response was not understood.".into()))?;
    // A refresh may or may not rotate the refresh token: keep the old one if not.
    let refresh_token = t
        .refresh_token
        .filter(|r| !r.is_empty())
        .or_else(|| previous_refresh_token.map(str::to_owned))
        .ok_or_else(|| AppError::Auth("Bitbucket did not return a refresh token.".into()))?;
    Ok(Tokens {
        access_token: t.access_token,
        refresh_token,
        expires_at: now() + t.expires_in.unwrap_or(3600),
    })
}

/// `{"error": "invalid_grant", "error_description": "…"}` → readable text.
fn token_error(text: &str) -> String {
    serde_json::from_str::<Value>(text)
        .ok()
        .and_then(|v| {
            let error = v["error"].as_str()?;
            Some(match v["error_description"].as_str() {
                Some(d) if !d.is_empty() => format!("{error}: {d}"),
                _ => error.to_string(),
            })
        })
        .unwrap_or_else(|| text.chars().take(200).collect())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::bitbucket::test_server::{FakeServer, TEST_BASIC_AUTH, test_consumer};

    const STATE: &str = "s3cr3t";

    #[test]
    fn classify_accepts_only_our_callback() {
        let line = |target: &str| format!("GET {target} HTTP/1.1");
        assert_eq!(
            classify(&line("/callback?code=abc%2F1&state=s3cr3t"), STATE),
            Callback::Code("abc/1".into())
        );
        assert_eq!(classify(&line("/callback?code=abc&state=other"), STATE), Callback::ForeignState);
        assert_eq!(classify(&line("/callback?code=abc"), STATE), Callback::ForeignState);
        assert_eq!(classify(&line("/favicon.ico"), STATE), Callback::Other);
        assert_eq!(classify(&line("/callback/x?code=abc&state=s3cr3t"), STATE), Callback::Other);
        assert_eq!(classify(&line("//evil.example/callback?state=s3cr3t&code=a"), STATE), Callback::Other);
        assert_eq!(classify("POST /callback?code=abc&state=s3cr3t HTTP/1.1", STATE), Callback::Other);
        assert_eq!(classify("", STATE), Callback::Other);
        assert_eq!(
            classify(&line("/callback?error=access_denied&error_description=User+denied&state=s3cr3t"), STATE),
            Callback::Denied("access_denied: User denied".into())
        );
        // An error without any state still ends the wait; one for another sign-in doesn't.
        assert_eq!(
            classify(&line("/callback?error=access_denied"), STATE),
            Callback::Denied("access_denied".into())
        );
        assert_eq!(classify(&line("/callback?error=access_denied&state=x"), STATE), Callback::ForeignState);
        assert_eq!(
            classify(&line("/callback?state=s3cr3t"), STATE),
            Callback::Denied("no authorization code".into())
        );
    }

    #[test]
    fn authorize_url_and_state() {
        let url = authorize_url("key with space", "abc");
        assert_eq!(
            url,
            "https://bitbucket.org/site/oauth2/authorize?client_id=key%20with%20space&response_type=code&state=abc"
        );
        let (a, b) = (random_state().unwrap(), random_state().unwrap());
        assert_eq!(a.len(), 64);
        assert!(a.chars().all(|c| c.is_ascii_hexdigit()));
        assert_ne!(a, b);
    }

    #[test]
    fn refresh_ahead_of_expiry() {
        assert!(!needs_refresh(10_000, 10_000 - REFRESH_MARGIN_SECS - 1));
        assert!(needs_refresh(10_000, 10_000 - REFRESH_MARGIN_SECS));
        assert!(needs_refresh(10_000, 20_000));
    }

    #[test]
    fn page_escapes_messages() {
        assert!(page("t", "<script>").contains("&lt;script&gt;"));
    }

    async fn get(port: u16, target: &str) -> String {
        let mut s = TcpStream::connect((Ipv4Addr::LOCALHOST, port)).await.unwrap();
        let req = format!("GET {target} HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\n\r\n");
        s.write_all(req.as_bytes()).await.unwrap();
        let mut out = String::new();
        s.read_to_string(&mut out).await.unwrap();
        out
    }

    #[test]
    fn loopback_returns_the_code_for_our_state_only() {
        tauri::async_runtime::block_on(async {
            let listener = bind(0).await.unwrap();
            let port = listener.local_addr().unwrap().port();
            let waiting = tokio::spawn(Login::new().wait(listener, STATE.into(), Duration::from_secs(10)));

            // A connection that never sends anything must not block the others.
            let _idle = TcpStream::connect((Ipv4Addr::LOCALHOST, port)).await.unwrap();
            assert!(get(port, "/favicon.ico").await.starts_with("HTTP/1.1 404"));
            assert!(get(port, "/callback?code=forged&state=nope").await.starts_with("HTTP/1.1 400"));
            let ok = get(port, "/callback?code=the-code&state=s3cr3t").await;
            assert!(ok.starts_with("HTTP/1.1 200"), "{ok}");
            assert!(ok.contains("Connected to Bitbucket"));

            assert_eq!(waiting.await.unwrap().unwrap(), "the-code");
            // The listener is released once the sign-in ends.
            bind(port).await.unwrap();
        });
    }

    #[test]
    fn loopback_cancel_and_timeout() {
        tauri::async_runtime::block_on(async {
            let listener = bind(0).await.unwrap();
            let port = listener.local_addr().unwrap().port();
            let login = Login::new();
            let canceller = login.canceller();
            let waiting = tokio::spawn(login.wait(listener, STATE.into(), Duration::from_secs(10)));
            canceller.cancel();
            assert!(matches!(waiting.await.unwrap(), Err(AppError::Cancelled)));
            let listener = bind(port).await.unwrap();

            let err = Login::new()
                .wait(listener, STATE.into(), Duration::from_millis(50))
                .await
                .err()
                .unwrap();
            assert!(err.to_string().contains(&format!("http://127.0.0.1:{port}/callback")), "{err}");
        });
    }

    #[test]
    fn token_requests_authenticate_the_consumer() {
        tauri::async_runtime::block_on(async {
            let server = FakeServer::start(|req| {
                if req.body.contains("code=bad") {
                    (400, r#"{"error":"invalid_grant","error_description":"Code expired"}"#.into())
                } else if req.body.contains("grant_type=refresh_token") {
                    (200, r#"{"access_token":"a2","expires_in":7200,"token_type":"bearer"}"#.into())
                } else {
                    (200, r#"{"access_token":"a1","refresh_token":"r1","expires_in":7200}"#.into())
                }
            })
            .await;
            let http = reqwest::Client::new();
            let consumer = test_consumer();
            let url = format!("{}/token", server.url);

            let t = exchange_code(&http, &url, &consumer, "c0de").await.unwrap();
            assert_eq!((t.access_token.as_str(), t.refresh_token.as_str()), ("a1", "r1"));
            assert!(t.expires_at >= now() + 7100);
            let req = server.last();
            assert_eq!(req.method, "POST");
            assert_eq!(req.header("authorization"), Some(TEST_BASIC_AUTH));
            assert_eq!(req.body, "grant_type=authorization_code&code=c0de");

            // No refresh token in the answer: the old one stays valid.
            let t = refresh(&http, &url, &consumer, "r1").await.unwrap();
            assert_eq!((t.access_token.as_str(), t.refresh_token.as_str()), ("a2", "r1"));
            assert_eq!(server.last().body, "grant_type=refresh_token&refresh_token=r1");

            let err = exchange_code(&http, &url, &consumer, "bad").await.err().unwrap();
            assert!(matches!(&err, AppError::Auth(m) if m.contains("invalid_grant: Code expired")), "{err}");
        });
    }
}
