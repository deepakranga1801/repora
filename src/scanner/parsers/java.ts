import { plainName, type ParsedFile, type SymbolInfo } from '../ir.js';
import { LineIndex, normalizeUrl, scanPatterns, snippetSignature } from './common.js';
import { COMMON_TYPES, JAVA_SECURITY, VERB_ANN, jvmKind, paramPath } from './jvm.js';
import { VarTypes, blankOut, chainInner, chainStart, chainStep, child, MAX_DEPTH, commentLineCount, complexityOf, elementOf, isolateClosures, joinUrl, namedChildren, ofType, parseTree, readChain, syntaxErrorNote, walk, walkScoped, type ChainRules, type ClosureRules, type ComplexityRules, type Syn } from './syntax.js';

/** Java, read from its syntax tree. Frameworks: Spring (MVC, Data, Kafka and friends), JAX-RS, JPA. */

const JAVA_COMPLEXITY: ComplexityRules = {
  branches: new Set(['if_statement', 'for_statement', 'enhanced_for_statement', 'while_statement', 'do_statement', 'catch_clause', 'ternary_expression']),
  alternatives: new Set(['switch_label']),
  nests: new Set(['if_statement', 'for_statement', 'enhanced_for_statement', 'while_statement', 'do_statement', 'catch_clause', 'switch_expression', 'lambda_expression']),
  separate: new Set(['class_declaration', 'interface_declaration', 'enum_declaration', 'record_declaration']),
  logical: new Set(['&&', '||']),
};

/** Lambdas, and the anonymous classes and their methods. */
const JAVA_CLOSURES: ClosureRules = {
  isClosure: (n) => n.type === 'lambda_expression' || (n.type === 'class_body' && isAnonymousClass(n.parent)) || (n.type === 'method_declaration' && isAnonymousClass(n.parent?.parent)),
  declares: (n) => {
    if (n.type === 'lambda_expression') return lambdaNames(n).map((p) => (p.type === 'identifier' ? p : child(p, 'name')));
    return /^(variable_declarator|formal_parameter|catch_formal_parameter|enhanced_for_statement|resource)$/.test(n.type) ? [child(n, 'name')] : [];
  },
  isVariable: ({ parent, field }) => {
    if (field === 'name') return !/^method_(invocation|declaration)$/.test(parent!.type);
    return !(field === 'field' || field === 'key' || /^(scoped_identifier|method_reference|marker_annotation|annotation)$/.test(parent!.type) && parent!.children.length > 1 && parent!.children[0].field !== field);
  },
};
const isAnonymousClass = (n: Syn | null | undefined): boolean => /^(object_creation_expression|enum_constant)$/.test(n?.type ?? '');

interface Annotation { name: string; args: Syn | undefined }

/** What the members of a type need to know about it. */
interface TypeInfo {
  sym: SymbolInfo;
  /** The type it is declared in. */
  outer: string | undefined;
  annotations: Annotation[];
  fields: VarTypes;
  abstracts: Record<string, string>;
  injects: Set<string>;
  /** Route prefixes declared on the class; null when it declares none. */
  prefixes: string[] | null;
  middleware: string[];
}

interface Scope { type: TypeInfo | null; sym: SymbolInfo | null; vars: VarTypes }

interface JavaFile {
  out: ParsedFile;
  /** `static final String` values, by name. */
  constants: Map<string, string>;
  types: TypeInfo[];
  locals: Map<SymbolInfo, VarTypes>;
}

export function parseJava(text: string, out: ParsedFile): void {
  const { root, errorLine } = parseTree('java', text);
  if (errorLine !== undefined) out.parseErrors.push(syntaxErrorNote(errorLine));
  isolateClosures(root, JAVA_CLOSURES);
  const f: JavaFile = { out, constants: new Map(), types: [], locals: new Map() };
  walk(root, (n) => {
    if (n.type !== 'constant_declaration' && (n.type !== 'field_declaration' || !/\bfinal\b/.test(modifierText(n)))) return;
    for (const d of ofType(n, 'variable_declarator')) {
      const value = stringValue(f, child(d, 'value'));
      if (value !== undefined) f.constants.set(child(d, 'name')!.text, value);
    }
  });
  walkScoped<Scope>(root, { type: null, sym: null, vars: new VarTypes() }, (n, scope) => visit(f, n, scope));
  finishTypes(f);
  fileFacts(f, text, root);
}

// ===================================================================== reading expressions and types

const isTypeVariable = (name: string): boolean => /^[A-Z]\d?$/.test(name);
const CONTAINERS = new Set(['List', 'ArrayList', 'LinkedList', 'Set', 'HashSet', 'LinkedHashSet', 'TreeSet', 'Collection', 'Iterable', 'Iterator', 'Stream', 'Optional', 'Queue', 'Deque', 'Page', 'Slice']);
const MAPS = new Set(['Map', 'HashMap', 'LinkedHashMap', 'TreeMap', 'ConcurrentMap', 'ConcurrentHashMap']);

/** Name of a type without its type arguments. */
function typeName(n: Syn): string {
  return n.type === 'generic_type' ? namedChildren(n)[0]?.text ?? n.text : n.text;
}
const typeArgs = (n: Syn): Syn[] => namedChildren(ofType(n, 'type_arguments')[0]);

const TYPE_READERS = new Map<string, (n: Syn) => string | undefined>([
  ['type_identifier', (n) => (n.text === 'var' || isTypeVariable(n.text) ? undefined : n.text)],
  ['scoped_type_identifier', (n) => n.text.replace(/\s/g, '')],
  ['array_type', (n) => collectionOf(child(n, 'element'))],
  ['annotated_type', (n) => javaType(namedChildren(n).pop())],
  ['generic_type', genericType],
]);

/** A declared type for the IR; undefined for primitives, `var` and type variables. */
function javaType(n: Syn | undefined): string | undefined {
  return n && TYPE_READERS.get(n.type)?.(n);
}

function collectionOf(item: Syn | undefined): string | undefined {
  const type = javaType(item);
  return type && `[]${type}`;
}

function genericType(n: Syn): string | undefined {
  const name = typeName(n);
  if (CONTAINERS.has(name)) return collectionOf(typeArgs(n)[0]);
  return MAPS.has(name) ? collectionOf(typeArgs(n)[1]) : name;
}

const CHAIN: ChainRules = new Map([
  ['identifier', chainStart], ['this', chainStart], ['super', chainStart],
  ['field_access', chainStep((n) => `.${child(n, 'field')?.text ?? ''}`, 'object')],
  ['array_access', chainStep(() => '[]', 'array')],
  ['parenthesized_expression', chainInner],
  ['method_invocation', (n, tail) => {
    const call = `${child(n, 'name')?.text ?? ''}()`, object = child(n, 'object');
    return object ? { tail: `.${call}${tail}`, next: object } : { start: call };
  }],
  ['object_creation_expression', (n) => { const t = child(n, 'type'); return t && { start: `${typeName(t)}()` }; }],
  ['cast_expression', (n) => { const t = javaType(child(n, 'type')); return t && !t.startsWith('[]') ? { start: `${t}()` } : undefined; }],
]);

/** `this.repo.find(x).name` as "this.repo.find().name"; undefined when it does not start with a name or a type. */
const chainOf = (n: Syn | undefined): string | undefined => readChain(n, CHAIN);

function valueType(n: Syn | undefined, vars: VarTypes): string | undefined {
  const chain = chainOf(n);
  if (!chain) return undefined;
  return /^[\w$]+$/.test(chain) ? vars.lookup(chain) ?? `=${chain}` : `=${chain}`;
}

/** Text of a "string" or of a text block. */
const literalText = ({ text }: Syn): string => (text.startsWith('"""') ? text.slice(3, -3).trim() : text.slice(1, -1));

/** Value of a string expression; parts that are not known here become `unknown(part)`. */
function stringValue(f: JavaFile, n: Syn | undefined, unknown?: (part: Syn) => string, depth = 0): string | undefined {
  if (!n || depth > MAX_DEPTH) return undefined;
  if (n.type === 'string_literal') return literalText(n);
  if (n.type === 'parenthesized_expression') return stringValue(f, namedChildren(n)[0], unknown, depth + 1);
  if (n.type === 'binary_expression' && child(n, 'operator')?.text === '+') {
    const sides = ['left', 'right'].map((side) => stringValue(f, child(n, side), unknown, depth + 1));
    return sides.includes(undefined) ? undefined : sides.join('');
  }
  return constantValue(f, n) ?? unknown?.(n);
}

/** Value of `NAME` or `Type.NAME`, when this file defines it. */
function constantValue(f: JavaFile, n: Syn): string | undefined {
  return n.type === 'identifier' || n.type === 'field_access' ? f.constants.get(n.text.split('.').pop()!) : undefined;
}

/** A URL in a call, with the parts only known at run time as ":param". */
function urlArgument(f: JavaFile, n: Syn | undefined): string | undefined {
  const url = stringValue(f, n, () => ':param');
  return url === ':param' ? undefined : url?.replace(/\{[^}]*\}/g, ':param');
}

// ===================================================================== annotations

const modifierText = (n: Syn): string => namedOrPlain(ofType(n, 'modifiers')[0]);
const namedOrPlain = (n: Syn | undefined): string => (n ? n.children.filter((c) => !/annotation$/.test(c.type)).map((c) => c.text).join(' ') : '');

function annotationsOf(n: Syn): Annotation[] {
  return ofType(ofType(n, 'modifiers')[0], 'annotation', 'marker_annotation').map((a) => ({ name: child(a, 'name')!.text.split('.').pop()!, args: child(a, 'arguments') }));
}

/** Values of an annotation argument; the unnamed argument counts as "value". Arrays are flattened. */
function argument(a: Annotation | undefined, ...keys: string[]): Syn[] {
  const values: Syn[] = [];
  for (const arg of namedChildren(a?.args)) {
    const pair = arg.type === 'element_value_pair';
    if (!keys.includes(pair ? child(arg, 'key')!.text : 'value')) continue;
    const value = pair ? child(arg, 'value') : arg;
    if (value) values.push(...(value.type === 'element_value_array_initializer' ? namedChildren(value) : [value]));
  }
  return values;
}

const argText = (a: Annotation): string => a.args?.text.slice(1, -1) ?? '';

/** Paths of a mapping annotation. A constant defined in another file stays visible as ":NAME". */
function pathsOf(f: JavaFile, a: Annotation | undefined): string[] {
  return argument(a, 'value', 'path').map((v) => stringValue(f, v, (part) => `{${part.text.split('.').pop()!.replace(/\W/g, '')}}`) ?? '');
}

// ===================================================================== the walk

const VISITORS = new Map<string, (f: JavaFile, n: Syn, scope: Scope) => Scope | void>([
  ['package_declaration', (f, n) => { f.out.packageName = f.out.namespace = namedChildren(n).pop()!.text.replace(/\s/g, ''); }],
  ['import_declaration', importDeclaration],
  ['class_declaration', declareType], ['interface_declaration', declareType], ['enum_declaration', declareType], ['record_declaration', declareType], ['annotation_type_declaration', declareType],
  ['method_declaration', declareMethod], ['constructor_declaration', declareMethod], ['compact_constructor_declaration', declareMethod],
  ['field_declaration', fieldDeclaration], ['constant_declaration', fieldDeclaration],
  ['local_variable_declaration', (_, n, { vars }) => { for (const d of ofType(n, 'variable_declarator')) declareVariable(n, d, vars); }],
  ['enhanced_for_statement', (_, n, { vars }) => vars.assign(child(n, 'name')?.text ?? '', javaType(child(n, 'type')) ?? elementOf(valueType(child(n, 'value'), vars)))],
  ['resource', (_, n, { vars }) => { if (child(n, 'name')) vars.assign(child(n, 'name')!.text, javaType(child(n, 'type')) ?? valueType(child(n, 'value'), vars)); }],
  ['catch_formal_parameter', (_, n, { vars }) => vars.assign(child(n, 'name')?.text ?? '', undefined)],
  ['lambda_expression', (_, n, { vars }) => lambdaParameters(n, vars)],
  ['method_invocation', invocation],
  ['object_creation_expression', (_, n, { sym }) => { const t = child(n, 'type'); if (t) sym?.calls.push(typeName(t)); }],
  ['method_reference', methodReference],
]);

/** Records what one node means and returns the scope of its body. */
function visit(f: JavaFile, n: Syn, scope: Scope): Scope {
  return (VISITORS.get(n.type)?.(f, n, scope) as Scope | undefined) ?? scope;
}

/** `Line::amount`, which is called wherever it is passed to. */
function methodReference(_: JavaFile, n: Syn, { sym }: Scope): void {
  const [target, member] = namedChildren(n);
  const chain = chainOf(target) ?? target?.text;
  if (chain && member && /^[\w$.()]+$/.test(chain)) sym?.calls.push(`${chain}.${member.text}`);
}

function declareVariable(n: Syn, d: Syn, vars: VarTypes): void {
  const declared = child(n, 'type');
  const type = javaType(declared);
  const isArray = !!child(d, 'dimensions');
  vars.assign(child(d, 'name')!.text, declared?.text === 'var' ? valueType(child(d, 'value'), vars) : type && isArray ? `[]${type}` : type);
}

function lambdaNames(lambda: Syn): Syn[] {
  const params = child(lambda, 'parameters');
  return params?.type === 'identifier' ? [params] : namedChildren(params);
}

/** Lambda parameters: `u` in `users.forEach(u -> …)` is an element of `users`. */
function lambdaParameters(n: Syn, vars: VarTypes): void {
  const call = n.parent?.parent;
  const receiver = call?.type === 'method_invocation' ? valueType(child(call, 'object'), vars) : undefined;
  const names = lambdaNames(n);
  for (const p of names) {
    if (p.type === 'identifier') vars.assign(p.text, names.length === 1 ? elementOf(receiver) : undefined);
    else vars.assign(child(p, 'name')?.text ?? '', javaType(child(p, 'type')));
  }
}

function importDeclaration({ out }: JavaFile, n: Syn): void {
  const name = namedChildren(n)[0]?.text.replace(/\s/g, '');
  if (!name) return;
  const isStatic = n.children.some((c) => c.type === 'static');
  const wildcard = n.children.some((c) => c.type === 'asterisk');
  const parts = name.split('.');
  const last = parts[parts.length - 1];
  let specifier = wildcard ? `${name}.*` : name;
  let locals: Record<string, string> = { [last]: last };
  if (wildcard) locals = { '*': '*' };
  if (isStatic) {
    // `import static a.b.Util.max` uses the class a.b.Util
    specifier = wildcard ? name : parts.slice(0, -1).join('.');
    const owner = wildcard ? last : parts[parts.length - 2];
    locals = wildcard ? { [owner]: owner } : { [last]: `${owner}.${last}` };
  }
  out.imports.push({ specifier, kind: 'static', locals, line: n.line });
}

// ===================================================================== types

const GUARD = /^(PreAuthorize|Secured|RolesAllowed)$/;

function declareType(f: JavaFile, n: Syn, scope: Scope): Scope {
  const { out } = f;
  const name = child(n, 'name')!.text;
  const annotations = annotationsOf(n);
  const { ext, impl } = supertypes(n);
  const names = annotations.map((a) => a.name);
  const extNames = ext.map(typeName), implNames = impl.map(typeName);
  const line = declarationLine(n);
  const keyword = n.type.replace(/_(type_)?declaration$/, '');
  const list = (types: Syn[], word: string) => (types.length ? ` ${word} ${types.map((t) => t.text).join(', ')}` : '');
  const sym: SymbolInfo = {
    name, qname: name, kind: jvmKind(name, names, extNames, implNames, false), line, endLine: n.endLine, signature: snippetSignature(`${keyword} ${name}${list(ext, 'extends')}${list(impl, 'implements')}`),
    exported: !/\bprivate\b/.test(modifierText(n)), complexity: 0, cognitive: 0, loc: n.endLine - line + 1, params: 0, calls: [], renders: [], decorators: names, extends: extNames, implements: implNames,
  };
  const type = typeInfo(f, sym, annotations, scope.type?.sym.name);
  for (const p of namedChildren(child(n, 'parameters'))) type.fields.declare(child(p, 'name')?.text ?? '', javaType(child(p, 'type'))); // record components
  out.declaredTypes.push(name);
  out.symbols.push(sym);
  out.exports.push({ name, kind: keyword, line });
  f.types.push(type);
  repositoryModel(out, sym, [...ext, ...impl]);
  if (sym.kind === 'model') entityModel(f, n, type);
  return { type, sym, vars: type.fields };
}

function supertypes(n: Syn): { ext: Syn[]; impl: Syn[] } {
  const listed = (type: string) => namedChildren(ofType(ofType(n, type)[0], 'type_list')[0]);
  return { ext: [...namedChildren(child(n, 'superclass')), ...listed('extends_interfaces')], impl: listed('super_interfaces') };
}

function typeInfo(f: JavaFile, sym: SymbolInfo, annotations: Annotation[], outer: string | undefined): TypeInfo {
  const mapping = annotations.find((a) => a.name === 'RequestMapping' || a.name === 'Path');
  return {
    sym, outer, annotations, fields: new VarTypes(), abstracts: {}, injects: new Set(), prefixes: mapping ? orRoot(pathsOf(f, mapping)) : null,
    middleware: annotations.filter((a) => GUARD.test(a.name)).map((a) => a.name + (a.args ? `(${argText(a)})` : '')),
  };
}

/** The model of a Spring Data repository: `JpaRepository<Order, Long>`. */
function repositoryModel(out: ParsedFile, sym: SymbolInfo, supers: Syn[]): void {
  const repository = supers.find((t) => t.type === 'generic_type' && /^(Jpa|Crud|ListCrud|PagingAndSorting|Mongo|ReactiveCrud)Repository$/.test(typeName(t)));
  const model = repository && typeArgs(repository)[0];
  if (model) out.modelUses.push({ model: model.text, line: sym.line, symbol: sym.name, op: 'repository' });
}

const orRoot = (paths: string[]): string[] => (paths.length ? paths : ['']);

/** Line of the declaration itself, below its annotations. */
function declarationLine(n: Syn): number {
  const modifiers = ofType(n, 'modifiers')[0];
  const first = modifiers?.children.find((c) => !/annotation$/.test(c.type)) ?? n.children.find((c) => c !== modifiers);
  return (first ?? n).line;
}

const RELATION = /^(OneToMany|ManyToOne|OneToOne|ManyToMany)$/;

function entityModel({ out }: JavaFile, n: Syn, { sym, annotations }: TypeInfo): void {
  const relations: { type: string; target: string }[] = [];
  const fields: string[] = [];
  for (const field of ofType(child(n, 'body'), 'field_declaration')) {
    if (/\bstatic\b/.test(modifierText(field))) continue;
    fields.push(...ofType(field, 'variable_declarator').map((d) => child(d, 'name')!.text));
    const relation = annotationsOf(field).find((a) => RELATION.test(a.name));
    const target = javaType(child(field, 'type'))?.replace(/^\[\]/, '');
    if (relation && target) relations.push({ type: relation.name, target });
  }
  const table = argument(annotations.find((a) => a.name === 'Table'), 'name')[0];
  out.models.push({ name: sym.name, line: sym.line, orm: 'jpa', table: table?.type === 'string_literal' ? table.text.slice(1, -1) : undefined, relations, fields });
}

/** Declares the fields of a type, and which of them are injected. */
function fieldDeclaration(_: JavaFile, n: Syn, { type }: Scope): void {
  const declared = child(n, 'type');
  if (!type) return;
  for (const d of ofType(n, 'variable_declarator')) type.fields.declare(child(d, 'name')!.text, javaType(declared));
  if (declared && /^[A-Z]\w+/.test(declared.text) && isInjected(n)) type.injects.add(typeName(declared));
}

/** `@Autowired`, or `private final` and set by the constructor. */
function isInjected(n: Syn): boolean {
  if (annotationsOf(n).some((a) => /^(Autowired|Inject|Resource)$/.test(a.name))) return true;
  const modifiers = new Set(modifierText(n).split(/\s+/));
  return modifiers.has('private') && modifiers.has('final') && !modifiers.has('static') && ofType(n, 'variable_declarator').some((d) => !child(d, 'value'));
}

/** Fills in what is only known once the whole file has been read. */
function finishTypes(f: JavaFile): void {
  for (const [sym, vars] of f.locals) sym.typing!.vars = vars.record();
  for (const { sym, outer, fields, abstracts, injects } of f.types) {
    sym.injects = [...injects];
    sym.typing = { outer, fields: fields.record(), ...(Object.keys(abstracts).length ? { abstracts } : {}) };
    sym.complexity = f.out.symbols.filter((s) => s.parent === sym.qname).reduce((a, s) => a + s.complexity, 0);
  }
}

// ===================================================================== methods

function declareMethod(f: JavaFile, n: Syn, scope: Scope): Scope {
  const { type } = scope;
  const params = namedChildren(child(n, 'parameters')).filter((p) => /parameter$/.test(p.type));
  if (!type || isAnonymousMember(n)) { declareParameters(params, scope.vars); return scope; }
  if (!child(n, 'body')) { type.abstracts[child(n, 'name')!.text] = javaType(child(n, 'type')) ?? '?'; return scope; }
  const annotations = annotationsOf(n);
  const sym = methodSymbol(n, type, params.length, annotations);
  f.out.symbols.push(sym);
  const vars = new VarTypes(type.fields);
  f.locals.set(sym, vars);
  declareParameters(params, vars);
  if (n.type === 'constructor_declaration') injectParameters(type, params);
  if (sym.name === 'main' && /\bstatic\b/.test(modifierText(n))) f.out.flags.push('entry');
  for (const a of annotations) {
    annotatedRoute(f, type, sym, a, annotations);
    annotatedListener(f, sym, a, params);
  }
  return { type, sym, vars };
}

/** A method of an anonymous class belongs to the method that creates the object. */
const isAnonymousMember = (n: Syn): boolean => isAnonymousClass(n.parent?.parent);

function methodSymbol(n: Syn, type: TypeInfo, params: number, annotations: Annotation[]): SymbolInfo {
  const name = child(n, 'name')!.text, returns = child(n, 'type');
  const cx = complexityOf(child(n, 'body'), JAVA_COMPLEXITY);
  const line = declarationLine(n);
  return {
    name, qname: `${type.sym.name}.${name}`, kind: 'method', line, endLine: n.endLine, signature: snippetSignature(`${returns ? `${returns.text} ` : ''}${name}${child(n, 'parameters')?.text ?? '()'}`),
    exported: !/\bprivate\b/.test(modifierText(n)), parent: type.sym.name, complexity: cx.cyclomatic, cognitive: cx.cognitive, loc: n.endLine - line + 1, params,
    calls: [], renders: [], decorators: annotations.map((a) => a.name), async: false, typing: { returns: javaType(returns) },
  };
}

function injectParameters(type: TypeInfo, params: Syn[]): void {
  for (const p of params) {
    const t = child(p, 'type');
    if (t && /^[A-Z]\w+/.test(t.text)) type.injects.add(typeName(t));
  }
}

function declareParameters(params: Syn[], vars: VarTypes): void {
  for (const p of params) {
    if (p.type !== 'spread_parameter') { vars.assign(child(p, 'name')?.text ?? '', javaType(child(p, 'type'))); continue; }
    const declarator = ofType(p, 'variable_declarator')[0];
    const item = javaType(namedChildren(p).find((c) => c !== declarator && c.type !== 'modifiers'));
    if (declarator) vars.assign(child(declarator, 'name')!.text, item && `[]${item}`);
  }
}

const JAX_VERB = /^(GET|POST|PUT|DELETE|PATCH)$/;

function routeVerbs(a: Annotation): string[] {
  const mapped = VERB_ANN.get(a.name);
  if (mapped) return [mapped];
  if (a.name === 'RequestMapping') return orAny(argument(a, 'method').map((m) => m.text.split('.').pop()!));
  return JAX_VERB.test(a.name) ? [a.name] : [];
}
const orAny = (verbs: string[]): string[] => (verbs.length ? verbs : ['ANY']);

function annotatedRoute(f: JavaFile, type: TypeInfo, sym: SymbolInfo, a: Annotation, annotations: Annotation[]): void {
  if (type.sym.kind !== 'controller' && type.prefixes === null) return;
  const jax = JAX_VERB.test(a.name);
  const paths = orRoot(pathsOf(f, jax ? annotations.find((x) => x.name === 'Path') : a));
  const middleware = [...type.middleware, ...annotations.filter((x) => GUARD.test(x.name)).map((x) => x.name)];
  for (const method of routeVerbs(a)) for (const prefix of type.prefixes ?? ['']) for (const path of paths) {
    f.out.routes.push({
      method, path: paramPath(joinUrl(prefix, path)), line: sym.line, framework: jax ? 'jax-rs' : 'spring', handler: sym.qname, symbol: sym.qname, middleware,
      confidence: 0.95, evidence: `@${a.name}(${argText(a).slice(0, 40)}) on ${sym.qname}`,
    });
  }
}

const MESSAGE_LISTENERS = new Map<string, 'topic' | 'queue'>([['KafkaListener', 'topic'], ['RabbitListener', 'queue'], ['JmsListener', 'queue'], ['SqsListener', 'queue']]);

/** Scheduled jobs, message listeners and Spring event listeners. */
function annotatedListener(f: JavaFile, sym: SymbolInfo, a: Annotation, params: Syn[]): void {
  const at = { line: sym.line, symbol: sym.qname };
  const channel = MESSAGE_LISTENERS.get(a.name);
  if (channel) {
    const names = argument(a, 'value', 'topics', 'queues', 'destination', 'queueNames').map((v) => stringValue(f, v));
    for (const name of names) if (name) f.out.events.push({ kind: 'listen', name, channel, ...at });
  } else if (a.name === 'Scheduled') {
    f.out.jobs.push({ name: sym.qname, kind: 'scheduled', schedule: argText(a).slice(0, 60), ...at });
  } else if (/^(Transactional)?EventListener$/.test(a.name)) {
    const event = child(params[0], 'type');
    if (event) f.out.events.push({ kind: 'listen', name: typeName(event), channel: 'event', ...at });
  }
}

// ===================================================================== calls

const REST_TEMPLATE = /^(getForObject|getForEntity|postForObject|postForEntity|put|delete|exchange)$/;

function clientVerb(call: string): string {
  if (call.startsWith('post')) return 'POST';
  return call === 'put' || call === 'delete' ? call.toUpperCase() : 'GET';
}

/** A method call, with its receiver described by type (when known) and text. */
interface Invocation { n: Syn; name: string; object: Syn | undefined; args: Syn[]; receiver: string; vars: VarTypes }

function invocation(f: JavaFile, n: Syn, { sym, vars }: Scope): void {
  const chain = chainOf(n);
  const args = namedChildren(child(n, 'arguments'));
  if (chain) sym?.calls.push(`${chain.slice(0, -2)}/${args.length}`); // the count tells overloads apart
  const object = child(n, 'object');
  const type = object?.type === 'identifier' ? vars.lookup(object.text) : undefined;
  const call: Invocation = { n, name: child(n, 'name')!.text, object, args, receiver: plainName(`${type ?? ''} ${object?.text.slice(-60) ?? ''}`), vars };
  httpRequest(f, call);
  if (call.name === 'send' && /template/i.test(call.receiver)) sentMessage(f, call);
  else if (/^publish(Event)?$/.test(call.name)) publishedEvent(f, call);
}

function httpRequest(f: JavaFile, call: Invocation): void {
  const method = restTemplateVerb(call) ?? webClientVerb(call);
  const url = method && urlArgument(f, call.args[0]);
  const nu = url ? normalizeUrl(url) : null;
  if (method && nu) f.out.httpCalls.push({ method, url: nu.url, host: nu.host, line: call.n.line, client: call.name === 'uri' ? 'WebClient' : 'RestTemplate', dynamic: nu.dynamic });
}

function restTemplateVerb({ name, args, receiver }: Invocation): string | undefined {
  if (!REST_TEMPLATE.test(name)) return undefined;
  const distinctive = /For(Object|Entity)$/.test(name);
  if (!distinctive && !/rest|template|http|client/i.test(receiver)) return undefined;
  return (name === 'exchange' ? args[1]?.text.match(/HttpMethod\.(\w+)/)?.[1] : undefined) ?? clientVerb(name);
}

/** The verb of `client.get().uri("…")`. */
function webClientVerb({ name, object }: Invocation): string | undefined {
  const verb = name === 'uri' && object?.type === 'method_invocation' ? child(object, 'name')!.text : '';
  return /^(get|post|put|delete|patch)$/.test(verb) ? verb.toUpperCase() : undefined;
}

function sentMessage(f: JavaFile, { n, args }: Invocation): void {
  const name = stringValue(f, args[0]);
  if (name) f.out.events.push({ kind: 'emit', name, channel: 'topic', line: n.line });
}

/** `publishEvent(new OrderPaid(…))`, or a variable holding the event. */
function publishedEvent(f: JavaFile, { n, args, vars }: Invocation): void {
  const [event] = args;
  const name = event?.type === 'object_creation_expression' ? typeName(child(event, 'type')!) : event?.type === 'identifier' ? vars.lookup(event.text)?.replace(/^=|\(\)$/g, '') : undefined;
  if (name && /^[A-Z]\w+$/.test(name)) f.out.events.push({ kind: 'emit', name, channel: 'event', line: n.line });
}

// ===================================================================== file-level facts

function fileFacts({ out }: JavaFile, text: string, root: Syn): void {
  const comments: Syn[] = [];
  const declared = new Set(out.declaredTypes), refs = new Set<string>();
  walk(root, (n) => {
    if (/comment$/.test(n.type)) comments.push(n);
    else if (/identifier$/.test(n.type) && /^[A-Z]\w{2,}$/.test(n.text) && !declared.has(n.text) && !COMMON_TYPES.test(n.text)) refs.add(n.text);
  });
  out.commentLines = commentLineCount(comments);
  out.typeRefs = [...refs].slice(0, 300);
  const code = blankOut(text, comments);
  if (/(PreAuthorize|SecurityFilterChain|PasswordEncoder|Authentication|UserDetailsService|BCrypt)/.test(code)) {
    out.flags.push('auth');
    out.security.push({ rule: 'auth-sensitive-area', line: 1, severity: 'info', category: 'auth', message: 'Authentication / authorization code' });
  }
  out.security.push(...scanPatterns(code, new LineIndex(code), JAVA_SECURITY));
  if (!out.flags.includes('entry') && /SpringApplication\.run/.test(code)) out.flags.push('entry');
}
