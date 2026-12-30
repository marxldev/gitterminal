import { Copy } from "lucide-react";
import { basename, dirname, fullDate, shortSha } from "../lib/format";
import { useApp } from "../store";
import { useCommitDetail } from "../hooks/queries";
import { Avatar, FileStatus } from "./common";
import { Empty, Spinner } from "./ui";
import { writeText } from "./clipboard";

export function CommitPanel({ sha }: { sha: string }) {
  const repo = useApp((s) => s.active)!;
  const select = useApp((s) => s.select);
  const diff = useApp((s) => s.diff);
  const showDiff = useApp((s) => s.showDiff);
  const { data: c, isLoading, error } = useCommitDetail(repo, sha);

  if (isLoading)
    return (
      <Empty title="Loading commit…">
        <Spinner />
      </Empty>
    );
  if (error || !c) return <Empty title="Could not load commit">{String((error as Error)?.message ?? "")}</Empty>;

  const [subject, ...rest] = c.message.split("\n");
  const body = rest.join("\n").trim();
  const stats = new Map(c.stats.map((s) => [s.path, s]));
  const totalAdd = c.stats.reduce((n, s) => n + (s.added ?? 0), 0);
  const totalDel = c.stats.reduce((n, s) => n + (s.deleted ?? 0), 0);
  const sameCommitter = c.committerEmail === c.authorEmail;

  return (
    <div className="col" style={{ flex: 1 }}>
      <div className="panel-scroll">
        <div className="commit-detail">
          <div className="subject selectable">{subject}</div>
          {body && <pre className="body selectable">{body}</pre>}
          <div className="meta-grid">
            <span className="k">Author</span>
            <span className="row">
              <Avatar name={c.authorName} size={16} />
              <span className="ellipsis selectable" title={c.authorEmail}>
                {c.authorName}
              </span>
            </span>
            <span className="k">Date</span>
            <span>{fullDate(c.authorTime)}</span>
            {!sameCommitter && (
              <>
                <span className="k">Committer</span>
                <span className="ellipsis">
                  {c.committerName} · {fullDate(c.commitTime)}
                </span>
              </>
            )}
            <span className="k">SHA</span>
            <span className="row">
              <span className="mono selectable">{shortSha(c.hash)}</span>
              <button className="icon-btn" title="Copy full SHA" onClick={() => writeText(c.hash)}>
                <Copy size={12} />
              </button>
            </span>
            {c.parents.length > 0 && (
              <>
                <span className="k">{c.parents.length > 1 ? "Parents" : "Parent"}</span>
                <span className="row">
                  {c.parents.map((p) => (
                    <span key={p} className="sha-link" onClick={() => select(p)}>
                      {shortSha(p)}
                    </span>
                  ))}
                </span>
              </>
            )}
          </div>
        </div>
        <div className="file-group-header">
          {c.files.length} file{c.files.length === 1 ? "" : "s"} changed
          <span className="stat mono" style={{ marginLeft: "auto", fontWeight: 500 }}>
            <span className="plus">+{totalAdd}</span>
            <span className="minus">−{totalDel}</span>
          </span>
        </div>
        {c.files.map((f) => {
          const st = stats.get(f.path);
          const active = diff?.kind === "commit" && diff.sha === c.hash && diff.path === f.path;
          return (
            <div
              key={f.path}
              className={`file-row ${active ? "active" : ""}`}
              onClick={() =>
                showDiff({ kind: "commit", sha: c.hash, parent: c.parents[0] ?? null, path: f.path, oldPath: f.oldPath })
              }
              title={f.oldPath ? `${f.oldPath} → ${f.path}` : f.path}
            >
              <FileStatus status={f.status} />
              <span className="ellipsis">
                <span className="fname">{basename(f.path)}</span>
                <span className="fdir">{dirname(f.path)}</span>
              </span>
              {st && (
                <span className="stat" style={{ display: "inline" }}>
                  {st.added === null ? (
                    <span className="faint">bin</span>
                  ) : (
                    <>
                      <span className="plus">+{st.added}</span>
                      <span className="minus">−{st.deleted}</span>
                    </>
                  )}
                </span>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}
