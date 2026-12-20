import type { ParsedFile, SymbolInfo } from '../ir.js';
import type { Declarations } from './declare.js';
import { VarTypes, chainInner, chainStart, chainStep, child, namedChildren, ofType, readChain, type ChainRules, type Syn } from './syntax.js';

/** Reading Rust paths, types and expressions: shared by the parser and by what it knows of web frameworks. */

/** A call that adds routes, kept until the whole function has been read. */
export interface RouteCall { n: Syn; sym: SymbolInfo }

export interface RustAttribute { name: string; args: Syn | undefined; text: string }

export interface RustFile {
  out: ParsedFile;
  decl: Declarations;
  /** Names that `use` and `mod` bring into the file. */
  known: Set<string>;
  chains: ChainRules;
  /** Paths already recorded as imports (see `pathText`). */
  implicitImports: Set<string>;
  routeCalls: RouteCall[];
  framework: string;
}

/** How many `mod name { … }` are around a node. */
export function inlineOf(n: Syn): number {
  let depth = 0;
  for (let p = n.parent; p; p = p.parent) if (p.type === 'mod_item') depth++;
  return depth;
}

// ===================================================================== paths, types and expressions

/** `a::b::<T>::c` as its names. */
export function segments(n: Syn | undefined): string[] {
  if (!n) return [];
  if (/^scoped_(type_)?identifier$/.test(n.type)) return [...segments(child(n, 'path')), ...segments(child(n, 'name'))];
  if (n.type === 'generic_type' || n.type === 'generic_type_with_turbofish') return segments(child(n, 'type'));
  return n.type === 'bracketed_type' ? segments(namedChildren(n)[0]) : [n.text];
}

const PRIMITIVE = /^(?:[iu](?:8|16|32|64|128|size)|f32|f64|bool|char|str)$/;

/**
 * A path as the first part of a chain. One that names a module directly, such as `crate::auth::check`, counts as an
 * import of its own, so that it can be followed to the file.
 */
export function pathText(f: RustFile, n: Syn): string | undefined {
  let path = segments(n);
  let inline = /^(super|self)$/.test(path[0]) ? inlineOf(n) : 0;
  while (path.length > 1 && (path[0] === 'self' || (path[0] === 'super' && inline > 0))) { if (path[0] === 'super') inline--; path = path.slice(1); }
  if (path.length < 2) return path[0];
  if (PRIMITIVE.test(path[0])) return undefined;
  const absolute = path[0] === 'crate' || path[0] === 'super';
  if (!absolute && (/^[A-Z]/.test(path[0]) || f.known.has(path[0]))) return path.join('.');
  const type = path.findIndex((s) => /^[A-Z]/.test(s));
  const upTo = type < 0 ? path.length : type + 1;
  const specifier = path.slice(0, upTo).join('::');
  if (!f.implicitImports.has(specifier)) {
    f.implicitImports.add(specifier);
    f.out.imports.push({ specifier, kind: 'use', locals: { [specifier]: path[upTo - 1] }, line: n.line });
  }
  return [specifier, ...path.slice(upTo)].join('.');
}

/** Wrappers that a value can be used through as if they were not there. */
export const TRANSPARENT = new Set(['Box', 'Arc', 'Rc', 'Ref', 'RefMut', 'MutexGuard', 'RefCell', 'Cell', 'Pin', 'Cow', 'State', 'Data', 'Extension', 'Json', 'Form', 'Query', 'Path', 'Lazy', 'LazyLock']);
/** Types that hold one or more values of another type, which a method or `?` takes out. */
const CONTAINERS = new Set(['Vec', 'VecDeque', 'Option', 'Result', 'HashSet', 'BTreeSet', 'Mutex', 'RwLock', 'OnceCell', 'OnceLock', 'LinkedList', 'IndexSet', 'Weak']);
const MAPS = new Set(['HashMap', 'BTreeMap', 'DashMap', 'IndexMap']);
const INNER_TYPES = new Set(['reference_type', 'pointer_type', 'dynamic_type', 'abstract_type', 'bounded_type', 'removed_trait_bound', 'higher_ranked_trait_bound']);

export const typeName = (n: Syn | undefined): string | undefined => segments(n?.type === 'reference_type' ? child(n, 'type') : n).pop();

/** A declared type for the IR; undefined for primitives, tuples and unbounded type parameters. */
export function rustType(f: RustFile, n: Syn | undefined, bounds: Map<string, Syn>, depth = 0): string | undefined {
  if (!n || depth > 20) return undefined;
  if (INNER_TYPES.has(n.type)) return rustType(f, child(n, 'type') ?? child(n, 'trait') ?? namedChildren(n).find((c) => c.type !== 'lifetime'), bounds, depth + 1);
  if (n.type === 'array_type') return listOf(rustType(f, child(n, 'element'), bounds, depth + 1));
  if (n.type === 'generic_type') return genericType(f, n, bounds, depth);
  if (n.type === 'type_identifier') return bounds.has(n.text) ? rustType(f, bounds.get(n.text), bounds, depth + 5) : n.text;
  return n.type === 'scoped_type_identifier' ? pathText(f, n) : undefined;
}

const listOf = (item: string | undefined): string | undefined => item && `[]${item}`;

function genericType(f: RustFile, n: Syn, bounds: Map<string, Syn>, depth: number): string | undefined {
  const name = typeName(n)!;
  const args = namedChildren(child(n, 'type_arguments')).filter((a) => a.type !== 'lifetime');
  if (TRANSPARENT.has(name)) return rustType(f, args[0], bounds, depth + 1);
  if (CONTAINERS.has(name)) return listOf(rustType(f, args[0], bounds, depth + 1));
  if (MAPS.has(name)) return listOf(rustType(f, args[1], bounds, depth + 1));
  return rustType(f, child(n, 'type'), bounds, depth + 1);
}

export function boundsOf(n: Syn, outer: Map<string, Syn>): Map<string, Syn> {
  const bounds = new Map(outer);
  const add = (name: Syn | undefined, list: Syn | undefined) => {
    const bound = namedChildren(list).find((b) => b.type !== 'lifetime');
    if (name && bound) bounds.set(name.text, bound);
  };
  for (const p of namedChildren(child(n, 'type_parameters'))) add(child(p, 'name') ?? child(p, 'left'), child(p, 'bounds'));
  for (const p of namedChildren(ofType(n, 'where_clause')[0])) add(child(p, 'left'), child(p, 'bounds'));
  return bounds;
}

/** Functions that wrap their argument without changing how it is used. */
const WRAPPER_CALL = /^(?:Box|Arc|Rc|RefCell|Cell|Pin|Data)\.(?:new|clone|from|pin)$|^(?:Some|Ok)$/;

export function chainRules(f: RustFile): ChainRules {
  const path = (n: Syn) => { const start = pathText(f, n); return start ? { start } : undefined; };
  return new Map([
    ['identifier', chainStart], ['self', chainStart], ['type_identifier', chainStart],
    ['scoped_identifier', path],
    ['field_expression', chainStep((n) => `.${child(n, 'field')?.text ?? ''}`, 'value')],
    ['index_expression', (n, tail) => ({ tail: `[]${tail}`, next: namedChildren(n)[0] })],
    ['try_expression', (n, tail) => ({ tail: `[]${tail}`, next: namedChildren(n)[0] })],
    ['await_expression', chainInner], ['parenthesized_expression', chainInner], ['unary_expression', chainInner],
    ['reference_expression', (n, tail) => ({ tail, next: child(n, 'value') })],
    ['generic_function', (n, tail) => ({ tail, next: child(n, 'function') })],
    ['call_expression', (n, tail) => {
      const fn = child(n, 'function'), arg = namedChildren(child(n, 'arguments'))[0];
      if (arg && fn && WRAPPER_CALL.test(segments(fn).join('.'))) return { tail, next: arg };
      return { tail: `()${tail}`, next: fn };
    }],
    ['struct_expression', (n) => { const start = pathOfType(f, child(n, 'name')); return start ? { start: `${start}()` } : undefined; }],
  ]);
}

export const pathOfType = (f: RustFile, n: Syn | undefined): string | undefined => (n?.type === 'scoped_type_identifier' ? pathText(f, n) : typeName(n));

export const rustChain = (f: RustFile, n: Syn | undefined): string | undefined => readChain(n, f.chains);

export function valueType(f: RustFile, n: Syn | undefined, vars: VarTypes): string | undefined {
  const chain = rustChain(f, n);
  if (!chain) return undefined;
  return /^[\w$]+$/.test(chain) ? vars.lookup(chain) ?? `=${chain}` : `=${chain}`;
}

/** Text of "a", r"a" or r#"a"#; a `format!` or `concat!` is not followed. */
export function rustString(n: Syn | undefined): string | undefined {
  if (n?.type === 'reference_expression') return rustString(child(n, 'value'));
  if (!n || !/^(raw_)?string_literal$/.test(n.type)) return undefined;
  return n.text.replace(/^[bcr]*#*"|"#*$/g, '');
}
