import { useEffect, useMemo, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { X } from "lucide-react";
import { bb, errorMessage } from "../../lib/ipc";
import type { BbUser } from "../../lib/types";
import { useApp } from "../../store";
import { useBbAccount, useBitbucketRepo, useFlowConfig, useLog, useRefs, useStatus } from "../../hooks/queries";
import { useNetworkActions } from "../../hooks/actions";
import { UserAvatar } from "../common";
import { Modal, Spinner, toast } from "../ui";

function humanize(branch: string) {
  const last = branch.split("/").pop() ?? branch;
  const s = last.replace(/[-_]+/g, " ").trim();
  return s ? s[0].toUpperCase() + s.slice(1) : branch;
}

export function CreatePullRequest() {
  const setOpen = useApp((s) => s.setCreatePrOpen);
  const prefill = useApp((s) => s.createPrPrefill);
  const repo = useApp((s) => s.active);
  const { data: flow } = useFlowConfig(repo);
  const bbRef = useBitbucketRepo(repo)!;
  const { data: account } = useBbAccount();
  const { data: refs } = useRefs(repo);
  const { data: status } = useStatus(repo);
  const { data: commits } = useLog(repo);
  const net = useNetworkActions();
  const qc = useQueryClient();

  const remoteBranches = useMemo(
    () => (refs?.remote ?? []).filter((b) => b.name.startsWith(`${bbRef.remote}/`)).map((b) => b.name.slice(bbRef.remote.length + 1)),
    [refs, bbRef.remote],
  );
  const [source, setSource] = useState(prefill?.source ?? status?.branch ?? "");
  const [dest, setDest] = useState(prefill?.destination ?? "");
  const [title, setTitle] = useState(prefill?.title ?? "");
  const [description, setDescription] = useState(prefill?.description ?? "");
  const [closeSource, setCloseSource] = useState(prefill?.closeSourceBranch ?? true);
  const [reviewers, setReviewers] = useState<BbUser[]>([]);
  const [busy, setBusy] = useState(false);

  const repoInfo = useQuery({ queryKey: ["bb", "repo", bbRef.workspace, bbRef.repo], queryFn: () => bb.repository(bbRef), staleTime: 10 * 60_000 });
  const defaults = useQuery({ queryKey: ["bb", "default-reviewers", bbRef.workspace, bbRef.repo], queryFn: () => bb.defaultReviewers(bbRef), staleTime: 10 * 60_000 });

  useEffect(() => {
    if (!dest && repoInfo.data?.mainbranch?.name) setDest(repoInfo.data.mainbranch.name);
  }, [repoInfo.data, dest]);

  useEffect(() => {
    if (defaults.data) setReviewers(defaults.data.map((d) => d.user).filter((u) => u.uuid !== account?.user.uuid));
  }, [defaults.data, account]);

  useEffect(() => {
    if (!source || (prefill?.title && source === prefill.source)) return;
    const tip = refs?.local.find((b) => b.name === source);
    const subject = commits?.find((c) => c.hash === tip?.sha)?.subject;
    setTitle(subject ?? humanize(source));
  }, [source, refs, commits, prefill]);

  // Never let a merge delete a long-lived branch on Bitbucket.
  const protectedSource =
    source === repoInfo.data?.mainbranch?.name || source === flow?.production || source === flow?.development;
  const sourceOptions = useMemo(() => {
    const names = (refs?.local ?? []).map((b) => b.name);
    return source && !names.includes(source) ? [source, ...names] : names;
  }, [refs, source]);

  const pushed = remoteBranches.includes(source);
  const localBranch = refs?.local.find((b) => b.name === source);
  const unpushedCommits = localBranch?.ahead ?? 0;

  const create = async () => {
    setBusy(true);
    try {
      const pr = await bb.prCreate(bbRef, {
        title: title.trim(),
        description,
        source,
        destination: dest,
        closeSourceBranch: closeSource && !protectedSource,
        reviewers: reviewers.map((r) => r.uuid),
      });
      toast.success(`Created pull request #${pr.id}`);
      qc.invalidateQueries({ queryKey: ["bb", "prs"] });
      useApp.getState().setView("prs");
      useApp.getState().selectPr(pr.id);
      setOpen(false);
    } catch (e) {
      toast.error("Could not create pull request", errorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal onClose={() => !busy && setOpen(false)} width={560}>
      <div className="modal-title">New pull request</div>
      <div className="row" style={{ marginBottom: 12, gap: 8 }}>
        <div className="field grow" style={{ margin: 0 }}>
          <label>From</label>
          <select className="select" value={source} onChange={(e) => setSource(e.target.value)}>
            {sourceOptions.map((name) => (
              <option key={name} value={name}>
                {name}
              </option>
            ))}
          </select>
        </div>
        <span style={{ marginTop: 18 }}>→</span>
        <div className="field grow" style={{ margin: 0 }}>
          <label>Into</label>
          <select className="select" value={dest} onChange={(e) => setDest(e.target.value)}>
            {remoteBranches.map((b) => (
              <option key={b} value={b}>
                {b}
              </option>
            ))}
          </select>
        </div>
      </div>
      {!pushed && source && (
        <div className="callout" style={{ background: "var(--yellow-soft)" }}>
          <b>{source}</b> isn't on Bitbucket yet.{" "}
          {localBranch?.isHead ? (
            <button className="btn btn-sm" onClick={() => net.push()}>
              Push it now
            </button>
          ) : (
            "Check it out and push it first."
          )}
        </div>
      )}
      {pushed && unpushedCommits > 0 && (
        <div className="callout" style={{ background: "var(--yellow-soft)" }}>
          {unpushedCommits} local commit{unpushedCommits === 1 ? " is" : "s are"} not pushed and won't be part of the PR.
        </div>
      )}
      <div className="field">
        <label>Title</label>
        <input className="input" value={title} onChange={(e) => setTitle(e.target.value)} />
      </div>
      <div className="field">
        <label>Description</label>
        <textarea className="textarea" rows={6} value={description} onChange={(e) => setDescription(e.target.value)} placeholder="Markdown supported" />
      </div>
      <div className="field">
        <label>Reviewers</label>
        <div className="row" style={{ flexWrap: "wrap", gap: 6 }}>
          {defaults.isLoading && <Spinner />}
          {reviewers.length === 0 && !defaults.isLoading && <span className="faint">No default reviewers configured.</span>}
          {reviewers.map((u) => (
            <span key={u.uuid} className="badge" style={{ height: 22, paddingLeft: 3 }}>
              <UserAvatar user={u} size={16} />
              {u.display_name}
              <button className="icon-btn" style={{ width: 16, height: 16 }} onClick={() => setReviewers(reviewers.filter((r) => r.uuid !== u.uuid))}>
                <X size={10} />
              </button>
            </span>
          ))}
        </div>
      </div>
      <label className="check" title={protectedSource ? `${source} is a long-lived branch and is never deleted` : undefined}>
        <input
          type="checkbox"
          checked={closeSource && !protectedSource}
          disabled={protectedSource}
          onChange={(e) => setCloseSource(e.target.checked)}
        />
        Close source branch after merge
      </label>
      <div className="modal-actions">
        <button className="btn" disabled={busy} onClick={() => setOpen(false)}>
          Cancel
        </button>
        <button className="btn btn-primary" disabled={busy || !pushed || !dest || !title.trim() || source === dest} onClick={create}>
          {busy && <Spinner size={11} />} Create pull request
        </button>
      </div>
    </Modal>
  );
}
