import type { ParsedFile, SymbolInfo } from '../ir.js';
import { normalizeUrl } from './common.js';
import { Declarations, plainFacts, type TypeScope } from './declare.js';
import { COMMON_TYPES, JAVA_SECURITY, VERB_ANN, jvmKind, paramPath } from './jvm.js';
import { VarTypes, chainInner, chainStart, chainStep, child, elementOf, isolateClosures, joinUrl, namedChildren, ofType, parseTree, readChain, syntaxErrorNote, walk, walkScoped, type ChainRules, type ClosureRules, type ComplexityRules, type Syn } from './syntax.js';

/** C#, read from its syntax tree. Frameworks: ASP.NET Core (controllers and minimal APIs), Entity Framework, MediatR and MassTransit. */

const CS_COMPLEXITY: ComplexityRules = {
  branches: new Set(['if_statement', 'for_statement', 'foreach_statement', 'while_statement', 'do_statement', 'catch_clause', 'conditional_expression']),
  alternatives: new Set(['switch_section', 'switch_expression_arm']),
  nests: new Set(['if_statement', 'for_statement', 'foreach_statement', 'while_statement', 'do_statement', 'catch_clause', 'switch_statement', 'switch_expression', 'lambda_expression']),
  separate: new Set(['class_declaration', 'struct_declaration', 'record_declaration', 'interface_declaration']),
  logical: new Set(['&&', '||', '??']),
};

const CLOSURE = /^(lambda_expression|anonymous_method_expression|local_function_statement)$/;
const CS_CLOSURES: ClosureRules = {
  isClosure: (n) => CLOSURE.test(n.type),
  declares: (n) => (/^(variable_declarator|parameter|foreach_statement|declaration_expression|declaration_pattern|catch_declaration)$/.test(n.type) ? [child(n, 'name') ?? child(n, 'left')] : n.type === 'implicit_parameter' ? [n] : []),
  isVariable: ({ parent, field }) => !(field === 'name' && /^(member_access_expression|member_binding_expression|qualified_name|argument|attribute_argument)$/.test(parent!.type)) && field !== 'type' && parent!.type !== 'generic_name',
};

interface Attribute { name: string; args: Syn[]; text: string }

/** What route attributes need to know about the class around them. */
interface ControllerInfo { prefix: string | null; guards: string[] }

/** The parts of a declaration that hold its code: those of a property are called differently. */
const BODIES = new Set(['body', 'value', 'accessors']);

interface Scope { type: TypeScope | null; sym: SymbolInfo | null; vars: VarTypes }

interface CsFile {
  out: ParsedFile;
  decl: Declarations;
  controllers: Map<TypeScope, ControllerInfo>;
  /** Path prefixes of the variables that hold a route group. */
  groups: Map<string, string>;
  /** The statements outside any class, which C# runs as the program. */
  main: { sym: SymbolInfo; vars: VarTypes } | null;
}

export function parseCsharp(text: string, _rel: string, out: ParsedFile): void {
  const { root, errorLine } = parseTree('csharp', text);
  if (errorLine !== undefined) out.parseErrors.push(syntaxErrorNote(errorLine));
  isolateClosures(root, CS_CLOSURES);
  const f: CsFile = { out, decl: new Declarations(out), controllers: new Map(), groups: new Map(), main: null };
  topLevelProgram(f, root);
  walkScoped<Scope>(root, { type: null, sym: f.main?.sym ?? null, vars: f.main?.vars ?? new VarTypes() }, (n, scope) => visit(f, n, scope), BODIES);
  f.decl.finish();
  out.packageName = out.namespace ?? '';
  typeReferences(out, root);
  const code = plainFacts(out, text, root, JAVA_SECURITY, /Authorize|JwtBearer|Authentication|BCrypt|PasswordHasher|ClaimsPrincipal/);
  for (const [i, line] of code.split('\n').entries()) for (const m of line.matchAll(/\b_?(?:context|db|dbContext)\.(\w+)\.\w+/gi)) out.modelUses.push({ model: `table:${m[1]}`, line: i + 1, op: 'query' });
  if (/\bWebApplication\.Create|\bHost\.Create/.test(code) && !out.flags.includes('entry')) out.flags.push('entry');
}

/** Gives the statements of a program without a `Main` method a symbol of their own. */
function topLevelProgram(f: CsFile, root: Syn): void {
  const statements = ofType(root, 'global_statement');
  if (!statements.length) return;
  const last = statements[statements.length - 1];
  f.main = f.decl.callable(statements[0], CS_COMPLEXITY, { name: 'Main', signature: 'top-level statements', params: 0 });
  f.main.sym.endLine = last.endLine;
  f.main.sym.loc = last.endLine - statements[0].line + 1;
  f.out.flags.push('entry');
}

// ===================================================================== types and expressions

const TRANSPARENT = new Set(['Task', 'ValueTask', 'Nullable', 'ActionResult', 'Lazy']);
const CONTAINERS = new Set(['List', 'IList', 'ICollection', 'IEnumerable', 'IReadOnlyList', 'IReadOnlyCollection', 'HashSet', 'ISet', 'SortedSet', 'IQueryable', 'DbSet', 'Queue', 'Stack', 'IAsyncEnumerable', 'Collection', 'ObservableCollection', 'ConcurrentBag', 'ConcurrentQueue', 'LinkedList', 'ImmutableArray', 'ImmutableList', 'IOrderedEnumerable']);
const MAPS = new Set(['Dictionary', 'IDictionary', 'IReadOnlyDictionary', 'ConcurrentDictionary', 'SortedDictionary', 'ImmutableDictionary']);

/** Name of a type without its type arguments and namespace. */
function typeName(n: Syn | undefined): string {
  if (!n) return '';
  if (n.type === 'generic_name') return namedChildren(n)[0]?.text ?? '';
  return n.type === 'qualified_name' || n.type === 'alias_qualified_name' ? typeName(child(n, 'name')) : n.text;
}
const typeArgs = (n: Syn | undefined): Syn[] => namedChildren(ofType(n?.type === 'qualified_name' ? child(n, 'name') : n, 'type_argument_list')[0]);

/** A declared type for the IR; undefined for built-in types, `var` and type parameters. */
function csType(n: Syn | undefined, depth = 0): string | undefined {
  if (!n || depth > 20) return undefined;
  if (/^(nullable_type|ref_type|scoped_type)$/.test(n.type)) return csType(child(n, 'type') ?? namedChildren(n)[0], depth + 1);
  if (n.type === 'array_type') return listOf(csType(child(n, 'type'), depth + 1));
  if (!/^(identifier|generic_name|qualified_name)$/.test(n.type)) return undefined;
  const name = typeName(n);
  if (n.type === 'identifier') return /^T([A-Z]\w*)?$/.test(name) ? undefined : name;
  const args = typeArgs(n);
  if (TRANSPARENT.has(name) && args.length) return csType(args[0], depth + 1);
  if (CONTAINERS.has(name)) return listOf(csType(args[0], depth + 1));
  return MAPS.has(name) ? listOf(csType(args[1], depth + 1)) : name;
}
const listOf = (item: string | undefined): string | undefined => item && `[]${item}`;

/** What `?.Name` is read from: the part before the question mark. */
function conditionOf(n: Syn): Syn | undefined {
  let at = n;
  for (let p = n.parent; p; at = p, p = p.parent) if (p.type === 'conditional_access_expression' && at.field !== 'condition') return child(p, 'condition');
  return undefined;
}

const CHAIN: ChainRules = new Map([
  ['identifier', chainStart], ['this', chainStart], ['generic_name', (n) => ({ start: typeName(n) })],
  ['base', () => ({ start: 'super' })],
  ['member_access_expression', chainStep((n) => `.${typeName(child(n, 'name'))}`, 'expression')],
  ['member_binding_expression', (n, tail) => ({ tail: `.${typeName(child(n, 'name'))}${tail}`, next: conditionOf(n) })],
  ['conditional_access_expression', (n, tail) => ({ tail, next: namedChildren(n).pop() })],
  ['element_access_expression', chainStep(() => '[]', 'expression')],
  ['invocation_expression', chainStep(() => '()', 'function')],
  ['parenthesized_expression', chainInner], ['await_expression', chainInner], ['postfix_unary_expression', chainInner],
  ['object_creation_expression', (n) => ({ start: `${typeName(child(n, 'type'))}()` })],
  ['cast_expression', (n) => { const t = csType(child(n, 'type')); return t && !t.startsWith('[]') ? { start: `${t}()` } : undefined; }],
  ['as_expression', (n) => { const t = csType(child(n, 'right')); return t ? { start: `${t}()` } : undefined; }],
]);

const chainOf = (n: Syn | undefined): string | undefined => readChain(n, CHAIN);

function valueType(n: Syn | undefined, vars: VarTypes): string | undefined {
  const chain = chainOf(n);
  if (!chain) return undefined;
  return /^[\w$]+$/.test(chain) ? vars.lookup(chain) ?? `=${chain}` : `=${chain}`;
}

/** Text of a string; what is filled in at run time becomes ":param". */
function stringValue(n: Syn | undefined): string | undefined {
  if (n?.type === 'string_literal') return n.text.slice(1, -1);
  if (n?.type === 'verbatim_string_literal') return n.text.slice(2, -1);
  return n?.type === 'interpolated_string_expression' ? n.text.replace(/^[$@]+"|"$/g, '').replace(/\{[^}]*\}/g, ':param') : undefined;
}

/** The value in `name = value`, which the grammar does not name. */
const initializer = (d: Syn): Syn | undefined => namedChildren(d).find((c) => c.field !== 'name' && c.type !== 'bracketed_argument_list');
const argumentsOf = (n: Syn): Syn[] => namedChildren(child(n, 'arguments') ?? ofType(n, 'argument_list')[0]).map((a) => (a.type === 'argument' ? namedChildren(a).filter((c) => c.field !== 'name').pop() ?? a : a));

// ===================================================================== the walk

const VISITORS = new Map<string, (f: CsFile, n: Syn, scope: Scope) => Scope | void>([
  ['namespace_declaration', namespace], ['file_scoped_namespace_declaration', namespace], ['using_directive', usingDirective],
  ...['class', 'struct', 'record', 'interface', 'enum'].map((t): [string, typeof declareType] => [`${t}_declaration`, declareType]),
  ['method_declaration', declareMethod], ['constructor_declaration', declareMethod],
  ['property_declaration', property], ['field_declaration', field], ['event_field_declaration', field],
  ['variable_declaration', (_, n, { vars, type, sym }) => { if (sym || !type) for (const d of ofType(n, 'variable_declarator')) vars.assign(child(d, 'name')?.text ?? '', csType(child(n, 'type')) ?? valueType(initializer(d), vars)); }],
  ['foreach_statement', (_, n, { vars }) => vars.assign(child(n, 'left')?.text ?? '', csType(child(n, 'type')) ?? elementOf(valueType(child(n, 'right'), vars)))],
  ['declaration_expression', declaredInline], ['declaration_pattern', declaredInline], ['catch_declaration', declaredInline],
  ['lambda_expression', lambdaParameters], ['anonymous_method_expression', lambdaParameters],
  ['local_function_statement', (_, n, { vars }) => { for (const p of parametersOf(child(n, 'parameters'))) vars.assign(p.name, p.type); }],
  ['invocation_expression', invocation],
  ['object_creation_expression', (_, n, { sym }) => { const t = typeName(child(n, 'type')); if (t) sym?.calls.push(t); }],
]);

function visit(f: CsFile, n: Syn, scope: Scope): Scope {
  return (VISITORS.get(n.type)?.(f, n, scope) as Scope | undefined) ?? scope;
}

function declaredInline(_: CsFile, n: Syn, { vars }: Scope): void {
  const name = child(n, 'name');
  if (name) vars.assign(name.text, csType(child(n, 'type')));
}

function namespace({ out }: CsFile, n: Syn): void { out.namespace ??= child(n, 'name')?.text.replace(/\s/g, ''); }

function usingDirective({ out }: CsFile, n: Syn): void {
  const alias = child(n, 'name'), target = namedChildren(n).filter((c) => c !== alias).pop();
  if (!target) return;
  const specifier = target.text.replace(/\s/g, ''), last = typeName(target);
  const isStatic = n.children.some((c) => c.type === 'static');
  out.imports.push({ specifier, kind: 'use', locals: alias ? { [alias.text]: last } : isStatic ? { [last]: last } : {}, line: n.line });
  if (n.children.some((c) => c.type === 'global')) ((out.meta.globalUsings ??= []) as string[]).push(specifier);
}

// ---------------------------------------------------------------- types

function attributesOf(n: Syn): Attribute[] {
  return ofType(n, 'attribute_list').flatMap((l) => ofType(l, 'attribute')).map((a) => ({
    name: typeName(child(a, 'name')).replace(/Attribute$/, ''), text: a.text,
    args: namedChildren(ofType(a, 'attribute_argument_list')[0]).filter((x) => !child(x, 'name')).map((x) => namedChildren(x)[0]).filter(Boolean),
  }));
}

const modifiersOf = (n: Syn): string => ofType(n, 'modifier').map((m) => m.text).join(' ');
/** Line of the declaration itself, below its attributes. */
const declarationLine = (n: Syn): number => (n.children.find((c) => c.type !== 'attribute_list') ?? n).line;
const isInterfaceName = (name: string): boolean => /^I[A-Z]/.test(name);

function declareType(f: CsFile, n: Syn, scope: Scope): Scope {
  const name = child(n, 'name')!.text, keyword = n.type.replace('_declaration', ''), modifiers = modifiersOf(n);
  const attributes = attributesOf(n), names = attributes.map((a) => a.name);
  const baseNodes = namedChildren(ofType(n, 'base_list')[0]).map((b) => (b.type === 'primary_constructor_base_type' ? namedChildren(b)[0] : b));
  const bases = baseNodes.map(typeName), ext = keyword === 'interface' ? bases : bases.filter((b) => !isInterfaceName(b)), impl = keyword === 'interface' ? [] : bases.filter(isInterfaceName);
  const type = f.decl.type(n, {
    name, keyword, kind: keyword === 'enum' ? 'enum' : jvmKind(name, names, ext, impl, true), extends: ext, implements: impl, decorators: names, line: declarationLine(n),
    heritage: bases.length ? ` : ${baseNodes.map((b) => b.text).join(', ')}` : '', exported: !/\bprivate\b/.test(modifiers),
  });
  if (scope.type) type.outer = scope.type.sym.name;
  if (/\bpartial\b/.test(modifiers)) type.partial = true;
  const route = attributes.find((a) => a.name === 'Route');
  f.controllers.set(type, { prefix: route ? stringValue(route.args[0]) ?? '' : null, guards: guardsIn(attributes) });
  // parameters of the type itself are usable everywhere in it
  for (const p of parametersOf(ofType(n, 'parameter_list')[0])) { type.fields.declare(p.name, p.type); if (p.type && keyword === 'class') inject(type, p.type); }
  messageHandlers(f, type, baseNodes);
  if (type.sym.kind === 'model') entityModel(f, n, type);
  if (type.sym.kind === 'job') f.out.jobs.push({ name, kind: 'task', line: type.sym.line, symbol: name });
  return { type, sym: type.sym, vars: type.fields };
}

/** `INotificationHandler<OrderPaid>` and `IConsumer<OrderPaid>` listen to OrderPaid. */
function messageHandlers({ out }: CsFile, { sym }: TypeScope, bases: Syn[]): void {
  for (const b of bases) {
    const message = /^(INotificationHandler|IRequestHandler|IConsumer|IHandleMessages|IEventHandler)$/.test(typeName(b)) ? typeName(typeArgs(b)[0]) : '';
    if (message) out.events.push({ kind: 'listen', name: message, channel: 'event', line: sym.line, symbol: sym.name });
  }
}

function inject(type: TypeScope, name: string): void { if (/^[A-Z]\w+$/.test(name)) type.injects.add(name); }

function entityModel({ out }: CsFile, n: Syn, { sym }: TypeScope): void {
  const properties = ofType(child(n, 'body'), 'property_declaration');
  const relations = properties.map((p) => csType(child(p, 'type'))).filter((t) => t?.startsWith('[]')).map((t) => ({ type: 'collection', target: t!.slice(2) }));
  const table = attributesOf(n).find((a) => a.name === 'Table');
  out.models.push({ name: sym.name, line: sym.line, orm: 'efcore', table: stringValue(table?.args[0]), relations, fields: properties.map((p) => child(p, 'name')!.text) });
}

function field(_: CsFile, n: Syn, { type }: Scope): void {
  const declaration = ofType(n, 'variable_declaration')[0], t = csType(child(declaration, 'type'));
  if (!type) return;
  for (const d of ofType(declaration, 'variable_declarator')) type.fields.declare(child(d, 'name')?.text ?? '', t);
  const modifiers = modifiersOf(n);
  if (t && /\bprivate\b|\bprotected\b/.test(modifiers) && !/\b(static|const)\b/.test(modifiers) && ofType(declaration, 'variable_declarator').every((d) => !initializer(d))) inject(type, t);
}

/** A property is a field, and a method as well when it runs code of its own. */
function property(f: CsFile, n: Syn, scope: Scope): Scope | void {
  const { type } = scope, name = child(n, 'name')?.text, declared = child(n, 'type');
  if (!type || !name) return;
  type.fields.declare(name, csType(declared));
  if (typeName(declared) === 'DbSet') dbSet(f, n, name, typeName(typeArgs(declared)[0]));
  let works = false;
  walk(child(n, 'value')?.type === 'arrow_expression_clause' ? child(n, 'value') : child(n, 'accessors'), (c) => { works ||= /^(invocation_expression|object_creation_expression|block)$/.test(c.type); });
  if (!works) return;
  const { sym, vars } = f.decl.callable(n, CS_COMPLEXITY, { name, parent: type.sym.name, signature: `${declared?.text ?? ''} ${name} { … }`, params: 0, returns: csType(declared), exported: !/\bprivate\b/.test(modifiersOf(n)), line: declarationLine(n) }, type.fields);
  return { type, sym, vars };
}

/** Entity Framework: `DbSet<Order> Orders`. */
function dbSet({ out }: CsFile, n: Syn, table: string, model: string): void {
  if (model && !out.models.some((m) => m.name === model)) out.models.push({ name: model, line: n.line, orm: 'efcore', table, relations: [], fields: [] });
}

// ---------------------------------------------------------------- methods

interface Parameter { name: string; type: string | undefined; optional: boolean; extended: boolean }

function parametersOf(list: Syn | undefined): Parameter[] {
  const params = ofType(list, 'parameter').map((p) => ({
    name: child(p, 'name')?.text ?? '', type: csType(child(p, 'type')), optional: p.children.some((c) => c.type === '='), extended: ofType(p, 'modifier').some((m) => m.text === 'this'),
  }));
  // `params T[] rest` is not wrapped in a node of its own
  const rest = list?.children.find((c) => c.field === 'name');
  return rest ? [...params, { name: rest.text, type: csType(child(list, 'type')), optional: false, extended: false }] : params;
}

function declareMethod(f: CsFile, n: Syn, scope: Scope): Scope {
  const { type } = scope, name = child(n, 'name')!.text, params = parametersOf(child(n, 'parameters'));
  if (!type) return scope;
  const returns = child(n, 'returns'), modifiers = modifiersOf(n);
  if (!child(n, 'body') && !/\b(extern|partial)\b/.test(modifiers)) { type.abstracts[name] = csType(returns) ?? '?'; return scope; }
  const attributes = attributesOf(n), extension = params[0]?.extended;
  const { sym, vars } = f.decl.callable(n, CS_COMPLEXITY, {
    name, parent: type.sym.name, params: params.length, optional: params.filter((p) => p.optional).length, returns: csType(returns), line: declarationLine(n),
    signature: `${returns?.text ?? ''} ${name}${child(n, 'parameters')?.text ?? '()'}`, exported: !/\bprivate\b/.test(modifiers), async: /\basync\b/.test(modifiers),
    decorators: [...attributes.map((a) => a.name), ...(extension ? ['extension'] : [])],
  }, type.fields);
  for (const p of params) vars.assign(p.name, p.type);
  if (n.type === 'constructor_declaration') for (const p of params) if (p.type) inject(type, p.type);
  if (name === 'Main' && /\bstatic\b/.test(modifiers)) f.out.flags.push('entry');
  controllerRoutes(f, type, sym, attributes);
  return { type, sym, vars };
}

const guardsIn = (attributes: Attribute[]): string[] => attributes.filter((a) => a.name === 'Authorize').map((a) => a.text);

/** `[HttpGet("{id}")]`, under the `[Route]` of the controller. */
function controllerRoutes(f: CsFile, type: TypeScope, sym: SymbolInfo, attributes: Attribute[]): void {
  const { prefix, guards } = f.controllers.get(type)!;
  const own = stringValue(attributes.find((a) => a.name === 'Route')?.args[0]);
  const fill = (path: string) => path.replace(/\[controller\]/gi, type.sym.name.replace(/Controller$/, '').toLowerCase()).replace(/\[action\]/gi, sym.name.toLowerCase());
  for (const a of attributes) {
    const method = VERB_ANN.get(a.name);
    if (!method) continue;
    const sub = stringValue(a.args[0]) ?? own ?? '';
    const absolute = /^~?\//.test(sub);
    f.out.routes.push({
      method, path: paramPath(joinUrl(absolute ? '' : fill(prefix ?? ''), fill(sub.replace(/^~/, '')))).replace(/\?(?=\/|$)/g, ''), line: sym.line, framework: 'aspnet', handler: sym.qname, symbol: sym.qname,
      middleware: [...guards, ...guardsIn(attributes)], confidence: 0.95, evidence: `[${a.text.slice(0, 50)}] on ${sym.qname}`,
    });
  }
}

/** Lambda parameters: `o` in `orders.Where(o => …)` is an element of `orders`. */
function lambdaParameters(_: CsFile, n: Syn, { vars }: Scope): void {
  const params = child(n, 'parameters');
  if (params?.type !== 'implicit_parameter') { for (const p of parametersOf(params)) vars.assign(p.name, p.type); return; }
  const call = n.parent?.parent?.parent; // argument, argument list, call
  const receiver = call?.type === 'invocation_expression' ? child(child(call, 'function'), 'expression') : undefined;
  vars.assign(params.text, elementOf(valueType(receiver, vars)));
}

// ===================================================================== calls

const HTTP_CALL = /^(Get|Post|Put|Patch|Delete)(?:FromJson|AsJson|String|Stream|ByteArray)?Async$/;

function invocation(f: CsFile, n: Syn, { sym, vars }: Scope): void {
  const fn = child(n, 'function'), chain = chainOf(fn), args = argumentsOf(n);
  if (!chain || chain === 'nameof') return;
  sym?.calls.push(`${chain}/${args.length}`);
  // methods passed by name, as in `orders.Select(ToDto)`
  for (const a of args) if (a.type === 'identifier' && /^[A-Z]/.test(a.text) && !vars.lookup(a.text)) sym?.calls.push(a.text);
  const name = chain.split('.').pop()!, [first] = args;
  const verb = name.match(HTTP_CALL)?.[1], url = verb && stringValue(first);
  const nu = url ? normalizeUrl(url) : null;
  if (nu) f.out.httpCalls.push({ method: verb!.toUpperCase(), url: nu.url, host: nu.host, line: n.line, client: 'HttpClient', dynamic: nu.dynamic });
  if (/^(Publish|Send)(Async)?$/.test(name) && first?.type === 'object_creation_expression') f.out.events.push({ kind: 'emit', name: typeName(child(first, 'type')), channel: 'event', line: n.line });
  if (name.startsWith('Map')) minimalApi(f, n, name, args, sym);
}

/** `app.MapGet("/orders/{id}", handler)`, also on a route group. */
function minimalApi(f: CsFile, n: Syn, name: string, args: Syn[], sym: SymbolInfo | null): void {
  const receiver = child(child(n, 'function'), 'expression'), prefix = groupPrefix(f, receiver);
  const path = stringValue(args[0]), verb = name.match(/^Map(Get|Post|Put|Patch|Delete)$/)?.[1];
  if (verb && path !== undefined) {
    const handler = args[1]?.type === 'lambda_expression' ? '<closure>' : chainOf(args[1]);
    f.out.routes.push({ method: verb.toUpperCase(), path: paramPath(joinUrl(prefix, path)), line: n.line, framework: 'aspnet-minimal', handler, scope: sym?.qname, middleware: guardsAfter(n), confidence: 0.9, evidence: `${name}("${path}")` });
  } else if (name === 'MapGroup' && path !== undefined) {
    const variable = variableOf(n);
    if (variable) f.groups.set(variable, joinUrl(prefix, path));
  } else if (sym && args.length === 0 && !/^Map(Controllers|RazorPages|Hub|HealthChecks|OpenApi|Swagger)$/.test(name)) {
    f.out.mounts.push({ prefix, target: `${chainOf(child(n, 'function'))}/0`, line: n.line, framework: 'aspnet', scope: sym.qname });
  }
}

/** `var api = app.MapGroup("/api").WithTags("x");` gives `api`. */
function variableOf(n: Syn): string | undefined {
  let at: Syn | null = n;
  while (at && /^(invocation_expression|member_access_expression)$/.test(at.type)) at = at.parent;
  return at?.type === 'variable_declarator' ? child(at, 'name')?.text : undefined;
}

function groupPrefix(f: CsFile, start: Syn | undefined): string {
  let prefix = '';
  for (let n = start; n; n = child(n.type === 'invocation_expression' ? child(n, 'function') : undefined, 'expression')) {
    if (n.type === 'identifier') return joinUrl(f.groups.get(n.text) ?? '', prefix).replace(/^\/$/, '');
    const fn = child(n, 'function');
    if (typeName(child(fn, 'name')) === 'MapGroup') prefix = joinUrl(stringValue(argumentsOf(n)[0]) ?? '', prefix);
  }
  return prefix;
}

/** `.RequireAuthorization()` after a route. */
function guardsAfter(n: Syn): string[] {
  for (let p = n.parent; p && /^(invocation_expression|member_access_expression)$/.test(p.type); p = p.parent) if (typeName(child(p, 'name')) === 'RequireAuthorization') return ['RequireAuthorization'];
  return [];
}

// ===================================================================== file-level facts

/** The names in the file that may be types, which its namespaces and usings lead to. */
function typeReferences(out: ParsedFile, root: Syn): void {
  const declared = new Set(out.declaredTypes), refs = new Set<string>();
  walk(root, (n) => {
    if (n.type === 'using_directive' || /^(file_scoped_)?namespace_declaration$/.test(n.parent?.type ?? '') && n.field === 'name') return false;
    const isMember = n.field === 'name' && n.parent!.type !== 'qualified_name' && n.parent!.type !== 'attribute';
    if (n.type === 'identifier' && !isMember && /^[A-Z]\w+$/.test(n.text) && !declared.has(n.text) && !COMMON_TYPES.test(n.text)) refs.add(n.text);
  });
  out.typeRefs = [...refs].slice(0, 400);
}
