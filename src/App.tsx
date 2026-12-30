import { useEffect } from "react";
import { useApp } from "./store";
import { WIP_HASH } from "./lib/graph";
import { useProgressListener } from "./hooks/actions";
import { usePipelineNotifications } from "./hooks/notifications";
import { useStatus } from "./hooks/queries";
import { TitleBar } from "./components/TitleBar";
import { Rail } from "./components/Rail";
import { Sidebar } from "./components/Sidebar";
import { GraphView } from "./components/GraphView";
import { DiffPane } from "./components/DiffPane";
import { ChangesPanel } from "./components/ChangesPanel";
import { CommitPanel } from "./components/CommitPanel";
import { StatusBar } from "./components/StatusBar";
import { Welcome } from "./components/Welcome";
import { CommandPalette, usePaletteMode } from "./components/CommandPalette";
import { SettingsModal } from "./components/Settings";
import { CloneDialog } from "./components/CloneDialog";
import { PullRequestsView } from "./components/bitbucket/PullRequestsView";
import { PipelinesView } from "./components/bitbucket/PipelinesView";
import { CreatePullRequest } from "./components/bitbucket/CreatePullRequest";
import { TagDialogHost } from "./components/TagDialog";
import { GitFlowDialogHost } from "./components/GitFlow";
import { ContextMenuHost, DialogHost, Empty, Resizer, Toasts } from "./components/ui";
import { openRepositoryDialog, openRepositoryPath } from "./components/openRepo";
import { git } from "./lib/ipc";
import { useBitbucketRepo } from "./hooks/queries";

function useShortcuts() {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const s = useApp.getState();
      const mod = e.metaKey || e.ctrlKey;
      if (mod && (e.key === "p" || e.key === "k")) {
        e.preventDefault();
        usePaletteMode.getState().setInitial("");
        s.setPalette(!s.palette);
      } else if (mod && e.key === "b") {
        e.preventDefault();
        usePaletteMode.getState().setInitial("@");
        s.setPalette(true);
      } else if (mod && e.key === "o") {
        e.preventDefault();
        openRepositoryDialog();
      } else if (mod && e.key === ",") {
        e.preventDefault();
        s.setSettingsOpen(true);
      } else if (mod && ["1", "2", "3"].includes(e.key) && s.active) {
        e.preventDefault();
        s.setView((["graph", "prs", "pipelines"] as const)[Number(e.key) - 1]);
      } else if (e.ctrlKey && e.key === "Tab" && s.tabs.length > 1) {
        e.preventDefault();
        const i = s.tabs.findIndex((t) => t.root === s.active);
        const next = (i + (e.shiftKey ? -1 : 1) + s.tabs.length) % s.tabs.length;
        s.setActive(s.tabs[next].root);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);
}

export default function App() {
  const theme = useApp((s) => s.settings.theme);
  const active = useApp((s) => s.active);
  const palette = useApp((s) => s.palette);
  const settingsOpen = useApp((s) => s.settingsOpen);
  const cloneOpen = useApp((s) => s.cloneOpen);
  const createPrOpen = useApp((s) => s.createPrOpen);
  const bbRef = useBitbucketRepo(active);

  useEffect(() => {
    document.documentElement.dataset.theme = theme;
  }, [theme]);

  useProgressListener();
  usePipelineNotifications();
  useShortcuts();

  // `gitterminal /path/to/repo` opens that repository.
  useEffect(() => {
    git
      .launchPaths()
      .then((paths) => paths.forEach((p) => openRepositoryPath(p)))
      .catch(() => {});
  }, []);

  return (
    <div className="app">
      <TitleBar />
      <div className="main">{active ? <Workspace key={active} repo={active} /> : <Welcome />}</div>
      <StatusBar />
      {palette && <CommandPalette />}
      {settingsOpen && <SettingsModal />}
      {cloneOpen && <CloneDialog />}
      {createPrOpen && bbRef && <CreatePullRequest />}
      <TagDialogHost />
      <GitFlowDialogHost />
      <DialogHost />
      <ContextMenuHost />
      <Toasts />
    </div>
  );
}

function Workspace({ repo }: { repo: string }) {
  const view = useApp((s) => s.view);
  const diff = useApp((s) => s.diff);
  const selected = useApp((s) => s.selected);
  const sidebarWidth = useApp((s) => s.sidebarWidth);
  const panelWidth = useApp((s) => s.panelWidth);
  const setSidebarWidth = useApp((s) => s.setSidebarWidth);
  const setPanelWidth = useApp((s) => s.setPanelWidth);
  const closeRepo = useApp((s) => s.closeRepo);
  const { error } = useStatus(repo);

  if (error) {
    return (
      <Empty title="Repository unavailable">
        {(error as Error).message}
        <div style={{ marginTop: 12 }}>
          <button className="btn" onClick={() => closeRepo(repo)}>
            Close tab
          </button>
        </div>
      </Empty>
    );
  }

  return (
    <>
      <Rail />
      {view === "graph" && (
        <>
          <aside className="sidebar" style={{ width: sidebarWidth }}>
            <Sidebar />
            <Resizer onDrag={(dx) => setSidebarWidth(useApp.getState().sidebarWidth + dx)} />
          </aside>
          <main className="center">{diff ? <DiffPane target={diff} /> : <GraphView />}</main>
          <aside className="panel" style={{ width: panelWidth }}>
            <Resizer side="left" onDrag={(dx) => setPanelWidth(useApp.getState().panelWidth - dx)} />
            {selected === WIP_HASH ? <ChangesPanel /> : selected ? <CommitPanel sha={selected} /> : null}
          </aside>
        </>
      )}
      {view === "prs" && (
        <main className="center">
          <PullRequestsView />
        </main>
      )}
      {view === "pipelines" && (
        <main className="center">
          <PipelinesView />
        </main>
      )}
    </>
  );
}
