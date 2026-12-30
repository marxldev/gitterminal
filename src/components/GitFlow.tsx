import { useEffect, useMemo, useState, type ReactNode } from "react";
import { create } from "zustand";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  ArrowRight,
  Bug,
  CircleCheck,
  Circle,
  CloudUpload,
  Flame,
  GitBranch,
  GitMerge,
  GitPullRequestCreate,
  Rocket,
  Settings2,
  Sparkles,
  Tag as TagIcon,
  Trash2,
  Workflow,
} from "lucide-react";
import { bb, errorMessage, git } from "../lib/ipc";
import {
  DEFAULT_FLOW,
  FLOW_KINDS,
  FLOW_LABEL,
  bbqlString,
  classifyBranch,
  detectTagPrefix,
  flowBase,
  flowFromBranchingModel,
  isPushed,
  isVersioned,
  pickBase,
  suggestVersions,
  versionFromBranch,
} from "../lib/flow";
import type { BbPullRequest, FlowConfig, FlowKind, Refs } from "../lib/types";
import type { BbRepoRef } from "../lib/bitbucket";
import { useApp } from "../store";
import {
  useBitbucketRepo,
  useFlowConfig,
  useInvalidateRepo,
  usePullRequests,
  useRefs,
  useStatus,
} from "../hooks/queries";
import { useNetworkActions } from "../hooks/actions";
import { ExternalLink } from "./common";
import { Modal, Spinner, toast } from "./ui";

// ---------------------------------------------------------------- dialog state

export type FlowView =
  | { mode: "overview" }
  | { mode: "setup"; next?: FlowView }
  | { mode: "start"; kind: FlowKind }
  | { mode: "finish"; branch: string };

export const useFlowDialog = create<{ view: FlowView | null; open: (v?: FlowView) => void; close: () => void }>(
  (set) => ({
    view: null,
    open: (view = { mode: "overview" }) => set({ view }),
    close: () => set({ view: null }),
  }),
);

const KIND_ICON: Record<FlowKind, ReactNode> = {
  feature: <Sparkles size={14} />,
  bugfix: <Bug size={14} />,
  release: <Rocket size={14} />,
  hotfix: <Flame size={14} />,
};

const KIND_HINT: Record<FlowKind, string> = {
  feature: "New work, branched from develop",
  bugfix: "A fix for develop",
  release: "Prepare a version for main",
  hotfix: "Urgent fix on main",
};

export function GitFlowDialogHost() {
  const view = useFlowDialog((s) => s.view);
  const repo = useApp((s) => s.active);
  if (!view || !repo) return null;
  return <GitFlowDialog key={JSON.stringify(view)} repo={repo} view={view} />;
}

function GitFlowDialog({ repo, view }: { repo: string; view: FlowView }) {
  const close = useFlowDialog((s) => s.close);
  const { data: cfg, isLoading } = useFlowConfig(repo);
  const [busy, setBusy] = useState(false);

  let body: ReactNode;
  if (isLoading) body = <Spinner />;
  else if (!cfg || view.mode === "setup")
    body = <FlowSetup repo={repo} initial={cfg ?? null} next={view.mode === "setup" ? view.next : view} />;
  else if (view.mode === "start") body = <FlowStart repo={repo} cfg={cfg} kind={view.kind} setBusy={setBusy} />;
  else if (view.mode === "finish") body = <FlowFinish repo={repo} cfg={cfg} branch={view.branch} setBusy={setBusy} />;
  else body = <FlowOverview repo={repo} cfg={cfg} />;

  return (
    <Modal onClose={() => !busy && close()} width={580}>
      {body}
    </Modal>
  );
}

function Title({ children, onSettings }: { children: ReactNode; onSettings?: () => void }) {
  return (
    <div className="modal-title row" style={{ gap: 6 }}>
      <Workflow size={14} />
      <span className="grow">{children}</span>
      {onSettings && (
        <button className="icon-btn" title="Git-flow settings" onClick={onSettings}>
          <Settings2 size={14} />
        </button>
      )}
    </div>
  );
}

const branchExists = (refs: Refs | undefined, name: string, remote: string) =>
  !!refs && (refs.local.some((b) => b.name === name) || refs.remote.some((b) => b.name === `${remote}/${name}`));

// ---------------------------------------------------------------- setup

function FlowSetup({ repo, initial, next }: { repo: string; initial: FlowConfig | null; next?: FlowView }) {
  const { data: refs } = useRefs(repo);
  const bbRef = useBitbucketRepo(repo);
  const net = useNetworkActions();
  const qc = useQueryClient();
  const remote = net.primaryRemote();

  const guess = useMemo<FlowConfig>(() => {
    const has = (n: string) => branchExists(refs, n, remote);
    return {
      ...DEFAULT_FLOW,
      production: has("main") || !has("master") ? "main" : "master",
      versionTag: detectTagPrefix(refs?.tags ?? [], null),
      finish: bbRef ? "pr" : "local",
    };
  }, [refs, remote, bbRef]);

  const [form, setForm] = useState<FlowConfig>(initial ?? guess);
  const [touched, setTouched] = useState(!!initial);
  const [saving, setSaving] = useState(false);
  const set = (p: Partial<FlowConfig>) => {
    setTouched(true);
    setForm((f) => ({ ...f, ...p }));
  };

  const model = useQuery({
    queryKey: ["bb", "branching-model", bbRef?.workspace, bbRef?.repo],
    queryFn: () => bb.branchingModel(bbRef!),
    enabled: !!bbRef,
    staleTime: 5 * 60_000,
    retry: false,
  });
  const repoInfo = useQuery({
    queryKey: ["bb", "repo", bbRef?.workspace, bbRef?.repo],
    queryFn: () => bb.repository(bbRef!),
    enabled: !!bbRef,
    staleTime: 10 * 60_000,
  });
  const fromBitbucket = useMemo(
    () => (model.data ? flowFromBranchingModel(model.data, repoInfo.data?.mainbranch?.name ?? null) : null),
    [model.data, repoInfo.data],
  );

  // First setup: take Bitbucket's branching model as soon as it arrives, unless the user started typing.
  useEffect(() => {
    if (!touched && !initial) setForm({ ...guess, ...(fromBitbucket ?? {}) });
  }, [guess, fromBitbucket, touched, initial]);

  const save = async () => {
    setSaving(true);
    try {
      await git.flowSave(repo, form);
      await qc.invalidateQueries({ queryKey: ["flow", repo] });
      toast.success("Git-flow is set up");
      useFlowDialog.getState().open(next && next.mode !== "setup" ? next : { mode: "overview" });
    } catch (e) {
      toast.error("Could not save git-flow settings", errorMessage(e));
    } finally {
      setSaving(false);
    }
  };

  const missing = [form.production, form.development].filter((b) => b && refs && !branchExists(refs, b, remote));
  const text = (key: keyof FlowConfig, label: string, placeholder?: string) => (
    <div className="field" style={{ margin: 0 }}>
      <label>{label}</label>
      <input
        className="input mono"
        value={form[key]}
        placeholder={placeholder}
        onChange={(e) => set({ [key]: e.target.value } as Partial<FlowConfig>)}
      />
    </div>
  );

  return (
    <>
      <Title>{initial ? "Git-flow settings" : "Set up git-flow"}</Title>
      <div className="modal-message" style={{ marginBottom: 12 }}>
        Stored in this repository's git config (<span className="mono">gitflow.*</span>), the same place the git-flow
        command line, Tower and Sourcetree use.
        {bbRef && (
          <>
            {" "}
            {model.isLoading && <Spinner size={10} />}
            {fromBitbucket && !model.isLoading && (
              <>
                Pre-filled from Bitbucket's branching model.{" "}
                <button className="link-btn" onClick={() => set(fromBitbucket)}>
                  Load again
                </button>
              </>
            )}
            {model.isError && <span className="faint">Couldn't read Bitbucket's branching model.</span>}
          </>
        )}
      </div>
      <div className="flow-grid">
        {text("production", "Main branch", "main")}
        {text("development", "Develop branch", "develop")}
        {text("feature", "Feature prefix", "feature/")}
        {text("bugfix", "Bugfix prefix", "bugfix/")}
        {text("release", "Release prefix", "release/")}
        {text("hotfix", "Hotfix prefix", "hotfix/")}
        {text("versionTag", "Version tag prefix", "none, or e.g. v")}
      </div>
      {missing.length > 0 && (
        <div className="callout" style={{ background: "var(--yellow-soft)", marginTop: 12 }}>
          {missing.join(" and ")} doesn't exist yet, locally or on {remote}. Create and push it before starting branches from it.
        </div>
      )}
      <div className="field" style={{ marginTop: 14 }}>
        <label>Finish branches</label>
        <div className="segmented" style={{ alignSelf: "flex-start" }}>
          <button className={form.finish === "pr" ? "on" : ""} disabled={!bbRef} onClick={() => set({ finish: "pr" })}>
            Via pull request
          </button>
          <button className={form.finish === "local" ? "on" : ""} onClick={() => set({ finish: "local" })}>
            Merge locally
          </button>
        </div>
        <div className="hint">
          {form.finish === "pr"
            ? "Finishing pushes the branch and opens a Bitbucket pull request, so reviews and branch permissions apply. Releases and hotfixes are tagged after the merge."
            : "Finishing merges locally like the git-flow command line, then pushes. Fails if main or develop are protected on Bitbucket."}
        </div>
      </div>
      <div className="modal-actions">
        {initial && (
          <button className="btn" onClick={() => useFlowDialog.getState().open({ mode: "overview" })}>
            Back
          </button>
        )}
        <button className="btn btn-primary" disabled={saving} onClick={save}>
          {saving && <Spinner size={11} />} Save
        </button>
      </div>
    </>
  );
}

// ---------------------------------------------------------------- overview

function FlowOverview({ repo, cfg }: { repo: string; cfg: FlowConfig }) {
  const { data: refs } = useRefs(repo);
  const bbRef = useBitbucketRepo(repo);
  const { data: openPrs } = usePullRequests(bbRef, ["OPEN"]);
  const open = useFlowDialog((s) => s.open);
  const invalidate = useInvalidateRepo();

  const active = useMemo(() => {
    const list = (refs?.local ?? [])
      .map((b) => ({ b, c: classifyBranch(b.name, cfg) }))
      .filter((x): x is { b: (typeof x)["b"]; c: NonNullable<(typeof x)["c"]> } => !!x.c);
    return list.sort((x, y) => FLOW_KINDS.indexOf(x.c.kind) - FLOW_KINDS.indexOf(y.c.kind) || x.b.name.localeCompare(y.b.name));
  }, [refs, cfg]);
  const prFor = (branch: string) => openPrs?.find((p) => p.source.branch.name === branch);

  return (
    <>
      <Title onSettings={() => open({ mode: "setup", next: { mode: "overview" } })}>Git-flow</Title>
      <div className="modal-message" style={{ marginBottom: 12 }}>
        <span className="mono">{cfg.development}</span> → <span className="mono">{cfg.production}</span> · finish{" "}
        {cfg.finish === "pr" ? "via pull request" : "by merging locally"}
      </div>
      <div className="flow-kinds">
        {FLOW_KINDS.map((k) => (
          <button key={k} className="flow-kind" onClick={() => open({ mode: "start", kind: k })}>
            <span className={`flow-kind-icon ${k}`}>{KIND_ICON[k]}</span>
            <span className="flow-kind-text">
              <b>Start {FLOW_LABEL[k].toLowerCase()}</b>
              <span className="faint">{KIND_HINT[k].replace("develop", cfg.development).replace("main", cfg.production)}</span>
            </span>
          </button>
        ))}
      </div>
      <div className="flow-section-title">In progress</div>
      {active.length === 0 && <div className="faint" style={{ padding: "6px 0" }}>No feature, bugfix, release or hotfix branches.</div>}
      <div className="flow-list">
        {active.map(({ b, c }) => {
          const pr = prFor(b.name);
          return (
            <div key={b.name} className={`flow-row ${b.isHead ? "head" : ""}`}>
              <span className={`flow-tag ${c.kind}`}>{FLOW_LABEL[c.kind]}</span>
              <span className="ellipsis grow mono" title={b.name}>
                {c.name}
              </span>
              {pr && <span className="ref-label pr" style={{ height: 16, fontSize: 10 }}>#{pr.id}</span>}
              {!b.upstream && <span className="faint">not pushed</span>}
              {b.ahead > 0 && <span className="faint">↑{b.ahead}</span>}
              {!b.isHead && (
                <button
                  className="btn btn-sm"
                  onClick={async () => {
                    try {
                      await git.checkout(repo, b.name, "local");
                    } catch (e) {
                      toast.error("Checkout failed", errorMessage(e));
                    } finally {
                      invalidate(repo);
                    }
                  }}
                >
                  Checkout
                </button>
              )}
              <button className="btn btn-sm btn-primary" onClick={() => open({ mode: "finish", branch: b.name })}>
                Finish…
              </button>
            </div>
          );
        })}
      </div>
    </>
  );
}

// ---------------------------------------------------------------- start

function FlowStart({
  repo,
  cfg,
  kind,
  setBusy,
}: {
  repo: string;
  cfg: FlowConfig;
  kind: FlowKind;
  setBusy: (b: boolean) => void;
}) {
  const { data: refs } = useRefs(repo);
  const { data: status } = useStatus(repo);
  const net = useNetworkActions();
  const invalidate = useInvalidateRepo();
  const remote = net.primaryRemote();
  const hasRemote = (refs?.remotes.length ?? 0) > 0;
  const versioned = isVersioned(kind);
  const versions = suggestVersions(refs?.tags ?? [], cfg.versionTag);

  const [name, setName] = useState(versioned ? (kind === "hotfix" ? versions.patch : versions.minor) : "");
  const [fetchFirst, setFetchFirst] = useState(hasRemote);
  const [publish, setPublish] = useState(false);
  const [working, setWorking] = useState(false);

  const cleanName = name.trim().replace(/\s+/g, "-");
  const branch = `${cfg[kind]}${cleanName}`;
  const baseName = flowBase(kind, cfg);
  const base = refs ? pickBase(baseName, refs, hasRemote ? remote : null) : null;
  const exists = !!refs?.local.some((b) => b.name === branch);
  const tagExists = versioned && !!refs?.tags.some((t) => t.name === `${cfg.versionTag}${cleanName}`);
  const dirty = !!status && status.staged.length + status.unstaged.length > 0;

  const start = async () => {
    setWorking(true);
    setBusy(true);
    try {
      let from = base;
      if (fetchFirst && hasRemote) {
        if (!(await net.fetchQuiet())) return;
        from = pickBase(baseName, await git.refs(repo), remote);
      }
      if (!from) throw new Error(`${baseName} doesn't exist locally or on ${remote}.`);
      await git.flowStart(repo, branch, from);
      invalidate(repo);
      if (publish && hasRemote) await net.pushRefs(remote, [branch], { setUpstream: true, success: null });
      toast.success(`Started ${branch}`, `From ${from}`);
      useFlowDialog.getState().close();
    } catch (e) {
      toast.error(`Could not start ${FLOW_LABEL[kind].toLowerCase()}`, errorMessage(e));
    } finally {
      setWorking(false);
      setBusy(false);
    }
  };

  return (
    <>
      <Title>Start {FLOW_LABEL[kind].toLowerCase()}</Title>
      <div className="field">
        <label>{versioned ? "Version" : "Name"}</label>
        <div className="flow-name">
          <span className="mono faint">{cfg[kind]}</span>
          <input
            className="input mono grow"
            autoFocus
            value={name}
            placeholder={versioned ? versions.minor : "login-page"}
            onChange={(e) => setName(e.target.value)}
            onKeyDown={(e) => e.key === "Enter" && cleanName && !exists && start()}
          />
        </div>
        {versioned && (
          <div className="row" style={{ gap: 6, flexWrap: "wrap" }}>
            <span className="hint">
              {versions.latest ? `Latest tag ${cfg.versionTag}${versions.latest.major}.${versions.latest.minor}.${versions.latest.patch} · ` : ""}
              Next:
            </span>
            {(["patch", "minor", "major"] as const).map((part) => (
              <button key={part} className="btn btn-sm" onClick={() => setName(versions[part])}>
                {versions[part]} <span className="faint">{part}</span>
              </button>
            ))}
          </div>
        )}
        {exists && <div className="hint" style={{ color: "var(--red)" }}>{branch} already exists.</div>}
        {tagExists && <div className="hint" style={{ color: "var(--yellow)" }}>Tag {cfg.versionTag}{cleanName} already exists.</div>}
      </div>
      <div className="flow-summary">
        <GitBranch size={13} /> Creates <b className="mono">{cleanName ? branch : `${cfg[kind]}…`}</b> from{" "}
        <b className="mono">{base ?? baseName}</b> and checks it out.
      </div>
      {!base && refs && (
        <div className="callout" style={{ background: "var(--red-soft)" }}>
          {baseName} doesn't exist locally or on {remote}. Check the git-flow settings.
        </div>
      )}
      {dirty && <div className="hint" style={{ marginTop: 8 }}>Your uncommitted changes come along to the new branch.</div>}
      {hasRemote && (
        <>
          <label className="check">
            <input type="checkbox" checked={fetchFirst} onChange={(e) => setFetchFirst(e.target.checked)} />
            Fetch first, so the branch starts from the latest {baseName}
          </label>
          <label className="check">
            <input type="checkbox" checked={publish} onChange={(e) => setPublish(e.target.checked)} />
            Push to {remote} right away
          </label>
        </>
      )}
      <div className="modal-actions">
        <button className="btn" disabled={working} onClick={() => useFlowDialog.getState().open({ mode: "overview" })}>
          Back
        </button>
        <button className="btn btn-primary" disabled={working || !cleanName || exists || (!base && !fetchFirst)} onClick={start}>
          {working && <Spinner size={11} />} Start {FLOW_LABEL[kind].toLowerCase()}
        </button>
      </div>
    </>
  );
}

// ---------------------------------------------------------------- finish

function useBranchPrs(bbRef: BbRepoRef | null, source: string, dest?: string, enabled = true) {
  return useQuery({
    queryKey: ["bb", "flow-prs", bbRef?.workspace, bbRef?.repo, source, dest ?? ""],
    queryFn: async () => {
      const q = `source.branch.name=${bbqlString(source)}${dest ? ` AND destination.branch.name=${bbqlString(dest)}` : ""}`;
      const prs = await bb.pullRequests(bbRef!, ["OPEN", "MERGED", "DECLINED"], q);
      return [...prs].sort((a, b) => b.updated_on.localeCompare(a.updated_on));
    },
    enabled: !!bbRef && enabled,
    refetchInterval: 15_000,
  });
}

function FlowFinish({
  repo,
  cfg,
  branch,
  setBusy,
}: {
  repo: string;
  cfg: FlowConfig;
  branch: string;
  setBusy: (b: boolean) => void;
}) {
  const bbRef = useBitbucketRepo(repo);
  const c = classifyBranch(branch, cfg);
  const [mode, setMode] = useState<"pr" | "local">(bbRef ? cfg.finish : "local");
  if (!c) {
    return (
      <>
        <Title>Finish</Title>
        <div className="modal-message">{branch} isn't a git-flow branch with the current prefixes.</div>
      </>
    );
  }
  return (
    <>
      <Title onSettings={() => useFlowDialog.getState().open({ mode: "setup", next: { mode: "finish", branch } })}>
        Finish {FLOW_LABEL[c.kind].toLowerCase()} <span className="mono">{c.name}</span>
      </Title>
      {bbRef && (
        <div className="segmented" style={{ marginBottom: 12 }}>
          <button className={mode === "pr" ? "on" : ""} onClick={() => setMode("pr")}>
            Via pull request
          </button>
          <button className={mode === "local" ? "on" : ""} onClick={() => setMode("local")}>
            Merge locally
          </button>
        </div>
      )}
      {mode === "pr" && bbRef ? (
        <FinishViaPr repo={repo} cfg={cfg} branch={branch} kind={c.kind} name={c.name} bbRef={bbRef} setBusy={setBusy} />
      ) : (
        <FinishLocal repo={repo} cfg={cfg} branch={branch} kind={c.kind} name={c.name} setBusy={setBusy} />
      )}
    </>
  );
}

function Step({
  n,
  done,
  title,
  children,
  action,
  disabled,
}: {
  n: number;
  done: boolean;
  title: ReactNode;
  children?: ReactNode;
  action?: ReactNode;
  disabled?: boolean;
}) {
  return (
    <div className={`flow-step ${done ? "done" : ""} ${disabled ? "disabled" : ""}`}>
      <span className="flow-step-mark">{done ? <CircleCheck size={16} /> : <Circle size={16} />}</span>
      <div className="grow">
        <div className="flow-step-title">
          <span className="faint">{n}.</span> {title}
        </div>
        {children && <div className="flow-step-detail">{children}</div>}
      </div>
      {action && <div className="flow-step-action">{action}</div>}
    </div>
  );
}

function PrBadge({ pr }: { pr: BbPullRequest }) {
  return (
    <span className="row" style={{ gap: 6 }}>
      <span className={`badge ${pr.state.toLowerCase()}`}>{pr.state.toLowerCase()}</span>
      <ExternalLink href={pr.links.html.href}>#{pr.id}</ExternalLink>
      <span className="ellipsis faint" style={{ maxWidth: 220 }}>{pr.title}</span>
    </span>
  );
}

function openPrView(id: number) {
  useFlowDialog.getState().close();
  useApp.getState().setView("prs");
  useApp.getState().selectPr(id);
}

function FinishViaPr({
  repo,
  cfg,
  branch,
  kind,
  name,
  bbRef,
  setBusy,
}: {
  repo: string;
  cfg: FlowConfig;
  branch: string;
  kind: FlowKind;
  name: string;
  bbRef: BbRepoRef;
  setBusy: (b: boolean) => void;
}) {
  const { data: refs } = useRefs(repo);
  const net = useNetworkActions();
  const invalidate = useInvalidateRepo();
  const remote = bbRef.remote;
  const versioned = isVersioned(kind);
  const dest = versioned ? cfg.production : cfg.development;
  const local = refs?.local.find((b) => b.name === branch);
  const onRemote = !!refs?.remote.some((b) => b.name === `${remote}/${branch}`);

  const prs = useBranchPrs(bbRef, branch, dest);
  const pr = prs.data?.[0];
  const merged = pr?.state === "MERGED";
  const prOpen = pr?.state === "OPEN";
  const pushed = !!refs && isPushed(local, refs, remote);

  const version = versionFromBranch(name, cfg.versionTag);
  const [tagName, setTagName] = useState(`${cfg.versionTag}${version}`);
  const tagged = !!refs?.tags.some((t) => t.name === tagName.trim());
  const mergeHash = pr?.merge_commit?.hash;

  const backMerges = useBranchPrs(bbRef, cfg.production, cfg.development, versioned && merged);
  const backMerge = backMerges.data?.find((p) => pr && p.created_on >= pr.updated_on.slice(0, 10));

  const [working, setWorking] = useState<string | null>(null);
  const [deleteRemote, setDeleteRemote] = useState(true);
  const work = async (label: string, fn: () => Promise<unknown>) => {
    setWorking(label);
    setBusy(true);
    try {
      await fn();
    } catch (e) {
      toast.error(`${label} failed`, errorMessage(e));
    } finally {
      setWorking(null);
      setBusy(false);
      invalidate(repo);
      prs.refetch();
    }
  };

  const push = () =>
    work("Push", () => net.pushRefs(remote, [branch], { setUpstream: !local?.upstream || local.gone, success: `Pushed ${branch}` }));

  const createPr = () => {
    useFlowDialog.getState().close();
    useApp.getState().setCreatePrOpen(true, {
      source: branch,
      destination: dest,
      title: versioned ? `${FLOW_LABEL[kind]} ${version}` : undefined,
      closeSourceBranch: true,
    });
  };

  const tag = () =>
    work("Tag", async () => {
      if (!mergeHash) throw new Error("Bitbucket didn't report the merge commit.");
      if (!(await net.fetchQuiet())) return;
      await git.createTag(repo, tagName.trim(), mergeHash, `${FLOW_LABEL[kind]} ${version}`);
      invalidate(repo);
      await net.pushTag(tagName.trim(), remote);
    });

  const createBackMerge = () => {
    useFlowDialog.getState().close();
    useApp.getState().setCreatePrOpen(true, {
      source: cfg.production,
      destination: cfg.development,
      title: `Merge ${cfg.production} into ${cfg.development} after ${versioned ? tagName.trim() : branch}`,
      closeSourceBranch: false,
    });
  };

  const cleanUp = () =>
    work("Clean up", async () => {
      if (local?.isHead) {
        const devLocal = refs?.local.some((b) => b.name === cfg.development);
        await git.checkout(repo, devLocal ? cfg.development : `${remote}/${cfg.development}`, devLocal ? "local" : "remote");
      }
      // Force: a squash or rebase merge leaves the branch "unmerged" from git's point of view.
      if (local) await git.deleteBranch(repo, branch, true);
      if (onRemote && deleteRemote) await net.deleteRemoteBranch(`${remote}/${branch}`);
      toast.success(`Finished ${branch}`, `Pull ${cfg.development} to get the merged changes.`);
      useFlowDialog.getState().close();
    });

  let n = 0;
  const unpushed = local?.ahead ?? 0;

  return (
    <div className="flow-steps">
      <Step
        n={++n}
        done={pushed || merged}
        title={
          <>
            Push <span className="mono">{branch}</span> to {remote}
          </>
        }
        action={
          !pushed &&
          !merged &&
          local && (
            <button className="btn btn-sm" disabled={!!working} onClick={push}>
              {working === "Push" ? <Spinner size={11} /> : <CloudUpload size={12} />} Push{unpushed > 0 && local.upstream ? ` ${unpushed}` : ""}
            </button>
          )
        }
      >
        {!local && !merged && "The branch doesn't exist locally."}
        {local && !local.upstream && !merged && "Not on Bitbucket yet."}
        {local?.upstream && unpushed > 0 && !merged && `${unpushed} commit${unpushed === 1 ? "" : "s"} not pushed yet.`}
      </Step>

      <Step
        n={++n}
        done={merged}
        disabled={!pushed && !pr}
        title={
          <>
            Pull request into <span className="mono">{dest}</span>
          </>
        }
        action={
          prs.isLoading ? (
            <Spinner />
          ) : prOpen ? (
            <button className="btn btn-sm" onClick={() => openPrView(pr.id)}>
              Open
            </button>
          ) : !merged ? (
            <button className="btn btn-sm btn-primary" disabled={!pushed} onClick={createPr}>
              <GitPullRequestCreate size={12} /> Create…
            </button>
          ) : null
        }
      >
        {pr ? <PrBadge pr={pr} /> : pushed ? "No pull request yet." : "Push first."}
        {prOpen && <div className="faint">Waiting for review and merge on Bitbucket.</div>}
      </Step>

      {versioned && (
        <Step
          n={++n}
          done={tagged}
          disabled={!merged}
          title={
            <>
              Tag the merge commit on <span className="mono">{cfg.production}</span>
            </>
          }
          action={
            !tagged && (
              <button className="btn btn-sm btn-primary" disabled={!merged || !mergeHash || !tagName.trim() || !!working} onClick={tag}>
                {working === "Tag" ? <Spinner size={11} /> : <TagIcon size={12} />} Tag and push
              </button>
            )
          }
        >
          <input
            className="input mono"
            style={{ width: 160, height: 24 }}
            value={tagName}
            disabled={tagged}
            onChange={(e) => setTagName(e.target.value)}
          />
          {merged && mergeHash && !tagged && <span className="faint"> on {mergeHash.slice(0, 7)}</span>}
        </Step>
      )}

      {versioned && (
        <Step
          n={++n}
          done={backMerge?.state === "MERGED"}
          disabled={!merged}
          title={
            <>
              Merge <span className="mono">{cfg.production}</span> back into <span className="mono">{cfg.development}</span>
            </>
          }
          action={
            backMerge?.state === "OPEN" ? (
              <button className="btn btn-sm" onClick={() => openPrView(backMerge.id)}>
                Open
              </button>
            ) : backMerge?.state !== "MERGED" ? (
              <button className="btn btn-sm" disabled={!merged} onClick={createBackMerge}>
                <GitMerge size={12} /> Create…
              </button>
            ) : null
          }
        >
          {backMerge ? <PrBadge pr={backMerge} /> : `So ${cfg.development} gets the release changes and the merge commit.`}
        </Step>
      )}

      <Step
        n={++n}
        done={false}
        disabled={!merged}
        title="Clean up"
        action={
          <button className="btn btn-sm" disabled={!merged || !!working} onClick={cleanUp}>
            {working === "Clean up" ? <Spinner size={11} /> : <Trash2 size={12} />} Clean up
          </button>
        }
      >
        {local?.isHead ? `Switch to ${cfg.development}, then delete` : "Delete"} the local branch <span className="mono">{branch}</span>.
        {onRemote && (
          <label className="check" style={{ marginTop: 4 }}>
            <input type="checkbox" checked={deleteRemote} onChange={(e) => setDeleteRemote(e.target.checked)} />
            Also delete it on {remote} (still there after the merge)
          </label>
        )}
      </Step>
    </div>
  );
}

function FinishLocal({
  repo,
  cfg,
  branch,
  kind,
  name,
  setBusy,
}: {
  repo: string;
  cfg: FlowConfig;
  branch: string;
  kind: FlowKind;
  name: string;
  setBusy: (b: boolean) => void;
}) {
  const { data: refs } = useRefs(repo);
  const { data: status } = useStatus(repo);
  const net = useNetworkActions();
  const invalidate = useInvalidateRepo();
  const remote = net.primaryRemote();
  const hasRemote = (refs?.remotes.length ?? 0) > 0;
  const versioned = isVersioned(kind);
  const version = versionFromBranch(name, cfg.versionTag);
  const onRemote = !!refs?.remote.some((b) => b.name === `${remote}/${branch}`);

  const [tagName, setTagName] = useState(`${cfg.versionTag}${version}`);
  const [tagMessage, setTagMessage] = useState(`${FLOW_LABEL[kind]} ${version}`);
  const [deleteBranch, setDeleteBranch] = useState(true);
  const [push, setPush] = useState(hasRemote);
  const [deleteRemote, setDeleteRemote] = useState(onRemote);
  const [working, setWorking] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const dirty = !!status && status.staged.length + status.unstaged.length > 0;
  const tagTaken = versioned && !!refs?.tags.some((t) => t.name === tagName.trim());

  const steps: ReactNode[] = [];
  if (hasRemote) steps.push(<>Fetch, then fast-forward the main branches to {remote}</>);
  if (versioned) {
    steps.push(<>Merge into <span className="mono">{cfg.production}</span> (merge commit)</>);
    if (tagName.trim()) steps.push(<>Tag it <span className="mono">{tagName.trim()}</span></>);
  }
  steps.push(<>Merge into <span className="mono">{cfg.development}</span> (merge commit)</>);
  if (deleteBranch) steps.push(<>Delete <span className="mono">{branch}</span></>);
  if (push && hasRemote)
    steps.push(
      <>
        Push <span className="mono">{versioned ? `${cfg.production}, ${cfg.development}` : cfg.development}</span>
        {versioned && tagName.trim() ? ` and ${tagName.trim()}` : ""}
      </>,
    );
  if (deleteRemote && onRemote && deleteBranch) steps.push(<>Delete <span className="mono">{branch}</span> on {remote}</>);

  const finish = async () => {
    setWorking(true);
    setBusy(true);
    setError(null);
    try {
      if (hasRemote && !(await net.fetchQuiet())) return;
      await git.flowFinishLocal(repo, {
        kind,
        branch,
        production: cfg.production,
        development: cfg.development,
        tag: versioned ? tagName.trim() || null : null,
        tagMessage: versioned ? tagMessage.trim() || null : null,
        deleteBranch,
      });
      invalidate(repo);
      if (push && hasRemote) {
        const toPush = versioned ? [cfg.production, cfg.development] : [cfg.development];
        if (versioned && tagName.trim()) toPush.push(`refs/tags/${tagName.trim()}`);
        if (!(await net.pushRefs(remote, toPush, { success: null }))) {
          setError("Merged locally, but the push was rejected. If the branches are protected on Bitbucket, finish via pull request instead.");
          return;
        }
      }
      if (deleteRemote && onRemote && deleteBranch) await net.deleteRemoteBranch(`${remote}/${branch}`);
      toast.success(`Finished ${branch}`);
      useFlowDialog.getState().close();
    } catch (e) {
      setError(errorMessage(e));
      invalidate(repo);
    } finally {
      setWorking(false);
      setBusy(false);
    }
  };

  return (
    <>
      {versioned && (
        <div className="row" style={{ gap: 8 }}>
          <div className="field" style={{ width: 170 }}>
            <label>Tag</label>
            <input className="input mono" value={tagName} onChange={(e) => setTagName(e.target.value)} placeholder="no tag" />
          </div>
          <div className="field grow">
            <label>Tag message</label>
            <input className="input" value={tagMessage} onChange={(e) => setTagMessage(e.target.value)} />
          </div>
        </div>
      )}
      {tagTaken && <div className="hint" style={{ color: "var(--red)", marginTop: -6, marginBottom: 8 }}>Tag {tagName.trim()} already exists.</div>}
      <ol className="flow-plan">
        {steps.map((s, i) => (
          <li key={i}>
            <ArrowRight size={11} className="faint" /> {s}
          </li>
        ))}
      </ol>
      <label className="check">
        <input type="checkbox" checked={deleteBranch} onChange={(e) => setDeleteBranch(e.target.checked)} />
        Delete <span className="mono">{branch}</span> afterwards
      </label>
      {hasRemote && (
        <label className="check">
          <input type="checkbox" checked={push} onChange={(e) => setPush(e.target.checked)} />
          Push to {remote} afterwards
        </label>
      )}
      {onRemote && deleteBranch && (
        <label className="check">
          <input type="checkbox" checked={deleteRemote} onChange={(e) => setDeleteRemote(e.target.checked)} />
          Delete it on {remote} too
        </label>
      )}
      {dirty && (
        <div className="callout" style={{ background: "var(--yellow-soft)", marginTop: 12 }}>
          Commit or stash your changes first.
        </div>
      )}
      {error && (
        <div className="callout" style={{ background: "var(--red-soft)", marginTop: 12, whiteSpace: "pre-wrap" }}>
          {error}
        </div>
      )}
      <div className="modal-actions">
        <button className="btn" disabled={working} onClick={() => useFlowDialog.getState().open({ mode: "overview" })}>
          Back
        </button>
        <button className="btn btn-primary" disabled={working || dirty || tagTaken} onClick={finish}>
          {working && <Spinner size={11} />} Finish {FLOW_LABEL[kind].toLowerCase()}
        </button>
      </div>
    </>
  );
}
