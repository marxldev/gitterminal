import { invoke } from "@tauri-apps/api/core";
import type {
  BbAccount,
  BbBranchingModel,
  BbComment,
  BbCommitStatus,
  BbDiffStat,
  BbPage,
  BbPipeline,
  BbPipelineTarget,
  BbPrState,
  BbPullRequest,
  BbRepo,
  BbStep,
  BbUser,
  BbWorkspace,
  Commit,
  CommitDetail,
  FlowConfig,
  FlowKind,
  Refs,
  RepoInfo,
  Status,
  WorkingArea,
} from "./types";

export class AppError extends Error {
  kind: string;
  constructor(kind: string, message: string) {
    super(message);
    this.kind = kind;
  }
}

async function call<T>(cmd: string, args?: Record<string, unknown>): Promise<T> {
  try {
    return await invoke<T>(cmd, args);
  } catch (e) {
    if (e && typeof e === "object" && "message" in e) {
      const p = e as { kind?: string; message: string };
      throw new AppError(p.kind ?? "other", p.message);
    }
    throw new AppError("other", String(e));
  }
}

export const git = {
  version: () => call<string>("git_version"),
  launchPaths: () => call<string[]>("launch_paths"),
  open: (path: string) => call<RepoInfo>("repo_open", { path }),
  log: (repo: string, limit: number) => call<Commit[]>("repo_log", { repo, limit }),
  status: (repo: string) => call<Status>("repo_status", { repo }),
  refs: (repo: string) => call<Refs>("repo_refs", { repo }),
  diffWorking: (repo: string, path: string, oldPath: string | null, kind: WorkingArea, context: number) =>
    call<string>("diff_working", { repo, path, oldPath, kind, context }),
  commitDetail: (repo: string, sha: string) => call<CommitDetail>("commit_detail", { repo, sha }),
  diffCommitFile: (
    repo: string,
    sha: string,
    parent: string | null,
    path: string,
    oldPath: string | null,
    context: number,
  ) => call<string>("diff_commit_file", { repo, sha, parent, path, oldPath, context }),
  stage: (repo: string, paths: string[]) => call<void>("stage_paths", { repo, paths }),
  unstage: (repo: string, paths: string[]) => call<void>("unstage_paths", { repo, paths }),
  discard: (repo: string, paths: string[], untracked: string[]) =>
    call<void>("discard_paths", { repo, paths, untracked }),
  applyPatch: (repo: string, patch: string, cached: boolean, reverse: boolean) =>
    call<void>("apply_patch", { repo, patch, cached, reverse }),
  commit: (repo: string, message: string, amend: boolean, noVerify: boolean) =>
    call<string>("commit", { repo, message, amend, noVerify }),
  lastCommitMessage: (repo: string) => call<string>("last_commit_message", { repo }),
  checkout: (repo: string, target: string, kind: "local" | "remote" | "detached") =>
    call<void>("checkout", { repo, target, kind }),
  createBranch: (repo: string, name: string, start: string | null, checkout: boolean) =>
    call<void>("create_branch", { repo, name, start, checkout }),
  deleteBranch: (repo: string, name: string, force: boolean) => call<void>("delete_branch", { repo, name, force }),
  renameBranch: (repo: string, old: string, newName: string) =>
    call<void>("rename_branch", { repo, old, new: newName }),
  historyAction: (
    repo: string,
    action: "merge" | "rebase" | "cherry-pick" | "revert" | "reset",
    target: string,
    mode?: "soft" | "mixed" | "hard",
  ) => call<string>("history_action", { repo, action, target, mode: mode ?? null }),
  createTag: (repo: string, name: string, sha: string, message: string | null) =>
    call<void>("create_tag", { repo, name, sha, message }),
  deleteTag: (repo: string, name: string) => call<void>("delete_tag", { repo, name }),
  flowConfig: (repo: string) => call<FlowConfig | null>("flow_config", { repo }),
  flowSave: (repo: string, config: FlowConfig) => call<void>("flow_save", { repo, config }),
  flowStart: (repo: string, branch: string, base: string) => call<void>("flow_start", { repo, branch, base }),
  flowFinishLocal: (
    repo: string,
    p: {
      kind: FlowKind;
      branch: string;
      production: string;
      development: string;
      tag: string | null;
      tagMessage: string | null;
      deleteBranch: boolean;
    },
  ) => call<void>("flow_finish_local", { repo, ...p }),
  stash: (
    repo: string,
    action: "push" | "pop" | "apply" | "drop",
    opts: { name?: string; message?: string; includeUntracked?: boolean } = {},
  ) =>
    call<void>("stash_action", {
      repo,
      action,
      name: opts.name ?? null,
      message: opts.message ?? null,
      includeUntracked: opts.includeUntracked ?? false,
    }),
  operationControl: (repo: string, operation: string, action: "abort" | "continue" | "skip") =>
    call<void>("operation_control", { repo, operation, action }),
  resolveConflict: (repo: string, path: string, side: "ours" | "theirs" | "mark") =>
    call<void>("resolve_conflict", { repo, path, side }),
  fetch: (repo: string, opId: string, useToken: boolean) => call<string>("git_fetch", { repo, opId, useToken }),
  pull: (repo: string, opId: string, useToken: boolean, mode: "ff-only" | "merge" | "rebase") =>
    call<string>("git_pull", { repo, opId, useToken, mode }),
  push: (repo: string, opId: string, useToken: boolean, remote: string, setUpstream: boolean, force: boolean) =>
    call<string>("git_push", { repo, opId, useToken, remote, setUpstream, force }),
  deleteRemoteBranch: (repo: string, opId: string, useToken: boolean, remote: string, branch: string) =>
    call<string>("git_delete_remote_branch", { repo, opId, useToken, remote, branch }),
  pushRefs: (repo: string, opId: string, useToken: boolean, remote: string, refs: string[], setUpstream: boolean) =>
    call<string>("git_push_refs", { repo, opId, useToken, remote, refs, setUpstream }),
  deleteRemoteTag: (repo: string, opId: string, useToken: boolean, remote: string, tag: string) =>
    call<string>("git_delete_remote_tag", { repo, opId, useToken, remote, tag }),
  clone: (url: string, dest: string, opId: string, useToken: boolean) =>
    call<RepoInfo>("git_clone", { url, dest, opId, useToken }),
};

type R = { workspace: string; repo: string };

export const bb = {
  account: () => call<BbAccount | null>("bb_account"),
  signIn: (email: string, token: string) => call<BbAccount>("bb_sign_in", { email, token }),
  /** Whether this build offers "Connect to Bitbucket" (has an OAuth consumer). */
  oauthAvailable: () => call<boolean>("bb_oauth_available"),
  /** Opens bitbucket.org in the browser and resolves once the user approved. */
  oauthSignIn: () => call<BbAccount>("bb_oauth_sign_in"),
  oauthCancel: () => call<void>("bb_oauth_cancel"),
  signOut: () => call<void>("bb_sign_out"),
  workspaces: () => call<Array<{ workspace?: BbWorkspace } & Partial<BbWorkspace>>>("bb_workspaces"),
  repositories: (workspace: string, query: string | null, page: number) =>
    call<BbPage<BbRepo>>("bb_repositories", { workspace, query, page }),
  repository: (r: R) => call<BbRepo>("bb_repository", r),
  pullRequests: (r: R, states: BbPrState[], query: string | null = null) =>
    call<BbPullRequest[]>("bb_pull_requests", { ...r, states, query }),
  pullRequest: (r: R, id: number) => call<BbPullRequest>("bb_pull_request", { ...r, id }),
  prDiff: (r: R, id: number) => call<string>("bb_pr_diff", { ...r, id }),
  prDiffstat: (r: R, id: number) => call<BbDiffStat[]>("bb_pr_diffstat", { ...r, id }),
  prComments: (r: R, id: number) => call<BbComment[]>("bb_pr_comments", { ...r, id }),
  prStatuses: (r: R, id: number) => call<BbCommitStatus[]>("bb_pr_statuses", { ...r, id }),
  prComment: (
    r: R,
    id: number,
    raw: string,
    inline?: { path: string; lineTo?: number | null; lineFrom?: number | null },
    parent?: number,
  ) =>
    call<BbComment>("bb_pr_comment", {
      ...r,
      id,
      raw,
      path: inline?.path ?? null,
      lineTo: inline?.lineTo ?? null,
      lineFrom: inline?.lineFrom ?? null,
      parent: parent ?? null,
    }),
  prDeleteComment: (r: R, id: number, commentId: number) =>
    call<void>("bb_pr_delete_comment", { ...r, id, commentId }),
  prReview: (r: R, id: number, action: "approve" | "unapprove" | "request-changes" | "unrequest-changes") =>
    call<unknown>("bb_pr_review", { ...r, id, action }),
  prMerge: (r: R, id: number, strategy: string, closeSourceBranch: boolean, message: string | null) =>
    call<BbPullRequest | { pending: true }>("bb_pr_merge", { ...r, id, strategy, closeSourceBranch, message }),
  prDecline: (r: R, id: number) => call<BbPullRequest>("bb_pr_decline", { ...r, id }),
  prCreate: (
    r: R,
    p: {
      title: string;
      description: string;
      source: string;
      destination: string;
      closeSourceBranch: boolean;
      reviewers: string[];
    },
  ) => call<BbPullRequest>("bb_pr_create", { ...r, ...p }),
  branchingModel: (r: R) => call<BbBranchingModel>("bb_branching_model", r),
  defaultReviewers: (r: R) => call<Array<{ user: BbUser; reviewer_type?: string }>>("bb_default_reviewers", r),
  commitStatuses: (r: R, sha: string) => call<BbCommitStatus[]>("bb_commit_statuses", { ...r, sha }),
  pipelines: (r: R, page: number) => call<BbPage<BbPipeline>>("bb_pipelines", { ...r, page }),
  pipeline: (r: R, uuid: string) => call<BbPipeline>("bb_pipeline", { ...r, uuid }),
  pipelineSteps: (r: R, uuid: string) => call<BbStep[]>("bb_pipeline_steps", { ...r, uuid }),
  stepLog: (r: R, pipeline: string, step: string) => call<string>("bb_step_log", { ...r, pipeline, step }),
  runPipeline: (r: R, target: BbPipelineTarget) => call<BbPipeline>("bb_run_pipeline", { ...r, target }),
  stopPipeline: (r: R, uuid: string) => call<void>("bb_stop_pipeline", { ...r, uuid }),
};

export function errorMessage(e: unknown): string {
  if (e instanceof Error) return e.message;
  return String(e);
}
