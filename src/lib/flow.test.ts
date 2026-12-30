import { describe, expect, it } from "vitest";
import {
  DEFAULT_FLOW,
  bbqlString,
  classifyBranch,
  detectTagPrefix,
  flowBase,
  flowFromBranchingModel,
  flowTargets,
  isPushed,
  pickBase,
  suggestVersions,
  versionFromBranch,
} from "./flow";
import type { Branch, Refs } from "./types";

const cfg = { ...DEFAULT_FLOW, production: "master" };
const tag = (name: string) => ({ name, sha: "x" });
const branch = (name: string, p: Partial<Branch> = {}): Branch => ({
  name,
  fullName: `refs/heads/${name}`,
  sha: "s",
  upstream: null,
  ahead: 0,
  behind: 0,
  gone: false,
  isHead: false,
  commitTime: 0,
  subject: "",
  ...p,
});
const refs = (local: Branch[], remote: string[]): Refs => ({
  local,
  remote: remote.map((n) => branch(n)),
  tags: [],
  stashes: [],
  remotes: [{ name: "origin", url: "git@bitbucket.org:a/b.git" }],
});

describe("git-flow branches", () => {
  it("classifies by prefix, longest prefix first", () => {
    expect(classifyBranch("feature/login", cfg)).toEqual({ kind: "feature", name: "login" });
    expect(classifyBranch("release/1.4.0", cfg)).toEqual({ kind: "release", name: "1.4.0" });
    expect(classifyBranch("feature/", cfg)).toBeNull();
    expect(classifyBranch("develop", cfg)).toBeNull();
    const nested = { ...cfg, feature: "f/", hotfix: "f/hot/" };
    expect(classifyBranch("f/hot/1.0.1", nested)).toEqual({ kind: "hotfix", name: "1.0.1" });
  });

  it("knows bases and merge targets", () => {
    expect(flowBase("feature", cfg)).toBe("develop");
    expect(flowBase("release", cfg)).toBe("develop");
    expect(flowBase("hotfix", cfg)).toBe("master");
    expect(flowTargets("bugfix", cfg)).toEqual(["develop"]);
    expect(flowTargets("hotfix", cfg)).toEqual(["master", "develop"]);
  });

  it("starts from the remote-tracking branch unless the local one has unpushed work", () => {
    expect(pickBase("develop", refs([branch("develop", { upstream: "origin/develop", behind: 3 })], ["origin/develop"]), "origin")).toBe("origin/develop");
    expect(pickBase("develop", refs([branch("develop", { upstream: "origin/develop", ahead: 1 })], ["origin/develop"]), "origin")).toBe("develop");
    expect(pickBase("develop", refs([], ["origin/develop"]), "origin")).toBe("origin/develop");
    expect(pickBase("develop", refs([branch("develop")], []), "origin")).toBe("develop");
    expect(pickBase("develop", refs([], []), "origin")).toBeNull();
  });

  it("treats a branch as pushed only when it is on the remote with nothing ahead", () => {
    const r = refs([], ["origin/feature/x"]);
    expect(isPushed(branch("feature/x", { upstream: "origin/feature/x" }), r, "origin")).toBe(true);
    expect(isPushed(branch("feature/x", { upstream: "origin/feature/x", ahead: 2 }), r, "origin")).toBe(false);
    expect(isPushed(branch("feature/y"), r, "origin")).toBe(false);
  });
});

describe("versions", () => {
  it("suggests the next versions after the latest matching tag", () => {
    const tags = ["v1.2.0", "v1.10.1", "v1.9.9", "nightly", "2.0.0", "v1.10.1-rc1"].map(tag);
    expect(suggestVersions(tags, "v")).toMatchObject({ patch: "1.10.2", minor: "1.11.0", major: "2.0.0" });
    expect(suggestVersions(tags, "")).toMatchObject({ patch: "2.0.1", minor: "2.1.0", major: "3.0.0" });
    expect(suggestVersions([], "v")).toMatchObject({ latest: null, patch: "0.0.1", minor: "0.1.0" });
  });

  it("detects the tag prefix in use unless git-flow configured one", () => {
    expect(detectTagPrefix(["v1.0.0", "v1.1.0", "2.0"].map(tag), null)).toBe("v");
    expect(detectTagPrefix(["1.0.0", "1.1.0"].map(tag), undefined)).toBe("");
    expect(detectTagPrefix(["v1.0.0"].map(tag), "")).toBe("");
    expect(detectTagPrefix([], "rel-")).toBe("rel-");
  });

  it("reads the version from a release branch name", () => {
    expect(versionFromBranch("1.4.0", "v")).toBe("1.4.0");
    expect(versionFromBranch("v1.4.0", "v")).toBe("1.4.0");
  });
});

describe("Bitbucket branching model", () => {
  it("maps branches and enabled prefixes", () => {
    const model = {
      development: { name: "develop", branch: { name: "develop" }, use_mainbranch: false },
      production: { name: "master", branch: { name: "master" }, use_mainbranch: false },
      branch_types: [
        { kind: "feature", prefix: "feature/" },
        { kind: "hotfix", prefix: "hot/" },
        { kind: "custom", prefix: "x/" },
      ],
    };
    expect(flowFromBranchingModel(model, "main")).toEqual({ development: "develop", production: "master", feature: "feature/", hotfix: "hot/" });
    expect(flowFromBranchingModel({ development: { name: "dev" } }, "main")).toEqual({ development: "dev", production: "main" });
  });

  it("ignores Bitbucket's default model where development is the main branch", () => {
    // What an untouched repo returns: development = main branch, no production branch.
    const model = {
      development: { name: "master", branch: { name: "master" }, use_mainbranch: true },
      production: null,
      branch_types: [{ kind: "feature", prefix: "feature/" }],
    };
    expect(flowFromBranchingModel(model, "master")).toEqual({ production: "master", feature: "feature/" });
  });

  it("escapes BBQL strings", () => {
    expect(bbqlString('feature/a"b')).toBe('"feature/a\\"b"');
  });
});
