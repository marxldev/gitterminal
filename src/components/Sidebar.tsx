import { useMemo, useState, type ReactNode } from "react";
import {
  Archive,
  ChevronDown,
  CloudOff,
  CloudUpload,
  ChevronRight,
  Cloud,
  Copy,
  Folder,
  GitBranch,
  GitMerge,
  GitPullRequestCreate,
  History,
  Pencil,
  Plus,
  Tag as TagIcon,
  Trash2,
  Workflow,
} from "lucide-react";
import { git } from "../lib/ipc";
import type { Branch, Refs } from "../lib/types";
import { useApp } from "../store";
import { useBitbucketRepo, useFlowConfig, usePullRequests, useRefs, useStatus } from "../hooks/queries";
import { useGitAction, useNetworkActions } from "../hooks/actions";
import { relTime } from "../lib/format";
import { confirmDialog, openMenu, promptDialog, type MenuItem } from "./ui";
import { writeText } from "./clipboard";
import { useTagDialog } from "./TagDialog";
import { useFlowDialog } from "./GitFlow";
import { FLOW_LABEL, classifyBranch } from "../lib/flow";

interface TreeNode {
  name: string;
  path: string;
  children: Map<string, TreeNode>;
  branch?: Branch;
}

function buildTree(branches: Branch[], strip = 0): TreeNode {
  const root: TreeNode = { name: "", path: "", children: new Map() };
  for (const b of branches) {
    const parts = b.name.split("/").slice(strip);
    let node = root;
    parts.forEach((part, i) => {
      const path = parts.slice(0, i + 1).join("/");
      if (!node.children.has(part)) node.children.set(part, { name: part, path, children: new Map() });
      node = node.children.get(part)!;
      if (i === parts.length - 1) node.branch = b;
    });
  }
  return root;
}

export function Sidebar() {
  const repo = useApp((s) => s.active)!;
  const { data: refs } = useRefs(repo);
  const { data: status } = useStatus(repo);
  const { data: flow } = useFlowConfig(repo);
  const [filter, setFilter] = useState("");
  const select = useApp((s) => s.select);
  const setView = useApp((s) => s.setView);
  const selected = useApp((s) => s.selected);
  const run = useGitAction();
  const net = useNetworkActions();
  const bbRef = useBitbucketRepo(repo);
  const { data: prs } = usePullRequests(bbRef, ["OPEN"]);
  const prByBranch = useMemo(() => new Map((prs ?? []).map((p) => [p.source.branch.name, p])), [prs]);
  const setCreatePrOpen = useApp((s) => s.setCreatePrOpen);

  const f = filter.trim().toLowerCase();
  const filtered = useMemo<Refs | null>(() => {
    if (!refs) return null;
    const m = (s: string) => !f || s.toLowerCase().includes(f);
    return {
      ...refs,
      local: refs.local.filter((b) => m(b.name)),
      remote: refs.remote.filter((b) => m(b.name)),
      tags: refs.tags.filter((t) => m(t.name)),
      stashes: refs.stashes.filter((s) => m(s.message)),
    };
  }, [refs, f]);

  if (!filtered) return null;
  const goto = (sha: string) => {
    setView("graph");
    select(sha);
  };

  const localMenu = (e: React.MouseEvent, b: Branch) => {
    const flowBranch = flow ? classifyBranch(b.name, flow) : null;
    const items: MenuItem[] = [
      ...(flowBranch
        ? [
            {
              label: `Finish ${FLOW_LABEL[flowBranch.kind].toLowerCase()} ${flowBranch.name}…`,
              icon: <Workflow size={13} />,
              onClick: () => useFlowDialog.getState().open({ mode: "finish", branch: b.name }),
            },
            { separator: true },
          ]
        : []),
      {
        label: `Checkout ${b.name}`,
        icon: <GitBranch size={13} />,
        disabled: b.isHead,
        onClick: () => run("Checkout", (r) => git.checkout(r, b.name, "local")),
      },
      {
        label: `Merge ${b.name} into current`,
        icon: <GitMerge size={13} />,
        disabled: b.isHead,
        onClick: () => run("Merge", (r) => git.historyAction(r, "merge", b.name), { success: `Merged ${b.name}` }),
      },
      {
        label: `Rebase current onto ${b.name}`,
        icon: <History size={13} />,
        disabled: b.isHead,
        onClick: () => run("Rebase", (r) => git.historyAction(r, "rebase", b.name)),
      },
      { separator: true },
      {
        label: "New branch from here…",
        icon: <Plus size={13} />,
        onClick: async () => {
          const res = await promptDialog({
            title: "Create branch",
            message: `Start point: ${b.name}`,
            placeholder: "feature/my-branch",
            checkbox: "Check out after creating",
            confirmLabel: "Create",
          });
          if (res) run("Create branch", (r) => git.createBranch(r, res.value.trim(), b.name, res.checked));
        },
      },
      ...(bbRef
        ? [
            {
              label: prByBranch.has(b.name) ? `Open PR #${prByBranch.get(b.name)!.id}` : "Create pull request…",
              icon: <GitPullRequestCreate size={13} />,
              onClick: () => {
                const pr = prByBranch.get(b.name);
                if (pr) {
                  useApp.getState().setView("prs");
                  useApp.getState().selectPr(pr.id);
                } else setCreatePrOpen(true);
              },
            } as MenuItem,
          ]
        : []),
      {
        label: "Rename…",
        icon: <Pencil size={13} />,
        onClick: async () => {
          const res = await promptDialog({ title: "Rename branch", initial: b.name, confirmLabel: "Rename" });
          if (res && res.value.trim() !== b.name) run("Rename", (r) => git.renameBranch(r, b.name, res.value.trim()));
        },
      },
      { label: "Copy name", icon: <Copy size={13} />, onClick: () => writeText(b.name) },
      { separator: true },
      {
        label: `Delete ${b.name}…`,
        icon: <Trash2 size={13} />,
        danger: true,
        disabled: b.isHead,
        onClick: async () => {
          const unmerged = b.ahead > 0 || !b.upstream;
          const ok = await confirmDialog({
            title: `Delete branch ${b.name}?`,
            message: unmerged
              ? "This branch may contain commits that exist nowhere else. They will be unreachable after deletion."
              : "The local branch is removed. Its remote branch is kept.",
            confirmLabel: "Delete",
            danger: true,
          });
          if (ok) run("Delete branch", (r) => git.deleteBranch(r, b.name, true));
        },
      },
    ];
    openMenu(e, items);
  };

  const remoteMenu = (e: React.MouseEvent, b: Branch) => {
    openMenu(e, [
      {
        label: `Checkout ${b.name}`,
        icon: <GitBranch size={13} />,
        onClick: () => run("Checkout", (r) => git.checkout(r, b.name, "remote")),
      },
      {
        label: `Merge ${b.name} into current`,
        icon: <GitMerge size={13} />,
        onClick: () => run("Merge", (r) => git.historyAction(r, "merge", b.name)),
      },
      { label: "Copy name", icon: <Copy size={13} />, onClick: () => writeText(b.name) },
      { separator: true },
      {
        label: `Delete ${b.name} on remote…`,
        icon: <Trash2 size={13} />,
        danger: true,
        onClick: async () => {
          const ok = await confirmDialog({
            title: `Delete ${b.name} on the remote?`,
            message: "The branch is deleted on the server for everyone. Open pull requests from it will be affected.",
            confirmLabel: "Delete remote branch",
            danger: true,
          });
          if (ok) net.deleteRemoteBranch(b.name);
        },
      },
    ]);
  };

  const renderTree = (node: TreeNode, depth: number, kind: "local" | "remote"): ReactNode[] => {
    const entries = [...node.children.values()].sort((a, b) => {
      const af = a.children.size > 0 && !a.branch;
      const bf = b.children.size > 0 && !b.branch;
      if (af !== bf) return af ? -1 : 1;
      return a.name.localeCompare(b.name);
    });
    return entries.map((n) => {
      if (n.children.size > 0 && !n.branch) {
        return (
          <Folderish key={n.path} name={n.name} depth={depth} forceOpen={!!f}>
            {renderTree(n, depth + 1, kind)}
          </Folderish>
        );
      }
      const b = n.branch!;
      const pr = kind === "local" ? prByBranch.get(b.name) : undefined;
      return (
        <button
          key={b.fullName}
          className={`tree-item ${b.isHead ? "head" : ""} ${selected === b.sha ? "active" : ""}`}
          style={{ paddingLeft: 10 + depth * 14 }}
          onClick={() => goto(b.sha)}
          onDoubleClick={() =>
            !b.isHead && run("Checkout", (r) => git.checkout(r, b.name, kind === "local" ? "local" : "remote"))
          }
          onContextMenu={(e) => (kind === "local" ? localMenu(e, b) : remoteMenu(e, b))}
          title={`${b.name}\n${b.subject}\n${relTime(b.commitTime)}`}
        >
          <span className="ti-icon">
            <GitBranch size={13} />
          </span>
          <span className="ti-label ellipsis">{n.name}</span>
          <span className="ti-meta">
            {pr && <span className="ref-label pr" style={{ height: 16, fontSize: 10 }}>#{pr.id}</span>}
            {(b.ahead > 0 || b.behind > 0) && (
              <span className="ab">
                {b.ahead > 0 && <span className="up">↑{b.ahead}</span>}
                {b.behind > 0 && <span className="down">↓{b.behind}</span>}
              </span>
            )}
            {b.gone && <span title="Upstream branch is gone">⊘</span>}
          </span>
        </button>
      );
    });
  };

  const remotesByName = new Map<string, Branch[]>();
  for (const b of filtered.remote) {
    const r = b.name.split("/")[0];
    remotesByName.set(r, [...(remotesByName.get(r) ?? []), b]);
  }

  return (
    <>
      <div className="sidebar-filter">
        <input
          className="input"
          placeholder="Filter branches, tags…"
          value={filter}
          onChange={(e) => setFilter(e.target.value)}
        />
      </div>
      <Section
        title="Local branches"
        count={filtered.local.length}
        actions={
          <button
            className="icon-btn"
            title="New branch"
            onClick={async (e) => {
              e.stopPropagation();
              const res = await promptDialog({
                title: "Create branch from HEAD",
                placeholder: "feature/my-branch",
                checkbox: "Check out after creating",
                confirmLabel: "Create",
              });
              if (res) run("Create branch", (r) => git.createBranch(r, res.value.trim(), null, res.checked));
            }}
          >
            <Plus size={13} />
          </button>
        }
      >
        {renderTree(buildTree(filtered.local), 0, "local")}
      </Section>
      <Section title="Remotes" count={filtered.remotes.length} defaultOpen={!!f}>
        {[...remotesByName.entries()].map(([name, branches]) => (
          <Folderish key={name} name={name} depth={0} icon={<Cloud size={13} />} forceOpen={!!f}>
            {renderTree(buildTree(branches, 1), 1, "remote")}
          </Folderish>
        ))}
      </Section>
      <Section
        title="Tags"
        count={filtered.tags.length}
        defaultOpen={false}
        actions={
          status?.oid ? (
            <button
              className="icon-btn"
              title="Create tag on HEAD"
              onClick={(e) => {
                e.stopPropagation();
                const head = refs?.local.find((b) => b.isHead);
                useTagDialog.getState().open({ sha: status.oid!, label: head ? `${head.name} · ${head.subject}` : "HEAD" });
              }}
            >
              <Plus size={13} />
            </button>
          ) : undefined
        }
      >
        {[...filtered.tags]
          .sort((a, b) => b.name.localeCompare(a.name, undefined, { numeric: true }))
          .map((t) => (
            <button
              key={t.name}
              className={`tree-item ${selected === t.sha ? "active" : ""}`}
              style={{ paddingLeft: 10 }}
              onClick={() => goto(t.sha)}
              onContextMenu={(e) =>
                openMenu(e, [
                  { label: "Checkout tag (detached)", onClick: () => run("Checkout", (r) => git.checkout(r, t.name, "detached")) },
                  { label: "Copy name", icon: <Copy size={13} />, onClick: () => writeText(t.name) },
                  ...(filtered.remotes.length
                    ? [
                        { separator: true },
                        {
                          label: `Push to ${net.primaryRemote()}`,
                          icon: <CloudUpload size={13} />,
                          onClick: () => net.pushTag(t.name),
                        },
                      ]
                    : []),
                  { separator: true },
                  {
                    label: "Delete local tag…",
                    danger: true,
                    icon: <Trash2 size={13} />,
                    onClick: async () => {
                      if (
                        await confirmDialog({
                          title: `Delete tag ${t.name}?`,
                          message: "Only your local copy is deleted. The tag stays on the remote if it was pushed.",
                          confirmLabel: "Delete",
                          danger: true,
                        })
                      )
                        run("Delete tag", (r) => git.deleteTag(r, t.name));
                    },
                  },
                  ...(filtered.remotes.length
                    ? [
                        {
                          label: `Delete on ${net.primaryRemote()}…`,
                          danger: true,
                          icon: <CloudOff size={13} />,
                          onClick: async () => {
                            if (
                              await confirmDialog({
                                title: `Delete tag ${t.name} on ${net.primaryRemote()}?`,
                                message: "The tag is removed on the server for everyone. Your local tag is kept.",
                                confirmLabel: "Delete remote tag",
                                danger: true,
                              })
                            )
                              net.deleteRemoteTag(t.name);
                          },
                        },
                        {
                          label: "Delete everywhere…",
                          danger: true,
                          icon: <Trash2 size={13} />,
                          onClick: async () => {
                            if (
                              await confirmDialog({
                                title: `Delete tag ${t.name} locally and on ${net.primaryRemote()}?`,
                                message: "The tag is removed on the server for everyone and from this repository.",
                                confirmLabel: "Delete everywhere",
                                danger: true,
                              })
                            ) {
                              if (await net.deleteRemoteTag(t.name)) run("Delete tag", (r) => git.deleteTag(r, t.name));
                            }
                          },
                        },
                      ]
                    : []),
                ] as MenuItem[])
              }
            >
              <span className="ti-icon">
                <TagIcon size={13} />
              </span>
              <span className="ti-label ellipsis">{t.name}</span>
            </button>
          ))}
      </Section>
      <Section title="Stashes" count={filtered.stashes.length} defaultOpen={filtered.stashes.length > 0}>
        {filtered.stashes.map((s) => (
          <button
            key={s.name}
            className={`tree-item ${selected === s.sha ? "active" : ""}`}
            style={{ paddingLeft: 10 }}
            onClick={() => goto(s.sha)}
            title={`${s.name}\n${s.message}`}
            onContextMenu={(e) =>
              openMenu(e, [
                { label: "Apply", onClick: () => run("Apply stash", (r) => git.stash(r, "apply", { name: s.name })) },
                { label: "Pop", onClick: () => run("Pop stash", (r) => git.stash(r, "pop", { name: s.name })) },
                { separator: true },
                {
                  label: "Drop…",
                  danger: true,
                  icon: <Trash2 size={13} />,
                  onClick: async () => {
                    if (
                      await confirmDialog({
                        title: `Drop ${s.name}?`,
                        message: "The stashed changes are deleted.",
                        confirmLabel: "Drop",
                        danger: true,
                      })
                    )
                      run("Drop stash", (r) => git.stash(r, "drop", { name: s.name }));
                  },
                },
              ])
            }
          >
            <span className="ti-icon">
              <Archive size={13} />
            </span>
            <span className="ti-label ellipsis">{s.message.replace(/^(WIP on|On) [^:]+: /, "")}</span>
            <span className="ti-meta">{relTime(s.time)}</span>
          </button>
        ))}
      </Section>
    </>
  );
}

function Section({
  title,
  count,
  actions,
  children,
  defaultOpen = true,
}: {
  title: string;
  count: number;
  actions?: ReactNode;
  children: ReactNode;
  defaultOpen?: boolean;
}) {
  const [open, setOpen] = useState(defaultOpen);
  return (
    <div className="section">
      <button className="section-header" onClick={() => setOpen(!open)}>
        {open ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
        {title} <span className="count">{count}</span>
        {actions && <span className="actions">{actions}</span>}
      </button>
      {open && children}
    </div>
  );
}

function Folderish({
  name,
  depth,
  children,
  icon,
  forceOpen,
}: {
  name: string;
  depth: number;
  children: ReactNode;
  icon?: ReactNode;
  forceOpen?: boolean;
}) {
  const [open, setOpen] = useState(true);
  const isOpen = open || forceOpen;
  return (
    <>
      <button className="tree-item" style={{ paddingLeft: 10 + depth * 14 }} onClick={() => setOpen(!open)}>
        <span className="ti-icon">{isOpen ? <ChevronDown size={12} /> : <ChevronRight size={12} />}</span>
        <span className="ti-icon">{icon ?? <Folder size={13} />}</span>
        <span className="ti-label ellipsis dim">{name}</span>
      </button>
      {isOpen && children}
    </>
  );
}
