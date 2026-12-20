import type { ParsedFile, SymbolInfo } from '../ir.js';
import { readable } from './c-preprocess.js';
import type { PatternRule } from './common.js';
import { Declarations, plainFacts, type TypeScope } from './declare.js';
import { VarTypes, chainInner, chainStart, chainStep, child, elementOf, isolateClosures, namedChildren, ofType, parseTree, readChain, walk, walkScoped, type ChainRules, type ClosureRules, type ComplexityRules, type Syn } from './syntax.js';

/**
 * C and C++, read from their syntax trees. The preprocessor is not run: code behind macros is read as it is written,
 * and so are all branches of an `#if` that are complete in themselves (see c-preprocess.ts).
 */

const C_COMPLEXITY: ComplexityRules = {
  branches: new Set(['if_statement', 'for_statement', 'for_range_loop', 'while_statement', 'do_statement', 'catch_clause', 'conditional_expression']),
  alternatives: new Set(['case_statement']),
  nests: new Set(['if_statement', 'for_statement', 'for_range_loop', 'while_statement', 'do_statement', 'catch_clause', 'switch_statement', 'lambda_expression']),
  separate: new Set(['class_specifier', 'struct_specifier']),
  logical: new Set(['&&', '||']),
};

const C_CLOSURES: ClosureRules = {
  isClosure: (n) => n.type === 'lambda_expression',
  declares: (n) => {
    if (n.type === 'declaration') return declaratorsOf(n).map((d) => readDeclarator(d).name);
    return /^(optional_)?parameter_declaration$|^for_range_loop$/.test(n.type) ? [readDeclarator(child(n, 'declarator')).name] : [];
  },
  isVariable: ({ parent }) => parent!.type !== 'qualified_identifier',
};

const C_SECURITY: PatternRule[] = [
  { re: /(?<![\w.>:])(?:gets|strcpy|strcat|vsprintf|sprintf)\s*\(/, rule: 'unbounded-copy', message: 'Writes to a buffer without checking its size', severity: 'medium', category: 'injection' },
  { re: /(?<![\w.>:])(?:system|popen|execl|execlp|execv|execvp)\s*\(/, rule: 'command-execution', message: 'Executes OS processes', severity: 'medium', category: 'exec' },
  { re: /(?<![\w.>:])f?printf\s*\(\s*(?:stderr\s*,\s*)?[a-z_]\w*\s*\)/, rule: 'format-string', message: 'A variable is used as the format string', severity: 'medium', category: 'injection' },
  { re: /\b(?:MD5|SHA1)(?:_Init|_Update|\s*\()/, rule: 'weak-hash', message: 'Weak hash algorithm', severity: 'low', category: 'crypto' },
  { re: /SSL_VERIFY_NONE|CURLOPT_SSL_VERIFYPEER\s*,\s*0/, rule: 'tls-verification-disabled', message: 'TLS verification disabled', severity: 'high', category: 'config' },
];

interface Scope {
  type: TypeScope | null;
  sym: SymbolInfo | null;
  vars: VarTypes;
  /** Inside a nameless namespace, whose content other files cannot use. */
  hidden: boolean;
}

interface CFile {
  out: ParsedFile;
  decl: Declarations;
  classes: Set<string>;
  namespaces: Set<string>;
  /** Functions and classes that this file announces without defining them. */
  promised: Set<string>;
  aliases: Record<string, string>;
}

export function parseC(text: string, rel: string, out: ParsedFile): void {
  const language = out.language === 'c' && /\.h$/i.test(rel) && looksLikeCpp(text) ? 'cpp' : out.language === 'c' ? 'c' : 'cpp';
  out.language = language;
  const { root } = parseTree(language, text, readable(text));
  // macros regularly confuse the grammar, which recovers well: only a file that is mostly unreadable is worth a note
  const unreadable = unreadableShare(root, text);
  if (unreadable > 0.25) out.parseErrors.push(`About ${Math.round(unreadable * 100)}% of this file could not be read, probably because of macros; the rest was analysed`);
  isolateClosures(root, C_CLOSURES);
  const f: CFile = { out, decl: new Declarations(out), classes: new Set(), namespaces: new Set(), promised: new Set(), aliases: {} };
  walk(root, (n) => {
    if (CLASS.test(n.type) && child(n, 'body')) f.classes.add(className(n) ?? '');
    if (n.type === 'namespace_definition') for (const name of nameParts(child(n, 'name'))) f.namespaces.add(name);
  });
  walkScoped<Scope>(root, { type: null, sym: null, vars: new VarTypes(), hidden: false }, (n, scope) => visit(f, n, scope));
  f.decl.finish();
  Object.assign(out.meta, { namespaces: [...f.namespaces], promised: [...f.promised], aliases: f.aliases });
  plainFacts(out, text, root, C_SECURITY, /\b(?:crypt|bcrypt|argon2|EVP_VerifyFinal|pam_authenticate|jwt_decode)\w*\s*\(/);
}

const looksLikeCpp = (text: string): boolean => /^\s*(?:class\s+\w+|namespace\b|template\s*<|using\s+\w+|public:|private:|protected:|#\s*include\s*<[a-z_]+>)|\b\w+::\w|\b(?:virtual|constexpr|nullptr|noexcept|operator)\b/m.test(text.replace(/\/\*[^]*?\*\/|\/\/[^\n]*|"(?:[^"\\\n]|\\.)*"/g, ''));



function unreadableShare(root: Syn, text: string): number {
  let bad = 0;
  walk(root, (n) => { if (n.type === 'ERROR') { bad += n.end - n.start; return false; } });
  return text.length ? bad / text.length : 0;
}

// ===================================================================== names and types

const CLASS = /^(class|struct|union)_specifier$/;

/** `a::b<T>::c` as its names. */
function nameParts(n: Syn | undefined): string[] {
  if (!n) return [];
  if (/^(qualified_identifier|nested_namespace_specifier)$/.test(n.type)) return n.type === 'qualified_identifier' ? [...nameParts(child(n, 'scope')), ...nameParts(child(n, 'name'))] : namedChildren(n).flatMap(nameParts);
  if (/^template_(type|function|method)$/.test(n.type)) return nameParts(child(n, 'name'));
  if (n.type === 'dependent_name') return nameParts(namedChildren(n)[0]);
  return [n.type === 'destructor_name' || n.type === 'operator_name' ? n.text.replace(/\s+/g, '') : n.text];
}

const className = (n: Syn): string | undefined => nameParts(child(n, 'name')).pop();

interface Declarator { name: Syn | undefined; fn: Syn | undefined; variable: boolean }

/** The name in a declarator such as `*(&name)[3]`, and its parameters when it declares a function. */
function readDeclarator(start: Syn | undefined): Declarator {
  let fn: Syn | undefined, variable = false, n = start;
  for (let i = 0; n && i < 30; i++) {
    if (n.type === 'function_declarator' && !fn) fn = n;
    if (n.type === 'parenthesized_declarator' && fn) variable = true; // a pointer to a function
    const next: Syn | undefined = child(n, 'declarator') ?? (/declarator$/.test(n.type) ? namedChildren(n).find((c) => /declarator$|identifier$|_name$/.test(c.type)) : undefined);
    if (!next) break;
    n = next;
  }
  return { name: n && /identifier$|_name$|^template_function$/.test(n.type) ? n : undefined, fn: variable ? undefined : fn, variable };
}

const declaratorsOf = (n: Syn): Syn[] => n.children.filter((c) => c.field === 'declarator');

/** Pointers that own what they point to, and other wrappers that are used like the value inside. */
const TRANSPARENT = /^(unique_ptr|shared_ptr|weak_ptr|optional|reference_wrapper|scoped_refptr|intrusive_ptr|not_null|atomic|RefPtr|QPointer|QSharedPointer|QScopedPointer)$/;
const CONTAINERS = /^(vector|list|deque|set|unordered_set|multiset|array|span|queue|stack|priority_queue|forward_list|initializer_list|QList|QVector|QSet)$/;
const MAPS = /^(map|unordered_map|multimap|unordered_multimap|QMap|QHash)$/;

/** A declared type for the IR; undefined for `auto` and for built-in types. */
function cType(n: Syn | undefined, depth = 0): string | undefined {
  if (!n || depth > 20) return undefined;
  if (n.type === 'type_descriptor') return cType(child(n, 'type'), depth + 1);
  if (CLASS.test(n.type) || n.type === 'enum_specifier') return className(n);
  if (n.type === 'type_identifier') return n.text;
  if (n.type !== 'template_type' && n.type !== 'qualified_identifier') return undefined;
  const parts = nameParts(n), last = parts[parts.length - 1];
  const args = templateArguments(n);
  if (TRANSPARENT.test(last)) return cType(args[0], depth + 1);
  const item = CONTAINERS.test(last) ? cType(args[0], depth + 1) : MAPS.test(last) ? cType(args[1], depth + 1) : parts.join('.');
  return item && (CONTAINERS.test(last) || MAPS.test(last)) ? `[]${item}` : item;
}

function templateArguments(n: Syn): Syn[] {
  let at: Syn | undefined = n;
  while (at?.type === 'qualified_identifier') at = child(at, 'name');
  return namedChildren(child(at, 'arguments'));
}

/** Type of a declared variable; an array holds many. */
function variableType(type: Syn | undefined, declarator: Syn | undefined): string | undefined {
  const t = cType(type);
  return t && declarator?.type === 'array_declarator' ? `[]${t}` : t;
}

const CAST = /^(static|dynamic|reinterpret|const|static_pointer|dynamic_pointer)(_pointer)?_cast$/;

const CHAIN: ChainRules = new Map([
  ['identifier', chainStart], ['this', chainStart],
  ['field_expression', chainStep((n) => `.${nameParts(child(n, 'field')).pop() ?? ''}`, 'argument')],
  ['subscript_expression', chainStep(() => '[]', 'argument')],
  ['pointer_expression', chainStep(() => '', 'argument')],
  ['parenthesized_expression', chainInner],
  ['qualified_identifier', (n) => ({ start: nameParts(n).join('.') })],
  ['template_function', (n) => ({ start: nameParts(n).join('.') })],
  ['call_expression', (n, tail) => {
    const fn = child(n, 'function'), name = nameParts(fn).pop() ?? '';
    const made = /^make_(unique|shared)$/.test(name) || CAST.test(name) ? cType(templateArguments(fn!)[0]) : undefined;
    if (made) return { start: `${made}()` };
    const moved = /^(move|forward|ref|cref)$/.test(name) && fn!.type !== 'field_expression' ? namedChildren(child(n, 'arguments'))[0] : undefined;
    return moved ? { tail, next: moved } : { tail: `()${tail}`, next: fn };
  }],
  ['new_expression', (n) => { const t = cType(child(n, 'type')); return t ? { start: `${t}()` } : undefined; }],
  ['cast_expression', (n) => { const t = cType(child(n, 'type')); return t && !t.startsWith('[]') ? { start: `${t}()` } : undefined; }],
]);

const chainOf = (n: Syn | undefined): string | undefined => readChain(n, CHAIN);

function valueType(n: Syn | undefined, vars: VarTypes): string | undefined {
  const chain = chainOf(n);
  if (!chain) return undefined;
  return /^[\w$]+$/.test(chain) ? vars.lookup(chain) ?? `=${chain}` : `=${chain}`;
}

// ===================================================================== the walk

const VISITORS = new Map<string, (f: CFile, n: Syn, scope: Scope) => Scope | void>([
  ['preproc_include', include],
  ['namespace_definition', (_, n, scope) => ({ ...scope, hidden: scope.hidden || !child(n, 'name') })],
  ['class_specifier', declareType], ['struct_specifier', declareType], ['union_specifier', declareType], ['enum_specifier', declareEnum],
  ['type_definition', typeDefinition], ['alias_declaration', (f, n) => addAlias(f, child(n, 'name')?.text, cType(child(n, 'type')))],
  ['function_definition', declareFunction],
  ['field_declaration', memberDeclaration],
  ['declaration', declaration],
  ['for_range_loop', (_, n, { vars }) => assign(vars, child(n, 'declarator'), variableType(child(n, 'type'), undefined) ?? elementOf(valueType(child(n, 'right'), vars)))],
  ['lambda_expression', (_, n, { vars }) => parameters(readDeclarator(child(n, 'declarator')).fn ?? child(n, 'declarator'), vars)],
  ['catch_clause', (_, n, { vars }) => parameters(n, vars)],
  ['call_expression', call],
  ['new_expression', (_, n, { sym }) => { const t = cType(child(n, 'type')); if (t) sym?.calls.push(t); }],
]);

function visit(f: CFile, n: Syn, scope: Scope): Scope {
  return (VISITORS.get(n.type)?.(f, n, scope) as Scope | undefined) ?? scope;
}

function include({ out }: CFile, n: Syn): void {
  const path = child(n, 'path');
  if (!path || !/^["<]/.test(path.text)) return;
  // `<…>` is looked up on the include path only
  out.imports.push({ specifier: path.text.startsWith('<') ? path.text : path.text.slice(1, -1), kind: 'include', locals: { '*': '*' }, line: n.line });
}

const addAlias = (f: CFile, name: string | undefined, target: string | undefined): void => { if (name && target && name !== target) f.aliases[name] = target; };

// ---------------------------------------------------------------- types

function declareType(f: CFile, n: Syn, scope: Scope): Scope | void {
  const body = child(n, 'body');
  const name = className(n) ?? (n.parent?.type === 'type_definition' ? declaratorsOf(n.parent).map((d) => readDeclarator(d).name?.text)[0] : undefined);
  if (!name) return;
  if (!body) { if (/^(declaration_list|translation_unit)$/.test(n.parent?.type ?? '')) f.promised.add(name); return; }
  if (f.decl.types.some((t) => t.sym.name === name)) return { ...scope, type: null };
  const bases = namedChildren(ofType(n, 'base_class_clause')[0]).map((b) => nameParts(b).join('.')).filter((_, i, all) => !/^(public|private|protected|virtual)$/.test(all[i]));
  const keyword = n.type.replace('_specifier', '');
  const type = f.decl.type(n, {
    name, keyword, kind: isInterface(body) ? 'interface' : keyword === 'class' ? 'class' : 'struct', extends: bases, heritage: bases.length ? ` : ${bases.join(', ')}` : '', exported: !scope.hidden,
  });
  if (scope.type) type.outer = scope.type.sym.name;
  return { ...scope, type, sym: null, vars: type.fields };
}

/** A class with nothing but pure virtual functions. */
function isInterface(body: Syn): boolean {
  const members = namedChildren(body).filter((m) => /^(field_declaration|function_definition|declaration)$/.test(m.type));
  const pure = members.filter((m) => readDeclarator(child(m, 'declarator')).fn && child(m, 'default_value')?.text === '0');
  return pure.length > 0 && members.every((m) => pure.includes(m) || readDeclarator(child(m, 'declarator')).name?.type === 'destructor_name' || nameParts(readDeclarator(child(m, 'declarator')).name)[0]?.startsWith('~'));
}

function declareEnum(f: CFile, n: Syn, { hidden }: Scope): void {
  const name = className(n);
  if (name && child(n, 'body')) f.decl.type(n, { name, keyword: 'enum', kind: 'enum', exported: !hidden });
}

/** `typedef struct node Node;` */
function typeDefinition(f: CFile, n: Syn): void {
  const target = cType(child(n, 'type'));
  for (const d of declaratorsOf(n)) {
    const { name, fn, variable } = readDeclarator(d);
    if (name && !fn && !variable) addAlias(f, name.text, target);
  }
}

/** Fields of a class, and the functions that it announces. */
function memberDeclaration(_: CFile, n: Syn, { type }: Scope): void {
  if (!type) return;
  for (const d of declaratorsOf(n)) {
    const { name, fn } = readDeclarator(d);
    if (!name) continue;
    if (fn) type.abstracts[nameParts(name).pop()!] = cType(child(n, 'type')) ?? '?';
    else type.fields.declare(name.text, variableType(child(n, 'type'), d));
  }
}

// ---------------------------------------------------------------- functions and variables

const modifiers = (n: Syn): string => n.children.filter((c) => /specifier$|qualifier$|^virtual/.test(c.type) && !/^(class|struct|union|enum|placeholder)/.test(c.type)).map((c) => c.text).join(' ');
const parametersOf = (n: Syn | undefined): Syn[] => namedChildren(child(n, 'parameters')).filter((p) => /parameter_declaration$/.test(p.type) && p.text !== 'void');

function parameters(around: Syn | undefined, vars: VarTypes): void {
  for (const p of parametersOf(around)) {
    const d = child(p, 'declarator'), { name } = readDeclarator(d);
    if (name) vars.assign(name.text, variableType(child(p, 'type'), d));
  }
}

const assign = (vars: VarTypes, declarator: Syn | undefined, type: string | undefined): void => {
  const { name } = readDeclarator(declarator);
  if (name) vars.assign(name.text, type);
  else walk(declarator, (n) => { if (n.type === 'identifier') vars.assign(n.text, undefined); });
};

function declareFunction(f: CFile, n: Syn, scope: Scope): Scope {
  const { name, fn } = readDeclarator(child(n, 'declarator'));
  if (!name || !fn) return { ...scope, sym: scope.sym, vars: new VarTypes(scope.vars) };
  const returns = child(n, 'type'), parts = nameParts(name), params = parametersOf(fn);
  const isTest = !returns && !scope.type && parts.length === 1 && /^[A-Z][A-Z0-9_]+$/.test(parts[0]);
  const own = isTest ? macroName(fn, parts[0]) : parts[parts.length - 1];
  const owner = scope.type?.sym.name ?? ownerOf(f, parts, n, fn);
  const optional = params.filter((p) => p.type.startsWith('optional')).length;
  const { sym, vars } = f.decl.callable(n, C_COMPLEXITY, {
    name: own, parent: owner, params: params.length, optional, returns: cType(returns), decorators: isTest ? [parts[0]] : [],
    signature: `${modifiers(n)} ${returns?.text ?? ''} ${fn.text}`, exported: !scope.hidden && !(/\bstatic\b/.test(modifiers(n)) && !owner),
  }, scope.type?.fields);
  parameters(fn, vars);
  if (own === 'main' || own === 'WinMain' || own === 'wmain') f.out.flags.push('entry');
  return { ...scope, type: null, sym, vars };
}

/** `TEST(Suite, Name) { … }` declares the test Suite_Name. */
const macroName = (fn: Syn, macro: string): string => namedChildren(child(fn, 'parameters')).map((p) => p.text.replace(/\W+/g, '_')).filter(Boolean).join('_').slice(0, 80) || macro;

/** The class in `ns::Widget::draw`. What is not declared here is taken for a class unless it looks like a namespace. */
function ownerOf(f: CFile, parts: string[], n: Syn, fn: Syn): string | undefined {
  const owner = parts[parts.length - 2], own = parts[parts.length - 1];
  if (!owner) return undefined;
  const mustBeClass = f.classes.has(owner) || own === owner || own.startsWith('~') || ofType(n, 'field_initializer_list').length > 0 || ofType(fn, 'type_qualifier').length > 0;
  return mustBeClass || !f.namespaces.has(owner) ? owner : undefined;
}

/** Variables, and functions that are only announced. */
function declaration(f: CFile, n: Syn, { type, sym, vars, hidden }: Scope): void {
  const declared = child(n, 'type'), named = cType(declared);
  for (const d of declaratorsOf(n)) {
    const { name, fn } = readDeclarator(d);
    if (!name) { if (sym) assign(vars, d, undefined); continue; }
    // inside a function, `Thing x(y);` declares a variable
    if (fn && !sym) { if (type) type.abstracts[nameParts(name).pop()!] = named ?? '?'; else if (!hidden) f.promised.add(nameParts(name).pop()!); continue; }
    const value = child(d, 'value');
    const t = variableType(declared, child(d, 'declarator') ?? d) ?? (declared?.type === 'placeholder_type_specifier' ? valueType(value, vars) : undefined);
    if (sym) vars.assign(name.text, t);
    else if (t && !type) (f.out.vars ??= {})[name.text] = t;
    if (named && sym && (fn || /^(argument_list|initializer_list)$/.test(value?.type ?? ''))) sym.calls.push(named);
  }
}

function call(_: CFile, n: Syn, { sym, vars }: Scope): void {
  const fn = child(n, 'function'), chain = chainOf(fn);
  if (!chain || !sym) return;
  const args = namedChildren(child(n, 'arguments'));
  if (!CAST.test(nameParts(fn).pop() ?? '')) sym.calls.push(`${chain}/${args.length}`);
  const made = /^(std\.)?make_(unique|shared)$/.test(chain) ? cType(templateArguments(fn!)[0]) : undefined;
  if (made) sym.calls.push(made);
  // functions passed by name, as in `qsort(a, n, size, compare)`
  for (const a of args) {
    const passed = a.type === 'pointer_expression' ? child(a, 'argument') : a;
    if (passed && /^(qualified_)?identifier$/.test(passed.type) && !vars.lookup(passed.text)) sym.calls.push(nameParts(passed).join('.'));
  }
}
