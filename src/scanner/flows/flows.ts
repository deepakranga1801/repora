import { DEP_TYPES, fileId, type BuildContext } from '../../graph/builder.js';
import type { Certainty, Flow, FlowEdge, FlowLayer, FlowNode, FlowsResult, GraphEdge, GraphNode, Integration, Journey, TreeNode } from '../../graph/types.js';

const BEHAVIOUR = new Set(['calls', 'injects', 'uses-model', 'renders-view', 'queue', 'event']);
const SDK_RE = /^(stripe|twilio|@sendgrid\/mail|nodemailer|openai|@anthropic-ai\/sdk|@slack\/web-api|googleapis|@aws-sdk\/.+|aws-sdk|resend|firebase-admin|@google-cloud\/.+|braintree|plaid|algoliasearch|cloudinary|boto3|anthropic|razorpay|square|paypal.*|mailgun.*|@octokit\/.+|stripe\/stripe-php|guzzlehttp\/guzzle)$/;
const ROLE_LAYER = new Map<string, FlowLayer>([['controller', 'controller'], ['api-route', 'controller'], ['service', 'service'], ['repository', 'repository'], ['model', 'model'], ['schema', 'model'], ['middleware', 'middleware'], ['job', 'job']]);
const TYPE_LAYER = new Map<string, FlowLayer>([['route', 'route'], ['model', 'model'], ['middleware', 'middleware'], ['job', 'job'], ['listener', 'job']]);
/** Layers a route file's imports must reach to be shown when the handler itself is unknown. */
const BACKEND_LAYERS = new Set<FlowLayer>(['service', 'repository', 'model', 'controller', 'middleware']);
const ENTRY_PAGE = /(^|\/)(login|signin|sign-in|register|signup|sign-up|home|index|landing)?$/i;
const MAX_JOURNEYS = 30;

type Page = BuildContext['pages'][number];
type Route = BuildContext['routes'][number];
type PageMembership = Map<string, Set<string>>;

function pushTo<K, V>(m: Map<K, V[]>, k: K, v: V): void {
  const a = m.get(k);
  if (a) a.push(v); else m.set(k, [v]);
}

function dedupeEdges(e: FlowEdge[]): FlowEdge[] {
  const seen = new Set<string>();
  return e.filter((x) => { const k = `${x.from}>${x.to}`; if (seen.has(k) || x.from === x.to) return false; seen.add(k); return true; });
}

// ===================================================================== graph view

/** The built graph indexed for flow tracing, with flow-node labelling and layering. */
class FlowGraph {
  readonly nodes: Map<string, GraphNode>;
  readonly outE = new Map<string, GraphEdge[]>();
  readonly inE = new Map<string, GraphEdge[]>();
  private readonly childrenOf = new Map<string, GraphNode[]>();

  constructor(private readonly ctx: BuildContext) {
    this.nodes = ctx.nodes;
    for (const e of ctx.edges.values()) {
      pushTo(this.outE, e.source, e);
      pushTo(this.inE, e.target, e);
    }
    for (const n of ctx.nodes.values()) if (n.parent) pushTo(this.childrenOf, n.parent, n);
  }

  out(id: string): GraphEdge[] { return this.outE.get(id) ?? []; }
  kids(id: string): GraphNode[] { return this.childrenOf.get(id) ?? []; }

  layerOf(n: GraphNode): FlowLayer {
    if (n.kind === 'external') return n.type === 'database' ? 'database' : 'external';
    const byType = TYPE_LAYER.get(n.type);
    if (byType) return byType;
    const r = n.path ? this.ctx.classes.get(n.path)?.role : undefined;
    const byRole = r ? ROLE_LAYER.get(r) : undefined;
    if (byRole) return byRole;
    if (r === 'page' || r === 'layout' || r === 'view') return n.kind === 'file' ? 'page' : 'component';
    return n.type === 'component' ? 'component' : 'function';
  }

  /** Members get their class prefix; module-level functions get their file's base name (`orders.create`). */
  label(n: GraphNode): string {
    if (n.kind !== 'symbol' || n.type === 'route' || n.type === 'model' || !n.parent) return n.name;
    const par = this.nodes.get(n.parent);
    if (par?.kind === 'symbol') return `${par.name}.${n.name}`;
    if (par?.kind === 'file' && n.type !== 'component' && n.type !== 'page' && n.type !== 'hook') {
      const base = (n.path ?? '').split('/').pop()!.replace(/\.[^.]+$/, '').replace(/\.(service|controller|repository|routes?)$/i, '');
      if (base && base.toLowerCase() !== n.name.toLowerCase() && !/^(index|main|app|routes?)$/i.test(base)) return `${base}.${n.name}`;
    }
    return n.name;
  }

  fnode(n: GraphNode): FlowNode {
    return { id: n.id, label: this.label(n), layer: this.layerOf(n), nodeId: n.id, detail: n.path ? `${n.path}${n.line ? ':' + n.line : ''}` : n.description };
  }

  /** Downstream behavioural chain from a set of start nodes (controller → service → repository → model → db). */
  downstream(startIds: string[], maxDepth = 6, maxNodes = 40): { fnodes: Map<string, FlowNode>; fedges: FlowEdge[] } {
    const fnodes = new Map<string, FlowNode>();
    const fedges: FlowEdge[] = [];
    const depth = new Map<string, number>();
    const q: string[] = [];
    for (const s of startIds) if (this.nodes.has(s)) { depth.set(s, 0); q.push(s); fnodes.set(s, this.fnode(this.nodes.get(s)!)); }
    while (q.length && fnodes.size < maxNodes) {
      const v = q.shift()!;
      const d = depth.get(v)!;
      if (d >= maxDepth) continue;
      for (const e of this.out(v)) {
        const t = this.nodes.get(e.target);
        if (!t || !this.followsBehaviour(e, t, d)) continue;
        if (!fnodes.has(t.id)) { fnodes.set(t.id, this.fnode(t)); depth.set(t.id, d + 1); q.push(t.id); }
        fedges.push({ from: v, to: t.id, type: e.type, certainty: e.certainty, evidence: e.evidence });
      }
    }
    this.addPersistence(fnodes, fedges);
    return { fnodes, fedges };
  }

  private followsBehaviour(e: GraphEdge, t: GraphNode, depth: number): boolean {
    const behavioural = BEHAVIOUR.has(e.type) || (e.type === 'references' && t.type === 'database') || (e.type === 'http-call' && t.kind === 'external');
    if (!behavioural) return false;
    const lay = this.layerOf(t);
    // keep chains focused: generic helper functions only near the handler, and no UI
    return !(lay === 'function' && depth >= 2) && lay !== 'component' && lay !== 'page';
  }

  /** models → database */
  private addPersistence(fnodes: Map<string, FlowNode>, fedges: FlowEdge[]): void {
    for (const fnd of [...fnodes.values()]) {
      if (fnd.layer !== 'model') continue;
      for (const e of this.out(fnd.id)) {
        const t = this.nodes.get(e.target);
        if (t?.type !== 'database') continue;
        if (!fnodes.has(t.id)) fnodes.set(t.id, this.fnode(t));
        fedges.push({ from: fnd.id, to: t.id, type: 'persists', certainty: e.certainty, evidence: e.evidence });
      }
    }
  }
}

// ===================================================================== backend route flows

function backendFlow(g: FlowGraph, r: Route, rn: GraphNode): Flow {
  const fnodes = new Map<string, FlowNode>([[r.id, { ...g.fnode(rn), layer: 'route', label: `${r.method} ${r.path}` }]]);
  const fedges: FlowEdge[] = [];
  const prev = middlewareChain(g, r, fnodes, fedges);
  let certainty: Certainty = 'confirmed';
  const start = r.handlerId ?? (rn.type === 'route' && rn.kind === 'symbol' && r.id.startsWith('sym:') ? r.id : undefined);
  if (start) {
    const { fnodes: dn, fedges: de } = g.downstream([start]);
    for (const [k, v] of dn) if (!fnodes.has(k)) fnodes.set(k, k === start && v.layer === 'function' ? { ...v, layer: 'controller' } : v);
    // an inline handler is the route itself: the middleware chain ends there
    if (start !== r.id) fedges.push({ from: prev, to: start, type: 'routes-to', certainty: 'confirmed', evidence: `${r.method} ${r.path} → ${r.handler}` });
    fedges.push(...de);
  } else {
    certainty = 'inferred';
    routeFileDependencies(g, r, prev, fnodes, fedges);
  }
  if (fedges.some((e) => e.certainty === 'inferred')) certainty = 'inferred';
  return { id: `flow:${r.id}`, kind: 'backend', title: `${r.method} ${r.path}`, subtitle: `${r.framework} · ${r.file}:${r.line}`, nodes: [...fnodes.values()], edges: dedupeEdges(fedges), certainty };
}

/** Resolved middleware, then declared aliases whose definition was not found; returns the chain's last node. */
function middlewareChain(g: FlowGraph, r: Route, fnodes: Map<string, FlowNode>, fedges: FlowEdge[]): string {
  let prev = r.id;
  for (const m of r.guards) {
    const mn = g.nodes.get(m.id);
    if (!mn) continue;
    fnodes.set(m.id, { ...g.fnode(mn), layer: 'middleware' });
    fedges.push({ from: prev, to: m.id, type: 'uses-middleware', certainty: m.certainty, evidence: m.evidence });
    prev = m.id;
  }
  const resolved = new Set(r.guards.filter((m) => g.nodes.has(m.id)).flatMap((m) => m.names));
  for (const m of new Set(r.middleware.filter((x) => !resolved.has(x)))) {
    const id = `mw:${r.id}:${m}`;
    fnodes.set(id, { id, label: /^[\w.]+\("[^"]*"\)$/.test(m) ? m : m.replace(/\(.*$/s, ''), layer: 'middleware', detail: 'middleware alias (definition not resolved)' });
    fedges.push({ from: prev, to: id, type: 'uses-middleware', certainty: 'inferred', evidence: `declared middleware "${m}"` });
    prev = id;
  }
  return prev;
}

/** Without a known handler, fall back to the route file's backend-layer imports (inferred, 3 levels). */
function routeFileDependencies(g: FlowGraph, r: Route, prev: string, fnodes: Map<string, FlowNode>, fedges: FlowEdge[]): void {
  const fid = fileId(r.file);
  const seen = new Set<string>([fid]);
  let frontier = [fid];
  for (let d = 0; d < 3 && frontier.length; d++) {
    const next: string[] = [];
    for (const v of frontier) {
      for (const e of g.out(v)) {
        if (!DEP_TYPES.has(e.type) || seen.has(e.target)) continue;
        const t = g.nodes.get(e.target);
        if (!t || t.kind !== 'file') continue;
        seen.add(t.id);
        if (!BACKEND_LAYERS.has(g.layerOf(t))) continue;
        fnodes.set(t.id, g.fnode(t));
        fedges.push({ from: v === fid ? prev : v, to: t.id, type: 'imports', certainty: 'inferred', evidence: `route file dependency (${e.evidence})` });
        next.push(t.id);
      }
    }
    frontier = next;
  }
}

// ===================================================================== pages

function pageRoots(g: FlowGraph, p: Page): string[] {
  const roots = [p.componentId ?? '', p.nodeId].filter(Boolean);
  for (const n of g.kids(p.nodeId)) if (n.kind === 'symbol' && (n.type === 'component' || n.meta?.exported)) roots.push(n.id);
  return roots;
}

/** Which pages render each symbol or file (renders/renders-view up to 5 hops, calls up to 3). */
function pageMembership(g: FlowGraph, pages: Page[]): PageMembership {
  const pageOf: PageMembership = new Map();
  for (const p of pages) {
    const seen = new Set<string>();
    const stack = pageRoots(g, p).map((id) => ({ id, d: 0 }));
    while (stack.length) {
      const { id, d } = stack.pop()!;
      if (seen.has(id) || d > 5) continue;
      seen.add(id);
      const set = pageOf.get(id) ?? new Set<string>();
      set.add(p.nodeId);
      pageOf.set(id, set);
      for (const e of g.out(id)) if (e.type === 'renders' || e.type === 'calls' && d < 3 || e.type === 'renders-view') stack.push({ id: e.target, d: d + 1 });
      for (const k of g.kids(id)) if (k.kind === 'symbol') stack.push({ id: k.id, d });
    }
  }
  return pageOf;
}

const pageLabeller = (g: FlowGraph, pages: Page[]) => (pid: string) => {
  const p = pages.find((x) => x.nodeId === pid);
  return p ? `${p.route}` : g.nodes.get(pid)?.name ?? pid;
};

// ===================================================================== cross-system flows

/** page → component → function → HTTP call → matched route → that route's backend flow. */
function crossSystemFlow(g: FlowGraph, e: GraphEdge, pageOf: PageMembership, pageLabel: (id: string) => string, backendByRoute: Map<string, Flow>): Flow {
  const src = g.nodes.get(e.source)!;
  const route = g.nodes.get(e.target)!;
  const fnodes = new Map<string, FlowNode>();
  const fedges: FlowEdge[] = [];
  const pageIds = [...(pageOf.get(src.id) ?? pageOf.get(src.parent ?? '') ?? [])].slice(0, 2);
  for (const pid of pageIds) fnodes.set(pid, { id: pid, label: `Page ${pageLabel(pid)}`, layer: 'page', nodeId: pid, detail: g.nodes.get(pid)?.path });
  const comp = enclosingComponent(g, src);
  if (comp) {
    fnodes.set(comp.id, { ...g.fnode(comp), layer: 'component' });
    for (const pid of pageIds) fedges.push({ from: pid, to: comp.id, type: 'renders', certainty: 'confirmed', evidence: 'rendered within page' });
  }
  if (!comp || comp.id !== src.id) {
    fnodes.set(src.id, { ...g.fnode(src), layer: src.kind !== 'file' && g.layerOf(src) === 'component' ? 'component' : 'function' });
    if (comp) fedges.push({ from: comp.id, to: src.id, type: 'calls', certainty: 'confirmed', evidence: 'component calls function' });
    else for (const pid of pageIds) fedges.push({ from: pid, to: src.id, type: 'contains', certainty: 'confirmed', evidence: 'page code' });
  }
  const callId = `call:${e.id}`;
  const ev = e.evidence.match(/^(\S+) (\S+) (\S+)/);
  fnodes.set(callId, { id: callId, label: ev ? `${ev[2]} ${ev[3]}` : 'HTTP request', layer: 'api-call', detail: e.evidence });
  fedges.push({ from: src.id, to: callId, type: 'http-call', certainty: 'confirmed', evidence: `${ev?.[1] ?? 'client'} request in ${src.path}:${e.line ?? ''}` });
  fedges.push({ from: callId, to: route.id, type: 'matches', certainty: e.certainty, evidence: e.evidence });
  const bf = backendByRoute.get(route.id);
  if (bf) {
    for (const n of bf.nodes) if (!fnodes.has(n.id)) fnodes.set(n.id, n);
    fedges.push(...bf.edges);
  } else fnodes.set(route.id, g.fnode(route));
  return { id: `xflow:${e.id}`, kind: 'cross-system', title: `${comp ? comp.name : src.name} → ${route.name}`, subtitle: pageIds.length ? `from page ${pageIds.map(pageLabel).join(', ')}` : src.path, nodes: [...fnodes.values()], edges: dedupeEdges(fedges), certainty: 'inferred' };
}

/** The caller itself when it is a component, else the first component that calls it. */
function enclosingComponent(g: FlowGraph, src: GraphNode): GraphNode | undefined {
  if (src.type === 'component') return src;
  for (const ie of g.inE.get(src.id) ?? []) {
    const c = g.nodes.get(ie.source);
    if (c?.type === 'component' && ie.type === 'calls') return c;
  }
  return undefined;
}

// ===================================================================== website architecture tree

/** page → sections/components → functions → API calls → models → database. */
class WebsiteTree {
  constructor(private readonly g: FlowGraph, private readonly backendByRoute: Map<string, Flow>) {}

  build(projectName: string, pages: Page[]): TreeNode {
    const website: TreeNode = { id: 'website', label: projectName, type: 'website', children: [] };
    for (const p of [...pages].sort((a, b) => a.route.localeCompare(b.route)).slice(0, 300)) website.children.push(this.page(p));
    return website;
  }

  private page(p: Page): TreeNode {
    const roots = p.componentId ? [p.componentId] : this.g.kids(p.nodeId).filter((x) => x.kind === 'symbol' && (x.type === 'component' || x.meta?.exported)).map((x) => x.id).slice(0, 3);
    const pageNode: TreeNode = { id: `page:${p.nodeId}:${p.route}`, label: p.route, type: 'page', nodeId: p.nodeId, route: p.route, children: [] };
    const seen = new Set<string>();
    for (const r of roots.length ? roots : [p.nodeId]) {
      const ct = this.component(r, 'section', 0, seen);
      // a single root is the page itself: lift its children
      pageNode.children.push(...(roots.length === 1 || !roots.length ? ct.children : [ct]));
    }
    return pageNode;
  }

  private component(id: string, type: TreeNode['type'], depth: number, seen: Set<string>): TreeNode {
    const t: TreeNode = { id: `${type}:${id}:${depth}`, label: this.g.label(this.g.nodes.get(id)!), type, nodeId: id, children: [] };
    if (seen.has(id) || depth > 4) return t;
    seen.add(id);
    const done = new Set<string>();
    for (const e of this.g.out(id).filter((x) => x.type === 'renders' || x.type === 'renders-view').slice(0, 15)) {
      const target = this.g.nodes.get(e.target)!;
      const tid = target.kind === 'file' ? this.g.kids(target.id).find((x) => x.type === 'component')?.id ?? target.id : target.id;
      if (done.has(tid)) continue;
      done.add(tid);
      t.children.push(this.component(tid, depth === 0 ? 'section' : 'component', depth + 1, seen));
    }
    t.children.push(...this.functions(id, { n: 8 }));
    t.children.push(...this.apis(id, { n: 6 }));
    return t;
  }

  private functions(id: string, budget: { n: number }, depth = 0): TreeNode[] {
    const res: TreeNode[] = [];
    const seen = new Set<string>();
    for (const e of this.g.out(id)) {
      if (e.type !== 'calls' || seen.has(e.target) || budget.n <= 0) continue;
      const t = this.g.nodes.get(e.target)!;
      if (t.type === 'component') continue;
      seen.add(t.id);
      budget.n--;
      const node: TreeNode = { id: `fn:${id}:${t.id}`, label: this.g.label(t), type: 'function', nodeId: t.id, certainty: e.certainty, children: this.apis(t.id, { n: 4 }) };
      // callees two levels deep, kept only when they lead somewhere (an API call); the depth
      // limit also stops recursive call chains (a → b → a) from recursing forever
      if (depth < 2) node.children.push(...this.functions(t.id, { n: 3 }, depth + 1).filter((s) => s.children.length));
      res.push(node);
    }
    for (const k of this.g.kids(id)) {
      if (k.kind === 'symbol' && budget.n-- > 0 && !seen.has(k.id) && k.type !== 'component') res.push({ id: `fn:${id}:${k.id}`, label: k.name, type: 'function', nodeId: k.id, children: this.apis(k.id, { n: 3 }) });
    }
    return res.slice(0, 12);
  }

  private apis(id: string, budget: { n: number }): TreeNode[] {
    const out: TreeNode[] = [];
    for (const e of this.g.out(id)) {
      if (e.type !== 'http-call' || budget.n-- <= 0) continue;
      const t = this.g.nodes.get(e.target)!;
      const isApi = t.type === 'route' || t.type === 'endpoint';
      const label = t.type === 'route' ? t.name : t.type === 'endpoint' ? `${t.name} (no implementation found)` : `${t.name} (external)`;
      const api: TreeNode = { id: `api:${e.id}`, label, type: isApi ? 'api' : 'external', nodeId: t.id, certainty: e.certainty, children: [] };
      const bf = this.backendByRoute.get(t.id);
      if (bf) api.children.push(...modelsOf(api.id, bf));
      out.push(api);
    }
    return out;
  }
}

function modelsOf(apiId: string, bf: Flow): TreeNode[] {
  const db = bf.nodes.filter((x) => x.layer === 'database').slice(0, 1);
  return bf.nodes.filter((x) => x.layer === 'model').slice(0, 6).map((m) => ({
    id: `m:${apiId}:${m.id}`, label: m.label, type: 'model' as const, nodeId: m.nodeId,
    children: db.map((d) => ({ id: `db:${apiId}:${m.id}`, label: d.label, type: 'database' as const, nodeId: d.nodeId, children: [] })),
  }));
}

// ===================================================================== user journeys

/** Page-to-page transitions: navigation, and form submits whose handler redirects. */
function pageTransitions(g: FlowGraph, ctx: BuildContext, pageOf: PageMembership, backendByRoute: Map<string, Flow>): Map<string, Map<string, string>> {
  const { pages } = ctx;
  const adj = new Map<string, Map<string, string>>(); // page -> next page -> evidence
  const link = (a: string, b: string, ev: string) => {
    if (a === b) return;
    const m = adj.get(a) ?? new Map<string, string>();
    if (!m.has(b)) m.set(b, ev);
    adj.set(a, m);
  };
  const pageIds = new Set(pages.map((p) => p.nodeId));
  for (const e of ctx.edges.values()) {
    if (e.type !== 'navigates') continue;
    const target = g.nodes.get(e.target);
    const targets = pageIds.has(e.target) ? [e.target] : target?.type === 'route' ? pages.filter((p) => p.route === target.meta?.path).map((p) => p.nodeId) : [];
    for (const s of pageOf.get(e.source) ?? []) for (const t of targets) link(s, t, e.evidence);
  }
  // pages reached after a handler runs (redirects inside the handler's call chain)
  const redirectsOf = (routeId: string): string[] => {
    const out: string[] = [];
    for (const n of backendByRoute.get(routeId)?.nodes ?? []) for (const e of g.out(n.id)) if (e.type === 'navigates' && pageIds.has(e.target)) out.push(e.target);
    return out;
  };
  for (const e of ctx.edges.values()) {
    if (e.type !== 'http-call') continue;
    for (const s of pageOf.get(e.source) ?? []) for (const t of redirectsOf(e.target)) link(s, t, `submits ${g.nodes.get(e.target)?.name} → redirect`);
  }
  return adj;
}

/** Maximal page paths (≤ 8 steps) from entry pages, dropping paths contained in longer ones. */
function userJourneys(adj: Map<string, Map<string, string>>, pages: Page[], pageLabel: (id: string) => string): Journey[] {
  const journeys: Journey[] = [];
  const incoming = new Set<string>();
  for (const m of adj.values()) for (const t of m.keys()) incoming.add(t);
  const starts = [...adj.keys()].filter((p) => !incoming.has(p) || ENTRY_PAGE.test(pageLabel(p)));
  const seen = new Set<string>();
  const record = (pathIds: string[]) => {
    const key = pathIds.join('>');
    if ([...seen].some((k) => k.includes(key))) return;
    seen.add(key);
    journeys.push({ id: `journey:${journeys.length + 1}`, title: pathIds.map(pageLabel).join(' → '), certainty: 'inferred', steps: pathIds.map((id, i) => ({ label: pageLabel(id), route: pages.find((p) => p.nodeId === id)?.route, nodeId: id, evidence: i ? adj.get(pathIds[i - 1])?.get(id) : 'entry page' })) });
  };
  const dfs = (pathIds: string[]) => {
    if (journeys.length >= MAX_JOURNEYS) return;
    const nexts = [...(adj.get(pathIds[pathIds.length - 1])?.keys() ?? [])].filter((n) => !pathIds.includes(n));
    if (nexts.length && pathIds.length < 8) {
      for (const n of nexts.slice(0, 4)) dfs([...pathIds, n]);
    } else if (pathIds.length >= 2) record(pathIds);
  };
  for (const s of starts.slice(0, 40)) dfs([s]);
  const keys = journeys.map((j) => '>' + j.steps.map((x) => x.nodeId).join('>') + '>');
  return journeys
    .filter((_, i) => !keys.some((k, o) => o !== i && k.length > keys[i].length && k.includes(keys[i])))
    .map((j, i) => ({ ...j, id: `journey:${i + 1}` }));
}

// ===================================================================== integrations, jobs, events

function nodeIntegrations(g: FlowGraph, routes: Route[]): Integration[] {
  const integrations: Integration[] = [];
  const callers = (id: string) => (g.inE.get(id) ?? []).map((e) => e.source).slice(0, 30);
  for (const n of g.nodes.values()) {
    if (n.type === 'external-api') integrations.push({ name: n.name, kind: 'external-api', detail: ((n.meta?.endpoints as string[]) ?? []).slice(0, 8).join(', '), nodeIds: callers(n.id) });
    if (n.type === 'package' && SDK_RE.test(n.name)) integrations.push({ name: n.name, kind: 'sdk', detail: `SDK imported by ${n.meta?.files} file(s)`, nodeIds: callers(n.id) });
    if (n.type === 'database') integrations.push({ name: n.name, kind: 'database', detail: n.description ?? '', nodeIds: callers(n.id) });
  }
  for (const r of routes) if (/webhook|callback|hooks?\//i.test(r.path)) integrations.push({ name: `${r.method} ${r.path}`, kind: 'webhook', detail: `Inbound webhook endpoint (${r.file}:${r.line})`, nodeIds: [r.id] });
  return integrations;
}

function jobFlows(g: FlowGraph, ctx: BuildContext, integrations: Integration[]): Flow[] {
  const jobs: Flow[] = [];
  for (const f of ctx.byPath.values()) {
    for (const j of f.jobs) {
      const start = ctx.symbolOf(f.path, j.symbol);
      if (!g.nodes.has(start)) continue;
      const { fnodes, fedges } = g.downstream([start], 5, 25);
      const jid = `job:${f.path}:${j.line}`;
      const timed = j.kind === 'cron' || j.kind === 'scheduled';
      const trigger: FlowNode = { id: jid, label: `${timed ? '⏱ ' : '⚙ '}${j.name}`, layer: 'job', detail: j.schedule ? `schedule: ${j.schedule}` : j.kind };
      fedges.unshift({ from: jid, to: start, type: 'triggers', certainty: 'confirmed', evidence: `${j.kind}${j.schedule ? ' ' + j.schedule : ''} (${f.path}:${j.line})` });
      jobs.push({ id: `jflow:${jid}`, kind: 'job', title: `${j.kind}: ${j.name}`, subtitle: `${f.path}:${j.line}${j.schedule ? ' · ' + j.schedule : ''}`, nodes: [trigger, ...[...fnodes.values()].filter((x) => x.id !== jid)], edges: dedupeEdges(fedges), certainty: 'confirmed' });
      integrations.push({ name: j.name, kind: timed || j.kind === 'interval' ? 'cron' : 'queue', detail: `${j.kind}${j.schedule ? ' — ' + j.schedule : ''} (${f.path}:${j.line})`, nodeIds: [start] });
    }
  }
  return jobs;
}

/** emitter → event/queue channel → consumer → consumer's downstream chain. */
function eventFlows(g: FlowGraph, ctx: BuildContext, integrations: Integration[]): Flow[] {
  const events: Flow[] = [];
  for (const e of ctx.edges.values()) {
    if (e.type !== 'event' && e.type !== 'queue') continue;
    const a = g.nodes.get(e.source)!;
    const b = g.nodes.get(e.target)!;
    const { fnodes, fedges } = g.downstream([b.id], 4, 20);
    const ch = `chan:${e.id}`;
    const name = e.evidence.match(/"([^"]+)"/)?.[1] ?? e.type;
    const emitter = g.fnode(a);
    const channel: FlowNode = { id: ch, label: `${e.type === 'queue' ? 'queue' : 'event'} ${name}`, layer: e.type === 'queue' ? 'queue' : 'event', detail: e.evidence };
    const rest = [...fnodes.values()].filter((x) => x.id !== a.id && x.id !== ch);
    const edges = dedupeEdges([{ from: a.id, to: ch, type: 'emits', certainty: 'confirmed', evidence: 'emit/dispatch call' }, { from: ch, to: b.id, type: 'consumes', certainty: 'inferred', evidence: 'matched by channel name' }, ...fedges]);
    events.push({ id: `eflow:${e.id}`, kind: 'event', title: `${a.name} ⇢ ${name} ⇢ ${b.name}`, subtitle: e.evidence, nodes: [emitter, channel, ...rest], edges, certainty: 'inferred' });
    if (!integrations.some((i) => i.name === name)) integrations.push({ name, kind: e.type === 'queue' ? 'queue' : 'event', detail: e.evidence, nodeIds: [a.id, b.id] });
  }
  return events;
}

// ===================================================================== entry point

export function analyzeFlows(ctx: BuildContext): FlowsResult {
  const { nodes, edges, routes, pages } = ctx;
  const g = new FlowGraph(ctx);

  const backend: Flow[] = [];
  const backendByRoute = new Map<string, Flow>();
  for (const r of routes.slice(0, 2000)) {
    const rn = nodes.get(r.id);
    if (!rn) continue;
    const flow = backendFlow(g, r, rn);
    backend.push(flow);
    backendByRoute.set(r.id, flow);
  }

  const pageOf = pageMembership(g, pages);
  const pageLabel = pageLabeller(g, pages);
  const httpEdges = [...edges.values()].filter((e) => e.type === 'http-call' && nodes.get(e.target)?.type === 'route');
  const crossSystem = httpEdges.slice(0, 1500).map((e) => crossSystemFlow(g, e, pageOf, pageLabel, backendByRoute));
  const website = new WebsiteTree(g, backendByRoute).build(nodes.get('project')?.name ?? 'Website', pages);
  const journeys = userJourneys(pageTransitions(g, ctx, pageOf, backendByRoute), pages, pageLabel);

  const integrations = nodeIntegrations(g, routes);
  const jobs = jobFlows(g, ctx, integrations);
  const events = eventFlows(g, ctx, integrations);

  return {
    routes: routes.map((r) => ({ id: r.id, method: r.method, path: r.path, nodeId: r.id, file: r.file, handler: r.handler, framework: r.framework, middleware: r.middleware, confidence: Math.round(r.confidence * 100) / 100 })),
    backend, crossSystem, website, journeys, integrations, jobs, events,
  };
}
