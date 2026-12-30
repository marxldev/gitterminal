import { useVirtualizer } from "@tanstack/react-virtual";
import { writeText } from "./clipboard";
import { openUrl } from "@tauri-apps/plugin-opener";
import { memo, useEffect, useMemo, useRef } from "react";
import {
  Cherry,
  Cloud,
  Copy,
  ExternalLink,
  GitBranchPlus,
  GitMerge,
  History,
  Monitor,
  RotateCcw,
  Tag as TagIcon,
  Undo2,
} from "lucide-react";
import { layoutGraph, laneColor, WIP_HASH, type GraphRow } from "../lib/graph";
import { compactLabels, parseDecorations } from "../lib/refs";
import { dayBucket, relTime, shortSha, fullDate } from "../lib/format";
import { pipelineStatus, type RunStatus } from "../lib/bitbucket";
import { git } from "../lib/ipc";
import type { BbPullRequest, Commit, Status } from "../lib/types";
import { useApp } from "../store";
import { useBitbucketRepo, useLog, usePipelines, usePullRequests, useStatus } from "../hooks/queries";
import { useGitAction } from "../hooks/actions";
import { Avatar, RunIcon } from "./common";
import { useTagDialog } from "./TagDialog";
import { Empty, Resizer, Spinner, confirmDialog, openMenu, promptDialog, type MenuItem } from "./ui";

const LANE_W = 14;
const ROW_H = 24;
const MAX_GRAPH_W = 220;

export function GraphView() {
  const repo = useApp((s) => s.active)!;
  const selected = useApp((s) => s.selected);
  const select = useApp((s) => s.select);
  const refsWidth = useApp((s) => s.graphColWidth);
  const setRefsWidth = useApp((s) => s.setGraphColWidth);
  const { data: commits, isLoading, error } = useLog(repo);
  const { data: status } = useStatus(repo);
  const bbRef = useBitbucketRepo(repo);
  const { data: pipelines } = usePipelines(bbRef);
  const { data: prs } = usePullRequests(bbRef, ["OPEN"]);

  const dirty = !!status && status.staged.length + status.unstaged.length + status.conflicted.length > 0;
  const headInList = !!status?.oid && !!commits?.some((c) => c.hash === status.oid);
  const showWip = dirty || !commits?.length;

  const rows = useMemo(() => {
    const list: (Commit | null)[] = commits ? [...commits] : [];
    if (showWip) list.unshift(null);
    return list;
  }, [commits, showWip]);

  const layout = useMemo(() => {
    const input = (commits ?? []).map((c) => ({ hash: c.hash, parents: c.parents }));
    if (showWip) input.unshift({ hash: WIP_HASH, parents: headInList && status?.oid ? [status.oid] : [] });
    return layoutGraph(input);
  }, [commits, showWip, headInList, status?.oid]);

  const ciBySha = useMemo(() => {
    const m = new Map<string, RunStatus>();
    for (const p of pipelines?.values ?? []) {
      const sha = p.target?.commit?.hash;
      if (sha && !m.has(sha)) m.set(sha, pipelineStatus(p.state));
    }
    return m;
  }, [pipelines]);

  const prByBranch = useMemo(() => {
    const m = new Map<string, BbPullRequest>();
    for (const pr of prs ?? []) m.set(pr.source.branch.name, pr);
    return m;
  }, [prs]);

  const graphW = Math.min(MAX_GRAPH_W, layout.width * LANE_W + 10);
  const scrollRef = useRef<HTMLDivElement>(null);
  const virt = useVirtualizer({
    count: rows.length,
    getScrollElement: () => scrollRef.current,
    estimateSize: () => ROW_H,
    overscan: 25,
  });

  const selectedIndex = rows.findIndex((c) => (c ? c.hash : WIP_HASH) === selected);

  // Keep the selection visible when it changes from elsewhere (sidebar, palette, parent links).
  useEffect(() => {
    if (selectedIndex >= 0) virt.scrollToIndex(selectedIndex, { align: "auto" });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedIndex]);

  // Select WIP (or HEAD) by default when nothing is selected.
  useEffect(() => {
    if (selected || rows.length === 0) return;
    select(rows[0] ? rows[0].hash : WIP_HASH);
  }, [rows, selected, select]);

  const onKey = (e: React.KeyboardEvent) => {
    if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
    e.preventDefault();
    const next = Math.max(0, Math.min(rows.length - 1, selectedIndex + (e.key === "ArrowDown" ? 1 : -1)));
    const c = rows[next];
    select(c ? c.hash : WIP_HASH);
    virt.scrollToIndex(next, { align: "auto" });
  };

  if (error) return <Empty title="Could not read history">{String((error as Error).message)}</Empty>;
  if (isLoading && !commits)
    return (
      <Empty title="Loading history…">
        <Spinner />
      </Empty>
    );

  return (
    <div className="graph">
      <div className="graph-header">
        <div style={{ width: graphW }}>Graph</div>
        <div style={{ width: refsWidth }}>
          Branch / Tag
          <Resizer onDrag={(dx) => setRefsWidth(refsWidth + dx)} />
        </div>
        <div className="c-msg">Commit</div>
        <div className="c-author">Author</div>
        <div className="c-date">When</div>
        <div className="c-sha">SHA</div>
        {bbRef && <div className="c-ci" title="Bitbucket Pipelines" />}
      </div>
      <div className="graph-body" ref={scrollRef} tabIndex={0} onKeyDown={onKey}>
        <div style={{ height: virt.getTotalSize(), position: "relative" }}>
          {virt.getVirtualItems().map((vi) => {
            const c = rows[vi.index];
            const prev = vi.index > 0 ? rows[vi.index - 1] : null;
            const bucket = c ? dayBucket(c.commitTime) : null;
            const showBucket = !!c && (!prev || dayBucket(prev.commitTime) !== bucket);
            return (
              <Row
                key={c ? c.hash : WIP_HASH}
                top={vi.start}
                commit={c}
                row={layout.rows[vi.index]}
                graphW={graphW}
                refsWidth={refsWidth}
                selected={(c ? c.hash : WIP_HASH) === selected}
                status={c ? undefined : status}
                ci={c ? ciBySha.get(c.hash) : undefined}
                showCi={!!bbRef}
                prByBranch={prByBranch}
                bucket={showBucket && vi.index > 0 ? bucket : null}
                onSelect={() => select(c ? c.hash : WIP_HASH)}
                headSha={status?.oid ?? null}
                bbHref={bbRef ? `https://bitbucket.org/${bbRef.workspace}/${bbRef.repo}` : null}
              />
            );
          })}
        </div>
      </div>
    </div>
  );
}

interface RowProps {
  top: number;
  commit: Commit | null;
  row: GraphRow;
  graphW: number;
  refsWidth: number;
  selected: boolean;
  status?: Status;
  ci?: RunStatus;
  showCi: boolean;
  prByBranch: Map<string, BbPullRequest>;
  bucket: string | null;
  onSelect: () => void;
  headSha: string | null;
  bbHref: string | null;
}

const Row = memo(function Row(p: RowProps) {
  const run = useGitAction();
  const { commit, row } = p;
  const color = laneColor(row.color);

  const labels = useMemo(() => (commit ? compactLabels(parseDecorations(commit.refs)) : []), [commit]);

  const menu = (e: React.MouseEvent) => {
    if (!commit) return;
    p.onSelect();
    const sha = commit.hash;
    const branchLabels = labels.filter((l) => l.kind === "local" || l.kind === "remote");
    const items: MenuItem[] = [
      {
        label: "Checkout this commit (detached)",
        icon: <Monitor size={13} />,
        onClick: () => run("Checkout", (r) => git.checkout(r, sha, "detached")),
      },
      {
        label: "Create branch here…",
        icon: <GitBranchPlus size={13} />,
        onClick: async () => {
          const res = await promptDialog({
            title: "Create branch",
            message: `Start point: ${shortSha(sha)} ${commit.subject}`,
            placeholder: "feature/my-branch",
            checkbox: "Check out after creating",
            confirmLabel: "Create",
          });
          if (res) run("Create branch", (r) => git.createBranch(r, res.value.trim(), sha, res.checked));
        },
      },
      {
        label: "Create tag here…",
        icon: <TagIcon size={13} />,
        onClick: () => useTagDialog.getState().open({ sha, label: commit.subject }),
      },
      ...branchLabels.map<MenuItem>((l) => ({
        label: `Merge ${l.name} into current branch`,
        icon: <GitMerge size={13} />,
        onClick: () => run("Merge", (r) => git.historyAction(r, "merge", l.name), { success: `Merged ${l.name}` }),
      })),
      { separator: true },
      {
        label: "Cherry-pick",
        icon: <Cherry size={13} />,
        onClick: () => run("Cherry-pick", (r) => git.historyAction(r, "cherry-pick", sha)),
      },
      {
        label: "Revert commit",
        icon: <Undo2 size={13} />,
        onClick: () => run("Revert", (r) => git.historyAction(r, "revert", sha)),
      },
      {
        label: "Rebase current branch onto this",
        icon: <History size={13} />,
        onClick: async () => {
          if (
            await confirmDialog({
              title: "Rebase current branch?",
              message: `Replays your branch's commits on top of ${shortSha(sha)}. Rewrites history of the current branch.`,
              confirmLabel: "Rebase",
            })
          )
            run("Rebase", (r) => git.historyAction(r, "rebase", sha));
        },
      },
      {
        label: "Reset current branch to here…",
        icon: <RotateCcw size={13} />,
        onClick: () => resetTo(sha),
      },
      { separator: true },
      { label: "Copy SHA", icon: <Copy size={13} />, onClick: () => writeText(sha) },
      { label: "Copy message", icon: <Copy size={13} />, onClick: () => writeText(commit.subject) },
      ...(p.bbHref
        ? [
            {
              label: "Open commit in Bitbucket",
              icon: <ExternalLink size={13} />,
              onClick: () => openUrl(`${p.bbHref}/commits/${sha}`),
            },
          ]
        : []),
    ];
    openMenu(e, items);
  };

  const resetTo = async (sha: string) => {
    const res = await promptDialog({
      title: "Reset current branch",
      message: (
        <>
          Type <b>soft</b> (keep changes staged), <b>mixed</b> (keep changes unstaged) or <b>hard</b> (discard all
          changes) to reset to {shortSha(sha)}.
        </>
      ),
      initial: "mixed",
      confirmLabel: "Reset",
    });
    if (!res) return;
    const mode = res.value.trim() as "soft" | "mixed" | "hard";
    if (!["soft", "mixed", "hard"].includes(mode)) return;
    if (
      mode === "hard" &&
      !(await confirmDialog({
        title: "Hard reset?",
        message: "All uncommitted changes will be lost. This cannot be undone.",
        confirmLabel: "Hard reset",
        danger: true,
      }))
    )
      return;
    run("Reset", (r) => git.historyAction(r, "reset", sha, mode));
  };

  const isHead = !!commit && commit.hash === p.headSha;

  return (
    <div
      className={`graph-row ${p.selected ? "selected" : ""} ${row.merge ? "dim-row" : ""} ${p.bucket ? "bucket-start" : ""}`}
      style={{ transform: `translateY(${p.top}px)`, height: ROW_H }}
      onMouseDown={p.onSelect}
      onContextMenu={menu}
      onDoubleClick={() => {
        const local = labels.find((l) => l.kind === "local" && !l.isHead);
        if (local) run("Checkout", (r) => git.checkout(r, local.name, "local"));
      }}
    >
      {p.bucket && (
        <span className="day-sep" style={{ top: 0, right: p.showCi ? 104 : 78 }}>
          {p.bucket}
        </span>
      )}
      <div className="c-graph" style={{ width: p.graphW }}>
        <GraphCell row={row} width={p.graphW} isHead={isHead} />
      </div>
      <div className="c-refs" style={{ width: p.refsWidth }}>
        {commit ? (
          <RefLabels labels={labels} color={color} prByBranch={p.prByBranch} />
        ) : (
          <span className="ref-label remote" style={{ color: "var(--accent)", borderColor: "var(--accent-soft)" }}>
            WIP
          </span>
        )}
      </div>
      <div className="c-msg">
        {commit ? (
          <span title={commit.subject}>{commit.subject}</span>
        ) : (
          <>
            <span className="wip-label">{p.status?.operation ? `${p.status.operation} in progress` : "Working directory"}</span>
            {p.status && (
              <span className="wip-meta">
                {p.status.staged.length > 0 && <span className="staged">{p.status.staged.length} staged</span>}
                {p.status.staged.length > 0 && p.status.unstaged.length > 0 && " · "}
                {p.status.unstaged.length > 0 && <span>{p.status.unstaged.length} unstaged</span>}
                {p.status.conflicted.length > 0 && (
                  <span style={{ color: "var(--red)" }}> · {p.status.conflicted.length} conflicts</span>
                )}
                {p.status.staged.length + p.status.unstaged.length + p.status.conflicted.length === 0 &&
                  "No commits yet"}
              </span>
            )}
          </>
        )}
      </div>
      <div className="c-author">
        {commit && (
          <>
            <Avatar name={commit.authorName} size={16} />
            <span className="ellipsis" title={commit.authorEmail}>
              {commit.authorName}
            </span>
          </>
        )}
      </div>
      <div className="c-date" title={commit ? fullDate(commit.commitTime) : ""}>
        {commit ? relTime(commit.commitTime) : "now"}
      </div>
      <div className="c-sha">{commit ? shortSha(commit.hash) : ""}</div>
      {p.showCi && <div className="c-ci">{p.ci && <RunIcon status={p.ci} size={13} />}</div>}
    </div>
  );
});

function RefLabels({
  labels,
  color,
  prByBranch,
}: {
  labels: ReturnType<typeof compactLabels>;
  color: string;
  prByBranch: Map<string, BbPullRequest>;
}) {
  if (labels.length === 0) return null;
  const first = labels[0];
  const rest = labels.length - 1;
  const pr = first.kind === "local" ? prByBranch.get(first.name) : first.kind === "remote" ? prByBranch.get(first.name.slice(first.name.indexOf("/") + 1)) : undefined;
  const title = labels
    .map((l) => (l.kind === "tag" ? `tag ${l.name}` : l.remotes.length ? `${l.name} (${l.remotes.join(", ")})` : l.name))
    .join("\n");
  return (
    <>
      <span
        className={`ref-label ${first.kind === "local" ? (first.isHead ? "head" : "local") : first.kind}`}
        style={{ ["--lane" as string]: color }}
        title={title}
      >
        {first.isHead && "✓ "}
        {first.name}
        {first.remotes.length > 0 && <Cloud size={10} style={{ opacity: 0.7, flexShrink: 0 }} />}
      </span>
      {pr && (
        <span className="ref-label pr" title={pr.title}>
          #{pr.id}
        </span>
      )}
      {rest > 0 && (
        <span className="ref-more" title={title}>
          +{rest}
        </span>
      )}
    </>
  );
}

const GraphCell = memo(function GraphCell({ row, width, isHead }: { row: GraphRow; width: number; isHead: boolean }) {
  const h = ROW_H;
  const x = (lane: number) => lane * LANE_W + LANE_W / 2 + 4;
  const y = (f: number) => f * h;
  const cx = x(row.col);
  const cy = h / 2;
  return (
    <svg width={width} height={h}>
      {row.segs.map((s, i) => {
        const x1 = x(s.x1);
        const x2 = x(s.x2);
        const y1 = y(s.y1);
        const y2 = y(s.y2);
        const d =
          x1 === x2
            ? `M${x1} ${y1}L${x2} ${y2}`
            : `M${x1} ${y1}C${x1} ${(y1 + y2) / 2} ${x2} ${(y1 + y2) / 2} ${x2} ${y2}`;
        return (
          <path
            key={i}
            d={d}
            stroke={laneColor(s.color)}
            strokeWidth={1.6}
            fill="none"
            strokeDasharray={s.dashed ? "2 3" : undefined}
          />
        );
      })}
      {row.wip ? (
        <circle cx={cx} cy={cy} r={4.5} fill="var(--bg)" stroke="var(--text-faint)" strokeWidth={1.5} strokeDasharray="2 2" />
      ) : row.merge ? (
        <circle cx={cx} cy={cy} r={3.5} fill="var(--bg)" stroke={laneColor(row.color)} strokeWidth={1.8} />
      ) : (
        <circle
          cx={cx}
          cy={cy}
          r={isHead ? 5 : 4}
          fill={laneColor(row.color)}
          stroke={isHead ? "var(--text)" : "none"}
          strokeWidth={isHead ? 1.5 : 0}
        />
      )}
    </svg>
  );
});
