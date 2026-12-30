import type { BbCommitStatus, BbPipelineState, BbPullRequest, BbUser, Remote } from "./types";

export interface BbRepoRef {
  workspace: string;
  repo: string;
  remote: string;
}

/** bitbucket.org or any subdomain of it (ssh., altssh., www.), nothing else. */
const BB_HOST = String.raw`(?:[a-z0-9-]+\.)*bitbucket\.org`;
const PATH = String.raw`([^/\s]+)\/([^/\s]+?)(?:\.git)?\/?$`;
/** scp-like: [user@]host:ws/repo(.git) */
const SCP_RE = new RegExp(String.raw`^(?:[^@/\s]+@)?${BB_HOST}:${PATH}`, "i");
/** URL form: ssh://, git+ssh:// or http(s)://, optional user info and port. */
const URL_RE = new RegExp(String.raw`^(?:ssh|git\+ssh|https?):\/\/(?:[^@/\s]+@)?${BB_HOST}(?::\d+)?\/${PATH}`, "i");

/**
 * Parse a Bitbucket Cloud remote URL:
 *   git@bitbucket.org:ws/repo.git
 *   git@ssh.bitbucket.org:ws/repo.git
 *   ssh://git@altssh.bitbucket.org:443/ws/repo.git
 *   https://user@bitbucket.org/ws/repo.git
 */
export function parseBitbucketUrl(url: string): { workspace: string; repo: string } | null {
  const u = url.trim();
  const m = SCP_RE.exec(u) ?? URL_RE.exec(u);
  if (!m) return null;
  return { workspace: decodeURIComponent(m[1]), repo: decodeURIComponent(m[2]).toLowerCase() };
}

/**
 * HTTPS URL on bitbucket.org itself: the only host the backend's token
 * credential helper is scoped to (`credential.https://bitbucket.org.helper`).
 */
export function isBitbucketHttpsUrl(url: string | undefined): boolean {
  return !!url && /^https:\/\/(?:[^@/\s]+@)?bitbucket\.org(?::443)?\//i.test(url.trim());
}

/** Pick the Bitbucket remote for a repository, preferring `origin`. */
export function findBitbucketRemote(remotes: Remote[]): BbRepoRef | null {
  const sorted = [...remotes].sort((a, b) => Number(b.name === "origin") - Number(a.name === "origin"));
  for (const r of sorted) {
    const p = parseBitbucketUrl(r.url);
    if (p) return { ...p, remote: r.name };
  }
  return null;
}

export type RunStatus = "success" | "failed" | "running" | "pending" | "stopped" | "paused" | "error";

export function pipelineStatus(state: BbPipelineState | undefined): RunStatus {
  if (!state) return "pending";
  switch (state.name) {
    case "COMPLETED":
      switch (state.result?.name) {
        case "SUCCESSFUL":
          return "success";
        case "FAILED":
          return "failed";
        case "STOPPED":
          return "stopped";
        default:
          return "error";
      }
    case "IN_PROGRESS":
      return state.stage?.name === "PAUSED" ? "paused" : "running";
    case "PAUSED":
      return "paused";
    case "HALTED":
      return "stopped";
    case "PENDING":
    default:
      return "pending";
  }
}

export function commitStatusRun(state: BbCommitStatus["state"]): RunStatus {
  switch (state) {
    case "SUCCESSFUL":
      return "success";
    case "FAILED":
      return "failed";
    case "INPROGRESS":
      return "running";
    default:
      return "stopped";
  }
}

/** Aggregate several build statuses into one (worst wins). */
export function aggregate(runs: RunStatus[]): RunStatus | null {
  if (runs.length === 0) return null;
  const rank: RunStatus[] = ["failed", "error", "running", "pending", "paused", "stopped", "success"];
  return [...runs].sort((a, b) => rank.indexOf(a) - rank.indexOf(b))[0];
}

export function avatarUrl(u: BbUser | undefined): string | undefined {
  return u?.links?.avatar?.href;
}

export function reviewSummary(pr: BbPullRequest) {
  const parts = pr.participants ?? [];
  return {
    approvals: parts.filter((p) => p.approved || p.state === "approved"),
    changesRequested: parts.filter((p) => p.state === "changes_requested"),
    reviewers: parts.filter((p) => p.role === "REVIEWER"),
  };
}

export const MERGE_STRATEGIES: { value: string; label: string }[] = [
  { value: "merge_commit", label: "Merge commit" },
  { value: "squash", label: "Squash" },
  { value: "fast_forward", label: "Fast-forward" },
  { value: "squash_fast_forward", label: "Squash, fast-forward only" },
  { value: "rebase_fast_forward", label: "Rebase, fast-forward" },
  { value: "rebase_merge", label: "Rebase, merge commit" },
];
