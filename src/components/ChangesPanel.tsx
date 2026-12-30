import { useEffect, useRef, useState } from "react";
import { ChevronDown, ChevronRight, Minus, Plus, Undo2, Check, GitMerge, Archive } from "lucide-react";
import { git } from "../lib/ipc";
import { basename, dirname } from "../lib/format";
import type { FileChange, Status, WorkingArea } from "../lib/types";
import { useApp } from "../store";
import { useStatus } from "../hooks/queries";
import { useGitAction, useNetworkActions } from "../hooks/actions";
import { FileStatus } from "./common";
import { Empty, Kbd, confirmDialog, openMenu, promptDialog, toast } from "./ui";
import { writeText } from "./clipboard";

// Commit message drafts survive tab switches.
const drafts = new Map<string, { summary: string; body: string }>();

export function ChangesPanel() {
  const repo = useApp((s) => s.active)!;
  const { data: status } = useStatus(repo);
  const diff = useApp((s) => s.diff);
  const showDiff = useApp((s) => s.showDiff);
  const run = useGitAction();

  if (!status) return null;
  const total = status.staged.length + status.unstaged.length + status.conflicted.length;

  const open = (f: FileChange, area: WorkingArea) =>
    showDiff({ kind: "working", path: f.path, oldPath: f.oldPath, area });

  const isActive = (f: FileChange, area: WorkingArea) =>
    diff?.kind === "working" && diff.path === f.path && diff.area === area;

  const discard = async (files: FileChange[]) => {
    const tracked = files.filter((f) => f.status !== "?").map((f) => f.path);
    const untracked = files.filter((f) => f.status === "?").map((f) => f.path);
    const ok = await confirmDialog({
      title: files.length === 1 ? `Discard changes to ${basename(files[0].path)}?` : `Discard ${files.length} files?`,
      message: (
        <>
          {tracked.length > 0 && <div>Changes to tracked files are lost and cannot be undone.</div>}
          {untracked.length > 0 && <div>Untracked files are moved to the Trash.</div>}
        </>
      ),
      confirmLabel: "Discard",
      danger: true,
    });
    if (ok) run("Discard", (r) => git.discard(r, tracked, untracked));
  };

  const fileMenu = (e: React.MouseEvent, f: FileChange, area: WorkingArea) => {
    openMenu(e, [
      area === "staged"
        ? { label: "Unstage", icon: <Minus size={13} />, onClick: () => run("Unstage", (r) => git.unstage(r, [f.path])) }
        : { label: "Stage", icon: <Plus size={13} />, onClick: () => run("Stage", (r) => git.stage(r, [f.path])) },
      ...(area !== "staged"
        ? [{ label: "Discard changes…", icon: <Undo2 size={13} />, danger: true, onClick: () => discard([f]) }]
        : []),
      { separator: true },
      { label: "Copy path", onClick: () => writeText(f.path) },
    ]);
  };

  const unstaged = status.unstaged;
  return (
    <div className="col" style={{ flex: 1 }}>
      <div className="panel-header">
        Changes <span className="count">{total}</span>
        <div className="actions">
          <button
            className="icon-btn"
            title="Stash all changes"
            disabled={total === 0}
            onClick={async () => {
              const res = await promptDialog({
                title: "Stash changes",
                placeholder: "Message (optional)",
                checkbox: "Include untracked files",
                confirmLabel: "Stash",
                allowEmpty: true,
              });
              if (res)
                run("Stash", (r) =>
                  git.stash(r, "push", { message: res.value.trim(), includeUntracked: res.checked }),
                );
            }}
          >
            <Archive size={14} />
          </button>
        </div>
      </div>
      {status.operation && <OperationBanner status={status} />}
      <div className="panel-scroll">
        {total === 0 && (
          <Empty icon={<Check size={22} />} title="Working tree clean">
            Nothing to commit.
          </Empty>
        )}
        {status.conflicted.length > 0 && (
          <FileGroup
            title="Conflicts"
            files={status.conflicted}
            actions={null}
            renderRowActions={(f) => (
              <>
                <button className="btn btn-sm" title="Take our version" onClick={() => run("Resolve", (r) => git.resolveConflict(r, f.path, "ours"))}>
                  Ours
                </button>
                <button className="btn btn-sm" title="Take their version" onClick={() => run("Resolve", (r) => git.resolveConflict(r, f.path, "theirs"))}>
                  Theirs
                </button>
                <button className="icon-btn" title="Mark resolved (stage as is)" onClick={() => run("Resolve", (r) => git.resolveConflict(r, f.path, "mark"))}>
                  <Check size={13} />
                </button>
              </>
            )}
            onOpen={(f) => open(f, "conflicted")}
            isActive={(f) => isActive(f, "conflicted")}
          />
        )}
        {unstaged.length > 0 && (
          <FileGroup
            title="Unstaged"
            files={unstaged}
            actions={
              <>
                <button className="icon-btn" title="Discard all" onClick={() => discard(unstaged)}>
                  <Undo2 size={13} />
                </button>
                <button
                  className="btn btn-sm"
                  onClick={() => run("Stage all", (r) => git.stage(r, unstaged.map((f) => f.path)))}
                >
                  <Plus size={11} /> Stage all
                </button>
              </>
            }
            renderRowActions={(f) => (
              <>
                <button className="icon-btn" title="Discard" onClick={() => discard([f])}>
                  <Undo2 size={13} />
                </button>
                <button className="icon-btn" title="Stage" onClick={() => run("Stage", (r) => git.stage(r, [f.path]))}>
                  <Plus size={13} />
                </button>
              </>
            )}
            onOpen={(f) => open(f, f.status === "?" ? "untracked" : "unstaged")}
            onDouble={(f) => run("Stage", (r) => git.stage(r, [f.path]))}
            onMenu={(e, f) => fileMenu(e, f, f.status === "?" ? "untracked" : "unstaged")}
            isActive={(f) => isActive(f, f.status === "?" ? "untracked" : "unstaged")}
          />
        )}
        {status.staged.length > 0 && (
          <FileGroup
            title="Staged"
            files={status.staged}
            actions={
              <button
                className="btn btn-sm"
                onClick={() => run("Unstage all", (r) => git.unstage(r, status.staged.map((f) => f.path)))}
              >
                <Minus size={11} /> Unstage all
              </button>
            }
            renderRowActions={(f) => (
              <button className="icon-btn" title="Unstage" onClick={() => run("Unstage", (r) => git.unstage(r, [f.path]))}>
                <Minus size={13} />
              </button>
            )}
            onOpen={(f) => open(f, "staged")}
            onDouble={(f) => run("Unstage", (r) => git.unstage(r, [f.path]))}
            onMenu={(e, f) => fileMenu(e, f, "staged")}
            isActive={(f) => isActive(f, "staged")}
          />
        )}
      </div>
      <CommitBox repo={repo} status={status} />
    </div>
  );
}

function FileGroup({
  title,
  files,
  actions,
  renderRowActions,
  onOpen,
  onDouble,
  onMenu,
  isActive,
}: {
  title: string;
  files: FileChange[];
  actions: React.ReactNode;
  renderRowActions: (f: FileChange) => React.ReactNode;
  onOpen: (f: FileChange) => void;
  onDouble?: (f: FileChange) => void;
  onMenu?: (e: React.MouseEvent, f: FileChange) => void;
  isActive: (f: FileChange) => boolean;
}) {
  const [open, setOpen] = useState(true);
  return (
    <div>
      <div className="file-group-header">
        <button className="icon-btn" onClick={() => setOpen(!open)}>
          {open ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
        </button>
        {title} <span className="count">{files.length}</span>
        <div className="actions">{actions}</div>
      </div>
      {open &&
        files.map((f) => (
          <div
            key={f.path}
            className={`file-row ${isActive(f) ? "active" : ""}`}
            onClick={() => onOpen(f)}
            onDoubleClick={() => onDouble?.(f)}
            onContextMenu={(e) => onMenu?.(e, f)}
            title={f.oldPath ? `${f.oldPath} → ${f.path}` : f.path}
          >
            <FileStatus status={f.status} />
            <span className="ellipsis">
              <span className="fname">{basename(f.path)}</span>
              <span className="fdir">{dirname(f.path)}</span>
            </span>
            <div className="row-actions" onClick={(e) => e.stopPropagation()} onDoubleClick={(e) => e.stopPropagation()}>
              {renderRowActions(f)}
            </div>
          </div>
        ))}
    </div>
  );
}

function OperationBanner({ status }: { status: Status }) {
  const run = useGitAction();
  const op = status.operation!;
  const canSkip = op === "rebase" || op === "cherry-pick";
  return (
    <div className="op-banner">
      <GitMerge size={14} />
      <span className="grow">
        {op[0].toUpperCase() + op.slice(1)} in progress
        {status.conflicted.length > 0 && ` — ${status.conflicted.length} conflict${status.conflicted.length === 1 ? "" : "s"} left`}
      </span>
      {op !== "bisect" && (
        <>
          <button className="btn btn-sm" onClick={() => run("Abort", (r) => git.operationControl(r, op, "abort"))}>
            Abort
          </button>
          {canSkip && (
            <button className="btn btn-sm" onClick={() => run("Skip", (r) => git.operationControl(r, op, "skip"))}>
              Skip
            </button>
          )}
          <button
            className="btn btn-sm btn-primary"
            disabled={status.conflicted.length > 0}
            onClick={() => run("Continue", (r) => git.operationControl(r, op, "continue"))}
          >
            Continue
          </button>
        </>
      )}
    </div>
  );
}

function CommitBox({ repo, status }: { repo: string; status: Status }) {
  const [summary, setSummary] = useState(drafts.get(repo)?.summary ?? "");
  const [body, setBody] = useState(drafts.get(repo)?.body ?? "");
  const [showBody, setShowBody] = useState(!!drafts.get(repo)?.body);
  const [amend, setAmend] = useState(false);
  const [noVerify, setNoVerify] = useState(false);
  const [busy, setBusy] = useState(false);
  const run = useGitAction();
  const net = useNetworkActions();
  const summaryRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    setSummary(drafts.get(repo)?.summary ?? "");
    setBody(drafts.get(repo)?.body ?? "");
    setAmend(false);
  }, [repo]);

  useEffect(() => {
    drafts.set(repo, { summary, body });
  }, [repo, summary, body]);

  useEffect(() => {
    const focus = () => summaryRef.current?.focus();
    window.addEventListener("gitterminal:focus-commit", focus);
    return () => window.removeEventListener("gitterminal:focus-commit", focus);
  }, []);

  const toggleAmend = async (on: boolean) => {
    setAmend(on);
    if (on && !summary.trim()) {
      const msg = await git.lastCommitMessage(repo);
      const [first, ...rest] = msg.split("\n");
      setSummary(first);
      const b = rest.join("\n").trim();
      setBody(b);
      if (b) setShowBody(true);
    }
  };

  const canCommit = !busy && summary.trim().length > 0 && (status.staged.length > 0 || amend) && status.conflicted.length === 0;

  const doCommit = async (andPush: boolean) => {
    if (!canCommit) {
      if (status.staged.length === 0 && !amend) toast.info("Nothing staged", "Stage some changes first.");
      return;
    }
    setBusy(true);
    const message = body.trim() ? `${summary.trim()}\n\n${body.trim()}` : summary.trim();
    try {
      await run(amend ? "Amend" : "Commit", (r) => git.commit(r, message, amend, noVerify));
      setSummary("");
      setBody("");
      setShowBody(false);
      setAmend(false);
      drafts.delete(repo);
      if (andPush) await net.push();
    } catch {
      /* toast already shown */
    } finally {
      setBusy(false);
    }
  };

  const n = status.staged.length;
  return (
    <div className="commit-box">
      <input
        ref={summaryRef}
        className="input"
        placeholder="Commit summary"
        value={summary}
        onChange={(e) => setSummary(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) doCommit(e.shiftKey);
        }}
      />
      {summary.length > 50 && <div className={`summary-count ${summary.length > 72 ? "over" : ""}`}>{summary.length}/72</div>}
      {showBody ? (
        <textarea
          className="textarea"
          rows={4}
          placeholder="Description"
          value={body}
          onChange={(e) => setBody(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) doCommit(e.shiftKey);
          }}
        />
      ) : (
        <button className="btn btn-ghost btn-sm" style={{ alignSelf: "flex-start", padding: 0 }} onClick={() => setShowBody(true)}>
          <ChevronRight size={12} /> Add description
        </button>
      )}
      <div className="opts">
        <label className="check">
          <input type="checkbox" checked={amend} onChange={(e) => toggleAmend(e.target.checked)} /> Amend last commit
        </label>
        <label className="check">
          <input type="checkbox" checked={noVerify} onChange={(e) => setNoVerify(e.target.checked)} /> Skip hooks
        </label>
      </div>
      <div className="row">
        <button className="btn btn-primary grow" disabled={!canCommit} onClick={() => doCommit(false)} title="⌘↵">
          <Check size={13} />
          {amend ? "Amend commit" : n > 0 ? `Commit ${n} file${n === 1 ? "" : "s"}` : "Commit"}
          <Kbd>⌘↵</Kbd>
        </button>
        <button className="btn" disabled={!canCommit} onClick={() => doCommit(true)} title="Commit and push (⌘⇧↵)">
          & Push
        </button>
      </div>
    </div>
  );
}
