export type LineType = "ctx" | "add" | "del";

export interface DiffLine {
  type: LineType;
  text: string;
  oldNo: number | null;
  newNo: number | null;
  /** The line is followed by "\ No newline at end of file". */
  noNewline?: boolean;
}

export interface Hunk {
  header: string;
  section: string;
  oldStart: number;
  oldLines: number;
  newStart: number;
  newLines: number;
  lines: DiffLine[];
}

export interface FileDiff {
  headerLines: string[];
  oldPath: string | null; // null for new files
  newPath: string | null; // null for deleted files
  hunks: Hunk[];
  binary: boolean;
  combined: boolean; // `diff --cc` (conflicts); shown read-only
  rawText?: string;
}

const HUNK_RE = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@(.*)$/;

function stripPrefix(p: string): string | null {
  if (p === "/dev/null") return null;
  const t = p.replace(/\t.*$/, "");
  if (t.startsWith("a/") || t.startsWith("b/")) return t.slice(2);
  return t;
}

export function parseDiff(text: string): FileDiff[] {
  const files: FileDiff[] = [];
  const lines = text.split("\n");
  let file: FileDiff | null = null;
  let hunk = null as Hunk | null;
  let oldNo = 0;
  let newNo = 0;

  const startFile = (first: string): FileDiff => {
    const nf: FileDiff = {
      headerLines: [first],
      oldPath: null,
      newPath: null,
      hunks: [],
      binary: false,
      combined: first.startsWith("diff --cc") || first.startsWith("diff --combined"),
    };
    hunk = null;
    files.push(nf);
    const m = /^diff --git a\/(.*) b\/(.*)$/.exec(first);
    if (m) {
      nf.oldPath = m[1];
      nf.newPath = m[2];
    }
    return nf;
  };

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (line.startsWith("diff ")) {
      file = startFile(line);
      continue;
    }
    if (!file) {
      if (line.startsWith("--- ")) file = startFile("diff --git");
      else continue;
    }
    const f: FileDiff = file;
    if (f.combined) {
      f.rawText = (f.rawText ?? "") + line + "\n";
      continue;
    }
    if (!hunk) {
      if (line.startsWith("@@")) {
        // fallthrough to hunk parsing below
      } else {
        f.headerLines.push(line);
        if (line.startsWith("--- ")) f.oldPath = stripPrefix(line.slice(4));
        else if (line.startsWith("+++ ")) f.newPath = stripPrefix(line.slice(4));
        else if (line.startsWith("new file mode")) f.oldPath = null;
        else if (line.startsWith("deleted file mode")) f.newPath = null;
        else if (line.startsWith("Binary files") || line.startsWith("GIT binary patch")) f.binary = true;
        continue;
      }
    }
    if (line.startsWith("@@")) {
      const m = HUNK_RE.exec(line);
      if (!m) continue;
      hunk = {
        header: line,
        section: m[5].trim(),
        oldStart: +m[1],
        oldLines: m[2] === undefined ? 1 : +m[2],
        newStart: +m[3],
        newLines: m[4] === undefined ? 1 : +m[4],
        lines: [],
      };
      oldNo = hunk.oldStart;
      newNo = hunk.newStart;
      f.hunks.push(hunk);
      continue;
    }
    const h = hunk as Hunk | null;
    if (!h) continue;
    const c = line[0];
    if (c === "+") h.lines.push({ type: "add", text: line.slice(1), oldNo: null, newNo: newNo++ });
    else if (c === "-") h.lines.push({ type: "del", text: line.slice(1), oldNo: oldNo++, newNo: null });
    else if (c === " ") h.lines.push({ type: "ctx", text: line.slice(1), oldNo: oldNo++, newNo: newNo++ });
    else if (c === "\\") {
      const last = h.lines[h.lines.length - 1];
      if (last) last.noNewline = true;
    } else if (line === "" && i === lines.length - 1) {
      // trailing newline of the whole diff
    } else if (line === "") {
      // Some tools emit empty context lines without the leading space.
      h.lines.push({ type: "ctx", text: "", oldNo: oldNo++, newNo: newNo++ });
    }
  }
  return files;
}

export const lineKey = (hunk: number, line: number) => `${hunk}:${line}`;

/**
 * Build a patch containing only the selected +/- lines.
 *
 * - "forward": apply to the index (`git apply --cached`) to stage lines from the unstaged diff.
 *   Unselected deletions become context, unselected additions are dropped.
 * - "reverse": apply with `--reverse` to unstage lines (from the staged diff, `--cached`) or to
 *   discard lines (from the unstaged diff, worktree). Unselected additions become context,
 *   unselected deletions are dropped, so the patch's "new" side matches the current target.
 */
export function buildPartialPatch(
  file: FileDiff,
  selected: Set<string>,
  direction: "forward" | "reverse",
): string | null {
  const out: string[] = [];
  let delta = 0;
  let any = false;
  const isNewFile = file.oldPath === null;

  file.hunks.forEach((h, hi) => {
    const hasSel = h.lines.some((l, li) => l.type !== "ctx" && selected.has(lineKey(hi, li)));
    if (!hasSel) return;
    any = true;
    const body: string[] = [];
    let oldCount = 0;
    let newCount = 0;
    h.lines.forEach((l, li) => {
      const sel = selected.has(lineKey(hi, li));
      let prefix: string | null;
      if (l.type === "ctx") prefix = " ";
      else if (l.type === "add") prefix = sel ? "+" : direction === "forward" ? null : " ";
      else prefix = sel ? "-" : direction === "forward" ? " " : null;
      if (prefix === null) return;
      if (prefix !== "+") oldCount++;
      if (prefix !== "-") newCount++;
      body.push(prefix + l.text);
      if (l.noNewline) body.push("\\ No newline at end of file");
    });
    let oldStart: number;
    let newStart: number;
    if (direction === "forward") {
      oldStart = h.oldStart;
      newStart = h.oldStart + delta;
    } else {
      newStart = h.newStart;
      oldStart = h.newStart - delta;
    }
    delta += newCount - oldCount;
    out.push(`@@ -${oldStart},${oldCount} +${newStart},${newCount} @@`);
    out.push(...body);
  });

  if (!any) return null;

  // Header: keep the git header but turn a partial new-file patch into a plain modification,
  // otherwise git would treat a partial reverse of a creation as deleting the file.
  const path = file.newPath ?? file.oldPath ?? "";
  const header: string[] = [];
  for (const l of file.headerLines) {
    if (l.startsWith("index ")) continue;
    if (isNewFile && direction === "reverse") {
      if (l.startsWith("new file mode")) continue;
      if (l.startsWith("--- ")) {
        header.push(`--- a/${path}`);
        continue;
      }
    }
    header.push(l);
  }
  if (!header.some((l) => l.startsWith("--- "))) header.push(`--- a/${file.oldPath ?? path}`);
  if (!header.some((l) => l.startsWith("+++ "))) header.push(`+++ b/${path}`);
  return [...header, ...out].join("\n") + "\n";
}

/** Count of changed lines in a hunk selection. */
export function selectableKeys(file: FileDiff, hunkIndex?: number): string[] {
  const keys: string[] = [];
  file.hunks.forEach((h, hi) => {
    if (hunkIndex !== undefined && hi !== hunkIndex) return;
    h.lines.forEach((l, li) => {
      if (l.type !== "ctx") keys.push(lineKey(hi, li));
    });
  });
  return keys;
}
