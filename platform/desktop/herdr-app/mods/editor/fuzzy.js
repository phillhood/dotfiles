function score(path, q) {
  const p = path.toLowerCase();
  const base = p.slice(p.lastIndexOf("/") + 1);
  let s = 0, pi = 0, run = 0;
  for (const ch of q) {
    const at = p.indexOf(ch, pi);
    if (at < 0) return -1;
    const boundary = at === 0 || "/._- ".includes(p[at - 1]);
    run = at === pi ? run + 1 : 0;
    s += 1 + run * 2 + (boundary ? 3 : 0) + (at >= p.length - base.length ? 2 : 0);
    pi = at + 1;
  }
  if (base.startsWith(q)) s += 15;
  else if (base.includes(q)) s += 8;
  return s - p.length * 0.02;
}

/** Best matches first. `boost(path)` adds to a match's score (recently changed files). */
export function fuzzy(files, query, limit = 60, boost = () => 0) {
  const q = query.trim().toLowerCase().replace(/\s+/g, "");
  if (!q) return files.slice(0, limit);
  const out = [];
  for (const f of files) {
    const s = score(f, q);
    if (s >= 0) out.push([s + boost(f), f]);
  }
  return out.sort((a, b) => b[0] - a[0]).slice(0, limit).map(([, f]) => f);
}
