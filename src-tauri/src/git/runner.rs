//! Thin wrapper around the system `git` binary. Using the CLI (rather than
//! libgit2) means we inherit the user's config, hooks, credential helpers,
//! SSH setup and signing exactly as they work in the terminal.

use crate::error::{AppError, AppResult};
use std::io::{Read, Write};
use std::process::{Command, Stdio};

pub struct Output {
    pub stdout: String,
    pub stderr: String,
    pub code: i32,
}

/// Environment/config needed to authenticate HTTPS git operations against
/// bitbucket.org with the stored sign-in, without touching the user's
/// global git config.
#[derive(Default, Clone)]
pub struct Auth {
    /// (username, password): `x-token-auth` + an OAuth access token, or
    /// `x-bitbucket-api-token-auth` + an API token.
    pub credential: Option<(String, String)>,
}

impl Auth {
    fn apply(&self, cmd: &mut Command) {
        let Some((user, token)) = &self.credential else {
            return;
        };
        // A line break would let a value add attributes to git's credential answer.
        if [user, token].iter().any(|v| v.contains(['\n', '\r', '\0'])) {
            return;
        }
        // An empty helper resets the helper list for bitbucket.org only, then
        // our inline helper answers with the credential from the environment.
        cmd.args([
            "-c",
            "credential.https://bitbucket.org.helper=",
            "-c",
            "credential.https://bitbucket.org.helper=!f() { test \"$1\" = get && echo \"username=$GITTERMINAL_BB_USER\" && echo \"password=$GITTERMINAL_BB_TOKEN\"; }; f",
        ]);
        cmd.env("GITTERMINAL_BB_USER", user).env("GITTERMINAL_BB_TOKEN", token);
    }
}

pub fn command(repo: Option<&str>) -> Command {
    let mut cmd = Command::new("git");
    if let Some(r) = repo {
        cmd.current_dir(r);
    }
    cmd.env("GIT_TERMINAL_PROMPT", "0")
        .env("GIT_OPTIONAL_LOCKS", "0")
        .args([
            "-c",
            "core.quotepath=false",
            "-c",
            "color.ui=never",
            "-c",
            "core.pager=cat",
            "-c",
            "advice.detachedHead=false",
        ]);
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x0800_0000); // CREATE_NO_WINDOW
    }
    cmd
}

fn error_text(out: &Output) -> String {
    let msg = if out.stderr.trim().is_empty() {
        out.stdout.trim()
    } else {
        out.stderr.trim()
    };
    if msg.is_empty() {
        format!("git exited with code {}", out.code)
    } else {
        msg.to_string()
    }
}

/// Run git and return the raw output whatever the exit code.
pub fn run_raw(repo: Option<&str>, args: &[&str], stdin: Option<&[u8]>) -> AppResult<Output> {
    let mut cmd = command(repo);
    cmd.args(args)
        .stdin(if stdin.is_some() { Stdio::piped() } else { Stdio::null() })
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    let mut child = cmd.spawn().map_err(|e| {
        if e.kind() == std::io::ErrorKind::NotFound {
            AppError::Git("git was not found on your PATH. Install git and restart.".into())
        } else {
            AppError::Io(e)
        }
    })?;
    if let Some(input) = stdin {
        let mut pipe = child.stdin.take().expect("stdin piped");
        let input = input.to_vec();
        // Write on a separate thread so a large patch can't deadlock against a full stdout pipe.
        std::thread::spawn(move || {
            let _ = pipe.write_all(&input);
        });
    }
    let out = child.wait_with_output()?;
    Ok(Output {
        stdout: String::from_utf8_lossy(&out.stdout).into_owned(),
        stderr: String::from_utf8_lossy(&out.stderr).into_owned(),
        code: out.status.code().unwrap_or(-1),
    })
}

/// Run git; non-zero exit is an error carrying git's message.
pub fn run(repo: &str, args: &[&str]) -> AppResult<String> {
    let out = run_raw(Some(repo), args, None)?;
    if out.code != 0 {
        return Err(AppError::Git(error_text(&out)));
    }
    Ok(out.stdout)
}

pub fn run_stdin(repo: &str, args: &[&str], input: &[u8]) -> AppResult<String> {
    let out = run_raw(Some(repo), args, Some(input))?;
    if out.code != 0 {
        return Err(AppError::Git(error_text(&out)));
    }
    Ok(out.stdout)
}

/// Run a long network operation (clone/fetch/pull/push), calling `on_progress`
/// for every progress line git writes to stderr (git separates updates with \r).
pub fn run_streaming(
    repo: Option<&str>,
    args: &[String],
    auth: &Auth,
    mut on_progress: impl FnMut(&str),
) -> AppResult<String> {
    let mut cmd = command(repo);
    auth.apply(&mut cmd);
    cmd.args(args)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    let mut child = cmd.spawn()?;

    let mut stdout = child.stdout.take().expect("stdout piped");
    let stdout_thread = std::thread::spawn(move || {
        let mut s = String::new();
        let _ = stdout.read_to_string(&mut s);
        s
    });

    let mut stderr = child.stderr.take().expect("stderr piped");
    let mut all_err = String::new();
    let mut line = Vec::<u8>::new();
    let mut buf = [0u8; 4096];
    loop {
        let n = stderr.read(&mut buf)?;
        if n == 0 {
            break;
        }
        for &b in &buf[..n] {
            if b == b'\r' || b == b'\n' {
                if !line.is_empty() {
                    let text = String::from_utf8_lossy(&line).into_owned();
                    on_progress(&text);
                    all_err.push_str(&text);
                    all_err.push('\n');
                    line.clear();
                }
            } else {
                line.push(b);
            }
        }
    }
    if !line.is_empty() {
        let text = String::from_utf8_lossy(&line).into_owned();
        on_progress(&text);
        all_err.push_str(&text);
    }

    let status = child.wait()?;
    let stdout = stdout_thread.join().unwrap_or_default();
    let out = Output {
        stdout,
        stderr: all_err,
        code: status.code().unwrap_or(-1),
    };
    if out.code != 0 {
        // Progress noise ("Counting objects...") is useless in an error; keep the real lines.
        let meaningful: Vec<&str> = out
            .stderr
            .lines()
            .filter(|l| {
                !(l.starts_with("remote: Counting")
                    || l.starts_with("remote: Compressing")
                    || l.starts_with("Receiving objects")
                    || l.starts_with("Resolving deltas")
                    || l.starts_with("Enumerating objects")
                    || l.starts_with("Counting objects")
                    || l.starts_with("Compressing objects")
                    || l.starts_with("Writing objects"))
            })
            .collect();
        let msg = if meaningful.is_empty() {
            error_text(&out)
        } else {
            meaningful.join("\n")
        };
        return Err(AppError::Git(msg));
    }
    Ok(format!("{}{}", out.stdout, out.stderr))
}

#[cfg(test)]
mod tests {
    use super::*;

    /// `git credential fill` for `host` with only our helper configured: the
    /// user's own global and system git config are kept out of the test.
    fn credential_fill(auth: &Auth, host: &str) -> Output {
        let mut cmd = command(None);
        auth.apply(&mut cmd);
        let no_config = std::env::temp_dir().join("gitterminal-test-no-such-gitconfig");
        cmd.env("GIT_CONFIG_GLOBAL", &no_config)
            .env("GIT_CONFIG_NOSYSTEM", "1")
            .env_remove("GIT_ASKPASS")
            .env_remove("SSH_ASKPASS")
            .args(["credential", "fill"])
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());
        let mut child = cmd.spawn().unwrap();
        let input = format!("protocol=https\nhost={host}\npath=ws/repo.git\n\n");
        child.stdin.take().unwrap().write_all(input.as_bytes()).unwrap();
        let out = child.wait_with_output().unwrap();
        Output {
            stdout: String::from_utf8_lossy(&out.stdout).into_owned(),
            stderr: String::from_utf8_lossy(&out.stderr).into_owned(),
            code: out.status.code().unwrap_or(-1),
        }
    }

    fn auth(user: &str, token: &str) -> Auth {
        Auth {
            credential: Some((user.into(), token.into())),
        }
    }

    #[test]
    fn credential_helper_answers_for_both_sign_in_methods() {
        for (user, token) in [("x-token-auth", "oauth-access"), ("x-bitbucket-api-token-auth", "ATATT-api")] {
            let out = credential_fill(&auth(user, token), "bitbucket.org");
            assert_eq!(out.code, 0, "{}", out.stderr);
            assert!(out.stdout.contains(&format!("username={user}\n")), "{}", out.stdout);
            assert!(out.stdout.contains(&format!("password={token}\n")), "{}", out.stdout);
        }
    }

    #[test]
    fn credential_helper_is_scoped_to_bitbucket() {
        let out = credential_fill(&auth("x-token-auth", "oauth-access"), "example.com");
        assert_ne!(out.code, 0);
        assert!(!out.stdout.contains("oauth-access"));
    }

    #[test]
    fn credential_with_line_breaks_is_not_passed_to_git() {
        let mut cmd = command(None);
        auth("x-token-auth", "tok\nhost=evil.example").apply(&mut cmd);
        assert!(!cmd.get_envs().any(|(k, _)| k == "GITTERMINAL_BB_TOKEN"));
    }
}
