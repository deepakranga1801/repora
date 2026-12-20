/** Generic graph algorithms over string-keyed adjacency lists. */

export type Adjacency = Map<string, Set<string>>;

export function buildAdjacency(nodes: Iterable<string>, edges: { from: string; to: string }[]): { out: Adjacency; inc: Adjacency } {
  const out: Adjacency = new Map();
  const inc: Adjacency = new Map();
  for (const n of nodes) { out.set(n, new Set()); inc.set(n, new Set()); }
  for (const e of edges) {
    if (!out.has(e.from) || !out.has(e.to) || e.from === e.to) continue;
    out.get(e.from)!.add(e.to);
    inc.get(e.to)!.add(e.from);
  }
  return { out, inc };
}

/** Tarjan's strongly connected components (iterative). Returns SCCs with >1 member or self-loops. */
export function stronglyConnected(adj: Adjacency): string[][] {
  let index = 0;
  const idx = new Map<string, number>();
  const low = new Map<string, number>();
  const onStack = new Set<string>();
  const stack: string[] = [];
  const out: string[][] = [];
  for (const start of adj.keys()) {
    if (idx.has(start)) continue;
    const work: { v: string; it: Iterator<string> }[] = [{ v: start, it: adj.get(start)!.values() }];
    idx.set(start, index); low.set(start, index); index++;
    stack.push(start); onStack.add(start);
    while (work.length) {
      const top = work[work.length - 1];
      const nx = top.it.next();
      if (!nx.done) {
        const w = nx.value;
        if (!adj.has(w)) continue;
        if (!idx.has(w)) {
          idx.set(w, index); low.set(w, index); index++;
          stack.push(w); onStack.add(w);
          work.push({ v: w, it: adj.get(w)!.values() });
        } else if (onStack.has(w)) low.set(top.v, Math.min(low.get(top.v)!, idx.get(w)!));
      } else {
        work.pop();
        if (work.length) { const p = work[work.length - 1].v; low.set(p, Math.min(low.get(p)!, low.get(top.v)!)); }
        if (low.get(top.v) === idx.get(top.v)) {
          const comp: string[] = [];
          let w: string;
          do { w = stack.pop()!; onStack.delete(w); comp.push(w); } while (w !== top.v);
          if (comp.length > 1) out.push(comp.sort());
        }
      }
    }
  }
  return out;
}

/** Finds one concrete cycle path inside an SCC (for evidence). */
export function cycleInComponent(adj: Adjacency, comp: string[]): string[] {
  const set = new Set(comp);
  const start = comp[0];
  const prev = new Map<string, string>();
  const q = [start];
  const seen = new Set([start]);
  while (q.length) {
    const v = q.shift()!;
    for (const w of adj.get(v) ?? []) {
      if (!set.has(w)) continue;
      if (w === start) {
        const path = [v];
        let c = v;
        while (prev.has(c)) { c = prev.get(c)!; path.unshift(c); }
        return [...path, start];
      }
      if (!seen.has(w)) { seen.add(w); prev.set(w, v); q.push(w); }
    }
  }
  return [...comp, comp[0]];
}

/** Number of nodes reachable from each node (transitive dependencies), capped for safety. */
export function reachableCounts(adj: Adjacency, cap = 20000): Map<string, number> {
  const res = new Map<string, number>();
  for (const s of adj.keys()) {
    const seen = new Set<string>([s]);
    const stack = [s];
    while (stack.length && seen.size < cap) {
      const v = stack.pop()!;
      for (const w of adj.get(v) ?? []) if (!seen.has(w)) { seen.add(w); stack.push(w); }
    }
    res.set(s, seen.size - 1);
  }
  return res;
}

/** Up to k simple shortest-ish paths from a to b using BFS layering + DFS enumeration. */
export function findPaths(adj: Adjacency, a: string, b: string, k = 5, maxLen = 12): string[][] {
  if (!adj.has(a) || !adj.has(b)) return [];
  // distance to target (reverse BFS) to prune
  const rev = new Map<string, string[]>();
  for (const [v, ws] of adj) for (const w of ws) { const r = rev.get(w) ?? []; r.push(v); rev.set(w, r); }
  const dist = new Map<string, number>([[b, 0]]);
  const q = [b];
  while (q.length) {
    const v = q.shift()!;
    for (const u of rev.get(v) ?? []) if (!dist.has(u)) { dist.set(u, dist.get(v)! + 1); q.push(u); }
  }
  if (!dist.has(a)) return [];
  const best = dist.get(a)!;
  const paths: string[][] = [];
  const cur = [a];
  const onPath = new Set([a]);
  const dfs = (v: string, budget: number) => {
    if (paths.length >= k) return;
    if (v === b) { paths.push([...cur]); return; }
    if (budget <= 0) return;
    const next = [...(adj.get(v) ?? [])].filter((w) => dist.has(w) && dist.get(w)! < budget && !onPath.has(w)).sort((x, y) => dist.get(x)! - dist.get(y)!);
    for (const w of next) {
      cur.push(w); onPath.add(w);
      dfs(w, budget - 1);
      cur.pop(); onPath.delete(w);
      if (paths.length >= k) return;
    }
  };
  for (let len = best; len <= Math.min(maxLen, best + 3) && paths.length < k; len++) {
    paths.length = 0;
    dfs(a, len);
  }
  return paths.slice(0, k);
}

export function bfsLimited(adj: Adjacency, start: string, depth: number): Map<string, number> {
  const d = new Map<string, number>([[start, 0]]);
  const q = [start];
  while (q.length) {
    const v = q.shift()!;
    if (d.get(v)! >= depth) continue;
    for (const w of adj.get(v) ?? []) if (!d.has(w)) { d.set(w, d.get(v)! + 1); q.push(w); }
  }
  return d;
}
