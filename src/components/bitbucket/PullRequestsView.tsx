import { useMemo, useState } from "react";
import { GitPullRequest, GitPullRequestCreate, MessageSquare, Search, KeyRound } from "lucide-react";
import { useApp } from "../../store";
import { useBbAccount, useBitbucketRepo, usePipelines, usePullRequests } from "../../hooks/queries";
import { pipelineStatus, reviewSummary } from "../../lib/bitbucket";
import { relTime } from "../../lib/format";
import type { BbPrState } from "../../lib/types";
import { RunIcon, UserAvatar } from "../common";
import { Empty, Spinner } from "../ui";
import { PullRequestDetail } from "./PullRequestDetail";
import { errorMessage } from "../../lib/ipc";

type Quick = "all" | "mine" | "review";

export function PullRequestsView() {
  const repo = useApp((s) => s.active);
  const bbRef = useBitbucketRepo(repo);
  const { data: account } = useBbAccount();
  const selectedPr = useApp((s) => s.selectedPr);
  const selectPr = useApp((s) => s.selectPr);
  const setCreatePrOpen = useApp((s) => s.setCreatePrOpen);
  const setSettingsOpen = useApp((s) => s.setSettingsOpen);
  const [state, setState] = useState<BbPrState>("OPEN");
  const [quick, setQuick] = useState<Quick>("all");
  const [search, setSearch] = useState("");
  const { data: prs, isLoading, error } = usePullRequests(bbRef, [state]);
  const { data: pipelines } = usePipelines(bbRef);

  const me = account?.user.uuid;
  const list = useMemo(() => {
    const q = search.trim().toLowerCase();
    return (prs ?? []).filter((pr) => {
      if (quick === "mine" && pr.author.uuid !== me) return false;
      if (
        quick === "review" &&
        !(pr.reviewers ?? []).some((r) => r.uuid === me) &&
        !(pr.participants ?? []).some((p) => p.role === "REVIEWER" && p.user.uuid === me)
      )
        return false;
      if (!q) return true;
      return (
        pr.title.toLowerCase().includes(q) ||
        String(pr.id) === q.replace("#", "") ||
        pr.source.branch.name.toLowerCase().includes(q) ||
        pr.author.display_name.toLowerCase().includes(q)
      );
    });
  }, [prs, quick, search, me]);

  const ciFor = (hash?: string) => {
    if (!hash) return null;
    const p = pipelines?.values.find((x) => x.target?.commit?.hash?.startsWith(hash));
    return p ? pipelineStatus(p.state) : null;
  };

  if (!bbRef) return <Empty icon={<GitPullRequest size={28} />} title="No Bitbucket remote">This repository has no bitbucket.org remote.</Empty>;
  if (!account)
    return (
      <Empty icon={<KeyRound size={28} />} title="Connect Bitbucket">
        Add your Atlassian API token to see pull requests.
        <div style={{ marginTop: 12 }}>
          <button className="btn btn-primary" onClick={() => setSettingsOpen(true)}>
            Open settings
          </button>
        </div>
      </Empty>
    );

  return (
    <div className="list-view">
      <div className="list-pane" style={{ width: 400 }}>
        <div className="list-toolbar">
          <span className="title">Pull requests</span>
          <button className="btn btn-sm btn-primary" onClick={() => setCreatePrOpen(true)}>
            <GitPullRequestCreate size={12} /> New
          </button>
        </div>
        <div className="list-toolbar">
          <div className="segmented">
            {(["OPEN", "MERGED", "DECLINED"] as BbPrState[]).map((s) => (
              <button key={s} className={state === s ? "on" : ""} onClick={() => setState(s)}>
                {s[0] + s.slice(1).toLowerCase()}
              </button>
            ))}
          </div>
          <div className="segmented">
            <button className={quick === "all" ? "on" : ""} onClick={() => setQuick("all")}>
              All
            </button>
            <button className={quick === "mine" ? "on" : ""} onClick={() => setQuick("mine")}>
              Mine
            </button>
            <button className={quick === "review" ? "on" : ""} onClick={() => setQuick("review")}>
              To review
            </button>
          </div>
          <div className="row" style={{ position: "relative", width: "100%" }}>
            <Search size={12} style={{ position: "absolute", left: 8 }} className="faint" />
            <input className="input" style={{ paddingLeft: 24, height: 24 }} placeholder="Filter by title, branch, author, #id" value={search} onChange={(e) => setSearch(e.target.value)} />
          </div>
        </div>
        <div className="list-scroll">
          {isLoading && (
            <div className="empty">
              <Spinner />
            </div>
          )}
          {error && <div className="diff-note">{errorMessage(error)}</div>}
          {!isLoading && list.length === 0 && !error && <div className="diff-note">No pull requests.</div>}
          {list.map((pr) => {
            const r = reviewSummary(pr);
            const ci = ciFor(pr.source.commit?.hash);
            return (
              <div key={pr.id} className={`list-row ${selectedPr === pr.id ? "active" : ""}`} onClick={() => selectPr(pr.id)}>
                <UserAvatar user={pr.author} size={24} />
                <div className="grow">
                  <div className="title">
                    {pr.draft && <span className="badge draft" style={{ marginRight: 5 }}>Draft</span>}
                    {pr.title}
                  </div>
                  <div className="sub">
                    <span>#{pr.id}</span>
                    <span className="branch-flow">
                      <span className="b">{pr.source.branch.name}</span>→<span className="b">{pr.destination.branch.name}</span>
                    </span>
                  </div>
                  <div className="sub">
                    <span>{relTime(pr.updated_on)}</span>
                    {!!pr.comment_count && (
                      <span className="row" style={{ gap: 3 }}>
                        <MessageSquare size={11} />
                        {pr.comment_count}
                      </span>
                    )}
                    {r.approvals.length > 0 && <span style={{ color: "var(--green)" }}>✓ {r.approvals.length}</span>}
                    {r.changesRequested.length > 0 && <span style={{ color: "var(--yellow)" }}>✎ {r.changesRequested.length}</span>}
                    <span className="grow" />
                    {ci && <RunIcon status={ci} size={13} />}
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      </div>
      <div className="detail-pane">
        {selectedPr ? (
          <PullRequestDetail key={selectedPr} id={selectedPr} bbRef={bbRef} />
        ) : (
          <Empty icon={<GitPullRequest size={28} />} title="Select a pull request" />
        )}
      </div>
    </div>
  );
}
