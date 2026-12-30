import { useQuery } from "@tanstack/react-query";
import { useEffect } from "react";
import { ArrowLeft, Minus, Plus, Undo2, FoldVertical, UnfoldVertical } from "lucide-react";
import { git } from "../lib/ipc";
import { shortSha } from "../lib/format";
import type { DiffTarget } from "../lib/types";
import { useApp } from "../store";
import { useGitAction } from "../hooks/actions";
import { useInvalidateRepo } from "../hooks/queries";
import { DiffViewer, type ApplyOp } from "./DiffViewer";
import { Empty, Spinner, confirmDialog } from "./ui";

export function DiffPane({ target }: { target: DiffTarget }) {
  const repo = useApp((s) => s.active)!;
  const settings = useApp((s) => s.settings);
  const update = useApp((s) => s.updateSettings);
  const showDiff = useApp((s) => s.showDiff);
  const run = useGitAction();
  const invalidate = useInvalidateRepo();
  const ctx = settings.contextLines;

  const q = useQuery({
    queryKey: ["diff", repo, target, ctx],
    queryFn: () =>
      target.kind === "working"
        ? git.diffWorking(repo, target.path, target.oldPath, target.area, ctx)
        : git.diffCommitFile(repo, target.sha, target.parent, target.path, target.oldPath, ctx),
    staleTime: target.kind === "commit" ? Infinity : 1000,
    refetchInterval: target.kind === "working" ? 4000 : false,
  });

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !(e.target as HTMLElement).closest("input,textarea")) showDiff(null);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [showDiff]);

  const onApply = async (patch: string, op: ApplyOp) => {
    await git.applyPatch(repo, patch, op !== "discard", op !== "stage");
    invalidate(repo);
  };

  const mode = target.kind === "working" && target.area === "unstaged" ? "unstaged" : target.kind === "working" && target.area === "staged" ? "staged" : "readonly";

  return (
    <div className="diff-view">
      <div className="diff-toolbar">
        <button className="icon-btn" title="Back to graph (Esc)" onClick={() => showDiff(null)}>
          <ArrowLeft size={15} />
        </button>
        <span className="path mono ellipsis">
          {target.oldPath && target.oldPath !== target.path ? `${target.oldPath} → ` : ""}
          {target.path}
        </span>
        <span className="badge">
          {target.kind === "working" ? target.area : `commit ${shortSha(target.sha)}`}
        </span>
        <span className="grow" />
        <button
          className="icon-btn"
          title="Less context"
          disabled={ctx <= 0}
          onClick={() => update({ contextLines: Math.max(0, ctx - 3) })}
        >
          <FoldVertical size={14} />
        </button>
        <button className="icon-btn" title="More context" onClick={() => update({ contextLines: ctx + 5 })}>
          <UnfoldVertical size={14} />
        </button>
        <div className="segmented">
          <button className={settings.diffMode === "unified" ? "on" : ""} onClick={() => update({ diffMode: "unified" })}>
            Unified
          </button>
          <button className={settings.diffMode === "split" ? "on" : ""} onClick={() => update({ diffMode: "split" })}>
            Split
          </button>
        </div>
        {target.kind === "working" && target.area !== "staged" && target.area !== "conflicted" && (
          <>
            <button
              className="btn btn-sm"
              onClick={async () => {
                const ok = await confirmDialog({
                  title: "Discard all changes to this file?",
                  message: target.area === "untracked" ? "The file is moved to the Trash." : "This cannot be undone.",
                  confirmLabel: "Discard",
                  danger: true,
                });
                if (!ok) return;
                await run("Discard", (r) =>
                  target.area === "untracked" ? git.discard(r, [], [target.path]) : git.discard(r, [target.path], []),
                );
                showDiff(null);
              }}
            >
              <Undo2 size={12} /> Discard file
            </button>
            <button className="btn btn-sm btn-primary" onClick={() => run("Stage", (r) => git.stage(r, [target.path]))}>
              <Plus size={12} /> Stage file
            </button>
          </>
        )}
        {target.kind === "working" && target.area === "staged" && (
          <button className="btn btn-sm" onClick={() => run("Unstage", (r) => git.unstage(r, [target.path]))}>
            <Minus size={12} /> Unstage file
          </button>
        )}
      </div>
      <div className="diff-scroll">
        {q.isLoading ? (
          <Empty title="Loading diff…">
            <Spinner />
          </Empty>
        ) : q.error ? (
          <Empty title="Could not load diff">{String((q.error as Error).message)}</Empty>
        ) : (
          <DiffViewer text={q.data ?? ""} mode={mode} split={settings.diffMode === "split"} onApply={onApply} />
        )}
      </div>
    </div>
  );
}
