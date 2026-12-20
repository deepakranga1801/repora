/**
 * Queries over the graph, such as `type:function complexity>10 tests=0 -path:legacy`.
 *
 * Terms next to each other must all hold; `OR`, `-` (or `NOT`) and parentheses combine them.
 *   - a word, or "several words": part of a name or path;
 *   - `field:value`: text fields; `*` stands for any text, and `a,b` means either;
 *   - `field>10`: number fields, with `>`, `>=`, `<`, `<=`, `=` and `!=`;
 *   - `uses:x`, `usedby:x`, `reaches:x`: links to the nodes called x, or with that path;
 *   - `sort:field` (or `sort:-field`) and `limit:20` shape the result.
 *
 * This file has no runtime imports, because the renderer also inlines its compiled output into the offline viewer.
 */
import type { ArchitectureGraph, GraphEdge, GraphNode, Issue } from './types.js';

export interface QueryResult {
  query: string;
  /** What is wrong with the query; the other fields are then empty. */
  error?: string;
  /** How many nodes match, before `limit`. */
  total: number;
  nodes: GraphNode[];
}

type Test = (n: GraphNode) => boolean;
interface Token { kind: 'open' | 'close' | 'or' | 'not' | 'term'; text: string; field?: string; op?: string; value?: string }
interface Shape { sort?: string; limit?: number }

/** What the tests look up in the graph. Each index is built when a query first needs it. */
interface Index {
  g: ArchitectureGraph;
  byId: Map<string, GraphNode>;
  issues: () => Map<string, Issue[]>;
  tests: () => Map<string, number>;
  cyclic: () => Set<string>;
  links: () => { inc: Map<string, GraphEdge[]>; out: Map<string, GraphEdge[]>; kids: Map<string, GraphNode[]> };
}

const MAX_QUERY = 2000;
const MAX_NESTING = 40;

// ---------------------------------------------------------------- fields

const TEXT_FIELDS = new Map<string, (n: GraphNode, ix: Index) => (string | undefined)[]>([
  ['kind', (n) => [n.kind]],
  ['type', (n) => [n.type]],
  ['domain', (n) => [n.kind === 'domain' ? n.name : n.domain]],
  ['language', (n) => [n.language]],
  ['tag', (n) => n.tags ?? []],
  ['imports', (n) => importsOf(n)],
  ['issue', (n, ix) => (ix.issues().get(n.id) ?? []).map((i) => i.rule)],
  ['severity', (n, ix) => (ix.issues().get(n.id) ?? []).map((i) => i.severity)],
  ['is', statesOf],
]);
/** Text fields that match a part of the text, not only the whole. */
const PARTIAL_FIELDS = new Map<string, (n: GraphNode) => (string | undefined)[]>([
  ['name', (n) => [n.name]],
  ['path', (n) => [n.path]],
  ['signature', (n) => [n.signature]],
]);
const NUMBER_FIELDS = new Map<string, (n: GraphNode, ix: Index) => number | undefined>([
  ['complexity', (n) => n.metrics.complexity],
  ['cognitive', (n) => n.metrics.cognitive],
  ['loc', (n) => n.metrics.loc],
  ['files', (n) => n.metrics.files],
  ['functions', (n) => n.metrics.functions],
  ['fanin', (n) => n.metrics.fanIn],
  ['fanout', (n) => n.metrics.fanOut],
  ['health', (n) => n.health?.score],
  ['params', (n) => (typeof n.meta?.params === 'number' ? n.meta.params : undefined)],
  ['issues', (n, ix) => ix.issues().get(n.id)?.length ?? 0],
  ['tests', (n, ix) => (isCode(n) ? ix.tests().get(fileIdOf(n, ix) ?? '') ?? 0 : undefined)],
]);
const LINK_FIELDS = ['uses', 'usedby', 'reaches'];
const SHAPE_FIELDS = ['sort', 'limit'];
const STATES = ['exported', 'async', 'entry', 'test', 'tested', 'cyclic'];
const ALIASES = new Map([['lang', 'language'], ['rule', 'issue'], ['lines', 'loc'], ['used-by', 'usedby'], ['dependents', 'fanin'], ['dependencies', 'fanout']]);

const fieldNames = (): string[] => [...TEXT_FIELDS.keys(), ...PARTIAL_FIELDS.keys(), ...NUMBER_FIELDS.keys(), ...LINK_FIELDS, ...SHAPE_FIELDS];
/** Import statements as written, also of built-in modules, which are not nodes: "node:http {get}" gives "node:http". */
const importsOf = (n: GraphNode): string[] => (Array.isArray(n.meta?.imports) ? n.meta.imports.map((i) => String(i).split(' {')[0]) : []);
const isCode = (n: GraphNode): boolean => n.kind === 'file' || n.kind === 'symbol';

function statesOf(n: GraphNode, ix: Index): string[] {
  const file = ix.byId.get(fileIdOf(n, ix) ?? '');
  const holds = [n.meta?.exported === true, n.meta?.async === true, n.meta?.isEntry === true, file?.meta?.isTest === true, (ix.tests().get(file?.id ?? '') ?? 0) > 0, ix.cyclic().has(n.id)];
  return STATES.filter((_, i) => holds[i]);
}

/** The node itself if it is a file, or the file that declares it. */
function fileIdOf(n: GraphNode, ix: Index): string | undefined {
  let at: GraphNode | undefined = n;
  for (let i = 0; at?.kind === 'symbol' && i < 50; i++) at = ix.byId.get(at.parent ?? '');
  return at?.kind === 'file' ? at.id : undefined;
}

// ---------------------------------------------------------------- the index

function lazy<T>(make: () => T): () => T {
  let made: { value: T } | undefined;
  return () => (made ??= { value: make() }).value;
}

function addTo<V>(map: Map<string, V[]>, key: string, value: V): void {
  const list = map.get(key);
  if (list) list.push(value); else map.set(key, [value]);
}

function indexOf(g: ArchitectureGraph): Index {
  return {
    g,
    byId: new Map(g.nodes.map((n) => [n.id, n])),
    issues: lazy(() => {
      const issues = new Map<string, Issue[]>();
      for (const i of g.health.issues) addTo(issues, i.nodeId, i);
      return issues;
    }),
    tests: lazy(() => {
      const tests = new Map<string, number>();
      for (const e of g.edges) if (e.type === 'tests') tests.set(e.target, (tests.get(e.target) ?? 0) + 1);
      return tests;
    }),
    cyclic: lazy(() => new Set(g.health.cycles.flatMap((c) => c.nodes))),
    links: lazy(() => {
      const links = { inc: new Map<string, GraphEdge[]>(), out: new Map<string, GraphEdge[]>(), kids: new Map<string, GraphNode[]>() };
      for (const n of g.nodes) if (n.parent) addTo(links.kids, n.parent, n);
      for (const e of g.edges) if (e.type !== 'tests') { addTo(links.inc, e.target, e); addTo(links.out, e.source, e); }
      return links;
    }),
  };
}

// ---------------------------------------------------------------- reading a query

const TOKEN = /\s*(?:(\()|(\))|(-)(?=[^\s-])|([a-z][a-z-]*)\s*(:|>=|<=|!=|>|<|=)\s*("[^"]*"|[^\s()"]+)|("[^"]*")|([^\s()"]+))/iy;

/** Throws an Error whose message is meant for whoever wrote the query. */
function tokensOf(query: string): Token[] {
  const text = query.trim();
  if (text.length > MAX_QUERY) throw new Error(`The query is longer than ${MAX_QUERY} characters`);
  const tokens: Token[] = [];
  TOKEN.lastIndex = 0;
  while (TOKEN.lastIndex < text.length) {
    const at = TOKEN.lastIndex;
    const m = TOKEN.exec(text);
    if (!m) throw new Error(`Cannot read the query from "${text.slice(at).trim().slice(0, 20)}" on; is a quote not closed?`);
    tokens.push(tokenOf(m));
  }
  return tokens;
}

function tokenOf([, open, close, minus, name, op, value, quoted, word]: RegExpExecArray): Token {
  if (open) return { kind: 'open', text: '(' };
  if (close) return { kind: 'close', text: ')' };
  if (minus || word === 'NOT') return { kind: 'not', text: '-' };
  if (word === 'OR') return { kind: 'or', text: 'OR' };
  const plain = quoted ?? word;
  if (plain !== undefined) return { kind: 'term', text: unquote(plain) };
  const field = name.toLowerCase();
  return { kind: 'term', text: `${name}${op}${value}`, field: ALIASES.get(field) ?? field, op, value: unquote(value) };
}

const unquote = (s: string): string => s.replace(/^"(.*)"$/s, '$1');

/** Reads `a b OR c` as (a and b) or c, by recursive descent. */
function readQuery(tokens: Token[], ix: Index, shape: Shape): Test {
  let at = 0;
  const either = (depth: number): Test => {
    if (depth > MAX_NESTING) throw new Error('The query has too many nested parentheses');
    const options = [all(depth)];
    while (tokens[at]?.kind === 'or') { at++; options.push(all(depth)); }
    return options.length === 1 ? options[0] : (n) => options.some((t) => t(n));
  };
  const all = (depth: number): Test => {
    const tests: Test[] = [];
    while (at < tokens.length && tokens[at].kind !== 'or' && tokens[at].kind !== 'close') tests.push(one(depth));
    if (!tests.length) throw new Error(tokens[at - 1] ? `Something is missing after "${tokens[at - 1].text}"` : 'The query is empty');
    return (n) => tests.every((t) => t(n));
  };
  const one = (depth: number): Test => {
    let negated = false;
    while (tokens[at]?.kind === 'not') { negated = !negated; at++; }
    const token = tokens[at++];
    if (!token || (token.kind !== 'open' && token.kind !== 'term')) throw new Error('Something is missing after "-"');
    const test = token.kind === 'open' ? either(depth + 1) : testOf(token, ix, shape);
    if (token.kind === 'open' && tokens[at++]?.kind !== 'close') throw new Error('A parenthesis is not closed');
    return negated ? (n) => !test(n) : test;
  };
  const test = either(0);
  if (at < tokens.length) throw new Error('There is a ")" without a "("');
  return test;
}

// ---------------------------------------------------------------- terms

const ANY: Test = () => true;

function testOf(token: Token, ix: Index, shape: Shape): Test {
  const { field, op = ':', value = '' } = token;
  if (!field) return containing(token.text);
  if (NUMBER_FIELDS.has(field)) return numberTest(token, ix);
  if (op !== ':' && op !== '=') throw new Error(`"${field}" is text, so it cannot be compared with "${op}"; write ${field}:${value}`);
  if (SHAPE_FIELDS.includes(field)) return shapeResult(field, value, shape);
  if (LINK_FIELDS.includes(field)) return linkTest(field, value, ix);
  return textTest(field, value, ix);
}

function containing(text: string): Test {
  const q = text.toLowerCase();
  return (n) => n.name.toLowerCase().includes(q) || !!n.path?.toLowerCase().includes(q);
}

function numberTest({ field, op, value }: Token, ix: Index): Test {
  const read = NUMBER_FIELDS.get(field!)!, wanted = Number(value);
  if (!value || Number.isNaN(wanted)) throw new Error(`"${field}" needs a number, not "${value}"`);
  const holds = new Map<string, (v: number) => boolean>([
    ['>', (v) => v > wanted], ['>=', (v) => v >= wanted], ['<', (v) => v < wanted], ['<=', (v) => v <= wanted], ['!=', (v) => v !== wanted],
  ]).get(op!) ?? ((v: number) => v === wanted);
  return (n) => { const v = read(n, ix); return v !== undefined && holds(v); };
}

function textTest(field: string, value: string, ix: Index): Test {
  const exact = TEXT_FIELDS.get(field);
  const read = exact ?? PARTIAL_FIELDS.get(field);
  if (!read) throw new Error(`There is no field "${field}". Fields: ${fieldNames().join(', ')}`);
  const wanted = value.split(',').filter(Boolean);
  const unknown = field === 'is' ? wanted.find((w) => !STATES.includes(w.toLowerCase())) : undefined;
  if (unknown) throw new Error(`"is" cannot be "${unknown}". Use: ${STATES.join(', ')}`);
  return (n) => read(n, ix).some((text) => text !== undefined && wanted.some((w) => (exact || w.includes('*') ? matchesPattern(w, text) : text.toLowerCase().includes(w.toLowerCase()))));
}

function shapeResult(field: string, value: string, shape: Shape): Test {
  if (field === 'limit') {
    shape.limit = Number(value);
    if (!Number.isInteger(shape.limit) || shape.limit < 1) throw new Error(`"limit" needs a whole number above 0, not "${value}"`);
  } else {
    const name = value.replace(/^-/, '').toLowerCase(), known = ALIASES.get(name) ?? name;
    if (!NUMBER_FIELDS.has(known) && known !== 'name' && known !== 'path') throw new Error(`Cannot sort by "${name}". Use: name, path, ${[...NUMBER_FIELDS.keys()].join(', ')}`);
    shape.sort = value.startsWith('-') ? `-${known}` : known;
  }
  return ANY;
}

/** Whether the whole text fits a pattern in which `*` stands for any text. Ignores case. */
export function matchesPattern(pattern: string, text: string): boolean {
  const parts = pattern.toLowerCase().split(/\*+/), t = text.toLowerCase();
  if (parts.length === 1) return t === parts[0];
  const last = parts.pop()!, first = parts.shift()!;
  if (!t.startsWith(first) || !t.endsWith(last)) return false;
  let at = first.length;
  for (const part of parts) {
    const found = t.indexOf(part, at);
    if (found < 0) return false;
    at = found + part.length;
  }
  return at <= t.length - last.length;
}

// ---------------------------------------------------------------- links

/** Nodes with this name or path, and everything inside them. */
function named(value: string, ix: Index): Set<string> {
  const patterns = value.split(',').filter(Boolean).map((v) => v.replace(/^\.\//, ''));
  const fits = (n: GraphNode): boolean => patterns.some((p) =>
    matchesPattern(p, n.name) || matchesPattern(p, n.name.replace(/\.\w+$/, '')) || (!!n.path && n.kind !== 'symbol' && (matchesPattern(p, n.path) || matchesPattern(`*/${p}`, n.path))));
  const found = new Set<string>();
  const stack = ix.g.nodes.filter((n) => n.kind !== 'project' && fits(n));
  while (stack.length) {
    const n = stack.pop()!;
    if (found.has(n.id)) continue;
    found.add(n.id);
    stack.push(...ix.links().kids.get(n.id) ?? []);
  }
  return found;
}

function linkTest(field: string, value: string, ix: Index): Test {
  const ends = named(value, ix);
  const { inc, out } = ix.links();
  const found = new Set<string>();
  const queue = [...ends];
  for (const id of queue) {
    const next = field === 'usedby' ? (out.get(id) ?? []).map((e) => e.target) : (inc.get(id) ?? []).map((e) => e.source);
    for (const n of next) {
      if (ends.has(n) || found.has(n)) continue;
      found.add(n);
      if (field === 'reaches') queue.push(n);
    }
  }
  // what a function uses, its file uses
  for (const id of [...found]) {
    const file = fileIdOf(ix.byId.get(id)!, ix);
    if (file && !ends.has(file)) found.add(file);
  }
  return (n) => found.has(n.id);
}

// ---------------------------------------------------------------- results

const byPlace = (a: GraphNode, b: GraphNode): number => (a.path ?? '').localeCompare(b.path ?? '') || (a.line ?? 0) - (b.line ?? 0) || a.name.localeCompare(b.name);

/** Numbers run from high to low and text from A to Z; a minus turns that around. */
function ordered(nodes: GraphNode[], sort: string | undefined, ix: Index): GraphNode[] {
  if (!sort) return nodes.sort(byPlace);
  const field = sort.replace(/^-/, ''), sign = sort.startsWith('-') ? -1 : 1;
  const read = NUMBER_FIELDS.get(field);
  if (read) return nodes.sort((a, b) => sign * ((read(b, ix) ?? -1) - (read(a, ix) ?? -1)) || byPlace(a, b));
  return nodes.sort((a, b) => sign * (field === 'name' ? a.name.localeCompare(b.name) : byPlace(a, b)) || byPlace(a, b));
}

/** Runs a query. A mistake in it is reported in `error`, not thrown. */
export function queryGraph(g: ArchitectureGraph, query: string, limit = Infinity): QueryResult {
  const ix = indexOf(g), shape: Shape = {};
  try {
    const test = readQuery(tokensOf(query), ix, shape);
    const nodes = ordered(g.nodes.filter((n) => n.kind !== 'project' && test(n)), shape.sort, ix);
    return { query, total: nodes.length, nodes: nodes.slice(0, Math.min(shape.limit ?? Infinity, limit)) };
  } catch (e) {
    return { query, error: (e as Error).message, total: 0, nodes: [] };
  }
}

/** Whether a search text is meant as a query: it names one of the fields. */
export function isQuery(text: string): boolean {
  return [...text.matchAll(/(?:^|[\s(-])([a-z][a-z-]*)\s*(?:[:=<>]|!=)/gi)].some((m) => { const f = m[1].toLowerCase(); return fieldNames().includes(ALIASES.get(f) ?? f); });
}
