import { buildAdjacency, reachableCounts, type Adjacency } from './algorithms.js';
import { DEP_TYPES, type BuildContext } from './builder.js';
import type { GraphEdge, GraphNode } from './types.js';

type Nodes = BuildContext['nodes'];
interface Link { from: string; to: string }
/** Distinct targets by source, and sources by target. */
interface Coupling { out: Map<string, Set<string>>; in: Map<string, Set<string>> }

const MAX_DEPTH = 50;

/** Computes fan-in/fan-out/transitive metrics and rolls file metrics up to modules, domains and project. */
export function computeMetrics(ctx: BuildContext): { fileOut: Map<string, Set<string>>; fileIn: Map<string, Set<string>> } {
  const { nodes } = ctx;
  const edges = [...ctx.edges.values()];
  const links = edges.filter((e) => isFileDependency(nodes, e)).map((e) => ({ from: e.source, to: e.target }));
  const { out, inc } = fileMetrics(nodes, links);
  symbolMetrics(nodes, edges);
  rollUp(nodes);
  containerMetrics(nodes, links, 'module');
  containerMetrics(nodes, links, 'domain');
  const { metrics } = nodes.get('project')!;
  metrics.fanIn = 0;
  metrics.fanOut = [...nodes.values()].filter((n) => n.kind === 'external' && n.type === 'package').length;
  return { fileOut: out, fileIn: inc };
}

function isFileDependency(nodes: Nodes, e: GraphEdge): boolean {
  return DEP_TYPES.has(e.type) && e.type !== 'type-import' && nodes.get(e.source)?.kind === 'file' && nodes.get(e.target)?.kind === 'file';
}

function fileMetrics(nodes: Nodes, links: Link[]): { out: Adjacency; inc: Adjacency } {
  const files = [...nodes.values()].filter((n) => n.kind === 'file');
  const { out, inc } = buildAdjacency(files.map((n) => n.id), links);
  const transitive = reachableCounts(out);
  for (const { id, metrics } of files) {
    metrics.fanOut = out.get(id)!.size;
    metrics.fanIn = inc.get(id)!.size;
    metrics.transitive = transitive.get(id) ?? 0;
  }
  return { out, inc };
}

// ===================================================================== coupling

function couplingOf(links: Link[]): Coupling {
  const c: Coupling = { out: new Map(), in: new Map() };
  for (const { from, to } of links) {
    if (!c.out.has(from)) c.out.set(from, new Set());
    if (!c.in.has(to)) c.in.set(to, new Set());
    c.out.get(from)!.add(to);
    c.in.get(to)!.add(from);
  }
  return c;
}

function setFans(nodes: Nodes, kind: GraphNode['kind'], coupling: Coupling): void {
  for (const n of nodes.values()) {
    if (n.kind !== kind) continue;
    n.metrics.fanOut = coupling.out.get(n.id)?.size ?? 0;
    n.metrics.fanIn = coupling.in.get(n.id)?.size ?? 0;
  }
}

/** Functions and classes count what they do (calls, queries, events), not what they import. */
function symbolMetrics(nodes: Nodes, edges: GraphEdge[]): void {
  const links = edges.filter((e) => {
    if (DEP_TYPES.has(e.type) || e.type === 'tests') return false;
    const a = nodes.get(e.source), b = nodes.get(e.target);
    return !!a && !!b && (a.kind === 'symbol' || b.kind === 'symbol');
  });
  setFans(nodes, 'symbol', couplingOf(links.map((e) => ({ from: e.source, to: e.target }))));
}

/** Modules and domains count the distinct others that they are connected to. */
function containerMetrics(nodes: Nodes, links: Link[], kind: 'module' | 'domain'): void {
  const between: Link[] = [];
  for (const l of links) {
    const from = containerOf(nodes, l.from, kind), to = containerOf(nodes, l.to, kind);
    if (from && to && from !== to) between.push({ from, to });
  }
  setFans(nodes, kind, couplingOf(between));
}

// ===================================================================== the tree of nodes

const parentOf = (nodes: Nodes, n: GraphNode): GraphNode | undefined => (n.parent ? nodes.get(n.parent) : undefined);

function containerOf(nodes: Nodes, id: string, kind: GraphNode['kind']): string | undefined {
  let n = nodes.get(id);
  for (let i = 0; n && n.kind !== kind && i < MAX_DEPTH; i++) n = parentOf(nodes, n);
  return n?.id;
}

function depthOf(nodes: Nodes, n: GraphNode): number {
  let depth = 0;
  for (let p = parentOf(nodes, n); p && depth < MAX_DEPTH; p = parentOf(nodes, p)) depth++;
  return depth;
}

/** Adds the metrics of files to the modules and domains around them, the deepest first. */
function rollUp(nodes: Nodes): void {
  for (const n of nodes.values()) {
    const parent = parentOf(nodes, n);
    if (parent) parent.metrics.children++;
  }
  const containers = [...nodes.values()].filter((n) => /^(file|module|domain)$/.test(n.kind)).map((n) => ({ n, depth: depthOf(nodes, n) }));
  for (const { n } of containers.sort((a, b) => b.depth - a.depth)) {
    const parent = parentOf(nodes, n);
    if (parent && parent.kind !== 'file' && parent.kind !== 'symbol') addMetrics(parent.metrics, n.metrics);
  }
}

const SUMMED = ['loc', 'sloc', 'size', 'files', 'functions', 'classes', 'totalComplexity'] as const;

function addMetrics(to: GraphNode['metrics'], from: GraphNode['metrics']): void {
  for (const key of SUMMED) to[key] += from[key];
  to.complexity = Math.max(to.complexity, from.complexity);
  to.cognitive = Math.max(to.cognitive, from.cognitive);
}
