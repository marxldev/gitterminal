import { useMemo, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { openUrl } from "@tauri-apps/plugin-opener";
import { Check, ExternalLink, GitBranch, GitMerge, X, PenLine, Undo2 } from "lucide-react";
import { bb, errorMessage, git } from "../../lib/ipc";
import { commitStatusRun, MERGE_STRATEGIES, reviewSummary, type BbRepoRef } from "../../lib/bitbucket";
import { basename, dirname, fullDate, relTime } from "../../lib/format";
import type { BbComment, BbPullRequest } from "../../lib/types";
import { useApp } from "../../store";
import { useBbAccount, useRefs } from "../../hooks/queries";
import { useGitAction, useNetworkActions } from "../../hooks/actions";
import { Html, RunIcon, UserAvatar, ExternalLink as Link } from "../common";
import { DiffViewer } from "../DiffViewer";
import { Empty, Modal, Spinner, confirmDialog, toast } from "../ui";

type Tab = "overview" | "files";

export function PullRequestDetail({ id, bbRef }: { id: number; bbRef: BbRepoRef }) {
  const qc = useQueryClient();
  const { data: account } = useBbAccount();
  const settings = useApp((s) => s.settings);
  const [tab, setTab] = useState<Tab>("overview");
  const [mergeOpen, setMergeOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const key = [bbRef.workspace, bbRef.repo, id];

  const pr = useQuery({ queryKey: ["bb", "pr", ...key], queryFn: () => bb.pullRequest(bbRef, id), refetchInterval: 60_000 });
  const comments = useQuery({ queryKey: ["bb", "pr-comments", ...key], queryFn: () => bb.prComments(bbRef, id) });
  const statuses = useQuery({ queryKey: ["bb", "pr-statuses", ...key], queryFn: () => bb.prStatuses(bbRef, id), refetchInterval: 30_000 });
  const diffstat = useQuery({ queryKey: ["bb", "pr-diffstat", ...key], queryFn: () => bb.prDiffstat(bbRef, id), enabled: tab === "files" });
  const diff = useQuery({ queryKey: ["bb", "pr-diff", ...key], queryFn: () => bb.prDiff(bbRef, id), enabled: tab === "files", staleTime: 60_000 });

  const refresh = () => {
    qc.invalidateQueries({ queryKey: ["bb", "pr", ...key] });
    qc.invalidateQueries({ queryKey: ["bb", "pr-comments", ...key] });
    qc.invalidateQueries({ queryKey: ["bb", "prs"] });
  };

  const act = async (label: string, fn: () => Promise<unknown>, success?: string) => {
    setBusy(true);
    try {
      await fn();
      if (success) toast.success(success);
      refresh();
    } catch (e) {
      toast.error(`${label} failed`, errorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  if (pr.isLoading)
    return (
      <Empty title="Loading pull request…">
        <Spinner />
      </Empty>
    );
  if (pr.error || !pr.data) return <Empty title="Could not load pull request">{errorMessage(pr.error)}</Empty>;
  const p = pr.data;
  const me = account?.user.uuid;
  const mine = p.participants?.find((x) => x.user.uuid === me);
  const approved = !!mine?.approved;
  const changesRequested = mine?.state === "changes_requested";
  const isOpen = p.state === "OPEN";
  const r = reviewSummary(p);
  const inlineComments = (comments.data ?? []).filter((c) => c.inline || hasInlineRoot(c, comments.data ?? []));

  return (
    <>
      <div className="detail-header">
        <h2>{p.title}</h2>
        <div className="meta">
          <span className={`badge ${p.draft ? "draft" : p.state.toLowerCase()}`}>{p.draft ? "Draft" : p.state.toLowerCase()}</span>
          <span>#{p.id}</span>
          <UserAvatar user={p.author} size={16} />
          <span>{p.author.display_name}</span>
          <span className="branch-flow">
            <span className="b">{p.source.branch.name}</span>→<span className="b">{p.destination.branch.name}</span>
          </span>
          <span className="faint" title={fullDate(p.created_on)}>
            opened {relTime(p.created_on)}
          </span>
        </div>
        <div className="actions">
          {isOpen && (
            <>
              <button
                className={`btn ${approved ? "btn-success" : ""}`}
                disabled={busy || p.author.uuid === me}
                title={p.author.uuid === me ? "You can't approve your own pull request" : undefined}
                onClick={() => act("Approve", () => bb.prReview(bbRef, id, approved ? "unapprove" : "approve"), approved ? "Approval removed" : "Approved")}
              >
                <Check size={13} /> {approved ? "Approved" : "Approve"}
              </button>
              <button
                className="btn"
                disabled={busy || p.author.uuid === me}
                style={changesRequested ? { borderColor: "var(--yellow)", color: "var(--yellow)" } : undefined}
                onClick={() =>
                  act(
                    "Request changes",
                    () => bb.prReview(bbRef, id, changesRequested ? "unrequest-changes" : "request-changes"),
                    changesRequested ? "Request removed" : "Changes requested",
                  )
                }
              >
                <PenLine size={13} /> {changesRequested ? "Changes requested" : "Request changes"}
              </button>
              <button className="btn btn-primary" disabled={busy} onClick={() => setMergeOpen(true)}>
                <GitMerge size={13} /> Merge…
              </button>
            </>
          )}
          <CheckoutButton pr={p} bbRef={bbRef} />
          <span className="grow" />
          {isOpen && (
            <button
              className="btn btn-ghost"
              disabled={busy}
              onClick={async () => {
                if (
                  await confirmDialog({
                    title: `Decline #${p.id}?`,
                    message: "The pull request is closed without merging. This can't be reopened from the API.",
                    confirmLabel: "Decline",
                    danger: true,
                  })
                )
                  act("Decline", () => bb.prDecline(bbRef, id), `Declined #${p.id}`);
              }}
            >
              <X size={13} /> Decline
            </button>
          )}
          <button className="btn btn-ghost" onClick={() => openUrl(p.links.html.href)}>
            <ExternalLink size={13} /> Bitbucket
          </button>
        </div>
        <div className="subtabs">
          <button className={`subtab ${tab === "overview" ? "on" : ""}`} onClick={() => setTab("overview")}>
            Overview
            {!!p.comment_count && <span className="count">{p.comment_count}</span>}
          </button>
          <button className={`subtab ${tab === "files" ? "on" : ""}`} onClick={() => setTab("files")}>
            Files changed
            {diffstat.data && <span className="count">{diffstat.data.length}</span>}
          </button>
        </div>
      </div>

      {tab === "overview" ? (
        <div className="detail-body">
          <div className="overview">
            <div className="col" style={{ gap: 14 }}>
              <div className="card">
                <div className="card-title">Description</div>
                <div className="card-body">
                  {p.rendered?.description?.html || p.description ? (
                    <Html html={p.rendered?.description?.html || p.description || ""} />
                  ) : (
                    <span className="faint">No description.</span>
                  )}
                </div>
              </div>
              <GeneralComments
                comments={(comments.data ?? []).filter((c) => !c.inline && !hasInlineRoot(c, comments.data ?? []))}
                loading={comments.isLoading}
                onPost={async (raw, parent) => {
                  await bb.prComment(bbRef, id, raw, undefined, parent);
                  qc.invalidateQueries({ queryKey: ["bb", "pr-comments", ...key] });
                }}
              />
              {inlineComments.length > 0 && (
                <div className="faint" style={{ fontSize: 11 }}>
                  {inlineComments.length} inline comment{inlineComments.length === 1 ? "" : "s"} — see{" "}
                  <a href="#" onClick={(e) => (e.preventDefault(), setTab("files"))}>
                    Files changed
                  </a>
                  .
                </div>
              )}
            </div>
            <div>
              <div className="side-block">
                <h4>Reviewers</h4>
                {(p.participants ?? []).filter((x) => x.role === "REVIEWER" || x.approved || x.state).length === 0 && (
                  <div className="faint">No reviewers</div>
                )}
                {(p.participants ?? [])
                  .filter((x) => x.role === "REVIEWER" || x.approved || x.state)
                  .map((x) => (
                    <div key={x.user.uuid} className="person">
                      <span className="avatar-wrap">
                        <UserAvatar user={x.user} size={22} />
                        {(x.approved || x.state === "approved") && (
                          <span className="mark approved">
                            <Check size={8} strokeWidth={4} />
                          </span>
                        )}
                        {x.state === "changes_requested" && (
                          <span className="mark changes">
                            <PenLine size={7} strokeWidth={3} />
                          </span>
                        )}
                      </span>
                      <span className="ellipsis">{x.user.display_name}</span>
                    </div>
                  ))}
                {r.approvals.length > 0 && (
                  <div className="faint" style={{ marginTop: 4, fontSize: 11 }}>
                    {r.approvals.length} approval{r.approvals.length === 1 ? "" : "s"}
                  </div>
                )}
              </div>
              <div className="side-block">
                <h4>Builds</h4>
                {statuses.isLoading && <Spinner />}
                {statuses.data?.length === 0 && <div className="faint">No builds reported</div>}
                {statuses.data?.map((s) => (
                  <div key={s.key + s.url} className="status-line">
                    <RunIcon status={commitStatusRun(s.state)} />
                    <Link href={s.url} className="ellipsis">
                      {s.name || s.key}
                    </Link>
                  </div>
                ))}
              </div>
              <div className="side-block">
                <h4>Details</h4>
                <div className="meta-grid">
                  <span className="k">Updated</span>
                  <span>{relTime(p.updated_on)}</span>
                  <span className="k">Tasks</span>
                  <span>{p.task_count ?? 0}</span>
                  <span className="k">Close src</span>
                  <span>{p.close_source_branch ? "Yes" : "No"}</span>
                  {p.merge_commit && (
                    <>
                      <span className="k">Merged as</span>
                      <span className="mono">{p.merge_commit.hash.slice(0, 7)}</span>
                    </>
                  )}
                </div>
              </div>
            </div>
          </div>
        </div>
      ) : (
        <FilesTab
          diff={diff.data}
          diffLoading={diff.isLoading}
          diffError={diff.error}
          diffstat={diffstat.data ?? []}
          comments={comments.data ?? []}
          split={settings.diffMode === "split"}
          onComment={async (path, pos, raw) => {
            await bb.prComment(bbRef, id, raw, { path, lineTo: pos.to ?? null, lineFrom: pos.from ?? null });
            qc.invalidateQueries({ queryKey: ["bb", "pr-comments", ...key] });
          }}
          onReply={async (parent, raw) => {
            await bb.prComment(bbRef, id, raw, undefined, parent);
            qc.invalidateQueries({ queryKey: ["bb", "pr-comments", ...key] });
          }}
        />
      )}
      {mergeOpen && (
        <MergeModal
          pr={p}
          onClose={() => setMergeOpen(false)}
          onMerge={async (strategy, close, message) => {
            const res = await bb.prMerge(bbRef, id, strategy, close, message);
            toast.success("pending" in (res as object) ? "Merge started — Bitbucket is processing it" : `Merged #${p.id}`);
            setMergeOpen(false);
            refresh();
          }}
        />
      )}
    </>
  );
}

function hasInlineRoot(c: BbComment, all: BbComment[]): boolean {
  let cur: BbComment | undefined = c;
  let guard = 0;
  while (cur?.parent && guard++ < 50) {
    cur = all.find((x) => x.id === cur!.parent!.id);
    if (cur?.inline) return true;
  }
  return false;
}

function CheckoutButton({ pr, bbRef }: { pr: BbPullRequest; bbRef: BbRepoRef }) {
  const repo = useApp((s) => s.active);
  const { data: refs } = useRefs(repo);
  const run = useGitAction();
  const net = useNetworkActions();
  const setView = useApp((s) => s.setView);
  const branch = pr.source.branch.name;
  const isFork = pr.source.repository && pr.destination.repository && pr.source.repository.uuid !== pr.destination.repository.uuid;
  const local = refs?.local.find((b) => b.name === branch);
  const isHead = !!local?.isHead;

  return (
    <button
      className="btn"
      disabled={isHead || !!isFork || pr.state !== "OPEN"}
      title={isFork ? "Checking out branches from forks isn't supported yet" : isHead ? "Already checked out" : `Check out ${branch}`}
      onClick={async () => {
        try {
          if (local) {
            await run("Checkout", (r) => git.checkout(r, branch, "local"));
          } else {
            const remoteName = `${bbRef.remote}/${branch}`;
            if (!refs?.remote.some((b) => b.name === remoteName)) await net.fetch();
            await run("Checkout", (r) => git.checkout(r, remoteName, "remote"));
          }
          toast.success(`Checked out ${branch}`);
          setView("graph");
        } catch {
          /* toast shown */
        }
      }}
    >
      <GitBranch size={13} /> {isHead ? "Checked out" : "Checkout"}
    </button>
  );
}

function GeneralComments({
  comments,
  loading,
  onPost,
}: {
  comments: BbComment[];
  loading: boolean;
  onPost: (raw: string, parent?: number) => Promise<void>;
}) {
  const [text, setText] = useState("");
  const [replyTo, setReplyTo] = useState<number | null>(null);
  const [replyText, setReplyText] = useState("");
  const [busy, setBusy] = useState(false);

  const threads = useMemo(() => {
    const roots = comments.filter((c) => !c.parent).sort((a, b) => a.created_on.localeCompare(b.created_on));
    const children = new Map<number, BbComment[]>();
    const byId = new Map(comments.map((c) => [c.id, c]));
    const rootOf = (c: BbComment) => {
      let cur = c;
      let g = 0;
      while (cur.parent && byId.has(cur.parent.id) && g++ < 50) cur = byId.get(cur.parent.id)!;
      return cur.id;
    };
    for (const c of comments) {
      if (!c.parent) continue;
      const root = rootOf(c);
      children.set(root, [...(children.get(root) ?? []), c]);
    }
    for (const list of children.values()) list.sort((a, b) => a.created_on.localeCompare(b.created_on));
    return roots.map((r) => ({ root: r, replies: children.get(r.id) ?? [] }));
  }, [comments]);

  const post = async (raw: string, parent?: number) => {
    setBusy(true);
    try {
      await onPost(raw, parent);
      if (parent) {
        setReplyText("");
        setReplyTo(null);
      } else setText("");
    } catch (e) {
      toast.error("Could not post comment", errorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  const renderComment = (c: BbComment, reply = false) => (
    <div key={c.id} className={`comment ${reply ? "reply" : ""}`}>
      <UserAvatar user={c.user} size={22} />
      <div className="grow">
        <div className="comment-head">
          <span className="who">{c.user?.display_name}</span>
          <span className="when" title={fullDate(c.created_on)}>
            {relTime(c.created_on)}
          </span>
        </div>
        {c.deleted ? <span className="faint">Comment deleted</span> : <Html html={c.content.html || c.content.raw} />}
      </div>
    </div>
  );

  return (
    <div className="card">
      <div className="card-title">Activity</div>
      {loading && (
        <div className="card-body">
          <Spinner />
        </div>
      )}
      {threads.map(({ root, replies }) => (
        <div key={root.id} style={{ borderBottom: "1px solid var(--border)" }}>
          {renderComment(root)}
          {replies.map((c) => renderComment(c, true))}
          {replyTo === root.id ? (
            <div className="comment-composer">
              <textarea className="textarea" rows={2} autoFocus value={replyText} onChange={(e) => setReplyText(e.target.value)} placeholder="Reply…" />
              <div className="row">
                <button className="btn btn-sm btn-ghost" onClick={() => setReplyTo(null)}>
                  Cancel
                </button>
                <button className="btn btn-sm btn-primary" disabled={busy || !replyText.trim()} onClick={() => post(replyText, root.id)}>
                  Reply
                </button>
              </div>
            </div>
          ) : (
            <div style={{ padding: "0 10px 8px 40px" }}>
              <button className="btn btn-sm btn-ghost" style={{ padding: 0 }} onClick={() => setReplyTo(root.id)}>
                <Undo2 size={11} style={{ transform: "scaleY(-1)" }} /> Reply
              </button>
            </div>
          )}
        </div>
      ))}
      <div className="comment-composer" style={{ borderTop: threads.length ? "none" : undefined }}>
        <textarea
          className="textarea"
          rows={3}
          placeholder="Leave a comment… (Markdown, ⌘↵ to post)"
          value={text}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => e.key === "Enter" && (e.metaKey || e.ctrlKey) && text.trim() && post(text)}
        />
        <div className="row">
          <button className="btn btn-sm btn-primary" disabled={busy || !text.trim()} onClick={() => post(text)}>
            Comment
          </button>
        </div>
      </div>
    </div>
  );
}

function FilesTab({
  diff,
  diffLoading,
  diffError,
  diffstat,
  comments,
  split,
  onComment,
  onReply,
}: {
  diff?: string;
  diffLoading: boolean;
  diffError: unknown;
  diffstat: { status: string; lines_added: number; lines_removed: number; old: { path: string } | null; new: { path: string } | null }[];
  comments: BbComment[];
  split: boolean;
  onComment: (path: string, pos: { to?: number; from?: number }, raw: string) => Promise<void>;
  onReply: (parent: number, raw: string) => Promise<void>;
}) {
  const [path, setPath] = useState<string | null>(null);
  const files = diffstat.map((d) => ({
    path: d.new?.path ?? d.old?.path ?? "",
    status: d.status === "added" ? "A" : d.status === "removed" ? "D" : d.status === "renamed" ? "R" : "M",
    added: d.lines_added,
    removed: d.lines_removed,
    comments: comments.filter((c) => c.inline?.path === (d.new?.path ?? d.old?.path)).length,
  }));
  const active = path ?? files[0]?.path ?? null;

  return (
    <div className="files-split">
      <div className="files-tree">
        {files.map((f) => (
          <div key={f.path} className={`file-row ${active === f.path ? "active" : ""}`} onClick={() => setPath(f.path)} title={f.path}>
            <span className={`file-status fs-${f.status}`}>{f.status}</span>
            <span className="ellipsis">
              <span className="fname">{basename(f.path)}</span>
              <span className="fdir">{dirname(f.path)}</span>
            </span>
            <span className="stat" style={{ display: "inline" }}>
              {f.comments > 0 && <span className="faint" style={{ marginRight: 6 }}>💬{f.comments}</span>}
              <span className="plus">+{f.added}</span>
              <span className="minus">−{f.removed}</span>
            </span>
          </div>
        ))}
      </div>
      <div className="diff-scroll">
        {diffLoading ? (
          <Empty title="Loading diff…">
            <Spinner />
          </Empty>
        ) : diffError ? (
          <Empty title="Could not load diff">{errorMessage(diffError)}</Empty>
        ) : (
          <DiffViewer
            text={diff ?? ""}
            mode="readonly"
            split={split}
            fileHeaders
            onlyPath={active}
            comments={comments}
            onComment={onComment}
            onReply={onReply}
          />
        )}
      </div>
    </div>
  );
}

function MergeModal({
  pr,
  onClose,
  onMerge,
}: {
  pr: BbPullRequest;
  onClose: () => void;
  onMerge: (strategy: string, closeSource: boolean, message: string | null) => Promise<void>;
}) {
  const [strategy, setStrategy] = useState("merge_commit");
  const [close, setClose] = useState(!!pr.close_source_branch);
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  return (
    <Modal onClose={() => !busy && onClose()} width={480}>
      <div className="modal-title">
        Merge #{pr.id} into {pr.destination.branch.name}
      </div>
      <div className="field">
        <label>Merge strategy</label>
        <select className="select" value={strategy} onChange={(e) => setStrategy(e.target.value)}>
          {MERGE_STRATEGIES.map((s) => (
            <option key={s.value} value={s.value}>
              {s.label}
            </option>
          ))}
        </select>
        <span className="hint">Bitbucket rejects strategies that the repository doesn't allow.</span>
      </div>
      <div className="field">
        <label>Commit message (optional)</label>
        <textarea className="textarea" rows={4} value={message} onChange={(e) => setMessage(e.target.value)} placeholder={`Merged in ${pr.source.branch.name} (pull request #${pr.id})`} />
      </div>
      <label className="check">
        <input type="checkbox" checked={close} onChange={(e) => setClose(e.target.checked)} />
        Close source branch {pr.source.branch.name}
      </label>
      <div className="modal-actions">
        <button className="btn" onClick={onClose} disabled={busy}>
          Cancel
        </button>
        <button
          className="btn btn-primary"
          disabled={busy}
          onClick={async () => {
            setBusy(true);
            try {
              await onMerge(strategy, close, message.trim() || null);
            } catch (e) {
              toast.error("Merge failed", errorMessage(e));
            } finally {
              setBusy(false);
            }
          }}
        >
          {busy && <Spinner size={11} />} Merge
        </button>
      </div>
    </Modal>
  );
}
