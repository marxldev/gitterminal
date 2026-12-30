export type RefKind = "head" | "local" | "remote" | "tag";

export interface RefLabel {
  kind: RefKind;
  name: string; // short name
  full: string;
  isHead: boolean; // HEAD points at this local branch
}

/** Parse `git log --decorate=full` decorations into typed labels. */
export function parseDecorations(refs: string[]): RefLabel[] {
  const out: RefLabel[] = [];
  for (let r of refs) {
    let isHead = false;
    if (r === "HEAD") {
      out.push({ kind: "head", name: "HEAD", full: "HEAD", isHead: true });
      continue;
    }
    if (r.startsWith("HEAD -> ")) {
      isHead = true;
      r = r.slice(8);
    }
    if (r.startsWith("tag: ")) {
      const full = r.slice(5);
      out.push({ kind: "tag", name: full.replace(/^refs\/tags\//, ""), full, isHead: false });
    } else if (r.startsWith("refs/heads/")) {
      out.push({ kind: "local", name: r.slice(11), full: r, isHead });
    } else if (r.startsWith("refs/remotes/")) {
      const name = r.slice(13);
      if (name.endsWith("/HEAD")) continue;
      out.push({ kind: "remote", name, full: r, isHead: false });
    }
  }
  // HEAD branch first, then locals, remotes, tags.
  const order: Record<RefKind, number> = { head: 0, local: 1, remote: 2, tag: 3 };
  return out.sort((a, b) => Number(b.isHead) - Number(a.isHead) || order[a.kind] - order[b.kind]);
}

/**
 * Merge `origin/main` into the `main` label when both point at the same commit,
 * so the graph shows one compact label ("main ☁") instead of two.
 */
export function compactLabels(labels: RefLabel[]): Array<RefLabel & { remotes: string[] }> {
  const locals = new Map<string, RefLabel & { remotes: string[] }>();
  const res: Array<RefLabel & { remotes: string[] }> = [];
  for (const l of labels) {
    if (l.kind === "local") {
      const item = { ...l, remotes: [] as string[] };
      locals.set(l.name, item);
      res.push(item);
    }
  }
  for (const l of labels) {
    if (l.kind === "local") continue;
    if (l.kind === "remote") {
      const branch = l.name.slice(l.name.indexOf("/") + 1);
      const local = locals.get(branch);
      if (local) {
        local.remotes.push(l.name.slice(0, l.name.indexOf("/")));
        continue;
      }
    }
    res.push({ ...l, remotes: [] });
  }
  return res;
}
