/**
 * Turns the parsed files of a project into its graph: areas, folders, files, functions and routes, and every link between them.
 */
import path from 'node:path';
import { TYPED_LANGUAGES, TypeResolver, type Located } from './type-resolver.js';
import type { ParsedFile, SymbolInfo } from '../scanner/ir.js';
import { plainName } from '../scanner/ir.js';
import type { ProjectInfo } from '../scanner/discovery/project.js';
import type { ResolveResult, Binding } from '../scanner/dependencies/resolver.js';
import { DOMAINS, promotePages, type FileClass } from '../scanner/analyzers/classify.js';
import { joinRoute, matchScore } from '../scanner/analyzers/routes.js';
import type { Certainty, EdgeType, GraphEdge, GraphNode, NodeMetrics } from './types.js';

/** Middleware that a route names, found in the project. */
/** The definition behind a route's middleware; `names` are the ways the route writes it. */
interface Guard { id: string; certainty: Certainty; confidence: number; evidence: string; names: string[] }

export interface RouteInfo {
  id: string;
  method: string;
  path: string;
  file: string;
  line: number;
  framework: string;
  handler?: string;
  handlerId?: string;
  middleware: string[];
  guards: Guard[];
  name?: string;
  confidence: number;
  evidence: string;
}

export interface PageInfo {
  route: string;
  file: string;
  nodeId: string;
  componentId?: string;
  framework: string;
  evidence: string;
}

export interface BuildContext {
  byPath: Map<string, ParsedFile>;
  classes: Map<string, FileClass>;
  nodes: Map<string, GraphNode>;
  edges: Map<string, GraphEdge>;
  routes: RouteInfo[];
  pages: PageInfo[];
  modelIds: Map<string, string>;
  databaseIds: string[];
  symbolOf: (file: string, qname?: string) => string;
}

export const DEP_TYPES = new Set<EdgeType>(['imports', 'dynamic-import', 'requires', 're-exports', 'type-import', 'includes', 'references', 'mounts']);

export const fileId = (p: string) => `file:${p}`;
export const symId = (p: string, q: string) => `sym:${p}#${q}`;

const ZERO = (): NodeMetrics => ({ loc: 0, sloc: 0, size: 0, files: 0, functions: 0, classes: 0, complexity: 0, totalComplexity: 0, cognitive: 0, fanIn: 0, fanOut: 0, transitive: 0, children: 0 });
const FUNC_KINDS = new Set(['function', 'method', 'component', 'hook', 'route', 'middleware', 'job']);
const CLASS_KINDS = new Set(['class', 'controller', 'service', 'repository', 'model', 'struct', 'trait', 'store']);

const FOLDER_PALETTE = ['#38bdf8', '#a78bfa', '#34d399', '#f472b6', '#fbbf24', '#22d3ee', '#fb7185', '#60a5fa', '#f59e0b', '#4ade80', '#c084fc', '#2dd4bf'];
/** Stable, distinct colour for domains derived from folder names (not in the built-in domain catalogue). */
function folderDomainColor(name: string): string {
  let h = 0;
  for (const ch of name) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  return FOLDER_PALETTE[h % FOLDER_PALETTE.length];
}

type Mount = ParsedFile['mounts'][number];
type RouteDecl = ParsedFile['routes'][number];
type PageRoute = ParsedFile['pageRoutes'][number];
type HttpCall = ParsedFile['httpCalls'][number];
type Navigation = ParsedFile['navigations'][number];

/** A resolved reference from a textual call/handler/tag to a symbol node. */
interface Ref { id: string; certainty: Certainty; confidence: number; evidence: string }

/** Last segment of a qualified name: App\Services\Mailer → Mailer, a.b.C → C. */
const shortName = (s: string) => s.split('\\').pop()!.split('.').pop()!;
/** Languages whose classes can extend each other. */
const languageFamily = (l = 'other'): string => (/^(typescript|javascript|vue|svelte)$/.test(l) ? 'js' : /^(java|kotlin)$/.test(l) ? 'jvm' : /^(php|blade)$/.test(l) ? 'php' : /^(c|cpp)$/.test(l) ? 'c' : /^(ruby|erb)$/.test(l) ? 'ruby' : l);
const normField = (s: string) => s.replace(/^_+/, '').toLowerCase();
const normType = (s: string) => (/^I[A-Z]/.test(s) ? s.slice(1) : s).toLowerCase();

// ===================================================================== symbol resolution

/** Indexes every declared symbol and resolves textual references (calls, handlers, tags) to symbol ids. */
class SymbolResolver {
  private readonly symIndex = new Map<string, Map<string, SymbolInfo>>();
  private readonly topByName = new Map<string, Map<string, SymbolInfo>>();
  private readonly located = new Map<string, Located>();
  private readonly types: TypeResolver;
  /** interface name → implementing class names */
  readonly implementers = new Map<string, string[]>();

  constructor(private readonly files: ParsedFile[], private readonly byPath: Map<string, ParsedFile>, private readonly resolved: ResolveResult) {
    for (const f of files) {
      const all = new Map<string, SymbolInfo>();
      const top = new Map<string, SymbolInfo>();
      for (const s of f.symbols) {
        all.set(s.qname, s);
        this.located.set(symId(f.path, s.qname), { file: f.path, sym: s });
        if (!s.parent && !top.has(s.name)) top.set(s.name, s);
        for (const i of (s.implements ?? []).map(shortName)) this.implementers.set(i, [...(this.implementers.get(i) ?? []), s.name]);
      }
      this.symIndex.set(f.path, all);
      this.topByName.set(f.path, top);
    }
    this.types = new TypeResolver(files, byPath, this);
  }

  isDeclared(cls: string): boolean { return this.resolved.declaredByName.has(cls); }
  byId(id: string): Located | undefined { return this.located.get(id); }
  idOf(at: Located): string { return symId(at.file, at.sym.qname); }

  has(file: string, qname: string): boolean { return !!this.symIndex.get(file)?.get(qname); }
  symbol(file: string, qname: string): SymbolInfo | undefined { return this.symIndex.get(file)?.get(qname); }
  topLevel(file: string, name: string): SymbolInfo | undefined { return this.topByName.get(file)?.get(name); }
  bindings(file: string, local: string): Binding[] { return this.resolved.bindings.get(file)?.get(local) ?? []; }
  defaultExport(file: string): string | undefined { return this.byPath.get(file)?.meta.defaultExport as string | undefined; }

  /** Symbol `name` declared in `file` (qualified or top-level). */
  local(file: string, name: string): string | null {
    const s = this.symbol(file, name) ?? this.topLevel(file, name);
    return s ? symId(file, s.qname) : null;
  }

  memberOf(file: string, base: string, member: string): string | null {
    return this.has(file, `${base}.${member}`) ? symId(file, `${base}.${member}`) : null;
  }

  /** Follows re-exports and barrel files to the symbol an export name refers to. */
  lookupExport(file: string, name: string, depth = 0): string | null {
    const pf = this.byPath.get(file);
    if (!pf || depth > 4 || name === '*') return null;
    if (name === 'default') {
      const d = this.defaultExport(file);
      return d ? this.local(file, d) : this.followBindings(file, 'default', depth);
    }
    const found = this.local(file, name) ?? this.followBindings(file, name, depth);
    if (found) return found;
    for (const e of pf.exports) {
      if (e.name !== '*' || !e.fromSpecifier) continue;
      const t = this.resolved.resolve(file, e.fromSpecifier);
      const r = t ? this.lookupExport(t, name, depth + 1) : null;
      if (r) return r;
    }
    return null;
  }

  private followBindings(file: string, name: string, depth: number): string | null {
    for (const x of this.bindings(file, name)) {
      const r = this.lookupExport(x.file, x.name, depth + 1);
      if (r) return r;
    }
    return null;
  }

  /** A base class or interface, by the name a declaration gives it. */
  baseOf(file: string, name: string): Ref | null {
    const short = shortName(name).replace(/<.*$/, '');
    const typed = TYPED_LANGUAGES.has(this.byPath.get(file)!.language);
    const t = typed ? this.types.target(file, undefined, name) : undefined;
    if (t === 'external') return null;
    const found = t ? { ...t, evidence: t.why } : typed ? null : this.resolve(file, undefined, short);
    if (found || name.includes('.') && typed) return found;
    const id = this.classByName(short, file);
    return id ? { id, certainty: 'inferred', confidence: 0.75, evidence: `${short} (by name)` } : null;
  }

  /** File that declares class `cls`; with several candidates, the one closest to `near`, in a language that can use it. */
  classFile(cls: string, near?: string): string | undefined {
    const from = near && languageFamily(this.byPath.get(near)?.language);
    const c = this.resolved.declaredByName.get(cls)?.filter((f) => !from || languageFamily(this.byPath.get(f)?.language) === from);
    if (!c?.length) return undefined;
    if (c.length === 1 || !near) return c[0];
    return [...c].sort((a, b) => commonPrefix(b, near) - commonPrefix(a, near))[0];
  }

  /** `Class.member` located through the class's declaring file. */
  classMember(cls: string, member: string, near: string): string | null {
    const cf = this.classFile(cls, near);
    return cf && this.has(cf, `${cls}.${member}`) ? symId(cf, `${cls}.${member}`) : null;
  }

  /** `ClassName` itself, located by name. */
  classByName(cls: string, near: string): string | null {
    const cf = this.classFile(cls, near);
    return cf && this.has(cf, cls) ? symId(cf, cls) : null;
  }

  /** `this.prop.method()` where `prop` is a constructor/field-injected collaborator. */
  viaInjection(file: string, ctx: SymbolInfo | undefined, prop: string, method: string): { id: string; ev: string } | null {
    if (!ctx?.parent) return null;
    const types = this.symbol(file, ctx.parent)?.injects ?? [];
    const field = normField(prop);
    const t = types.find((x) => normType(shortName(x)) === field)
      ?? types.find((x) => { const s = normType(shortName(x)); return field.includes(s) || (field.length >= 4 && s.includes(field)); });
    if (!t) return null;
    const short = shortName(t);
    const candidates = [short, ...(this.implementers.get(short) ?? [])].reverse();
    for (const c of candidates) {
      const cf = this.resolved.fqcn.get(t) ?? this.classFile(c, file);
      if (cf && this.has(cf, `${c}.${method}`)) return { id: symId(cf, `${c}.${method}`), ev: `dependency injection: ${ctx.parent}.${prop} : ${short}` };
    }
    return null;
  }

  /** Resolves a textual reference (call/handler/tag) to a symbol id. */
  resolve(file: string, ctx: SymbolInfo | undefined, raw: string): Ref | null {
    return TYPED_LANGUAGES.has(this.byPath.get(file)!.language) ? this.resolveTyped(file, ctx, raw) : this.resolveByName(file, ctx, raw);
  }

  /** Languages with a full syntax tree: by type, and by name only where the type is unknown. */
  private resolveTyped(file: string, ctx: SymbolInfo | undefined, raw: string): Ref | null {
    const [, chain, args] = raw.match(/^(.*?)(?:\/(\d+))?$/s)!;
    const name = plainName(chain);
    const t = this.types.target(file, ctx, chain, args ? +args : undefined);
    if (t === 'external') return null;
    if (t) return { id: t.id, certainty: t.certainty, confidence: t.confidence, evidence: `${name} (${t.why})` };
    if (!/^\w+(\.\w+){1,2}$/.test(name)) return null;
    const guess = this.resolveByName(file, ctx, name);
    // a variable of unknown type may share its name with an import, which proves nothing
    return guess?.certainty === 'confirmed' && this.types.isVariable(file, ctx, chain.split('.')[0]) ? null : guess;
  }

  private resolveByName(file: string, ctx: SymbolInfo | undefined, raw: string): Ref | null {
    const ref = raw.replace(/\(\)$/, '').replace(/^new\s+/, '').replace(/^await\s+/, '');
    if (!ref || ref.length > 120) return null;
    let parts = ref.split('.');
    const isSelf = (parts[0] === 'this' || parts[0] === 'self' || parts[0] === ctx?.parent) && ctx?.parent && parts.length >= 2;
    if (isSelf) {
      if (parts.length === 2) return this.resolveOwnMember(file, ctx!, parts[1], raw);
      const di = this.viaInjection(file, ctx, parts[1], parts[2]);
      if (di) return { id: di.id, certainty: 'inferred', confidence: 0.85, evidence: di.ev };
      parts = parts.slice(1);
    }
    return parts.length === 1 ? this.resolveName(file, ctx, parts[0], raw) : this.resolveMember(file, ctx, parts[0], parts[1], raw);
  }

  /** `this.method()`: same class, then inherited from a base class. */
  private resolveOwnMember(file: string, ctx: SymbolInfo, member: string, raw: string): Ref | null {
    const id = this.memberOf(file, ctx.parent!, member);
    if (id) return { id, certainty: 'confirmed', confidence: 0.95, evidence: `${raw} (same class)` };
    for (const base of this.symbol(file, ctx.parent!)?.extends ?? []) {
      const short = shortName(base);
      const bf = this.classFile(short, file);
      if (bf && this.has(bf, `${short}.${member}`)) return { id: symId(bf, `${short}.${member}`), certainty: 'inferred', confidence: 0.8, evidence: `${raw} (inherited from ${short})` };
    }
    return null;
  }

  /** `name()`: same file, then imports, then (Go) the same package. */
  private resolveName(file: string, ctx: SymbolInfo | undefined, n: string, raw: string): Ref | null {
    const local = this.symbol(file, n) ?? this.topLevel(file, n);
    if (local && local !== ctx) return { id: symId(file, local.qname), certainty: 'confirmed', confidence: 0.95, evidence: `${raw} (same file)` };
    for (const b of this.bindings(file, n)) {
      const id = this.lookupExport(b.file, b.name === '*' ? n : b.name) ?? (b.name === '*' ? this.local(b.file, n) : null);
      if (id) return { id, certainty: b.guess ? 'inferred' : 'confirmed', confidence: b.guess ? 0.8 : 1, evidence: `${raw} imported from ${b.file}` };
    }
    if (this.byPath.get(file)!.language === 'go') return this.sameGoPackage(file, n, raw);
    return null;
  }

  private sameGoPackage(file: string, n: string, raw: string): Ref | null {
    const dir = path.posix.dirname(file);
    for (const g of this.files) {
      if (g.language !== 'go' || g.path === file || path.posix.dirname(g.path) !== dir) continue;
      const s = this.topLevel(g.path, n);
      if (s) return { id: symId(g.path, s.qname), certainty: 'confirmed', confidence: 0.95, evidence: `${raw} (same Go package)` };
    }
    return null;
  }

  /** `a.b()`: same file, imported module/class, `new` instance, injected field, then class by name. */
  private resolveMember(file: string, ctx: SymbolInfo | undefined, a: string, b: string, raw: string): Ref | null {
    const local = this.memberOf(file, a, b);
    if (local) return { id: local, certainty: 'confirmed', confidence: 0.95, evidence: `${raw} (same file)` };
    for (const bd of this.bindings(file, a)) {
      const id = this.importedMember(bd, b);
      if (id) return { id, certainty: bd.guess ? 'inferred' : 'confirmed', confidence: bd.guess ? 0.8 : 0.95, evidence: `${raw} via import of ${a} from ${bd.file}` };
    }
    const inst = this.viaInstance(file, ctx, a, b, raw);
    if (inst) return inst;
    const di = this.viaInjection(file, ctx, a, b);
    if (di) return { id: di.id, certainty: 'inferred', confidence: 0.8, evidence: di.ev };
    // static class reference (PHP User::find, Java Util.x) by declared class name
    const byName = /^[A-Z]/.test(a) ? this.classMember(a, b, file) : null;
    return byName ? { id: byName, certainty: 'inferred', confidence: 0.75, evidence: `${raw} (class ${a} by name)` } : null;
  }

  /** Member `b` of what binding `bd` imports: a namespace, a default export or a named class/object. */
  private importedMember(bd: Binding, b: string): string | null {
    let id: string | null = null;
    if (bd.name === '*') id = this.local(bd.file, b) ?? this.lookupExport(bd.file, b);
    const target = bd.name === 'default' ? this.defaultExport(bd.file) : bd.name;
    if (!id && target) id = this.memberOf(bd.file, target, b);
    if (!id && bd.name !== '*') id = this.local(bd.file, b);
    return id;
  }

  /** Instance created with `new` (const svc = new Service(); this.repo = new Repo()). */
  private viaInstance(file: string, ctx: SymbolInfo | undefined, a: string, b: string, raw: string): Ref | null {
    const inst = this.byPath.get(file)!.meta.instances as Record<string, string> | undefined;
    const instCls = inst ? (ctx?.parent && inst[`${ctx.parent}.${a}`]) || inst[a] : undefined;
    if (!instCls) return null;
    const cls = instCls.split('.').pop()!;
    const bindings = this.bindings(file, cls);
    const fromImport = () => bindings.map((bd) => {
      const t = bd.name === 'default' ? this.defaultExport(bd.file) ?? cls : bd.name === '*' ? cls : bd.name;
      return this.memberOf(bd.file, t, b);
    }).find(Boolean);
    const own = this.memberOf(file, cls, b), id = own ?? fromImport() ?? this.classMember(cls, b, file);
    const guess = !own && bindings.some((bd) => bd.guess);
    return id ? { id, certainty: guess ? 'inferred' : 'confirmed', confidence: guess ? 0.75 : 0.9, evidence: `${raw} (${a} is an instance of ${cls})` } : null;
  }
}

// ===================================================================== edges

class EdgeSink {
  readonly edges = new Map<string, GraphEdge>();
  constructor(private readonly nodes: Map<string, GraphNode>) {}

  /** Adds an edge between existing nodes; repeated edges are counted and upgraded to confirmed when possible. */
  add(source: string, target: string, type: EdgeType, certainty: Certainty, confidence: number, evidence: string, line?: number): void {
    if (!source || !target || source === target || !this.nodes.has(source) || !this.nodes.has(target)) return;
    const id = `${type}:${source}->${target}`;
    const e = this.edges.get(id);
    if (!e) {
      this.edges.set(id, { id, source, target, type, certainty, confidence: Math.round(confidence * 100) / 100, evidence: evidence.slice(0, 300), count: 1, line });
      return;
    }
    e.count++;
    if (certainty === 'confirmed' && e.certainty === 'inferred') { e.certainty = 'confirmed'; e.confidence = Math.max(e.confidence, confidence); e.evidence = evidence; }
  }

  addRef(source: string, r: Ref | null, type: EdgeType, evidence = r?.evidence): void {
    if (r && r.id !== source) this.add(source, r.id, type, r.certainty, r.confidence, evidence!);
  }
}

// ===================================================================== shared state

interface Build {
  project: ProjectInfo;
  files: ParsedFile[];
  byPath: Map<string, ParsedFile>;
  classes: Map<string, FileClass>;
  resolved: ResolveResult;
  R: SymbolResolver;
  nodes: Map<string, GraphNode>;
  resolveView: (name: string) => string | undefined;
  symbolOf: (file: string, qname?: string) => string;
}

/** Builds the whole graph, adding the nodes first and then one kind of link after another. */
export function buildGraph(project: ProjectInfo, files: ParsedFile[], classes: Map<string, FileClass>, resolved: ResolveResult): BuildContext {
  const byPath = new Map(files.map((f) => [f.path, f]));
  const R = new SymbolResolver(files, byPath, resolved);
  const b: Build = {
    project, files, byPath, classes, resolved, R, nodes: new Map(),
    resolveView: makeViewResolver(files),
    symbolOf: (file, qname) => (qname && R.has(file, qname) ? symId(file, qname) : fileId(file)),
  };

  const mounts = collectMounts(b);
  const routes = collectRoutes(b, mounts);
  const pages = collectPages(b, routes);
  promotePages(classes, new Map(pages.map((p) => [p.file, p.route])));

  addStructureNodes(b);
  addSymbolNodes(b);
  addRouteNodes(b, routes);
  const models = addModelNodes(b);
  addExternalNodes(b);
  const databaseIds = addDatabaseNodes(b, models.count);

  const sink = new EdgeSink(b.nodes);
  addDependencyEdges(b, sink, mounts.edges);
  for (const f of files) addFileEdges(b, sink, f, models, databaseIds);
  addRouteEdges(sink, routes);
  const routeByName = new Map(routes.filter((r) => r.name).map((r) => [r.name!, r]));
  addHttpEdges(b, sink, routes, routeByName);
  addNavigationEdges(b, sink, pages, routeByName);
  addEventEdges(b, sink);
  addTestEdges(b, sink);

  return { byPath, classes, nodes: b.nodes, edges: sink.edges, routes, pages, modelIds: models.ids, databaseIds, symbolOf: b.symbolOf };
}

// ===================================================================== routes & mounts

interface Mounts {
  into: Map<string, { from: string; prefix: string; evidence: string }>;
  sameFilePrefix: Map<string, string>;
  edges: { from: string; to: string; ev: string }[];
  /** Function that registers routes (Go) → where it is called, with the path prefix it is given. */
  functions: Map<string, { caller: string; prefix: string; evidence: string }[]>;
}

function collectMounts(b: Build): Mounts {
  const m: Mounts = { into: new Map(), sameFilePrefix: new Map(), edges: [], functions: new Map() };
  for (const f of b.files) {
    for (const mt of f.mounts) {
      if (!mt.target) continue;
      if (mt.scope !== undefined) { functionMount(b, f, mt, m); continue; }
      const target = mountTarget(b, f, mt, m.sameFilePrefix);
      if (!target || target === f.path) continue;
      if (!m.into.has(target)) m.into.set(target, { from: f.path, prefix: mt.prefix, evidence: `${mt.router ?? 'app'}.use('${mt.prefix}', ${mt.target.slice(0, 40)})` });
      m.edges.push({ from: f.path, to: target, ev: `mounted at "${mt.prefix || '/'}" (${mt.framework}, line ${mt.line})` });
    }
  }
  return m;
}

/** Go: `articles.Register(v1.Group("/articles"))`. What tests mount does not change the routes of the application. */
function functionMount(b: Build, f: ParsedFile, mt: Mount, m: Mounts): void {
  const ref = b.R.resolve(f.path, b.R.symbol(f.path, mt.scope!), mt.target);
  const at = ref && b.R.byId(ref.id);
  if (!at || (f.isTest && !b.byPath.get(at.file)!.isTest)) return;
  const evidence = `${plainName(mt.target)} called in ${f.path}:${mt.line}`;
  m.functions.set(ref.id, [...(m.functions.get(ref.id) ?? []), { caller: symId(f.path, mt.scope!), prefix: mt.prefix, evidence }]);
  if (at.file !== f.path) m.edges.push({ from: f.path, to: at.file, ev: `mounted at "${mt.prefix || '/'}" (${mt.framework}, line ${mt.line})` });
}

const MAX_MOUNTS = 8;

/** Every prefix that the routes registered by a function can have. */
function functionPrefixes(m: Mounts, id: string, depth = 0): { prefix: string; evidence: string }[] {
  const calls = depth > 5 ? [] : m.functions.get(id) ?? [];
  const all = calls.flatMap((c) => functionPrefixes(m, c.caller, depth + 1).map((p) => ({ prefix: joinRoute(p.prefix, c.prefix), evidence: c.evidence })));
  const distinct = [...new Map(all.map((p) => [p.prefix, p])).values()].slice(0, MAX_MOUNTS);
  return distinct.length ? distinct : [{ prefix: '', evidence: '' }];
}

/** File a router mount points at; routers mounted within the same file record a local prefix instead. */
function mountTarget(b: Build, f: ParsedFile, mt: Mount, sameFilePrefix: Map<string, string>): string | undefined {
  const req = mt.target!.match(/require\(\s*['"]([^'"]+)['"]\s*\)/);
  if (req) return b.resolved.resolve(f.path, req[1]);
  if (mt.framework === 'django') return b.resolved.pyModule(f.path, mt.target!);
  const seg = mt.target!.split(/[.(]/)[0].trim();
  if (f.routes.some((r) => r.router === seg) && mt.router !== seg) {
    sameFilePrefix.set(`${f.path}|${seg}`, mt.prefix);
    return undefined;
  }
  return b.R.bindings(f.path, seg)[0]?.file;
}

function prefixOf(m: Mounts, file: string, depth = 0): string {
  const mt = m.into.get(file);
  if (!mt || depth > 8) return '';
  return joinRoute(prefixOf(m, mt.from, depth + 1), mt.prefix);
}

function collectRoutes(b: Build, mounts: Mounts): RouteInfo[] {
  const routes: RouteInfo[] = [];
  for (const f of b.files) {
    const prefix = prefixOf(mounts, f.path);
    for (const r of f.routes) {
      if (!r.scope) { routes.push(routeInfo(b, f, r, prefix, mounts.into.get(f.path)?.evidence, mounts)); continue; }
      for (const p of functionPrefixes(mounts, symId(f.path, r.scope))) routes.push(routeInfo(b, f, r, p.prefix, p.evidence, mounts));
    }
  }
  return routes;
}

function routeInfo(b: Build, f: ParsedFile, r: RouteDecl, prefix: string, prefixEvidence: string | undefined, mounts: Mounts): RouteInfo {
  const local = r.router ? mounts.sameFilePrefix.get(`${f.path}|${r.router}`) ?? '' : '';
  const full = joinRoute(prefix, local, r.path === '/' && (prefix || local) ? '' : r.path);
  const h = (r.wrapped && wrappedHandler(b, f, r)) || handlerOf(b, f, r.handler, r.symbol, r.scope);
  const synthetic = r.symbol?.startsWith('route:') ? symId(f.path, r.symbol) : undefined;
  return {
    id: synthetic ?? `route:${f.path}#${r.method} ${full}@${r.line}`, method: r.method, path: full, file: f.path, line: r.line, framework: r.framework,
    handler: r.handler && plainName(h.name ?? r.handler), handlerId: synthetic ? undefined : h.id, middleware: r.middleware, guards: guardsOf(b, f, r.middleware),
    name: r.name, confidence: r.confidence * (h.certainty === 'confirmed' ? 1 : 0.85),
    evidence: r.evidence + (prefix ? ` + mount prefix "${prefix}" (${prefixEvidence})` : ''),
  };
}

interface Handler { id?: string; certainty: Certainty; name?: string }

/** `audit(h.List)`: the function passed in handles the route, whatever the one around it does. */
function wrappedHandler(b: Build, f: ParsedFile, r: RouteDecl): Handler | null {
  for (const name of r.wrapped!) {
    const ref = b.R.resolve(f.path, r.scope ? b.R.symbol(f.path, r.scope) : undefined, name);
    if (ref && /^(function|method)$/.test(b.R.byId(ref.id)?.sym.kind ?? '')) return { id: ref.id, certainty: ref.certainty, name };
  }
  return null;
}

function handlerOf(b: Build, f: ParsedFile, h: string | undefined, routeSym?: string, scope?: string): Handler {
  if (routeSym && b.R.has(f.path, routeSym)) return { id: symId(f.path, routeSym), certainty: 'confirmed' };
  if (!h || h === '<inline>' || h === '<closure>' || h.startsWith('view:')) return { certainty: 'confirmed' };
  const classAction = h.match(/^([\w\\]+)@(\w+)$/) ?? h.match(/^([\w:]+)#(\w+)$/);
  if (classAction) return classActionHandler(b, f, classAction[1], classAction[2]);
  const r = b.R.resolve(f.path, scope ? b.R.symbol(f.path, scope) : undefined, h);
  if (r) return { id: r.id, certainty: r.certainty };
  if (f.language === 'go') {
    const go = goHandler(b, f, h);
    if (go) return go;
  }
  // Class-based (DRF ViewSet) / unique class name
  if (/^[A-Z]\w+$/.test(h)) {
    const cf = b.R.classFile(h, f.path);
    if (cf) return { id: symId(cf, h), certainty: 'inferred' };
  }
  return { certainty: 'inferred' };
}

/** Laravel `Controller@method` / Rails `controller#action`. */
function classActionHandler(b: Build, f: ParsedFile, cls: string, method: string): Handler {
  const short = cls.split(/\\|::/).pop()!;
  const cf = b.resolved.fqcn.get(cls) ?? b.R.classFile(short, f.path);
  if (cf && b.R.has(cf, `${short}.${method}`)) return { id: symId(cf, `${short}.${method}`), certainty: 'confirmed' };
  if (cf && b.R.has(cf, short)) return { id: symId(cf, short), certainty: 'inferred' };
  return { certainty: 'inferred' };
}

/** Go: `h.ListUsers` with `h` of unknown type → the method ListUsers, if only one type has it. */
function goHandler(b: Build, f: ParsedFile, h: string): Handler | null {
  const parts = h.split('.');
  const last = parts[parts.length - 1];
  if (parts[0] in (f.meta.goAliases as Record<string, string> ?? {})) return null; // such as pprof.Trace, from an imported package
  const found = b.files.filter((g) => g.language === 'go' && (f.isTest || !g.isTest)).flatMap((g) => g.symbols.filter((x) => x.name === last && x.parent).map((s) => symId(g.path, s.qname)));
  return found.length === 1 ? { id: found[0], certainty: 'inferred' } : null;
}

/** What a JavaScript file imports from packages: code of the project that has a similar name is not behind it. */
function packageNames(b: Build, f: ParsedFile): Set<string> {
  if (!/^(javascript|typescript)$/.test(f.language)) return new Set();
  return new Set(f.imports.filter((i) => !i.specifier.startsWith('.') && !b.resolved.resolve(f.path, i.specifier)).flatMap((i) => Object.keys(i.locals)));
}

/** Confirmed when the route file imports or declares the middleware; inferred when only the name fits. */
function guardsOf(b: Build, f: ParsedFile, names: string[]): Guard[] {
  const found = new Map<string, Guard>(), packaged = packageNames(b, f);
  for (const n of names) {
    const clean = n.replace(/\(.*$/, '').replace(/^.*::class$/, '').trim();
    if (!clean) continue;
    const named = b.R.resolve(f.path, undefined, clean), alias = named || packaged.has(clean.split('.')[0]) ? null : middlewareByAlias(b, clean);
    const guard: Guard | null = named ? { ...named, names: [n], evidence: `route middleware ${named.evidence}` } : alias ? { id: alias, names: [n], certainty: 'inferred', confidence: 0.8, evidence: `route middleware "${clean}", matched by name` } : null;
    const same = guard && found.get(guard.id);
    if (same) same.names.push(n);
    else if (guard) found.set(guard.id, guard);
  }
  return [...found.values()];
}

/** Alias-based middleware (Laravel 'auth', Rails before_action): match middleware-role files by name. */
function middlewareByAlias(b: Build, clean: string): string | null {
  const key = clean.split(/[.:\\]/).pop()!.toLowerCase();
  for (const g of b.files) {
    if (b.classes.get(g.path)?.role !== 'middleware') continue;
    const s = g.symbols.find((x) => !x.parent && (x.name.toLowerCase() === key || x.name.toLowerCase().includes(key) && key.length > 3));
    if (s) return symId(g.path, s.qname);
  }
  return null;
}

// ===================================================================== views & pages

/** Resolves a view/template name (Blade dotted, Inertia, Rails ERB, Django templates) to a file; memoized. */
function makeViewResolver(files: ParsedFile[]): (name: string) => string | undefined {
  const cache = new Map<string, string | undefined>();
  const find = (name: string): string | undefined => {
    if (name.startsWith('inertia:')) {
      const re = new RegExp(`(^|/)Pages/${escapeRe(name.slice(8))}\\.(vue|jsx|tsx|svelte)$`);
      return files.find((g) => re.test(g.path))?.path;
    }
    const dotted = name.replace(/\./g, '/');
    const blade = files.find((g) => g.path.endsWith(`views/${dotted}.blade.php`) || g.path.endsWith(`views/${dotted}/index.blade.php`));
    if (blade) return blade.path;
    const suffixes = [`templates/${name}`, `views/${name}.html.erb`, `views/${name}.erb`, `/${name}`];
    return files.find((g) => g.language !== 'python' && suffixes.some((s) => g.path.endsWith(s)))?.path;
  };
  return (name) => {
    if (!cache.has(name)) cache.set(name, find(name));
    return cache.get(name);
  };
}

/** Pages in discovery order, unique per route + file, limited to scanned files. */
class PageSet {
  readonly list: PageInfo[] = [];
  private readonly seen = new Set<string>();
  constructor(private readonly byPath: Map<string, ParsedFile>) {}
  add(route: string, file: string, framework: string, evidence: string, componentId?: string): void {
    const k = `${route}|${file}`;
    if (this.seen.has(k) || !this.byPath.has(file)) return;
    this.seen.add(k);
    this.list.push({ route: route || '/', file, nodeId: fileId(file), componentId, framework, evidence });
  }
}

function collectPages(b: Build, routes: RouteInfo[]): PageInfo[] {
  const pages = new PageSet(b.byPath);
  addFileSystemPages(b, pages);
  addRouterConfigPages(b, pages);
  addRenderedViewPages(b, pages, routes);
  return pages.list;
}

/** File-system routing (Next.js, Nuxt, SvelteKit…). */
function addFileSystemPages(b: Build, pages: PageSet): void {
  for (const [p, c] of b.classes) if (c.pagePath !== undefined && c.role === 'page') pages.add(c.pagePath, p, 'file-system routing', c.evidence[0] ?? 'framework page');
}

/** Client-side router configuration (React Router, Vue Router, Angular, go_router…). */
function addRouterConfigPages(b: Build, pages: PageSet): void {
  for (const f of b.files) {
    for (const pr of f.pageRoutes) {
      if (!pr.component && !pr.specifier) continue;
      const t = pageRouteTarget(b, f, pr);
      if (t) pages.add(pr.path, t.file, pr.framework, `${pr.framework} route "${pr.path}" → ${pr.component || pr.specifier} (${f.path}:${pr.line})`, t.componentId);
    }
  }
}

/** Server-rendered views reached from GET routes (Route::view, handlers that render templates). */
function addRenderedViewPages(b: Build, pages: PageSet, routes: RouteInfo[]): void {
  const viewsBySymbol = viewsByRenderingSymbol(b);
  for (const r of routes) {
    if (r.method !== 'GET' && r.method !== 'ANY') continue;
    if (r.handler?.startsWith('view:')) {
      const vf = b.resolveView(r.handler.slice(5));
      if (vf) pages.add(r.path, vf, r.framework, `Route::view("${r.path}")`);
      continue;
    }
    for (const vf of (r.handlerId ? viewsBySymbol.get(r.handlerId) : undefined) ?? []) pages.add(r.path, vf, r.framework, `GET ${r.path} → ${r.handler} renders ${vf}`);
  }
}

/** Component file (and symbol) a client-side route entry points at. */
function pageRouteTarget(b: Build, f: ParsedFile, pr: PageRoute): { file: string; componentId?: string } | null {
  const bd = b.R.bindings(f.path, pr.component.split('.')[0])[0];
  if (bd) return { file: bd.file, componentId: b.R.lookupExport(bd.file, bd.name) ?? undefined };
  const spec = pr.specifier ? b.resolved.resolve(f.path, pr.specifier) : undefined;
  if (spec) return { file: spec };
  if (!pr.component) return null;
  const local = b.R.local(f.path, pr.component);
  if (local) return { file: f.path, componentId: local };
  const cf = b.R.classFile(pr.component, f.path);
  return cf ? { file: cf, componentId: b.R.local(cf, pr.component) ?? undefined } : null;
}

function viewsByRenderingSymbol(b: Build): Map<string, string[]> {
  const out = new Map<string, string[]>();
  for (const f of b.files) {
    for (const v of f.views) {
      const vf = b.resolveView(v.name);
      if (!vf) continue;
      const key = v.symbol ? symId(f.path, v.symbol) : fileId(f.path);
      out.set(key, [...(out.get(key) ?? []), vf]);
    }
  }
  return out;
}

/** The names an import statement brings in, as `{a, b as c, default as d, * as ns}`. A cut list ends in "…". */
function importedNames(locals: Record<string, string>): string {
  const names = Object.entries(locals).map(([local, imported]) => (imported === local ? local : `${imported} as ${local}`));
  if (!names.length) return '';
  return ` {${names.slice(0, 60).join(', ')}${names.length > 60 ? ', …' : ''}}`;
}

// ===================================================================== nodes

function addStructureNodes(b: Build): void {
  const { nodes, project } = b;
  nodes.set('project', { id: 'project', kind: 'project', name: project.name, type: 'project', description: project.description, metrics: ZERO(), meta: { version: project.version } });
  const moduleRoles = new Map<string, Map<string, number>>();
  for (const f of b.files) {
    const c = b.classes.get(f.path)!;
    const mId = ensureModule(nodes, c, f.path);
    const rc = moduleRoles.get(mId) ?? new Map<string, number>();
    rc.set(c.role, (rc.get(c.role) ?? 0) + 1);
    moduleRoles.set(mId, rc);
    nodes.set(fileId(f.path), fileNode(f, c, mId));
  }
  // a module's type is its dominant file role
  for (const [mId, rc] of moduleRoles) {
    const n = nodes.get(mId)!;
    const top = [...rc.entries()].sort((x, y) => y[1] - x[1])[0];
    n.type = top ? top[0] : 'module';
    n.description = [...rc.entries()].map(([r, c]) => `${c} ${r}`).join(', ');
  }
}

function ensureDomain(nodes: Map<string, GraphNode>, d: string): string {
  const id = `domain:${d}`;
  if (!nodes.has(id)) {
    const known = DOMAINS[d];
    nodes.set(id, { id, kind: 'domain', name: d, type: d, parent: 'project', description: known?.description ?? d, metrics: ZERO(), meta: { color: known?.color ?? folderDomainColor(d), layer: known?.layer ?? 3, icon: known?.icon ?? '◉' } });
  }
  return id;
}

function ensureModule(nodes: Map<string, GraphNode>, c: FileClass, file: string): string {
  const dId = ensureDomain(nodes, c.domain);
  const dir = path.posix.dirname(file) === '.' ? '' : path.posix.dirname(file);
  const mId = `module:${c.domain}:${dir}`;
  if (!nodes.has(mId)) {
    const segs = dir.split('/').filter(Boolean);
    nodes.set(mId, { id: mId, kind: 'module', name: segs.slice(-2).join('/') || '(root)', type: 'module', parent: dId, path: dir || '.', domain: c.domain, workspace: c.workspace, metrics: ZERO() });
  }
  return mId;
}

function fileMetrics(f: ParsedFile): NodeMetrics {
  const fns = f.symbols.filter((s) => FUNC_KINDS.has(s.kind));
  return {
    ...ZERO(), loc: f.loc, sloc: f.sloc, size: f.size, files: 1,
    functions: fns.length, classes: f.symbols.filter((s) => CLASS_KINDS.has(s.kind)).length,
    complexity: fns.reduce((a, s) => Math.max(a, s.complexity), 0),
    totalComplexity: fns.reduce((a, s) => a + s.complexity, 0),
    cognitive: f.symbols.reduce((a, s) => Math.max(a, s.cognitive), 0), exports: f.exports.length, imports: f.imports.length,
  };
}

function fileNode(f: ParsedFile, c: FileClass, mId: string): GraphNode {
  return {
    id: fileId(f.path), kind: 'file', name: path.posix.basename(f.path), type: c.role, parent: mId, path: f.path, domain: c.domain, workspace: c.workspace,
    language: f.language, description: c.evidence.join('; '), metrics: fileMetrics(f), tags: c.tags.length ? c.tags : undefined,
    meta: compact({
      doc: f.doc, side: c.side, roleConfidence: c.confidence, isEntry: c.isEntry || undefined, pagePath: c.pagePath, flags: f.flags.length ? f.flags : undefined,
      parseErrors: f.parseErrors.length ? f.parseErrors : undefined, isTest: f.isTest || undefined,
      exports: f.exports.slice(0, 60).map((e) => `${e.name}${e.kind !== 'named' ? ` (${e.kind})` : ''}`),
      imports: f.imports.slice(0, 200).map((i) => `${i.specifier}${importedNames(i.locals)}`),
      namespace: f.namespace ?? f.packageName,
    }),
  };
}

function addSymbolNodes(b: Build): void {
  for (const f of b.files) {
    const c = b.classes.get(f.path)!;
    for (const s of f.symbols) {
      const id = symId(f.path, s.qname);
      const parent = s.parent && b.R.has(f.path, s.parent) ? symId(f.path, s.parent) : fileId(f.path);
      b.nodes.set(id, {
        id, kind: 'symbol', name: s.name, type: s.kind, parent, path: f.path, line: s.line, endLine: s.endLine, domain: c.domain, workspace: c.workspace,
        language: f.language, signature: s.signature, description: s.doc,
        metrics: { ...ZERO(), loc: s.loc, sloc: s.loc, functions: FUNC_KINDS.has(s.kind) ? 1 : 0, classes: CLASS_KINDS.has(s.kind) ? 1 : 0, complexity: s.complexity, totalComplexity: s.complexity, cognitive: s.cognitive },
        meta: compact({ exported: s.exported || undefined, async: s.async || undefined, params: s.params || undefined, decorators: s.decorators.length ? s.decorators : undefined, extends: s.extends?.length ? s.extends : undefined, implements: s.implements?.length ? s.implements : undefined, injects: s.injects?.length ? s.injects : undefined }),
      });
    }
  }
}

function addRouteNodes(b: Build, routes: RouteInfo[]): void {
  for (const r of routes) {
    const meta = compact({ method: r.method, path: r.path, framework: r.framework, handler: r.handler, middleware: r.middleware.length ? r.middleware : undefined, name: r.name, evidence: r.evidence, confidence: r.confidence });
    const existing = b.nodes.get(r.id);
    if (existing) {
      // route declared as a synthetic symbol by the parser: decorate it
      existing.type = 'route';
      existing.name = `${r.method} ${r.path}`;
      existing.meta = { ...(existing.meta ?? {}), ...meta };
      continue;
    }
    const c = b.classes.get(r.file)!;
    b.nodes.set(r.id, { id: r.id, kind: 'symbol', name: `${r.method} ${r.path}`, type: 'route', parent: fileId(r.file), path: r.file, line: r.line, endLine: r.line, domain: c.domain, workspace: c.workspace, language: b.byPath.get(r.file)!.language, signature: `${r.method} ${r.path}`, metrics: ZERO(), meta });
  }
}

/** Data models with lookup by class name, table name and naive plurals. */
class ModelIndex {
  /** lowercase name / plural / table (and `table:<name>`) → node id */
  readonly ids = new Map<string, string>();
  private readonly list: { id: string; name: string; table?: string; file: string }[] = [];
  constructor(private readonly R: SymbolResolver) {}

  get count(): number { return this.list.length; }

  add(id: string, name: string, table: string | undefined, file: string): void {
    this.list.push({ id, name, table, file });
    for (const k of [name, table, name + 's', name.replace(/y$/, 'ies')]) if (k && !this.ids.has(k.toLowerCase())) this.ids.set(k.toLowerCase(), id);
    if (table) this.ids.set(`table:${table.toLowerCase()}`, id);
  }

  idOf(file: string, name: string): string | undefined {
    return this.list.find((x) => x.file === file && x.name === name)?.id;
  }

  find(raw: string, file?: string): { id: string; certainty: Certainty } | null {
    const name = raw.replace(/^table:/, '');
    if (file) {
      for (const bd of this.R.bindings(file, name)) {
        const hit = this.list.find((m) => m.file === bd.file && (m.name === name || m.name === bd.name));
        if (hit) return { id: hit.id, certainty: 'confirmed' };
      }
    }
    const exact = this.list.filter((m) => m.name === name);
    if (exact.length === 1) return { id: exact[0].id, certainty: 'confirmed' };
    const lower = name.toLowerCase();
    const id = this.ids.get(raw.toLowerCase()) ?? this.ids.get(lower) ?? this.ids.get(lower.replace(/s$/, '')) ?? this.ids.get(lower.replace(/ies$/, 'y'));
    return id ? { id, certainty: 'inferred' } : null;
  }
}

function addModelNodes(b: Build): ModelIndex {
  const idx = new ModelIndex(b.R);
  for (const f of b.files) {
    const c = b.classes.get(f.path)!;
    for (const m of f.models) {
      const meta = { orm: m.orm, table: m.table, fields: m.fields.slice(0, 40) };
      let id = b.R.local(f.path, m.name);
      const existing = id ? b.nodes.get(id) : undefined;
      if (existing?.kind === 'symbol') {
        existing.type = 'model';
        existing.meta = { ...(existing.meta ?? {}), ...meta };
      } else {
        id = `model:${f.path}#${m.name}`;
        b.nodes.set(id, { id, kind: 'symbol', name: m.name, type: 'model', parent: fileId(f.path), path: f.path, line: m.line, endLine: m.line, domain: c.domain, workspace: c.workspace, language: f.language, signature: `model ${m.name}${m.table ? ` (table ${m.table})` : ''}`, metrics: ZERO(), meta: compact(meta) });
      }
      idx.add(id!, m.name, m.table, f.path);
    }
  }
  return idx;
}

function addExternalNodes(b: Build): void {
  for (const [name, ex] of b.resolved.externals) {
    const id = `ext:${name}`;
    b.nodes.set(id, { id, kind: 'external', name, type: 'package', metrics: { ...ZERO(), fanIn: ex.files.size }, meta: { ecosystem: ex.ecosystem, files: ex.files.size } });
  }
}

/** Declared databases; when none is declared but models exist, one datastore implied by the ORM. */
function addDatabaseNodes(b: Build, modelCount: number): string[] {
  const ids: string[] = [];
  for (const db of b.project.databases.filter((d) => d.category === 'database')) {
    const id = `db:${db.name}`;
    if (b.nodes.has(id)) continue;
    b.nodes.set(id, { id, kind: 'external', name: db.name, type: 'database', description: db.evidence, metrics: ZERO(), meta: { evidence: db.evidence } });
    ids.push(id);
  }
  if (ids.length || !modelCount) return ids;
  const orm = b.project.databases.find((d) => d.category === 'orm');
  const name = orm ? `${orm.name} datastore` : 'Database';
  const id = `db:${name}`;
  b.nodes.set(id, { id, kind: 'external', name, type: 'database', description: orm ? `Persistence via ${orm.name} (engine not declared in manifests)` : 'Datastore implied by model declarations', metrics: ZERO(), meta: {} });
  return [id];
}

// ===================================================================== edge phases

function addDependencyEdges(b: Build, sink: EdgeSink, mountEdges: Mounts['edges']): void {
  for (const e of b.resolved.edges) sink.add(fileId(e.from), fileId(e.to), e.type, e.certainty, e.confidence, e.evidence, e.line);
  for (const m of mountEdges) sink.add(fileId(m.from), fileId(m.to), 'mounts', 'confirmed', 1, m.ev);
  for (const [name, ex] of b.resolved.externals) for (const f of ex.files) sink.add(fileId(f), `ext:${name}`, 'imports', 'confirmed', 1, `imports package ${name}`);
}

function addFileEdges(b: Build, sink: EdgeSink, f: ParsedFile, models: ModelIndex, databaseIds: string[]): void {
  for (const s of f.symbols) addSymbolEdges(b, sink, f, s);
  for (const u of f.modelUses) {
    const m = models.find(u.model, f.path);
    if (m) sink.add(b.symbolOf(f.path, u.symbol), m.id, 'uses-model', m.certainty, m.certainty === 'confirmed' ? 0.95 : 0.75, `${u.model}${u.op ? '.' + u.op : ''} (line ${u.line})`, u.line);
  }
  for (const m of f.models) {
    const from = models.idOf(f.path, m.name);
    if (!from) continue;
    for (const r of m.relations) {
      const t = models.find(r.target, f.path);
      if (t) sink.add(from, t.id, 'relation', t.certainty, 0.9, `${m.name} ${r.type} ${r.target.replace(/^table:/, '')}`);
    }
    if (databaseIds.length === 1) sink.add(from, databaseIds[0], 'references', 'inferred', 0.7, `${m.orm} model persisted in ${b.nodes.get(databaseIds[0])!.name}`);
  }
  for (const v of f.views) {
    const vf = b.resolveView(v.name);
    if (vf) sink.add(b.symbolOf(f.path, v.symbol), fileId(vf), 'renders-view', 'confirmed', 1, `renders view "${v.name}"`, v.line);
  }
}

/** Calls, renders, extends, implements and injects declared by one symbol (in that order). */
function addSymbolEdges(b: Build, sink: EdgeSink, f: ParsedFile, s: SymbolInfo): void {
  const sid = symId(f.path, s.qname);
  for (const c of s.calls) sink.addRef(sid, b.R.resolve(f.path, s, c), 'calls');
  for (const t of s.renders) addRenderEdge(b, sink, f, s, sid, t);
  for (const base of s.extends ?? []) {
    const short = shortName(base).replace(/<.*$/, '');
    const r = b.R.baseOf(f.path, base);
    if (r) sink.add(sid, r.id, 'extends', r.certainty, r.confidence, `extends ${short}`);
  }
  for (const iface of s.implements ?? []) {
    const short = shortName(iface).replace(/<.*$/, '');
    const r = TYPED_LANGUAGES.has(f.language) ? b.R.baseOf(f.path, iface) : b.R.resolve(f.path, undefined, short);
    if (r) sink.add(sid, r.id, 'implements', r.certainty, r.confidence, `implements ${short}`);
  }
  for (const inj of s.injects ?? []) addInjectEdge(b, sink, f, sid, inj);
}

function addRenderEdge(b: Build, sink: EdgeSink, f: ParsedFile, s: SymbolInfo, sid: string, t: string): void {
  if (f.language === 'blade') {
    const vf = b.resolveView(t);
    if (vf) sink.add(sid, fileId(vf), 'renders', 'confirmed', 1, `@include/@extends ${t}`);
    return;
  }
  let r = b.R.resolve(f.path, s, t);
  if (!r && f.language === 'dart' && /^[A-Z]/.test(t)) {
    // Flutter widgets are constructed by class name
    const id = b.R.classByName(t, f.path);
    if (id) r = { id, certainty: 'inferred', confidence: 0.8, evidence: `${t}() widget` };
  }
  sink.addRef(sid, r, 'renders', `renders <${t}>`);
}

function addInjectEdge(b: Build, sink: EdgeSink, f: ParsedFile, sid: string, inj: string): void {
  const short = shortName(inj);
  const cf = b.resolved.fqcn.get(inj) ?? b.R.bindings(f.path, short)[0]?.file ?? b.R.classFile(short, f.path);
  if (cf && b.R.has(cf, short)) {
    sink.add(sid, symId(cf, short), 'injects', 'confirmed', 0.95, `constructor/field injection of ${short}`);
    return;
  }
  // injected interface: link to its implementations
  for (const impl of b.R.implementers.get(short) ?? []) {
    const id = b.R.classByName(impl, f.path);
    if (id) sink.add(sid, id, 'injects', 'inferred', 0.75, `injects ${short} implemented by ${impl}`);
  }
}

function addRouteEdges(sink: EdgeSink, routes: RouteInfo[]): void {
  for (const r of routes) {
    if (r.handlerId) sink.add(r.id, r.handlerId, 'routes-to', 'confirmed', r.confidence, `${r.method} ${r.path} → ${r.handler}`);
    for (const m of r.guards) sink.add(r.id, m.id, 'uses-middleware', m.certainty, m.confidence, m.evidence);
  }
}

function addHttpEdges(b: Build, sink: EdgeSink, routes: RouteInfo[], routeByName: Map<string, RouteInfo>): void {
  for (const f of b.files) {
    for (const h of f.httpCalls) {
      const from = b.symbolOf(f.path, h.symbol);
      if (h.host) addExternalApiCall(b, sink, from, h);
      else if (h.url.startsWith('route:')) {
        const r = routeByName.get(h.url.slice(6));
        if (r) sink.add(from, r.id, 'http-call', 'inferred', 0.9, `form → route('${h.url.slice(6)}')`, h.line);
      } else addInternalApiCall(b, sink, f, from, h, routes);
    }
  }
}

function addExternalApiCall(b: Build, sink: EdgeSink, from: string, h: HttpCall): void {
  const id = `api:${h.host}`;
  if (!b.nodes.has(id)) b.nodes.set(id, { id, kind: 'external', name: h.host!, type: 'external-api', metrics: ZERO(), meta: { endpoints: [] } });
  const ep = b.nodes.get(id)!.meta!.endpoints as string[];
  const key = `${h.method} ${h.url}`;
  if (ep.length < 30 && !ep.includes(key)) ep.push(key);
  sink.add(from, id, 'http-call', 'confirmed', 0.95, `${h.client} ${h.method} https://${h.host}${h.url}`, h.line);
}

/** Client call to a relative URL: link to the best-matching routes, or to an "unmatched endpoint" node. */
function addInternalApiCall(b: Build, sink: EdgeSink, f: ParsedFile, from: string, h: HttpCall, routes: RouteInfo[]): void {
  const score = (r: RouteInfo) => matchScore(h.url, h.method, r);
  if (f.isTest && routes.some((r) => r.file === f.path && score(r) > 0)) return; // a test calling the router it set up itself
  const hits = bestMatches(routes.filter((r) => r.file !== f.path && !b.byPath.get(r.file)?.isTest), score);
  for (const r of hits.slice(0, 3)) sink.add(from, r.id, 'http-call', 'inferred', (h.dynamic ? 0.7 : 0.9) / hits.length ** 0.5, `${h.client} ${h.method} ${h.url} matches ${r.method} ${r.path}`, h.line);
  if (hits.length || f.isTest) return;
  // consumed endpoint whose implementation is not in the scanned code (external backend / proxy)
  const key = `${h.method} ${h.url.replace(/:param\b/g, ':id')}`;
  const id = `endpoint:${key}`;
  if (!b.nodes.has(id)) b.nodes.set(id, { id, kind: 'external', name: key, type: 'endpoint', description: 'API endpoint called by the client; no matching route implementation was found in the scanned code', metrics: ZERO(), meta: { method: h.method, url: h.url, unmatched: true } });
  sink.add(from, id, 'http-call', 'inferred', 0.5, `${h.client} ${h.method} ${h.url} (no matching route in scanned code)`, h.line);
}

/** All items sharing the highest positive score. */
function bestMatches<T>(items: T[], score: (x: T) => number): T[] {
  let best = 0;
  let hits: T[] = [];
  for (const x of items) {
    const sc = score(x);
    if (sc > best) { best = sc; hits = [x]; } else if (sc === best && sc > 0) hits.push(x);
  }
  return hits;
}

function addNavigationEdges(b: Build, sink: EdgeSink, pages: PageInfo[], routeByName: Map<string, RouteInfo>): void {
  for (const f of b.files) {
    for (const n of f.navigations) {
      const from = b.symbolOf(f.path, n.symbol);
      const targets = navigationTargets(n, pages, routeByName);
      if (targets === 'route') {
        sink.add(from, routeByName.get(n.routeName!)!.id, 'navigates', 'inferred', 0.8, `redirect to route '${n.routeName}'`, n.line);
        continue;
      }
      for (const p of targets.slice(0, 2)) if (p.file !== f.path) sink.add(from, p.nodeId, 'navigates', 'inferred', 0.85, `${n.kind} → ${n.to || n.routeName}`, n.line);
    }
  }
}

/** Pages a navigation reaches; `'route'` when it names a server route that renders no known page. */
function navigationTargets(n: Navigation, pages: PageInfo[], routeByName: Map<string, RouteInfo>): PageInfo[] | 'route' {
  if (n.routeName) {
    const r = routeByName.get(n.routeName);
    if (!r) return [];
    const onRoute = pages.filter((p) => p.route === r.path);
    return onRoute.length ? onRoute : 'route';
  }
  if (n.to.startsWith('component:')) {
    const comp = n.to.slice(10);
    return pages.filter((p) => p.componentId?.endsWith(`#${comp}`) || p.file.toLowerCase().includes(comp.toLowerCase()));
  }
  return bestMatches(pages, (p) => matchScore(n.to, 'ANY', { method: 'ANY', path: p.route }));
}

function addEventEdges(b: Build, sink: EdgeSink): void {
  type End = { id: string; name: string; channel: string };
  const emits: End[] = [];
  const listens: End[] = [];
  for (const f of b.files) for (const e of f.events) (e.kind === 'emit' ? emits : listens).push({ id: b.symbolOf(f.path, e.symbol), name: e.name, channel: e.channel });
  for (const e of emits) {
    for (const l of listens) {
      if (e.name !== l.name || e.id === l.id) continue;
      sink.add(e.id, l.id, e.channel === 'queue' || l.channel === 'queue' ? 'queue' : 'event', 'inferred', 0.8, `${e.channel} "${e.name}" emitted → consumed`);
    }
  }
}

function addTestEdges(b: Build, sink: EdgeSink): void {
  for (const f of b.files) {
    if (!f.isTest) continue;
    for (const e of b.resolved.edges) if (e.from === f.path && !b.byPath.get(e.to)?.isTest) sink.add(fileId(f.path), fileId(e.to), 'tests', e.certainty, e.certainty === 'confirmed' ? 0.9 : 0.75, `test imports ${e.to}`);
    addIndirectTests(b, sink, f);
    const subject = testSubject(f.path);
    const cands = b.files.filter((g) => !g.isTest && g.language === f.language && path.posix.basename(g.path).replace(/\.\w+$/, '').toLowerCase() === subject);
    if (cands.length === 1) sink.add(fileId(f.path), fileId(cands[0].path), 'tests', 'inferred', 0.7, `test naming convention (${path.posix.basename(f.path)})`);
  }
}

/** What a test reaches through a file that only passes it on, and the scripts it names by path. */
function addIndirectTests(b: Build, sink: EdgeSink, f: ParsedFile): void {
  const cover = (path: string | undefined, certainty: Certainty, why: string): void => {
    if (path && !b.byPath.get(path)?.isTest) sink.add(fileId(f.path), fileId(path), 'tests', certainty, certainty === 'confirmed' ? 0.9 : 0.75, why);
  };
  for (const bindings of b.resolved.bindings.get(f.path)?.values() ?? []) for (const bd of bindings) {
    const id = b.R.lookupExport(bd.file, bd.name), from = id && b.nodes.get(id)?.path;
    if (from && from !== bd.file) cover(from, bd.guess ? 'inferred' : 'confirmed', `test imports ${bd.name} through ${bd.file}`);
  }
  // C and C++: testing what a header announces covers the source file that defines it
  for (const bd of f.language === 'c' || f.language === 'cpp' ? b.R.bindings(f.path, '*') : []) {
    const stem = (p: string) => path.posix.basename(p).replace(/\.\w+$/, '');
    for (const g of b.files) if (g.path !== bd.file && (g.language === 'c' || g.language === 'cpp') && stem(g.path) === stem(bd.file)) cover(g.path, 'inferred', `test includes ${bd.file}`);
  }
  for (const spec of f.scriptPaths ?? []) cover(b.resolved.scriptSource(f.path, spec), 'inferred', `test names the file ${spec}`);
  const { folders = [], names = [] } = f.scriptFolders ?? {};
  for (const folder of folders) for (const name of names) cover(b.resolved.scriptSource(f.path, `${folder}/${name}`), 'inferred', `test names ${name} and its folder ${folder}`);
}

/** Base name of the file a test is about: user.test.ts / test_user.py / UserTest.java → user. */
function testSubject(testPath: string): string {
  return path.posix.basename(testPath)
    .replace(/\.(test|spec|e2e)\.[a-z]+$/i, '').replace(/^test[-_]/, '').replace(/_(test|spec)\.\w+$/, '').replace(/(Test|Tests|IT)\.\w+$/, '').replace(/\.\w+$/, '')
    .toLowerCase();
}

// ===================================================================== helpers

function commonPrefix(a: string, b: string): number {
  const x = a.split('/');
  const y = b.split('/');
  let i = 0;
  while (i < x.length && i < y.length && x[i] === y[i]) i++;
  return i;
}

function escapeRe(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

export function compact<T extends Record<string, unknown>>(o: T): T {
  for (const k of Object.keys(o)) if (o[k] === undefined || o[k] === null || Array.isArray(o[k]) && (o[k] as unknown[]).length === 0) delete o[k];
  return o;
}
