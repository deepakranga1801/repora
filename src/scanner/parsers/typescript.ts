import ts from 'typescript';
import type { ParsedFile, SymbolInfo, SymbolKind, ImportRef } from '../ir.js';
import { LineIndex, normalizeUrl, scanPatterns, type PatternRule } from './common.js';
import { plainDoc } from './docs.js';

const HTTP_METHODS = new Set(['get', 'post', 'put', 'patch', 'delete', 'del', 'options', 'head', 'all']);
const ROUTER_RECV = /^(app|router|server|api|r|route|routes|fastify|hono|instance|v\d+|[a-z]*Router|[a-z]*router|[a-z]*Routes|apiRouter|authRouter|.*router)$/;
const HTTP_CLIENT_RECV = /(^|\.)(axios|http|https|httpClient|api|apiClient|client|request|\$http|fetcher|instance|ky|got|superagent|\$axios|\$api|service|agent)$/i;
const ORM_OPS = new Set(['find', 'findOne', 'findById', 'findByIdAndUpdate', 'findByIdAndDelete', 'findOneAndUpdate', 'findOneAndDelete', 'findAll',
  'findByPk', 'findOrCreate', 'create', 'insertMany', 'updateOne', 'updateMany', 'deleteOne', 'deleteMany', 'update', 'destroy', 'count',
  'countDocuments', 'aggregate', 'findMany', 'findUnique', 'findFirst', 'findUniqueOrThrow', 'findFirstOrThrow', 'upsert', 'createMany',
  'delete', 'exists', 'bulkCreate', 'findAndCountAll', 'query', 'insert', 'save', 'remove', 'findOneBy', 'findBy', 'groupBy']);
const PRISMA_OPS = new Set(['findMany', 'findUnique', 'findFirst', 'create', 'update', 'delete', 'upsert', 'count', 'aggregate', 'createMany',
  'updateMany', 'deleteMany', 'findUniqueOrThrow', 'findFirstOrThrow', 'groupBy']);
const NAV_FUNCS = /^(router\.(push|replace)|navigate|redirect|permanentRedirect|goto|navigateTo|history\.(push|replace)|Router\.(push|replace)|this\.router\.navigateByUrl|this\.\$router\.(push|replace)|\$router\.(push|replace)|location\.assign|window\.location\.assign|Inertia\.visit|router\.visit|useRouter\(\)\.push)$/;
const DOM_RECV = /^(window|document|el|element|elem|node|target|e\.target|event\.target|ref|.*Ref\.current|process|this\.el|input|button|canvas|video|audio|img|image|xhr|ws|req|res|request|response|stream|server)$/;
const AUTH_LIBS = /^(jsonwebtoken|jose|bcrypt|bcryptjs|argon2|passport.*|next-auth.*|@auth\/.*|express-session|cookie-session|@clerk\/.*|lucia|firebase\/auth|@supabase\/auth-helpers.*|otplib|speakeasy)$/;

const TS_SECURITY: PatternRule[] = [
  { re: /\beval\s*\(/, rule: 'dangerous-eval', message: 'eval() executes dynamic code', severity: 'high', category: 'injection' },
  { re: /\bnew\s+Function\s*\(/, rule: 'dynamic-function', message: 'new Function() builds code from strings', severity: 'medium', category: 'injection' },
  { re: /\.(innerHTML|outerHTML)\s*=[^=]|document\.write\s*\(|insertAdjacentHTML\s*\(/, rule: 'dom-xss-sink', message: 'Raw HTML sink (possible XSS if fed untrusted data)', severity: 'medium', category: 'xss' },
  { re: /dangerouslySetInnerHTML/, rule: 'react-raw-html', message: 'dangerouslySetInnerHTML renders raw HTML', severity: 'medium', category: 'xss' },
  { re: /v-html\s*=/, rule: 'vue-raw-html', message: 'v-html renders raw HTML', severity: 'medium', category: 'xss' },
  { re: /\.(query|execute|raw|sql)\s*\(\s*`[^`]*\$\{/, rule: 'sql-string-interpolation', message: 'SQL built with string interpolation (injection risk)', severity: 'high', category: 'injection' },
  { re: /\$(queryRawUnsafe|executeRawUnsafe)\s*\(/, rule: 'sql-raw-unsafe', message: 'Prisma raw unsafe query', severity: 'high', category: 'injection' },
  { re: /createHash\(\s*['"](md5|sha1)['"]/, rule: 'weak-hash', message: 'Weak hash algorithm (md5/sha1)', severity: 'low', category: 'crypto' },
  { re: /rejectUnauthorized\s*:\s*false|NODE_TLS_REJECT_UNAUTHORIZED/, rule: 'tls-verification-disabled', message: 'TLS certificate verification disabled', severity: 'high', category: 'config' },
  { re: /origin\s*:\s*['"]\*['"]|Access-Control-Allow-Origin['"]\s*,\s*['"]\*/, rule: 'permissive-cors', message: 'CORS allows any origin', severity: 'low', category: 'config' },
  { re: /\bjwt\.decode\s*\(/, rule: 'jwt-decode-without-verify', message: 'jwt.decode() does not verify signatures', severity: 'low', category: 'auth' },
];

function scriptKind(rel: string): ts.ScriptKind {
  if (/\.tsx$/.test(rel)) return ts.ScriptKind.TSX;
  if (/\.(m|c)?ts$/.test(rel)) return ts.ScriptKind.TS;
  return ts.ScriptKind.JSX; // .js/.jsx/.mjs/.cjs may contain JSX
}

function pascalFromFile(rel: string): string {
  const base = rel.split('/').pop()!.replace(/\.[^.]+$/, '').replace(/\.(vue|svelte)$/, '');
  const name = base === 'index' || base === 'page' || base === 'route' || base === 'layout' ? rel.split('/').slice(-2, -1)[0] || base : base;
  return (name.replace(/[^A-Za-z0-9]+(.)/g, (_, c: string) => c.toUpperCase()).replace(/^./, (c) => c.toUpperCase()) || 'Default') + (base === 'page' ? 'Page' : base === 'layout' ? 'Layout' : '');
}

function hasModifier(node: ts.Node, kind: ts.SyntaxKind): boolean {
  const mods = ts.canHaveModifiers(node) ? ts.getModifiers(node) : undefined;
  return !!mods?.some((m) => m.kind === kind);
}

function decoratorsOf(node: ts.Node): { name: string; args: ts.NodeArray<ts.Expression> | [] }[] {
  const decs = ts.canHaveDecorators(node) ? ts.getDecorators(node) : undefined;
  if (!decs) return [];
  return decs.map((d) => {
    const e = d.expression;
    if (ts.isCallExpression(e)) return { name: e.expression.getText(), args: e.arguments };
    return { name: e.getText(), args: [] as [] };
  });
}

/** Same-length copy of `text` with comments, regex literals and the contents of long string literals blanked. */
export function maskLiterals(sf: ts.SourceFile, text: string): string {
  const chars = text.split('');
  const blank = (s: number, e: number) => { for (let i = Math.max(0, s); i < e && i < chars.length; i++) if (chars[i] !== '\n' && chars[i] !== '\r') chars[i] = ' '; };
  const seen = new Set<number>();
  const comments = (pos: number) => {
    for (const r of [...(ts.getLeadingCommentRanges(text, pos) ?? []), ...(ts.getTrailingCommentRanges(text, pos) ?? [])]) {
      if (!seen.has(r.pos)) { seen.add(r.pos); blank(r.pos, r.end); }
    }
  };
  const visit = (n: ts.Node): void => {
    comments(n.pos);
    if (ts.isRegularExpressionLiteral(n)) { blank(n.getStart(sf), n.end); return; }
    if (ts.isStringLiteral(n) || ts.isNoSubstitutionTemplateLiteral(n)) {
      if (n.text.length > 8) blank(n.getStart(sf) + 1, n.end - 1);
      return;
    }
    if (ts.isJsxText(n)) { blank(n.pos, n.end); return; }
    ts.forEachChild(n, visit);
    comments(n.end);
  };
  visit(sf);
  return chars.join('');
}

const NEST_VERBS = new Set(['get', 'post', 'put', 'patch', 'delete', 'all', 'options', 'head']);
const SERVER_LIBS = /^(express|fastify|koa-router|@koa\/router|hono|restify|polka|@hapi\/hapi|router)$/;
const FETCH_FUNCS = /^(fetch|window\.fetch|\$fetch|useFetch|useLazyFetch|ofetch|useSWR|useSWRImmutable|ky|got|axios)$/;
const NOISE_EVENTS = /^(error|close|end|data|finish|connect|listening|ready|SIG\w+|exit|uncaughtException|unhandledRejection)$/;
const EMIT_METHODS = new Set(['emit', 'publish', 'dispatch', 'trigger']);
const LISTEN_METHODS = new Set(['on', 'once', 'addListener', 'subscribe']);
const NOT_MODELS = new Set(['Object', 'Promise', 'Array', 'JSON']);
const CLASS_LIKE_KINDS = new Set<SymbolKind>(['class', 'controller', 'service', 'model', 'repository', 'middleware', 'component']);
const ROUTE_CONFIG_COMPONENT_KEYS = ['component', 'element', 'Component', 'loadComponent', 'lazy', 'page', 'screen'];

type FnNode = ts.ArrowFunction | ts.FunctionExpression;
type Decorator = ReturnType<typeof decoratorsOf>[number];
/** What the walker does after handling a node: stop, visit its children, or visit them and leave the symbol it entered. */
type Walk = 'skip' | 'descend' | 'descend-pop';

interface SymbolOpts { parent?: string; exported?: boolean; fn?: ts.SignatureDeclarationBase; decorators?: string[]; extends?: string[]; implements?: string[] }

const isFn = (n: ts.Node | undefined): n is FnNode => !!n && (ts.isArrowFunction(n) || ts.isFunctionExpression(n));

function isHandlerLike(n: ts.Expression | undefined): boolean {
  return !!n && (isFn(n) || ts.isIdentifier(n) || ts.isPropertyAccessExpression(n) || ts.isCallExpression(n) || ts.isArrayLiteralExpression(n));
}

function isRequireCall(n: ts.Expression | undefined): n is ts.CallExpression & { arguments: ts.NodeArray<ts.StringLiteralLike> } {
  return !!n && ts.isCallExpression(n) && ts.isIdentifier(n.expression) && n.expression.text === 'require' && !!n.arguments[0] && ts.isStringLiteralLike(n.arguments[0]);
}

/** Dotted text of a callee (`this.repo.find`, `router.route()`), keeping the last four segments. */
/** The handlers of a route one by one: frameworks also take lists of them, and lists in lists. */
function flatHandlers(handlers: readonly ts.Expression[]): ts.Expression[] {
  return handlers.flatMap((h) => (ts.isArrayLiteralExpression(h) ? flatHandlers(h.elements) : ts.isSpreadElement(h) ? flatHandlers([h.expression]) : [h]));
}

/** The call a fluent chain starts with: `body("email")` in `body("email").isString().isLength({ max: 80 })`. */
function chainStart(e: ts.CallExpression): ts.CallExpression {
  let start = e;
  for (let at: ts.Expression = e.expression; ts.isCallExpression(at) || ts.isPropertyAccessExpression(at); at = at.expression) if (ts.isCallExpression(at)) start = at;
  return start;
}

function calleeText(e: ts.Expression): string {
  if (ts.isIdentifier(e)) return e.text;
  if (e.kind === ts.SyntaxKind.ThisKeyword) return 'this';
  if (ts.isPropertyAccessExpression(e)) {
    const left = calleeText(e.expression);
    const s = left ? `${left}.${e.name.text}` : e.name.text;
    return s.split('.').slice(-4).join('.');
  }
  if (ts.isCallExpression(e)) {
    const inner = calleeText(e.expression);
    return inner ? `${inner}()` : '';
  }
  if (ts.isNonNullExpression(e) || ts.isParenthesizedExpression(e)) return calleeText(e.expression);
  return '';
}

const { SyntaxKind } = ts;
const LOOPS = [SyntaxKind.ForStatement, SyntaxKind.ForInStatement, SyntaxKind.ForOfStatement, SyntaxKind.WhileStatement, SyntaxKind.DoStatement];
/** Nodes that add a path through the code. `if` and the logical operators are counted on their own. */
const DECISIONS = new Set([...LOOPS, SyntaxKind.CatchClause, SyntaxKind.ConditionalExpression, SyntaxKind.CaseClause]);
/** Nodes that make what is inside them harder to follow. */
const NESTING = new Set([...LOOPS, SyntaxKind.CatchClause, SyntaxKind.ConditionalExpression, SyntaxKind.SwitchStatement]);
const LOGICAL = new Set([SyntaxKind.AmpersandAmpersandToken, SyntaxKind.BarBarToken, SyntaxKind.QuestionQuestionToken]);
/** Declarations inside a function that are symbols of their own, with their own complexity. */
const OWN_SYMBOLS = new Set([SyntaxKind.FunctionDeclaration, SyntaxKind.ClassDeclaration, SyntaxKind.MethodDeclaration]);

/** Cyclomatic (decision points + 1) and cognitive (nesting-weighted) complexity of one function body. */
function complexityOf(fn: ts.Node): { cyclomatic: number; cognitive: number } {
  const count = new ComplexityCount(fn);
  count.visit(fn, 0);
  return { cyclomatic: count.cyclomatic, cognitive: count.cognitive };
}

class ComplexityCount {
  cyclomatic = 1;
  cognitive = 0;

  constructor(private readonly root: ts.Node) {}

  /** `outer` is the logical operator directly around the node: `a && b && c` reads as one condition. */
  visit(n: ts.Node, nest: number, outer?: ts.SyntaxKind): void {
    if (ts.isIfStatement(n)) { this.ifStatement(n, nest); return; }
    const inner = n !== this.root;
    if (inner && OWN_SYMBOLS.has(n.kind)) return;
    const operator = logicalOperator(n);
    const nests = NESTING.has(n.kind);
    if (operator || DECISIONS.has(n.kind)) this.cyclomatic++;
    if (operator && operator !== outer) this.cognitive++;
    if (nests) this.cognitive += 1 + nest;
    const depth = nests || (inner && isFn(n)) ? nest + 1 : nest;
    ts.forEachChild(n, (c) => this.visit(c, depth, operator));
  }

  private ifStatement(n: ts.IfStatement, nest: number): void {
    const isElseIf = ts.isIfStatement(n.parent) && n.parent.elseStatement === n;
    this.cyclomatic++;
    this.cognitive += isElseIf ? 1 : 1 + nest;
    this.visit(n.expression, nest);
    this.visit(n.thenStatement, nest + 1);
    if (!n.elseStatement) return;
    if (ts.isIfStatement(n.elseStatement)) { this.visit(n.elseStatement, nest); return; }
    this.cognitive++;
    this.visit(n.elseStatement, nest + 1);
  }
}

function logicalOperator(n: ts.Node): ts.SyntaxKind | undefined {
  return ts.isBinaryExpression(n) && LOGICAL.has(n.operatorToken.kind) ? n.operatorToken.kind : undefined;
}

function containsJsx(n: ts.Node): boolean {
  let found = false;
  const visit = (c: ts.Node) => {
    if (found) return;
    if (ts.isJsxElement(c) || ts.isJsxSelfClosingElement(c) || ts.isJsxFragment(c)) { found = true; return; }
    ts.forEachChild(c, visit);
  };
  visit(n);
  return found;
}

const HOOK_NAME = /^use[A-Z0-9]/;
const HOOK_LIBS = /^(react|preact|vue|@vue\/|solid-js|react-native|next|nuxt|swr|@tanstack\/|react-redux|react-router)/;
const HOOK_FILE = /(^|\/)(hooks?|composables)\/|(^|\/)use[-A-Z][\w-]*\.\w+$/;

/** "useX" is also an ordinary name: it is a hook where hooks are called, or in a file for or about a UI library. */
function isHook(name: string, fn: ts.Node, file: string, libs: Iterable<string>): boolean {
  if (!HOOK_NAME.test(name)) return false;
  return HOOK_FILE.test(file) || [...libs].some((l) => HOOK_LIBS.test(l)) || /\buse[A-Z]\w*\s*(?:<[^()]*>)?\(/.test(fn.getText().replace(/^[^{=]*/, ''));
}

/** Names of access checks. "authorDoc" and "protectedNames" only begin like them. */
const ACCESS_CHECK = /^(auth|authenticate|authorize|requireAuth\w*|isAuthenticated|verifyToken|protect|ensureAuth\w*)(?![a-z])/;

function fnKind(name: string, fn: ts.Node): SymbolKind {
  if (/^[A-Z]/.test(name) && containsJsx(fn)) return 'component';
  if (/(Middleware|Guard)$/i.test(name) || ACCESS_CHECK.test(name)) return 'middleware';
  return 'function';
}

function classKind(name: string, decs: string[], ext: string[], impl: string[], node: ts.ClassLikeDeclaration): SymbolKind {
  const d = decs.join(' ');
  if (/\bComponent\b/.test(d)) return 'component';
  if (/\bController\b/.test(d)) return 'controller';
  if (/\bEntity\b|\bTable\b|\bSchema\b/.test(d)) return 'model';
  if (/\b(Injectable|Service)\b/.test(d)) {
    if (impl.some((i) => /CanActivate|NestMiddleware|HttpInterceptor|NestInterceptor/.test(i)) || /(Guard|Interceptor|Middleware)$/.test(name)) return 'middleware';
    if (/Repository$/.test(name)) return 'repository';
    return 'service';
  }
  if (/\bModule\b/.test(d)) return 'module';
  if (ext.some((e) => /(React\.)?(Pure)?Component$/.test(e))) return 'component';
  if (ext.some((e) => /^(Model|Sequelize\.Model|BaseEntity)$/.test(e))) return 'model';
  if (/Controller$/.test(name)) return 'controller';
  if (/Service$/.test(name)) return 'service';
  if (/(Repository|Repo|Dao|DAO)$/.test(name)) return 'repository';
  if (/(Middleware|Guard)$/.test(name)) return 'middleware';
  if (/Store$/.test(name)) return 'store';
  if (containsJsx(node) && ext.length) return 'component';
  return 'class';
}

/** First `import('x')` specifier inside a node. */
function dynamicImportIn(e: ts.Node): string | undefined {
  let spec: string | undefined;
  const find = (n: ts.Node) => {
    if (spec) return;
    if (ts.isCallExpression(n) && n.expression.kind === ts.SyntaxKind.ImportKeyword && n.arguments[0] && ts.isStringLiteralLike(n.arguments[0])) spec = n.arguments[0].text;
    ts.forEachChild(n, find);
  };
  find(e);
  return spec;
}

interface NamedPaths { scripts: string[]; folders: string[]; names: string[] }

/** A path given by `path.join(…)`, `path.resolve(…)` or `new URL(…, import.meta.url)`. */
function pathNamedBy(n: ts.Node, sf: ts.SourceFile): string | undefined {
  if (ts.isCallExpression(n)) return /^(?:path\.(?:posix\.)?)?(?:join|resolve)$/.test(n.expression.getText(sf)) ? joinedPath(n.arguments, sf) : undefined;
  if (!ts.isNewExpression(n) || n.expression.getText(sf) !== 'URL') return undefined;
  const [spec, base] = n.arguments ?? [];
  return spec && ts.isStringLiteralLike(spec) && base?.getText(sf) === 'import.meta.url' ? `./${spec.text}` : undefined;
}

/** Script files and folders that the code names by path, and bare names such as `cli.js` that stand anywhere else. */
function namedPathsIn(sf: ts.SourceFile): NamedPaths {
  const scripts = new Set<string>(), folders = new Set<string>(), names = new Set<string>();
  const visit = (n: ts.Node): void => {
    const named = pathNamedBy(n, sf);
    if (named && named.length < 300) {
      if (/\.[cm]?js$/.test(named)) scripts.add(named);
      else if (/\/$|(?:^|\/)[\w-]+$/.test(named)) folders.add(named.replace(/\/$/, ''));
    }
    // the keys of an object are more likely made-up files than files to read
    const isKey = ts.isPropertyAssignment(n.parent ?? sf) && (n.parent as ts.PropertyAssignment).name === n;
    if (ts.isStringLiteralLike(n) && !isKey && n.text.length < 200 && /^[\w-][\w./-]*\.[cm]?js$/.test(n.text)) names.add(n.text);
    ts.forEachChild(n, visit);
  };
  visit(sf);
  return { scripts: [...scripts].slice(0, 100), folders: [...folders].slice(0, 20), names: [...names].slice(0, 100) };
}

/** The text that a call joins to its first argument, if all of it is known. */
function joinedPath(args: readonly ts.Expression[], sf: ts.SourceFile): string | undefined {
  const [base, ...rest] = args;
  if (!rest.length || !rest.every(ts.isStringLiteralLike)) return undefined;
  const tail = rest.map((a) => (a as ts.StringLiteralLike).text).join('/');
  return /^(?:__dirname|import\.meta\.dirname)$/.test(base.getText(sf)) ? `./${tail}` : tail;
}

/** First JSX tag name inside a node. */
function firstJsxTag(e: ts.Node, sf: ts.SourceFile): string | undefined {
  let tag: string | undefined;
  const find = (n: ts.Node) => {
    if (tag) return;
    if (ts.isJsxSelfClosingElement(n) || ts.isJsxOpeningElement(n)) tag = n.tagName.getText(sf);
    ts.forEachChild(n, find);
  };
  find(e);
  return tag;
}

export function parseJsLike(text: string, rel: string, out: ParsedFile, lineOffset = 0, forceKind?: ts.ScriptKind): void {
  const parser = new JsParser(text, rel, out, lineOffset, forceKind ?? scriptKind(rel));
  parser.run();
}

/**
 * One JS/TS source file → symbols, imports/exports, routes, HTTP calls, navigation, models, events, jobs
 * and security markers, collected from the TypeScript AST into `out`.
 */
class JsParser {
  private readonly sf: ts.SourceFile;
  private readonly consts = new Map<string, string>();
  private readonly exported = new Set<string>();
  private readonly importedLibs = new Set<string>();
  private readonly localsFrom = new Map<string, string>(); // local -> specifier
  private readonly queueVars = new Map<string, string>();
  private readonly ctx: SymbolInfo[] = [];
  private readonly fileCalls: string[] = [];
  private readonly skipChildren = new Set<ts.Node>();
  private readonly handlers = new Map<ts.SyntaxKind, (node: any) => Walk>();

  private kindOfFunction(name: string, fn: ts.Node): SymbolKind {
    return isHook(name, fn, this.rel, this.importedLibs) ? 'hook' : fnKind(name, fn);
  }

  constructor(private readonly text: string, private readonly rel: string, private readonly out: ParsedFile, private readonly lineOffset: number, kind: ts.ScriptKind) {
    this.sf = ts.createSourceFile(rel, text, ts.ScriptTarget.Latest, true, kind);
    const K = ts.SyntaxKind;
    const on = (kinds: ts.SyntaxKind[], h: (node: any) => Walk) => { for (const k of kinds) this.handlers.set(k, h.bind(this)); };
    on([K.ImportDeclaration], this.visitImport);
    on([K.ImportEqualsDeclaration], this.visitImportEquals);
    on([K.ExportDeclaration], this.visitExportDeclaration);
    on([K.ExportAssignment], this.visitExportAssignment);
    on([K.FunctionDeclaration], this.visitFunctionDeclaration);
    on([K.ClassDeclaration, K.ClassExpression], this.visitClass);
    on([K.InterfaceDeclaration], (n: ts.InterfaceDeclaration) => this.visitTypeDeclaration(n, 'interface'));
    on([K.TypeAliasDeclaration], (n: ts.TypeAliasDeclaration) => this.visitTypeDeclaration(n, 'type'));
    on([K.EnumDeclaration], (n: ts.EnumDeclaration) => this.visitTypeDeclaration(n, 'enum'));
    on([K.VariableStatement], this.visitVariableStatement);
    on([K.CallExpression], (n: ts.CallExpression) => { this.handleCall(n); return 'descend'; });
    on([K.NewExpression], this.visitNew);
    on([K.JsxSelfClosingElement, K.JsxOpeningElement], (n: ts.JsxSelfClosingElement | ts.JsxOpeningElement) => { this.handleJsx(n); return 'descend'; });
    on([K.BinaryExpression], this.visitAssignment);
    on([K.ObjectLiteralExpression], this.visitObjectLiteral);
  }

  run(): void {
    this.recordParseErrors();
    this.prePass();
    ts.forEachChild(this.sf, this.visit);
    this.finish();
  }

  // ===================================================================== walking

  private readonly visit = (node: ts.Node): void => {
    const walk = this.handlers.get(node.kind)?.(node) ?? 'descend';
    if (walk === 'skip') return;
    if (!this.skipChildren.has(node)) ts.forEachChild(node, this.visit);
    if (walk === 'descend-pop') this.ctx.pop();
  };

  /** Visits the children of `node` while `sym` is the enclosing symbol. */
  private within(sym: SymbolInfo, node: ts.Node): void {
    this.ctx.push(sym);
    ts.forEachChild(node, this.visit);
    this.ctx.pop();
  }

  private cur(): SymbolInfo | undefined { return this.ctx[this.ctx.length - 1]; }
  private curName(): string | undefined { return this.cur()?.qname; }
  private lineOf(n: ts.Node): number { return this.sf.getLineAndCharacterOfPosition(n.getStart(this.sf)).line + 1 + this.lineOffset; }
  private endLineOf(n: ts.Node): number { return this.sf.getLineAndCharacterOfPosition(n.getEnd()).line + 1 + this.lineOffset; }
  private textOf(n: ts.Node): string { return n.getText(this.sf); }

  private recordParseErrors(): void {
    const diags = (this.sf as unknown as { parseDiagnostics?: ts.Diagnostic[] }).parseDiagnostics;
    if (!diags?.length) return;
    this.out.parseErrors.push(...diags.slice(0, 3).map((d) => `line ${this.sf.getLineAndCharacterOfPosition(d.start ?? 0).line + 1 + this.lineOffset}: ${ts.flattenDiagnosticMessageText(d.messageText, ' ').slice(0, 140)}`));
  }

  /** Directives and top-level string constants (used to resolve URLs built from them). */
  private prePass(): void {
    for (const st of this.sf.statements) {
      if (ts.isExpressionStatement(st) && ts.isStringLiteral(st.expression)) {
        if (st.expression.text === 'use client') this.out.flags.push('use-client');
        if (st.expression.text === 'use server') this.out.flags.push('use-server');
      }
      if (!ts.isVariableStatement(st)) continue;
      for (const d of st.declarationList.declarations) {
        if (!ts.isIdentifier(d.name) || !d.initializer) continue;
        let init: ts.Expression = d.initializer;
        if (ts.isBinaryExpression(init) && (init.operatorToken.kind === ts.SyntaxKind.BarBarToken || init.operatorToken.kind === ts.SyntaxKind.QuestionQuestionToken)) init = init.right;
        const v = this.literalText(init);
        if (v !== null) this.consts.set(d.name.text, v);
      }
    }
  }

  // ===================================================================== values

  /** Static string value of an expression; unknown template parts become `${p}`. */
  private literalText(n: ts.Node | undefined): string | null {
    if (!n) return null;
    if (ts.isStringLiteral(n) || ts.isNoSubstitutionTemplateLiteral(n)) return n.text;
    if (ts.isTemplateExpression(n)) {
      let s = n.head.text;
      for (const sp of n.templateSpans) s += (ts.isIdentifier(sp.expression) && this.consts.has(sp.expression.text) ? this.consts.get(sp.expression.text)! : '${p}') + sp.literal.text;
      return s;
    }
    if (ts.isBinaryExpression(n) && n.operatorToken.kind === ts.SyntaxKind.PlusToken) {
      const l = this.literalText(n.left);
      const r = this.literalText(n.right);
      if (l === null && r === null) return null;
      return (l ?? '${p}') + (r ?? '${p}');
    }
    if (ts.isIdentifier(n) && this.consts.has(n.text)) return this.consts.get(n.text)!;
    if (ts.isParenthesizedExpression(n) || ts.isAsExpression(n)) return this.literalText(n.expression);
    return null;
  }

  private objProp(obj: ts.ObjectLiteralExpression, name: string): ts.Expression | undefined {
    for (const p of obj.properties) {
      if (ts.isPropertyAssignment(p) && this.textOf(p.name).replace(/['"]/g, '') === name) return p.initializer;
      if (ts.isShorthandPropertyAssignment(p) && p.name.text === name) return p.name;
    }
    return undefined;
  }

  /** The component a route config or lazy wrapper points at, and the module it comes from. */
  private componentRef(e: ts.Expression | undefined): { component: string; specifier?: string } | null {
    if (!e) return null;
    if (ts.isIdentifier(e)) return { component: e.text, specifier: this.localsFrom.get(e.text) };
    if (ts.isJsxSelfClosingElement(e) || ts.isJsxElement(e)) {
      const tag = this.textOf(ts.isJsxElement(e) ? e.openingElement.tagName : e.tagName);
      return { component: tag, specifier: this.localsFrom.get(tag.split('.')[0]) };
    }
    if (isFn(e)) {
      const spec = dynamicImportIn(e);
      if (spec) return { component: pascalFromFile(spec), specifier: spec };
      const tag = containsJsx(e) ? firstJsxTag(e, this.sf) : undefined;
      if (tag) return { component: tag, specifier: this.localsFrom.get(tag) };
    }
    // lazy(() => import('./X')) or loadable(...)
    if (ts.isCallExpression(e)) return this.componentRef(e.arguments[0]);
    if (ts.isStringLiteralLike(e)) return { component: pascalFromFile(e.text), specifier: e.text };
    return null;
  }

  // ===================================================================== recording

  private paramsText(fn: ts.SignatureDeclarationBase): string {
    return fn.parameters.map((p) => this.textOf(p).replace(/\s+/g, ' ').replace(/=\s*(['"`]).*?\1/g, '= …')).join(', ');
  }

  private signatureOf(name: string, kind: SymbolKind, opts: SymbolOpts): string {
    const fn = opts.fn;
    if (fn) {
      const ret = fn.type ? `: ${this.textOf(fn.type).replace(/\s+/g, ' ').slice(0, 60)}` : '';
      return `${hasModifier(fn, ts.SyntaxKind.AsyncKeyword) ? 'async ' : ''}${name}(${this.paramsText(fn)})${ret}`;
    }
    if (CLASS_LIKE_KINDS.has(kind)) return `class ${name}${opts.extends?.length ? ' extends ' + opts.extends.join(', ') : ''}${opts.implements?.length ? ' implements ' + opts.implements.join(', ') : ''}`;
    if (kind === 'interface' || kind === 'type' || kind === 'enum') return `${kind} ${name}`;
    return name;
  }

  private addSymbol(node: ts.Node, name: string, kind: SymbolKind, opts: SymbolOpts = {}): SymbolInfo {
    const fn = opts.fn;
    const cx = fn ? complexityOf(fn) : { cyclomatic: 0, cognitive: 0 };
    const line = this.lineOf(node);
    const endLine = this.endLineOf(node);
    const sym: SymbolInfo = {
      name, qname: opts.parent ? `${opts.parent}.${name}` : name, kind, line, endLine, signature: this.signatureOf(name, kind, opts),
      exported: !!opts.exported, parent: opts.parent, complexity: cx.cyclomatic, cognitive: cx.cognitive,
      loc: endLine - line + 1, params: fn ? fn.parameters.length : 0, calls: [], renders: [],
      decorators: opts.decorators ?? [], extends: opts.extends, implements: opts.implements,
      async: fn ? hasModifier(fn, ts.SyntaxKind.AsyncKeyword) : undefined,
    };
    const jsDoc = (node as unknown as { jsDoc?: { comment?: unknown }[] }).jsDoc;
    const comment = jsDoc?.at(-1)?.comment; // an earlier one belongs to the file
    if (typeof comment === 'string') sym.doc = plainDoc(comment.split('\n'));
    this.out.symbols.push(sym);
    return sym;
  }

  private isExported(node: ts.Node, name?: string): boolean {
    return hasModifier(node, ts.SyntaxKind.ExportKeyword) || (!!name && this.exported.has(name));
  }

  private recordImport(spec: string, kind: ImportRef['kind'], locals: Record<string, string>, node: ts.Node): void {
    this.out.imports.push({ specifier: spec, kind, locals, line: this.lineOf(node) });
    for (const l of Object.keys(locals)) this.localsFrom.set(l, spec);
    if (!spec.startsWith('.') && !spec.startsWith('/')) this.importedLibs.add(spec);
  }

  private recordHttp(urlNode: ts.Node | undefined, method: string, client: string, node: ts.Node): void {
    const raw = this.literalText(urlNode);
    if (raw === null) return;
    const nu = normalizeUrl(raw.replace(/\$\{p\}/g, '${x}'));
    if (!nu) return;
    this.out.httpCalls.push({ method: method.toUpperCase(), url: nu.url, host: nu.host, line: this.lineOf(node), client, symbol: this.curName(), dynamic: nu.dynamic });
  }

  private recordNav(target: ts.Node | undefined, kind: string, node: ts.Node): void {
    const raw = this.navTarget(target);
    if (raw === null) return;
    const to = raw.replace(/\$\{[^}]*\}/g, ':param').split('?')[0].split('#')[0];
    if (!to.startsWith('/')) return;
    this.out.navigations.push({ to, line: this.lineOf(node), symbol: this.curName(), kind });
  }

  /** `'/x'`, `['/heroes', id]` (Angular) or `{ pathname | path: '/x' }`. */
  private navTarget(target: ts.Node | undefined): string | null {
    if (target && ts.isArrayLiteralExpression(target)) return target.elements.map((e) => this.literalText(e) ?? ':param').join('/').replace(/\/+/g, '/');
    if (target && ts.isObjectLiteralExpression(target)) {
      const p = target.properties.find((pp) => ts.isPropertyAssignment(pp) && (this.textOf(pp.name).replace(/['"]/g, '') === 'pathname' || this.textOf(pp.name) === 'path')) as ts.PropertyAssignment | undefined;
      return p ? this.literalText(p.initializer) : null;
    }
    return this.literalText(target);
  }

  private recordModel(name: string, line: number, orm: string, table?: string): void {
    this.out.models.push({ name, line, orm, table, relations: [], fields: [] });
  }

  private modelUse(model: string, op: string, node: ts.Node, symbol = this.curName()): void {
    this.out.modelUses.push({ model, line: this.lineOf(node), symbol, op });
  }

  private event(kind: 'emit' | 'listen', name: string, channel: 'event' | 'queue' | 'topic', node: ts.Node, symbol = this.curName()): void {
    this.out.events.push({ kind, name, channel, line: this.lineOf(node), symbol });
  }

  private queueWorker(name: string, node: ts.Node, symbol = this.curName()): void {
    this.event('listen', name, 'queue', node, symbol);
    this.out.jobs.push({ name, kind: 'queue-worker', line: this.lineOf(node), symbol });
  }

  // ===================================================================== imports / exports

  private visitImport(node: ts.ImportDeclaration): Walk {
    if (!ts.isStringLiteral(node.moduleSpecifier)) return 'descend';
    const locals: Record<string, string> = {};
    const clause = node.importClause;
    if (clause?.name) locals[clause.name.text] = 'default';
    const nb = clause?.namedBindings;
    if (nb && ts.isNamespaceImport(nb)) locals[nb.name.text] = '*';
    if (nb && ts.isNamedImports(nb)) for (const el of nb.elements) locals[el.name.text] = el.propertyName?.text ?? el.name.text;
    this.recordImport(node.moduleSpecifier.text, clause?.isTypeOnly ? 'type' : 'static', locals, node);
    return 'descend';
  }

  /** `import x = require('y')` */
  private visitImportEquals(node: ts.ImportEqualsDeclaration): Walk {
    if (ts.isExternalModuleReference(node.moduleReference) && ts.isStringLiteral(node.moduleReference.expression)) this.recordImport(node.moduleReference.expression.text, 'require', { [node.name.text]: '*' }, node);
    return 'descend';
  }

  private visitExportDeclaration(node: ts.ExportDeclaration): Walk {
    const named = node.exportClause && ts.isNamedExports(node.exportClause) ? node.exportClause.elements : undefined;
    if (node.moduleSpecifier && ts.isStringLiteral(node.moduleSpecifier)) {
      // export { a as b } from './x' / export * from './x'
      const from = node.moduleSpecifier.text;
      const locals: Record<string, string> = {};
      for (const el of named ?? []) {
        locals[el.name.text] = el.propertyName?.text ?? el.name.text;
        this.out.exports.push({ name: el.name.text, kind: 'reexport', line: this.lineOf(el), fromSpecifier: from });
      }
      if (!named) this.out.exports.push({ name: '*', kind: 'reexport', line: this.lineOf(node), fromSpecifier: from });
      this.recordImport(from, 'reexport', locals, node);
    } else {
      for (const el of named ?? []) {
        this.exported.add(el.propertyName?.text ?? el.name.text);
        this.out.exports.push({ name: el.name.text, kind: 'named', line: this.lineOf(el) });
      }
    }
    return 'descend';
  }

  /** `export default …` */
  private visitExportAssignment(node: ts.ExportAssignment): Walk {
    const e = node.expression;
    this.out.exports.push({ name: 'default', kind: 'default', line: this.lineOf(node) });
    if (ts.isIdentifier(e)) {
      this.exported.add(e.text);
      this.out.meta.defaultExport = e.text;
    } else if (isFn(e) || ts.isClassExpression(e)) {
      const name = pascalFromFile(this.rel);
      this.out.meta.defaultExport = name;
      if (ts.isClassExpression(e)) this.addSymbol(e, name, 'class', { exported: true });
      else { this.ctx.push(this.addSymbol(e, name, this.kindOfFunction(name, e), { exported: true, fn: e })); return 'descend-pop'; }
    } else if (ts.isCallExpression(e) || ts.isObjectLiteralExpression(e)) {
      // defineComponent({...}) / Vue options object
      this.out.meta.defaultExport = this.out.meta.defaultExport ?? pascalFromFile(this.rel);
    }
    return 'descend';
  }

  // ===================================================================== declarations

  private visitFunctionDeclaration(node: ts.FunctionDeclaration): Walk {
    if (!node.body) return 'descend';
    const isDefault = hasModifier(node, ts.SyntaxKind.DefaultKeyword);
    const name = node.name?.text ?? pascalFromFile(this.rel);
    const exp = this.isExported(node, name);
    if (exp) this.out.exports.push({ name: isDefault ? 'default' : name, kind: 'function', line: this.lineOf(node) });
    if (isDefault) this.out.meta.defaultExport = name;
    const nestedIn = this.curName();
    this.ctx.push(this.addSymbol(node, name, nestedIn ? 'function' : this.kindOfFunction(name, node), { exported: exp && !nestedIn, fn: node, parent: nestedIn }));
    return 'descend-pop';
  }

  private visitTypeDeclaration(node: ts.InterfaceDeclaration | ts.TypeAliasDeclaration | ts.EnumDeclaration, kind: 'interface' | 'type' | 'enum'): Walk {
    const exp = this.isExported(node, node.name.text);
    this.addSymbol(node, node.name.text, kind, { exported: exp });
    if (exp) this.out.exports.push({ name: node.name.text, kind, line: this.lineOf(node) });
    return 'skip';
  }

  // ---------------------------------------------------------------- classes

  private visitClass(node: ts.ClassDeclaration | ts.ClassExpression): Walk {
    if (ts.isClassExpression(node) && !ts.isVariableDeclaration(node.parent)) return 'descend';
    const cls: ts.ClassLikeDeclaration = node;
    const name = cls.name?.text ?? (ts.isVariableDeclaration(node.parent) && ts.isIdentifier(node.parent.name) ? node.parent.name.text : pascalFromFile(this.rel));
    const decs = decoratorsOf(cls);
    const ext: string[] = [];
    const impl: string[] = [];
    for (const h of cls.heritageClauses ?? []) for (const t of h.types) (h.token === ts.SyntaxKind.ExtendsKeyword ? ext : impl).push(this.textOf(t.expression));
    const decNames = decs.map((d) => d.name);
    const isDefault = hasModifier(cls, ts.SyntaxKind.DefaultKeyword);
    const exp = this.isExported(cls, name) || isDefault;
    if (exp) this.out.exports.push({ name: isDefault ? 'default' : name, kind: 'class', line: this.lineOf(node) });
    if (isDefault) this.out.meta.defaultExport = name;
    const clsSym = this.addSymbol(cls, name, classKind(name, decNames, ext, impl, cls), { exported: exp, decorators: decNames, extends: ext, implements: impl });
    this.out.declaredTypes.push(name);
    for (const d of decs) this.classDecorator(d, name, cls);
    if (ext.some((e) => /^(Model|Sequelize\.Model)$/.test(e)) && this.importedLibs.size) this.recordModel(name, this.lineOf(cls), [...this.importedLibs].find((l) => /sequelize|objection|mongoose/.test(l)) ?? 'orm');
    const scope: ClassScope = { name, sym: clsSym, exported: exp, decorators: decs, routePrefix: controllerPrefix(decs, (n) => this.literalText(n), (o, k) => this.objProp(o, k)) };
    this.ctx.push(clsSym);
    for (const m of cls.members) this.classMember(m, scope);
    this.ctx.pop();
    return 'skip';
  }

  /** TypeORM entities, Bull processors and Angular component metadata. */
  private classDecorator(d: Decorator, name: string, cls: ts.ClassLikeDeclaration): void {
    if (d.name === 'Entity' || d.name === 'Table') this.recordModel(name, this.lineOf(cls), 'typeorm', d.args[0] ? this.literalText(d.args[0]) ?? undefined : undefined);
    if (d.name === 'Processor') {
      const q = this.literalText(d.args[0]);
      if (q) this.queueWorker(q, cls, name);
    }
    const a = d.args[0];
    if (d.name === 'Component' && a && ts.isObjectLiteralExpression(a)) {
      const sel = this.literalText(this.objProp(a, 'selector'));
      if (sel) this.out.meta.selector = sel;
      const tpl = this.literalText(this.objProp(a, 'templateUrl'));
      if (tpl) this.out.meta.templateUrl = tpl;
    }
  }

  private classMember(m: ts.ClassElement, scope: ClassScope): void {
    const mdecs = decoratorsOf(m);
    const fnLike = ts.isMethodDeclaration(m) || ts.isConstructorDeclaration(m) || ts.isGetAccessor(m) || ts.isSetAccessor(m);
    if (fnLike && m.body) this.methodMember(m, mdecs, scope);
    else if (ts.isPropertyDeclaration(m)) this.propertyMember(m, mdecs, scope);
  }

  private methodMember(m: ts.MethodDeclaration | ts.ConstructorDeclaration | ts.AccessorDeclaration, mdecs: Decorator[], scope: ClassScope): void {
    const mname = ts.isConstructorDeclaration(m) ? 'constructor' : this.textOf(m.name);
    const ms = this.addSymbol(m, mname, 'method', { parent: scope.name, exported: scope.exported, fn: m, decorators: mdecs.map((d) => d.name) });
    if (ts.isConstructorDeclaration(m)) this.constructorInjection(m, scope);
    for (const d of mdecs) this.methodDecorator(d, mdecs, m, mname, ms, scope);
    this.within(ms, m.body!);
  }

  /** Typed constructor parameters are injected dependencies; `@InjectRepository(Model)` is a model use. */
  private constructorInjection(m: ts.ConstructorDeclaration, scope: ClassScope): void {
    const inj = m.parameters.map((p) => (p.type ? this.textOf(p.type) : undefined)).filter((t): t is string => !!t && /^[A-Z]/.test(t));
    if (inj.length) scope.sym.injects = inj.map((t) => t.replace(/<.*$/, ''));
    for (const p of m.parameters) for (const pd of decoratorsOf(p)) if (pd.name === 'InjectRepository' && pd.args[0]) this.modelUse(this.textOf(pd.args[0]), 'inject', p, scope.name);
  }

  /** NestJS route verbs, scheduled jobs and event/queue listeners declared on a method. */
  private methodDecorator(d: Decorator, mdecs: Decorator[], m: ts.ClassElement, mname: string, ms: SymbolInfo, scope: ClassScope): void {
    const verb = d.name.toLowerCase();
    if (scope.routePrefix !== null && NEST_VERBS.has(verb)) {
      const sub = d.args[0] ? this.literalText(d.args[0]) ?? '' : '';
      const argsOf = (decs: Decorator[], names: string[]) => decs.filter((x) => names.includes(x.name)).flatMap((x) => [...x.args].map((a) => this.textOf(a)));
      const middleware = [...argsOf(scope.decorators, ['UseGuards']), ...argsOf(mdecs, ['UseGuards', 'UseInterceptors'])];
      this.out.routes.push({ method: verb.toUpperCase(), path: joinPath(scope.routePrefix, sub), line: this.lineOf(m), framework: 'nestjs', handler: `${scope.name}.${mname}`, symbol: ms.qname, middleware, confidence: 0.95, evidence: `@${d.name}() on ${scope.name}.${mname}` });
    }
    if (d.name === 'Cron' || d.name === 'Interval' || d.name === 'Timeout') this.out.jobs.push({ name: `${scope.name}.${mname}`, kind: d.name === 'Cron' ? 'cron' : 'interval', schedule: d.args[0] ? (this.literalText(d.args[0]) ?? this.textOf(d.args[0])) : undefined, line: this.lineOf(m), symbol: ms.qname });
    if (['OnEvent', 'EventPattern', 'MessagePattern', 'OnQueueActive', 'Process'].includes(d.name)) {
      const ev = this.literalText(d.args[0]);
      if (ev) this.event('listen', ev, d.name === 'Process' ? 'queue' : 'event', m, ms.qname);
    }
  }

  /** Arrow-function properties are methods; decorated fields are ORM columns and relations. */
  private propertyMember(m: ts.PropertyDeclaration, mdecs: Decorator[], scope: ClassScope): void {
    const pname = this.textOf(m.name);
    if (isFn(m.initializer)) {
      this.within(this.addSymbol(m, pname, 'method', { parent: scope.name, exported: scope.exported, fn: m.initializer }), m.initializer);
      return;
    }
    for (const d of mdecs) {
      const model = () => this.out.models.find((x) => x.name === scope.name);
      if (/^(OneToMany|ManyToOne|OneToOne|ManyToMany)$/.test(d.name) && d.args[0]) {
        const t = d.args[0];
        const target = ts.isArrowFunction(t) ? this.textOf(t.body) : this.textOf(t);
        model()?.relations.push({ type: d.name, target: target.replace(/[^A-Za-z0-9_]/g, '') });
      }
      if (d.name === 'Column' || d.name === 'PrimaryGeneratedColumn' || d.name === 'PrimaryColumn') model()?.fields.push(pname);
    }
    if (m.initializer) this.visit(m.initializer);
  }

  // ---------------------------------------------------------------- variables

  private visitVariableStatement(node: ts.VariableStatement): Walk {
    const exp = hasModifier(node, ts.SyntaxKind.ExportKeyword);
    const topLevel = node.parent === this.sf;
    for (const d of node.declarationList.declarations) {
      if (ts.isIdentifier(d.name)) this.variable(d, d.name.text, exp, topLevel);
      else this.destructuring(d, d.name);
    }
    return 'skip';
  }

  /** `const { a, b } = require('x')` is an import; other destructurings are just visited. */
  private destructuring(d: ts.VariableDeclaration, pattern: ts.BindingPattern): void {
    const init = d.initializer;
    if (ts.isObjectBindingPattern(pattern) && isRequireCall(init)) {
      const locals: Record<string, string> = {};
      for (const el of pattern.elements) if (ts.isIdentifier(el.name)) locals[el.name.text] = el.propertyName ? this.textOf(el.propertyName) : el.name.text;
      this.recordImport(init.arguments[0].text, 'require', locals, d);
      return;
    }
    if (init) this.visit(init);
  }

  private variable(d: ts.VariableDeclaration, name: string, exp: boolean, topLevel: boolean): void {
    const init = d.initializer;
    if (!init) return;
    if (exp) this.out.exports.push({ name, kind: 'const', line: this.lineOf(d) });
    if (isRequireCall(init)) { this.recordImport(init.arguments[0].text, 'require', { [name]: '*' }, d); return; }
    let fnNode: FnNode | undefined;
    if (isFn(init)) fnNode = init;
    else if (ts.isCallExpression(init)) {
      const r = this.callInitializer(d, name, init, exp);
      if (r === 'done') return;
      fnNode = r;
    } else if (ts.isNewExpression(init)) this.queueVariable(name, init);
    else if (ts.isObjectLiteralExpression(init) && topLevel && this.objectService(d, name, init, exp)) return;
    if (fnNode) {
      const nestedIn = topLevel ? undefined : this.curName();
      // a function wrapped in memo()/forwardRef()/observer() keeps its component-ness from the name
      const kind = nestedIn ? 'function' : fnNode !== init && /^[A-Z]/.test(name) ? 'component' : this.kindOfFunction(name, fnNode);
      this.within(this.addSymbol(d, name, kind, { exported: !nestedIn && (exp || this.exported.has(name)), fn: fnNode, parent: nestedIn }), fnNode);
      return;
    }
    if (topLevel && (exp || this.exported.has(name))) this.addSymbol(d, name, /^[A-Z0-9_]+$/.test(name) ? 'constant' : 'variable', { exported: true });
    this.visit(init);
  }

  /**
   * `const X = call(...)`: lazy components (→ dynamic import), wrapped components (→ the wrapped function),
   * stores, ORM model definitions and routers. Returns 'done' when the declaration is fully handled.
   */
  private callInitializer(d: ts.VariableDeclaration, name: string, init: ts.CallExpression, exp: boolean): FnNode | undefined | 'done' {
    const cal = calleeText(init.expression);
    if (/^(React\.)?(lazy)$/.test(cal) || /^(loadable|dynamic)$/.test(cal)) {
      const ref = this.componentRef(init.arguments[0]);
      if (ref?.specifier) { this.recordImport(ref.specifier, 'dynamic', { [name]: 'default' }, d); return 'done'; }
    }
    // memo(() => ...), forwardRef((p, ref) => ...), observer(...), defineComponent(...)
    const first = init.arguments.find(isFn);
    const wrapped = first && /^(React\.)?(memo|forwardRef)$|^(observer|connect|withRouter|withStyles|defineComponent|createComponent|component\$)$/.test(cal) ? first : undefined;
    if (/^(createSlice|configureStore|create|defineStore|createStore|atom|createContext)$/.test(cal) || /^(zustand\.create)$/.test(cal)) {
      this.within(this.addSymbol(d, name, cal === 'createContext' ? 'variable' : 'store', { exported: exp || this.exported.has(name) }), init);
      return 'done';
    }
    const first0 = init.arguments[0];
    if (/^(mongoose\.)?model$/.test(cal) && first0) {
      const mname = this.literalText(first0);
      if (mname) this.recordModel(mname, this.lineOf(d), 'mongoose');
    }
    if (/^(sequelize|db)\.define$/.test(cal) && first0) {
      const mname = this.literalText(first0);
      if (mname) this.recordModel(mname, this.lineOf(d), 'sequelize');
    }
    if (/^(pgTable|mysqlTable|sqliteTable)$/.test(cal)) this.recordModel(name, this.lineOf(d), 'drizzle', this.literalText(first0) ?? undefined);
    if (cal === 'Router' || cal === 'express.Router' || cal === 'APIRouter') this.out.meta.isRouter = true;
    return wrapped;
  }

  /** `const q = new Queue('emails')` names a queue for later `q.add()` / `q.process()`. */
  private queueVariable(name: string, init: ts.NewExpression): void {
    if (!/^(Queue|Bull)$/.test(calleeText(init.expression)) || !init.arguments?.[0]) return;
    const q = this.literalText(init.arguments[0]);
    if (q) this.queueVars.set(name, q);
  }

  /** Object-literal service: `export const userService = { async list() {...} }`. Returns false if it has no functions. */
  private objectService(d: ts.VariableDeclaration, name: string, init: ts.ObjectLiteralExpression, exp: boolean): boolean {
    const fnOf = (p: ts.ObjectLiteralElementLike): ts.SignatureDeclarationBase | undefined => (ts.isMethodDeclaration(p) ? p : ts.isPropertyAssignment(p) && isFn(p.initializer) ? p.initializer : undefined);
    if (!init.properties.some((p) => fnOf(p))) return false;
    const kind: SymbolKind = /service$/i.test(name) ? 'service' : /(repo|repository)$/i.test(name) ? 'repository' : /api$/i.test(name) ? 'service' : 'variable';
    const objSym = this.addSymbol(d, name, kind, { exported: exp || this.exported.has(name) });
    for (const p of init.properties) {
      const f = fnOf(p);
      if (f) this.within(this.addSymbol(p, p.name!.getText(this.sf), 'method', { parent: name, exported: objSym.exported, fn: f }), f);
    }
    return true;
  }

  // ===================================================================== expressions

  private visitNew(node: ts.NewExpression): Walk {
    const cal = calleeText(node.expression);
    if (cal) (this.cur()?.calls ?? this.fileCalls).push(`new ${cal}`);
    const arg0 = node.arguments?.[0];
    if (/^(CronJob|cron\.CronJob)$/.test(cal) && arg0) this.out.jobs.push({ name: `cron@${this.lineOf(node)}`, kind: 'cron', schedule: this.literalText(arg0) ?? undefined, line: this.lineOf(node), symbol: this.curName() });
    if (cal === 'Worker' && arg0 && this.importedLibs.has('bullmq')) {
      const q = this.literalText(arg0);
      if (q) this.queueWorker(q, node);
    }
    if (/^[A-Z]/.test(cal.split('.').pop() ?? '')) this.recordInstance(node, cal);
    if (cal === 'Queue' && arg0) {
      const q = this.literalText(arg0);
      if (q && ts.isVariableDeclaration(node.parent) && ts.isIdentifier(node.parent.name)) this.queueVars.set(node.parent.name.text, q);
    }
    return 'descend';
  }

  /** Remembers which class a variable or field holds (`const s = new S()`, `this.s = new S()`), for method resolution. */
  private recordInstance(node: ts.NewExpression, cal: string): void {
    const par = node.parent;
    const inst = (this.out.meta.instances ??= {}) as Record<string, string>;
    let anc: ts.Node | undefined = node.parent;
    while (anc && !ts.isClassLike(anc)) anc = anc.parent;
    const owner = anc && (anc as ts.ClassLikeDeclaration).name?.text;
    if (ts.isVariableDeclaration(par) && ts.isIdentifier(par.name)) inst[par.name.text] = cal;
    else if (ts.isPropertyDeclaration(par) && owner) inst[`${owner}.${this.textOf(par.name)}`] = cal;
    else if (ts.isBinaryExpression(par) && par.operatorToken.kind === ts.SyntaxKind.EqualsToken && /^this\.\w+$/.test(this.textOf(par.left)) && owner) inst[`${owner}.${this.textOf(par.left).slice(5)}`] = cal;
  }

  /** `location.href = …`, `module.exports = …`, `exports.x = …`. */
  private visitAssignment(node: ts.BinaryExpression): Walk {
    if (node.operatorToken.kind !== ts.SyntaxKind.EqualsToken) return 'descend';
    const left = this.textOf(node.left);
    if (/^(window\.)?location(\.href)?$/.test(left)) this.recordNav(node.right, 'location', node);
    if (left === 'module.exports' && this.moduleExports(node)) return 'skip';
    const em = left.match(/^(?:module\.)?exports\.([A-Za-z_$][\w$]*)$/);
    if (!em) return 'descend';
    this.out.exports.push({ name: em[1], kind: 'commonjs', line: this.lineOf(node) });
    if (isFn(node.right)) {
      this.within(this.addSymbol(node.right, em[1], this.kindOfFunction(em[1], node.right), { exported: true, fn: node.right }), node.right);
      return 'skip';
    }
    this.exported.add(em[1]);
    return 'descend';
  }

  /** Returns true when the exported value was a function, which is then fully walked. */
  private moduleExports(node: ts.BinaryExpression): boolean {
    const right = node.right;
    this.out.exports.push({ name: 'default', kind: 'commonjs', line: this.lineOf(node) });
    if (ts.isCallExpression(right) && /^(mongoose\.)?model$/.test(calleeText(right.expression)) && right.arguments[0]) {
      const mname = this.literalText(right.arguments[0]);
      if (mname) { this.recordModel(mname, this.lineOf(node), 'mongoose'); this.out.meta.defaultExport = mname; }
    }
    if (ts.isIdentifier(right)) { this.exported.add(right.text); this.out.meta.defaultExport = right.text; }
    if (ts.isObjectLiteralExpression(right)) {
      for (const p of right.properties) if (p.name) { this.exported.add(this.textOf(p.name)); this.out.exports.push({ name: this.textOf(p.name), kind: 'commonjs', line: this.lineOf(p) }); }
    }
    if (!isFn(right)) return false;
    const nm = pascalFromFile(this.rel);
    this.within(this.addSymbol(right, nm, this.kindOfFunction(nm, right), { exported: true, fn: right }), right);
    return true;
  }

  /** Route config objects: `{ path: '/x', component: X }` / `{ path: '/x', element: <X/> }`. */
  private visitObjectLiteral(node: ts.ObjectLiteralExpression): Walk {
    const p = this.objProp(node, 'path');
    const pathText = p ? this.literalText(p) : null;
    if (pathText === null) return 'descend';
    const path = pathText.startsWith('/') ? pathText : '/' + pathText;
    const compExpr = ROUTE_CONFIG_COMPONENT_KEYS.reduce<ts.Expression | undefined>((found, k) => found ?? this.objProp(node, k), undefined);
    const ref = this.componentRef(compExpr);
    if (ref) this.out.pageRoutes.push({ path, component: ref.component, specifier: ref.specifier, line: this.lineOf(node), framework: 'route-config' });
    else if (this.objProp(node, 'children') && pathText) this.out.pageRoutes.push({ path, component: '', line: this.lineOf(node), framework: 'route-config' });
    return 'descend';
  }

  // ===================================================================== calls

  private handleCall(node: ts.CallExpression): void {
    const cal = calleeText(node.expression);
    if (cal) (this.cur()?.calls ?? this.fileCalls).push(cal);
    if (this.importCall(node, cal)) return;
    if (ts.isPropertyAccessExpression(node.expression) && this.memberCall(node, node.expression)) return;
    if (FETCH_FUNCS.test(cal) && node.arguments[0]) { this.fetchCall(node, cal); return; }
    if (NAV_FUNCS.test(cal) || /\.(navigate)$/.test(cal) && /router/i.test(cal)) this.recordNav(node.arguments[0], cal, node);
  }

  /** `import('x')` and bare `require('x')` (not assigned to a variable). */
  private importCall(node: ts.CallExpression, cal: string): boolean {
    const arg = node.arguments[0];
    if (node.expression.kind === ts.SyntaxKind.ImportKeyword && arg) {
      const spec = this.literalText(arg);
      if (spec) this.recordImport(spec, 'dynamic', {}, node);
      return true;
    }
    if (cal === 'require' && arg && ts.isStringLiteralLike(arg) && !ts.isVariableDeclaration(node.parent)) {
      this.recordImport(arg.text, 'require', {}, node);
      return true;
    }
    return false;
  }

  /** `recv.method(...)` calls. Returns true when the call was a route, client request or mount. */
  private memberCall(node: ts.CallExpression, callee: ts.PropertyAccessExpression): boolean {
    const method = callee.name.text;
    const recvNode = callee.expression;
    const recv = calleeText(recvNode);
    const lower = method.toLowerCase();
    if (HTTP_METHODS.has(lower) && this.routeChain(node, lower, recvNode)) return true;
    if (HTTP_METHODS.has(lower) && node.arguments.length >= 1 && this.verbCall(node, lower, recv)) return true;
    if (lower === 'use' && node.arguments.length >= 1) { this.useCall(node, recv); return true; }
    this.fastifyCalls(node, method, recv);
    this.dataAccess(node, method, recvNode, recv);
    this.eventCalls(node, method, recv);
    this.jobCalls(node, method, recv);
    return false;
  }

  /** `router.route('/x').get(h)` */
  private routeChain(node: ts.CallExpression, verb: string, recvNode: ts.Expression): boolean {
    if (!ts.isCallExpression(recvNode) || !ts.isPropertyAccessExpression(recvNode.expression) || recvNode.expression.name.text !== 'route') return false;
    const p = this.literalText(recvNode.arguments[0]);
    if (p !== null) this.addRoute(verb, p, [...node.arguments], calleeText(recvNode.expression.expression), node);
    return true;
  }

  /** `app.get('/x', handler)` is a route; `api.get('/x')` / `http.get('https://…')` is a client request. */
  private verbCall(node: ts.CallExpression, verb: string, recv: string): boolean {
    const [target, ...rest] = node.arguments;
    const p = this.literalText(target);
    if (p === null) return false;
    const side = this.sideOf(recv);
    if (side === 'server' && isHandlerLike(rest[rest.length - 1]) && (p.startsWith('/') || p === '*' || p === '')) {
      this.addRoute(verb, p, rest, recv, node);
      return true;
    }
    const isRequest = side === 'client' || /^https?:\/\//.test(p) || side === 'unknown' && p.startsWith('/');
    if (!isRequest || rest.some(isFn)) return false;
    this.recordHttp(target, verb === 'del' ? 'DELETE' : verb, recv, node);
    return true;
  }

  /** Whether `recv.get(...)` serves or sends requests, going by the receiver's name and the file's imports. */
  private sideOf(recv: string): 'client' | 'server' | 'unknown' {
    const name = recv.split('.').pop() ?? '';
    if (HTTP_CLIENT_RECV.test(name)) return 'client';
    return ROUTER_RECV.test(name) || [...this.importedLibs].some((l) => SERVER_LIBS.test(l)) ? 'server' : 'unknown';
  }

  /** `app.use('/prefix', router)` mounts; `app.use(mw)` on a router is global middleware. */
  private useCall(node: ts.CallExpression, recv: string): void {
    const args = node.arguments;
    const p = this.literalText(args[0]);
    const others = p !== null ? args.slice(1) : args;
    const targets = others.map((a) => this.textOf(a).replace(/\s+/g, ' ').slice(0, 80));
    if (p !== null && others.length) {
      this.out.mounts.push({ prefix: p, target: targets[targets.length - 1], router: recv, line: this.lineOf(node), framework: 'express', middleware: targets.slice(0, -1) });
    } else if (p === null && ROUTER_RECV.test(recv.split('.').pop() ?? '')) {
      this.out.mounts.push({ prefix: '', target: targets[targets.length - 1] ?? '', router: recv, line: this.lineOf(node), framework: 'express', middleware: targets.slice(0, -1) });
      const gm = (this.out.meta.globalMiddleware as string[] | undefined) ?? [];
      gm.push(...targets);
      this.out.meta.globalMiddleware = gm;
    }
  }

  /** `fastify.register(plugin, { prefix })` and `fastify.route({ method, url, handler })`. */
  private fastifyCalls(node: ts.CallExpression, method: string, recv: string): void {
    const [a0, a1] = node.arguments;
    if (method === 'register' && a1 && ts.isObjectLiteralExpression(a1)) {
      const pre = this.literalText(this.objProp(a1, 'prefix'));
      if (pre !== null) this.out.mounts.push({ prefix: pre, target: this.textOf(a0).slice(0, 80), router: recv, line: this.lineOf(node), framework: 'fastify' });
    }
    if (method !== 'route' || !a0 || !ts.isObjectLiteralExpression(a0)) return;
    const url = this.literalText(this.objProp(a0, 'url') ?? this.objProp(a0, 'path'));
    if (url === null) return;
    const m = this.objProp(a0, 'method');
    const h = this.objProp(a0, 'handler');
    const methods = !m ? ['GET'] : ts.isArrayLiteralExpression(m) ? m.elements.map((e) => this.literalText(e) ?? 'GET') : [this.literalText(m) ?? 'GET'];
    for (const mm of methods) this.addRoute(mm.toLowerCase(), url, h ? [h] : [], recv, node);
  }

  /** Prisma delegates, static ORM calls, repositories, Drizzle query builders and Sequelize associations. */
  private dataAccess(node: ts.CallExpression, method: string, recvNode: ts.Expression, recv: string): void {
    const a0 = node.arguments[0];
    if (PRISMA_OPS.has(method) && ts.isPropertyAccessExpression(recvNode)) {
      const base = calleeText(recvNode.expression).split('.').pop() ?? '';
      if (/^(prisma|db|client|tx|prismaClient)$/i.test(base)) this.modelUse(recvNode.name.text, method, node);
    }
    const recvLast = recv.split('.').pop() ?? '';
    if (ORM_OPS.has(method) && /^[A-Z][A-Za-z0-9]+$/.test(recvLast) && !NOT_MODELS.has(recvLast)) this.modelUse(recvLast, method, node);
    if (!a0 || !ts.isIdentifier(a0)) return;
    if (/^(getRepository|getCustomRepository|getModel)$/.test(method)) this.modelUse(a0.text, method, node);
    if (/^(from|insert|update|delete)$/.test(method) && /^(db|tx)$|\)$/.test(recv.split('.')[0] ?? '')) this.modelUse(a0.text, method, node);
    if (/^(hasMany|hasOne|belongsTo|belongsToMany)$/.test(method)) {
      const m = this.out.models.find((x) => x.name === recvLast);
      if (m) m.relations.push({ type: method, target: a0.text });
      else this.out.meta.pendingRelations = [...((this.out.meta.pendingRelations as unknown[]) ?? []), { from: recvLast, type: method, target: a0.text }];
    }
  }

  /** Event emitters/listeners, named queues, Kafka topics and AMQP queues. */
  private eventCalls(node: ts.CallExpression, method: string, recv: string): void {
    this.emitterCalls(node, method, recv);
    this.namedQueueCalls(node, method, recv.split('.').pop() ?? '');
    this.topicCalls(node, method);
    this.amqpCalls(node, method);
  }

  private emitterCalls(node: ts.CallExpression, method: string, recv: string): void {
    const a0 = node.arguments[0];
    const emits = EMIT_METHODS.has(method);
    if (!a0 || !(emits || (LISTEN_METHODS.has(method) && node.arguments.length >= 2))) return;
    const ev = this.literalText(a0);
    if (!ev) {
      if (emits && ts.isNewExpression(a0)) this.event('emit', calleeText(a0.expression), 'event', node);
    } else if (!DOM_RECV.test(recv) && (emits || !NOISE_EVENTS.test(ev))) this.event(emits ? 'emit' : 'listen', ev, 'event', node);
  }

  /** `queue.add(…)` and `queue.process(…)` on a variable that holds a Bull queue. */
  private namedQueueCalls(node: ts.CallExpression, method: string, variable: string): void {
    const queue = this.queueVars.get(variable);
    if (queue === undefined) return;
    if (method === 'add') this.event('emit', queue, 'queue', node);
    if (method === 'process') this.queueWorker(queue, node);
  }

  /** Kafka: `producer.send({ topic })` and `consumer.subscribe({ topics: [] })`. */
  private topicCalls(node: ts.CallExpression, method: string): void {
    const a0 = node.arguments[0];
    if ((method !== 'send' && method !== 'subscribe') || !a0 || !ts.isObjectLiteralExpression(a0)) return;
    const t = this.objProp(a0, 'topic') ?? this.objProp(a0, 'topics');
    const topics = t && ts.isArrayLiteralExpression(t) ? t.elements.map((e) => this.literalText(e)) : [this.literalText(t)];
    for (const topic of topics) if (topic) this.event(method === 'send' ? 'emit' : 'listen', topic, 'topic', node);
  }

  private amqpCalls(node: ts.CallExpression, method: string): void {
    if ((method !== 'sendToQueue' && method !== 'consume') || !node.arguments[0]) return;
    const queue = this.literalText(node.arguments[0]);
    if (queue) this.event(method === 'consume' ? 'listen' : 'emit', queue, 'queue', node);
  }

  /** node-cron, node-schedule and Agenda jobs. */
  private jobCalls(node: ts.CallExpression, method: string, recv: string): void {
    const args = node.arguments;
    if (!args[0]) return;
    const line = this.lineOf(node);
    const symbol = this.curName();
    if (method === 'schedule' && /cron/i.test(recv)) this.out.jobs.push({ name: `cron@${line}`, kind: 'cron', schedule: this.literalText(args[0]) ?? undefined, line, symbol });
    if (method === 'scheduleJob') this.out.jobs.push({ name: this.literalText(args[0]) ?? `job@${line}`, kind: 'cron', schedule: this.literalText(args[args.length > 2 ? 1 : 0]) ?? undefined, line, symbol });
    if (/^agenda$/i.test(recv.split('.').pop() ?? '') && (method === 'define' || method === 'every')) {
      const every = method === 'every';
      this.out.jobs.push({ name: this.literalText(args[every ? 1 : 0]) ?? `job@${line}`, kind: every ? 'cron' : 'task', schedule: every ? this.literalText(args[0]) ?? undefined : undefined, line, symbol });
    }
  }

  /** fetch / axios(url | config) / $fetch / useFetch / useSWR */
  private fetchCall(node: ts.CallExpression, cal: string): void {
    const [a0, opts] = node.arguments;
    if (cal === 'axios' && ts.isObjectLiteralExpression(a0)) {
      this.recordHttp(this.objProp(a0, 'url'), this.literalText(this.objProp(a0, 'method')) ?? 'GET', cal, node);
      return;
    }
    const method = opts && ts.isObjectLiteralExpression(opts) ? this.literalText(this.objProp(opts, 'method')) ?? 'GET' : 'GET';
    this.recordHttp(a0, method, cal, node);
  }

  /** `require('./auth').check` given to a route uses `check` as if it had been imported by name, unless that name is taken. */
  private inlineRequire(h: ts.Expression): void {
    if (!ts.isPropertyAccessExpression(h) || !ts.isCallExpression(h.expression) || calleeText(h.expression.expression) !== 'require') return;
    const spec = this.literalText(h.expression.arguments[0]), name = h.name.text;
    if (spec && !this.out.imports.some((i) => name in i.locals)) this.recordImport(spec, 'require', { [name]: name }, h);
  }

  private handlerName(h: ts.Expression): string {
    this.inlineRequire(h);
    const named = (e: ts.Expression) => calleeText(e).replace(/^require\(\)\./, ''); // require('./x').check is check
    if (ts.isIdentifier(h) || ts.isPropertyAccessExpression(h)) return named(h) || this.textOf(h);
    if (ts.isCallExpression(h)) {
      // asyncHandler(fn) / catchAsync(fn) wrap the real handler
      const inner = h.arguments.find((a) => ts.isIdentifier(a) || ts.isPropertyAccessExpression(a));
      const c = named(h.expression), start = chainStart(h), about = start === h || calleeText(start.expression) === 'require' ? null : this.literalText(start.arguments[0]);
      if (about) return `${calleeText(start.expression)}(${JSON.stringify(about)})`;
      return inner && /handler|async|catch|wrap/i.test(c) ? this.textOf(inner) : `${c}()`;
    }
    return '<inline>';
  }

  private addRoute(method: string, p: string, given: ts.Expression[], recv: string, node: ts.Node): void {
    const handlers = flatHandlers(given);
    const names = handlers.map((h) => this.handlerName(h));
    const verb = method === 'del' ? 'DELETE' : method.toUpperCase();
    const route = {
      method: verb, path: p || '/', line: this.lineOf(node), framework: [...this.importedLibs].find((l) => /^(express|fastify|koa-router|@koa\/router|hono|restify)$/.test(l)) ?? 'express-like',
      handler: names[names.length - 1], middleware: names.slice(0, -1).filter((n) => n && n !== '<inline>'),
      router: recv, confidence: 0.9, evidence: `${recv}.${method}('${p}')`, symbol: undefined as string | undefined,
    };
    const last = handlers[handlers.length - 1];
    if (isFn(last)) {
      // inline handler: create a synthetic handler symbol so flows can attach to it
      const sname = `${verb} ${p || '/'}`;
      const sym = this.addSymbol(last, sname, 'route', { fn: last, parent: undefined });
      sym.qname = `route:${sname}@${route.line}`;
      route.symbol = sym.qname;
      route.handler = sym.qname;
      this.within(sym, last);
      for (const h of handlers.slice(0, -1)) this.visit(h);
      this.skipChildren.add(node);
    }
    this.out.routes.push(route);
  }

  // ===================================================================== JSX

  private handleJsx(node: ts.JsxSelfClosingElement | ts.JsxOpeningElement): void {
    const tag = this.textOf(node.tagName);
    if (/^[A-Z]/.test(tag) || tag.includes('.')) (this.cur()?.renders ?? []).push(tag);
    const attrs = new Map<string, ts.JsxAttribute>();
    for (const a of node.attributes.properties) if (ts.isJsxAttribute(a)) attrs.set(this.textOf(a.name), a);
    const attr = (n: string): ts.Expression | undefined => {
      const init = attrs.get(n)?.initializer;
      if (init && ts.isStringLiteral(init)) return init;
      return init && ts.isJsxExpression(init) ? init.expression : undefined;
    };
    if (/^(Link|NavLink|a|NuxtLink|RouterLink|Redirect|Navigate|router-link)$/.test(tag)) {
      const t = attr('href') ?? attr('to');
      if (t) this.recordNav(t, tag, node);
    }
    if (tag === 'Route') {
      const p = this.literalText(attr('path'));
      const ref = this.componentRef(attr('element') ?? attr('component') ?? attr('Component'));
      if (p !== null && ref) this.out.pageRoutes.push({ path: p.startsWith('/') ? p : '/' + p, component: ref.component, specifier: ref.specifier, line: this.lineOf(node), framework: 'react-router' });
    }
    if (tag === 'form') {
      const act = this.literalText(attr('action'));
      if (act && act.startsWith('/')) this.recordHttp(attr('action'), this.literalText(attr('method')) ?? 'POST', 'form', node);
    }
  }

  // ===================================================================== after the walk

  private finish(): void {
    const out = this.out;
    // pending sequelize relations declared before the model was seen
    for (const pr of (out.meta.pendingRelations as { from: string; type: string; target: string }[] | undefined) ?? []) {
      out.models.find((x) => x.name === pr.from)?.relations.push({ type: pr.type, target: pr.target });
    }
    delete out.meta.pendingRelations;
    // mongoose refs: { ref: 'Post' }
    if (out.models.some((m) => m.orm === 'mongoose')) {
      for (const m of this.text.matchAll(/\bref\s*:\s*['"]([A-Za-z0-9_]+)['"]/g)) out.models[0].relations.push({ type: 'ref', target: m[1] });
    }
    if (this.fileCalls.length) out.meta.topLevelCalls = [...new Set(this.fileCalls)].slice(0, 100);
    // mark exported symbols declared via `export { a }` later in the file
    for (const s of out.symbols) if (!s.exported && this.exported.has(s.name) && !s.parent) s.exported = true;
    this.securityMarkers();
    out.meta.libs = [...this.importedLibs].slice(0, 60);
    if (out.isTest) this.namedPaths();
  }

  private namedPaths(): void {
    const { scripts, folders, names } = namedPathsIn(this.sf);
    if (scripts.length) this.out.scriptPaths = scripts;
    if (folders.length && names.length) this.out.scriptFolders = { folders, names };
  }

  private securityMarkers(): void {
    const out = this.out;
    const li = new LineIndex(this.text);
    // match against code only: comments, regex literals and long string contents are blanked so that
    // documentation, messages and pattern definitions never trigger rules (short literals like 'md5' or '*' stay)
    const codeOnly = maskLiterals(this.sf, this.text);
    for (const m of scanPatterns(codeOnly, li, TS_SECURITY)) out.security.push({ ...m, line: m.line + this.lineOffset });
    if (this.importedLibs.has('child_process') || this.importedLibs.has('node:child_process')) {
      for (const m of scanPatterns(codeOnly, li, [{ re: /\b(exec|execSync|spawn|spawnSync|execFile|execFileSync)\s*\(/, rule: 'command-execution', message: 'Spawns OS processes (validate any user-controlled arguments)', severity: 'medium', category: 'exec' }])) out.security.push({ ...m, line: m.line + this.lineOffset });
    }
    const authLibs = [...this.importedLibs].filter((l) => AUTH_LIBS.test(l));
    if (authLibs.length) {
      out.flags.push('auth');
      out.security.push({ rule: 'auth-sensitive-area', line: 1 + this.lineOffset, severity: 'info', category: 'auth', message: `Authentication / cryptography code (${authLibs.slice(0, 3).join(', ')})` });
    }
  }
}

interface ClassScope {
  name: string;
  sym: SymbolInfo;
  exported: boolean;
  decorators: Decorator[];
  /** `@Controller('prefix')` path, or null when the class is not a NestJS controller */
  routePrefix: string | null;
}

/** Path of the last `@Controller(...)` decorator ('' when it has no path), or null if there is none. */
function controllerPrefix(decs: Decorator[], literal: (n: ts.Node | undefined) => string | null, prop: (o: ts.ObjectLiteralExpression, k: string) => ts.Expression | undefined): string | null {
  let prefix: string | null = null;
  for (const d of decs) {
    if (d.name !== 'Controller') continue;
    const a = d.args[0];
    prefix = a ? (literal(a) ?? (ts.isObjectLiteralExpression(a) ? literal(prop(a, 'path')) : '') ?? '') : '';
  }
  return prefix;
}

export function joinPath(a: string, b: string): string {
  const s = `/${a ?? ''}/${b ?? ''}`.replace(/\/+/g, '/');
  return s.length > 1 ? s.replace(/\/$/, '') : s;
}

/** Vue / Svelte single-file components: parse <script> blocks + scan the template. */
export function parseSfc(text: string, rel: string, out: ParsedFile): void {
  const scripts = [...text.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi)];
  const compName = pascalFromFile(rel);
  for (const m of scripts) {
    const attrs = m[1];
    const body = m[2];
    const offset = text.slice(0, m.index! + m[0].indexOf('>') + 1).split('\n').length - 1;
    const isTs = /lang\s*=\s*["']ts/.test(attrs);
    parseJsLike(body, rel + (isTs ? '.ts' : '.js'), out, offset, isTs ? ts.ScriptKind.TS : ts.ScriptKind.JS);
  }
  const tplMatch = /\.vue$/.test(rel) ? text.match(/<template\b[^>]*>([\s\S]*)<\/template>/i) : [null, text.replace(/<script\b[\s\S]*?<\/script>|<style\b[\s\S]*?<\/style>/gi, '')];
  const tpl = tplMatch?.[1] ?? '';
  const tplOffset = tplMatch && /\.vue$/.test(rel) ? text.slice(0, text.indexOf(tpl)).split('\n').length - 1 : 0;
  const renders = new Set<string>();
  const imported = new Set(out.imports.flatMap((i) => Object.keys(i.locals)));
  const li = new LineIndex(tpl);
  for (const t of tpl.matchAll(/<([A-Z][A-Za-z0-9.]*|[a-z][a-z0-9]*(?:-[a-z0-9]+)+)\b/g)) {
    const raw = t[1];
    const pascal = raw.includes('-') ? raw.replace(/(^|-)([a-z0-9])/g, (_, __, c: string) => c.toUpperCase()) : raw;
    if (imported.has(pascal) || /^[A-Z]/.test(raw) || /^(nuxt-link|router-link|router-view)$/.test(raw)) renders.add(pascal);
  }
  for (const nav of tpl.matchAll(/<(?:router-link|RouterLink|NuxtLink|nuxt-link|a)\b[^>]*?\s(?:to|href)\s*=\s*["'](\/[^"'?#]*)["']/g)) {
    out.navigations.push({ to: nav[1], line: li.line(nav.index!) + tplOffset, kind: 'template-link', symbol: compName });
  }
  for (const f of tpl.matchAll(/<form\b[^>]*action\s*=\s*["'](\/[^"']*)["'][^>]*/g)) {
    out.httpCalls.push({ method: (f[0].match(/method\s*=\s*["'](\w+)/)?.[1] ?? 'POST').toUpperCase(), url: f[1], line: li.line(f.index!) + tplOffset, client: 'form', symbol: compName, dynamic: false });
  }
  const loc = text.split('\n').length;
  const existing = out.symbols.find((s) => s.name === compName);
  const comp: SymbolInfo = existing ?? {
    name: compName, qname: compName, kind: 'component', line: 1, endLine: loc, signature: `<${compName} />`, exported: true,
    complexity: 1, cognitive: 0, loc, params: 0, calls: [], renders: [], decorators: [],
  };
  comp.kind = 'component';
  comp.renders.push(...[...renders].filter((r) => r !== compName && !/^(RouterView|RouterLink|NuxtLink|Transition|KeepAlive|Teleport|Suspense|Component|Slot|NuxtPage|NuxtLayout)$/.test(r)));
  // functions declared in <script setup> become children; component "calls" everything top-level
  const topCalls = (out.meta.topLevelCalls as string[] | undefined) ?? [];
  comp.calls.push(...topCalls, ...out.symbols.filter((s) => s !== comp && !s.parent).map((s) => s.name));
  comp.complexity = Math.max(1, out.symbols.reduce((a, s) => a + (s === comp ? 0 : s.complexity), 1));
  if (!existing) out.symbols.unshift(comp);
  out.exports.push({ name: 'default', kind: 'component', line: 1 });
  out.meta.defaultExport = compName;
  if (/v-html\s*=/.test(tpl) || /\{@html\s/.test(tpl)) out.security.push({ rule: 'raw-html-template', line: 1, message: 'Template renders raw HTML (v-html / {@html})', severity: 'medium', category: 'xss' });
}
