import type { Commit } from "./types";

/** A line segment inside one row, in lane units (x) and row fractions (y: 0 top, 0.5 node, 1 bottom). */
export interface Seg {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  color: number;
  dashed?: boolean;
}

export interface GraphRow {
  col: number;
  color: number;
  segs: Seg[];
  merge: boolean;
  wip: boolean;
}

export interface GraphLayout {
  rows: GraphRow[];
  width: number; // max lanes used
}

export const WIP_HASH = "__WIP__";

function freeSlot(lanes: (string | null)[]): number {
  const i = lanes.indexOf(null);
  return i === -1 ? lanes.length : i;
}

/**
 * Assign each commit (in --date-order / topo order, children before parents) to a lane.
 * Lanes keep their index until their chain ends, so pass-through lines stay straight.
 * Branches that fork from the same parent converge into it at the parent's row.
 */
export function layoutGraph(commits: Pick<Commit, "hash" | "parents">[]): GraphLayout {
  const lanes: (string | null)[] = [];
  const laneColor: number[] = [];
  const laneDashed: boolean[] = [];
  let nextColor = 0;
  let width = 1;
  const rows: GraphRow[] = [];

  for (const c of commits) {
    const wip = c.hash === WIP_HASH;
    const before = lanes.slice();
    const beforeColor = laneColor.slice();
    const beforeDashed = laneDashed.slice();

    let col = -1;
    const merging: number[] = [];
    for (let i = 0; i < lanes.length; i++) {
      if (lanes[i] === c.hash) {
        if (col === -1) col = i;
        else merging.push(i);
      }
    }
    if (col === -1) {
      col = freeSlot(lanes);
      lanes[col] = c.hash;
      laneColor[col] = wip ? -1 : nextColor++;
      laneDashed[col] = wip;
    }
    // The dashed WIP lane hands over to a real colour once it reaches HEAD.
    if (!wip && laneColor[col] === -1) {
      laneColor[col] = nextColor++;
      laneDashed[col] = false;
    }
    const color = laneColor[col];
    const segs: Seg[] = [];

    // Upper half: lines arriving from the row above.
    for (let i = 0; i < before.length; i++) {
      if (before[i] === null || before[i] === undefined) continue;
      if (before[i] === c.hash) {
        segs.push({ x1: i, y1: 0, x2: col, y2: 0.5, color: beforeColor[i], dashed: beforeDashed[i] });
      }
    }
    for (const m of merging) lanes[m] = null;

    // Lower half: lines to parents.
    if (c.parents.length === 0) {
      lanes[col] = null;
    } else {
      lanes[col] = c.parents[0];
      segs.push({ x1: col, y1: 0.5, x2: col, y2: 1, color: laneColor[col], dashed: laneDashed[col] });
      for (const p of c.parents.slice(1)) {
        let k = lanes.indexOf(p);
        if (k === -1) {
          k = freeSlot(lanes);
          lanes[k] = p;
          laneColor[k] = nextColor++;
          laneDashed[k] = false;
        }
        segs.push({ x1: col, y1: 0.5, x2: k, y2: 1, color: laneColor[k] });
      }
    }

    // Pass-through lanes: straight lines for every other active lane.
    for (let i = 0; i < before.length; i++) {
      const h = before[i];
      if (h === null || h === undefined || h === c.hash) continue;
      if (lanes[i] === h) {
        segs.push({ x1: i, y1: 0, x2: i, y2: 1, color: beforeColor[i], dashed: beforeDashed[i] });
      }
    }

    while (lanes.length && lanes[lanes.length - 1] === null) {
      lanes.pop();
      laneColor.pop();
      laneDashed.pop();
    }
    width = Math.max(width, before.length, lanes.length, col + 1);
    rows.push({ col, color, segs, merge: c.parents.length > 1, wip });
  }

  return { rows, width };
}

export const LANE_COLORS = [
  "#4c8dff",
  "#3fb950",
  "#d29922",
  "#db61a2",
  "#a371f7",
  "#39c5cf",
  "#f0883e",
  "#8ddb8c",
  "#ff7b72",
  "#79c0ff",
];

export function laneColor(i: number): string {
  if (i < 0) return "var(--text-faint)";
  return LANE_COLORS[i % LANE_COLORS.length];
}
