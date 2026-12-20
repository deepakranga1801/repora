/**
 * Explains a file, function, module or whole project in plain sentences.
 *
 * Nothing here is guessed: a summary is either what the author wrote in a comment, or a description of links that were
 * found in the code, and it says which. This file has no runtime imports, because the offline viewer inlines it.
 */
import type { ArchitectureGraph, Flow, GraphEdge, GraphNode } from './types.js';

export interface ExplainRef { id: string; name: string; path?: string }
export interface ExplainPoint {
  label: string;
  text: string;
  /** The code the sentence is about, most used first. */
  refs: ExplainRef[];
}
export interface Explanation {
  id: string;
  name: string;
  path?: string;
  line?: number;
  /** What it is, in everyday words, such as "Controller file". */
  what: string;
  /** What this kind of code is for in general. */
  meaning?: string;
  summary: string;
  /** Where the summary comes from: the author's comment, or the links found in the code. */
  basis: 'comment' | 'code';
  points: ExplainPoint[];
  /** What to know before changing it. */
  cautions: string[];
}

/** Kinds of code: what to call them, and what they are for. */
const GLOSSARY: Record<string, [string, string]> = {
  page: ['page', 'A screen that a visitor can open.'],
  layout: ['layout', 'The frame that several pages share.'],
  component: ['component', 'A piece of the screen that can be used in several places.'],
  hook: ['hook', 'Behaviour that several components share.'],
  store: ['store', 'Keeps data that several parts of the program read and change.'],
  style: ['style sheet', 'Decides how things look.'],
  view: ['view', 'A template that is filled with data and shown.'],
  'api-route': ['route file', 'Lists the addresses the server answers, and which code answers them.'],
  route: ['route', 'An address the server answers.'],
  controller: ['controller', 'Receives a request, hands the work on and sends the answer.'],
  middleware: ['middleware', 'Runs before a request reaches its handler, for example to check who is asking.'],
  service: ['service', 'Holds the rules of the business, apart from requests and storage.'],
  repository: ['repository', 'Reads and writes stored data, so that other code need not know how.'],
  model: ['data model', 'Describes one kind of stored data.'],
  schema: ['schema', 'Describes the shape that data must have.'],
  migration: ['migration', 'Changes the structure of the database once.'],
  job: ['background job', 'Runs on its own, on a schedule or from a queue, not during a request.'],
  listener: ['listener', 'Runs when an event happens.'],
  util: ['helper', 'Functions that other code shares.'],
  types: ['type file', 'Describes the shape of data for the compiler. It does nothing when the program runs.'],
  config: ['configuration', 'Settings, not program logic.'],
  infra: ['deployment file', 'Describes how the program is built, shipped or run.'],
  test: ['test', 'Checks that other code works. A good place to see how that code is meant to be used.'],
  entry: ['starting point', 'Where the program, or a part of it, starts.'],
  module: ['code file', ''],
  class: ['class', 'Data together with the functions that work on it.'],
  method: ['method', 'A function that belongs to a class.'],
  interface: ['interface', 'Says what something must offer, not how.'],
  type: ['type', 'Describes the shape of data for the compiler.'],
  enum: ['list of choices', 'The fixed set of values something can have.'],
  struct: ['struct', 'Values that belong together.'],
  package: ['package', 'Code by others that this project installs.'],
  database: ['database', 'Where data is stored.'],
  'external-api': ['outside service', 'A system that this project calls over the network.'],
  endpoint: ['address', 'An address that the client calls. Its implementation is not in the scanned code.'],
};

// ===================================================================== looking things up

export interface GraphIndex {
  byId: Map<string, GraphNode>;
  kids: Map<string, GraphNode[]>;
  out: Map<string, GraphEdge[]>;
  inc: Map<string, GraphEdge[]>;
  /** Function names that more than one file uses. */
  shared: Set<string>;
  /** File names that more than one folder uses, such as index.ts. */
  sharedFiles: Set<string>;
}

const INDEXES = new WeakMap<ArchitectureGraph, GraphIndex>();

/** Nodes and links by id. Kept for each graph, since the viewer asks on every click. */
export function graphIndex(g: ArchitectureGraph): GraphIndex {
  const known = INDEXES.get(g);
  if (known) return known;
  const ix: GraphIndex = { byId: new Map(g.nodes.map((n) => [n.id, n])), kids: new Map(), out: new Map(), inc: new Map(), shared: new Set(), sharedFiles: new Set() };
  const add = <V>(map: Map<string, V[]>, key: string, value: V): void => { const l = map.get(key); if (l) l.push(value); else map.set(key, [value]); };
  const names = new Set<string>(), files = new Set<string>();
  for (const n of g.nodes) {
    if (n.parent) add(ix.kids, n.parent, n);
    if (n.kind === 'symbol') (names.has(n.name) ? ix.shared : names).add(n.name);
    if (n.kind === 'file') (files.has(n.name) ? ix.sharedFiles : files).add(n.name);
  }
  for (const e of g.edges) {
    if (!ix.byId.has(e.source) || !ix.byId.has(e.target)) continue;
    add(ix.out, e.source, e);
    add(ix.inc, e.target, e);
  }
  INDEXES.set(g, ix);
  return ix;
}

/** A node and everything inside it. */
export function insideOf(ix: GraphIndex, id: string): Set<string> {
  const seen = new Set([id]);
  for (const at of seen) for (const k of ix.kids.get(at) ?? []) seen.add(k.id); // grows while it is walked
  return seen;
}

/** The file around a symbol. Files, packages and databases stand for themselves. */
export function ownerOf(ix: GraphIndex, id: string): GraphNode | undefined {
  let n = ix.byId.get(id);
  for (let i = 0; n?.kind === 'symbol' && i < 50; i++) n = ix.byId.get(n.parent ?? '');
  return n;
}

export const isTestCode = (f: GraphNode | undefined): boolean => f?.type === 'test' || f?.meta?.isTest === true;

/** What the author wrote about this code, if anything. */
export function authorDoc(n: GraphNode): string | undefined {
  const doc = n.kind === 'symbol' || n.kind === 'project' ? n.description : n.kind === 'file' ? n.meta?.doc : undefined;
  return typeof doc === 'string' && doc.trim() ? doc.trim() : undefined;
}

// ===================================================================== words

export const pluralOf = (w: string): string => (/[^aeiou]y$/.test(w) ? `${w.slice(0, -1)}ies` : /(?:s|x|z|ch|sh)$/.test(w) ? `${w}es` : `${w}s`);
export const counted = (n: number, noun: string, many = pluralOf(noun)): string => `${n} ${n === 1 ? noun : many}`;

/** "a, b and c", or "a, b and 4 more". */
export function listed(all: string[], most = 3): string {
  const names = [...new Set(all)];
  const shown = names.length > most + 1 ? names.slice(0, most) : names;
  const rest = names.length - shown.length;
  const parts = rest ? [...shown, `${rest} more`] : shown;
  return parts.length < 2 ? parts.join('') : `${parts.slice(0, -1).join(', ')} and ${parts[parts.length - 1]}`;
}

const capital = (s: string): string => s.charAt(0).toUpperCase() + s.slice(1);
const sentence = (s: string): string => (/[.!?…:]$/.test(s) ? s : `${s}.`);

/** "findAllUsers" as find, all, users. */
export function nameWords(name: string): string[] {
  return name.replace(/([a-z0-9])([A-Z])/g, '$1 $2').replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2').split(/[^\p{L}\p{N}]+/u).filter(Boolean).map((w) => w.toLowerCase());
}

/** A name that says which one is meant: a method gets its class, a file or function whose name others share gets its place. */
export function shownName(ix: GraphIndex, n: GraphNode): string {
  if (n.kind === 'file') return ix.sharedFiles.has(n.name) && n.path ? n.path.split('/').slice(-2).join('/') : n.name;
  const owner = n.kind === 'symbol' && n.type !== 'route' ? ix.byId.get(n.parent ?? '') : undefined;
  if (owner?.kind === 'symbol') return `${owner.name}.${n.name}`;
  return owner && ix.shared.has(n.name) ? `${owner.name.replace(/\.\w+$/, '')}.${n.name}` : n.name;
}

type Order = (a: GraphNode, b: GraphNode) => number;
const mostUsed: Order = (a, b) => (b.metrics.fanIn || 0) - (a.metrics.fanIn || 0) || a.name.localeCompare(b.name);
/** What others hardly use says most about the code that does use it: everything calls the small helpers. */
const ownFirst: Order = (a, b) => (a.metrics.fanIn || 0) - (b.metrics.fanIn || 0) || (b.metrics.fanOut || 0) - (a.metrics.fanOut || 0) || a.name.localeCompare(b.name);
/** The function that puts the others to work says what a file is for. */
const leadingFirst: Order = (a, b) => (b.metrics.fanOut || 0) - (a.metrics.fanOut || 0) || mostUsed(a, b);

function refsOf(ix: GraphIndex, ids: Iterable<string>, order: Order = mostUsed): ExplainRef[] {
  return [...new Set(ids)].map((id) => ix.byId.get(id)).filter((n): n is GraphNode => !!n)
    .sort(order)
    .map((n) => ({ id: n.id, name: shownName(ix, n), path: n.path }));
}

const kindWord = (type: string): string => GLOSSARY[type]?.[0] ?? type;

function whatItIs(n: GraphNode): string {
  if (n.kind === 'project') return 'Project';
  if (n.kind === 'domain') return 'Area of the project';
  if (n.kind === 'module') return 'Folder';
  const word = kindWord(n.type);
  return capital(n.kind !== 'file' || /(?:file|sheet|point)$/.test(word) ? word : `${word} file`);
}

// ===================================================================== links, sorted by what they mean

interface Links {
  routes: Set<string>;
  users: Set<string>;
  calls: Set<string>;
  data: Set<string>;
  outside: Set<string>;
  packages: Set<string>;
  events: Set<string>;
  shows: Set<string>;
  tests: Set<string>;
}

const DATA = new Set(['uses-model', 'relation']);
const SHOWS = new Set(['renders', 'renders-view', 'navigates']);
const SIGNALS = new Set(['event', 'queue']);

function bucketOf(L: Links, e: GraphEdge, target: GraphNode): Set<string> {
  if (DATA.has(e.type) || target.type === 'database' || target.type === 'model') return L.data;
  if (target.type === 'package') return L.packages;
  if (e.type === 'http-call' || target.kind === 'external') return L.outside;
  if (SIGNALS.has(e.type)) return L.events;
  return SHOWS.has(e.type) ? L.shows : L.calls;
}

function linksOf(ix: GraphIndex, inside: Set<string>): Links {
  const L: Links = { routes: new Set(), users: new Set(), calls: new Set(), data: new Set(), outside: new Set(), packages: new Set(), events: new Set(), shows: new Set(), tests: new Set() };
  for (const id of inside) {
    if (ix.byId.get(id)?.type === 'route') L.routes.add(id);
    for (const e of ix.out.get(id) ?? []) if (!inside.has(e.target) && e.type !== 'tests') bucketOf(L, e, ix.byId.get(e.target)!).add(e.target);
    for (const e of ix.inc.get(id) ?? []) addUser(ix, L, e, inside);
  }
  // that a file is imported says less than which function in it is called
  for (const set of [L.calls, L.users, L.data, L.shows]) for (const id of [...set]) if (ix.byId.get(id)?.kind === 'symbol') set.delete(ownerOf(ix, id)?.id ?? '');
  return L;
}

function addUser(ix: GraphIndex, L: Links, e: GraphEdge, inside: Set<string>): void {
  if (e.type === 'routes-to') L.routes.add(e.source);
  if (inside.has(e.source)) return;
  const file = ownerOf(ix, e.source);
  if (isTestCode(file)) L.tests.add(file!.id);
  else if (e.type !== 'routes-to') L.users.add(e.source);
}

function pointsFrom(ix: GraphIndex, n: GraphNode, L: Links): ExplainPoint[] {
  const points: ExplainPoint[] = [];
  const add = (label: string, ids: Iterable<string>, text: (names: string[]) => string, order?: Order): void => {
    const refs = refsOf(ix, ids, order);
    if (refs.length) points.push({ label, text: sentence(text(refs.map((r) => r.name))), refs });
  };
  const page = n.meta?.pagePath;
  if (typeof page === 'string') points.push({ label: 'Opened at', text: `Visitors reach it at ${page}.`, refs: [] });
  add('Answers', [...L.routes].filter((id) => id !== n.id), (r) => `Runs when someone requests ${listed(r)}`);
  add('Contains', partsOf(ix, n), () => listed(refsOf(ix, partsOf(ix, n), leadingFirst).map((r) => ix.byId.get(r.id)!.name), 5), leadingFirst);
  add('Relies on', L.calls, (c) => listed(c, 4), ownFirst);
  add('Shows', L.shows, (s) => `Shows or links to ${listed(s, 4)}`);
  add('Stored data', L.data, (d) => `Works with ${listed(d, 4)}`);
  add('Outside services', L.outside, (o) => `Sends requests to ${listed(o)}`);
  add('Sets off', L.events, (e) => `Triggers ${listed(e)} through an event or queue`);
  add('Packages', L.packages, (p) => `Uses ${listed(p, 5)}`);
  add('Used by', L.users, (u) => usersText(ix, L.users, u));
  add('Tested by', L.tests, (t) => listed(t));
  return points;
}

function usersText(ix: GraphIndex, users: Set<string>, names: string[]): string {
  if (names.length <= 4) return listed(names, 4);
  const files = new Set([...users].map((id) => ownerOf(ix, id)?.id)).size;
  return `${counted(names.length, 'place')} in ${counted(files, 'file')}, among them ${listed(names.slice(0, 3))}`;
}

/** The most important things declared directly inside. */
function partsOf(ix: GraphIndex, n: GraphNode): string[] {
  const kids = (ix.kids.get(n.id) ?? []).filter((k) => k.type !== 'route');
  const open = kids.filter((k) => k.meta?.exported === true);
  return (n.kind === 'file' && open.length ? open : kids).map((k) => k.id);
}

// ===================================================================== the summary

/** How a route is answered, as far as its handler has a name. */
function answeredBy(handler: unknown): string {
  if (typeof handler !== 'string' || handler.startsWith('<')) return '';
  return handler.startsWith('view:') ? ` by showing ${handler.slice(5)}` : ` by running ${handler}`;
}

/** The leading fact about a piece of code without a comment. */
function leadFrom(ix: GraphIndex, n: GraphNode, L: Links): string {
  const names = (ids: Iterable<string>): string[] => refsOf(ix, ids).map((r) => r.name);
  const what = whatItIs(n), parts = n.kind === 'file' ? partsOf(ix, n) : [];
  if (n.type === 'route') return `Answers ${n.name}${answeredBy(n.meta?.handler)}`;
  if (typeof n.meta?.pagePath === 'string') return `The page at ${n.meta.pagePath}`;
  if (L.routes.size) return `${what} that answers ${listed(names(L.routes))}`;
  if (parts.length) return `${what} with ${listed(refsOf(ix, parts, leadingFirst).map((r) => ix.byId.get(r.id)!.name))}`;
  if (L.data.size && n.type !== 'model') return `${what} that works with the stored data ${listed(names(L.data))}`;
  if (L.outside.size) return `${what} that sends requests to ${listed(names(L.outside))}`;
  if (L.calls.size) return `${what} that relies on ${listed(refsOf(ix, L.calls, ownFirst).map((r) => r.name))}`;
  if (L.users.size) return `${what} used by ${listed(names(L.users))}. It uses nothing else in this project`;
  return `${what}. No direct links to other code in this project were found`;
}

function containerSummary(ix: GraphIndex, n: GraphNode): string {
  const files = [...insideOf(ix, n.id)].map((id) => ix.byId.get(id)!).filter((x) => x.kind === 'file');
  const roles = new Map<string, number>();
  for (const f of files) roles.set(f.type, (roles.get(f.type) ?? 0) + 1);
  const kinds = [...roles.entries()].sort((a, b) => b[1] - a[1]).map(([r, c]) => counted(c, kindWord(r)));
  return kinds.length === 1 ? capital(kinds[0]) : `${counted(files.length, 'file')}: ${listed(kinds, 4)}`;
}

/** One or two sentences about a node, and whether the author wrote them. */
export function summarize(g: ArchitectureGraph, id: string): { text: string; basis: 'comment' | 'code' } {
  const ix = graphIndex(g), n = ix.byId.get(id);
  if (!n) return { text: '', basis: 'code' };
  const doc = authorDoc(n);
  if (doc) return { text: sentence(doc), basis: 'comment' };
  if (n.kind === 'project' || n.kind === 'domain' || n.kind === 'module') return { text: sentence(containerSummary(ix, n)), basis: 'code' };
  if (n.kind === 'external') {
    const files = new Set((ix.inc.get(id) ?? []).map((e) => ownerOf(ix, e.source)?.id)).size;
    return { text: `${whatItIs(n)} used by ${counted(files, 'file')}.`, basis: 'code' };
  }
  return { text: sentence(leadFrom(ix, n, linksOf(ix, insideOf(ix, id)))), basis: 'code' };
}

// ===================================================================== what to be careful about

const BRANCHY = 15;
const WIDELY_USED = 8;

function cautionsFor(g: ArchitectureGraph, ix: GraphIndex, n: GraphNode, L: Links): string[] {
  const file = ownerOf(ix, n.id), list: string[] = [];
  if ((n.kind !== 'file' && n.kind !== 'symbol') || isTestCode(file)) return list;
  const users = new Set([...L.users].map((id) => ownerOf(ix, id)?.id)).size;
  if (users >= WIDELY_USED) list.push(`${users} other files use it, so a change here reaches far.`);
  if (n.metrics.complexity > BRANCHY) list.push(`${n.kind === 'file' ? 'One of its functions has' : 'It has'} ${n.metrics.complexity} separate paths through the code, which makes it easy to miss a case.`);
  const cycle = g.health.cycles.find((c) => c.nodes.includes(file?.id ?? ''));
  if (cycle) list.push(`Its file is part of a circle of ${cycle.nodes.length} files that depend on each other.`);
  if (file?.tags?.includes('auth')) list.push('It takes part in signing in or checking access.');
  if (file?.tags?.includes('parse-error')) list.push('Part of this file could not be read, so links may be missing here.');
  if (n.metrics.functions > 0 && (n.kind === 'file' || n.meta?.exported) && !L.tests.size && !isCovered(ix, file!.id)) list.push(untestedText(ix, file!.id));
  return list;
}

function untestedText(ix: GraphIndex, fileId: string): string {
  const { tests, through } = testsReaching(ix, fileId);
  if (!tests.length) return 'No test was found that reaches this file.';
  const names = refsOf(ix, through).map((r) => r.name);
  return `No test uses this file directly. ${counted(tests.length, 'test file')} ${tests.length === 1 ? 'reaches' : 'reach'} it through ${listed(names, 2)}.`;
}

/** Links that run the code at their other end. */
const RUNS = new Set(['calls', 'injects', 'extends', 'renders', 'routes-to', 'event', 'queue']);

/** The tests that lead to a file through calls, and the code outside it that they call to get there. */
export function testsReaching(ix: GraphIndex, fileId: string): { tests: string[]; through: string[] } {
  const seen = insideOf(ix, fileId), tests = new Set<string>(), through = new Set<string>();
  for (const id of seen) for (const e of ix.inc.get(id) ?? []) { // grows while it is walked
    if (!RUNS.has(e.type)) continue;
    const owner = ownerOf(ix, e.source);
    if (!isTestCode(owner)) seen.add(e.source);
    else { tests.add(owner!.id); if (ownerOf(ix, id)?.id !== fileId) through.add(id); }
  }
  return { tests: [...tests], through: [...through] };
}

/** Whether a test uses the file or anything in it. */
export function isCovered(ix: GraphIndex, fileId: string): boolean {
  return [...insideOf(ix, fileId)].some((id) => (ix.inc.get(id) ?? []).some((e) => isTestCode(ownerOf(ix, e.source))));
}

const TOO_WIDE = 12;

/**
 * The functions a flow passes through, in order. Empty for flows that cannot serve as an example: those that begin in a
 * test, and those that only list every file an inline handler could reach.
 */
export function flowPath(ix: GraphIndex, flow: Flow): { n: GraphNode; layer: string }[] {
  const steps = flow.nodes.flatMap((s) => {
    const n = s.nodeId ? ix.byId.get(s.nodeId) : undefined;
    return n?.kind === 'symbol' ? [{ n, layer: s.layer }] : [];
  });
  const wide = new Set(steps.map((s) => s.n.path)).size > TOO_WIDE;
  return wide || !steps.length || isTestCode(ownerOf(ix, steps[0].n.id)) ? [] : steps;
}

/** Explains one node; undefined when the id is unknown. */
export function explainNode(g: ArchitectureGraph, id: string): Explanation | undefined {
  const ix = graphIndex(g), n = ix.byId.get(id);
  if (!n) return undefined;
  const L = linksOf(ix, insideOf(ix, id));
  const container = n.kind === 'domain' || n.kind === 'project' || n.kind === 'module';
  const { text, basis } = summarize(g, id);
  return {
    id, name: shownName(ix, n), path: n.path, line: n.line, what: whatItIs(n), meaning: container ? undefined : GLOSSARY[n.type]?.[1] || undefined,
    summary: text, basis, points: pointsFrom(ix, n, L).filter((p) => n.kind !== 'project' || p.label === 'Contains'), cautions: cautionsFor(g, ix, n, L),
  };
}
