//! GUI apps on macOS start with a minimal PATH (/usr/bin:/bin:/usr/sbin:/sbin),
//! so Homebrew's git and the tools that git hooks need (node, husky, ...) are
//! missing. We ask the user's login shell for its PATH once at startup.

#[cfg(unix)]
pub fn fix_path_env() {
    use std::io::Read;
    use std::process::{Command, Stdio};
    use std::time::{Duration, Instant};

    const MARK: &str = "__GITTERMINAL_PATH__";
    let shell = std::env::var("SHELL").unwrap_or_else(|_| "/bin/zsh".into());
    let script = format!("printf '{MARK}%s{MARK}' \"$PATH\"");

    let child = Command::new(&shell)
        .args(["-ilc", &script])
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn();

    let mut resolved: Option<String> = None;
    if let Ok(mut child) = child {
        // Interactive rc files can hang (prompts, tmux auto-attach...). Give up after 3s.
        let deadline = Instant::now() + Duration::from_secs(3);
        loop {
            match child.try_wait() {
                Ok(Some(_)) => break,
                Ok(None) if Instant::now() < deadline => std::thread::sleep(Duration::from_millis(25)),
                _ => {
                    let _ = child.kill();
                    break;
                }
            }
        }
        let mut out = String::new();
        if let Some(mut stdout) = child.stdout.take() {
            let _ = stdout.read_to_string(&mut out);
        }
        let parts: Vec<&str> = out.split(MARK).collect();
        if parts.len() >= 3 && !parts[1].trim().is_empty() {
            resolved = Some(parts[1].trim().to_string());
        }
    }

    let current = std::env::var("PATH").unwrap_or_default();
    let mut path = resolved.unwrap_or(current);
    for extra in ["/opt/homebrew/bin", "/usr/local/bin", "/usr/bin", "/bin"] {
        if !path.split(':').any(|p| p == extra) {
            path.push(':');
            path.push_str(extra);
        }
    }
    // SAFETY: called once at the very start of `run()`, before Tauri spawns any threads.
    unsafe { std::env::set_var("PATH", path) };
}

#[cfg(not(unix))]
pub fn fix_path_env() {}
