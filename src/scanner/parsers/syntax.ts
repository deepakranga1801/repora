import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Language, Parser, type TreeCursor } from 'web-tree-sitter';
import type { Language as SourceLanguage } from '../ir.js';
import { LineIndex } from './common.js';

/**
 * Syntax trees for every language except JavaScript and TypeScript, from tree-sitter grammars compiled to WebAssembly.
 * The grammars ship with this package; nothing is compiled or downloaded.
 */

/** A syntax node, copied out of WebAssembly memory so that it can be walked freely. */
export class Syn {
  readonly children: Syn[] = [];
  constructor(
    private readonly source: { text: string; lines: LineIndex },
    readonly type: string,
    /** False for punctuation, keywords and operators. */
    readonly named: boolean,
    /** Field name in the parent, such as "name" or "body". */
    readonly field: string | null,
    readonly start: number,
    readonly end: number,
    readonly parent: Syn | null,
  ) {}
  /** Distinguishes a closure's variable from one of the same name outside it (see `isolateClosures`). */
  alias?: string;
  get text(): string { return this.alias ?? this.source.text.slice(this.start, this.end); }
  get line(): number { return this.source.lines.line(this.start); }
  get endLine(): number { return this.source.lines.line(this.end); }
}

export type TreeLanguage = 'python' | 'java' | 'go' | 'rust' | 'c' | 'cpp' | 'csharp' | 'php';
const TREE_LANGUAGES: readonly TreeLanguage[] = ['python', 'java', 'go', 'rust', 'c', 'cpp', 'csharp', 'php'];
export const isTreeLanguage = (l: SourceLanguage): l is TreeLanguage => (TREE_LANGUAGES as readonly string[]).includes(l);

const PARSE_TIMEOUT_MS = 10_000;
const MAX_NODES = 3_000_000;

const parsers = new Map<TreeLanguage, Parser>();
const failures = new Map<TreeLanguage, string>();
let runtime: Promise<void> | null = null;

/**
 * Loads the grammars for the given languages. Must finish before `parseTree` is called for them.
 * A grammar that cannot be loaded is reported by `parseTree`, for each file that needs it, and does not stop the scan.
 */
export async function loadGrammars(languages: Iterable<SourceLanguage>): Promise<void> {
  const wanted = new Set(languages);
  if (wanted.has('c')) wanted.add('cpp'); // a .h file can turn out to be C++
  for (const language of wanted) {
    if (!isTreeLanguage(language) || parsers.has(language) || failures.has(language)) continue;
    try {
      await (runtime ??= Parser.init());
      const dir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'grammars');
      const grammar = await Language.load(fs.readFileSync(path.join(dir, `tree-sitter-${language}.wasm`)));
      const parser = new Parser();
      parser.setLanguage(grammar);
      parsers.set(language, parser);
    } catch (e) {
      failures.set(language, (e as Error).message);
    }
  }
}

export interface SyntaxTree {
  root: Syn;
  /** Line of the first syntax error, if the file has any. Code around it is still parsed. */
  errorLine?: number;
}

/** `readable` is the text to parse when the grammar does not know some syntax of `text`; both have the same length. */
export function parseTree(language: TreeLanguage, text: string, readable = text): SyntaxTree {
  const parser = parsers.get(language);
  if (!parser) throw new Error(`The ${language} grammar could not be loaded${failures.has(language) ? `: ${failures.get(language)}` : ''}`);
  const deadline = Date.now() + PARSE_TIMEOUT_MS;
  const tree = parser.parse(readable, null, { progressCallback: () => Date.now() > deadline });
  if (!tree) { parser.reset(); throw new Error(`Parsing took longer than ${PARSE_TIMEOUT_MS / 1000} s`); }
  const cursor = tree.walk();
  try {
    return copyTree(cursor, text);
  } finally {
    cursor.delete();
    tree.delete();
  }
}

/** Copies the tree without recursion, so that deeply nested source cannot exhaust the stack. */
function copyTree(cursor: TreeCursor, text: string): SyntaxTree {
  const source = { text, lines: new LineIndex(text) };
  let count = 0;
  let errorLine: number | undefined;
  const copy = (parent: Syn | null): Syn => {
    if (++count > MAX_NODES) throw new Error('Syntax tree is too large');
    const node = new Syn(source, cursor.nodeType, cursor.nodeIsNamed, cursor.currentFieldName, cursor.startIndex, cursor.endIndex, parent);
    if (errorLine === undefined && (node.type === 'ERROR' || cursor.nodeIsMissing)) errorLine = node.line;
    parent?.children.push(node);
    return node;
  };
  const root = copy(null);
  let at = root;
  for (;;) {
    if (cursor.gotoFirstChild()) { at = copy(at); continue; }
    while (!cursor.gotoNextSibling()) {
      if (!cursor.gotoParent()) return { root, errorLine };
      at = at.parent!;
    }
    at = copy(at.parent);
  }
}

// ---------------------------------------------------------------- reading trees

export const child = (n: Syn | undefined, field: string): Syn | undefined => n?.children.find((c) => c.field === field);
export const namedChildren = (n: Syn | undefined): Syn[] => (n ? n.children.filter((c) => c.named && !/comment$/.test(c.type)) : []);
export const ofType = (n: Syn | undefined, ...types: string[]): Syn[] => (n ? n.children.filter((c) => types.includes(c.type)) : []);

/** Visits `root` and everything below it in source order, without recursion. Return false to skip a node's children. */
export function walk(root: Syn | undefined, visit: (n: Syn) => boolean | void): void {
  const stack = root ? [root] : [];
  while (stack.length) {
    const n = stack.pop()!;
    if (visit(n) === false) continue;
    for (let i = n.children.length - 1; i >= 0; i--) stack.push(n.children[i]);
  }
}

/**
 * Visits every node once, in source order and without recursion, passing along the scope around it.
 * `visit` returns the scope for the node's body (the children in `bodies`); its other parts, such as default values, stay in the outer scope.
 */
export function walkScoped<S>(root: Syn, outer: S, visit: (n: Syn, scope: S) => S, bodies: ReadonlySet<string> = BODY): void {
  const stack: { n: Syn; scope: S }[] = [{ n: root, scope: outer }];
  while (stack.length) {
    const { n, scope } = stack.pop()!;
    const inner = visit(n, scope);
    for (let i = n.children.length - 1; i >= 0; i--) {
      const c = n.children[i];
      stack.push({ n: c, scope: c.field && bodies.has(c.field) ? inner : scope });
    }
  }
}

const BODY: ReadonlySet<string> = new Set(['body']);

/** How one language writes closures. */
export interface ClosureRules {
  isClosure: (n: Syn) => boolean;
  /** The variables that a node declares. */
  declares: (n: Syn) => (Syn | undefined)[];
  /** Whether an identifier names a variable, rather than a method or field. */
  isVariable: (n: Syn) => boolean;
  /** Node type of a name; "identifier" unless given. */
  name?: string;
}

/** A closure with the new names of the variables it declares. */
interface Closure { names: Map<string, string>; outer: Closure | null }

/** Gives the variables declared inside each closure a name of their own (see `plainName`). */
export function isolateClosures(root: Syn, rules: ClosureRules): void {
  const uses: { n: Syn; closure: Closure }[] = [];
  const stack: { n: Syn; outer: Closure | null }[] = [{ n: root, outer: null }];
  let count = 0;
  while (stack.length) {
    const { n, outer } = stack.pop()!;
    const closure = rules.isClosure(n) ? { names: new Map<string, string>(), outer } : outer;
    if (closure !== outer) count++;
    if (closure) {
      const declared = rules.declares(n);
      declareIn(closure, declared, count);
      // a parameter written as a bare name, `x => …`, can have a node type of its own
      if (declared[0] === n || n.type === (rules.name ?? 'identifier') && rules.isVariable(n)) uses.push({ n, closure });
    }
    for (let i = n.children.length - 1; i >= 0; i--) stack.push({ n: n.children[i], outer: closure });
  }
  // a variable can be used above its declaration, so names are given once all are known
  for (const { n, closure } of uses) n.alias = nameIn(closure, n.text);
}

function declareIn({ names }: Closure, variables: (Syn | undefined)[], suffix: number): void {
  for (const v of variables) if (v && v.text !== '_' && !names.has(v.text)) names.set(v.text, `${v.text}$${suffix}`);
}

/** New name of a variable, declared by the closure or by one around it. */
function nameIn(closure: Closure | null, name: string): string | undefined {
  for (let c = closure; c; c = c.outer) if (c.names.has(name)) return c.names.get(name);
  return undefined;
}

/** How one language spells the constructs that add complexity. */
export interface ComplexityRules {
  /** Constructs that add a path and cost more the deeper they are nested. */
  branches: Set<string>;
  /** Alternatives of a branch: one more path, without a nesting penalty. */
  alternatives: Set<string>;
  /** Nodes whose content counts as one level deeper. */
  nests: Set<string>;
  /** Functions measured on their own. */
  separate: Set<string>;
  logical: Set<string>;
}

/** Cyclomatic complexity, and cognitive complexity with a penalty for nesting. */
export function complexityOf(body: Syn | undefined, rules: ComplexityRules): { cyclomatic: number; cognitive: number } {
  let cyclomatic = 1, cognitive = 0;
  const stack: { n: Syn; depth: number }[] = body ? [{ n: body, depth: 0 }] : [];
  while (stack.length) {
    const { n, depth } = stack.pop()!;
    if (n !== body && rules.separate.has(n.type)) continue;
    const effort = effortOf(n, depth, rules);
    if (effort !== undefined) { cyclomatic++; cognitive += effort; }
    const deeper = rules.nests.has(n.type) && !isElseIf(n) ? depth + 1 : depth;
    for (const c of n.children) stack.push({ n: c, depth: deeper });
  }
  return { cyclomatic, cognitive };
}

/** Cognitive cost of a node that adds a path; undefined for nodes that add none. */
function effortOf(n: Syn, depth: number, rules: ComplexityRules): number | undefined {
  if (rules.branches.has(n.type)) return isElseIf(n) ? 1 : 1 + depth;
  if (rules.alternatives.has(n.type)) return 1;
  if (!n.named && rules.logical.has(n.type)) return continuesLogical(n) ? 0 : 1;
  return undefined;
}

/** `else if`, which most grammars nest as an if inside the alternative of another, with or without a node for the `else`. */
const isElseIf = (n: Syn): boolean => /^if_(statement|expression)$/.test(n.type) && (n.field === 'alternative' || n.parent?.type === 'else_clause');

/** True when the operator repeats the one of its left operand, as in `a && b && c`. */
const continuesLogical = (op: Syn): boolean => !!child(op.parent!, 'left')?.children.some((c) => !c.named && c.type === op.type);

// ---------------------------------------------------------------- shared by the tree parsers

/** How deep an expression is followed when reading a string or a type; only generated code nests deeper. */
export const MAX_DEPTH = 200;
const MAX_ALTERNATIVES = 4;

// Chains: `self.repo.find(x)[0].name` is recorded as "self.repo.find()[].name".

/** One step from the end of an expression towards its start: the text so far and what remains, or the start itself. */
type ChainLink = { start: string } | { tail: string; next: Syn | undefined };
type ChainRule = (n: Syn, tail: string) => ChainLink | undefined;
export type ChainRules = ReadonlyMap<string, ChainRule>;

export const chainStart: ChainRule = (n) => ({ start: n.text });
/** Brackets and the like, which add nothing to the chain. */
export const chainInner: ChainRule = (n, tail) => ({ tail, next: namedChildren(n)[0] });
/** Adds `part` and goes on with the child in `field`. */
export const chainStep = (part: (n: Syn) => string, field: string): ChainRule => (n, tail) => ({ tail: part(n) + tail, next: child(n, field) });

const CHAIN_LIMIT = 36;

/** Undefined when the expression does not start with something the rules know, such as a name. */
export function readChain(node: Syn | undefined, rules: ChainRules): string | undefined {
  let tail = '';
  let n = node;
  for (let i = 0; n && i < CHAIN_LIMIT; i++) {
    const link = rules.get(n.type)?.(n, tail);
    if (!link) return undefined;
    if ('start' in link) return link.start + tail;
    ({ tail, next: n } = link);
  }
  return undefined;
}

/** The type of each variable of one scope: the declared type, or else what is assigned to it (see `TypeText`). */
export class VarTypes {
  private readonly declared = new Set<string>();
  private readonly types = new Map<string, string>();
  constructor(private readonly outer?: VarTypes) {}
  declare(name: string, type: string | undefined): void {
    this.types.set(name, type || '?');
    this.declared.add(name);
  }
  assign(name: string, type: string | undefined): void {
    if (this.declared.has(name)) return;
    const known = this.types.get(name);
    if (!known && type) { this.types.set(name, type); return; }
    const all = new Set([...(known ?? '?').split('|'), ...(type ?? '?').split('|')]);
    this.types.set(name, all.has('?') || all.size > MAX_ALTERNATIVES ? '?' : [...all].join('|'));
  }
  /** Looks in this scope, then in the ones around it. */
  lookup(name: string): string | undefined {
    for (let s: VarTypes | undefined = this; s; s = s.outer) {
      const t = s.types.get(name);
      if (t) return t;
    }
    return undefined;
  }
  /** Plain copy of this scope for the IR; undefined when empty. */
  record(): Record<string, string> | undefined {
    return this.types.size ? Object.fromEntries([...this.types].slice(0, 400)) : undefined;
  }
}

/** Applies `change` to each alternative of a type; undefined when that fails for any of them. */
export function mapType(type: string | undefined, change: (t: string) => string | undefined): string | undefined {
  if (!type || type === '?') return undefined;
  const changed = type.split('|').map((t) => {
    const suggested = t.startsWith('~');
    const r = change(suggested ? t.slice(1) : t);
    return r && (suggested ? `~${r}` : r);
  });
  return changed.every(Boolean) ? changed.join('|') : undefined;
}

/** Type of one item of a collection. */
export const elementOf = (type: string | undefined): string | undefined =>
  mapType(type, (t) => (t.startsWith('[]') ? t.slice(2) : t.startsWith('=') ? `${t}[]` : undefined));

/** The source with the given nodes blanked out, keeping offsets and lines. */
export function blankOut(text: string, nodes: Syn[]): string {
  let out = '', at = 0;
  for (const n of nodes) {
    if (n.start < at) continue;
    out += text.slice(at, n.start) + n.text.replace(/[^\n]/g, ' ');
    at = n.end;
  }
  return out + text.slice(at);
}

/** Number of lines that hold part of one of the given comments. */
export function commentLineCount(comments: Syn[]): number {
  const lines = new Set<number>();
  for (const c of comments) for (let l = c.line; l <= c.endLine; l++) lines.add(l);
  return lines.size;
}

/** Joins URL parts with single slashes. */
export function joinUrl(...parts: string[]): string {
  const s = `/${parts.join('/')}`.replace(/\/+/g, '/');
  return s.length > 1 ? s.replace(/\/$/, '') : s;
}

export const syntaxErrorNote = (line: number): string => `Syntax error near line ${line}; the rest of the file was still analysed`;
