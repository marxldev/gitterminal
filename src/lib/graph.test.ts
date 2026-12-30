import { describe, expect, it } from "vitest";
import { layoutGraph, WIP_HASH } from "./graph";
import { isBitbucketHttpsUrl, parseBitbucketUrl } from "./bitbucket";
import { compactLabels, parseDecorations } from "./refs";

const c = (hash: string, ...parents: string[]) => ({ hash, parents });

describe("layoutGraph", () => {
  it("keeps a linear history in one lane", () => {
    const { rows, width } = layoutGraph([c("c", "b"), c("b", "a"), c("a")]);
    expect(width).toBe(1);
    expect(rows.map((r) => r.col)).toEqual([0, 0, 0]);
  });

  it("puts a feature branch in a second lane and merges it back", () => {
    // m merges f2 into main; f2 -> f1 -> base ; main: m -> x -> base
    const { rows } = layoutGraph([c("m", "x", "f2"), c("f2", "f1"), c("x", "base"), c("f1", "base"), c("base")]);
    expect(rows[0].merge).toBe(true);
    expect(rows[0].col).toBe(0);
    expect(rows[1].col).toBe(1); // f2 on its own lane
    expect(rows[2].col).toBe(0); // x stays on main lane
    expect(rows[3].col).toBe(1);
    expect(rows[4].col).toBe(0); // base: both lanes converge
    // base row has an incoming curve from lane 1 into lane 0
    expect(rows[4].segs.some((s) => s.x1 === 1 && s.x2 === 0 && s.y1 === 0)).toBe(true);
  });

  it("reuses freed lanes", () => {
    const { rows, width } = layoutGraph([
      c("a2", "a1"),
      c("b1", "base"),
      c("a1", "base"),
      c("base", "root"),
      c("c1", "root"),
      c("root"),
    ]);
    expect(width).toBeLessThanOrEqual(3);
    expect(rows[4].col).toBeLessThan(3);
  });

  it("draws a dashed WIP lane into HEAD", () => {
    const { rows } = layoutGraph([c(WIP_HASH, "h"), c("other", "h"), c("h")]);
    expect(rows[0].wip).toBe(true);
    expect(rows[0].segs.every((s) => s.dashed)).toBe(true);
    const head = rows[2];
    expect(head.color).toBeGreaterThanOrEqual(0); // HEAD gets a real colour
  });
});

describe("parseBitbucketUrl", () => {
  it.each([
    ["git@bitbucket.org:acme/web-app.git", "acme", "web-app"],
    ["ssh://git@bitbucket.org/acme/web-app.git", "acme", "web-app"],
    ["https://jane@bitbucket.org/acme/Web-App.git", "acme", "web-app"],
    ["https://bitbucket.org/acme/web-app", "acme", "web-app"],
    ["git@ssh.bitbucket.org:acme/api.git", "acme", "api"],
    ["ssh://git@altssh.bitbucket.org:443/acme/web-app.git", "acme", "web-app"],
    ["git+ssh://git@bitbucket.org/acme/web-app.git", "acme", "web-app"],
    ["bitbucket.org:acme/web-app.git", "acme", "web-app"],
    ["https://x-bitbucket-api-token-auth:tok@bitbucket.org/acme/web-app.git", "acme", "web-app"],
    ["https://www.bitbucket.org/acme/web-app/", "acme", "web-app"],
    ["  git@bitbucket.org:acme/web-app.git\n", "acme", "web-app"],
  ])("%s", (url, ws, repo) => {
    expect(parseBitbucketUrl(url)).toEqual({ workspace: ws, repo });
  });

  it("ignores other hosts", () => {
    expect(parseBitbucketUrl("git@github.com:acme/web-app.git")).toBeNull();
    expect(parseBitbucketUrl("https://bitbucket.company.com/scm/acme/web.git")).toBeNull();
    expect(parseBitbucketUrl("git@evilbitbucket.org:acme/web-app.git")).toBeNull();
    expect(parseBitbucketUrl("https://bitbucket.org.evil.com/acme/web-app.git")).toBeNull();
    expect(parseBitbucketUrl("git@bitbucket.org:acme/web-app/extra.git")).toBeNull();
  });

  it("only scopes the HTTPS token to bitbucket.org itself", () => {
    expect(isBitbucketHttpsUrl("https://jane@bitbucket.org/acme/web-app.git")).toBe(true);
    expect(isBitbucketHttpsUrl("https://bitbucket.org/acme/web-app")).toBe(true);
    expect(isBitbucketHttpsUrl("git@bitbucket.org:acme/web-app.git")).toBe(false);
    expect(isBitbucketHttpsUrl("git@ssh.bitbucket.org:acme/api.git")).toBe(false);
    expect(isBitbucketHttpsUrl("http://bitbucket.org/acme/web-app")).toBe(false);
    expect(isBitbucketHttpsUrl("https://bitbucket.org.evil.com/acme/web-app")).toBe(false);
  });
});

describe("decorations", () => {
  it("parses and compacts refs", () => {
    const labels = parseDecorations([
      "HEAD -> refs/heads/main",
      "refs/remotes/origin/main",
      "refs/remotes/origin/HEAD",
      "tag: refs/tags/v1.0",
      "refs/heads/feature/x",
    ]);
    expect(labels[0]).toMatchObject({ kind: "local", name: "main", isHead: true });
    const compact = compactLabels(labels);
    expect(compact.find((l) => l.name === "main")?.remotes).toEqual(["origin"]);
    expect(compact.some((l) => l.kind === "remote")).toBe(false);
    expect(compact.some((l) => l.kind === "tag" && l.name === "v1.0")).toBe(true);
  });
});
