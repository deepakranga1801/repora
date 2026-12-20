import type { ParsedFile, SymbolInfo, SymbolKind } from '../ir.js';
import { normalizeUrl, type PatternRule } from './common.js';
import { Declarations, plainFacts, type TypeScope } from './declare.js';
import { TRANSPARENT, boundsOf, chainRules, pathOfType, pathText, rustChain, rustString, rustType, segments, typeName, valueType, type RustAttribute, type RustFile } from './rust-base.js';
import { rustAttributeRoute, rustMounts, rustRoutes } from './rust-routes.js';
import { VarTypes, child, elementOf, isolateClosures, namedChildren, ofType, parseTree, syntaxErrorNote, walk, walkScoped, type ClosureRules, type ComplexityRules, type Syn } from './syntax.js';

/** Rust, read from its syntax tree. Frameworks: axum, actix-web and Rocket; models of Diesel, SQLx and SeaORM. */

const RUST_COMPLEXITY: ComplexityRules = {
  branches: new Set(['if_expression', 'for_expression', 'while_expression', 'loop_expression', 'match_expression']),
  alternatives: new Set(['match_arm']),
  nests: new Set(['if_expression', 'for_expression', 'while_expression', 'loop_expression', 'match_expression', 'closure_expression']),
  separate: new Set(['function_item', 'impl_item', 'mod_item', 'trait_item']),
  logical: new Set(['&&', '||']),
};

const RUST_CLOSURES: ClosureRules = {
  isClosure: (n) => n.type === 'closure_expression',
  declares: (n) => {
    if (n.type === 'closure_parameters') return namedChildren(n).flatMap((p) => patternNames(p.type === 'parameter' ? child(p, 'pattern') : p));
    return n.type === 'let_declaration' ? patternNames(child(n, 'pattern')) : [];
  },
  isVariable: ({ parent }) => !/^(scoped_identifier|macro_invocation|attribute)$/.test(parent!.type),
};

const RUST_SECURITY: PatternRule[] = [
  { re: /\b(?:query|execute|query_as|sql_query)\w*(?:::<[^>]*>)?\s*\(\s*&?\s*format!\s*\(/, rule: 'sql-string-interpolation', message: 'SQL built with format! (injection risk)', severity: 'high', category: 'injection' },
  { re: /\bCommand::new\s*\(/, rule: 'command-execution', message: 'Executes OS processes', severity: 'medium', category: 'exec' },
  { re: /danger_accept_invalid_(?:certs|hostnames)\s*\(\s*true/, rule: 'tls-verification-disabled', message: 'TLS verification disabled', severity: 'high', category: 'config' },
  { re: /\b(?:Md5|Sha1)::(?:new|digest)\b|\bmd5::compute\b/, rule: 'weak-hash', message: 'Weak hash algorithm', severity: 'low', category: 'crypto' },
  { re: /CorsLayer::(?:permissive|very_permissive)\(\)|Cors::permissive\(\)/, rule: 'permissive-cors', message: 'CORS allows any origin', severity: 'low', category: 'config' },
];

interface Scope {
  type: TypeScope | null;
  /** Name of the type whose members are being read, also when it is declared in another file. */
  owner: string | null;
  sym: SymbolInfo | null;
  vars: VarTypes;
  /** Bounds of type parameters: `S` in `fn run<S: Store>()` stands for `Store`. */
  bounds: Map<string, Syn>;
  /** How many `mod name { … }` are around. */
  inline: number;
}

export function parseRust(text: string, _rel: string, out: ParsedFile): void {
  const { root, errorLine } = parseTree('rust', text);
  if (errorLine !== undefined) out.parseErrors.push(syntaxErrorNote(errorLine));
  isolateClosures(root, RUST_CLOSURES);
  const f: RustFile = { out, decl: new Declarations(out), known: new Set(), chains: new Map(), implicitImports: new Set(), routeCalls: [], framework: frameworkOf(text) };
  f.chains = chainRules(f);
  prepare(f, root);
  walkScoped<Scope>(root, { type: null, owner: null, sym: null, vars: new VarTypes(), bounds: new Map(), inline: 0 }, (n, scope) => visit(f, n, scope));
  rustRoutes(f);
  f.decl.finish();
  plainFacts(out, text, root, RUST_SECURITY, /\b(?:jsonwebtoken|argon2|bcrypt|oauth2|Authorization|Bearer|password_hash|axum_login|actix_identity)\b/);
}

function frameworkOf(text: string): string {
  if (/\bactix_web\b/.test(text)) return 'actix';
  return /\brocket\b/.test(text) ? 'rocket' : 'axum';
}

/** Notes the names that are imported, and writes out `Self`. */
function prepare(f: RustFile, root: Syn): void {
  walk(root, (n) => {
    if (n.type === 'mod_item') f.known.add(child(n, 'name')!.text);
    if (n.type === 'use_declaration') for (const u of usesIn(child(n, 'argument'), [])) f.known.add(u.local);
    if (n.text === 'Self' && !n.children.length) n.alias = ownerOf(n) ?? 'Self';
  });
}

function ownerOf(n: Syn): string | undefined {
  for (let p = n.parent; p; p = p.parent) {
    if (p.type === 'impl_item') return typeName(child(p, 'type'));
    if (/^(trait|struct|enum)_item$/.test(p.type)) return child(p, 'name')?.text;
  }
  return undefined;
}

// ===================================================================== patterns

const isName = (n: Syn): boolean => n.type === 'identifier' || n.type === 'shorthand_field_identifier';

/** The variables that a pattern declares. */
function patternNames(pattern: Syn | undefined): Syn[] {
  const names: Syn[] = [];
  walk(pattern, (n) => {
    if (isName(n) && n.field !== 'type' && !/^(scoped_identifier)$/.test(n.parent?.type ?? '') && !/^[A-Z]/.test(n.text)) names.push(n);
  });
  return names;
}

/** Declares the variables of a pattern that is matched against a value of the given type. */
function bindPattern(pattern: Syn | undefined, type: string | undefined, vars: VarTypes): void {
  if (!pattern) return;
  if (isName(pattern)) { if (!/^[A-Z]/.test(pattern.text)) vars.assign(pattern.text, type); return; }
  if (/^(mut_pattern|ref_pattern|reference_pattern|match_pattern)$/.test(pattern.type)) { bindPattern(namedChildren(pattern).find((c) => c.type !== 'mutable_specifier'), type, vars); return; }
  const inner = namedChildren(pattern).filter((c) => c.field !== 'type');
  const wrapper = pattern.type === 'tuple_struct_pattern' && inner.length === 1 ? segments(child(pattern, 'type')).pop()! : '';
  if (/^(Some|Ok)$/.test(wrapper)) bindPattern(inner[0], elementOf(type), vars);
  else if (TRANSPARENT.has(wrapper)) bindPattern(inner[0], type, vars);
  else for (const name of patternNames(pattern)) vars.assign(name.text, undefined);
}

// ===================================================================== the walk

const VISITORS = new Map<string, (f: RustFile, n: Syn, scope: Scope) => Scope | void>([
  ['use_declaration', useDeclaration], ['mod_item', modItem], ['extern_crate_declaration', (f, n) => { const name = child(n, 'name')?.text; if (name) addImport(f, [name], name, n); }],
  ['struct_item', declareType], ['enum_item', declareType], ['union_item', declareType], ['trait_item', declareType],
  ['impl_item', implItem], ['function_item', declareFunction], ['function_signature_item', signature],
  ['type_item', (f, n, { bounds }) => alias(f, n, bounds)],
  ['static_item', constant], ['const_item', constant],
  ['let_declaration', (f, n, { vars, bounds }) => bindPattern(child(n, 'pattern'), rustType(f, child(n, 'type'), bounds) ?? valueType(f, child(n, 'value'), vars), vars)],
  ['let_condition', (f, n, { vars }) => bindPattern(child(n, 'pattern'), valueType(f, child(n, 'value'), vars), vars)],
  ['match_arm', (f, n, { vars }) => bindPattern(child(n, 'pattern'), valueType(f, child(n.parent!.parent!, 'value'), vars), vars)],
  ['for_expression', (f, n, { vars }) => bindPattern(child(n, 'pattern'), elementOf(valueType(f, child(n, 'value'), vars)), vars)],
  ['closure_expression', closureParameters],
  ['call_expression', call],
  ['struct_expression', (f, n, { sym }) => { const name = pathOfType(f, child(n, 'name')); if (name) sym?.calls.push(name); }],
  ['macro_invocation', macro],
]);

function visit(f: RustFile, n: Syn, scope: Scope): Scope {
  return (VISITORS.get(n.type)?.(f, n, scope) as Scope | undefined) ?? scope;
}

// ---------------------------------------------------------------- imports

interface Use { path: string[]; local: string; line: number }

/** The single names that a `use` tree imports; `*` for everything. */
function usesIn(n: Syn | undefined, before: string[]): Use[] {
  if (!n) return [];
  switch (n.type) {
    case 'use_as_clause': { const path = [...before, ...segments(child(n, 'path'))]; return [{ path, local: child(n, 'alias')?.text ?? '_', line: n.line }]; }
    case 'scoped_use_list': return namedChildren(child(n, 'list')).flatMap((u) => usesIn(u, [...before, ...segments(child(n, 'path'))]));
    case 'use_list': return namedChildren(n).flatMap((u) => usesIn(u, before));
    case 'use_wildcard': return [{ path: [...before, ...segments(namedChildren(n)[0])], local: '*', line: n.line }];
    case 'self': return [{ path: before.length ? before : ['self'], local: before[before.length - 1] ?? 'self', line: n.line }];
    default: { const path = [...before, ...segments(n)]; return path.length ? [{ path, local: path[path.length - 1], line: n.line }] : []; }
  }
}

function addImport(f: RustFile, path: string[], local: string, n: { line: number }, reexport = false): void {
  f.out.imports.push({ specifier: path.join('::'), kind: reexport ? 'reexport' : 'use', locals: { [local]: local === '*' ? '*' : path[path.length - 1] }, line: n.line });
}

function useDeclaration(f: RustFile, n: Syn, { inline }: Scope): void {
  const isPublic = ofType(n, 'visibility_modifier').length > 0;
  for (const u of usesIn(child(n, 'argument'), [])) {
    let { path } = u, depth = inline;
    // inside `mod tests { … }`, `super` is the file itself
    while (depth > 0 && /^(super|self)$/.test(path[0])) { if (path[0] === 'super') depth--; path = path.slice(1); }
    if (path.length && path[0] !== u.local) addImport(f, path, u.local, u, isPublic);
    else if (path.length === 1 && inline === 0) addImport(f, path, u.local, u, isPublic);
  }
}

function modItem(f: RustFile, n: Syn, scope: Scope): Scope | void {
  const name = child(n, 'name')!.text;
  if (child(n, 'body')) {
    if (attributesOf(n).some((a) => a.name === 'cfg' && /\btest\b/.test(a.text))) f.out.flags.push('inline-tests');
    return { ...scope, inline: scope.inline + 1 };
  }
  const path = rustString(attributesOf(n).find((a) => a.name === 'path')?.args);
  f.out.imports.push({ specifier: path ? `file:${path}` : `mod:${name}`, kind: 'static', locals: { [name]: '*' }, line: n.line });
}

/** The attributes written above a declaration. */
export function attributesOf(n: Syn): RustAttribute[] {
  const found: RustAttribute[] = [];
  const around = n.parent?.children ?? [];
  for (let i = around.indexOf(n) - 1; i >= 0 && /^(attribute_item|line_comment|block_comment)$/.test(around[i].type); i--) {
    const a = ofType(around[i], 'attribute')[0];
    if (a) found.unshift({ name: segments(namedChildren(a)[0]).pop() ?? '', args: child(a, 'arguments') ?? child(a, 'value'), text: a.text });
  }
  return found;
}

// ---------------------------------------------------------------- types

function structKind(name: string, attributes: RustAttribute[]): SymbolKind {
  if (MODEL_DERIVE.test(derives(attributes))) return 'model';
  if (/Service$/.test(name)) return 'service';
  return /(Repository|Repo)$/.test(name) ? 'repository' : 'struct';
}

const MODEL_DERIVE = /\b(Queryable|FromRow|DeriveEntityModel)\b/;
const derives = (attributes: RustAttribute[]): string => attributes.filter((a) => a.name === 'derive').map((a) => a.text).join(' ');

function declareType(f: RustFile, n: Syn, scope: Scope): Scope {
  const name = child(n, 'name')!.text, keyword = n.type.replace('_item', '');
  const attributes = attributesOf(n), body = child(n, 'body'), bounds = boundsOf(n, scope.bounds);
  const supers = keyword === 'trait' ? namedChildren(child(n, 'bounds')).filter((b) => b.type !== 'lifetime').map(typeName).filter((b): b is string => !!b) : [];
  const type = f.decl.type(n, {
    name, keyword, kind: keyword === 'trait' ? 'trait' : keyword === 'enum' ? 'enum' : structKind(name, attributes),
    exported: ofType(n, 'visibility_modifier').length > 0, extends: supers, heritage: supers.length ? `: ${supers.join(' + ')}` : '', decorators: attributes.map((a) => a.name),
  });
  if (keyword !== 'enum') structFields(f, body, type, bounds);
  if (type.sym.kind === 'model') model(f, type, attributes, body);
  return { ...scope, type, owner: name, sym: null, vars: type.fields, bounds };
}

function structFields(f: RustFile, body: Syn | undefined, type: TypeScope, bounds: Map<string, Syn>): void {
  if (body?.type === 'ordered_field_declaration_list') {
    body.children.filter((c) => c.field === 'type').forEach((t, i) => type.fields.declare(String(i), rustType(f, t, bounds)));
    return;
  }
  for (const field of ofType(body, 'field_declaration')) type.fields.declare(child(field, 'name')!.text, rustType(f, child(field, 'type'), bounds));
}

function model({ out }: RustFile, { sym }: TypeScope, attributes: RustAttribute[], body: Syn | undefined): void {
  const all = attributes.map((a) => a.text).join(' ');
  const orm = /DeriveEntityModel/.test(all) ? 'sea-orm' : /Queryable/.test(all) ? 'diesel' : 'sqlx';
  out.models.push({ name: sym.name, line: sym.line, orm, table: all.match(/table_name\s*=\s*"?([\w.]+)/)?.[1], relations: [], fields: ofType(body, 'field_declaration').map((d) => child(d, 'name')!.text) });
}

/** `impl Type` and `impl Trait for Type`. */
function implItem(f: RustFile, n: Syn, scope: Scope): Scope {
  const owner = typeName(child(n, 'type')) ?? null;
  const type = f.decl.types.find((t) => t.sym.name === owner) ?? null;
  const trait = child(n, 'trait'), name = trait && pathOfType(f, trait.type === 'generic_type' ? child(trait, 'type') : trait);
  if (type && name && !type.sym.implements!.includes(name)) type.sym.implements!.push(name);
  return { ...scope, type, owner, sym: null, vars: type?.fields ?? new VarTypes(), bounds: boundsOf(n, scope.bounds) };
}

function alias(f: RustFile, n: Syn, bounds: Map<string, Syn>): void {
  const target = rustType(f, child(n, 'type'), bounds);
  if (target && !n.parent?.type.startsWith('declaration')) ((f.out.meta.aliases ??= {}) as Record<string, string>)[child(n, 'name')!.text] = target;
}

function constant(f: RustFile, n: Syn, { sym, bounds }: Scope): void {
  const name = child(n, 'name')?.text, type = rustType(f, child(n, 'type'), bounds);
  if (name && type && !sym) (f.out.vars ??= {})[name] = type;
}

// ---------------------------------------------------------------- functions

const parametersOf = (n: Syn): Syn[] => namedChildren(child(n, 'parameters')).filter((p) => p.type === 'parameter');

/** A method that a trait declares without a body. */
function signature(f: RustFile, n: Syn, { type, bounds }: Scope): void {
  if (type) type.abstracts[child(n, 'name')!.text] = rustType(f, child(n, 'return_type'), bounds) ?? '?';
}

function declareFunction(f: RustFile, n: Syn, scope: Scope): Scope {
  const name = child(n, 'name')!.text, attributes = attributesOf(n), params = parametersOf(n), bounds = boundsOf(n, scope.bounds);
  const nested = scope.sym !== null;
  const returns = child(n, 'return_type');
  const { sym, vars } = f.decl.callable(n, RUST_COMPLEXITY, {
    name, parent: nested ? undefined : scope.owner ?? undefined, params: params.length, returns: rustType(f, returns, bounds),
    signature: `${ofType(n, 'function_modifiers')[0]?.text ?? ''} fn ${name}${child(n, 'parameters')!.text}${returns ? ` -> ${returns.text}` : ''}`,
    exported: ofType(n, 'visibility_modifier').length > 0, decorators: attributes.map((a) => a.name), async: /\basync\b/.test(ofType(n, 'function_modifiers')[0]?.text ?? ''),
  });
  for (const p of params) bindPattern(child(p, 'pattern'), rustType(f, child(p, 'type'), bounds), vars);
  if (name === 'main' && !scope.owner && scope.inline === 0) f.out.flags.push('entry');
  for (const a of attributes) rustAttributeRoute(f, sym, a);
  return { ...scope, type: null, owner: null, sym, vars, bounds };
}

/** Methods that hand each item of a collection, or the value inside an Option or Result, to a closure. */
function closureParameters(f: RustFile, n: Syn, { vars, bounds }: Scope): void {
  const around = n.parent?.parent;
  const receiver = around?.type === 'call_expression' ? child(child(around, 'function'), 'value') : undefined;
  const params = namedChildren(child(n, 'parameters'));
  for (const p of params) {
    if (p.type === 'parameter') bindPattern(child(p, 'pattern'), rustType(f, child(p, 'type'), bounds), vars);
    else bindPattern(p, params.length === 1 ? elementOf(valueType(f, receiver, vars)) : undefined, vars);
  }
}

// ---------------------------------------------------------------- calls

function call(f: RustFile, n: Syn, { sym }: Scope): void {
  const fn = child(n, 'function'), target = fn?.type === 'generic_function' ? child(fn, 'function') : fn;
  const chain = rustChain(f, target);
  if (chain && !/^(Some|Ok|Err|None)$/.test(chain)) sym?.calls.push(chain);
  const args = namedChildren(child(n, 'arguments'));
  // functions passed by name, as in `.map(Order::from_row)`
  for (const a of args) if (a.type === 'scoped_identifier') { const passed = rustChain(f, a); if (passed) sym?.calls.push(passed); }
  if (!sym) return;
  rustMounts(f, n, sym);
  httpRequest(f, n, target, args);
}

const HTTP_VERB = /^(get|post|put|patch|delete|head)$/;

/** `reqwest::get(url)` and `client.get(url)`. */
function httpRequest(f: RustFile, n: Syn, fn: Syn | undefined, args: Syn[]): void {
  const verb = (child(fn, 'field') ?? child(fn, 'name'))?.text ?? '';
  const receiver = (child(fn, 'value') ?? child(fn, 'path'))?.text ?? '';
  if (!HTTP_VERB.test(verb) || !/client|http|reqwest|ureq|surf/i.test(receiver)) return;
  const nu = normalizeUrl(urlText(args[0]) ?? '');
  if (nu) f.out.httpCalls.push({ method: verb.toUpperCase(), url: nu.url, host: nu.host, line: n.line, client: /ureq|surf/.test(receiver) ? receiver : 'reqwest', dynamic: nu.dynamic });
}

/** A URL, also one built with `format!`, where what is filled in becomes ":param". */
function urlText(n: Syn | undefined): string | undefined {
  if (n?.type === 'reference_expression') return urlText(child(n, 'value'));
  if (n?.type !== 'macro_invocation') return rustString(n);
  return child(n, 'macro')?.text === 'format' ? rustString(namedChildren(ofType(n, 'token_tree')[0])[0])?.replace(/\{[^}]*\}/g, ':param') : undefined;
}

/** Calls inside a macro such as `assert_eq!(…)`, whose arguments the grammar leaves as separate tokens. */
function macro(f: RustFile, n: Syn, { sym }: Scope): void {
  const name = child(n, 'macro')?.text ?? '';
  rustMounts(f, n, sym);
  if (!sym || /^(macro_rules|quote|quote_spanned|stringify)$/.test(name)) return;
  walk(ofType(n, 'token_tree')[0], (t) => {
    if (t.type !== 'token_tree' || !t.text.startsWith('(')) return;
    const chain = tokensBefore(t);
    if (chain) sym.calls.push(chain);
  });
}

/** `Foo::new` or `self.repo.find`, read backwards from the arguments after it. */
function tokensBefore(args: Syn): string | undefined {
  const tokens = args.parent!.children, parts: string[] = [];
  let i = tokens.indexOf(args) - 1;
  for (; i >= 0; i -= 2) {
    if (!/^(identifier|self)$/.test(tokens[i].type)) return undefined;
    parts.unshift(tokens[i].text);
    if (tokens[i - 1]?.text !== '.' && tokens[i - 1]?.text !== '::') break;
  }
  return parts.length && !/^(Some|Ok|Err)$/.test(parts[0]) ? parts.join('.') : undefined;
}
