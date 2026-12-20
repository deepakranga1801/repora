import { buildAdjacency, findPaths } from './algorithms.js';
import { analyzeImpact, type ImpactOptions, type ImpactResult } from './impact.js';
import { planChange, type ChangeKind, type PlanResult } from './plan.js';
import type { ArchitectureGraph, GraphEdge, GraphNode, Issue } from './types.js';

export function levelOf(n: GraphNode): number {
  switch (n.kind) {
    case 'project': return 0;
    case 'domain': return 1;
    case 'module': return 2;
    case 'file': return 3;
    case 'symbol': return 4;
    default: return 5;
  }
}

function indexNodes(g: ArchitectureGraph): Map<string, GraphNode> {
  return new Map(g.nodes.map((n) => [n.id, n]));
}

/** Removes nodes deeper than `depth` and re-aggregates their edges onto the nearest kept ancestor. */
export function pruneGraph(g: ArchitectureGraph, depth: number): ArchitectureGraph {
  const byId = indexNodes(g);
  const keep = (n: GraphNode) => n.kind === 'external' || levelOf(n) <= depth;
  const rep = new Map<string, string | null>();
  const repOf = (id: string): string | null => {
    if (rep.has(id)) return rep.get(id)!;
    let n = byId.get(id);
    let guard = 0;
    while (n && !keep(n) && guard++ < 50) n = n.parent ? byId.get(n.parent) : undefined;
    const r = n ? n.id : null;
    rep.set(id, r);
    return r;
  };
  const edges = new Map<string, GraphEdge>();
  for (const e of g.edges) {
    const s = repOf(e.source);
    const t = repOf(e.target);
    if (!s || !t || s === t) continue;
    const id = `${e.type}:${s}->${t}`;
    const ex = edges.get(id);
    if (ex) { ex.count += e.count; if (e.certainty === 'confirmed') ex.certainty = 'confirmed'; ex.confidence = Math.max(ex.confidence, e.confidence); }
    else edges.set(id, { ...e, id, source: s, target: t, evidence: s === e.source && t === e.target ? e.evidence : `aggregated: ${e.evidence}` });
  }
  return { ...g, nodes: g.nodes.filter(keep), edges: [...edges.values()] };
}

export function breadcrumb(g: ArchitectureGraph | Map<string, GraphNode>, id: string): string[] {
  const byId = g instanceof Map ? g : indexNodes(g);
  const out: string[] = [];
  let n = byId.get(id);
  let guard = 0;
  while (n && guard++ < 50) { out.unshift(n.name); n = n.parent ? byId.get(n.parent) : undefined; }
  return out;
}

export interface SearchHit {
  id: string;
  name: string;
  kind: string;
  type: string;
  path?: string;
  line?: number;
  score: number;
  breadcrumb: string[];
}

export function searchGraph(g: ArchitectureGraph, query: string, opts: { kinds?: string[]; types?: string[]; limit?: number } = {}): SearchHit[] {
  const q = query.trim().toLowerCase();
  if (!q) return [];
  const byId = indexNodes(g);
  const hits: SearchHit[] = [];
  for (const n of g.nodes) {
    if (opts.kinds?.length && !opts.kinds.includes(n.kind)) continue;
    if (opts.types?.length && !opts.types.includes(n.type)) continue;
    const name = n.name.toLowerCase();
    const p = (n.path ?? '').toLowerCase();
    let s = 0;
    if (name === q) s = 100;
    else if (name.startsWith(q)) s = 80;
    else if (name.includes(q)) s = 60;
    else if (p.includes(q)) s = 40;
    else if (subsequence(q, name)) s = 20;
    if (!s) continue;
    s += n.kind === 'file' ? 3 : n.kind === 'symbol' ? 2 : n.kind === 'module' ? 4 : 5;
    hits.push({ id: n.id, name: n.name, kind: n.kind, type: n.type, path: n.path, line: n.line, score: s, breadcrumb: breadcrumb(byId, n.id) });
  }
  return hits.sort((a, b) => b.score - a.score || a.name.length - b.name.length).slice(0, opts.limit ?? 50);
}

function subsequence(q: string, s: string): boolean {
  let i = 0;
  for (const c of s) if (c === q[i]) i++;
  return i === q.length && q.length >= 3;
}

/** Resolves a user-supplied reference (id, path, path#symbol, symbol name, "GET /route") to a node id. */
export function resolveNodeRef(g: ArchitectureGraph, ref: string): string | null {
  const byId = indexNodes(g);
  if (byId.has(ref)) return ref;
  const norm = ref.replace(/\\/g, '/').replace(/^\.\//, '');
  if (byId.has(`file:${norm}`)) return `file:${norm}`;
  if (norm.includes('#')) { const [p, s] = norm.split('#'); if (byId.has(`sym:${p}#${s}`)) return `sym:${p}#${s}`; }
  const route = norm.match(/^(GET|POST|PUT|PATCH|DELETE|ANY|OPTIONS|HEAD)\s+(\S+)$/i);
  if (route) { const r = g.flows.routes.find((x) => x.method.toUpperCase() === route[1].toUpperCase() && x.path === route[2]); if (r) return r.nodeId; }
  const byPath = g.nodes.find((n) => n.kind === 'module' && n.path === norm) ?? g.nodes.find((n) => n.kind === 'domain' && n.name.toLowerCase() === norm.toLowerCase());
  if (byPath) return byPath.id;
  const exact = g.nodes.filter((n) => n.name === ref);
  if (exact.length) return exact.sort((a, b) => levelOf(a) - levelOf(b))[0].id;
  const members = g.nodes.filter((n) => n.kind === 'symbol' && n.id.endsWith(`#${ref}`)); // "Class.method"
  if (members.length) return members[0].id;
  const hit = searchGraph(g, ref, { limit: 1 })[0];
  return hit ? hit.id : null;
}

export interface ChangeImpact extends ImpactResult {
  /** References that match nothing in the graph. */
  unresolved: string[];
  /** References that could mean something else: several nodes share the name, or only a similar name was found. */
  ambiguous: { ref: string; used: string; similarOnly: boolean; others: string[] }[];
}

/** Checks how certain it is that `id` is what the user meant by `ref`. */
function ambiguityOf(g: ArchitectureGraph, ref: string, id: string): ChangeImpact['ambiguous'][number] | null {
  const n = g.nodes.find((x) => x.id === id)!;
  const norm = ref.replace(/\\/g, '/').replace(/^\.\//, '');
  if (id === ref || n.path === norm || id === `sym:${norm}` || n.type === 'route') return null;
  const others = g.nodes.filter((x) => x.id !== id && (x.name === ref || x.id.endsWith(`#${ref}`))).map((x) => x.id);
  const similarOnly = n.name.toLowerCase() !== norm.toLowerCase() && !id.endsWith(`#${ref}`);
  return others.length || similarOnly ? { ref, used: id, similarOnly, others: others.slice(0, 10) } : null;
}

/** What may be affected when the referenced files, symbols, modules, routes or packages change together. */
export function changeImpact(g: ArchitectureGraph, refs: string | string[], opts: ImpactOptions = {}): ChangeImpact {
  const ids: string[] = [], unresolved: string[] = [], ambiguous: ChangeImpact['ambiguous'] = [];
  for (const ref of [refs].flat()) {
    const id = resolveNodeRef(g, ref);
    if (!id) { unresolved.push(ref); continue; }
    ids.push(id);
    const doubt = ambiguityOf(g, ref, id);
    if (doubt) ambiguous.push(doubt);
  }
  return { ...analyzeImpact(g, ids, opts), unresolved, ambiguous };
}

export interface ChangePlan extends PlanResult {
  /** References that match nothing in the graph. */
  unresolved: string[];
}

/** Predicts the outcome of a change, with the code given by path, name or route instead of by id. */
export function planFor(g: ArchitectureGraph, request: { text?: string; targets?: string[]; change?: ChangeKind; uses?: string }): ChangePlan {
  const unresolved: string[] = [];
  const find = (ref: string): string[] => { const id = resolveNodeRef(g, ref); if (!id) unresolved.push(ref); return id ? [id] : []; };
  const targets = (request.targets ?? []).flatMap(find), uses = request.uses === undefined ? undefined : find(request.uses)[0];
  return { ...planChange(g, { text: request.text, targets, change: request.change, uses }), unresolved };
}

export interface TraceResult {
  from: string;
  to: string;
  level: 'file' | 'symbol';
  paths: { nodes: { id: string; name: string; path?: string }[]; edges: { type: string; certainty: string; evidence: string }[] }[];
  note?: string;
}

export interface TraceOptions { maxPaths?: number; edgeTypes?: string[] }

/** Finds how one node reaches another: between two symbols where possible, otherwise between their files. */
export function traceDependencyPath(g: ArchitectureGraph, fromRef: string, toRef: string, opts: TraceOptions = {}): TraceResult {
  const from = resolveNodeRef(g, fromRef);
  const to = resolveNodeRef(g, toRef);
  if (!from || !to) return { from: from ?? fromRef, to: to ?? toRef, level: 'file', paths: [], note: `Could not resolve "${from ? toRef : fromRef}" to a node.` };
  const byId = indexNodes(g);
  const edges = traceableEdges(g, opts.edgeTypes);
  if (byId.get(from)?.kind === 'symbol' && byId.get(to)?.kind === 'symbol') {
    const paths = pathsBetween(byId, from, to, new Map(edges.map((e) => [linkKey(e.source, e.target), e])), opts.maxPaths);
    if (paths.length) return { from, to, level: 'symbol', paths };
  }
  const paths = pathsBetween(byId, fileIdOf(byId, from), fileIdOf(byId, to), linksBetweenFiles(byId, edges), opts.maxPaths);
  return { from, to, level: 'file', paths, note: paths.length ? undefined : 'No dependency path exists in the static graph between these nodes.' };
}

const linkKey = (from: string, to: string): string => `${from}->${to}`;

function traceableEdges(g: ArchitectureGraph, wanted: string[] | undefined): GraphEdge[] {
  const types = wanted?.length ? new Set<string>(wanted) : null;
  return g.edges.filter((e) => (!types || types.has(e.type)) && e.type !== 'tests');
}

/** The file that declares a symbol. Other nodes stand for themselves. */
function fileIdOf(byId: Map<string, GraphNode>, id: string): string {
  let n = byId.get(id);
  for (let i = 0; n?.kind === 'symbol' && i < 20; i++) n = byId.get(n.parent ?? '');
  return n?.id ?? id;
}

/** The first link between each pair of files, whichever of their symbols it joins. */
function linksBetweenFiles(byId: Map<string, GraphNode>, edges: GraphEdge[]): Map<string, GraphEdge> {
  const links = new Map<string, GraphEdge>();
  for (const e of edges) {
    const source = fileIdOf(byId, e.source), target = fileIdOf(byId, e.target);
    if (source !== target && !links.has(linkKey(source, target))) links.set(linkKey(source, target), { ...e, source, target });
  }
  return links;
}

function pathsBetween(byId: Map<string, GraphNode>, from: string, to: string, links: Map<string, GraphEdge>, maxPaths = 5): TraceResult['paths'] {
  const { out } = buildAdjacency(byId.keys(), [...links.values()].map((e) => ({ from: e.source, to: e.target })));
  const node = (id: string) => ({ id, name: byId.get(id)?.name ?? id, path: byId.get(id)?.path });
  return findPaths(out, from, to, maxPaths).map((ids) => ({
    nodes: ids.map(node),
    edges: ids.slice(1).map((id, i) => {
      const { type, certainty, evidence } = links.get(linkKey(ids[i], id))!; // paths only follow these links
      return { type, certainty, evidence };
    }),
  }));
}

export interface HierarchyNode {
  id: string;
  name: string;
  kind: string;
  type: string;
  path?: string;
  loc: number;
  health?: number;
  children?: HierarchyNode[];
}

export function hierarchy(g: ArchitectureGraph, maxDepth = 3, maxChildren = 200, start = 'project'): HierarchyNode {
  const kids = new Map<string, GraphNode[]>();
  for (const n of g.nodes) if (n.parent) (kids.get(n.parent) ?? kids.set(n.parent, []).get(n.parent)!).push(n);
  const build = (n: GraphNode, d: number): HierarchyNode => {
    const h: HierarchyNode = { id: n.id, name: n.name, kind: n.kind, type: n.type, path: n.path, loc: n.metrics.loc, health: n.health?.score };
    const c = kids.get(n.id) ?? [];
    if (d < maxDepth && c.length) h.children = c.sort((a, b) => b.metrics.loc - a.metrics.loc).slice(0, maxChildren).map((x) => build(x, d + 1));
    else if (c.length) (h as HierarchyNode & { childCount?: number }).childCount = c.length;
    return h;
  };
  return build(g.nodes.find((n) => n.id === start) ?? g.nodes.find((n) => n.kind === 'project')!, 0);
}

export function moduleHealth(g: ArchitectureGraph, ref: string) {
  const id = resolveNodeRef(g, ref);
  if (!id) return { error: `No node matches "${ref}"` };
  const byId = indexNodes(g);
  const n = byId.get(id)!;
  const desc = new Set<string>([id]);
  let changed = true;
  while (changed) {
    changed = false;
    for (const x of g.nodes) if (x.parent && desc.has(x.parent) && !desc.has(x.id)) { desc.add(x.id); changed = true; }
  }
  const issues: Issue[] = g.health.issues.filter((i) => desc.has(i.nodeId));
  const incoming = g.edges.filter((e) => desc.has(e.target) && !desc.has(e.source)).slice(0, 100);
  const outgoing = g.edges.filter((e) => desc.has(e.source) && !desc.has(e.target)).slice(0, 100);
  const functions = g.nodes.filter((x) => desc.has(x.id) && x.kind === 'symbol' && x.metrics.complexity > 0).sort((a, b) => b.metrics.complexity - a.metrics.complexity).slice(0, 15).map((x) => ({ id: x.id, name: x.name, complexity: x.metrics.complexity, cognitive: x.metrics.cognitive, loc: x.metrics.loc, line: x.line }));
  const recs = [...new Set(issues.map((i) => i.remediation))].slice(0, 8);
  return {
    node: { id: n.id, name: n.name, kind: n.kind, type: n.type, path: n.path, breadcrumb: breadcrumb(byId, id) },
    metrics: n.metrics, health: n.health,
    issues: issues.slice(0, 200),
    issueCounts: issues.reduce((a, i) => ({ ...a, [i.severity]: ((a as Record<string, number>)[i.severity] ?? 0) + 1 }), {} as Record<string, number>),
    mostComplex: functions,
    dependencies: {
      incoming: incoming.map((e) => ({ from: byId.get(e.source)?.path ?? e.source, type: e.type, certainty: e.certainty })),
      outgoing: outgoing.map((e) => ({ to: byId.get(e.target)?.path ?? byId.get(e.target)?.name ?? e.target, type: e.type, certainty: e.certainty })),
    },
    recommendations: recs,
    methodology: g.health.methodology,
  };
}
