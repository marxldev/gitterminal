import { useEffect, useMemo, useRef, useState } from "react";
import { useInfiniteQuery, useQuery, useQueryClient } from "@tanstack/react-query";
import { openUrl } from "@tauri-apps/plugin-opener";
import { ExternalLink, GitBranch, KeyRound, Play, RotateCw, Rocket, Square, GitPullRequest, Tag } from "lucide-react";
import { bb, errorMessage } from "../../lib/ipc";
import { pipelineStatus, type BbRepoRef, type RunStatus } from "../../lib/bitbucket";
import { duration, fullDate, relTime } from "../../lib/format";
import type { BbPipeline, BbPipelineTarget, BbStep } from "../../lib/types";
import { useApp } from "../../store";
import { useBbAccount, useBitbucketRepo, useStatus } from "../../hooks/queries";
import { RUN_LABEL, RunIcon, UserAvatar } from "../common";
import { Empty, Spinner, confirmDialog, promptDialog, toast } from "../ui";

const isLive = (s: RunStatus) => s === "running" || s === "pending";

function refLabel(t: BbPipelineTarget) {
  if (t.type === "pipeline_pullrequest_target")
    return { icon: <GitPullRequest size={11} />, text: `${t.source} → ${t.destination}` };
  if (t.ref_type === "tag") return { icon: <Tag size={11} />, text: t.ref_name ?? "" };
  return { icon: <GitBranch size={11} />, text: t.ref_name ?? (t.commit?.hash?.slice(0, 7) ?? "commit") };
}

export function PipelinesView() {
  const repo = useApp((s) => s.active);
  const bbRef = useBitbucketRepo(repo);
  const { data: account } = useBbAccount();
  const { data: status } = useStatus(repo);
  const selected = useApp((s) => s.selectedPipeline);
  const select = useApp((s) => s.selectPipeline);
  const setSettingsOpen = useApp((s) => s.setSettingsOpen);
  const [filter, setFilter] = useState<"all" | "branch" | "mine">("all");
  const qc = useQueryClient();

  const q = useInfiniteQuery({
    queryKey: ["bb", "pipelines-list", bbRef?.workspace, bbRef?.repo],
    queryFn: ({ pageParam }) => bb.pipelines(bbRef!, pageParam),
    initialPageParam: 1,
    getNextPageParam: (last, all) => (last.values.length >= 30 ? all.length + 1 : undefined),
    enabled: !!bbRef && !!account,
    refetchInterval: (query) =>
      query.state.data?.pages[0]?.values.some((p) => isLive(pipelineStatus(p.state))) ? 6000 : 30_000,
  });

  const all = useMemo(() => q.data?.pages.flatMap((p) => p.values) ?? [], [q.data]);
  const list = all.filter((p) => {
    if (filter === "branch") return p.target?.ref_name === status?.branch || p.target?.source === status?.branch;
    if (filter === "mine") return p.creator?.uuid === account?.user.uuid;
    return true;
  });

  useEffect(() => {
    if (!selected && list.length) select(list[0].uuid);
  }, [list, selected, select]);

  if (!bbRef) return <Empty icon={<Rocket size={28} />} title="No Bitbucket remote" />;
  if (!account)
    return (
      <Empty icon={<KeyRound size={28} />} title="Connect Bitbucket">
        Add your Atlassian API token to see pipelines.
        <div style={{ marginTop: 12 }}>
          <button className="btn btn-primary" onClick={() => setSettingsOpen(true)}>
            Open settings
          </button>
        </div>
      </Empty>
    );

  const runPipeline = async () => {
    const res = await promptDialog({
      title: "Run pipeline",
      message: "Branch to build. Add a custom pipeline name after a colon, e.g. main:deploy-staging.",
      initial: status?.branch ?? "",
      confirmLabel: "Run",
    });
    if (!res) return;
    const [branch, custom] = res.value.trim().split(":");
    const target: BbPipelineTarget = { type: "pipeline_ref_target", ref_type: "branch", ref_name: branch };
    if (custom) target.selector = { type: "custom", pattern: custom };
    try {
      const p = await bb.runPipeline(bbRef, target);
      toast.success(`Pipeline #${p.build_number} started`);
      qc.invalidateQueries({ queryKey: ["bb", "pipelines-list"] });
      qc.invalidateQueries({ queryKey: ["bb", "pipelines"] });
      select(p.uuid);
    } catch (e) {
      toast.error("Could not start pipeline", errorMessage(e));
    }
  };

  return (
    <div className="list-view">
      <div className="list-pane" style={{ width: 380 }}>
        <div className="list-toolbar">
          <span className="title">Pipelines</span>
          <button className="btn btn-sm btn-primary" onClick={runPipeline}>
            <Play size={11} /> Run
          </button>
        </div>
        <div className="list-toolbar">
          <div className="segmented">
            <button className={filter === "all" ? "on" : ""} onClick={() => setFilter("all")}>
              All
            </button>
            <button className={filter === "branch" ? "on" : ""} onClick={() => setFilter("branch")} disabled={!status?.branch}>
              Current branch
            </button>
            <button className={filter === "mine" ? "on" : ""} onClick={() => setFilter("mine")}>
              Mine
            </button>
          </div>
        </div>
        <div className="list-scroll">
          {q.isLoading && (
            <div className="empty">
              <Spinner />
            </div>
          )}
          {q.error && <div className="diff-note">{errorMessage(q.error)}</div>}
          {!q.isLoading && list.length === 0 && !q.error && <div className="diff-note">No pipelines.</div>}
          {list.map((p) => {
            const st = pipelineStatus(p.state);
            const ref = refLabel(p.target);
            return (
              <div key={p.uuid} className={`list-row ${selected === p.uuid ? "active" : ""}`} onClick={() => select(p.uuid)}>
                <RunIcon status={st} size={16} />
                <div className="grow">
                  <div className="row">
                    <span style={{ fontWeight: 600 }}>#{p.build_number}</span>
                    <span className="branch-flow">
                      <span className="b row" style={{ gap: 3 }}>
                        {ref.icon}
                        {ref.text}
                      </span>
                    </span>
                    {p.target.selector?.pattern && <span className="badge">{p.target.selector.pattern}</span>}
                  </div>
                  <div className="sub">
                    {p.creator && <UserAvatar user={p.creator} size={14} />}
                    <span className="ellipsis">{p.trigger?.name === "SCHEDULE" ? "Scheduled" : p.creator?.display_name ?? p.trigger?.name}</span>
                    <span>· {relTime(p.created_on)}</span>
                    <span className="grow" />
                    <span className="mono">{p.target.commit?.hash?.slice(0, 7)}</span>
                    {p.duration_in_seconds ? <span>{duration(p.duration_in_seconds)}</span> : null}
                  </div>
                </div>
              </div>
            );
          })}
          {q.hasNextPage && (
            <div style={{ padding: 10, textAlign: "center" }}>
              <button className="btn btn-sm" onClick={() => q.fetchNextPage()} disabled={q.isFetchingNextPage}>
                {q.isFetchingNextPage ? <Spinner size={10} /> : "Load older"}
              </button>
            </div>
          )}
        </div>
      </div>
      <div className="detail-pane">
        {selected ? (
          <PipelineDetail key={selected} uuid={selected} bbRef={bbRef} initial={all.find((p) => p.uuid === selected)} />
        ) : (
          <Empty icon={<Rocket size={28} />} title="Select a pipeline" />
        )}
      </div>
    </div>
  );
}

function PipelineDetail({ uuid, bbRef, initial }: { uuid: string; bbRef: BbRepoRef; initial?: BbPipeline }) {
  const qc = useQueryClient();
  const select = useApp((s) => s.selectPipeline);
  const [stepId, setStepId] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const pipeline = useQuery({
    queryKey: ["bb", "pipeline", bbRef.workspace, bbRef.repo, uuid],
    queryFn: () => bb.pipeline(bbRef, uuid),
    initialData: initial,
    refetchInterval: (q) => (q.state.data && isLive(pipelineStatus(q.state.data.state)) ? 4000 : false),
  });
  const p = pipeline.data;
  const live = !!p && isLive(pipelineStatus(p.state));

  const steps = useQuery({
    queryKey: ["bb", "steps", bbRef.workspace, bbRef.repo, uuid],
    queryFn: () => bb.pipelineSteps(bbRef, uuid),
    refetchInterval: live ? 4000 : false,
  });

  const activeStep = useMemo(() => {
    const list = steps.data ?? [];
    if (stepId) return list.find((s) => s.uuid === stepId) ?? null;
    return (
      list.find((s) => ["failed", "error"].includes(pipelineStatus(s.state))) ??
      list.find((s) => pipelineStatus(s.state) === "running") ??
      list[0] ??
      null
    );
  }, [steps.data, stepId]);

  if (!p)
    return (
      <Empty title="Loading pipeline…">
        <Spinner />
      </Empty>
    );
  const st = pipelineStatus(p.state);
  const ref = refLabel(p.target);
  const url = `https://bitbucket.org/${bbRef.workspace}/${bbRef.repo}/pipelines/results/${p.build_number}`;

  const rerun = async () => {
    setBusy(true);
    try {
      const t = { ...p.target } as BbPipelineTarget & { commit?: { hash: string; type?: string; links?: unknown } };
      if (t.commit) t.commit = { type: "commit", hash: t.commit.hash };
      const np = await bb.runPipeline(bbRef, t);
      toast.success(`Pipeline #${np.build_number} started`);
      qc.invalidateQueries({ queryKey: ["bb", "pipelines-list"] });
      qc.invalidateQueries({ queryKey: ["bb", "pipelines"] });
      select(np.uuid);
    } catch (e) {
      toast.error("Could not re-run pipeline", errorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  const stop = async () => {
    if (!(await confirmDialog({ title: `Stop pipeline #${p.build_number}?`, confirmLabel: "Stop", danger: true }))) return;
    setBusy(true);
    try {
      await bb.stopPipeline(bbRef, uuid);
      toast.info("Stop requested");
      qc.invalidateQueries({ queryKey: ["bb", "pipeline", bbRef.workspace, bbRef.repo, uuid] });
    } catch (e) {
      toast.error("Could not stop pipeline", errorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <div className="detail-header" style={{ paddingBottom: 0 }}>
        <h2 className="row" style={{ gap: 8 }}>
          <RunIcon status={st} size={18} />
          Pipeline #{p.build_number}
          <span className="dim" style={{ fontWeight: 400, fontSize: 13 }}>
            {RUN_LABEL[st]}
          </span>
        </h2>
        <div className="meta">
          <span className="branch-flow">
            <span className="b row" style={{ gap: 3 }}>
              {ref.icon}
              {ref.text}
            </span>
          </span>
          {p.target.commit?.hash && <span className="mono">{p.target.commit.hash.slice(0, 7)}</span>}
          {p.creator && (
            <>
              <UserAvatar user={p.creator} size={16} />
              <span>{p.creator.display_name}</span>
            </>
          )}
          <span className="faint" title={fullDate(p.created_on)}>
            {relTime(p.created_on)}
          </span>
          {p.duration_in_seconds ? <span className="faint">· {duration(p.duration_in_seconds)}</span> : null}
        </div>
        <div className="actions">
          {live ? (
            <button className="btn" disabled={busy} onClick={stop}>
              <Square size={12} /> Stop
            </button>
          ) : (
            <button className="btn" disabled={busy} onClick={rerun}>
              <RotateCw size={12} /> Re-run
            </button>
          )}
          <button className="btn btn-ghost" onClick={() => openUrl(url)}>
            <ExternalLink size={13} /> Bitbucket
          </button>
        </div>
      </div>
      <div className="files-split">
        <div className="step-list">
          {steps.isLoading && (
            <div className="empty">
              <Spinner />
            </div>
          )}
          {steps.data?.map((s) => (
            <div key={s.uuid} className={`step-row ${activeStep?.uuid === s.uuid ? "active" : ""}`} onClick={() => setStepId(s.uuid)}>
              <RunIcon status={pipelineStatus(s.state)} />
              <span className="grow ellipsis">{s.name ?? "Step"}</span>
              <span className="faint" style={{ fontSize: 11 }}>
                {duration(s.duration_in_seconds)}
              </span>
            </div>
          ))}
        </div>
        {activeStep ? <StepLog key={activeStep.uuid} bbRef={bbRef} pipeline={uuid} step={activeStep} /> : <Empty title="No steps yet" />}
      </div>
    </>
  );
}

// eslint-disable-next-line no-control-regex
const ANSI = /\x1b\[[0-9;?]*[ -/]*[@-~]/g;

function StepLog({ bbRef, pipeline, step }: { bbRef: BbRepoRef; pipeline: string; step: BbStep }) {
  const live = isLive(pipelineStatus(step.state));
  const ref = useRef<HTMLPreElement>(null);
  const follow = useRef(true);
  const log = useQuery({
    queryKey: ["bb", "step-log", bbRef.workspace, bbRef.repo, pipeline, step.uuid],
    queryFn: () => bb.stepLog(bbRef, pipeline, step.uuid),
    refetchInterval: live ? 3000 : false,
  });

  const lines = useMemo(() => (log.data ?? "").replace(ANSI, "").replace(/\r\n?/g, "\n").split("\n"), [log.data]);

  useEffect(() => {
    if (follow.current && ref.current) ref.current.scrollTop = ref.current.scrollHeight;
  }, [lines]);

  if (log.isLoading)
    return (
      <Empty title="Loading log…">
        <Spinner />
      </Empty>
    );
  if (log.error) return <Empty title="Could not load log">{errorMessage(log.error)}</Empty>;
  if (!log.data) return <Empty title={live ? "Waiting for output…" : "No log output"} />;

  return (
    <pre
      className="log"
      ref={ref}
      onScroll={(e) => {
        const el = e.currentTarget;
        follow.current = el.scrollHeight - el.scrollTop - el.clientHeight < 40;
      }}
    >
      {lines.map((l, i) => (
        <div key={i} className={l.startsWith("+ ") ? "log-cmd" : undefined}>
          {l || " "}
        </div>
      ))}
    </pre>
  );
}
