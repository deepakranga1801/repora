import type { ParsedFile, SymbolInfo, SymbolKind } from '../ir.js';
import { Declarations, type TypeScope } from './declare.js';
import { VarTypes, chainInner, chainStep, child, elementOf, isolateClosures, namedChildren, ofType, readChain, walk, walkScoped, type ChainRules, type ClosureRules, type ComplexityRules, type Syn } from './syntax.js';

/** PHP classes, functions and calls, read from the syntax tree. What frameworks add is in php.ts. */

const PHP_COMPLEXITY: ComplexityRules = {
  branches: new Set(['if_statement', 'for_statement', 'foreach_statement', 'while_statement', 'do_statement', 'catch_clause', 'conditional_expression']),
  alternatives: new Set(['else_if_clause', 'case_statement', 'match_conditional_expression']),
  nests: new Set(['if_statement', 'for_statement', 'foreach_statement', 'while_statement', 'do_statement', 'catch_clause', 'switch_statement', 'match_expression', 'anonymous_function', 'arrow_function']),
  separate: new Set(['class_declaration', 'declaration_list']),
  logical: new Set(['&&', '||', '??', 'and', 'or']),
};

const PHP_CLOSURES: ClosureRules = {
  name: 'variable_name',
  isClosure: (n) => n.type === 'anonymous_function' || n.type === 'arrow_function',
  declares: (n) => (/^(simple|variadic)_parameter$/.test(n.type) ? [child(n, 'name')] : []),
  isVariable: (n) => n.text !== '$this',
};

/** Turns a class name as written into its full name. */
type Qualify = (name: string) => string;

interface Scope { type: TypeScope | null; sym: SymbolInfo | null; vars: VarTypes }

interface PhpFile {
  out: ParsedFile;
  decl: Declarations;
  qualify: Qualify;
  chains: ChainRules;
  kindOf: (name: string, ext: string[], impl: string[], body: string) => SymbolKind;
}

/** Declares what the file holds; returns the classes with the source of their bodies. */
export function phpDeclarations(out: ParsedFile, root: Syn, qualify: Qualify, kindOf: PhpFile['kindOf']): { sym: SymbolInfo; body: string }[] {
  isolateClosures(root, PHP_CLOSURES);
  const f: PhpFile = { out, decl: new Declarations(out), qualify, chains: chainRules(qualify), kindOf };
  const bodies = new Map<SymbolInfo, string>();
  walkScoped<Scope>(root, { type: null, sym: null, vars: new VarTypes() }, (n, scope) => {
    const inner = (VISITORS.get(n.type)?.(f, n, scope) as Scope | undefined) ?? scope;
    if (inner.type && inner.type !== scope.type) bodies.set(inner.type.sym, child(n, 'body')?.text ?? '');
    return inner;
  });
  f.decl.finish();
  return [...bodies].map(([sym, body]) => ({ sym, body }));
}

// ===================================================================== types and expressions

const isClassName = (n: Syn | undefined): n is Syn => n?.type === 'name' || n?.type === 'qualified_name';
const shortName = (name: string): string => name.split('\\').pop()!;

/** A declared type for the IR; undefined for built-in types and for a choice between classes. */
function phpType(f: PhpFile, n: Syn | undefined): string | undefined {
  if (!n) return undefined;
  if (n.type === 'optional_type') return phpType(f, namedChildren(n)[0]);
  if (n.type === 'union_type') {
    const classes = namedChildren(n).map((t) => phpType(f, t)).filter(Boolean);
    return classes.length === 1 ? classes[0] : undefined;
  }
  const name = n.type === 'named_type' ? namedChildren(n)[0] : undefined;
  return isClassName(name) ? classText(f, name) : undefined;
}

function classText(f: PhpFile, n: Syn): string {
  const around = /^(self|static)$/i.test(n.text) ? ownerOf(n) : undefined;
  return f.qualify(around ?? n.text);
}

function ownerOf(n: Syn): string | undefined {
  for (let p = n.parent; p; p = p.parent) if (/^(class|trait|enum|interface)_declaration$/.test(p.type)) return child(p, 'name')?.text;
  return undefined;
}

const BUILT_IN = /^(int|integer|string|bool|boolean|float|double|array|mixed|void|null|false|true|callable|iterable|object|resource|never|scalar|self|static|\$this)$/i;

/** A type in a comment: `User`, `User[]`, `Collection<int, User>` or `Collection|User[]`. */
function docType(f: PhpFile, text: string | undefined): string | undefined {
  const parts = (text ?? '').split('|').map((t) => t.trim().replace(/^\?/, '')).filter((t) => t && t !== 'null');
  for (const part of parts) {
    const item = part.match(/^([\w\\]+)\[\]$/)?.[1] ?? part.match(/^[\w\\]+<(?:[^,<>]+,\s*)?([\w\\]+)>$/)?.[1];
    if (item) return BUILT_IN.test(item) ? undefined : `[]${f.qualify(item)}`;
  }
  return parts.length === 1 && /^[\w\\]+$/.test(parts[0]) && !BUILT_IN.test(parts[0]) ? f.qualify(parts[0]) : undefined;
}

/** The comment right above a declaration. */
function commentAbove(n: Syn): string {
  const around = n.parent?.children ?? [], before = around[around.indexOf(n) - 1];
  return before?.type === 'comment' && before.text.startsWith('/**') ? before.text : '';
}

const scopeOf = (qualify: Qualify, n: Syn | undefined): string | undefined => {
  if (n?.type === 'relative_scope') return n.text === 'parent' ? 'super' : 'self';
  return isClassName(n) ? qualify(n.text) : undefined;
};

/** The class in `new Order(…)` or `Order::class`. */
const classIn = (n: Syn | undefined): Syn | undefined => namedChildren(n).find(isClassName);

function chainRules(qualify: Qualify): ChainRules {
  const member = chainStep((n) => `.${memberName(n)}`, 'object'), method = chainStep((n) => `.${memberName(n)}()`, 'object');
  const statically = (suffix: string) => (n: Syn, tail: string) => {
    const scope = child(n, 'scope'), name = `.${memberName(n)}${suffix}`;
    const start = scopeOf(qualify, scope);
    return start ? { start: start + name } : { tail: name + tail, next: scope };
  };
  return new Map([
    ['variable_name', (n) => ({ start: n.text.replace(/^\$/, '') })],
    ['member_access_expression', member], ['nullsafe_member_access_expression', member],
    ['member_call_expression', method], ['nullsafe_member_call_expression', method],
    ['scoped_call_expression', statically('()')], ['scoped_property_access_expression', statically('')],
    ['class_constant_access_expression', (n) => { const start = scopeOf(qualify, namedChildren(n)[0]); return start ? { start: `${start}.${namedChildren(n)[1]?.text ?? ''}` } : undefined; }],
    ['subscript_expression', (n, tail) => ({ tail: `[]${tail}`, next: namedChildren(n)[0] })],
    ['parenthesized_expression', chainInner], ['clone_expression', chainInner],
    ['object_creation_expression', (n) => { const c = classIn(n); return c ? { start: `${/^(self|static)$/.test(c.text) ? 'self' : `${qualify(c.text)}()`}` } : undefined; }],
    ['function_call_expression', (n) => {
      const fn = child(n, 'function');
      if (!isClassName(fn)) return undefined;
      // `app(Mailer::class)` asks the container for a Mailer
      const asked = /^\\?(app|resolve)$/.test(fn.text) ? namedChildren(namedChildren(child(n, 'arguments'))[0])[0] : undefined;
      if (asked?.type === 'class_constant_access_expression' && asked.text.endsWith('::class')) return { start: `${qualify(namedChildren(asked)[0].text)}()` };
      return { start: `${qualify(fn.text)}()` };
    }],
  ]);
}

function memberName(n: Syn): string {
  const name = child(n, 'name');
  return name && /^(name|variable_name)$/.test(name.type) ? name.text.replace(/^\$/, '') : '?';
}

const chainOf = (f: PhpFile, n: Syn | undefined): string | undefined => { const c = readChain(n, f.chains); return c?.includes('?') ? undefined : c; };

function valueType(f: PhpFile, n: Syn | undefined, vars: VarTypes): string | undefined {
  if (n?.type === 'assignment_expression') return valueType(f, child(n, 'right'), vars);
  const chain = chainOf(f, n);
  if (!chain) return undefined;
  return n!.type === 'variable_name' && chain !== 'this' ? vars.lookup(chain) ?? `=${chain}` : `=${chain}`;
}

// ===================================================================== the walk

const VISITORS = new Map<string, (f: PhpFile, n: Syn, scope: Scope) => Scope | void>([
  ['class_declaration', declareType], ['interface_declaration', declareType], ['trait_declaration', declareType], ['enum_declaration', declareType],
  ['method_declaration', declareMethod], ['function_definition', declareFunction],
  ['property_declaration', property],
  ['use_declaration', (f, n, { type }) => { if (type) type.sym.extends!.push(...namedChildren(n).filter(isClassName).map((t) => f.qualify(t.text))); }],
  ['assignment_expression', assignment],
  ['foreach_statement', foreach],
  ['catch_clause', (f, n, { vars }) => { const name = child(n, 'name'); if (name) vars.assign(name.text.slice(1), phpType(f, namedChildren(child(n, 'type'))[0])); }],
  ['anonymous_function', closureParameters], ['arrow_function', closureParameters],
  ['member_call_expression', call], ['nullsafe_member_call_expression', call], ['scoped_call_expression', call], ['function_call_expression', call],
  ['object_creation_expression', (f, n, { sym }) => { const c = classIn(n); if (c) sym?.calls.push(classText(f, c)); }],
]);

function declareType(f: PhpFile, n: Syn, scope: Scope): Scope {
  const name = child(n, 'name')!.text, keyword = n.type.replace('_declaration', ''), body = child(n, 'body')?.text ?? '';
  const listed = (type: string) => namedChildren(ofType(n, type)[0]).filter(isClassName).map((t) => f.qualify(t.text));
  const ext = listed('base_clause'), impl = listed('class_interface_clause');
  const heritage = `${ext.length ? ` extends ${ext.map(shortName).join(', ')}` : ''}${impl.length ? ` implements ${impl.map(shortName).join(', ')}` : ''}`;
  const type = f.decl.type(n, { name, keyword, kind: f.kindOf(name, ext.map(shortName), impl.map(shortName), body), extends: ext, implements: impl, heritage, decorators: attributesOf(n) });
  return { ...scope, type, sym: null, vars: type.fields };
}

const attributesOf = (n: Syn): string[] => { const names: string[] = []; walk(child(n, 'attributes'), (a) => { if (a.type === 'attribute') names.push(shortName(namedChildren(a)[0]?.text ?? '')); }); return names; };

function property(f: PhpFile, n: Syn, { type }: Scope): void {
  const t = phpType(f, child(n, 'type')) ?? docType(f, commentAbove(n).match(/@var\s+(\S+(?:,\s*[^\s>]+>)?)/)?.[1]);
  for (const p of ofType(n, 'property_element')) if (t) type?.fields.declare(child(p, 'name')!.text.slice(1), t);
}

interface Parameter { name: string; type: string | undefined; optional: boolean; field: boolean; declared: string }

function parametersOf(f: PhpFile, n: Syn, comment = ''): Parameter[] {
  return namedChildren(child(n, 'parameters')).filter((p) => /_parameter$/.test(p.type)).map((p) => {
    const name = child(p, 'name')?.text.slice(1) ?? '';
    const type = phpType(f, child(p, 'type')) ?? docType(f, comment.match(new RegExp(`@param\\s+(\\S+(?:,\\s*[^\\s>]+>)?)\\s+\\$${name}\\b`))?.[1]);
    return { name, type: type && p.type === 'variadic_parameter' ? `[]${type}` : type, optional: !!child(p, 'default_value'), field: p.type === 'property_promotion_parameter', declared: child(p, 'type')?.text ?? '' };
  });
}

function callable(f: PhpFile, n: Syn, parent: string | undefined, around?: VarTypes): { sym: SymbolInfo; vars: VarTypes; params: Parameter[] } {
  const name = child(n, 'name')!.text, returns = child(n, 'return_type'), comment = commentAbove(n), params = parametersOf(f, n, comment);
  const modifiers = n.children.filter((c) => /_modifier$/.test(c.type)).map((c) => c.text).join(' ');
  const { sym, vars } = f.decl.callable(n, PHP_COMPLEXITY, {
    name, parent, params: params.length, optional: params.filter((p) => p.optional).length, returns: phpType(f, returns) ?? docType(f, comment.match(/@return\s+(\S+(?:,\s*[^\s>]+>)?)/)?.[1]),
    signature: `${modifiers} function ${name}${child(n, 'parameters')?.text ?? '()'}${returns ? `: ${returns.text}` : ''}`, exported: !/\bprivate\b/.test(modifiers), decorators: attributesOf(n),
  }, around);
  for (const p of params) vars.assign(p.name, p.type);
  return { sym, vars, params };
}

function declareMethod(f: PhpFile, n: Syn, scope: Scope): Scope {
  const { type } = scope;
  if (!type || !/_declaration$/.test(n.parent?.parent?.type ?? '')) return scope; // of an anonymous class
  if (!child(n, 'body')) {
    type.abstracts[child(n, 'name')!.text] = phpType(f, child(n, 'return_type')) ?? docType(f, commentAbove(n).match(/@return\s+(\S+)/)?.[1]) ?? '?';
    return scope;
  }
  const { sym, vars, params } = callable(f, n, type.sym.name);
  if (sym.name === '__construct') for (const p of params) {
    if (p.field) type.fields.declare(p.name, p.type);
    if (p.type && /^\??[A-Z\\]/.test(p.declared)) type.injects.add(p.type);
  }
  return { type, sym, vars };
}

function declareFunction(f: PhpFile, n: Syn, scope: Scope): Scope {
  const { sym, vars } = callable(f, n, undefined);
  return { ...scope, type: null, sym, vars };
}

/** `$order = …` and `$this->orders = …`. A field only takes a type that means the same everywhere in the class. */
function assignment(f: PhpFile, n: Syn, { type, vars }: Scope): void {
  const left = child(n, 'left'), value = valueType(f, child(n, 'right'), vars);
  if (left?.type === 'variable_name') vars.assign(left.text.slice(1), value);
  const name = left?.type === 'member_access_expression' && child(left, 'object')?.text === '$this' ? memberName(left) : undefined;
  if (name && value && (!value.includes('=') || /^=[\w\\]+\(\)$/.test(value))) type?.fields.assign(name, value);
}

/** `foreach ($orders as $id => $order)` */
function foreach(f: PhpFile, n: Syn, { vars }: Scope): void {
  const [items, target] = namedChildren(n).filter((c) => c.field !== 'body');
  const value = target?.type === 'pair' ? namedChildren(target)[1] : target;
  const name = value?.type === 'by_ref' ? namedChildren(value)[0] : value;
  if (name?.type === 'variable_name') vars.assign(name.text.slice(1), elementOf(valueType(f, items, vars)));
}

/** `$orders->map(fn ($order) => …)` */
function closureParameters(f: PhpFile, n: Syn, { vars }: Scope): void {
  const around = n.parent?.parent?.parent; // argument, arguments, call
  const receiver = around?.type === 'member_call_expression' && /^(map|each|filter|reject|first|flatMap|sortBy|every|contains|sum|keyBy|groupBy)$/.test(memberName(around)) ? child(around, 'object') : undefined;
  const params = parametersOf(f, n);
  params.forEach((p, i) => vars.assign(p.name, p.type ?? (i === 0 ? elementOf(valueType(f, receiver, vars)) : undefined)));
}

function call(f: PhpFile, n: Syn, { sym }: Scope): void {
  const chain = chainOf(f, n);
  if (chain?.endsWith('()')) sym?.calls.push(chain.slice(0, -2));
}

/** Every class that the file mentions, by full name. */
export function phpClassNames(root: Syn, qualify: Qualify): string[] {
  const names = new Set<string>();
  walk(root, (n) => {
    if (!isClassName(n) || !/^(named_type|base_clause|class_interface_clause|use_declaration|object_creation_expression|scoped_call_expression|scoped_property_access_expression|class_constant_access_expression|attribute|binary_expression)$/.test(n.parent!.type)) return;
    if (n.field !== 'name' && n.parent!.children.find(isClassName) === n || n.field === 'scope' || n.parent!.type.endsWith('_clause') || n.parent!.type === 'use_declaration') if (!/^(self|static|parent)$/i.test(n.text)) names.add(qualify(n.text));
  });
  return [...names];
}
