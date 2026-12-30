pub mod commands;
pub mod runner;

use serde::Serialize;

const FS: char = '\u{1f}'; // field separator
const RS: char = '\u{1e}'; // record separator

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct Commit {
    pub hash: String,
    pub parents: Vec<String>,
    pub author_name: String,
    pub author_email: String,
    pub author_time: i64,
    pub commit_time: i64,
    /// Full ref names decorating this commit, e.g. `HEAD -> refs/heads/main`, `tag: refs/tags/v1`.
    pub refs: Vec<String>,
    pub subject: String,
}

pub const LOG_FORMAT: &str = "%H%x1f%P%x1f%an%x1f%ae%x1f%at%x1f%ct%x1f%D%x1f%s%x1e";

pub fn parse_log(out: &str) -> Vec<Commit> {
    out.split(RS)
        .filter_map(|rec| {
            let rec = rec.trim_start_matches('\n');
            if rec.is_empty() {
                return None;
            }
            let f: Vec<&str> = rec.splitn(8, FS).collect();
            if f.len() < 8 {
                return None;
            }
            Some(Commit {
                hash: f[0].to_string(),
                parents: f[1].split_whitespace().map(String::from).collect(),
                author_name: f[2].to_string(),
                author_email: f[3].to_string(),
                author_time: f[4].parse().unwrap_or(0),
                commit_time: f[5].parse().unwrap_or(0),
                refs: if f[6].is_empty() {
                    vec![]
                } else {
                    f[6].split(", ").map(String::from).collect()
                },
                subject: f[7].to_string(),
            })
        })
        .collect()
}

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct FileChange {
    pub path: String,
    pub old_path: Option<String>,
    /// One of M A D R C T U ? (porcelain status letter)
    pub status: String,
}

#[derive(Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct Status {
    pub branch: Option<String>,
    pub detached: bool,
    pub oid: Option<String>,
    pub upstream: Option<String>,
    pub ahead: i64,
    pub behind: i64,
    pub stash_count: i64,
    pub staged: Vec<FileChange>,
    pub unstaged: Vec<FileChange>,
    pub conflicted: Vec<FileChange>,
    /// merge | rebase | cherry-pick | revert | bisect
    pub operation: Option<String>,
}

pub fn parse_status(out: &str) -> Status {
    let mut st = Status::default();
    let mut items = out.split('\0').peekable();
    while let Some(item) = items.next() {
        if item.is_empty() {
            continue;
        }
        if let Some(h) = item.strip_prefix("# ") {
            let (key, val) = h.split_once(' ').unwrap_or((h, ""));
            match key {
                "branch.oid" => st.oid = (val != "(initial)").then(|| val.to_string()),
                "branch.head" => {
                    if val == "(detached)" {
                        st.detached = true;
                    } else {
                        st.branch = Some(val.to_string());
                    }
                }
                "branch.upstream" => st.upstream = Some(val.to_string()),
                "branch.ab" => {
                    for part in val.split_whitespace() {
                        if let Some(a) = part.strip_prefix('+') {
                            st.ahead = a.parse().unwrap_or(0);
                        } else if let Some(b) = part.strip_prefix('-') {
                            st.behind = b.parse().unwrap_or(0);
                        }
                    }
                }
                "stash" => st.stash_count = val.parse().unwrap_or(0),
                _ => {}
            }
            continue;
        }
        let kind = &item[..1];
        match kind {
            "1" | "2" => {
                // 1 XY sub mH mI mW hH hI path
                // 2 XY sub mH mI mW hH hI Xscore path  (origPath follows as next NUL item)
                let n = if kind == "1" { 9 } else { 10 };
                let f: Vec<&str> = item.splitn(n, ' ').collect();
                if f.len() < n {
                    continue;
                }
                let xy: Vec<char> = f[1].chars().collect();
                let path = f[n - 1].to_string();
                let old_path = if kind == "2" {
                    items.next().map(String::from)
                } else {
                    None
                };
                if xy[0] != '.' {
                    st.staged.push(FileChange {
                        path: path.clone(),
                        old_path: old_path.clone(),
                        status: xy[0].to_string(),
                    });
                }
                if xy[1] != '.' {
                    st.unstaged.push(FileChange {
                        path,
                        old_path: None,
                        status: xy[1].to_string(),
                    });
                }
            }
            "u" => {
                let f: Vec<&str> = item.splitn(11, ' ').collect();
                if f.len() == 11 {
                    st.conflicted.push(FileChange {
                        path: f[10].to_string(),
                        old_path: None,
                        status: f[1].to_string(),
                    });
                }
            }
            "?" => st.unstaged.push(FileChange {
                path: item[2..].to_string(),
                old_path: None,
                status: "?".into(),
            }),
            _ => {}
        }
    }
    st
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Branch {
    pub name: String,
    pub full_name: String,
    pub sha: String,
    pub upstream: Option<String>,
    pub ahead: i64,
    pub behind: i64,
    pub gone: bool,
    pub is_head: bool,
    pub commit_time: i64,
    pub subject: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Tag {
    pub name: String,
    /// The commit the tag points at (peeled for annotated tags).
    pub sha: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Stash {
    pub name: String,
    pub sha: String,
    pub time: i64,
    pub message: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Remote {
    pub name: String,
    pub url: String,
}

#[derive(Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct Refs {
    pub local: Vec<Branch>,
    pub remote: Vec<Branch>,
    pub tags: Vec<Tag>,
    pub stashes: Vec<Stash>,
    pub remotes: Vec<Remote>,
}

pub const REF_FORMAT: &str = "%(refname)%1f%(objectname)%1f%(*objectname)%1f%(upstream:short)%1f%(upstream:track,nobracket)%1f%(HEAD)%1f%(committerdate:unix)%1f%(contents:subject)";

pub fn parse_refs(out: &str, refs: &mut Refs) {
    for line in out.lines() {
        let f: Vec<&str> = line.splitn(8, FS).collect();
        if f.len() < 8 {
            continue;
        }
        let full = f[0];
        if let Some(name) = full.strip_prefix("refs/tags/") {
            let sha = if f[2].is_empty() { f[1] } else { f[2] };
            refs.tags.push(Tag {
                name: name.to_string(),
                sha: sha.to_string(),
            });
            continue;
        }
        let (name, is_remote) = if let Some(n) = full.strip_prefix("refs/heads/") {
            (n, false)
        } else if let Some(n) = full.strip_prefix("refs/remotes/") {
            if n.ends_with("/HEAD") {
                continue;
            }
            (n, true)
        } else {
            continue;
        };
        let (mut ahead, mut behind, mut gone) = (0, 0, false);
        for part in f[4].split(", ") {
            if let Some(a) = part.strip_prefix("ahead ") {
                ahead = a.parse().unwrap_or(0);
            } else if let Some(b) = part.strip_prefix("behind ") {
                behind = b.parse().unwrap_or(0);
            } else if part == "gone" {
                gone = true;
            }
        }
        let b = Branch {
            name: name.to_string(),
            full_name: full.to_string(),
            sha: f[1].to_string(),
            upstream: (!f[3].is_empty()).then(|| f[3].to_string()),
            ahead,
            behind,
            gone,
            is_head: f[5] == "*",
            commit_time: f[6].parse().unwrap_or(0),
            subject: f[7].to_string(),
        };
        if is_remote {
            refs.remote.push(b);
        } else {
            refs.local.push(b);
        }
    }
}

/// Parse `--name-status -z` output.
pub fn parse_name_status(out: &str) -> Vec<FileChange> {
    let mut res = vec![];
    let mut it = out.split('\0').filter(|s| !s.is_empty());
    while let Some(code) = it.next() {
        let letter = code.chars().next().unwrap_or('M');
        if letter == 'R' || letter == 'C' {
            let old = it.next().unwrap_or_default().to_string();
            let new = it.next().unwrap_or_default().to_string();
            res.push(FileChange {
                path: new,
                old_path: Some(old),
                status: letter.to_string(),
            });
        } else {
            let path = it.next().unwrap_or_default().to_string();
            res.push(FileChange {
                path,
                old_path: None,
                status: letter.to_string(),
            });
        }
    }
    res
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NumStat {
    pub path: String,
    pub added: Option<i64>,
    pub deleted: Option<i64>,
}

/// Parse `--numstat -z` output. Binary files report `-` (None).
pub fn parse_numstat(out: &str) -> Vec<NumStat> {
    let mut res = vec![];
    let mut it = out.split('\0');
    while let Some(rec) = it.next() {
        if rec.is_empty() {
            continue;
        }
        let f: Vec<&str> = rec.splitn(3, '\t').collect();
        if f.len() < 3 {
            continue;
        }
        let path = if f[2].is_empty() {
            // rename: "a\td\t\0old\0new"
            let _old = it.next();
            it.next().unwrap_or_default().to_string()
        } else {
            f[2].to_string()
        };
        res.push(NumStat {
            path,
            added: f[0].parse().ok(),
            deleted: f[1].parse().ok(),
        });
    }
    res
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn status_parses_branch_and_entries() {
        let out = "# branch.oid abc\0# branch.head main\0# branch.upstream origin/main\0# branch.ab +2 -1\0# stash 3\x001 M. N... 100644 100644 100644 h1 h2 src/a.ts\x001 .M N... 100644 100644 100644 h1 h2 b with space.ts\x002 R. N... 100644 100644 100644 h1 h2 R100 new.ts\0old.ts\0? untracked.txt\0u UU N... 100644 100644 100644 100644 h1 h2 h3 conflict.rs\0";
        let st = parse_status(out);
        assert_eq!(st.branch.as_deref(), Some("main"));
        assert_eq!((st.ahead, st.behind, st.stash_count), (2, 1, 3));
        assert_eq!(st.staged.len(), 2);
        assert_eq!(st.staged[1].old_path.as_deref(), Some("old.ts"));
        assert_eq!(st.unstaged.len(), 2);
        assert_eq!(st.unstaged[0].path, "b with space.ts");
        assert_eq!(st.unstaged[1].status, "?");
        assert_eq!(st.conflicted[0].path, "conflict.rs");
    }

    #[test]
    fn log_parses_records() {
        let out = "h1\u{1f}p1 p2\u{1f}Ann\u{1f}a@x\u{1f}10\u{1f}11\u{1f}HEAD -> refs/heads/main, tag: refs/tags/v1\u{1f}Merge it\u{1e}\nh2\u{1f}\u{1f}Bob\u{1f}b@x\u{1f}5\u{1f}6\u{1f}\u{1f}root\u{1e}\n";
        let c = parse_log(out);
        assert_eq!(c.len(), 2);
        assert_eq!(c[0].parents, vec!["p1", "p2"]);
        assert_eq!(c[0].refs.len(), 2);
        assert!(c[1].parents.is_empty());
    }
}
