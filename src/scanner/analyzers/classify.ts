import type { ParsedFile, RouteDecl } from '../ir.js';
import type { ProjectInfo } from '../discovery/project.js';

export type Role =
  | 'page' | 'layout' | 'component' | 'hook' | 'store' | 'style' | 'view' | 'api-route' | 'controller' | 'middleware'
  | 'service' | 'repository' | 'model' | 'schema' | 'migration' | 'job' | 'util' | 'types' | 'config' | 'infra'
  | 'test' | 'entry' | 'module';
export type Side = 'client' | 'server' | 'shared' | 'infra';

export interface FileClass {
  role: Role;
  side: Side;
  domain: string;
  tags: string[];
  evidence: string[];
  workspace: string;
  pagePath?: string;
  isEntry: boolean;
  confidence: number;
}

export const DOMAINS: Record<string, { color: string; layer: number; icon: string; description: string }> = {
  Frontend: { color: '#38bdf8', layer: 1, icon: '◐', description: 'Pages, layouts, routing, client state and styles' },
  Components: { color: '#a78bfa', layer: 1, icon: '❖', description: 'Reusable UI components' },
  API: { color: '#22d3ee', layer: 2, icon: '⇄', description: 'HTTP routes, controllers and endpoint handlers' },
  Middleware: { color: '#f472b6', layer: 2, icon: '⛨', description: 'Request middleware, guards and interceptors' },
  Authentication: { color: '#fb7185', layer: 2, icon: '⚿', description: 'Login, sessions, tokens and access control' },
  Backend: { color: '#60a5fa', layer: 3, icon: '⚙', description: 'Server bootstrap and backend modules' },
  Services: { color: '#34d399', layer: 3, icon: '◆', description: 'Business logic services' },
  'Background Jobs': { color: '#fbbf24', layer: 3, icon: '⏱', description: 'Workers, queues, scheduled jobs and listeners' },
  Integrations: { color: '#f59e0b', layer: 3, icon: '⇶', description: 'External APIs, SDKs and webhooks' },
  Database: { color: '#10b981', layer: 4, icon: '⛁', description: 'Models, repositories, schemas and migrations' },
  Utilities: { color: '#94a3b8', layer: 5, icon: '✦', description: 'Shared helpers, types and libraries' },
  Configuration: { color: '#c084fc', layer: 5, icon: '⚙', description: 'Build, runtime and environment configuration' },
  Infrastructure: { color: '#fb923c', layer: 5, icon: '☁', description: 'Containers, CI/CD and deployment' },
  Testing: { color: '#4ade80', layer: 5, icon: '✓', description: 'Unit, integration and end-to-end tests' },
};

const ROLE_DOMAIN: Record<Role, string> = {
  page: 'Frontend', layout: 'Frontend', hook: 'Frontend', store: 'Frontend', style: 'Frontend', view: 'Frontend',
  component: 'Components', 'api-route': 'API', controller: 'API', middleware: 'Middleware', service: 'Services',
  repository: 'Database', model: 'Database', schema: 'Database', migration: 'Database', job: 'Background Jobs',
  util: 'Utilities', types: 'Utilities', module: 'Utilities', config: 'Configuration', infra: 'Infrastructure',
  test: 'Testing', entry: 'Backend',
};

const PATH_TOKENS: [RegExp, Role][] = [
  [/(^|\/)(components?|widgets|ui|elements)\//i, 'component'], [/(^|\/)(pages|screens|views|routes)\//i, 'page'],
  [/(^|\/)hooks?\//i, 'hook'], [/(^|\/)(services?|usecases|use-cases|domain)\//i, 'service'],
  [/(^|\/)(controllers?|handlers?|resolvers?)\//i, 'controller'], [/(^|\/)(models?|entities|entity|schemas?)\//i, 'model'],
  [/(^|\/)(repositories|repository|repos|dao|data-access)\//i, 'repository'], [/(^|\/)(middlewares?|guards?|interceptors?|policies)\//i, 'middleware'],
  [/(^|\/)(utils?|helpers?|lib|libs|common|shared|core)\//i, 'util'], [/(^|\/)(api|endpoints?|routers?)\//i, 'api-route'],
  [/(^|\/)(store|stores|redux|state|slices|atoms|providers?|contexts?)\//i, 'store'], [/(^|\/)(jobs?|workers?|queues?|tasks?|cron|listeners?|consumers?)\//i, 'job'],
  [/(^|\/)(types?|interfaces?|dtos?|typings)\//i, 'types'], [/(^|\/)(config|configs|settings)\//i, 'config'], [/(^|\/)(styles?|css|scss|theme)\//i, 'style'],
  [/(^|\/)(migrations?|migrate|seeders?|seeds?)\//i, 'migration'], [/(^|\/)layouts?\//i, 'layout'],
];

const FILE_SUFFIX: [RegExp, Role, number][] = [
  [/\.component\.(ts|js)$/, 'component', 70], [/\.service\.(ts|js)$/, 'service', 70], [/\.(guard|interceptor|middleware|pipe)\.(ts|js)$/, 'middleware', 70],
  [/\.controller\.(ts|js)$/, 'controller', 75], [/\.(entity|model|schema)\.(ts|js)$/, 'model', 70], [/\.repository\.(ts|js)$/, 'repository', 75],
  [/\.(dto|types|interface|d)\.(ts)$/, 'types', 60], [/\.module\.(ts|js)$/, 'config', 40], [/\.(resolver|gateway)\.(ts|js)$/, 'controller', 60],
  [/\.(store|slice)\.(ts|js)$/, 'store', 65], [/(^|\/)use[A-Z]\w*\.(ts|tsx|js|jsx)$/, 'hook', 50], [/\.(routes?|router)\.(ts|js)$/, 'api-route', 60],
  [/(^|\/)views\.py$/, 'controller', 60], [/(^|\/)models\.py$/, 'model', 70], [/(^|\/)urls\.py$/, 'api-route', 70], [/(^|\/)serializers?\.py$/, 'types', 50],
  [/(^|\/)tasks\.py$/, 'job', 55], [/(^|\/)(settings|config)\.py$/, 'config', 60], [/(^|\/)admin\.py$/, 'config', 40], [/(^|\/)(schemas?)\.py$/, 'types', 45],
  [/(^|\/)(crud|repository|repositories)\.py$/, 'repository', 60], [/(^|\/)(deps|dependencies)\.py$/, 'middleware', 40],
  [/(^|\/)app\/Http\/Controllers\//, 'controller', 60], [/(^|\/)app\/Models\//, 'model', 60], [/(^|\/)app\/Http\/Middleware\//, 'middleware', 70],
  [/(^|\/)app\/(Jobs|Listeners|Console)\//, 'job', 60], [/(^|\/)app\/Services\//, 'service', 60], [/(^|\/)routes\/[\w-]+\.php$/, 'api-route', 70],
  [/(^|\/)database\/(migrations|seeders|factories)\//, 'migration', 70], [/(^|\/)config\/[\w-]+\.(php|rb)$/, 'config', 60],
  [/(^|\/)app\/controllers\//, 'controller', 60], [/(^|\/)app\/models\//, 'model', 60], [/(^|\/)app\/jobs\//, 'job', 60], [/(^|\/)app\/views\//, 'view', 60],
  [/(^|\/)config\/routes\.rb$/, 'api-route', 80], [/(^|\/)db\/(migrate|schema\.rb)/, 'migration', 70], [/(^|\/)app\/(helpers|lib)\//, 'util', 40],
  [/\.(config|conf)\.(ts|js|mjs|cjs)$/, 'config', 80], [/(^|\/)(next|vite|webpack|tailwind|postcss|babel|jest|vitest|eslint|prettier|nuxt|astro|svelte)\.config\./, 'config', 90],
];

const SDK_LIBS = /^(stripe|twilio|@sendgrid\/mail|nodemailer|openai|@anthropic-ai\/sdk|@slack\/web-api|googleapis|@aws-sdk\/.+|aws-sdk|resend|firebase-admin|@google-cloud\/.+|paypal.*|braintree|plaid|mailgun.*|@octokit\/.+|algoliasearch|cloudinary|boto3|anthropic|razorpay|square)$/;
const AUTH_NAME = /(^|[\/._-])(auth|login|logout|signin|sign-in|signup|sign-up|register|registration|session|sessions|jwt|password|oauth|token|tokens|otp|mfa|2fa|identity|permissions?|rbac|acl|guard|passport)([\/._-]|[A-Z]|s?\.|$)/i;

interface FileRoute { kind: 'page' | 'layout' | 'api'; path: string }

/** The route a file stands for under the folder conventions of Next.js, SvelteKit, Nuxt and Remix. */
export function frameworkRoutePath(rel: string): FileRoute | { kind: null; path: string } {
  return nextAppRoute(rel) ?? pagesRoute(rel) ?? svelteKitRoute(rel) ?? nuxtServerRoute(rel) ?? remixRoute(rel) ?? { kind: null, path: '' };
}

const FILE_KINDS: Record<string, FileRoute['kind']> = { page: 'page', layout: 'layout', route: 'api', server: 'api' };

function nextAppRoute(rel: string): FileRoute | undefined {
  const m = rel.match(/^(?:.*\/)?(?:src\/)?app\/(.*?)(?:\/)?(page|layout|route)\.(tsx|jsx|ts|js|mdx)$/);
  if (!m || /node_modules/.test(rel)) return undefined;
  return { kind: FILE_KINDS[m[2]], path: urlPath(m[1].split('/').filter((s) => s && !isRouteGroup(s) && !s.startsWith('@'))) };
}

function pagesRoute(rel: string): FileRoute | undefined {
  const page = rel.match(/^(?:.*\/)?(?:src\/)?pages\/(.*)\.(tsx|jsx|ts|js|vue|mdx)$/)?.[1];
  if (page === undefined || /(^|\/)_(app|document|error)$/.test(page) || /(^|\/)components\//.test(page)) return undefined;
  return { kind: /^api(\/|$)/.test(page) ? 'api' : 'page', path: urlPath(withoutIndex(page).split('/')) };
}

function svelteKitRoute(rel: string): FileRoute | undefined {
  const m = rel.match(/^(?:.*\/)?src\/routes\/(.*?)\/?\+(page|layout|server)\.(svelte|ts|js)$/);
  return m ? { kind: FILE_KINDS[m[2]], path: urlPath(m[1].split('/').filter((s) => s && !isRouteGroup(s))) } : undefined;
}

function nuxtServerRoute(rel: string): FileRoute | undefined {
  const m = rel.match(/^(?:.*\/)?server\/(api|routes)\/(.*?)(?:\.(get|post|put|patch|delete))?\.(ts|js)$/);
  if (!m) return undefined;
  const segments = withoutIndex(m[2]).split('/');
  return { kind: 'api', path: urlPath(m[1] === 'api' ? ['api', ...segments] : segments) };
}

/** Remix writes the path in the file name: `users.$id.tsx` is `/users/:id`. */
function remixRoute(rel: string): FileRoute | undefined {
  const name = rel.match(/^(?:.*\/)?app\/routes\/(.*)\.(tsx|jsx)$/)?.[1];
  if (!name || name.includes('/components/')) return undefined;
  return { kind: 'page', path: trimPath('/' + name.replace(/^_index$|\._index$/, '').replace(/\./g, '/').replace(/\$(\w+)/g, ':$1').replace(/^_/, '')) };
}

const isRouteGroup = (s: string): boolean => /^\(.*\)$/.test(s);
const withoutIndex = (p: string): string => p.replace(/(^|\/)index$/, '');
const trimPath = (p: string): string => p.replace(/\/+$/, '') || '/';
const urlPath = (segments: string[]): string => trimPath('/' + segments.map(seg).join('/'));

function seg(s: string): string {
  return s.replace(/^\[\[?\.\.\.(\w+)\]\]?$/, ':$1*').replace(/^\[(\w+)\]$/, ':$1').replace(/^_(\w+)$/, ':$1');
}

/** Folder conventions that stand for routes, and the frameworks that read them. The first match names the framework of a route. */
const FILE_ROUTERS: { name: string; frameworks: string[]; matches: (path: string) => boolean }[] = [
  { name: 'nextjs-app', frameworks: ['Next.js'], matches: (p) => /(^|\/)app\//.test(p) && /(page|layout|route)\.(tsx|jsx|ts|js|mdx)$/.test(p) },
  { name: 'sveltekit', frameworks: ['SvelteKit'], matches: (p) => /(^|\/)src\/routes\//.test(p) },
  { name: 'nuxt', frameworks: ['Nuxt'], matches: (p) => /(^|\/)server\/(api|routes)\//.test(p) },
  { name: 'nextjs-pages', frameworks: ['Next.js', 'Nuxt'], matches: (p) => /(^|\/)pages\//.test(p) },
];
const SCRIPT_LANGUAGES = new Set(['typescript', 'javascript', 'vue', 'svelte']);

/** Augments parsed files with routes implied by framework file conventions (Next.js, SvelteKit, Nuxt). */
export function applyFrameworkConventions(files: ParsedFile[], project: ProjectInfo): void {
  const used = new Set(project.frameworks.map((f) => f.name));
  for (const f of files) {
    if (!SCRIPT_LANGUAGES.has(f.language)) continue;
    const { kind, path } = frameworkRoutePath(f.path);
    const routers = FILE_ROUTERS.filter((r) => r.matches(f.path));
    const applies = routers.length ? routers.every((r) => r.frameworks.some((name) => used.has(name))) : used.has('Remix');
    if (!kind || !applies) continue;
    if (kind === 'api') f.routes.push(...fileRoutes(f, path, routers[0]?.name ?? 'nextjs-pages'));
    else f.meta.frameworkPage = { kind, path };
  }
}

/** The routes of an API file: one for each exported verb, or one for its default export. */
function fileRoutes(f: ParsedFile, path: string, framework: string): RouteDecl[] {
  const route = (method: string, handler: string | undefined, evidence: string): RouteDecl => {
    const symbol = f.symbols.find((s) => s.name === handler);
    return { method, path, line: symbol?.line ?? 1, framework, handler, symbol: symbol?.qname, middleware: [], confidence: 0.95, evidence };
  };
  const verbs = f.exports.map((e) => e.name).filter((n) => /^(GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS)$/.test(n));
  if (verbs.length) return verbs.map((v) => route(v, v, `exported ${v} handler (file-system route ${f.path})`));
  const main = (f.meta.defaultExport as string | undefined) ?? f.symbols.find((s) => s.exported && (s.kind === 'function' || s.kind === 'route'))?.name;
  const nuxtVerb = f.path.match(/\.(get|post|put|patch|delete)\.(ts|js)$/)?.[1]?.toUpperCase();
  return [route(nuxtVerb ?? 'ANY', main, `default-export handler (file-system route ${f.path})`)];
}

/** Weighted votes for a file's role, with the evidence behind the stronger ones. */
class RoleVotes {
  readonly evidence: string[] = [];
  private readonly score = new Map<Role, number>();

  add(role: Role, weight: number, why: string): void {
    this.score.set(role, (this.score.get(role) ?? 0) + weight);
    if (weight >= 20) this.evidence.push(`${role}: ${why}`);
  }

  has(role: Role): boolean {
    return this.score.has(role);
  }

  /** Highest score above the noise floor; the first role voted for wins ties. */
  winner(): { role: Role; confidence: number } {
    let role: Role = 'module';
    let best = 4;
    for (const [r, s] of this.score) if (s > best) { best = s; role = r; }
    const total = [...this.score.values()].reduce((a, b) => a + b, 0) || 1;
    return { role, confidence: Math.round((best / total) * 100) / 100 };
  }
}

interface ClassifyContext {
  infraPaths: Set<string>;
  entryPaths: Set<string>;
  /** Workspace folders, deepest first. */
  workspaceDirs: string[];
  hasFrontendFramework: boolean;
}

type FrameworkPage = { kind: string; path: string };
const frameworkPage = (f: ParsedFile): FrameworkPage | undefined => f.meta.frameworkPage as FrameworkPage | undefined;
const importedLibs = (f: ParsedFile): string[] => (f.meta.libs as string[] | undefined) ?? [];

const LANGUAGE_ROLE = new Map<string, [Role, number, string]>([
  ...['json', 'yaml', 'toml', 'xml', 'other'].map((l): [string, [Role, number, string]] => [l, ['config', 60, 'configuration format']]),
  ['env', ['config', 150, 'environment file']],
  ['docker', ['infra', 120, 'docker']], ['terraform', ['infra', 120, 'terraform']],
  ['css', ['style', 90, 'stylesheet']],
  ['html', ['view', 70, 'template']], ['erb', ['view', 70, 'template']], ['blade', ['view', 90, 'Blade template']],
]);

/** Evidence from where the file is and what language it is written in. */
function voteByLocation(v: RoleVotes, f: ParsedFile, ctx: ClassifyContext): void {
  const rel = f.path;
  if (f.isTest) v.add('test', 200, 'test file naming/location');
  if (ctx.infraPaths.has(rel)) v.add('infra', 150, 'infrastructure/deployment file');
  const byLanguage = LANGUAGE_ROLE.get(f.language);
  if (byLanguage) v.add(...byLanguage);
  if (f.language === 'prisma' || f.language === 'sql') v.add(/migrat/i.test(rel) ? 'migration' : 'model', 90, `${f.language} schema`);
  for (const [re, role, w] of FILE_SUFFIX) if (re.test(rel)) v.add(role, w, `file convention ${re.source.slice(0, 40)}`);
  for (const [re, role] of PATH_TOKENS) if (re.test(rel)) v.add(role, 15, 'folder name');
}

/** Evidence from framework pages, route declarations and data models. */
function voteByDeclarations(v: RoleVotes, f: ParsedFile): void {
  const fp = frameworkPage(f);
  if (fp?.kind === 'page') v.add('page', 120, `framework page route ${fp.path}`);
  if (fp?.kind === 'layout') v.add('layout', 120, 'framework layout');
  if (f.routes.length) {
    const fw = f.routes[0].framework;
    if (/next|svelte|nuxt/.test(fw)) v.add('api-route', 120, `${fw} API route`);
    else v.add('api-route', 40 + Math.min(40, f.routes.length * 5), `${f.routes.length} route declaration(s)`);
  } else if (f.mounts.length) v.add('api-route', 25, 'router mounting');
  if (f.models.length) v.add('model', 50 + f.models.length * 10, `${f.models.length} data model(s)`);
}

/** Evidence from the kinds of top-level symbols the file declares. */
function voteBySymbols(v: RoleVotes, f: ParsedFile): void {
  const kinds = new Map<string, number>();
  for (const s of f.symbols) if (!s.parent) kinds.set(s.kind, (kinds.get(s.kind) ?? 0) + 1);
  const components = kinds.get('component') ?? 0;
  if (components) v.add('component', 35 + Math.min(20, components * 5), `${components} UI component(s)`);
  if (kinds.has('hook') && !components) v.add('hook', 40, 'custom hook(s)');
  if (kinds.has('controller')) v.add('controller', 55, 'controller class');
  if (kinds.has('service')) v.add('service', 45, 'service');
  if (kinds.has('repository')) v.add('repository', 50, 'repository / data-access class');
  if (kinds.has('middleware')) v.add('middleware', 45, 'middleware / guard');
  if (kinds.has('job') || kinds.has('listener') || f.jobs.length) v.add('job', 45, 'job / worker / scheduled task');
  if (kinds.has('store')) v.add('store', 45, 'state store');
  if (kinds.has('model') && !f.models.length) v.add('model', 40, 'model class');
  if (f.symbols.length && f.symbols.every((s) => ['interface', 'type', 'enum'].includes(s.kind))) v.add('types', 55, 'type declarations only');
  if (!components && f.symbols.some((s) => s.kind === 'function' && s.exported)) v.add('util', 12, 'exported functions');
}

const BOOT_FILE = /(^|\/)(main|index|server|app)\.(ts|js|tsx|jsx|mjs|py|go)$/;
const BOOT_CALL = /\.listen\(|createRoot|ReactDOM\.render|createApp\(|bootstrapApplication|platformBrowserDynamic|uvicorn\.run|NestFactory/;

function bootstrapsApp(f: ParsedFile): boolean {
  return BOOT_FILE.test(f.path) && BOOT_CALL.test(JSON.stringify(f.symbols.map((s) => s.calls)) + JSON.stringify(f.meta.topLevelCalls ?? []));
}

/** Evidence that the file starts an application or is one of its screens. */
function voteByEntry(v: RoleVotes, f: ParsedFile, ctx: ClassifyContext): void {
  const declared = ctx.entryPaths.has(f.path);
  if (declared || f.flags.includes('entry') || f.flags.includes('app-root')) v.add('entry', 30, declared ? 'declared entry point' : 'process entry / app root');
  if (bootstrapsApp(f)) v.add('entry', 60, 'application bootstrap');
  if (f.pageRoutes.length) v.add('entry', 40 + Math.min(60, f.pageRoutes.length * 10), `client router configuration (${f.pageRoutes.length} routes)`);
  if (f.language === 'dart' && /(Screen|Page)$/.test(f.symbols[0]?.name ?? '') && f.symbols.some((s) => !s.parent && s.kind === 'component')) v.add('page', 50, 'Flutter screen widget');
}

const CLIENT_LANGS = new Set(['vue', 'svelte', 'dart', 'css', 'html', 'blade', 'erb']);
const SERVER_LANGS = new Set(['python', 'php', 'java', 'kotlin', 'go', 'ruby', 'csharp', 'rust', 'c', 'cpp', 'sql', 'prisma']);
const CLIENT_ROLES = new Set<Role>(['page', 'layout', 'component', 'hook', 'store', 'style', 'view']);
const SERVER_ROLES = new Set<Role>(['api-route', 'controller', 'middleware', 'repository', 'model', 'migration', 'job', 'service']);
const CLIENT_LIBS = /^(react|react-dom|vue|@angular\/|svelte|next\/(link|router|navigation|image)|react-router|@tanstack\/react|zustand|pinia|redux|@reduxjs)/;
const SERVER_LIBS = /^(express|fastify|koa|@nestjs\/|hono|@prisma\/client|mongoose|sequelize|typeorm|pg|mysql2?|redis|ioredis|fs|node:fs|child_process|bullmq|knex|drizzle-orm|next\/server|jsonwebtoken|bcrypt)/;

/** Which side of the frontend/backend boundary the file runs on. */
function sideOf(f: ParsedFile, role: Role): Side {
  if (role === 'config' || role === 'infra') return 'infra';
  const libs = importedLibs(f);
  const tally = (lang: Set<string>, flag: string, roles: Set<Role>, lib: RegExp) =>
    (lang.has(f.language) ? 3 : 0) + (f.flags.includes(flag) ? 5 : 0) + (roles.has(role) ? 2 : 0) + (libs.some((l) => lib.test(l)) ? 2 : 0);
  const client = tally(CLIENT_LANGS, 'use-client', CLIENT_ROLES, CLIENT_LIBS);
  const server = tally(SERVER_LANGS, 'use-server', SERVER_ROLES, SERVER_LIBS);
  if (client === server) return 'shared';
  return client > server ? 'client' : 'server';
}

const AUTH_FLAG_ROLES = new Set<Role>(['service', 'middleware', 'controller', 'util', 'module', 'hook', 'store', 'api-route']);
const NEVER_AUTH_DOMAIN = new Set<Role>(['page', 'layout', 'model', 'migration', 'test', 'config', 'infra', 'style', 'view', 'types']);
const INTEGRATION_ROLES = new Set<Role>(['service', 'util', 'module', 'repository']);

/** True when the code itself talks to an external service (as opposed to a folder name suggesting it). */
const callsExternal = (f: ParsedFile): boolean => f.httpCalls.some((h) => h.host) || importedLibs(f).some((l) => SDK_LIBS.test(l));

function tagsOf(f: ParsedFile, role: Role): Set<string> {
  const tags = new Set<string>();
  if (AUTH_NAME.test(f.path) || f.flags.includes('auth') && AUTH_FLAG_ROLES.has(role)) tags.add('auth');
  if (callsExternal(f) || /(^|\/)(integrations?|clients?|adapters?|providers?|gateways?|webhooks?|third[-_]?party|external)\//i.test(f.path)) tags.add('integration');
  if (f.routes.some((r) => /webhook/i.test(r.path))) tags.add('webhook');
  if (f.security.some((s) => s.category !== 'auth' && s.severity !== 'info')) tags.add('security-sensitive');
  if (f.parseErrors.length) tags.add('parse-error');
  return tags;
}

function moduleDomain(side: Side, hasFrontendFramework: boolean): string {
  if (side === 'server') return 'Backend';
  return side === 'client' && hasFrontendFramework ? 'Frontend' : 'Utilities';
}

function domainOf(f: ParsedFile, role: Role, side: Side, tags: Set<string>, ctx: ClassifyContext): string {
  if (tags.has('auth') && !NEVER_AUTH_DOMAIN.has(role)) return 'Authentication';
  if (tags.has('integration') && INTEGRATION_ROLES.has(role) && (callsExternal(f) || /integration|client|adapter|provider|gateway|webhook/i.test(f.path))) return 'Integrations';
  if (role === 'module') return moduleDomain(side, ctx.hasFrontendFramework);
  if (role === 'entry') return side === 'client' ? 'Frontend' : 'Backend';
  if (role === 'util' && side === 'server' && !/(^|\/)(utils?|helpers?|lib|common|shared)\//i.test(f.path)) return 'Backend';
  return ROLE_DOMAIN[role];
}

function classifyFile(f: ParsedFile, ctx: ClassifyContext): FileClass {
  const votes = new RoleVotes();
  voteByLocation(votes, f, ctx);
  voteByDeclarations(votes, f);
  voteBySymbols(votes, f);
  voteByEntry(votes, f, ctx);
  const { role, confidence } = votes.winner();
  const side = sideOf(f, role);
  const tags = tagsOf(f, role);
  const fp = frameworkPage(f);
  return {
    role, side, domain: domainOf(f, role, side, tags, ctx), tags: [...tags], evidence: votes.evidence.slice(0, 8),
    workspace: ctx.workspaceDirs.find((d) => d === '' || f.path.startsWith(d + '/')) ?? '',
    pagePath: fp?.kind === 'page' ? fp.path : undefined, isEntry: votes.has('entry'), confidence,
  };
}

export function classifyFiles(files: ParsedFile[], project: ProjectInfo): Map<string, FileClass> {
  const ctx: ClassifyContext = {
    infraPaths: new Set(project.infrastructure.map((i) => i.path)),
    entryPaths: new Set(project.entryPoints.map((e) => e.path)),
    workspaceDirs: project.workspaces.map((w) => w.path).sort((a, b) => b.length - a.length),
    hasFrontendFramework: project.frameworks.some((f) => f.category === 'frontend' || f.category === 'mobile'),
  };
  const res = new Map(files.map((f) => [f.path, classifyFile(f, ctx)]));
  applyLibraryDomains(res);
  return res;
}

const WEB_ROLES = new Set<Role>(['page', 'layout', 'component', 'api-route', 'controller', 'middleware', 'model', 'repository', 'migration', 'view', 'store', 'hook', 'job', 'service']);
const CONTAINER_DIRS = new Set(['src', 'lib', 'source', 'sources', 'pkg', 'internal', 'app', 'main', 'java', 'kotlin', 'python', 'packages', 'apps', 'modules', 'crates', 'include']);
const ACRONYMS = new Set(['cli', 'mcp', 'sdk', 'api', 'ui', 'db', 'io', 'http', 'grpc', 'rpc', 'ast', 'ir', 'gui', 'llm', 'orm', 'sql']);

/** Domain name from the first meaningful source folder: src/scanner/parsers/x.ts → "Scanner". */
export function folderDomain(rel: string): string | null {
  const segs = rel.split('/').slice(0, -1);
  while (segs.length && CONTAINER_DIRS.has(segs[0].toLowerCase())) segs.shift();
  const d = segs[0];
  if (!d || d.startsWith('.') || !/^[A-Za-z][\w-]*$/.test(d)) return null;
  if (/^(utils?|helpers?|common|shared)$/i.test(d)) return 'Utilities';
  const words = d.split(/[-_]+|(?<=[a-z])(?=[A-Z])/).filter(Boolean);
  return words.map((w) => (ACRONYMS.has(w.toLowerCase()) ? w.toUpperCase() : w[0].toUpperCase() + w.slice(1).toLowerCase())).join(' ');
}

/**
 * Libraries, CLIs and tools have few web-application roles, so the generic buckets (Utilities, Backend, weak
 * Authentication) say little. When that is the case, files in those buckets take their domain from the source
 * folder they live in, which is how such projects are usually organised.
 */
function applyLibraryDomains(res: Map<string, FileClass>): void {
  const src = [...res.values()].filter((c) => !['test', 'config', 'infra', 'style'].includes(c.role));
  if (src.length < 6) return;
  const web = src.filter((c) => WEB_ROLES.has(c.role)).length;
  if (web > Math.max(2, src.length * 0.15)) return;
  for (const [rel, c] of res) {
    if (['test', 'config', 'infra', 'migration'].includes(c.role)) continue;
    if (!['Utilities', 'Backend', 'Authentication', 'Frontend'].includes(c.domain)) continue;
    if (c.domain === 'Authentication' && AUTH_NAME.test(rel)) continue;
    const d = folderDomain(rel);
    if (!d || d === c.domain) continue;
    c.evidence.unshift(`domain: library layout — source folder "${d}"`);
    c.domain = d;
  }
}

/** Second pass: files referenced as page components by router configs become pages. */
export function promotePages(classes: Map<string, FileClass>, pageFiles: Map<string, string>): void {
  for (const [file, route] of pageFiles) {
    const c = classes.get(file);
    if (!c || c.role === 'test') continue;
    if (['component', 'module', 'util', 'view', 'page'].includes(c.role)) {
      c.role = 'page';
      c.domain = 'Frontend';
      c.side = 'client';
      c.pagePath = c.pagePath ?? route;
      c.evidence.unshift(`page: referenced by router configuration for "${route}"`);
    }
  }
}
