import type { BbBranchingModel, Branch, FlowConfig, FlowKind, Refs, Tag } from "./types";

export const FLOW_KINDS: FlowKind[] = ["feature", "bugfix", "release", "hotfix"];

export const FLOW_LABEL: Record<FlowKind, string> = {
  feature: "Feature",
  bugfix: "Bugfix",
  release: "Release",
  hotfix: "Hotfix",
};

export const DEFAULT_FLOW: FlowConfig = {
  production: "main",
  development: "develop",
  feature: "feature/",
  bugfix: "bugfix/",
  release: "release/",
  hotfix: "hotfix/",
  versionTag: "",
  finish: "pr",
};

/** Releases and hotfixes are named by version and end up tagged on the main branch. */
export const isVersioned = (kind: FlowKind) => kind === "release" || kind === "hotfix";

/** Where a flow branch starts. */
export function flowBase(kind: FlowKind, cfg: FlowConfig): string {
  return kind === "hotfix" ? cfg.production : cfg.development;
}

/** Where a flow branch is merged when it is finished (in order). */
export function flowTargets(kind: FlowKind, cfg: FlowConfig): string[] {
  return isVersioned(kind) ? [cfg.production, cfg.development] : [cfg.development];
}

/** feature/login → { kind: "feature", name: "login" }; the longest matching prefix wins. */
export function classifyBranch(branch: string, cfg: FlowConfig): { kind: FlowKind; name: string } | null {
  let best: { kind: FlowKind; name: string; len: number } | null = null;
  for (const kind of FLOW_KINDS) {
    const prefix = cfg[kind];
    if (prefix && branch.startsWith(prefix) && branch.length > prefix.length && (!best || prefix.length > best.len)) {
      best = { kind, name: branch.slice(prefix.length), len: prefix.length };
    }
  }
  return best && { kind: best.kind, name: best.name };
}

/**
 * Pick the ref to branch from: the remote-tracking branch (origin/develop), so a
 * stale local develop doesn't matter, unless the local branch has commits of its
 * own that aren't pushed yet or there is no remote copy.
 */
export function pickBase(branch: string, refs: Refs, remote: string | null): string | null {
  const local = refs.local.find((b) => b.name === branch);
  const remoteName = remote ? `${remote}/${branch}` : null;
  const onRemote = remoteName ? refs.remote.some((b) => b.name === remoteName) : false;
  if (local && (local.ahead > 0 || !onRemote)) return local.name;
  if (onRemote) return remoteName;
  return local?.name ?? null;
}

/** Is the branch on the remote with nothing unpushed? */
export function isPushed(branch: Branch | undefined, refs: Refs, remote: string): boolean {
  if (!branch) return false;
  const onRemote = refs.remote.some((b) => b.name === `${remote}/${branch.name}`);
  return onRemote && !!branch.upstream && branch.ahead === 0;
}

// ---------------------------------------------------------------- versions

export interface Version {
  major: number;
  minor: number;
  patch: number;
}

/** "v1.2.3" with prefix "v" → 1.2.3. Only plain x.y.z (or x.y) counts. */
export function parseVersion(tag: string, prefix: string): Version | null {
  if (!tag.startsWith(prefix)) return null;
  const m = /^(\d+)\.(\d+)(?:\.(\d+))?$/.exec(tag.slice(prefix.length));
  if (!m) return null;
  return { major: Number(m[1]), minor: Number(m[2]), patch: Number(m[3] ?? 0) };
}

export const formatVersion = (v: Version) => `${v.major}.${v.minor}.${v.patch}`;

function cmp(a: Version, b: Version) {
  return a.major - b.major || a.minor - b.minor || a.patch - b.patch;
}

export function latestVersion(tags: Tag[], prefix: string): Version | null {
  let best: Version | null = null;
  for (const t of tags) {
    const v = parseVersion(t.name, prefix);
    if (v && (!best || cmp(v, best) > 0)) best = v;
  }
  return best;
}

export function bump(v: Version | null, part: "major" | "minor" | "patch"): Version {
  const b = v ?? { major: 0, minor: 0, patch: 0 };
  if (part === "major") return { major: b.major + 1, minor: 0, patch: 0 };
  if (part === "minor") return { major: b.major, minor: b.minor + 1, patch: 0 };
  return { major: b.major, minor: b.minor, patch: b.patch + 1 };
}

/**
 * The tag prefix to use for version suggestions: the configured git-flow one,
 * else whatever most version-like tags already use ("v" or nothing).
 */
export function detectTagPrefix(tags: Tag[], configured: string | null | undefined): string {
  if (configured != null) return configured;
  let v = 0;
  let plain = 0;
  for (const t of tags) {
    if (parseVersion(t.name, "v")) v++;
    else if (parseVersion(t.name, "")) plain++;
  }
  return v > 0 && v >= plain ? "v" : "";
}

/** Next patch / minor / major version after the latest tag with this prefix. */
export function suggestVersions(tags: Tag[], prefix: string) {
  const latest = latestVersion(tags, prefix);
  return {
    latest,
    patch: formatVersion(bump(latest, "patch")),
    minor: formatVersion(bump(latest, "minor")),
    major: formatVersion(bump(latest, "major")),
  };
}

/** The version a release/hotfix branch is for: release/1.4.0 → "1.4.0" (prefix of the tag stripped too). */
export function versionFromBranch(name: string, tagPrefix: string): string {
  return tagPrefix && name.startsWith(tagPrefix) ? name.slice(tagPrefix.length) : name;
}

// ---------------------------------------------------------------- Bitbucket branching model

/** Read development/production branches and prefixes from Bitbucket's branching model. */
export function flowFromBranchingModel(model: BbBranchingModel, mainBranch: string | null): Partial<FlowConfig> {
  const out: Partial<FlowConfig> = {};
  const p = model.production;
  // No production branch configured: Bitbucket's main branch is the release branch.
  const prod = p && !p.use_mainbranch ? (p.branch?.name ?? p.name) : (mainBranch ?? p?.branch?.name ?? p?.name);
  if (prod) out.production = prod;
  // "Use main branch" for development is Bitbucket's untouched default, not a git-flow setup.
  const d = model.development;
  const dev = d && !d.use_mainbranch ? (d.branch?.name ?? d.name) : undefined;
  if (dev && dev !== out.production) out.development = dev;
  for (const t of model.branch_types ?? []) {
    if ((FLOW_KINDS as string[]).includes(t.kind) && t.prefix) out[t.kind as FlowKind] = t.prefix;
  }
  return out;
}

/** BBQL string literal for a branch name. */
export function bbqlString(s: string): string {
  return `"${s.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;
}
