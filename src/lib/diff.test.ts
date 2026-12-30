import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { buildPartialPatch, lineKey, parseDiff } from "./diff";

let dir: string;
const g = (...args: string[]) =>
  execFileSync("git", ["-c", "core.quotepath=false", ...args], { cwd: dir, encoding: "utf8" });
const apply = (patch: string, ...flags: string[]) =>
  execFileSync("git", ["apply", "--recount", "--whitespace=nowarn", ...flags, "-"], { cwd: dir, input: patch });

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "gitterminal-diff-"));
  g("init", "-q");
  g("config", "user.email", "t@example.com");
  g("config", "user.name", "Test");
  writeFileSync(join(dir, "f.txt"), ["one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten"].join("\n") + "\n");
  g("add", ".");
  g("commit", "-qm", "init");
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

/** Keys of changed lines matching a predicate, across all hunks of the first file. */
function keysWhere(diffText: string, pred: (type: string, text: string) => boolean) {
  const [file] = parseDiff(diffText);
  const keys = new Set<string>();
  file.hunks.forEach((h, hi) =>
    h.lines.forEach((l, li) => {
      if (l.type !== "ctx" && pred(l.type, l.text)) keys.add(lineKey(hi, li));
    }),
  );
  return { file, keys };
}

describe("parseDiff", () => {
  it("parses hunks with line numbers", () => {
    writeFileSync(join(dir, "f.txt"), "one\nTWO\nthree\nfour\nfive\nsix\nseven\neight\nnine\nten\n");
    const [file] = parseDiff(g("diff"));
    expect(file.newPath).toBe("f.txt");
    expect(file.hunks).toHaveLength(1);
    const del = file.hunks[0].lines.find((l) => l.type === "del")!;
    const add = file.hunks[0].lines.find((l) => l.type === "add")!;
    expect(del).toMatchObject({ text: "two", oldNo: 2, newNo: null });
    expect(add).toMatchObject({ text: "TWO", oldNo: null, newNo: 2 });
  });

  it("flags missing newline at end of file", () => {
    writeFileSync(join(dir, "f.txt"), "one\ntwo\nthree\nfour\nfive\nsix\nseven\neight\nnine\nTEN");
    const [file] = parseDiff(g("diff"));
    const last = file.hunks[0].lines.filter((l) => l.type === "add").pop()!;
    expect(last.noNewline).toBe(true);
  });
});

describe("buildPartialPatch against real git", () => {
  it("stages only the selected lines of a hunk", () => {
    // change line 2 and line 4 in the same hunk, add a line after 5
    writeFileSync(join(dir, "f.txt"), "one\nTWO\nthree\nFOUR\nfive\nfive-and-a-half\nsix\nseven\neight\nnine\nten\n");
    const { file, keys } = keysWhere(g("diff"), (_t, text) => /two|TWO/i.test(text));
    const patch = buildPartialPatch(file, keys, "forward")!;
    apply(patch, "--cached");
    expect(g("show", ":f.txt")).toBe("one\nTWO\nthree\nfour\nfive\nsix\nseven\neight\nnine\nten\n");
    // the rest is still unstaged
    expect(g("diff")).toContain("+FOUR");
    expect(g("diff")).toContain("+five-and-a-half");
  });

  it("stages a pure addition without its neighbours", () => {
    writeFileSync(join(dir, "f.txt"), "zero\none\ntwo\nthree\nfour\nfive\nsix\nseven\neight\nnine\nten\neleven\n");
    const { file, keys } = keysWhere(g("diff"), (_t, text) => text === "eleven");
    apply(buildPartialPatch(file, keys, "forward")!, "--cached");
    expect(g("show", ":f.txt")).toBe("one\ntwo\nthree\nfour\nfive\nsix\nseven\neight\nnine\nten\neleven\n");
  });

  it("unstages selected lines from the index", () => {
    writeFileSync(join(dir, "f.txt"), "one\nTWO\nthree\nfour\nfive\nsix\nseven\neight\nNINE\nten\n");
    g("add", "f.txt");
    const { file, keys } = keysWhere(g("diff", "--cached"), (_t, text) => /nine/i.test(text));
    apply(buildPartialPatch(file, keys, "reverse")!, "--cached", "--reverse");
    expect(g("show", ":f.txt")).toBe("one\nTWO\nthree\nfour\nfive\nsix\nseven\neight\nnine\nten\n");
    // working tree untouched
    expect(readFileSync(join(dir, "f.txt"), "utf8")).toContain("NINE");
  });

  it("discards selected lines from the working tree", () => {
    writeFileSync(join(dir, "f.txt"), "one\nTWO\nthree\nfour\nfive\nsix\nseven\neight\nNINE\nten\n");
    const { file, keys } = keysWhere(g("diff"), (_t, text) => /two/i.test(text));
    apply(buildPartialPatch(file, keys, "reverse")!, "--reverse");
    expect(readFileSync(join(dir, "f.txt"), "utf8")).toBe("one\ntwo\nthree\nfour\nfive\nsix\nseven\neight\nNINE\nten\n");
  });

  it("handles selections spanning two hunks", () => {
    const many = Array.from({ length: 40 }, (_, i) => `line ${i + 1}`);
    writeFileSync(join(dir, "f.txt"), many.join("\n") + "\n");
    g("commit", "-qam", "many");
    const changed = [...many];
    changed[2] = "LINE 3";
    changed[35] = "LINE 36";
    changed.splice(20, 0, "inserted");
    writeFileSync(join(dir, "f.txt"), changed.join("\n") + "\n");
    const diffText = g("diff");
    expect(parseDiff(diffText)[0].hunks.length).toBeGreaterThan(1);
    const { file, keys } = keysWhere(diffText, (_t, text) => /3$|36$/.test(text));
    apply(buildPartialPatch(file, keys, "forward")!, "--cached");
    const staged = g("show", ":f.txt").split("\n");
    expect(staged[2]).toBe("LINE 3");
    expect(staged[35]).toBe("LINE 36");
    expect(staged).not.toContain("inserted");
  });

  it("unstages part of a newly added file without deleting it", () => {
    writeFileSync(join(dir, "new.txt"), "a\nb\nc\n");
    g("add", "new.txt");
    const diffText = g("diff", "--cached", "--", "new.txt");
    const { file, keys } = keysWhere(diffText, (_t, text) => text === "b");
    apply(buildPartialPatch(file, keys, "reverse")!, "--cached", "--reverse");
    expect(g("show", ":new.txt")).toBe("a\nc\n");
  });

  it("returns null when nothing is selected", () => {
    writeFileSync(join(dir, "f.txt"), "one\nTWO\nthree\nfour\nfive\nsix\nseven\neight\nnine\nten\n");
    const [file] = parseDiff(g("diff"));
    expect(buildPartialPatch(file, new Set(), "forward")).toBeNull();
  });
});
