import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { create } from "zustand";
import { openUrl, revealItemInDir } from "@tauri-apps/plugin-opener";
import {
  ArrowDown,
  ArrowUp,
  Cloud,
  DownloadCloud,
  FolderOpen,
  GitBranch,
  GitBranchPlus,
  GitCommitHorizontal,
  GitPullRequest,
  GitPullRequestCreate,
  Moon,
  Network,
  Play,
  RefreshCw,
  Rocket,
  Settings,
  Archive,
  ArchiveRestore,
  Tag as TagIcon,
  Workflow,
  X,
} from "lucide-react";
import { fuzzyFilter } from "../lib/fuzzy";
import { relTime, shortSha } from "../lib/format";
import { bb, errorMessage, git } from "../lib/ipc";
import { useApp } from "../store";
import { useBitbucketRepo, useFlowConfig, useLog, useRefs, useStatus } from "../hooks/queries";
import { useGitAction, useNetworkActions } from "../hooks/actions";
import { Modal, promptDialog, toast } from "./ui";
import { openRepositoryDialog } from "./openRepo";
import { queryClient } from "../queryClient";
import { useFlowDialog } from "./GitFlow";
import { useTagDialog } from "./TagDialog";
import { FLOW_KINDS, FLOW_LABEL, classifyBranch } from "../lib/flow";

export const usePaletteMode = create<{ initial: string; setInitial: (s: string) => void }>((set) => ({
  initial: "",
  setInitial: (initial) => set({ initial }),
}));

interface Item {
  id: string;
  group: string;
  label: string;
  hint?: string;
  icon?: ReactNode;
  keywords?: string;
  run: () => void;
}

export function CommandPalette() {
  const setPalette = useApp((s) => s.setPalette);
  const initial = usePaletteMode((s) => s.initial);
  const [q, setQ] = useState(initial);
  const [idx, setIdx] = useState(0);
  const listRef = useRef<HTMLDivElement>(null);
  const repo = useApp((s) => s.active);
  const { data: refs } = useRefs(repo);
  const { data: commits } = useLog(repo);
  const { data: status } = useStatus(repo);
  const bbRef = useBitbucketRepo(repo);
  const { data: flow } = useFlowConfig(repo);
  const run = useGitAction();
  const net = useNetworkActions();
  const app = useApp.getState;

  const close = () => setPalette(false);

  const commands: Item[] = useMemo(() => {
    const list: Item[] = [];
    const cmd = (label: string, icon: ReactNode, fn: () => void, hint?: string, keywords?: string) =>
      list.push({ id: `cmd:${label}`, group: "Commands", label, icon, run: fn, hint, keywords });

    if (repo) {
      cmd("Fetch all remotes", <RefreshCw size={14} />, net.fetch, undefined, "update sync");
      cmd("Pull", <ArrowDown size={14} />, net.pull);
      cmd("Push", <ArrowUp size={14} />, () => net.push());
      cmd("Force push (with lease)", <ArrowUp size={14} />, () => net.push(true));
      cmd("Stash changes", <Archive size={14} />, () => run("Stash", (r) => git.stash(r, "push", { includeUntracked: true })));
      cmd("Pop latest stash", <ArchiveRestore size={14} />, () => run("Pop stash", (r) => git.stash(r, "pop")));
      cmd("Create branch…", <GitBranchPlus size={14} />, async () => {
        const res = await promptDialog({
          title: "Create branch from HEAD",
          placeholder: "feature/my-branch",
          checkbox: "Check out after creating",
          confirmLabel: "Create",
        });
        if (res) run("Create branch", (r) => git.createBranch(r, res.value.trim(), null, res.checked));
      });
      for (const kind of FLOW_KINDS) {
        cmd(`Git-flow: Start ${FLOW_LABEL[kind].toLowerCase()}…`, <Workflow size={14} />, () =>
          useFlowDialog.getState().open({ mode: "start", kind }),
        undefined, "gitflow flow branch");
      }
      const current = status?.branch && flow ? classifyBranch(status.branch, flow) : null;
      if (current && status?.branch) {
        const branch = status.branch;
        cmd(`Git-flow: Finish ${FLOW_LABEL[current.kind].toLowerCase()} ${current.name}…`, <Workflow size={14} />, () =>
          useFlowDialog.getState().open({ mode: "finish", branch }),
        undefined, "gitflow flow");
      }
      cmd("Git-flow…", <Workflow size={14} />, () => useFlowDialog.getState().open(), undefined, "gitflow flow settings");
      if (status?.oid) {
        const oid = status.oid;
        cmd("Create tag on HEAD…", <TagIcon size={14} />, () =>
          useTagDialog.getState().open({ sha: oid, label: status.branch ?? "HEAD" }),
        undefined, "version release");
      }
      cmd("Go to commit graph", <Network size={14} />, () => app().setView("graph"), "⌘1");
      cmd("Commit staged changes…", <GitCommitHorizontal size={14} />, () => {
        app().setView("graph");
        app().select("__WIP__");
        setTimeout(() => window.dispatchEvent(new Event("gitterminal:focus-commit")), 50);
      });
      cmd("Reveal repository in Finder", <FolderOpen size={14} />, () => revealItemInDir(repo));
      cmd("Close repository tab", <X size={14} />, () => app().closeRepo(repo), "⌘W");
    }
    if (bbRef) {
      cmd("Go to pull requests", <GitPullRequest size={14} />, () => app().setView("prs"), "⌘2");
      cmd("Go to pipelines", <Rocket size={14} />, () => app().setView("pipelines"), "⌘3");
      cmd("Create pull request…", <GitPullRequestCreate size={14} />, () => app().setCreatePrOpen(true));
      if (status?.branch) {
        const branch = status.branch;
        cmd(`Run pipeline for ${branch}`, <Play size={14} />, async () => {
          try {
            await bb.runPipeline(bbRef, { type: "pipeline_ref_target", ref_type: "branch", ref_name: branch });
            toast.success(`Pipeline started for ${branch}`);
            queryClient.invalidateQueries({ queryKey: ["bb", "pipelines"] });
            app().setView("pipelines");
          } catch (e) {
            toast.error("Could not start pipeline", errorMessage(e));
          }
        });
      }
      cmd("Open repository in Bitbucket", <Cloud size={14} />, () =>
        openUrl(`https://bitbucket.org/${bbRef.workspace}/${bbRef.repo}`),
      );
    }
    cmd("Open repository…", <FolderOpen size={14} />, openRepositoryDialog, "⌘O");
    cmd("Clone from Bitbucket…", <DownloadCloud size={14} />, () => app().setCloneOpen(true));
    cmd("Toggle light / dark theme", <Moon size={14} />, () =>
      app().updateSettings({ theme: app().settings.theme === "dark" ? "light" : "dark" }),
    );
    cmd("Settings", <Settings size={14} />, () => app().setSettingsOpen(true), "⌘,");
    return list;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [repo, bbRef, status?.branch, status?.oid, flow]);

  const branches: Item[] = useMemo(() => {
    if (!refs) return [];
    const locals = refs.local.map<Item>((b) => ({
      id: `b:${b.fullName}`,
      group: "Branches",
      label: b.name,
      hint: b.isHead ? "current" : relTime(b.commitTime),
      icon: <GitBranch size={14} />,
      run: () => !b.isHead && run("Checkout", (r) => git.checkout(r, b.name, "local")),
    }));
    const localNames = new Set(refs.local.map((b) => b.name));
    const remotes = refs.remote
      .filter((b) => !localNames.has(b.name.slice(b.name.indexOf("/") + 1)))
      .map<Item>((b) => ({
        id: `r:${b.fullName}`,
        group: "Remote branches",
        label: b.name,
        hint: relTime(b.commitTime),
        icon: <Cloud size={14} />,
        run: () => run("Checkout", (r) => git.checkout(r, b.name, "remote")),
      }));
    return [...locals, ...remotes];
  }, [refs, run]);

  const commitItems: Item[] = useMemo(
    () =>
      (commits ?? []).map((c) => ({
        id: `c:${c.hash}`,
        group: "Commits",
        label: c.subject,
        hint: `${shortSha(c.hash)} · ${c.authorName} · ${relTime(c.commitTime)}`,
        keywords: `${c.hash} ${c.authorName}`,
        icon: <GitCommitHorizontal size={14} />,
        run: () => {
          app().setView("graph");
          app().select(c.hash);
        },
      })),
    [commits, app],
  );

  const results = useMemo(() => {
    const key = (i: Item) => `${i.label} ${i.keywords ?? ""}`;
    if (q.startsWith("@")) return fuzzyFilter(branches, q.slice(1), key, 80);
    if (q.startsWith("#")) return fuzzyFilter(commitItems, q.slice(1), key, 80);
    if (q.startsWith(">")) return fuzzyFilter(commands, q.slice(1), key, 80);
    if (!q.trim()) return [...commands.slice(0, 8), ...branches.slice(0, 8)];
    return [
      ...fuzzyFilter(commands, q, key, 8),
      ...fuzzyFilter(branches, q, key, 10),
      ...fuzzyFilter(commitItems, q, key, 12),
    ];
  }, [q, commands, branches, commitItems]);

  useEffect(() => setIdx(0), [q]);
  useEffect(() => {
    listRef.current?.querySelector(".palette-item.on")?.scrollIntoView({ block: "nearest" });
  }, [idx]);

  const choose = (i: Item | undefined) => {
    if (!i) return;
    close();
    i.run();
  };

  let lastGroup = "";
  return (
    <Modal onClose={close} width={600} className="palette">
      <input
        className="palette-input"
        autoFocus
        value={q}
        placeholder="Type a command, @ for branches, # for commits"
        onChange={(e) => setQ(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "ArrowDown") {
            e.preventDefault();
            setIdx((i) => Math.min(results.length - 1, i + 1));
          } else if (e.key === "ArrowUp") {
            e.preventDefault();
            setIdx((i) => Math.max(0, i - 1));
          } else if (e.key === "Enter") {
            e.preventDefault();
            choose(results[idx]);
          }
        }}
      />
      <div className="palette-list" ref={listRef}>
        {results.length === 0 && <div className="diff-note">No matches.</div>}
        {results.map((it, i) => {
          const header = it.group !== lastGroup ? it.group : null;
          lastGroup = it.group;
          return (
            <div key={it.id}>
              {header && <div className="palette-group">{header}</div>}
              <div
                className={`palette-item ${i === idx ? "on" : ""}`}
                onMouseMove={() => setIdx(i)}
                onClick={() => choose(it)}
              >
                <span className="pi-icon">{it.icon}</span>
                <span className="ellipsis grow">{it.label}</span>
                {it.hint && <span className="faint ellipsis" style={{ maxWidth: 260 }}>{it.hint}</span>}
              </div>
            </div>
          );
        })}
      </div>
      <div className="palette-hint">
        <span>↑↓ navigate</span>
        <span>↵ run</span>
        <span>@ branches</span>
        <span># commits</span>
        <span>&gt; commands</span>
      </div>
    </Modal>
  );
}
