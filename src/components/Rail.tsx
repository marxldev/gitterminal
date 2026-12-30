import { GitPullRequest, Network, Rocket, Settings } from "lucide-react";
import { useApp, type View } from "../store";
import { useBitbucketRepo, usePipelines, usePullRequests, useStatus } from "../hooks/queries";
import { pipelineStatus } from "../lib/bitbucket";

const DOT_COLORS: Record<string, string> = {
  success: "var(--green)",
  failed: "var(--red)",
  error: "var(--red)",
  running: "var(--accent)",
  pending: "var(--yellow)",
  paused: "var(--yellow)",
  stopped: "var(--text-faint)",
};

export function Rail() {
  const view = useApp((s) => s.view);
  const setView = useApp((s) => s.setView);
  const repo = useApp((s) => s.active);
  const setSettingsOpen = useApp((s) => s.setSettingsOpen);
  const bbRef = useBitbucketRepo(repo);
  const { data: prs } = usePullRequests(bbRef, ["OPEN"]);
  const { data: pipelines } = usePipelines(bbRef);
  const { data: status } = useStatus(repo);

  const branchPipeline = pipelines?.values.find((p) => p.target?.ref_name === status?.branch);
  const dot = branchPipeline ? pipelineStatus(branchPipeline.state) : null;

  const btn = (v: View, icon: React.ReactNode, title: string, extra?: React.ReactNode, disabled = false) => (
    <button
      className={`rail-btn ${view === v ? "active" : ""}`}
      title={title}
      disabled={disabled}
      style={disabled ? { opacity: 0.3 } : undefined}
      onClick={() => setView(v)}
    >
      {icon}
      {extra}
    </button>
  );

  return (
    <div className="rail">
      {btn("graph", <Network size={18} />, "Commit graph (⌘1)")}
      {btn(
        "prs",
        <GitPullRequest size={18} />,
        bbRef ? "Pull requests (⌘2)" : "Pull requests — no Bitbucket remote",
        prs && prs.length > 0 ? <span className="rail-badge">{prs.length}</span> : null,
        !bbRef,
      )}
      {btn(
        "pipelines",
        <Rocket size={18} />,
        bbRef ? "Pipelines (⌘3)" : "Pipelines — no Bitbucket remote",
        dot ? <span className="rail-dot" style={{ background: DOT_COLORS[dot] }} /> : null,
        !bbRef,
      )}
      <div className="rail-spacer" />
      <button className="rail-btn" title="Settings (⌘,)" onClick={() => setSettingsOpen(true)}>
        <Settings size={18} />
      </button>
    </div>
  );
}
