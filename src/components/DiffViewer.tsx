import { Fragment, useMemo, useState, type ReactNode } from "react";
import { ChevronDown, ChevronRight, MessageSquarePlus, Minus, Plus, Undo2 } from "lucide-react";
import { buildPartialPatch, lineKey, parseDiff, selectableKeys, type DiffLine, type FileDiff } from "../lib/diff";
import type { BbComment } from "../lib/types";
import { relTime } from "../lib/format";
import { confirmDialog, toast } from "./ui";
import { Html, UserAvatar } from "./common";
import { errorMessage } from "../lib/ipc";

export type ApplyOp = "stage" | "unstage" | "discard";

interface Props {
  text: string;
  mode: "unstaged" | "staged" | "readonly";
  split?: boolean;
  onApply?: (patch: string, op: ApplyOp) => Promise<void>;
  /** Multi-file diffs (PRs) show a sticky collapsible header per file. */
  fileHeaders?: boolean;
  onlyPath?: string | null;
  comments?: BbComment[];
  onComment?: (path: string, pos: { to?: number; from?: number }, raw: string) => Promise<void>;
  onReply?: (parentId: number, raw: string) => Promise<void>;
}

const MAX_LINES = 4000;

export function DiffViewer(props: Props) {
  const files = useMemo(() => parseDiff(props.text), [props.text]);
  const shown = props.onlyPath ? files.filter((f) => (f.newPath ?? f.oldPath) === props.onlyPath) : files;

  if (!props.text.trim()) return <div className="diff-note">No changes.</div>;
  return (
    <div className="diff-files">
      {shown.map((f, i) => (
        <FileBlock key={(f.newPath ?? f.oldPath ?? "") + i} file={f} {...props} />
      ))}
    </div>
  );
}

function threadKey(path: string, side: "n" | "o", line: number) {
  return `${path}::${side}${line}`;
}

function FileBlock({ file, mode, split, onApply, fileHeaders, comments, onComment, onReply }: Props & { file: FileDiff }) {
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [anchor, setAnchor] = useState<string | null>(null);
  const [collapsed, setCollapsed] = useState(false);
  const [showAll, setShowAll] = useState(false);
  const [composer, setComposer] = useState<{ key: string; to?: number; from?: number } | null>(null);
  const [busy, setBusy] = useState(false);
  const path = file.newPath ?? file.oldPath ?? "";
  const selectable = mode !== "readonly" && !!onApply && !file.binary && !file.combined;

  // Group comments for this file into threads keyed by line.
  const threads = useMemo(() => {
    const map = new Map<string, BbComment[]>();
    if (!comments) return map;
    const byId = new Map(comments.map((c) => [c.id, c]));
    const rootOf = (c: BbComment): BbComment => {
      let cur = c;
      let guard = 0;
      while (cur.parent && byId.has(cur.parent.id) && guard++ < 50) cur = byId.get(cur.parent.id)!;
      return cur;
    };
    for (const c of comments) {
      const root = rootOf(c);
      if (!root.inline || root.inline.path !== path) continue;
      const k =
        root.inline.to != null
          ? threadKey(path, "n", root.inline.to)
          : root.inline.from != null
            ? threadKey(path, "o", root.inline.from)
            : `${path}::file`;
      const list = map.get(k) ?? [];
      list.push(c);
      map.set(k, list);
    }
    for (const list of map.values()) list.sort((a, b) => a.created_on.localeCompare(b.created_on));
    return map;
  }, [comments, path]);

  const totalLines = file.hunks.reduce((n, h) => n + h.lines.length, 0);

  const toggle = (k: string, shift: boolean) => {
    const keys = selectableKeys(file);
    setSelected((prev) => {
      const next = new Set(prev);
      if (shift && anchor) {
        const a = keys.indexOf(anchor);
        const b = keys.indexOf(k);
        if (a !== -1 && b !== -1) {
          const [lo, hi] = a < b ? [a, b] : [b, a];
          for (let i = lo; i <= hi; i++) next.add(keys[i]);
          return next;
        }
      }
      if (next.has(k)) next.delete(k);
      else next.add(k);
      return next;
    });
    setAnchor(k);
  };

  const apply = async (keys: Set<string>, op: ApplyOp) => {
    if (!onApply) return;
    if (op === "discard") {
      const ok = await confirmDialog({
        title: "Discard selected changes?",
        message: `This removes ${keys.size} changed line${keys.size === 1 ? "" : "s"} from ${path} in your working tree. It cannot be undone.`,
        confirmLabel: "Discard",
        danger: true,
      });
      if (!ok) return;
    }
    const patch = buildPartialPatch(file, keys, op === "stage" ? "forward" : "reverse");
    if (!patch) return;
    setBusy(true);
    try {
      await onApply(patch, op);
      setSelected(new Set());
    } catch (e) {
      toast.error("Could not apply the change", errorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  const hunkActions = (hi: number) => {
    if (!selectable) return null;
    const keys = new Set(selectableKeys(file, hi));
    return (
      <div className="actions">
        {mode === "unstaged" && (
          <>
            <button className="btn btn-sm" disabled={busy} onClick={() => apply(keys, "stage")}>
              <Plus size={11} /> Stage hunk
            </button>
            <button className="btn btn-sm btn-ghost" disabled={busy} onClick={() => apply(keys, "discard")}>
              <Undo2 size={11} /> Discard
            </button>
          </>
        )}
        {mode === "staged" && (
          <button className="btn btn-sm" disabled={busy} onClick={() => apply(keys, "unstage")}>
            <Minus size={11} /> Unstage hunk
          </button>
        )}
      </div>
    );
  };

  const renderThread = (k: string) => {
    const list = threads.get(k);
    const composing = composer?.key === k;
    if (!list && !composing) return null;
    return (
      <InlineThread
        key={`t-${k}`}
        comments={list ?? []}
        composing={composing}
        onCancel={() => setComposer(null)}
        onSubmit={async (raw) => {
          if (list && list.length && onReply) {
            await onReply(list[0].id, raw);
          } else if (onComment && composer) {
            await onComment(path, { to: composer.to, from: composer.from }, raw);
          }
          setComposer(null);
        }}
        onReplyOpen={() => setComposer({ key: k })}
      />
    );
  };

  const commentButton = (l: DiffLine) => {
    if (!onComment) return null;
    const k = l.newNo != null ? threadKey(path, "n", l.newNo) : threadKey(path, "o", l.oldNo!);
    return (
      <span className="comment-add">
        <button
          title="Add comment"
          onClick={() =>
            setComposer(
              l.newNo != null && l.type !== "del" ? { key: k, to: l.newNo } : { key: k, from: l.oldNo ?? undefined },
            )
          }
        >
          <MessageSquarePlus size={11} />
        </button>
      </span>
    );
  };

  const lineThreadKey = (l: DiffLine) =>
    l.type !== "del" && l.newNo != null ? threadKey(path, "n", l.newNo) : threadKey(path, "o", l.oldNo ?? -1);

  const renderLine = (l: DiffLine, hi: number, li: number, side?: "left" | "right"): ReactNode => {
    const k = lineKey(hi, li);
    const isSel = selected.has(k);
    const canSel = selectable && l.type !== "ctx";
    const onGutter = canSel
      ? (e: React.MouseEvent) => {
          e.preventDefault();
          toggle(k, e.shiftKey);
        }
      : undefined;
    if (side) {
      const no = side === "left" ? l.oldNo : l.newNo;
      return (
        <div className={`dl ${l.type} ${canSel ? "selectable-line" : ""} ${isSel ? "sel" : ""}`}>
          <span className="ln" onMouseDown={onGutter}>
            {no ?? ""}
          </span>
          <span className="sign">{l.type === "add" ? "+" : l.type === "del" ? "−" : ""}</span>
          <span className="code">
            {l.text}
            {l.noNewline && <span className="no-nl">⏎̸</span>}
          </span>
        </div>
      );
    }
    return (
      <div className={`dl ${l.type} ${canSel ? "selectable-line" : ""} ${isSel ? "sel" : ""}`}>
        <span className="ln old" onMouseDown={onGutter}>
          {l.oldNo ?? ""}
        </span>
        <span className="ln new" onMouseDown={onGutter}>
          {l.newNo ?? ""}
        </span>
        {commentButton(l)}
        <span className="sign">{l.type === "add" ? "+" : l.type === "del" ? "−" : ""}</span>
        <span className="code">
          {l.text}
          {l.noNewline && <span className="no-nl" title="No newline at end of file">⏎̸</span>}
        </span>
      </div>
    );
  };

  let budget = showAll ? Infinity : MAX_LINES;

  const body = () => {
    if (file.combined) return <pre className="raw-diff">{file.rawText}</pre>;
    if (file.binary) return <div className="binary-note">Binary file — no text diff.</div>;
    if (file.hunks.length === 0) return <div className="binary-note">No content changes (mode or rename only).</div>;
    return (
      <div className={`diff-table ${split ? "split" : ""}`}>
        {file.hunks.map((h, hi) => {
          if (budget <= 0) return null;
          const rows: ReactNode[] = [];
          if (!split) {
            h.lines.forEach((l, li) => {
              if (budget-- <= 0) return;
              rows.push(<Fragment key={li}>{renderLine(l, hi, li)}</Fragment>);
              if (onComment || comments) {
                const t = renderThread(lineThreadKey(l));
                if (t) rows.push(t);
              }
            });
          } else {
            let i = 0;
            while (i < h.lines.length && budget > 0) {
              const l = h.lines[i];
              if (l.type === "ctx") {
                rows.push(
                  <div className="split-row" key={i}>
                    {renderLine(l, hi, i, "left")}
                    {renderLine(l, hi, i, "right")}
                  </div>,
                );
                i++;
                budget--;
                continue;
              }
              const dels: number[] = [];
              const adds: number[] = [];
              while (i < h.lines.length && h.lines[i].type === "del") dels.push(i++);
              while (i < h.lines.length && h.lines[i].type === "add") adds.push(i++);
              const n = Math.max(dels.length, adds.length);
              for (let j = 0; j < n; j++) {
                budget--;
                rows.push(
                  <div className="split-row" key={`${dels[j] ?? "x"}-${adds[j] ?? "y"}`}>
                    {dels[j] !== undefined ? (
                      renderLine(h.lines[dels[j]], hi, dels[j], "left")
                    ) : (
                      <div className="dl empty-side" />
                    )}
                    {adds[j] !== undefined ? (
                      renderLine(h.lines[adds[j]], hi, adds[j], "right")
                    ) : (
                      <div className="dl empty-side" />
                    )}
                  </div>,
                );
              }
            }
          }
          return (
            <Fragment key={hi}>
              <div className="hunk-header">
                <span className="mono">{h.header.replace(/@@(.*?)@@.*/, "@@$1@@")}</span>
                {h.section && <span className="section mono ellipsis">{h.section}</span>}
                {hunkActions(hi)}
              </div>
              {rows}
            </Fragment>
          );
        })}
        {!showAll && totalLines > MAX_LINES && (
          <div className="diff-note">
            Showing {MAX_LINES} of {totalLines} lines.{" "}
            <button className="btn btn-sm" onClick={() => setShowAll(true)}>
              Show all
            </button>
          </div>
        )}
      </div>
    );
  };

  const added = file.hunks.reduce((n, h) => n + h.lines.filter((l) => l.type === "add").length, 0);
  const removed = file.hunks.reduce((n, h) => n + h.lines.filter((l) => l.type === "del").length, 0);
  const fileThread = threads.get(`${path}::file`);

  return (
    <div className="diff-file">
      {fileHeaders && (
        <div className="diff-file-header" onClick={() => setCollapsed(!collapsed)}>
          {collapsed ? <ChevronRight size={13} /> : <ChevronDown size={13} />}
          <span className="mono ellipsis" style={{ fontWeight: 600 }}>
            {file.oldPath && file.newPath && file.oldPath !== file.newPath
              ? `${file.oldPath} → ${file.newPath}`
              : path}
          </span>
          <span className="stat mono" style={{ marginLeft: "auto", fontSize: 11 }}>
            <span className="plus">+{added}</span>
            <span className="minus">−{removed}</span>
          </span>
        </div>
      )}
      {!collapsed && (
        <>
          {fileThread && (
            <InlineThread comments={fileThread} composing={false} onCancel={() => {}} onSubmit={async () => {}} />
          )}
          {body()}
        </>
      )}
      {selectable && selected.size > 0 && (
        <div className="selection-bar">
          <span>
            {selected.size} line{selected.size === 1 ? "" : "s"} selected
          </span>
          {mode === "unstaged" && (
            <>
              <button className="btn btn-sm btn-primary" disabled={busy} onClick={() => apply(selected, "stage")}>
                Stage lines
              </button>
              <button className="btn btn-sm" disabled={busy} onClick={() => apply(selected, "discard")}>
                Discard lines
              </button>
            </>
          )}
          {mode === "staged" && (
            <button className="btn btn-sm btn-primary" disabled={busy} onClick={() => apply(selected, "unstage")}>
              Unstage lines
            </button>
          )}
          <button className="btn btn-sm btn-ghost" onClick={() => setSelected(new Set())}>
            Clear
          </button>
        </div>
      )}
    </div>
  );
}

function InlineThread({
  comments,
  composing,
  onSubmit,
  onCancel,
  onReplyOpen,
}: {
  comments: BbComment[];
  composing: boolean;
  onSubmit: (raw: string) => Promise<void>;
  onCancel: () => void;
  onReplyOpen?: () => void;
}) {
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const submit = async () => {
    if (!text.trim()) return;
    setBusy(true);
    try {
      await onSubmit(text);
      setText("");
    } catch (e) {
      toast.error("Could not post comment", errorMessage(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="inline-thread">
      {comments
        .filter((c) => !c.deleted)
        .map((c) => (
          <div key={c.id} className={`comment ${c.parent ? "reply" : ""}`}>
            <UserAvatar user={c.user} size={20} />
            <div className="grow">
              <div className="comment-head">
                <span className="who">{c.user?.display_name}</span>
                <span className="when">{relTime(c.created_on)}</span>
                {c.pending && <span className="badge draft">Pending</span>}
              </div>
              <Html html={c.content.html || c.content.raw} />
            </div>
          </div>
        ))}
      {composing ? (
        <div className="comment-composer">
          <textarea
            className="textarea"
            autoFocus
            rows={3}
            placeholder={comments.length ? "Reply…" : "Write a comment… (Markdown supported)"}
            value={text}
            onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) submit();
              if (e.key === "Escape") onCancel();
            }}
          />
          <div className="row">
            <button className="btn btn-sm btn-ghost" onClick={onCancel}>
              Cancel
            </button>
            <button className="btn btn-sm btn-primary" disabled={busy || !text.trim()} onClick={submit}>
              {comments.length ? "Reply" : "Comment"}
            </button>
          </div>
        </div>
      ) : (
        onReplyOpen &&
        comments.length > 0 && (
          <div className="comment-composer">
            <div className="row" style={{ justifyContent: "flex-start" }}>
              <button className="btn btn-sm btn-ghost" onClick={onReplyOpen}>
                Reply…
              </button>
            </div>
          </div>
        )
      )}
    </div>
  );
}
