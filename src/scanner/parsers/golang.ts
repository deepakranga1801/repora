import { containsSecretPattern, looksLikeSecretValue, SECRET_NAME } from '../../utils/redact.js';
import { constantNamed, namesConstants, routePath, withConstants } from '../go-paths.js';
import { plainName, type ParsedFile, type SymbolInfo, type SymbolKind } from '../ir.js';
import { LineIndex, normalizeUrl, scanPatterns, snippetSignature, type PatternRule } from './common.js';
import { VarTypes, blankOut, chainInner, chainStart, chainStep, child, MAX_DEPTH, commentLineCount, complexityOf, elementOf, isolateClosures, namedChildren, ofType, parseTree, readChain, syntaxErrorNote, walk, walkScoped, type ChainRules, type ClosureRules, type ComplexityRules, type Syn } from './syntax.js';

/** Go, read from its syntax tree. Frameworks: net/http, gin, echo, chi, fiber, gorm, bun, sqlx. */

const GO_SECURITY: PatternRule[] = [
  { re: /exec\.Command\s*\(/, rule: 'command-execution', message: 'Executes OS processes', severity: 'medium', category: 'exec' },
  { re: /\b(md5|sha1)\.(New|Sum)/, rule: 'weak-hash', message: 'Weak hash algorithm', severity: 'low', category: 'crypto' },
  { re: /InsecureSkipVerify\s*:\s*true/, rule: 'tls-verification-disabled', message: 'TLS verification disabled', severity: 'high', category: 'config' },
  { re: /\.(Query|Exec|QueryRow)(Context)?\(\s*(?:ctx\s*,\s*)?fmt\.Sprintf\(/, rule: 'sql-string-interpolation', message: 'SQL built with fmt.Sprintf (injection risk)', severity: 'high', category: 'injection' },
  { re: /template\.HTML\(/, rule: 'raw-html-template', message: 'template.HTML bypasses escaping', severity: 'medium', category: 'xss' },
];

const GO_COMPLEXITY: ComplexityRules = {
  branches: new Set(['if_statement', 'for_statement']),
  alternatives: new Set(['expression_case', 'type_case', 'communication_case']),
  nests: new Set(['if_statement', 'for_statement', 'expression_switch_statement', 'type_switch_statement', 'select_statement', 'func_literal']),
  separate: new Set(),
  logical: new Set(['&&', '||']),
};

const isExported = (name: string): boolean => /^[A-Z]/.test(name);
const PREDECLARED = /^(bool|byte|complex64|complex128|error|float32|float64|int|int8|int16|int32|int64|rune|string|uint|uint8|uint16|uint32|uint64|uintptr|any|comparable)$/;
const BUILTIN_CALL = /^(make|len|append|cap|new|panic|delete|copy|close|recover|print|println|min|max|clear)$/;

/** `new(value)`, added in Go 1.26: the grammar only knows `new(Type)`, so it is shown an ordinary function call. */
const NEW_VALUE = /\bnew\((?=\s*(?:["'`\d!&-]|(?!func\(|struct\b|interface\b|map\[|chan\b)[\w.]+\s*(?:[({+*\/%<>=-]|\[[^\]]*\]\s*[.(])))/g;

const GO_CLOSURES: ClosureRules = {
  isClosure: (n) => n.type === 'func_literal',
  declares: (n) => {
    if (n.type === 'short_var_declaration' || (n.type === 'range_clause' && n.children.some((c) => c.type === ':='))) return ofType(child(n, 'left'), 'identifier');
    if (n.type === 'type_switch_statement') return ofType(child(n, 'alias'), 'identifier');
    return /^(var_spec|parameter_declaration|variadic_parameter_declaration)$/.test(n.type) ? n.children.filter((c) => c.field === 'name') : [];
  },
  isVariable: () => true, // fields, methods and types have node types of their own
};

const OTHER_SYSTEMS = /_(aix|android|darwin|dragonfly|freebsd|illumos|ios|js|netbsd|openbsd|plan9|solaris|wasip1|windows)(_\w+)?\.go$/;
const DEFAULT_TAGS = /^(linux|unix|amd64|gc|cgo|go1(\.\d+)?)$/;

/** A condition without parentheses, such as `1&&!0||0`. */
const FLAT_CONDITION = /^!*[01](?:(?:&&|\|\|)!*[01])*$/;
const isTrueTerm = (term: string): boolean => (term.length % 2 === 1) === term.endsWith('1'); // each `!` turns it around
const holds = (flat: string): boolean => flat.split('||').some((all) => all.split('&&').every(isTrueTerm));

/** Value of a `//go:build` condition on an ordinary Linux machine; undefined when it is malformed. */
function buildCondition(condition: string): boolean | undefined {
  let value = condition.replace(/[\w.]+/g, (tag) => (DEFAULT_TAGS.test(tag) ? '1' : '0')).replace(/\s/g, '');
  for (let last = ''; last !== value;) {
    last = value;
    value = value.replace(/\(([^()]*)\)/g, (group, inner: string) => (FLAT_CONDITION.test(inner) ? String(+holds(inner)) : group));
  }
  return FLAT_CONDITION.test(value) ? holds(value) : undefined;
}

/** Whether a plain build on Linux leaves the file out, judging by its name and its `//go:build` line. */
function isExcludedFromBuild(text: string, rel: string): boolean {
  if (OTHER_SYSTEMS.test(rel.replace(/_test\.go$/, '.go'))) return true;
  const condition = text.match(/^\/\/go:build (.{1,300})$/m)?.[1];
  return !!condition && buildCondition(condition) === false;
}

interface Scope { sym: SymbolInfo | null; vars: VarTypes }

interface GoFile {
  out: ParsedFile;
  /** Package alias → import path. */
  aliases: Map<string, string>;
  /** Text of string constants by name; those of a function by its position and name. */
  constants: Map<string, string>;
  /** Their values, as far as this file tells, once asked for. */
  values: Map<string, string | undefined>;
  /** Router variable → the parts of its path prefix, from `api := r.Group("/api")`. */
  prefixes: Map<string, string[]>;
  /** Variables of each function, by its position. */
  functions: Map<number, VarTypes>;
  locals: Map<SymbolInfo, VarTypes>;
  routeCalls: { n: Syn; scope: Scope }[];
  calls: { n: Syn; chain: string; scope: Scope }[];
}

export function parseGo(text: string, rel: string, out: ParsedFile): void {
  const source = text.endsWith('\n') ? text : `${text}\n`; // the grammar expects a final newline
  const { root, errorLine } = parseTree('go', source, source.replace(NEW_VALUE, 'neW('));
  if (errorLine !== undefined) out.parseErrors.push(syntaxErrorNote(errorLine));
  isolateClosures(root, GO_CLOSURES);
  if (isExcludedFromBuild(text, rel)) out.meta.goExcluded = true;
  const f: GoFile = { out, aliases: new Map(), constants: new Map(), values: new Map(), prefixes: new Map(), functions: new Map(), locals: new Map(), routeCalls: [], calls: [] };
  walk(root, (n) => {
    if (n.type === 'import_spec') importSpec(f, n);
    else if (n.type === 'const_spec') declareConstants(f, n);
  });
  const shared = [...f.constants].filter(([name]) => !name.includes(':')).slice(0, 1000);
  if (shared.length) out.constants = Object.fromEntries(shared);
  out.packageName = namedChildren(ofType(root, 'package_clause')[0])[0]?.text;
  const packageVars = new VarTypes();
  walkScoped<Scope>(root, { sym: null, vars: packageVars }, (n, scope) => visit(f, n, scope));
  for (const [sym, vars] of f.locals) sym.typing!.vars = vars.record();
  out.vars = packageVars.record();
  for (const { n, scope } of f.routeCalls) routeCall(f, n, scope);
  for (const c of f.calls) passedRouter(f, c.n, c.chain, c.scope);
  fileFacts(f, text, root);
}

// ===================================================================== reading expressions and types

const collectionOf = (item: Syn | undefined): string | undefined => { const type = goType(item); return type && `[]${type}`; };
const TYPE_READERS = new Map<string, (n: Syn) => string | undefined>([
  ['type_identifier', (n) => (PREDECLARED.test(n.text) ? undefined : n.text)],
  ['qualified_type', (n) => n.text.replace(/\s/g, '')],
  ['pointer_type', (n) => goType(namedChildren(n)[0])], ['parenthesized_type', (n) => goType(namedChildren(n)[0])],
  ['generic_type', (n) => goType(child(n, 'type'))],
  ['slice_type', (n) => collectionOf(child(n, 'element'))], ['array_type', (n) => collectionOf(child(n, 'element'))], ['implicit_length_array_type', (n) => collectionOf(child(n, 'element'))],
  ['map_type', (n) => collectionOf(child(n, 'value'))], ['channel_type', (n) => collectionOf(child(n, 'value'))],
]);

/** A type for the IR, seen through pointers; undefined for predeclared and anonymous types. */
function goType(n: Syn | undefined): string | undefined {
  return n && TYPE_READERS.get(n.type)?.(n);
}

/** `User{…}`, `x.(User)` and `User(x)` all give a User. */
const typedStart = (n: Syn): { start: string } | undefined => {
  const t = goType(child(n, 'type'));
  return t && !t.startsWith('[]') ? { start: `${t}()` } : undefined;
};
const CHAIN: ChainRules = new Map([
  ['identifier', chainStart],
  ['selector_expression', chainStep((n) => `.${child(n, 'field')?.text ?? ''}`, 'operand')],
  ['call_expression', chainStep(() => '()', 'function')],
  ['index_expression', (n, tail) => ({ tail: tail.startsWith('()') ? tail : `[]${tail}`, next: child(n, 'operand') })], // `Make[User]()` is a generic call
  ['slice_expression', chainStep(() => '', 'operand')],
  ['unary_expression', (n, tail) => (/^[&*]/.test(n.text) ? { tail, next: child(n, 'operand') } : undefined)],
  ['parenthesized_expression', chainInner],
  ['composite_literal', typedStart], ['type_assertion_expression', typedStart], ['type_conversion_expression', typedStart],
]);

/** `s.repo.Find(id)[0].Name` as "s.repo.Find()[].Name"; undefined when it does not start with a name or a type. */
const chainOf = (n: Syn | undefined): string | undefined => readChain(n, CHAIN);

function valueType(n: Syn | undefined, vars: VarTypes): string | undefined {
  if (!n) return undefined;
  if (n.type === 'unary_expression' && n.text.startsWith('&')) return valueType(child(n, 'operand'), vars);
  if (n.type === 'composite_literal') return goType(child(n, 'type'));
  if (n.type === 'call_expression' && /^(make|new)$/.test(child(n, 'function')!.text)) return goType(namedChildren(child(n, 'arguments'))[0]);
  const chain = chainOf(n);
  if (!chain) return undefined;
  return /^[\w$]+$/.test(chain) ? vars.lookup(chain) ?? `=${chain}` : `=${chain}`;
}

/** The function declaration around a node. */
function functionAround(n: Syn): Syn | undefined {
  let at = n.parent;
  while (at && !/^(function|method)_declaration$/.test(at.type)) at = at.parent;
  return at ?? undefined;
}

const isCredential = (name: string, value: string): boolean => containsSecretPattern(value) || (SECRET_NAME.test(name) && !value.startsWith('/') && looksLikeSecretValue(value));

/** `const Users, Orders = "/users", base + "/orders"`. Credentials are not kept. */
function declareConstants(f: GoFile, n: Syn): void {
  const around = functionAround(n);
  const values = namedChildren(child(n, 'value'));
  n.children.filter((c) => c.field === 'name' && c.type === 'identifier').forEach((name, i) => {
    const value = textOf(f, values[i]);
    if (value === undefined || value.length > 300 || isCredential(name.text, value)) return;
    f.constants.set(around ? `${around.start}:${name.text}` : name.text, value);
  });
}

/** A name that is not a variable may be a constant of this package, declared anywhere in it. */
function constantText(f: GoFile, n: Syn): string | undefined {
  const around = functionAround(n);
  const local = around && f.constants.get(`${around.start}:${n.text}`);
  if (local !== undefined) return local;
  return !/^\w+$/.test(n.text) || (around && f.functions.get(around.start)?.lookup(n.text)) ? undefined : constantNamed(n.text);
}

/** `routes.Users` of an imported package, and `http.MethodGet`. */
function importedText(f: GoFile, n: Syn): string | undefined {
  const pkg = child(n, 'operand'), name = child(n, 'field')!.text;
  const spec = pkg?.type === 'identifier' ? f.aliases.get(pkg.text) : undefined;
  if (!spec || !isExported(name)) return undefined;
  if (spec === 'net/http') return name.match(/^Method([A-Z][a-z]+)$/)?.[1].toUpperCase();
  return constantText(f, pkg!) === undefined ? undefined : constantNamed(`${pkg!.text}.${name}`);
}

/** `fmt.Sprintf("%s/users", base)` and `string(Users)` */
function calledText(f: GoFile, n: Syn, depth: number): string | undefined {
  const name = child(n, 'function')?.text, args = argsOf(n);
  if (name === 'string') return textOf(f, args[0], depth);
  let used = 0;
  return name === 'fmt.Sprintf' ? textOf(f, args[0], depth)?.replace(/%[-+#\d.]*(\w)/g, (_, verb) => {
    const arg = args[++used];
    return (/[sv]/.test(verb) ? textOf(f, arg, depth) : undefined) ?? ':param';
  }) : undefined;
}

const literalText = (_: GoFile, n: Syn): string => n.text.slice(1, -1);
const STRING_READERS = new Map<string, (f: GoFile, n: Syn, depth: number) => string | undefined>([
  ['interpreted_string_literal', literalText], ['raw_string_literal', literalText],
  ['identifier', constantText], ['selector_expression', importedText], ['call_expression', calledText],
  ['parenthesized_expression', (f, n, depth) => textOf(f, namedChildren(n)[0], depth)],
  ['binary_expression', (f, n, depth) => {
    const [left, right] = ['left', 'right'].map((side) => textOf(f, child(n, side), depth));
    return left === undefined && right === undefined ? undefined : `${left ?? ':param'}${right ?? ':param'}`;
  }],
]);

/** Text of a string expression, with constants by name and the parts only known at run time as ":param". */
function textOf(f: GoFile, n: Syn | undefined, depth = 0): string | undefined {
  return n && depth <= MAX_DEPTH ? STRING_READERS.get(n.type)?.(f, n, depth + 1) : undefined;
}

/** Value of a string expression, as far as this file tells. */
function stringValue(f: GoFile, n: Syn | undefined): string | undefined {
  const valueOf = (name: string, depth = 0): string | undefined => {
    if (f.values.has(name)) return f.values.get(name);
    f.values.set(name, undefined); // in case it refers to itself
    const text = depth > MAX_DEPTH ? undefined : f.constants.get(name);
    f.values.set(name, text === undefined ? undefined : withConstants(text, (inner) => valueOf(inner, depth + 1)));
    return f.values.get(name);
  };
  const text = textOf(f, n);
  return text === undefined ? undefined : withConstants(text, valueOf);
}

const argsOf = (call: Syn): Syn[] => namedChildren(child(call, 'arguments'));

// ===================================================================== the walk

const VISITORS = new Map<string, (f: GoFile, n: Syn, scope: Scope) => Scope | void>([
  ['type_spec', declareType], ['type_alias', declareType],
  ['function_declaration', declareFunction], ['method_declaration', declareFunction],
  ['func_literal', (_, n, { vars }) => { declareParameters(child(n, 'parameters'), vars); }],
  ['var_spec', (_, n, { vars }) => assignAll(n.children.filter((c) => c.field === 'name'), namedChildren(child(n, 'value')), vars, goType(child(n, 'type')))],
  ['short_var_declaration', (f, n, { vars }) => {
    const left = namedChildren(child(n, 'left')), right = namedChildren(child(n, 'right'));
    groupPrefix(f, left[0], right[0]);
    assignAll(left, right, vars);
  }],
  ['range_clause', (_, n, { vars }) => {
    const [key, value] = namedChildren(child(n, 'left'));
    if (key) vars.assign(key.text, undefined);
    if (value) vars.assign(value.text, elementOf(valueType(child(n, 'right'), vars)));
  }],
  ['type_switch_statement', (_, n, { vars }) => { for (const alias of namedChildren(child(n, 'alias'))) vars.assign(alias.text, undefined); }],
  ['call_expression', call],
]);

/** Records what one node means and returns the scope of its body. */
function visit(f: GoFile, n: Syn, scope: Scope): Scope {
  return (VISITORS.get(n.type)?.(f, n, scope) as Scope | undefined) ?? scope;
}

/** Types of variables declared together; with one call on the right, only its first result is known. */
function assignAll(names: Syn[], values: Syn[], vars: VarTypes, declared?: string): void {
  names.forEach((name, i) => {
    if (name.text === '_' || name.type !== 'identifier') return;
    const value = values.length === names.length || i === 0 ? values[i] : undefined;
    vars.assign(name.text, declared ?? valueType(value, vars));
  });
}

function importSpec({ out, aliases }: GoFile, n: Syn): void {
  const spec = child(n, 'path')!.text.slice(1, -1);
  const name = child(n, 'name')?.text;
  const alias = name && name !== '_' && name !== '.' ? name : spec.replace(/\/v\d+$/, '').split('/').pop()!.replace(/^go-/, '').replace(/[.-]v\d+$/, '');
  aliases.set(alias, spec);
  out.imports.push({ specifier: spec, kind: 'static', locals: { [alias]: '*' }, line: n.line });
}

// ===================================================================== declarations

function typeKind(name: string, isModel: boolean): SymbolKind {
  if (isModel) return 'model';
  if (/Service$/.test(name)) return 'service';
  if (/(Repository|Repo|Store)$/.test(name)) return 'repository';
  return /(Handler|Controller)$/.test(name) ? 'controller' : 'struct';
}

/** What follows the name: the keyword, or the type itself in `type ID string`. */
function typeSpec(type: Syn | undefined): { keyword: 'struct' | 'interface' | 'type'; text: string } {
  if (type?.type === 'struct_type') return { keyword: 'struct', text: 'struct' };
  return type?.type === 'interface_type' ? { keyword: 'interface', text: 'interface' } : { keyword: 'type', text: type?.text ?? '' };
}

function declareType({ out }: GoFile, n: Syn, scope: Scope): void {
  if (scope.sym) return; // local to a function
  const name = child(n, 'name')!.text, type = child(n, 'type');
  const { keyword, text } = typeSpec(type);
  // `type User struct` starts at the keyword; inside `type ( … )` each entry starts at its name
  const line = n.line;
  const sym: SymbolInfo = {
    name, qname: name, kind: keyword, line, endLine: n.endLine, signature: snippetSignature(`type ${name} ${text}`),
    exported: isExported(name), complexity: 0, cognitive: 0, loc: n.endLine - line + 1, params: 0, calls: [], renders: [], decorators: [],
  };
  if (keyword === 'struct') structType(out, sym, type!);
  else if (keyword === 'interface') interfaceType(sym, type!);
  out.declaredTypes.push(name);
  out.symbols.push(sym);
  if (sym.exported && keyword !== 'type') out.exports.push({ name, kind: keyword, line });
}

const NOT_A_RELATION = /^(time|sql|gorm|bun|uuid|json|decimal|pq|datatypes|null|pgtype)\./;

interface StructField { type: string | undefined; names: string[]; embedded: boolean; tag: string }

function structFields(type: Syn): StructField[] {
  return namedChildren(namedChildren(type)[0]).map((d) => {
    const fieldType = goType(child(d, 'type'));
    const names = d.children.filter((c) => c.field === 'name').map((c) => c.text);
    const embedded = !names.length;
    return { type: fieldType, names: embedded ? [fieldType?.split('.').pop() ?? ''] : names, embedded, tag: child(d, 'tag')?.text ?? '' };
  });
}

/** The ORM a struct is mapped with, judging by what it embeds and by its field tags. */
function ormOf(embedded: string[], tags: string): string | undefined {
  if (embedded.includes('gorm.Model') || /gorm:"/.test(tags)) return 'gorm';
  return embedded.includes('bun.BaseModel') || /db:"|bun:"/.test(tags) ? 'sql' : undefined;
}

function structType(out: ParsedFile, sym: SymbolInfo, type: Syn): void {
  const declared = structFields(type);
  const named = declared.filter((d) => !d.embedded);
  const fields = new VarTypes();
  for (const d of declared) for (const name of d.names) fields.declare(name, d.type);
  sym.extends = declared.filter((d) => d.embedded).map((d) => d.type).filter((t): t is string => !!t);
  sym.typing = { fields: fields.record() };
  const orm = ormOf(sym.extends, declared.map((d) => d.tag).join(''));
  sym.kind = typeKind(sym.name, !!orm);
  if (!orm) return;
  const targets = named.map((d) => d.type?.replace(/^(\[\])+/, '') ?? '').filter((t) => /^(\w+\.)?[A-Z]\w+$/.test(t) && !NOT_A_RELATION.test(t));
  out.models.push({ name: sym.name, line: sym.line, orm, relations: targets.map((t) => ({ type: 'field', target: t.split('.').pop()! })), fields: named.flatMap((d) => d.names).filter(isExported).slice(0, 30) });
}

function interfaceType(sym: SymbolInfo, type: Syn): void {
  const abstracts: Record<string, string> = {};
  for (const m of ofType(type, 'method_elem')) abstracts[child(m, 'name')!.text] = resultType(child(m, 'result')) ?? '?';
  sym.extends = ofType(type, 'type_elem').map((e) => (namedChildren(e).length === 1 ? goType(namedChildren(e)[0]) : undefined)).filter((t): t is string => !!t);
  sym.typing = { abstracts };
}

/** The first result of a function, which is the one that matters in `user, err := find()`. */
const resultType = (n: Syn | undefined): string | undefined => goType(n?.type === 'parameter_list' ? child(namedChildren(n)[0], 'type') : n);

function functionKind(name: string, receiver: string | undefined, signature: string): SymbolKind {
  if (/http\.Handler\)\s*http\.Handler|gin\.HandlerFunc\s*$|echo\.MiddlewareFunc\s*$|func\(next/.test(signature) || /Middleware$/.test(name)) return 'middleware';
  return receiver ? 'method' : 'function';
}

function declareFunction(f: GoFile, n: Syn, scope: Scope): Scope {
  const { out } = f;
  const name = child(n, 'name')!.text;
  const body = child(n, 'body');
  if (!body) return scope; // implemented outside Go
  const receiver = namedChildren(child(n, 'receiver'))[0];
  const owner = goType(child(receiver, 'type'));
  const vars = new VarTypes(scope.vars);
  f.functions.set(n.start, vars);
  if (receiver && child(receiver, 'name')) vars.assign(child(receiver, 'name')!.text, owner);
  const signature = n.text.slice(0, body.start - n.start).replace(/\s+/g, ' ').trim();
  const cx = complexityOf(body, GO_COMPLEXITY);
  const sym: SymbolInfo = {
    name, qname: owner ? `${owner}.${name}` : name, kind: functionKind(name, owner, signature), line: n.line, endLine: n.endLine, signature: snippetSignature(signature),
    exported: isExported(name), parent: owner, complexity: cx.cyclomatic, cognitive: cx.cognitive, loc: n.endLine - n.line + 1,
    params: declareParameters(child(n, 'parameters'), vars), calls: [], renders: [], decorators: [], typing: { returns: resultType(child(n, 'result')) },
  };
  f.locals.set(sym, vars);
  out.symbols.push(sym);
  if (sym.exported) out.exports.push({ name: sym.qname, kind: 'func', line: n.line });
  if (name === 'main' && out.packageName === 'main' && !owner) out.flags.push('entry');
  return { sym, vars };
}

/** Records the types of parameters and returns how many there are. */
function declareParameters(list: Syn | undefined, vars: VarTypes): number {
  let count = 0;
  for (const p of namedChildren(list)) {
    const type = goType(child(p, 'type'));
    const names = p.children.filter((c) => c.field === 'name');
    for (const name of names) vars.assign(name.text, p.type === 'variadic_parameter_declaration' ? type && `[]${type}` : type);
    count += Math.max(1, names.length);
  }
  return count;
}

// ===================================================================== calls

const ORM_CALL = /^(Model|Find|First|Create|Save|Delete|Where|Take|Last|Updates)$/;

function call(f: GoFile, n: Syn, scope: Scope): void {
  const fn = child(n, 'function')!;
  const chain = chainOf(fn);
  if (chain && !BUILTIN_CALL.test(chain) && !PREDECLARED.test(chain)) {
    scope.sym?.calls.push(chain);
    f.calls.push({ n, chain, scope });
  }
  if (fn.type !== 'selector_expression') return;
  const name = child(fn, 'field')!.text;
  const isHttpPackage = f.aliases.get(child(fn, 'operand')!.text) === 'net/http';
  if (isHttpPackage && !name.startsWith('Handle')) httpRequest(f, n, name, argsOf(n));
  else libraryCall(f, n, name, scope);
}

/** Calls that mean something to a router, ORM or scheduler, judging by the name of the method. */
function libraryCall(f: GoFile, n: Syn, name: string, scope: Scope): void {
  if (name === 'AddFunc') cronJob(f, n, argsOf(n));
  else if (name === 'Mount') mountedRouter(f, n, argsOf(n), scope);
  else if (ORM_CALL.test(name)) modelUses(f, n, name, argsOf(n), scope.vars);
  // `Delete` can be either
  if (ROUTE_CALL.test(name) || name === 'Use') f.routeCalls.push({ n, scope });
}

/** `c.AddFunc("@daily", cleanup)` */
function cronJob(f: GoFile, n: Syn, args: Syn[]): void {
  const schedule = args[1] && stringValue(f, args[0]);
  if (schedule) f.out.jobs.push({ name: chainOf(args[1])?.split('.').pop() ?? `cron@${n.line}`, kind: 'cron', schedule, line: n.line });
}

/** `db.Find(&users)` and `db.Create(&User{…})` */
function modelUses(f: GoFile, n: Syn, op: string, args: Syn[], vars: VarTypes): void {
  for (const a of args) {
    const isValue = a.type === 'composite_literal' || (a.type === 'unary_expression' && a.text.startsWith('&'));
    const model = isValue ? valueType(a, vars)?.replace(/^(\[\])+/, '').split('.').pop() : undefined;
    if (model && /^[A-Z]\w*$/.test(model)) f.out.modelUses.push({ model, line: n.line, op });
  }
}

function httpRequest(f: GoFile, n: Syn, name: string, args: Syn[]): void {
  let method = name.toUpperCase(), url = args[0];
  if (name === 'NewRequest' || name === 'NewRequestWithContext') {
    const at = name === 'NewRequest' ? 0 : 1;
    method = (stringValue(f, args[at]) ?? args[at]?.text.replace(/^\w+\.Method/, '') ?? 'ANY').toUpperCase();
    url = args[at + 1];
  } else if (!/^(Get|Post|PostForm|Head)$/.test(name)) return;
  const value = stringValue(f, url);
  const nu = value ? normalizeUrl(value) : null;
  if (nu) f.out.httpCalls.push({ method: method.replace('POSTFORM', 'POST'), url: nu.url, host: nu.host, line: n.line, client: 'net/http', dynamic: nu.dynamic });
}

// ===================================================================== routes

const ROUTE_CALL = /^(GET|POST|PUT|PATCH|DELETE|Get|Post|Put|Patch|Delete|Handle|HandleFunc|Any|Options|Head)$/;

/** `r.Group(…)` or `r.Route(…)` */
const isGroupCall = (n: Syn): boolean => n.type === 'call_expression' && /^(Group|Route)$/.test(child(child(n, 'function'), 'field')?.text ?? '');

function groupPrefix(f: GoFile, name: Syn | undefined, value: Syn | undefined): void {
  const fn = child(value, 'function');
  if (!name || !value || !isGroupCall(value)) return;
  const path = textOf(f, argsOf(value)[0]);
  if (path !== undefined) f.prefixes.set(name.text, [...prefixOf(f, child(fn, 'operand')), path]);
}

const MAX_PREFIX_PARTS = 50;

/** Parts of the path prefix of a router expression: a group variable, `r.Group("/api")` itself, or the parameter of `r.Route("/api", func(r chi.Router) {…})`. */
function prefixOf(f: GoFile, router: Syn | undefined): string[] {
  if (router?.type === 'call_expression') {
    const fn = child(router, 'function');
    const path = isGroupCall(router) ? textOf(f, argsOf(router)[0]) : undefined;
    return [...prefixOf(f, child(fn, 'operand')), ...(path ? [path] : [])].slice(0, MAX_PREFIX_PARTS);
  }
  if (router?.type !== 'identifier') return [];
  const closure = closureWithParameter(router);
  if (!closure) return f.prefixes.get(router.text) ?? [];
  const outer = closure.parent?.parent;
  return outer?.type === 'call_expression' ? prefixOf(f, outer) : [];
}

/** A prefix that names constants is completed when every file is known. */
const mountPrefix = (parts: string[]): { prefix: string; written?: string[] } => (parts.some(namesConstants) ? { prefix: '', written: parts } : { prefix: parts.join('') });

const ROUTER_TYPE = /(^|\.)(RouterGroup|IRouter|IRoutes|Router|Engine|Echo|Group|App|Mux|ServeMux)$/;

/** Prefix of the router that an argument passes on; undefined when it is not known to be a router. */
function passedPrefix(f: GoFile, arg: Syn, vars: VarTypes): string[] | undefined {
  if (arg.type !== 'identifier' && !isGroupCall(arg)) return undefined;
  const prefix = prefixOf(f, arg);
  const isRouter = prefix.length > 0 || (arg.type === 'identifier' && ROUTER_TYPE.test(vars.lookup(arg.text) ?? ''));
  return isRouter ? prefix : undefined;
}

/** `articles.Register(v1.Group("/articles"))`: the routes that the function registers start with that path. */
function passedRouter(f: GoFile, n: Syn, chain: string, { sym, vars }: Scope): void {
  if (ROUTE_CALL.test(chain.split('.').pop()!)) return;
  for (const arg of argsOf(n)) {
    const prefix = passedPrefix(f, arg, vars);
    if (!prefix) continue;
    f.out.mounts.push({ ...mountPrefix(prefix), target: chain, line: n.line, framework: 'go', scope: sym?.qname ?? '' });
    return;
  }
}

/** `r.Mount("/users", usersRouter())`, or a router variable. */
function mountedRouter(f: GoFile, n: Syn, args: Syn[], { sym }: Scope): void {
  const path = textOf(f, args[0]);
  if (path === undefined || !args[1]) return;
  const prefix = [...prefixOf(f, child(child(n, 'function'), 'operand')), path];
  const chain = args[1].type === 'call_expression' ? chainOf(child(args[1], 'function')) : undefined;
  if (args[1].type === 'identifier') f.prefixes.set(args[1].text, prefix);
  else if (chain) f.out.mounts.push({ ...mountPrefix(prefix), target: chain, line: n.line, framework: 'go', scope: sym?.qname ?? '' });
}

/** The innermost function literal around `name` that has it as a parameter. */
function closureWithParameter(name: Syn): Syn | undefined {
  for (let n = name.parent; n; n = n.parent) {
    if (n.type === 'func_literal' && namedChildren(child(n, 'parameters')).some((p) => child(p, 'name')?.text === name.text)) return n;
  }
  return undefined;
}

/** Calls that wrap a handler, as in `auth(h.List)` or `http.HandlerFunc(h.List)`. */
const WRAPPER = /HandlerFunc$|middleware|auth|require|^with|log|wrap|cors|limit/i;

function routeCall(f: GoFile, n: Syn, scope: Scope): void {
  const { out } = f;
  const fn = child(n, 'function')!;
  const name = child(fn, 'field')!.text, operand = child(fn, 'operand')!;
  const router = operand.type === 'identifier' ? plainName(operand.text) : undefined;
  const args = argsOf(n);
  if (name === 'Use') {
    if (args.length) out.mounts.push({ ...mountPrefix(prefixOf(f, operand)), target: '', router, line: n.line, framework: 'go', middleware: args.map((a) => a.text.slice(0, 80)) });
    return;
  }
  const pattern = textOf(f, args[0]);
  if (pattern === undefined || args.length < 2) return;
  const written = { router: plainName(operand.text).slice(0, 60), call: name, prefix: prefixOf(f, operand), pattern };
  const isOpen = [...written.prefix, pattern].some(namesConstants);
  const found = isOpen ? { method: '', path: '', evidence: '', written } : routePath(written.router, name, written.prefix.join(''), pattern);
  if (!found) return;
  const { handler, wrapped, middleware } = unwrapHandler(args.slice(1));
  const framework = ['gin', 'echo', 'chi', 'fiber'].find((x) => f.aliases.has(x)) ?? 'net/http';
  out.routes.push({
    ...found, line: n.line, framework, handler, wrapped, middleware, scope: scope.sym?.qname, router, confidence: 0.9,
  });
}

/** The handler is the last argument, possibly wrapped; everything before it and around it is middleware. */
function unwrapHandler(args: Syn[]): { handler: string | undefined; wrapped: string[] | undefined; middleware: string[] } {
  const middleware = args.slice(0, -1).map((a) => a.text.slice(0, 80));
  let handler: Syn | undefined = args[args.length - 1];
  while (handler?.type === 'call_expression' && argsOf(handler).length) {
    const wrapper = child(handler, 'function')!.text;
    if (!WRAPPER.test(wrapper.split('.').pop()!)) break;
    if (!/HandlerFunc$/.test(wrapper)) middleware.push(wrapper);
    handler = argsOf(handler).pop();
  }
  const inner = handler?.type === 'call_expression' ? passedFunctions(handler) : [];
  if (handler?.type === 'func_literal' || inner[0] === '<inline>') return { handler: '<inline>', wrapped: undefined, middleware };
  return { handler: chainOf(handler)?.replace(/\(\)$/, ''), wrapped: inner.length ? inner : undefined, middleware };
}

/** What `GET(Func(s.serve), fallback)` is given, innermost first: s.serve, Func, fallback. */
function passedFunctions(call: Syn, depth = 0): string[] {
  return argsOf(call).flatMap((a) => {
    if (a.type === 'func_literal') return ['<inline>'];
    const chain = chainOf(a)?.replace(/\(\)$/, '');
    return [...(a.type === 'call_expression' && depth < 5 ? passedFunctions(a, depth + 1) : []), ...(chain ? [chain] : [])];
  }).slice(0, 10);
}

// ===================================================================== file-level facts

function fileFacts({ out, aliases }: GoFile, text: string, root: Syn): void {
  const comments: Syn[] = [];
  const refs = new Set<string>();
  walk(root, (n) => {
    if (n.type === 'comment') comments.push(n);
    else if (n.type === 'qualified_type' || (n.type === 'selector_expression' && child(n, 'operand')?.type === 'identifier')) {
      const [pkg, name] = [n.children[0]?.text, n.children[n.children.length - 1]?.text];
      if (aliases.has(pkg) && isExported(name)) refs.add(`${pkg}.${name}`);
    }
  });
  out.commentLines = commentLineCount(comments);
  out.selectorRefs = [...refs].slice(0, 400);
  out.meta.goAliases = Object.fromEntries(aliases);
  const code = blankOut(text, comments);
  if (/jwt|bcrypt|oauth2|session|Authorization/.test(code)) {
    out.flags.push('auth');
    out.security.push({ rule: 'auth-sensitive-area', line: 1, severity: 'info', category: 'auth', message: 'Authentication / cryptography code' });
  }
  out.security.push(...scanPatterns(code, new LineIndex(code), GO_SECURITY));
}
