import type { ParsedFile, RouteDecl, SymbolInfo, SymbolKind } from '../ir.js';
import { LineIndex, normalizeUrl, scanPatterns, snippetSignature, type PatternRule } from './common.js';
import { VarTypes, blankOut, chainInner, chainStart, chainStep, child, MAX_DEPTH, commentLineCount, complexityOf, elementOf, joinUrl, mapType, namedChildren, ofType, parseTree, readChain, syntaxErrorNote, walk, walkScoped, type ChainRules, type ComplexityRules, type Syn } from './syntax.js';

/** Python, read from its syntax tree. Frameworks: FastAPI, Flask, Django (and DRF), SQLAlchemy, Celery, APScheduler. */

const PY_BUILTINS = new Set(['print', 'super', 'isinstance', 'issubclass', 'len', 'str', 'int', 'float', 'list', 'dict', 'set', 'tuple', 'range', 'enumerate', 'zip', 'map', 'filter',
  'sorted', 'reversed', 'getattr', 'setattr', 'hasattr', 'type', 'bool', 'bytes', 'min', 'max', 'sum', 'any', 'all', 'open', 'format', 'repr', 'iter', 'next', 'abs', 'round', 'id', 'vars', 'callable']);

const PY_SECURITY: PatternRule[] = [
  { re: /(?<![\w.]|def\s)eval\s*\(/, rule: 'dangerous-eval', message: 'eval() executes dynamic code', severity: 'high', category: 'injection' },
  { re: /(?<![\w.])exec\s*\(/, rule: 'dangerous-exec', message: 'exec() executes dynamic code', severity: 'high', category: 'injection' },
  { re: /pickle\.loads?\s*\(/, rule: 'unsafe-deserialization', message: 'pickle deserialization of untrusted data is unsafe', severity: 'high', category: 'deserialization' },
  { re: /yaml\.load\s*\((?![^)]*Loader\s*=\s*(yaml\.)?SafeLoader)/, rule: 'unsafe-yaml-load', message: 'yaml.load without SafeLoader', severity: 'medium', category: 'deserialization' },
  { re: /subprocess\.\w+\([^)]*shell\s*=\s*True/, rule: 'shell-injection', message: 'subprocess with shell=True', severity: 'high', category: 'exec' },
  { re: /os\.system\s*\(/, rule: 'command-execution', message: 'os.system spawns a shell', severity: 'medium', category: 'exec' },
  { re: /\.execute\s*\(\s*f["']|\.execute\s*\(\s*["'][^"']*["']\s*%|\.execute\s*\([^)]*\.format\(/, rule: 'sql-string-interpolation', message: 'SQL built with string formatting (injection risk)', severity: 'high', category: 'injection' },
  { re: /hashlib\.(md5|sha1)\s*\(/, rule: 'weak-hash', message: 'Weak hash algorithm (md5/sha1)', severity: 'low', category: 'crypto' },
  { re: /verify\s*=\s*False/, rule: 'tls-verification-disabled', message: 'TLS certificate verification disabled', severity: 'high', category: 'config' },
  { re: /^\s*DEBUG\s*=\s*True/m, rule: 'debug-enabled', message: 'DEBUG = True in configuration', severity: 'low', category: 'config' },
  { re: /mark_safe\s*\(|\|\s*safe\b/, rule: 'raw-html-template', message: 'Marks content as safe HTML', severity: 'medium', category: 'xss' },
  { re: /CORS_ORIGIN_ALLOW_ALL\s*=\s*True|allow_origins\s*=\s*\[\s*["']\*["']/, rule: 'permissive-cors', message: 'CORS allows any origin', severity: 'low', category: 'config' },
];

const AUTH_RE = /^(jwt|jose|passlib|bcrypt|authlib|django\.contrib\.auth|flask_login|fastapi\.security|rest_framework\.authentication|rest_framework_simplejwt|itsdangerous|hashlib|secrets)/;

const PY_COMPLEXITY: ComplexityRules = {
  branches: new Set(['if_statement', 'for_statement', 'while_statement', 'except_clause', 'conditional_expression', 'if_clause', 'for_in_clause']),
  alternatives: new Set(['elif_clause', 'case_clause']),
  nests: new Set(['if_statement', 'for_statement', 'while_statement', 'try_statement', 'with_statement', 'match_statement', 'lambda']),
  separate: new Set(['function_definition', 'class_definition']),
  logical: new Set(['and', 'or']),
};

/** Where a piece of code sits: the function or class around it and the variables it can see. */
interface Scope { sym: SymbolInfo | null; cls: SymbolInfo | null; vars: VarTypes; isClassBody: boolean }

interface PyFile {
  text: string;
  out: ParsedFile;
  /** String constants defined at module level, so that `prefix=API_PREFIX` can be read. */
  constants: Map<string, string>;
  framework: 'fastapi' | 'flask';
  hasUrlPatterns: boolean;
  signals: Set<string>;
  routerPrefix: Map<string, string>;
  /** Variables of each function, and fields of each class. */
  scopes: Map<SymbolInfo, VarTypes>;
  /** Names of the functions defined inside each function. */
  closures: Map<SymbolInfo, Set<string>>;
}

export function parsePython(text: string, rel: string, out: ParsedFile): void {
  const { root, errorLine } = parseTree('python', text);
  if (errorLine !== undefined) out.parseErrors.push(syntaxErrorNote(errorLine));
  const f: PyFile = {
    text, out, constants: new Map(), framework: /APIRouter|FastAPI|fastapi/.test(text) ? 'fastapi' : 'flask', hasUrlPatterns: /\burlpatterns\b/.test(text),
    signals: new Set(), routerPrefix: new Map(), scopes: new Map(), closures: new Map(),
  };
  for (const s of root.children) {
    const a = ofType(s, 'assignment')[0];
    const value = child(a, 'right');
    if (a && value && /string$/.test(value.type)) f.constants.set(child(a, 'left')!.text, stringValue(f, value)!);
  }
  const moduleVars = new VarTypes();
  walkScoped<Scope>(root, { sym: null, cls: null, vars: moduleVars, isClassBody: false }, (n, scope) => visit(f, n, scope));
  finishSymbols(f);
  out.vars = moduleVars.record();
  for (const r of out.routes) if (r.router && f.routerPrefix.has(r.router)) r.path = joinUrl(f.routerPrefix.get(r.router)!, r.path);
  fileFacts(f, rel, root);
}

// ===================================================================== reading expressions

/** `self.repo.find(x)[0].name` as "self.repo.find()[].name"; undefined when it does not start with a name. */
const CHAIN: ChainRules = new Map([
  ['identifier', chainStart],
  ['attribute', chainStep((n) => `.${child(n, 'attribute')?.text ?? ''}`, 'object')],
  ['call', chainStep(() => '()', 'function')],
  ['subscript', chainStep(() => '[]', 'value')],
  ['await', chainInner], ['parenthesized_expression', chainInner],
]);

/** `self.repo.find(x)[0].name` as "self.repo.find()[].name"; undefined when it does not start with a name. */
const chainOf = (n: Syn | undefined): string | undefined => readChain(n, CHAIN);

/** Text of a string literal, with interpolated parts as ":param"; also follows a module-level constant. */
function stringValue(f: PyFile, n: Syn | undefined): string | undefined {
  if (!n) return undefined;
  if (n.type === 'identifier') return f.constants.get(n.text);
  if (n.type === 'concatenated_string') return namedChildren(n).map((c) => stringValue(f, c) ?? '').join('');
  if (n.type !== 'string') return undefined;
  return n.children.map((c) => (c.type === 'string_content' ? c.text : c.type === 'interpolation' ? ':param' : '')).join('');
}

interface Args { pos: Syn[]; kw: Map<string, Syn> }
function argsOf(call: Syn): Args {
  const args: Args = { pos: [], kw: new Map() };
  for (const a of namedChildren(child(call, 'arguments'))) {
    const name = child(a, 'name'), value = child(a, 'value');
    if (a.type === 'keyword_argument' && name && value) args.kw.set(name.text, value);
    else args.pos.push(a);
  }
  return args;
}

const WRAPPERS = new Set(['Optional', 'Annotated', 'Final', 'ClassVar', 'Mapped', 'Awaitable']);
const COLLECTIONS = new Set(['list', 'List', 'set', 'Set', 'frozenset', 'FrozenSet', 'tuple', 'Tuple', 'Sequence', 'Iterable', 'Iterator', 'Collection', 'AsyncIterator', 'AsyncIterable',
  'Generator', 'AsyncGenerator', 'QuerySet', 'deque']);
const TYPE_DEPTH = 8;

/** The class an annotation names, seen through Optional, Annotated, `| None`, quotes and collections. */
const TYPE_READERS = new Map<string, (n: Syn, depth: number) => string | undefined>([
  ['type', (n, depth) => annotatedType(namedChildren(n)[0], depth)],
  ['identifier', (n) => (n.text === 'None' ? undefined : n.text)],
  ['attribute', (n) => n.text],
  ['string', (n) => n.children.find((c) => c.type === 'string_content')?.text.match(/^[\w.]+$/)?.[0]],
  ['union_type', (n, depth) => oneOf(namedChildren(n), depth)], ['binary_operator', (n, depth) => oneOf(namedChildren(n), depth)],
  ['generic_type', (n, depth) => { const [name, params] = namedChildren(n); return genericType(name?.text ?? '', namedChildren(params), depth); }],
  ['subscript', (n, depth) => genericType(child(n, 'value')?.text ?? '', n.children.filter((c) => c.field === 'subscript'), depth)],
]);

/** The class an annotation names, seen through Optional, Annotated, `| None`, quotes and collections. */
function annotatedType(n: Syn | undefined, depth = 0): string | undefined {
  return n && depth <= TYPE_DEPTH ? TYPE_READERS.get(n.type)?.(n, depth + 1) : undefined;
}

/** `User | None` is a User; `User | Account` could be either, so it is neither. */
function oneOf(nodes: Syn[], depth: number): string | undefined {
  const types = new Set(nodes.filter((p) => p.text !== 'None').map((p) => annotatedType(p, depth)));
  return types.size === 1 ? [...types][0] : undefined;
}

function genericType(name: string, params: Syn[], depth: number): string | undefined {
  const short = name.split('.').pop()!;
  if (short === 'Union') return oneOf(params, depth);
  if (WRAPPERS.has(short)) return annotatedType(params[0], depth);
  if (!COLLECTIONS.has(short)) return name;
  const item = annotatedType(params[0], depth);
  return item && `[]${item}`;
}

const suggested = (type: string | undefined): string | undefined => (type?.startsWith('~') ? type : mapType(type, (t) => `~${t}`));

/** Type of an assigned value: what a constructor or function call yields, or another variable's type. */
function valueType(n: Syn | undefined, vars: VarTypes, depth = 0): string | undefined {
  if (!n || depth > MAX_DEPTH) return undefined;
  if (n.type === 'boolean_operator') {
    // `repo or Repo()`: the second part only suggests what the first one is
    const left = valueType(child(n, 'left'), vars, depth + 1);
    return left && left !== '?' ? left : suggested(valueType(child(n, 'right'), vars, depth + 1));
  }
  const chain = chainOf(n);
  if (!chain || chain === 'None') return undefined;
  return /^\w+$/.test(chain) ? vars.lookup(chain) ?? `=${chain}` : `=${chain}`;
}

// ===================================================================== the walk

/** Records what one node means and returns the scope of its body. */
const VISITORS = new Map<string, (f: PyFile, n: Syn, scope: Scope) => Scope | void>([
  ['import_statement', importStatement], ['import_from_statement', importFrom],
  ['function_definition', defineFunction], ['class_definition', defineClass],
  ['assignment', assignment],
  ['with_item', (_, n, scope) => withItem(n, scope)], ['for_statement', (_, n, scope) => loopVariable(n, scope)],
  ['pair', beatSchedule],
  ['call', call], ['identifier', closureUse],
  ['if_statement', (f, n, { sym }) => { if (!sym && /__name__\s*==/.test(child(n, 'condition')?.text ?? '')) f.out.flags.push('entry'); }],
]);

/** Records what one node means and returns the scope of its body. */
function visit(f: PyFile, n: Syn, scope: Scope): Scope {
  return (VISITORS.get(n.type)?.(f, n, scope) as Scope | undefined) ?? scope;
}

function importStatement({ out }: PyFile, n: Syn): void {
  for (const name of n.children.filter((c) => c.field === 'name')) {
    const module = (child(name, 'name') ?? name).text;
    out.imports.push({ specifier: module, kind: 'static', locals: { [child(name, 'alias')?.text ?? module.split('.')[0]]: '*' }, line: n.line });
  }
}

function importFrom({ out }: PyFile, n: Syn): void {
  const locals: Record<string, string> = {};
  for (const c of n.children) {
    if (c.type === 'wildcard_import') locals['*'] = '*';
    else if (c.field === 'name') locals[child(c, 'alias')?.text ?? c.text] = (child(c, 'name') ?? c).text;
  }
  const module = child(n, 'module_name')?.text.replace(/\s/g, '');
  if (module) out.imports.push({ specifier: module, kind: 'static', locals, line: n.line });
}

// ===================================================================== functions and classes

const decoratorsOf = (n: Syn): Syn[] => (n.parent?.type === 'decorated_definition' ? ofType(n.parent, 'decorator') : []);
const decoratorExpr = (d: Syn): Syn => namedChildren(d)[0] ?? d;
const decoratorName = (d: Syn): string => { const e = decoratorExpr(d); return (child(e, 'function') ?? e).text; };

function newSymbol(n: Syn, scope: Scope, kind: SymbolKind): SymbolInfo {
  const name = child(n, 'name')?.text ?? '';
  const line = (decoratorsOf(n)[0] ?? n).line;
  const parent = scope.sym?.qname;
  return {
    name, qname: parent ? `${parent}.${name}` : name, kind, line, endLine: n.endLine, signature: '', exported: !name.startsWith('_') || /^__\w+__$/.test(name), parent,
    complexity: 0, cognitive: 0, loc: n.endLine - line + 1, params: 0, calls: [], renders: [], decorators: decoratorsOf(n).map((d) => `@${decoratorName(d)}`),
  };
}

const TASK_DECORATOR = /^@(shared_task|\w+\.task)$/;

function functionKind(name: string, isMethod: boolean, decorators: string[]): SymbolKind {
  if (!isMethod && (/middleware/i.test(name) || /get_current_user|require_|login_required/.test(name) || decorators.some((d) => /\.middleware$/.test(d)))) return 'middleware';
  if (decorators.some((d) => TASK_DECORATOR.test(d))) return 'job';
  return isMethod ? 'method' : 'function';
}

function defineFunction(f: PyFile, n: Syn, scope: Scope): Scope {
  const isMethod = scope.isClassBody;
  const sym = newSymbol(n, scope, 'function');
  sym.kind = functionKind(sym.name, isMethod, sym.decorators);
  const vars = new VarTypes(scope.vars);
  const params = namedChildren(child(n, 'parameters')).filter((p) => !/separator$/.test(p.type));
  if (isMethod) declareReceiver(sym, scope.cls!, params, vars);
  const depends: string[] = [];
  for (const p of params) parameter(p, vars, depends);
  const isAsync = n.children[0]?.type === 'async';
  const cx = complexityOf(child(n, 'body'), PY_COMPLEXITY);
  Object.assign(sym, {
    complexity: cx.cyclomatic, cognitive: cx.cognitive, params: params.length, async: isAsync, typing: { returns: annotatedType(child(n, 'return_type')) },
    signature: functionSignature(n, sym.name, isAsync),
  });
  f.scopes.set(sym, vars);
  f.out.symbols.push(sym);
  if (scope.sym && !isMethod) f.closures.set(scope.sym, (f.closures.get(scope.sym) ?? new Set()).add(sym.name));
  for (const d of decoratorsOf(n)) decorate(f, d, sym, depends);
  return { sym, cls: scope.cls, vars, isClassBody: false };
}

/** Takes `self` or `cls` off the parameters and gives it its type. */
function declareReceiver(sym: SymbolInfo, cls: SymbolInfo, params: Syn[], vars: VarTypes): void {
  if (sym.decorators.includes('@staticmethod')) return;
  const receiver = params.shift();
  if (receiver) vars.declare((child(receiver, 'name') ?? receiver).text, sym.decorators.includes('@classmethod') ? `=${cls.qname}` : cls.qname);
}

/** The declaration line, without string defaults, which may hold secrets. */
function functionSignature(n: Syn, name: string, isAsync: boolean): string {
  const params = (child(n, 'parameters')?.text.slice(1, -1) ?? '').replace(/=\s*(['"]).*?\1/g, '= …');
  const returns = child(n, 'return_type');
  return snippetSignature(`${isAsync ? 'async ' : ''}def ${name}(${params})${returns ? ` -> ${returns.text}` : ''}`);
}

function parameter(p: Syn, vars: VarTypes, depends: string[]): void {
  const name = (child(p, 'name') ?? namedChildren(p)[0] ?? p).text;
  const injected = dependency(p);
  if (injected) depends.push(injected);
  const type = annotatedType(child(p, 'type'));
  const byDefault = child(p, 'value')?.type === 'call' && !injected ? suggested(valueType(child(p, 'value'), vars)) : undefined;
  vars.declare(name.replace(/^\*+/, ''), name.startsWith('*') ? undefined : type ?? (injected ? `=${injected}()` : byDefault));
}

/** `x` in `Depends(x)`, given as a default value or inside Annotated[...]. */
function dependency(n: Syn): string | undefined {
  let found: string | undefined;
  walk(n, (c) => {
    if (found) return false;
    if (c.type === 'call' && /^(\w+\.)?(Depends|Security)$/.test(child(c, 'function')?.text ?? '')) found = chainOf(argsOf(c).pos[0])?.replace(/\(\)$/, '');
    return undefined;
  });
  return found;
}

const CLASS_ROLES: [RegExp, SymbolKind][] = [[/Controller$/, 'controller'], [/Service$/, 'service'], [/(Repository|Repo|DAO)$/, 'repository'], [/Middleware$/, 'middleware']];

function classKind(name: string, bases: string[], tableArg: boolean, body: string): { kind: SymbolKind; django: boolean } {
  const django = bases.some((b) => /^(models\.Model|AbstractUser|AbstractBaseUser)$/.test(b));
  if (django || isAlchemyModel(bases, tableArg, body)) return { kind: 'model', django };
  if (bases.some((b) => /(View|ViewSet|APIView|Resource|MethodView)$/.test(b))) return { kind: 'controller', django };
  return { kind: CLASS_ROLES.find(([re]) => re.test(name))?.[1] ?? 'class', django };
}

function isAlchemyModel(bases: string[], tableArg: boolean, body: string): boolean {
  if (bases.includes('db.Model') || (tableArg && bases.includes('SQLModel'))) return true;
  return /__tablename__|Column\(|mapped_column\(/.test(body) && bases.some((b) => /^(\w*Base|DeclarativeBase|SQLModel|Model)$/.test(b));
}

function defineClass(f: PyFile, n: Syn, scope: Scope): Scope {
  const supers = namedChildren(child(n, 'superclasses'));
  const bases = supers.filter((b) => b.type !== 'keyword_argument').map((b) => (b.type === 'subscript' ? child(b, 'value')! : b).text);
  const sym = newSymbol(n, scope, 'class');
  const { kind, django } = classKind(sym.name, bases, supers.some((b) => b.text.replace(/\s/g, '') === 'table=True'), child(n, 'body')?.text ?? '');
  const fields = new VarTypes();
  Object.assign(sym, { kind, extends: bases, signature: snippetSignature(`class ${sym.name}${bases.length ? `(${bases.join(', ')})` : ''}`) });
  if (bases.some((b) => /BaseModel$/.test(b))) sym.decorators.push('pydantic-schema');
  f.scopes.set(sym, fields);
  f.out.symbols.push(sym);
  f.out.declaredTypes.push(sym.name);
  if (kind === 'model') modelOf(f, sym, n, django);
  // names in a class body are fields: methods reach them through self, not directly
  return { sym, cls: sym, vars: fields, isClassBody: true };
}

/** Fills in what is only known once the whole file has been read. */
function finishSymbols(f: PyFile): void {
  for (const [sym, vars] of f.scopes) {
    if (sym.typing) { sym.typing.vars = vars.record(); continue; }
    sym.typing = { fields: vars.record() };
    sym.complexity = f.out.symbols.filter((s) => s.parent === sym.qname).reduce((a, s) => a + s.complexity, 0);
  }
}

// ===================================================================== variables

function assignment(f: PyFile, n: Syn, scope: Scope): void {
  const left = child(n, 'left'), right = child(n, 'right');
  if (!left) return;
  if (!scope.sym && right?.type === 'call') moduleObject(f, left.text, right);
  if (left.type === 'identifier') setType(scope.vars, left.text, n, valueType(right, scope.vars));
  else if (left.type === 'pattern_list') for (const name of ofType(left, 'identifier')) scope.vars.assign(name.text, undefined);
  else if (left.type === 'attribute') fieldAssignment(f, n, left, scope);
}

/** Uses the annotation of an assignment, or else the type of its value; `x = None` says nothing. */
function setType(vars: VarTypes, name: string, n: Syn, type: string | undefined): void {
  const declared = annotatedType(child(n, 'type')), right = child(n, 'right');
  if (declared) vars.declare(name, declared);
  else if (right && right.type !== 'none') vars.assign(name, type);
}

/** `self.repo = repo` */
function fieldAssignment(f: PyFile, n: Syn, left: Syn, { cls, vars }: Scope): void {
  const self = child(left, 'object');
  if (!cls || self?.type !== 'identifier' || vars.lookup(self.text) !== cls.qname) return;
  setType(f.scopes.get(cls)!, child(left, 'attribute')!.text, n, mapType(valueType(child(n, 'right'), vars), (t) => fieldType(t, self.text, vars)));
}

/** Rewrites an expression that starts with a local variable, which is not visible outside the method. */
function fieldType(type: string, self: string, vars: VarTypes): string | undefined {
  const m = type.match(/^=(\w+)(.*)$/);
  if (!m) return type;
  if (m[1] === self) return `=self${m[2]}`;
  const local = vars.lookup(m[1]);
  if (!local || m[2].startsWith('()')) return type;
  return mapType(local, (t) => (t.startsWith('=') ? t + m[2] : /^[\w.]+$/.test(t) ? `=${t}()${m[2]}` : undefined));
}

/** `with Session() as s`. */
function withItem(n: Syn, scope: Scope): void {
  const as = ofType(n, 'as_pattern')[0];
  const name = namedChildren(child(as, 'alias'))[0];
  if (name?.type === 'identifier') scope.vars.assign(name.text, valueType(namedChildren(as)[0], scope.vars));
}

/** `for user in users`. */
function loopVariable(n: Syn, scope: Scope): void {
  const left = child(n, 'left');
  if (left?.type !== 'identifier') return;
  scope.vars.assign(left.text, elementOf(valueType(child(n, 'right'), scope.vars)));
}

/** Routers, applications and signals created at module level. */
function moduleObject(f: PyFile, name: string, right: Syn): void {
  const callee = child(right, 'function')?.text.split('.').pop();
  const prefix = (key: string) => stringValue(f, argsOf(right).kw.get(key)) ?? '';
  if (callee === 'APIRouter') f.routerPrefix.set(name, prefix('prefix'));
  else if (callee === 'Blueprint') f.routerPrefix.set(name, prefix('url_prefix'));
  else if (callee === 'Signal') f.signals.add(name);
  else if (callee === 'FastAPI' || callee === 'Flask') {
    f.out.flags.push('app-root');
    f.out.meta.appVar = name;
    f.routerPrefix.set(name, '');
  }
}

// ===================================================================== decorators

const ROUTE_DECORATOR = /^(?:[\w.]+\.)?(\w+)\.(get|post|put|patch|delete|options|head|api_route|route|websocket)$/;
const AUTH_DECORATOR = /login_required|permission_required|jwt_required|auth/;

/** Routes (FastAPI/Flask), DRF api_view, Celery tasks, APScheduler jobs, Django signal receivers. */
function decorate(f: PyFile, d: Syn, sym: SymbolInfo, depends: string[]): void {
  const name = decoratorName(d);
  const expr = decoratorExpr(d);
  const args: Args = expr.type === 'call' ? argsOf(expr) : { pos: [], kw: new Map() };
  const route = name.match(ROUTE_DECORATOR);
  if (route) decoratorRoute(f, route, d, args, sym, depends);
  else if (name === 'api_view') sym.decorators.push(`api_view:${namedChildren(args.pos[0]).map((m) => stringValue(f, m)).join(',')}`);
  else if (TASK_DECORATOR.test(`@${name}`)) queueTask(f, sym);
  else if (/(^|\.)scheduled_job$/.test(name)) scheduledJob(f, sym, args);
  else if (name === 'receiver' && args.pos[0]) signalReceiver(f, sym, args.pos[0]);
}

const positionOf = (sym: SymbolInfo) => ({ line: sym.line, symbol: sym.qname });

function queueTask({ out }: PyFile, sym: SymbolInfo): void {
  out.jobs.push({ name: sym.name, kind: 'task', ...positionOf(sym) });
  out.events.push({ kind: 'listen', name: sym.name, channel: 'queue', ...positionOf(sym) });
}

function scheduledJob(f: PyFile, sym: SymbolInfo, args: Args): void {
  const trigger = stringValue(f, args.pos[0]) ?? '';
  const schedule = [trigger, ...[...args.kw].map(([k, v]) => `${k}=${v.text}`)].join(', ').slice(0, 80);
  f.out.jobs.push({ name: sym.name, kind: jobKind(trigger), schedule, ...positionOf(sym) });
}

const jobKind = (trigger: string): 'cron' | 'interval' => (trigger === 'cron' ? 'cron' : 'interval');

function signalReceiver({ out }: PyFile, sym: SymbolInfo, signal: Syn): void {
  const signals = /^(list|tuple)$/.test(signal.type) ? namedChildren(signal) : [signal];
  for (const s of signals) out.events.push({ kind: 'listen', name: s.text.split('.').pop()!, channel: 'signal', ...positionOf(sym) });
}

const routePath = (p: string): string => p.replace(/<(?:\w+:)?(\w+)>/g, ':$1').replace(/\{(\w+)(?::[^}]*)?\}/g, ':$1') || '/';

function decoratorRoute(f: PyFile, route: RegExpMatchArray, d: Syn, args: Args, sym: SymbolInfo, depends: string[]): void {
  const path = stringValue(f, args.pos[0] ?? args.kw.get('path') ?? args.kw.get('rule'));
  if (path === undefined || (path && !path.startsWith('/'))) return; // such as @mock.patch("module.name")
  const onRoute = namedChildren(args.kw.get('dependencies')).map(dependency).filter((x): x is string => !!x);
  const auth = sym.decorators.filter((x) => AUTH_DECORATOR.test(x)).map((x) => x.slice(1));
  const name = stringValue(f, args.kw.get('name') ?? args.kw.get('endpoint'));
  for (const method of routeMethods(f, args, route[2])) {
    const r: RouteDecl = { method, path: routePath(path), line: sym.line, framework: f.framework, handler: sym.qname, symbol: sym.qname, router: route[1],
      middleware: [...onRoute, ...depends, ...auth], confidence: 0.95, evidence: d.text.replace(/\s+/g, ' ').slice(0, 120) };
    if (name) r.name = name;
    f.out.routes.push(r);
  }
  if (sym.kind === 'function') sym.kind = 'route';
}

/** The verbs in `methods=[…]`, or else the one the decorator is named after. */
function routeMethods(f: PyFile, args: Args, decorator: string): string[] {
  const listed = namedChildren(args.kw.get('methods')).map((m) => stringValue(f, m)?.toUpperCase()).filter((m): m is string => !!m);
  if (listed.length) return listed;
  return [/route$/.test(decorator) ? 'GET' : decorator.toUpperCase()];
}

// ===================================================================== calls

const HTTP_VERBS = /^(get|post|put|patch|delete|request)$/;
const HTTP_CLIENT = /^(requests|httpx|session|client|http_client|aiohttp_session)$/;
const HTTP_LIBRARY = /^=(requests|httpx|aiohttp)\./;
const TEMPLATE_CALL = /^(render|render_template|TemplateResponse|render_to_response)$/;

function call(f: PyFile, n: Syn, scope: Scope): void {
  const chain = chainOf(child(n, 'function'));
  if (!chain) return;
  const isDecorator = n.parent?.type === 'decorator';
  if (scope.sym && !scope.isClassBody && !isDecorator && !PY_BUILTINS.has(chain)) scope.sym.calls.push(chain);
  const names = chain.split('.');
  const last = names[names.length - 1], owner = names[names.length - 2];
  const args = argsOf(n);
  if (owner) memberCall(f, n, { names, last, owner }, args, scope, isDecorator);
  else urlPattern(f, n, last, args);
  libraryCall(f, n, last, args);
}

/** Calls that mean something to an ORM, a template engine or a web framework, judging by their name. */
function libraryCall(f: PyFile, n: Syn, last: string, args: Args): void {
  if (/^(query|select|delete|update|get)$/.test(last)) modelArgument(f, n, args.pos[0]);
  else if (TEMPLATE_CALL.test(last)) renderedView(f, n, args);
  else if (last === 'redirect' || last === 'RedirectResponse') redirect(f, n, args);
}

/** `session.query(User)` */
function modelArgument(f: PyFile, n: Syn, model: Syn | undefined): void {
  if (model?.type === 'identifier' && /^[A-Z][a-z]/.test(model.text)) f.out.modelUses.push({ model: model.text, line: n.line, op: 'query' });
}

function renderedView(f: PyFile, n: Syn, args: Args): void {
  const view = [...args.pos, ...args.kw.values()].map((a) => stringValue(f, a)).find((v) => v && /^[\w/.-]+$/.test(v));
  if (view) f.out.views.push({ name: view, line: n.line });
}

const djangoPath = (raw: string): string => '/' + raw.replace(/^\^|\$$/g, '').replace(/<(?:\w+:)?(\w+)>/g, ':$1').replace(/\(\?P<(\w+)>[^)]*\)/g, ':$1');

/** A function defined inside another one and then returned or passed on, as decorators do: `return wrapper`. */
function closureUse(f: PyFile, n: Syn, { sym }: Scope): void {
  if (sym && n.field !== 'name' && f.closures.get(sym)?.has(n.text) && n.parent?.type !== 'attribute') sym.calls.push(n.text);
}

/** Django's `path('users/', views.list)` and its relatives. */
function urlPattern(f: PyFile, n: Syn, name: string, args: Args): void {
  if (!f.hasUrlPatterns || !/^(path|re_path|url)$/.test(name) || args.pos.length < 2) return;
  const raw = stringValue(f, args.pos[0]);
  if (raw === undefined) return;
  const path = djangoPath(raw);
  const target = args.pos[1];
  if (target.type === 'call' && child(target, 'function')?.text === 'include') {
    const module = includedModule(f, target);
    if (module) f.out.mounts.push({ prefix: path, target: module, line: n.line, framework: 'django' });
    return;
  }
  const handler = chainOf(target)?.replace(/\.as_view\(\)$/, '') ?? target.text.slice(0, 80);
  const routeName = stringValue(f, args.kw.get('name'));
  f.out.routes.push({ method: 'ANY', path: path.replace(/\/+/g, '/'), line: n.line, framework: 'django', handler, ...(routeName ? { name: routeName } : {}), middleware: [], confidence: 0.85, evidence: `urlpatterns path('${raw}')` });
}

/** The module in `include('shop.urls')` or `include(('shop.urls', 'shop'))`. */
function includedModule(f: PyFile, include: Syn): string | undefined {
  const [first] = argsOf(include).pos;
  const module = first?.type === 'tuple' ? namedChildren(first)[0] : first;
  return stringValue(f, module) ?? chainOf(module);
}

interface Member { names: string[]; last: string; owner: string }

type MemberCall = (f: PyFile, n: Syn, args: Args, owner: string) => void;
const queueMessage: MemberCall = (f, n, _, owner) => { f.out.events.push({ kind: 'emit', name: owner, channel: 'queue', line: n.line }); };
const MEMBER_CALLS = new Map<string, MemberCall>([
  ['include_router', (f, n, args, owner) => mountRouter(f, n, args, owner, 'fastapi')],
  ['register_blueprint', (f, n, args, owner) => mountRouter(f, n, args, owner, 'flask')],
  ['register', registerViewSet],
  ['delay', queueMessage], ['apply_async', queueMessage],
  ['send', (f, n, _, owner) => { if (f.signals.has(owner)) f.out.events.push({ kind: 'emit', name: owner, channel: 'signal', line: n.line }); }],
  ['add_job', addedJob],
]);

function memberCall(f: PyFile, n: Syn, m: Member, args: Args, scope: Scope, isDecorator: boolean): void {
  const [model, manager] = m.names;
  if (m.names.length === 3 && /^[A-Z]/.test(model) && /^(objects|query)$/.test(manager)) f.out.modelUses.push({ model, line: n.line, op: m.last });
  MEMBER_CALLS.get(m.last)?.(f, n, args, m.owner);
  if (!isDecorator && HTTP_VERBS.test(m.last)) httpCall(f, n, m, args, scope);
}

/** APScheduler's `scheduler.add_job(cleanup, 'cron', …)` */
function addedJob(f: PyFile, n: Syn, args: Args): void {
  const trigger = stringValue(f, args.pos[1] ?? args.kw.get('trigger'));
  if (trigger && args.pos[0]) f.out.jobs.push({ name: args.pos[0].text.split('.').pop()!, kind: jobKind(trigger), schedule: trigger, line: n.line });
}

function mountRouter(f: PyFile, n: Syn, args: Args, router: string, framework: 'fastapi' | 'flask'): void {
  const [targetKey, prefixKey] = framework === 'flask' ? ['blueprint', 'url_prefix'] : ['router', 'prefix'];
  const target = chainOf(args.pos[0] ?? args.kw.get(targetKey));
  if (target) f.out.mounts.push({ prefix: stringValue(f, args.kw.get(prefixKey)) ?? '', target, router, line: n.line, framework });
}

/** DRF's `router.register(r'users', UserViewSet)`. */
function registerViewSet(f: PyFile, n: Syn, args: Args, router: string): void {
  const raw = stringValue(f, args.pos[0]), view = args.pos[1];
  if (!f.hasUrlPatterns || raw === undefined || !/^(identifier|attribute)$/.test(view?.type ?? '')) return;
  f.out.routes.push({ method: 'ANY', path: '/' + raw.replace(/^\^|\$$/g, ''), line: n.line, framework: 'drf', handler: view.text, middleware: [], confidence: 0.85, evidence: `${router}.register('${raw}', ${view.text})` });
}

function httpCall(f: PyFile, n: Syn, m: Member, args: Args, scope: Scope): void {
  if (!isHttpClient(m, scope.vars)) return;
  const pos = [...args.pos];
  const method = m.last === 'request' ? stringValue(f, pos.shift() ?? args.kw.get('method')) ?? 'ANY' : m.last;
  const url = stringValue(f, pos[0] ?? args.kw.get('url'));
  const nu = url ? normalizeUrl(url) : null;
  if (nu) f.out.httpCalls.push({ method: method.toUpperCase(), url: nu.url, host: nu.host, line: n.line, client: m.owner, dynamic: nu.dynamic });
}

/** By name, or because the variable was created by an HTTP library. */
function isHttpClient({ names, owner }: Member, vars: VarTypes): boolean {
  return HTTP_CLIENT.test(owner) || (names.length === 2 && HTTP_LIBRARY.test(vars.lookup(owner) ?? ''));
}

function redirect(f: PyFile, n: Syn, args: Args): void {
  const target = args.pos[0] ?? args.kw.get('url');
  const byName = target?.type === 'call' && /^(url_for|reverse)$/.test(child(target, 'function')?.text ?? '');
  const value = stringValue(f, byName ? argsOf(target!).pos[0] : target);
  if (!value) return;
  if (value.startsWith('/')) f.out.navigations.push({ to: value, line: n.line, kind: 'redirect' });
  else if (/^[\w.:]+$/.test(value)) f.out.navigations.push({ to: '', routeName: value, line: n.line, kind: 'redirect-named' });
}

/** Celery beat: `{"schedule": crontab(hour=3)}`. */
function beatSchedule(f: PyFile, n: Syn): void {
  const value = child(n, 'value');
  if (value?.type !== 'call' || child(value, 'function')?.text !== 'crontab' || stringValue(f, child(n, 'key')) !== 'schedule') return;
  f.out.jobs.push({ name: `beat@${n.line}`, kind: 'cron', schedule: value.text.slice(0, 80), line: n.line });
}

// ===================================================================== models

const FIELD_CALL = /^(Column|mapped_column|Field)$/;
type Model = ParsedFile['models'][number];

/** Fields, relations and table name of an ORM class, from the assignments in its body. */
function modelOf(f: PyFile, sym: SymbolInfo, n: Syn, django: boolean): void {
  const model: Model = { name: sym.name, line: n.line, orm: django ? 'django' : 'sqlalchemy', relations: [], fields: [] };
  const statements = namedChildren(child(n, 'body'));
  for (const statement of statements) {
    const a = ofType(statement, 'assignment')[0];
    if (!a) continue;
    const name = child(a, 'left')!.text, right = child(a, 'right');
    if (name === '__tablename__') model.table = stringValue(f, right);
    if (right?.type !== 'call') continue;
    const callee = child(right, 'function')!.text;
    if (FIELD_CALL.test(callee.split('.').pop()!) || /^models\.\w+$/.test(callee)) model.fields.push(name);
    walk(right, (c) => { if (c.type === 'call') relation(f, model, c, a, django); });
  }
  const meta = statements.find((c) => c.type === 'class_definition' && child(c, 'name')?.text === 'Meta');
  model.table ??= meta?.text.match(/db_table\s*=\s*["'](\w+)/)?.[1];
  f.out.models.push(model);
}

/** The relation that `c`, a call in the value of field `a`, declares. */
function relation(f: PyFile, model: Model, c: Syn, a: Syn, django: boolean): void {
  const type = child(c, 'function')!.text.split('.').pop()!;
  const named = referredModel(f, argsOf(c));
  if (type === 'relationship') {
    const target = named ?? annotatedType(child(a, 'type'))?.replace(/^\[\]/, '');
    if (target) model.relations.push({ type, target: target.split('.').pop()! });
  } else if (named && django) djangoRelation(model, type, named);
  else if (type === 'ForeignKey' && named?.includes('.')) model.relations.push({ type: 'foreign-key', target: `table:${named.split('.').slice(-2)[0]}` });
}

function djangoRelation(model: Model, type: string, named: string): void {
  if (/^(ForeignKey|OneToOneField|ManyToManyField)$/.test(type)) model.relations.push({ type, target: named === 'self' ? model.name : named.split('.').pop()! });
}

/** The first argument, given as a string or as the class itself. */
function referredModel(f: PyFile, args: Args): string | undefined {
  const first = args.pos[0] ?? args.kw.get('to');
  return stringValue(f, first) ?? (first && /^(identifier|attribute)$/.test(first.type) ? first.text : undefined);
}

// ===================================================================== file-level facts

function fileFacts({ text, out }: PyFile, rel: string, root: Syn): void {
  const comments: Syn[] = [], prose: Syn[] = [];
  const declared = new Set(out.declaredTypes), refs = new Set<string>();
  walk(root, (n) => {
    if (n.type === 'comment') { comments.push(n); prose.push(n); }
    else if (n.type === 'string' && n.parent?.type === 'expression_statement') prose.push(n);
    else if (n.type === 'identifier' && /^[A-Z]\w{2,}$/.test(n.text) && !declared.has(n.text)) refs.add(n.text);
  });
  out.commentLines = commentLineCount(comments);
  out.typeRefs = [...refs].slice(0, 300);
  const libs = [...new Set(out.imports.map((i) => i.specifier).filter((s) => !s.startsWith('.')))];
  out.meta.libs = libs.slice(0, 60);
  if (libs.some((l) => AUTH_RE.test(l)) || /\b(login|logout|authenticate|jwt|token|password)\b/i.test(rel)) {
    out.flags.push('auth');
    out.security.push({ rule: 'auth-sensitive-area', line: 1, severity: 'info', category: 'auth', message: 'Authentication / cryptography code' });
  }
  const code = blankOut(text, prose); // patterns quoted in comments and docstrings are not findings
  out.security.push(...scanPatterns(code, new LineIndex(code), PY_SECURITY));
}
