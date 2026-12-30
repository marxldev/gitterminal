import { keepPreviousData, useQuery, useQueryClient } from "@tanstack/react-query";
import { useMemo } from "react";
import { bb, git } from "../lib/ipc";
import { findBitbucketRemote, pipelineStatus, type BbRepoRef } from "../lib/bitbucket";
import type { BbPrState, Refs, Status } from "../lib/types";
import { useApp } from "../store";

export function useActiveRepo(): string | null {
  return useApp((s) => s.active);
}

export function useStatus(repo: string | null) {
  return useQuery({
    queryKey: ["status", repo],
    queryFn: () => git.status(repo!),
    enabled: !!repo,
    refetchInterval: 4000,
    refetchIntervalInBackground: false,
  });
}

export function useRefs(repo: string | null) {
  return useQuery({
    queryKey: ["refs", repo],
    queryFn: () => git.refs(repo!),
    enabled: !!repo,
    refetchInterval: 8000,
    refetchIntervalInBackground: false,
  });
}

/** Changes whenever any ref or HEAD moves, so the log reloads after commits made outside the app too. */
function refsFingerprint(refs: Refs | undefined, status: Status | undefined): string {
  if (!refs) return "";
  let h = 0;
  const add = (s: string) => {
    for (let i = 0; i < s.length; i++) h = (h * 33 + s.charCodeAt(i)) >>> 0;
  };
  for (const b of refs.local) add(b.name + b.sha);
  for (const b of refs.remote) add(b.name + b.sha);
  for (const t of refs.tags) add(t.name + t.sha);
  add(status?.oid ?? "");
  return String(h);
}

export function useLog(repo: string | null) {
  const limit = useApp((s) => s.settings.logLimit);
  const { data: refs } = useRefs(repo);
  const { data: status } = useStatus(repo);
  const fp = refsFingerprint(refs, status);
  return useQuery({
    queryKey: ["log", repo, limit, fp],
    queryFn: () => git.log(repo!, limit),
    enabled: !!repo && !!refs,
    staleTime: Infinity,
    placeholderData: keepPreviousData,
  });
}

export function useCommitDetail(repo: string | null, sha: string | null) {
  return useQuery({
    queryKey: ["commit", repo, sha],
    queryFn: () => git.commitDetail(repo!, sha!),
    enabled: !!repo && !!sha,
    staleTime: Infinity,
  });
}

export function useBitbucketRepo(repo: string | null): BbRepoRef | null {
  const { data: refs } = useRefs(repo);
  return useMemo(() => (refs ? findBitbucketRemote(refs.remotes) : null), [refs]);
}

/** The repo's git-flow setup (null until configured). */
export function useFlowConfig(repo: string | null) {
  return useQuery({
    queryKey: ["flow", repo],
    queryFn: () => git.flowConfig(repo!),
    enabled: !!repo,
    staleTime: 60_000,
  });
}

export function useBbAccount() {
  return useQuery({
    queryKey: ["bb", "account"],
    queryFn: () => bb.account(),
    staleTime: 10 * 60 * 1000,
    retry: false,
  });
}

export function useBbOAuthAvailable() {
  return useQuery({
    queryKey: ["bb-oauth-available"],
    queryFn: () => bb.oauthAvailable(),
    staleTime: Infinity,
  });
}

export function usePullRequests(ref: BbRepoRef | null, states: BbPrState[]) {
  const { data: account } = useBbAccount();
  return useQuery({
    queryKey: ["bb", "prs", ref?.workspace, ref?.repo, states.join(",")],
    queryFn: () => bb.pullRequests(ref!, states),
    enabled: !!ref && !!account,
    refetchInterval: 60_000,
    refetchIntervalInBackground: false,
  });
}

export function usePipelines(ref: BbRepoRef | null, page = 1) {
  const { data: account } = useBbAccount();
  return useQuery({
    queryKey: ["bb", "pipelines", ref?.workspace, ref?.repo, page],
    queryFn: () => bb.pipelines(ref!, page),
    enabled: !!ref && !!account,
    refetchInterval: (q) => {
      const running = q.state.data?.values.some((p) => {
        const s = pipelineStatus(p.state);
        return s === "running" || s === "pending";
      });
      return running ? 8000 : 45_000;
    },
    refetchIntervalInBackground: true,
  });
}

/** Refresh everything that depends on the working tree / refs of a repo. */
export function useInvalidateRepo() {
  const qc = useQueryClient();
  return (repo: string | null) => {
    if (!repo) return;
    qc.invalidateQueries({ queryKey: ["status", repo] });
    qc.invalidateQueries({ queryKey: ["refs", repo] });
    qc.invalidateQueries({ queryKey: ["log", repo] });
    qc.invalidateQueries({ queryKey: ["diff", repo] });
    qc.invalidateQueries({ queryKey: ["flow", repo] });
  };
}
