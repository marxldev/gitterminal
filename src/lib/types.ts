// ---------------------------------------------------------------- git

export interface RepoInfo {
  root: string;
  name: string;
  gitDir: string;
}

export interface Commit {
  hash: string;
  parents: string[];
  authorName: string;
  authorEmail: string;
  authorTime: number;
  commitTime: number;
  /** Full decorations, e.g. "HEAD -> refs/heads/main", "tag: refs/tags/v1". */
  refs: string[];
  subject: string;
}

export interface FileChange {
  path: string;
  oldPath: string | null;
  /** Porcelain letter: M A D R C T U ? (conflicts carry two letters, e.g. UU) */
  status: string;
}

export interface Status {
  branch: string | null;
  detached: boolean;
  oid: string | null;
  upstream: string | null;
  ahead: number;
  behind: number;
  stashCount: number;
  staged: FileChange[];
  unstaged: FileChange[];
  conflicted: FileChange[];
  operation: "merge" | "rebase" | "cherry-pick" | "revert" | "bisect" | null;
}

export interface Branch {
  name: string;
  fullName: string;
  sha: string;
  upstream: string | null;
  ahead: number;
  behind: number;
  gone: boolean;
  isHead: boolean;
  commitTime: number;
  subject: string;
}

export interface Tag {
  name: string;
  sha: string;
}

export interface Stash {
  name: string;
  sha: string;
  time: number;
  message: string;
}

export interface Remote {
  name: string;
  url: string;
}

export interface Refs {
  local: Branch[];
  remote: Branch[];
  tags: Tag[];
  stashes: Stash[];
  remotes: Remote[];
}

export interface NumStat {
  path: string;
  added: number | null;
  deleted: number | null;
}

export interface CommitDetail {
  hash: string;
  parents: string[];
  authorName: string;
  authorEmail: string;
  authorTime: number;
  committerName: string;
  committerEmail: string;
  commitTime: number;
  message: string;
  files: FileChange[];
  stats: NumStat[];
}

export type WorkingArea = "staged" | "unstaged" | "untracked" | "conflicted";

export type DiffTarget =
  | { kind: "working"; path: string; oldPath: string | null; area: WorkingArea }
  | { kind: "commit"; sha: string; parent: string | null; path: string; oldPath: string | null };

// ---------------------------------------------------------------- bitbucket cloud

export interface BbUser {
  uuid: string;
  display_name: string;
  nickname?: string;
  account_id?: string;
  links?: { avatar?: { href: string }; html?: { href: string } };
}

export interface BbAccount {
  /** How the user signed in: "Connect to Bitbucket" (OAuth) or an API token. */
  method: "oauth" | "api_token";
  /** Only known for API token sign-ins. */
  email: string | null;
  user: BbUser;
}

export interface BbWorkspace {
  uuid: string;
  slug: string;
  name: string;
  links?: { avatar?: { href: string } };
}

export interface BbRepo {
  uuid: string;
  slug: string;
  name: string;
  full_name: string;
  description?: string;
  is_private: boolean;
  updated_on: string;
  language?: string;
  mainbranch?: { name: string };
  project?: { key: string; name: string };
  links: {
    clone?: { name: "https" | "ssh"; href: string }[];
    html?: { href: string };
    avatar?: { href: string };
  };
}

export interface BbParticipant {
  user: BbUser;
  role: "PARTICIPANT" | "REVIEWER";
  approved: boolean;
  state: "approved" | "changes_requested" | null;
  participated_on?: string | null;
}

export interface BbRef {
  branch: { name: string };
  commit?: { hash: string };
  repository?: { full_name: string; name: string; uuid: string };
}

export type BbPrState = "OPEN" | "MERGED" | "DECLINED" | "SUPERSEDED";

export interface BbPullRequest {
  id: number;
  title: string;
  description?: string;
  rendered?: { description?: { html: string }; title?: { html: string } };
  state: BbPrState;
  draft?: boolean;
  author: BbUser;
  source: BbRef;
  destination: BbRef;
  merge_commit?: { hash: string } | null;
  comment_count?: number;
  task_count?: number;
  close_source_branch?: boolean;
  created_on: string;
  updated_on: string;
  reviewers?: BbUser[];
  participants?: BbParticipant[];
  links: { html: { href: string } };
}

export interface BbComment {
  id: number;
  content: { raw: string; html: string };
  user: BbUser;
  created_on: string;
  updated_on?: string;
  deleted?: boolean;
  pending?: boolean;
  inline?: { path: string; from: number | null; to: number | null };
  parent?: { id: number };
}

export interface BbCommitStatus {
  key: string;
  name?: string;
  state: "SUCCESSFUL" | "FAILED" | "INPROGRESS" | "STOPPED";
  url: string;
  description?: string;
  updated_on: string;
}

export interface BbDiffStat {
  status: "added" | "removed" | "modified" | "renamed" | "merge conflict" | "local deleted" | "remote deleted";
  lines_added: number;
  lines_removed: number;
  old: { path: string } | null;
  new: { path: string } | null;
}

export interface BbPipelineState {
  name: "PENDING" | "IN_PROGRESS" | "COMPLETED" | "PAUSED" | "HALTED" | string;
  type?: string;
  result?: { name: "SUCCESSFUL" | "FAILED" | "ERROR" | "STOPPED" | "EXPIRED" | string };
  stage?: { name: "RUNNING" | "PAUSED" | "PENDING" | string };
}

export interface BbPipelineTarget {
  type: string;
  ref_type?: "branch" | "tag" | "bookmark" | "named_branch";
  ref_name?: string;
  commit?: { hash: string; type?: string };
  selector?: { type: string; pattern?: string };
  source?: string;
  destination?: string;
  pullrequest?: { id: number; title?: string };
}

export interface BbPipeline {
  uuid: string;
  build_number: number;
  state: BbPipelineState;
  target: BbPipelineTarget;
  trigger?: { name: string; type?: string };
  creator?: BbUser;
  created_on: string;
  completed_on?: string;
  duration_in_seconds?: number;
  build_seconds_used?: number;
}

export interface BbStep {
  uuid: string;
  name?: string;
  state: BbPipelineState;
  started_on?: string;
  completed_on?: string;
  duration_in_seconds?: number;
  image?: { name: string };
}

export interface BbPage<T> {
  values: T[];
  next?: string;
  page?: number;
  size?: number;
  pagelen?: number;
}

// ---------------------------------------------------------------- git-flow

export type FlowKind = "feature" | "bugfix" | "release" | "hotfix";

/** Stored in the repo's git config under the standard `gitflow.*` keys. */
export interface FlowConfig {
  production: string;
  development: string;
  feature: string;
  bugfix: string;
  release: string;
  hotfix: string;
  versionTag: string;
  finish: "pr" | "local";
}

/** GET /repositories/{ws}/{repo}/branching-model (fields we use). */
export interface BbBranchingModel {
  development?: { name?: string; branch?: { name: string } | null; use_mainbranch?: boolean };
  production?: { name?: string; branch?: { name: string } | null; use_mainbranch?: boolean } | null;
  branch_types?: Array<{ kind: string; prefix: string }>;
}
