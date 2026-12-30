import {
  ArrowDown,
  ArrowUp,
  Archive,
  ArchiveRestore,
  ChevronDown,
  FolderOpen,
  GitBranch,
  Plus,
  RefreshCw,
  Search,
  X,
  DownloadCloud,
  Workflow,
} from "lucide-react";
import { useApp } from "../store";
import { useStatus } from "../hooks/queries";
import { useBusy, useGitAction, useNetworkActions } from "../hooks/actions";
import { git } from "../lib/ipc";
import { openMenu } from "./ui";
import { openRepositoryDialog } from "./openRepo";
import { usePaletteMode } from "./CommandPalette";
import { useFlowDialog } from "./GitFlow";

export function TitleBar() {
  const tabs = useApp((s) => s.tabs);
  const active = useApp((s) => s.active);
  const setActive = useApp((s) => s.setActive);
  const closeRepo = useApp((s) => s.closeRepo);
  const setCloneOpen = useApp((s) => s.setCloneOpen);
  const setPalette = useApp((s) => s.setPalette);
  const { data: status } = useStatus(active);
  const net = useNetworkActions();
  const run = useGitAction();
  const ops = useBusy((s) => s.ops);
  const busyLabels = Object.values(ops).map((o) => o.label);
  const isBusy = (l: string) => busyLabels.includes(l);
  const setPaletteMode = usePaletteMode((s) => s.setInitial);

  const dirty = !!status && status.staged.length + status.unstaged.length > 0;

  return (
    <div className="titlebar" data-tauri-drag-region>
      <div className="tabs">
        {tabs.map((t) => (
          <button
            key={t.root}
            className={`tab ${t.root === active ? "active" : ""}`}
            onClick={() => setActive(t.root)}
            onAuxClick={(e) => e.button === 1 && closeRepo(t.root)}
            title={t.root}
          >
            <FolderOpen size={13} />
            <span className="ellipsis">{t.name}</span>
            {t.root === active && dirty && <span className="tab-dot" title="Uncommitted changes" />}
            <span
              className="tab-close"
              onClick={(e) => {
                e.stopPropagation();
                closeRepo(t.root);
              }}
            >
              <X size={12} />
            </span>
          </button>
        ))}
        <button
          className="icon-btn"
          title="Open or clone a repository"
          onClick={(e) =>
            openMenu(e, [
              { label: "Open repository…", icon: <FolderOpen size={13} />, hint: "⌘O", onClick: openRepositoryDialog },
              { label: "Clone from Bitbucket…", icon: <DownloadCloud size={13} />, onClick: () => setCloneOpen(true) },
            ])
          }
        >
          <Plus size={14} />
        </button>
      </div>
      <div className="drag" data-tauri-drag-region />
      {active && status && (
        <div className="toolbar">
          <button
            className="branch-pill"
            title="Switch branch (⌘B)"
            onClick={() => {
              setPaletteMode("@");
              setPalette(true);
            }}
          >
            <GitBranch size={13} />
            <span className="ellipsis">{status.branch ?? (status.oid ? `detached ${status.oid.slice(0, 7)}` : "no branch")}</span>
            <ChevronDown size={12} className="dim" />
          </button>
          <div className="tb-sep" />
          <button className="tb-btn" title="Fetch all remotes" onClick={net.fetch} disabled={isBusy("Fetch")}>
            <RefreshCw size={14} className={isBusy("Fetch") ? "spin" : ""} />
          </button>
          <button className="tb-btn" title="Pull" onClick={net.pull} disabled={isBusy("Pull")}>
            <ArrowDown size={14} />
            Pull
            {status.behind > 0 && <span className="count behind">{status.behind}</span>}
          </button>
          <button
            className="tb-btn"
            title={status.upstream ? `Push to ${status.upstream}` : "Push and set upstream"}
            onClick={() => net.push()}
            onContextMenu={(e) =>
              openMenu(e, [{ label: "Force push (with lease)…", danger: true, onClick: () => net.push(true) }])
            }
            disabled={isBusy("Push")}
          >
            <ArrowUp size={14} />
            Push
            {status.ahead > 0 && <span className="count">{status.ahead}</span>}
            {!status.upstream && status.branch && <span className="count" title="No upstream yet">new</span>}
          </button>
          <div className="tb-sep" />
          <button
            className="tb-btn"
            title="Stash all changes"
            disabled={!dirty}
            onClick={() => run("Stash", (r) => git.stash(r, "push", { includeUntracked: true }), { success: "Changes stashed" })}
          >
            <Archive size={14} />
          </button>
          <button
            className="tb-btn"
            title="Pop latest stash"
            disabled={status.stashCount === 0}
            onClick={() => run("Pop stash", (r) => git.stash(r, "pop"), { success: "Stash popped" })}
          >
            <ArchiveRestore size={14} />
            {status.stashCount > 0 && <span className="count" style={{ background: "var(--text-faint)" }}>{status.stashCount}</span>}
          </button>
          <div className="tb-sep" />
          <button className="tb-btn" title="Git-flow: start or finish a feature, release or hotfix" onClick={() => useFlowDialog.getState().open()}>
            <Workflow size={14} />
            Flow
          </button>
          <div className="tb-sep" />
        </div>
      )}
      <button
        className="search-btn"
        onClick={() => {
          setPaletteMode("");
          setPalette(true);
        }}
      >
        <Search size={13} />
        <span className="grow" style={{ textAlign: "left" }}>
          Search…
        </span>
        <span className="kbd">⌘P</span>
      </button>
    </div>
  );
}
