/**
 * Small fuzzy matcher: every query character must appear in order.
 * Scores consecutive runs and word-boundary hits higher. Returns -1 for no match.
 */
export function fuzzyScore(query: string, text: string): number {
  if (!query) return 0;
  const q = query.toLowerCase();
  const t = text.toLowerCase();
  const direct = t.indexOf(q);
  if (direct !== -1) return 1000 - direct - t.length * 0.1;
  let score = 0;
  let ti = 0;
  let run = 0;
  for (let qi = 0; qi < q.length; qi++) {
    const ch = q[qi];
    let found = false;
    while (ti < t.length) {
      if (t[ti] === ch) {
        const boundary = ti === 0 || /[\s/_\-.]/.test(t[ti - 1]);
        run++;
        score += 1 + run * 2 + (boundary ? 6 : 0);
        ti++;
        found = true;
        break;
      }
      run = 0;
      ti++;
    }
    if (!found) return -1;
  }
  return score - t.length * 0.05;
}

export function fuzzyFilter<T>(items: T[], query: string, key: (t: T) => string, limit = 50): T[] {
  if (!query.trim()) return items.slice(0, limit);
  return items
    .map((item) => ({ item, s: fuzzyScore(query.trim(), key(item)) }))
    .filter((x) => x.s >= 0)
    .sort((a, b) => b.s - a.s)
    .slice(0, limit)
    .map((x) => x.item);
}
