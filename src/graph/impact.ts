/**
 * Change impact: what may be affected when a file, symbol, module or package changes.
 *
 * This file has no runtime imports, because the renderer also inlines its compiled output into the offline viewer.
 * That way the CLI, the MCP server and the viewer always give the same answer.
 */
import type { ArchitectureGraph, Certainty, GraphEdge, GraphNode } from './types.js';

export interface ImpactOptions {
  /** Stop after this many hops from the change. Default: no limit. */
  maxDistance?: number;
}

export interface ImpactStep {
  /** The node through which the change arrives. */
  from: string;
  type: string;
  evidence: string;
}

export interface ImpactItem {
  id: string;
  name: string;
  kind: string;
  type: string;
  path?: string;
  line?: number;
  /** Hops from the change; 1 means it uses the changed code directly. */
  distance: number;
  /** "confirmed" only when every hop back to the change is confirmed. */
  certainty: Certainty;
  via: ImpactStep;
}

export interface ImpactFile { id: string; path: string; type: string; distance: number; certainty: Certainty }
export interface ImpactTest { id: string; path: string; certainty: Certainty; reason: string }
export interface ImpactPage { id: string; path: string; route?: string; distance: number; certainty: Certainty }

export interface ImpactResult {
  targets: { id: string; name: string; kind: string; type: string; path?: string; line?: number }[];
  summary: { directFiles: number; files: number; confirmedFiles: number; projectFiles: number; symbols: number; routes: number; pages: number; tests: number };
  /** Every affected file and symbol, nearest first. */
  affected: ImpactItem[];
  /** The same result per file, without the changed files themselves. */
  files: ImpactFile[];
  routes: ImpactItem[];
  pages: ImpactPage[];
  /** Tests that reach the change, or that cover a file it affects. */
  tests: ImpactTest[];
  /** Files that import the changed symbol's file although no use of the symbol itself was found. */
  unresolvedImporters: { id: string; path: string }[];
  note: string;
}

interface Reach { distance: number; certainty: Certainty; via: ImpactStep | null }
interface Hop { to: string; type: string; evidence: string; certainty: Certainty }
interface Lookup {
  byId: Map<string, GraphNode>;
  kids: Map<string, GraphNode[]>;
  out: Map<string, GraphEdge[]>;
  inc: Map<string, GraphEdge[]>;
}

/** Links that carry no impact: tests are reported on their own, and a link to a page does not depend on its content. */
const IGNORED = new Set(['tests', 'navigates']);
/** Links whose receiving end depends on the sender: whoever consumes an event or job sees a changed payload. */
const FORWARD = new Set(['event', 'queue']);
/** Links to a class that may stand for the use of any one of its members. */
const USES_MEMBER = new Set(['calls', 'extends', 'routes-to', 'uses-middleware']);

const IMPACT_NOTE = 'Based on static links in the scanned code. Reflection, dynamic dispatch and use from other repositories are not visible, so an empty result does not prove that a change is safe.';

function append<V>(map: Map<string, V[]>, key: string, value: V): void {
  const list = map.get(key);
  if (list) list.push(value); else map.set(key, [value]);
}

function lookupOf(g: ArchitectureGraph): Lookup {
  const L: Lookup = { byId: new Map(g.nodes.map((n) => [n.id, n])), kids: new Map(), out: new Map(), inc: new Map() };
  for (const n of g.nodes) if (n.parent) append(L.kids, n.parent, n);
  for (const e of g.edges) {
    if (!L.byId.has(e.source) || !L.byId.has(e.target)) continue;
    append(L.out, e.source, e);
    append(L.inc, e.target, e);
  }
  return L;
}

/** The targets and everything inside them. */
function contentsOf(L: Lookup, targets: string[]): Set<string> {
  const seen = new Set<string>();
  const stack = [...targets];
  while (stack.length) {
    const id = stack.pop()!;
    if (seen.has(id)) continue;
    seen.add(id);
    for (const k of L.kids.get(id) ?? []) stack.push(k.id);
  }
  return seen;
}

/** The node itself, or the file it is declared in. */
function fileOf(L: Lookup, id: string): GraphNode | undefined {
  let n = L.byId.get(id);
  for (let guard = 0; n && n.kind === 'symbol' && guard < 50; guard++) n = n.parent ? L.byId.get(n.parent) : undefined;
  return n?.kind === 'file' ? n : undefined;
}

const isTestFile = (f: GraphNode | undefined): boolean => !!f && (f.type === 'test' || f.meta?.isTest === true);

// ---------------------------------------------------------------- which nodes one change reaches directly

function linkedHops(L: Lookup, id: string): Hop[] {
  const hops: Hop[] = [];
  for (const e of L.inc.get(id) ?? []) {
    if (!IGNORED.has(e.type) && e.type !== 'event') hops.push({ to: e.source, type: e.type, evidence: e.evidence, certainty: e.certainty });
  }
  for (const e of L.out.get(id) ?? []) {
    if (FORWARD.has(e.type)) hops.push({ to: e.target, type: e.type, evidence: e.evidence, certainty: e.certainty });
  }
  return hops;
}

/**
 * Callers that are only known to use the class of a changed method, such as an injected service.
 * Callers with a known link to one of the members are left out, since that link is the better evidence.
 */
function classUserHops(L: Lookup, owner: GraphNode): Hop[] {
  const precise = new Set<string>();
  for (const m of L.kids.get(owner.id) ?? []) for (const e of L.inc.get(m.id) ?? []) precise.add(e.source);
  return (L.inc.get(owner.id) ?? [])
    .filter((e) => USES_MEMBER.has(e.type) && !precise.has(e.source))
    .map((e) => ({ to: e.source, type: e.type, evidence: `${e.evidence} (uses ${owner.name}; which member is not known)`, certainty: 'inferred' }));
}

/** A nested function changes the function around it; a method may change whoever uses its class. */
function enclosingHops(L: Lookup, id: string): Hop[] {
  const n = L.byId.get(id);
  const owner = n?.kind === 'symbol' && n.parent ? L.byId.get(n.parent) : undefined;
  if (!n || owner?.kind !== 'symbol') return [];
  if (n.type === 'function') return [{ to: owner.id, type: 'contains', evidence: `${n.name} is defined inside ${owner.name}`, certainty: 'confirmed' }];
  return classUserHops(L, owner);
}

/** Members of a subclass whose base class changed. */
function inheritedHops(L: Lookup, id: string, reach: Reach): Hop[] {
  if (reach.via?.type !== 'extends') return [];
  const name = L.byId.get(id)?.name ?? id;
  return (L.kids.get(id) ?? []).map((m) => ({ to: m.id, type: 'inherits', evidence: `member of ${name}, whose base class is affected`, certainty: 'inferred' }));
}

function hopsFrom(L: Lookup, id: string, reach: Reach): Hop[] {
  // whoever loads a file of event listeners does not depend on the events it receives
  if (reach.via?.type === 'event' && L.byId.get(id)?.kind === 'file') return [];
  return [...linkedHops(L, id), ...enclosingHops(L, id), ...inheritedHops(L, id, reach)];
}

// ---------------------------------------------------------------- the walk

/**
 * Breadth-first from the change, in two passes. The first follows confirmed links only, so a node with a fully
 * confirmed chain is never reported as inferred; the second adds what is reachable through inferred links.
 */
function walk(L: Lookup, seeds: Set<string>, maxDistance: number): Map<string, Reach> {
  const reached = new Map<string, Reach>();
  for (const id of seeds) reached.set(id, { distance: 0, certainty: 'confirmed', via: null });
  for (const pass of ['confirmed', 'inferred'] as Certainty[]) {
    const levels: string[][] = [];
    for (const [id, r] of reached) (levels[r.distance] ??= []).push(id);
    for (let d = 0; d < levels.length && d < maxDistance; d++) {
      for (const id of levels[d] ?? []) {
        for (const hop of hopsFrom(L, id, reached.get(id)!)) {
          if (reached.has(hop.to) || (pass === 'confirmed' && hop.certainty !== 'confirmed')) continue;
          reached.set(hop.to, { distance: d + 1, certainty: pass, via: { from: id, type: hop.type, evidence: hop.evidence } });
          (levels[d + 1] ??= []).push(hop.to);
        }
      }
    }
  }
  return reached;
}

// ---------------------------------------------------------------- imports that no resolved link explains

/** Files importing `file`, also through files that re-export it, with the links that bring it in. */
function importersOf(L: Lookup, file: string): Map<string, GraphEdge[]> {
  const found = new Map<string, GraphEdge[]>();
  const queue = [file];
  const seen = new Set(queue);
  while (queue.length) {
    for (const e of L.inc.get(queue.shift()!) ?? []) {
      if (IGNORED.has(e.type) || L.byId.get(e.source)?.kind !== 'file' || e.source === file) continue;
      if (e.type !== 're-exports') append(found, e.source, e);
      else if (!seen.has(e.source)) { seen.add(e.source); queue.push(e.source); }
    }
  }
  return found;
}

/**
 * Whether the import statements behind `links` take `name`: "yes", "no", or "unknown" when a statement brings in the
 * whole module, a default export or an unlisted set of names.
 */
function takesName(file: GraphNode, links: GraphEdge[], name: string): 'yes' | 'no' | 'unknown' {
  const statements = (Array.isArray(file.meta?.imports) ? file.meta.imports : []).map(String);
  let verdict: 'no' | 'unknown' = 'no';
  for (const link of links) {
    const specifier = link.evidence.match(/"([^"]+)"/)?.[1];
    const lists = statements.filter((s) => s.startsWith(`${specifier} {`)).map((s) => s.slice(s.indexOf('{') + 1, -1).split(', ').map((x) => x.split(' as ')[0]));
    if (lists.some((names) => names.includes(name))) return 'yes';
    if (!lists.length || lists.some((names) => names.some((x) => x === '*' || x === 'default' || x === '…'))) verdict = 'unknown';
  }
  return verdict;
}

/** The symbol at the top level of its file: for a method, its class. */
function topLevel(L: Lookup, n: GraphNode): GraphNode {
  let top = n;
  for (let p = L.byId.get(top.parent ?? ''); p?.kind === 'symbol'; p = L.byId.get(top.parent ?? '')) top = p;
  return top;
}

/**
 * Types, constants and code that runs at module level leave no call to follow. Files that import the changed symbol by
 * name are added as affected; other importers of its file are returned, so that they can be checked by hand.
 */
function followImports(L: Lookup, target: GraphNode, reached: Map<string, Reach>): string[] {
  const file = target.kind === 'symbol' ? fileOf(L, target.id) : undefined;
  if (!file) return [];
  const top = topLevel(L, target);
  const visible = [...reached.keys()].some((id) => L.byId.get(id)?.meta?.exported === true && fileOf(L, id) === file);
  if (!visible) return [];
  const explained = new Set([...reached.keys()].map((id) => fileOf(L, id)?.id));
  const unexplained: string[] = [];
  for (const [id, links] of importersOf(L, file.id)) {
    if (explained.has(id)) continue;
    const takes = takesName(L.byId.get(id)!, links, top.name);
    if (takes === 'unknown') unexplained.push(id);
    if (takes !== 'yes') continue;
    reached.set(id, { distance: 1, certainty: 'inferred', via: { from: target.id, type: 'imports', evidence: `imports ${top.name} by name` } });
  }
  return unexplained;
}

// ---------------------------------------------------------------- the report

function itemsOf(L: Lookup, reached: Map<string, Reach>): ImpactItem[] {
  const items: ImpactItem[] = [];
  for (const [id, r] of reached) {
    const n = L.byId.get(id);
    if (!n || !r.via || isTestFile(fileOf(L, id))) continue;
    items.push({ id, name: n.name, kind: n.kind, type: n.type, path: n.path, line: n.line, distance: r.distance, certainty: r.certainty, via: r.via });
  }
  return items.sort(nearestFirst);
}

function nearestFirst(a: { distance: number; certainty: Certainty; path?: string; name?: string }, b: typeof a): number {
  return a.distance - b.distance || a.certainty.localeCompare(b.certainty) || (a.path ?? '').localeCompare(b.path ?? '') || (a.name ?? '').localeCompare(b.name ?? '');
}

function filesOf(L: Lookup, items: ImpactItem[], changed: Set<string>): ImpactFile[] {
  const files = new Map<string, ImpactFile>();
  for (const it of items) {
    const f = fileOf(L, it.id);
    if (!f?.path || changed.has(f.id)) continue;
    const known = files.get(f.id);
    if (!known) files.set(f.id, { id: f.id, path: f.path, type: f.type, distance: it.distance, certainty: it.certainty });
    else if (it.certainty === 'confirmed') known.certainty = 'confirmed';
  }
  return [...files.values()].sort(nearestFirst);
}

function testsOf(L: Lookup, reached: Map<string, Reach>, files: Set<string>): ImpactTest[] {
  const tests = new Map<string, ImpactTest>();
  const add = (f: GraphNode, certainty: Certainty, reason: string) => {
    const known = tests.get(f.id);
    if (!known || (known.certainty === 'inferred' && certainty === 'confirmed')) tests.set(f.id, { id: f.id, path: f.path ?? f.name, certainty, reason });
  };
  for (const id of files) {
    for (const e of L.inc.get(id) ?? []) if (e.type === 'tests') add(L.byId.get(e.source)!, e.certainty, `covers ${L.byId.get(id)?.path ?? id}`);
  }
  for (const [id, r] of reached) {
    const f = fileOf(L, id);
    if (r.via && f && isTestFile(f)) add(f, r.certainty, `${r.via.type}: ${r.via.evidence}`);
  }
  return [...tests.values()].sort((a, b) => a.certainty.localeCompare(b.certainty) || a.path.localeCompare(b.path));
}

function pagesOf(L: Lookup, files: ImpactFile[]): ImpactPage[] {
  return files.filter((f) => f.type === 'page').map((f) => {
    const route = L.byId.get(f.id)?.meta?.pagePath;
    return { id: f.id, path: f.path, ...(typeof route === 'string' ? { route } : {}), distance: f.distance, certainty: f.certainty };
  });
}

/** Works out what may be affected when the given nodes change. Unknown ids are ignored. */
export function analyzeImpact(g: ArchitectureGraph, targetIds: string[], opts: ImpactOptions = {}): ImpactResult {
  const L = lookupOf(g);
  const targets = [...new Set(targetIds)].map((id) => L.byId.get(id)).filter((n): n is GraphNode => !!n);
  const seeds = contentsOf(L, targets.map((t) => t.id));
  const reached = walk(L, seeds, opts.maxDistance ?? Infinity);
  const unexplained = new Set(targets.flatMap((t) => followImports(L, t, reached)));

  const changed = new Set([...seeds].map((id) => fileOf(L, id)?.id).filter((id): id is string => !!id));
  const affected = itemsOf(L, reached);
  const files = filesOf(L, affected, changed);
  const tests = testsOf(L, reached, new Set([...changed, ...files.map((f) => f.id)]));
  const routes = affected.filter((i) => i.type === 'route');
  const pages = pagesOf(L, files);
  const unresolvedImporters = [...unexplained]
    .map((id) => L.byId.get(id)!)
    .filter((f) => !reached.has(f.id) && !isTestFile(f))
    .map((f) => ({ id: f.id, path: f.path ?? f.name }));
  return {
    targets: targets.map((n) => ({ id: n.id, name: n.name, kind: n.kind, type: n.type, path: n.path, line: n.line })),
    summary: {
      directFiles: files.filter((f) => f.distance === 1).length,
      files: files.length,
      confirmedFiles: files.filter((f) => f.certainty === 'confirmed').length,
      projectFiles: g.nodes.filter((n) => n.kind === 'file').length,
      symbols: affected.filter((i) => i.kind === 'symbol').length,
      routes: routes.length,
      pages: pages.length,
      tests: tests.length,
    },
    affected, files, routes, pages, tests, unresolvedImporters,
    note: IMPACT_NOTE,
  };
}
