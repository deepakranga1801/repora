import fs from 'node:fs';
import path from 'node:path';
import type { WalkedFile } from './walk.js';

export interface DetectedTech {
  name: string;
  category: 'frontend' | 'backend' | 'api' | 'database' | 'orm' | 'testing' | 'build' | 'state' | 'queue' | 'auth' | 'mobile' | 'styling' | 'http' | 'integration' | 'language' | 'runtime';
  evidence: string;
  version?: string;
}

export interface DependencyInfo {
  name: string;
  version: string;
  ecosystem: 'npm' | 'pypi' | 'composer' | 'maven' | 'go' | 'gem' | 'nuget' | 'pub' | 'cargo' | 'conan' | 'vcpkg';
  dev: boolean;
  manifest: string;
}

export interface WorkspaceInfo {
  name: string;
  path: string;
  manifest: string;
  ecosystem: string;
}

export interface ProjectInfo {
  name: string;
  description: string;
  version: string;
  frameworks: DetectedTech[];
  packageManagers: string[];
  entryPoints: { path: string; evidence: string }[];
  buildConfig: string[];
  envFiles: { path: string; keys: string[] }[];
  databases: DetectedTech[];
  apiFrameworks: string[];
  testFrameworks: string[];
  infrastructure: { name: string; path: string }[];
  workspaces: WorkspaceInfo[];
  isMonorepo: boolean;
  dependencies: DependencyInfo[];
  tsconfigs: string[];
  composerPsr4: { prefix: string; dir: string; base: string }[];
  goModules: { module: string; dir: string }[];
  /** Rust crates of the project: the name that code uses for them, their folder and the root of their library. */
  cargoCrates: { name: string; dir: string; lib: string }[];
  dartPackages: { name: string; dir: string }[];
  npmPackages: { name: string; dir: string; main?: string }[];
}

type Rule = [RegExp, string, DetectedTech['category']];

const NPM_RULES: Rule[] = [
  [/^next$/, 'Next.js', 'frontend'], [/^react$/, 'React', 'frontend'], [/^nuxt3?$/, 'Nuxt', 'frontend'],
  [/^vue$/, 'Vue', 'frontend'], [/^@angular\/core$/, 'Angular', 'frontend'], [/^svelte$/, 'Svelte', 'frontend'],
  [/^@sveltejs\/kit$/, 'SvelteKit', 'frontend'], [/^@remix-run\/react$/, 'Remix', 'frontend'], [/^solid-js$/, 'SolidJS', 'frontend'],
  [/^react-native$/, 'React Native', 'mobile'], [/^expo$/, 'Expo', 'mobile'], [/^electron$/, 'Electron', 'runtime'],
  [/^express$/, 'Express', 'api'], [/^@nestjs\/core$/, 'NestJS', 'api'], [/^fastify$/, 'Fastify', 'api'], [/^koa$/, 'Koa', 'api'],
  [/^hono$/, 'Hono', 'api'], [/^@hapi\/hapi$/, 'hapi', 'api'], [/^(apollo-server|@apollo\/server)/, 'Apollo GraphQL', 'api'],
  [/^@trpc\/server$/, 'tRPC', 'api'], [/^socket\.io$/, 'Socket.IO', 'api'],
  [/^react-router(-dom)?$/, 'React Router', 'frontend'], [/^vue-router$/, 'Vue Router', 'frontend'],
  [/^(@reduxjs\/toolkit|redux)$/, 'Redux', 'state'], [/^zustand$/, 'Zustand', 'state'], [/^pinia$/, 'Pinia', 'state'],
  [/^vuex$/, 'Vuex', 'state'], [/^mobx$/, 'MobX', 'state'], [/^@tanstack\/(react|vue)-query$/, 'TanStack Query', 'state'],
  [/^(@prisma\/client|prisma)$/, 'Prisma', 'orm'], [/^mongoose$/, 'Mongoose', 'orm'], [/^sequelize$/, 'Sequelize', 'orm'],
  [/^typeorm$/, 'TypeORM', 'orm'], [/^drizzle-orm$/, 'Drizzle', 'orm'], [/^knex$/, 'Knex', 'orm'], [/^@mikro-orm\/core$/, 'MikroORM', 'orm'],
  [/^(pg|postgres|@neondatabase\/serverless)$/, 'PostgreSQL', 'database'], [/^mysql2?$/, 'MySQL', 'database'],
  [/^(sqlite3|better-sqlite3)$/, 'SQLite', 'database'], [/^mongodb$/, 'MongoDB', 'database'], [/^(redis|ioredis)$/, 'Redis', 'database'],
  [/^@supabase\/supabase-js$/, 'Supabase', 'database'], [/^firebase(-admin)?$/, 'Firebase', 'integration'],
  [/^(bull|bullmq)$/, 'BullMQ', 'queue'], [/^kafkajs$/, 'Kafka', 'queue'], [/^amqplib$/, 'RabbitMQ', 'queue'], [/^node-cron$/, 'node-cron', 'queue'],
  [/^(jest|vitest|mocha|jasmine|ava)$/, '$0', 'testing'], [/^@playwright\/test$/, 'Playwright', 'testing'], [/^cypress$/, 'Cypress', 'testing'],
  [/^@testing-library\//, 'Testing Library', 'testing'], [/^supertest$/, 'Supertest', 'testing'],
  [/^(vite|webpack|rollup|esbuild|parcel|turbo|nx|lerna|@vitejs\/plugin-react)$/, '$0', 'build'],
  [/^tailwindcss$/, 'Tailwind CSS', 'styling'], [/^(styled-components|@emotion\/react|sass)$/, '$0', 'styling'],
  [/^(next-auth|@auth\/core|passport|jsonwebtoken|bcrypt|bcryptjs|@clerk\/nextjs|lucia|express-session)$/, '$0', 'auth'],
  [/^(axios|ky|got|ofetch|swr)$/, '$0', 'http'],
  [/^(stripe|twilio|@sendgrid\/mail|nodemailer|openai|@anthropic-ai\/sdk|@slack\/web-api|googleapis|@aws-sdk\/.+|aws-sdk|resend)$/, '$0', 'integration'],
  [/^typescript$/, 'TypeScript', 'language'],
];

const PY_RULES: Rule[] = [
  [/^django$/, 'Django', 'backend'], [/^djangorestframework$/, 'Django REST Framework', 'api'], [/^flask$/, 'Flask', 'api'],
  [/^fastapi$/, 'FastAPI', 'api'], [/^starlette$/, 'Starlette', 'api'], [/^(sqlalchemy|sqlmodel)$/, 'SQLAlchemy', 'orm'],
  [/^alembic$/, 'Alembic', 'orm'], [/^celery$/, 'Celery', 'queue'], [/^pydantic$/, 'Pydantic', 'backend'],
  [/^(pytest|unittest2|nose)$/, '$0', 'testing'], [/^(psycopg2|psycopg2-binary|psycopg|asyncpg)$/, 'PostgreSQL', 'database'],
  [/^(pymysql|mysqlclient)$/, 'MySQL', 'database'], [/^(pymongo|motor|mongoengine)$/, 'MongoDB', 'database'],
  [/^redis$/, 'Redis', 'database'], [/^(requests|httpx|aiohttp)$/, '$0', 'http'], [/^(uvicorn|gunicorn)$/, '$0', 'runtime'],
  [/^(pyjwt|python-jose|passlib|authlib)$/, '$0', 'auth'], [/^(boto3|stripe|openai|anthropic|twilio|sendgrid)$/, '$0', 'integration'],
];

const COMPOSER_RULES: Rule[] = [
  [/^laravel\/framework$/, 'Laravel', 'backend'], [/^symfony\/framework-bundle$/, 'Symfony', 'backend'],
  [/^slim\/slim$/, 'Slim', 'api'], [/^(phpunit\/phpunit|pestphp\/pest)$/, '$0', 'testing'], [/^doctrine\/orm$/, 'Doctrine', 'orm'], [/^(laravel\/framework|illuminate\/database)$/, 'Eloquent ORM', 'orm'],
  [/^livewire\/livewire$/, 'Livewire', 'frontend'], [/^inertiajs\/inertia-laravel$/, 'Inertia', 'frontend'],
  [/^laravel\/(sanctum|passport|breeze|fortify)$/, '$0', 'auth'], [/^(stripe\/stripe-php|guzzlehttp\/guzzle)$/, '$0', 'integration'],
];

const MAVEN_RULES: Rule[] = [
  [/spring-boot-starter-web/, 'Spring Boot', 'api'], [/spring-boot/, 'Spring Boot', 'backend'],
  [/spring-boot-starter-data-jpa|hibernate/, 'JPA / Hibernate', 'orm'], [/postgresql/, 'PostgreSQL', 'database'],
  [/mysql-connector/, 'MySQL', 'database'], [/\bh2\b/, 'H2', 'database'], [/junit/, 'JUnit', 'testing'],
  [/spring-kafka|kafka-clients/, 'Kafka', 'queue'], [/spring-boot-starter-security/, 'Spring Security', 'auth'], [/mockito/, 'Mockito', 'testing'],
];

const GO_RULES: Rule[] = [
  [/gin-gonic\/gin/, 'Gin', 'api'], [/labstack\/echo/, 'Echo', 'api'], [/go-chi\/chi/, 'chi', 'api'], [/gofiber\/fiber/, 'Fiber', 'api'],
  [/gorilla\/mux/, 'Gorilla Mux', 'api'], [/gorm\.io\/gorm/, 'GORM', 'orm'], [/jackc\/pgx|lib\/pq/, 'PostgreSQL', 'database'],
  [/go-redis/, 'Redis', 'database'], [/stretchr\/testify/, 'testify', 'testing'], [/mongo-driver/, 'MongoDB', 'database'],
];

const GEM_RULES: Rule[] = [
  [/^rails$/, 'Ruby on Rails', 'backend'], [/^sinatra$/, 'Sinatra', 'api'], [/^(rspec|rspec-rails|minitest)$/, '$0', 'testing'],
  [/^pg$/, 'PostgreSQL', 'database'], [/^mysql2$/, 'MySQL', 'database'], [/^sqlite3$/, 'SQLite', 'database'],
  [/^sidekiq$/, 'Sidekiq', 'queue'], [/^devise$/, 'Devise', 'auth'], [/^redis$/, 'Redis', 'database'],
];

const NUGET_RULES: Rule[] = [
  [/^Microsoft\.AspNetCore/, 'ASP.NET Core', 'api'], [/^Microsoft\.EntityFrameworkCore/, 'Entity Framework Core', 'orm'],
  [/^(xunit|NUnit|MSTest)/i, '$0', 'testing'], [/^Npgsql/, 'PostgreSQL', 'database'], [/SqlServer/, 'SQL Server', 'database'],
];

const CARGO_RULES: Rule[] = [
  [/^axum$/, 'axum', 'api'], [/^actix-web$/, 'actix-web', 'api'], [/^rocket$/, 'Rocket', 'api'], [/^warp$/, 'warp', 'api'], [/^tonic$/, 'gRPC (tonic)', 'api'],
  [/^tokio$/, 'Tokio', 'runtime'], [/^serde$/, 'Serde', 'backend'], [/^diesel$/, 'Diesel', 'orm'], [/^sqlx$/, 'SQLx', 'orm'], [/^sea-orm$/, 'SeaORM', 'orm'],
  [/^(rusqlite|libsqlite3-sys)$/, 'SQLite', 'database'], [/^(tokio-)?postgres$/, 'PostgreSQL', 'database'], [/^redis$/, 'Redis', 'database'], [/^mongodb$/, 'MongoDB', 'database'],
  [/^(reqwest|ureq|hyper)$/, '$0', 'http'], [/^(clap|structopt)$/, '$0', 'backend'], [/^(leptos|yew|dioxus)$/, '$0', 'frontend'], [/^tauri$/, 'Tauri', 'frontend'],
  [/^bevy$/, 'Bevy', 'backend'], [/^(criterion|proptest|insta|mockall)$/, '$0', 'testing'], [/^(jsonwebtoken|argon2|oauth2)$/, '$0', 'auth'],
];

const NATIVE_RULES: Rule[] = [
  [/^(gtest|catch2|doctest)$/i, '$0', 'testing'], [/^qt/i, 'Qt', 'frontend'], [/^(sqlite3?|sqlitecpp)$/i, 'SQLite', 'database'], [/^(libcurl|curl|cpr|cpp-httplib)$/i, '$0', 'http'],
  [/^(drogon|crow|pistache|oatpp)$/i, '$0', 'api'], [/^grpc$/i, 'gRPC', 'api'], [/^(openssl|libsodium)$/i, '$0', 'auth'], [/^boost/i, 'Boost', 'backend'],
];

const PUB_RULES: Rule[] = [
  [/^flutter$/, 'Flutter', 'mobile'], [/^(provider|flutter_bloc|riverpod|flutter_riverpod|get)$/, '$0', 'state'],
  [/^(dio|http)$/, '$0', 'http'], [/^go_router$/, 'go_router', 'frontend'], [/^(firebase_core|cloud_firestore)$/, 'Firebase', 'integration'],
  [/^(sqflite|drift|hive)$/, '$0', 'database'], [/^flutter_test$/, 'flutter_test', 'testing'],
];

function readSmall(abs: string, max = 2 * 1024 * 1024): string {
  try {
    const st = fs.statSync(abs);
    if (st.size > max) return '';
    return fs.readFileSync(abs, 'utf8');
  } catch {
    return '';
  }
}

export function parseJsonLoose(text: string): any {
  try {
    return JSON.parse(text);
  } catch {
    try {
      // strip comments + trailing commas (tsconfig / jsconfig style)
      const s = text
        .replace(/("(?:\\.|[^"\\])*")|\/\/[^\n]*|\/\*[\s\S]*?\*\//g, (m, str) => (str ? m : ''))
        .replace(/,\s*([}\]])/g, '$1');
      return JSON.parse(s);
    } catch {
      return null;
    }
  }
}

const ALSO_IMPLIES = new Set(['laravel/framework']);

function applyRules(rules: Rule[], dep: string, version: string, manifest: string, out: DetectedTech[]): void {
  for (const [re, name, category] of rules) {
    const m = dep.match(re);
    if (m) {
      out.push({ name: name === '$0' ? dep : name, category, evidence: `${manifest} → ${dep}`, version: version || undefined });
      if (!ALSO_IMPLIES.has(dep)) return; // a few packages imply more than one technology (e.g. Laravel ships Eloquent)
    }
  }
}

function dirOf(rel: string): string {
  const d = path.posix.dirname(rel);
  return d === '.' ? '' : d;
}

/** A manifest file being read, with its location precomputed. */
interface Manifest {
  rel: string;
  abs: string;
  base: string;
  dir: string;
}

/** Accumulates what the individual file readers find. */
class Discovery {
  readonly info: ProjectInfo;
  readonly techs: DetectedTech[] = [];
  readonly packageManagers = new Set<string>();
  private rootNamed = false;

  constructor(root: string, private readonly paths: Set<string>) {
    this.info = {
      name: path.basename(root), description: '', version: '', frameworks: [], packageManagers: [], entryPoints: [],
      buildConfig: [], envFiles: [], databases: [], apiFrameworks: [], testFrameworks: [], infrastructure: [],
      workspaces: [], isMonorepo: false, dependencies: [], tsconfigs: [], composerPsr4: [], goModules: [], cargoCrates: [],
      dartPackages: [], npmPackages: [],
    };
  }

  has(rel: string): boolean {
    return this.paths.has(rel);
  }

  /** The first root-level manifest that declares a name describes the project. */
  rootMeta(f: Manifest, name?: string, description?: string, version?: string): void {
    const { info } = this;
    if (f.dir !== '' || this.rootNamed) return;
    if (name) { info.name = name; this.rootNamed = true; }
    if (description && !info.description) info.description = description;
    if (version && !info.version) info.version = version;
  }

  /** Registers a workspace, falling back to its folder and then to the project name. */
  workspace(f: Manifest, name: string | undefined, ecosystem: string): void {
    this.info.workspaces.push({ name: name || f.dir || this.info.name, path: f.dir, manifest: f.rel, ecosystem });
  }

  dependency(f: Manifest, ecosystem: DependencyInfo['ecosystem'], rules: Rule[], name: string, version = '', dev = false): void {
    this.info.dependencies.push({ name, version, ecosystem, dev, manifest: f.rel });
    applyRules(rules, name, version, f.rel, this.techs);
  }

  entry(rel: string, evidence: string): void {
    this.info.entryPoints.push({ path: rel, evidence });
  }
}

/** Reads one kind of manifest. Returning false means it was unreadable and the file is skipped altogether. */
type ManifestReader = (d: Discovery, f: Manifest) => boolean | void;

const joinRel = (dir: string, p: string): string => path.posix.normalize(path.posix.join(dir, p));

function npmManifest(d: Discovery, f: Manifest): boolean {
  const pkg = parseJsonLoose(readSmall(f.abs));
  if (!pkg || typeof pkg !== 'object') return false;
  d.packageManagers.add('npm');
  d.rootMeta(f, pkg.name, pkg.description, pkg.version);
  d.workspace(f, pkg.name, 'npm');
  if (pkg.name) d.info.npmPackages.push({ name: pkg.name, dir: f.dir, main: pkg.main || pkg.module || (typeof pkg.exports === 'string' ? pkg.exports : undefined) });
  for (const [sect, dev] of [['dependencies', false], ['devDependencies', true], ['peerDependencies', false]] as const) {
    for (const [n, v] of Object.entries(pkg[sect] ?? {})) d.dependency(f, 'npm', NPM_RULES, n, String(v), dev);
  }
  if (pkg.workspaces) d.info.isMonorepo = true;
  npmEntryFields(d, f, pkg);
  npmStartScript(d, f, pkg);
  return true;
}

/** main/module/source/bin, mapped from build output back to the source file when that is what exists. */
function npmEntryFields(d: Discovery, f: Manifest, pkg: any): void {
  const fields: [string, unknown][] = [['main', pkg.main], ['module', pkg.module], ['source', pkg.source]];
  if (typeof pkg.bin === 'string') fields.push(['bin', pkg.bin]);
  else if (pkg.bin && typeof pkg.bin === 'object') for (const v of Object.values(pkg.bin)) fields.push(['bin', v]);
  for (const [field, v] of fields) {
    if (typeof v !== 'string') continue;
    const p = joinRel(f.dir, v.replace(/^\.\//, ''));
    const cands = [p, p.replace(/\.js$/, '.ts'), p.replace(/^dist\//, 'src/').replace(/\.js$/, '.ts'), p.replace(/(^|\/)dist\//, '$1src/').replace(/\.js$/, '.ts')];
    const hit = cands.find((c) => d.has(c));
    if (hit) d.entry(hit, `${f.rel} "${field}"`);
  }
}

function npmStartScript(d: Discovery, f: Manifest, pkg: any): void {
  const start = pkg.scripts?.start || pkg.scripts?.dev || '';
  const m = typeof start === 'string' ? start.match(/(?:node|ts-node|tsx|nodemon|bun)\s+(?:--\S+\s+)*([\w./-]+\.(?:[cm]?[jt]s))/) : null;
  if (!m) return;
  const p = joinRel(f.dir, m[1]);
  if (d.has(p)) d.entry(p, `${f.rel} scripts.start`);
}

function composerManifest(d: Discovery, f: Manifest): boolean {
  const c = parseJsonLoose(readSmall(f.abs));
  if (!c) return false;
  d.packageManagers.add('composer');
  d.rootMeta(f, c.name, c.description, c.version);
  d.workspace(f, c.name, 'composer');
  for (const [sect, dev] of [['require', false], ['require-dev', true]] as const) {
    for (const [n, v] of Object.entries(c[sect] ?? {})) d.dependency(f, 'composer', COMPOSER_RULES, n, String(v), dev);
  }
  for (const sect of ['autoload', 'autoload-dev']) {
    for (const [prefix, target] of Object.entries(c[sect]?.['psr-4'] ?? {})) {
      for (const t of Array.isArray(target) ? target : [target]) {
        d.info.composerPsr4.push({ prefix: String(prefix), dir: joinRel(f.dir, String(t)).replace(/\/$/, '').replace(/^\.$/, ''), base: f.dir });
      }
    }
  }
  return true;
}

function requirementsTxt(d: Discovery, f: Manifest): void {
  d.packageManagers.add('pip');
  d.workspace(f, undefined, 'pypi');
  const dev = /dev|test/.test(f.base);
  for (const line of readSmall(f.abs).split(/\r?\n/)) {
    const m = line.trim().match(/^([A-Za-z0-9_.-]+)(?:\[[^\]]*\])?\s*([<>=!~].*)?$/);
    if (m && !m[0].startsWith('-')) d.dependency(f, 'pypi', PY_RULES, m[1].toLowerCase(), (m[2] ?? '').trim(), dev);
  }
}

function pyprojectToml(d: Discovery, f: Manifest): void {
  const t = readSmall(f.abs);
  d.packageManagers.add(f.base === 'Pipfile' ? 'pipenv' : /\[tool\.poetry\]/.test(t) ? 'poetry' : 'pip');
  const name = t.match(/^\s*name\s*=\s*["']([^"']+)["']/m)?.[1];
  d.rootMeta(f, name, t.match(/^\s*description\s*=\s*["']([^"']+)["']/m)?.[1], t.match(/^\s*version\s*=\s*["']([^"']+)["']/m)?.[1]);
  d.workspace(f, name, 'pypi');
  // any quoted or assigned name may be a dependency; only those matching a known technology are kept
  const deps = new Set<string>();
  for (const m of t.matchAll(/["']([A-Za-z0-9_.-]+)\s*(?:\[[^\]]*\])?\s*(?:[<>=!~][^"']*)?["']/g)) deps.add(m[1].toLowerCase());
  for (const m of t.matchAll(/^\s*([A-Za-z0-9_.-]+)\s*=\s*(?:["'{])/gm)) deps.add(m[1].toLowerCase());
  for (const dep of deps) if (PY_RULES.some(([re]) => re.test(dep))) d.dependency(f, 'pypi', PY_RULES, dep);
}

function goMod(d: Discovery, f: Manifest): void {
  const t = readSmall(f.abs);
  d.packageManagers.add('go modules');
  const mod = t.match(/^module\s+(\S+)/m)?.[1];
  if (mod) {
    d.info.goModules.push({ module: mod, dir: f.dir });
    d.rootMeta(f, mod.split('/').pop());
    d.workspace(f, mod, 'go');
  }
  for (const m of t.matchAll(/^\s*(?:require\s+)?([a-z0-9.-]+\.[a-z]+\/[^\s]+)\s+(v[^\s]+)/gm)) d.dependency(f, 'go', GO_RULES, m[1], m[2]);
}

function mavenPom(d: Discovery, f: Manifest): void {
  const t = readSmall(f.abs);
  d.packageManagers.add('maven');
  const own = t.replace(/<parent>[\s\S]*?<\/parent>/, '');
  const artifact = own.match(/<artifactId>([^<]+)<\/artifactId>/)?.[1];
  d.rootMeta(f, artifact, t.match(/<description>([^<]+)<\/description>/)?.[1], own.match(/<version>([^<]+)<\/version>/)?.[1]);
  d.workspace(f, artifact, 'maven');
  for (const m of t.matchAll(/<artifactId>([^<]+)<\/artifactId>/g)) d.dependency(f, 'maven', MAVEN_RULES, m[1]);
}

function gradleBuild(d: Discovery, f: Manifest): void {
  d.packageManagers.add('gradle');
  d.workspace(f, undefined, 'maven');
  for (const m of readSmall(f.abs).matchAll(/(?:implementation|api|compileOnly|runtimeOnly|testImplementation)\s*\(?\s*["']([^:"']+):([^:"']+)(?::([^"']+))?["']/g)) {
    d.dependency(f, 'maven', MAVEN_RULES, `${m[1]}:${m[2]}`, m[3], /test/.test(m[0]));
  }
}

function gemfile(d: Discovery, f: Manifest): void {
  d.packageManagers.add('bundler');
  d.workspace(f, undefined, 'gem');
  for (const m of readSmall(f.abs).matchAll(/^\s*gem\s+["']([^"']+)["'](?:\s*,\s*["']([^"']+)["'])?/gm)) d.dependency(f, 'gem', GEM_RULES, m[1], m[2]);
}

function csproj(d: Discovery, f: Manifest): void {
  const t = readSmall(f.abs);
  const name = f.base.replace(/\.csproj$/i, '');
  d.packageManagers.add('nuget');
  d.info.workspaces.push({ name, path: f.dir, manifest: f.rel, ecosystem: 'nuget' });
  d.rootMeta(f, name);
  for (const m of t.matchAll(/<PackageReference\s+Include="([^"]+)"(?:\s+Version="([^"]+)")?/g)) d.dependency(f, 'nuget', NUGET_RULES, m[1], m[2]);
  if (/Microsoft\.NET\.Sdk\.Web/.test(t)) d.techs.push({ name: 'ASP.NET Core', category: 'api', evidence: `${f.rel} Sdk=Microsoft.NET.Sdk.Web` });
}

/** The `[section]` tables of a TOML file: each with its lines. Enough for manifests, which hardly ever need more. */
function tomlSections(text: string): { name: string; lines: string[] }[] {
  const sections = [{ name: '', lines: [] as string[] }];
  for (const line of text.split(/\r?\n/)) {
    const header = line.match(/^\s*\[+\s*([^\]]+?)\s*\]+/)?.[1];
    if (header) sections.push({ name: header, lines: [] });
    else sections[sections.length - 1].lines.push(line);
  }
  return sections;
}

function cargoToml(d: Discovery, f: Manifest): void {
  const sections = tomlSections(readSmall(f.abs));
  const value = (section: string, key: string) => sections.find((s) => s.name === section)?.lines.join('\n').match(new RegExp(`^\\s*${key}\\s*=\\s*"([^"]+)"`, 'm'))?.[1];
  d.packageManagers.add('cargo');
  const name = value('package', 'name');
  d.rootMeta(f, name, value('package', 'description'), value('package', 'version'));
  if (sections.some((s) => s.name === 'workspace')) d.info.isMonorepo = true;
  if (name) {
    d.workspace(f, name, 'cargo');
    const lib = joinRel(f.dir, value('lib', 'path') ?? 'src/lib.rs');
    d.info.cargoCrates.push({ name: (value('lib', 'name') ?? name).replace(/-/g, '_'), dir: f.dir, lib });
    for (const entry of [lib, joinRel(f.dir, 'src/main.rs'), joinRel(f.dir, 'build.rs')]) if (d.has(entry)) d.entry(entry, `${f.rel} ${name}`);
  }
  for (const s of sections) cargoDependencies(d, f, s);
}

function cargoDependencies(d: Discovery, f: Manifest, { name, lines }: { name: string; lines: string[] }): void {
  const single = name.match(/(?:^|\.)(?:dev-|build-)?dependencies\.([\w-]+)$/)?.[1];
  if (single) { d.dependency(f, 'cargo', CARGO_RULES, single, lines.join('\n').match(/version\s*=\s*"([^"]+)"/)?.[1], name.startsWith('dev-')); return; }
  if (!/(?:^|\.)(?:dev-|build-)?dependencies$/.test(name)) return;
  for (const line of lines) {
    const m = line.match(/^\s*([\w-]+)(?:\.workspace)?\s*=\s*(.*)$/);
    if (m && !/\bpath\s*=/.test(m[2])) d.dependency(f, 'cargo', CARGO_RULES, m[1], m[2].match(/"([^"]+)"/)?.[1], /(^|\.)dev-dependencies$/.test(name));
  }
}

function conanfile(d: Discovery, f: Manifest): void {
  d.packageManagers.add('conan');
  for (const m of readSmall(f.abs).matchAll(/^\s*([\w.+-]+)\/([\w.]+)/gm)) d.dependency(f, 'conan', NATIVE_RULES, m[1], m[2]);
}

function vcpkg(d: Discovery, f: Manifest): void {
  d.packageManagers.add('vcpkg');
  const deps = parseJsonLoose(readSmall(f.abs))?.dependencies;
  for (const dep of Array.isArray(deps) ? deps : []) d.dependency(f, 'vcpkg', NATIVE_RULES, String(dep?.name ?? dep));
}

function pubspec(d: Discovery, f: Manifest): void {
  const t = readSmall(f.abs);
  d.packageManagers.add('pub');
  const name = t.match(/^name:\s*(\S+)/m)?.[1];
  d.rootMeta(f, name, t.match(/^description:\s*(.+)$/m)?.[1], t.match(/^version:\s*(\S+)/m)?.[1]);
  if (name) d.info.dartPackages.push({ name, dir: f.dir });
  d.workspace(f, name, 'pub');
  let section = '';
  for (const line of t.split(/\r?\n/)) {
    const top = line.match(/^(\w[\w_]*):\s*$/);
    if (top) { section = top[1]; continue; }
    if (/^\S/.test(line)) section = '';
    const m = line.match(/^ {2}([a-z_][a-z0-9_]*):\s*(.*)$/);
    if (m && (section === 'dependencies' || section === 'dev_dependencies')) d.dependency(f, 'pub', PUB_RULES, m[1], m[2], section === 'dev_dependencies');
  }
}

const MANIFESTS = new Map<string, ManifestReader>([
  ['package.json', npmManifest], ['composer.json', composerManifest], ['requirements.txt', requirementsTxt],
  ['pyproject.toml', pyprojectToml], ['Pipfile', pyprojectToml], ['go.mod', goMod], ['pom.xml', mavenPom],
  ['Cargo.toml', cargoToml], ['conanfile.txt', conanfile], ['vcpkg.json', vcpkg],
  ['build.gradle', gradleBuild], ['build.gradle.kts', gradleBuild], ['Gemfile', gemfile], ['pubspec.yaml', pubspec],
]);

function manifestReader(base: string): ManifestReader | undefined {
  if (/^requirements[-_.].*\.txt$/.test(base)) return requirementsTxt;
  if (base.toLowerCase().endsWith('.csproj')) return csproj;
  return MANIFESTS.get(base);
}

const PACKAGE_MANAGER_FILES = new Map([['pnpm-workspace.yaml', 'pnpm'], ['yarn.lock', 'yarn'], ['.yarnrc.yml', 'yarn'], ['bun.lockb', 'bun']]);
const MONOREPO_FILES = new Set(['pnpm-workspace.yaml', 'lerna.json', 'nx.json', 'turbo.json', 'rush.json']);
const TSCONFIG = /^(tsconfig.*\.json|jsconfig\.json)$/;
const BUILD_CONFIG = [
  /^(vite|webpack|rollup|next|nuxt|svelte|astro|babel|esbuild|tsup|angular|vue|metro|remix|tailwind|postcss)\.config\.[cm]?[jt]s$/,
  /^(angular\.json|\.babelrc|babel\.config\.json|Makefile|CMakeLists\.txt|turbo\.json|nx\.json|webpack\.mix\.js|vite\.config\.mjs)$/,
];
const ENTRY_NAME = /^(manage\.py|wsgi\.py|asgi\.py|artisan|Program\.cs|main\.(?:c|cc|cpp)|config\.ru|main\.dart|server\.(js|ts)|main\.go)$/;
const ENTRY_PATH = /^(public\/index\.php|src\/main\.(ts|tsx|js|jsx)|src\/index\.(ts|tsx|js|jsx)|app\/main\.py|main\.py|app\.py|src\/app\.(ts|js)|app\/layout\.(tsx|jsx)|src\/app\/layout\.(tsx|jsx)|pages\/_app\.(tsx|jsx|js))$/;

/** Lockfiles, build configuration, infrastructure and conventional entry points: recognised by name alone. */
function namedFile(d: Discovery, { rel, base }: Manifest): void {
  const { info } = d;
  const pm = PACKAGE_MANAGER_FILES.get(base);
  if (pm) d.packageManagers.add(pm);
  if (MONOREPO_FILES.has(base)) info.isMonorepo = true;

  const isTsconfig = TSCONFIG.test(base);
  if (isTsconfig) info.tsconfigs.push(rel);
  if (isTsconfig || BUILD_CONFIG.some((re) => re.test(base))) info.buildConfig.push(rel);

  const infra = infraKind(rel, base);
  if (infra) info.infrastructure.push({ name: infra, path: rel });

  if (ENTRY_NAME.test(base) || ENTRY_PATH.test(rel.replace(/^(?:apps|packages|services)\/[^/]+\//, ''))) d.entry(rel, 'conventional entry-point filename');
}

/** Environment configuration: key names only, values are never read into the model. */
function envFile(d: Discovery, f: Manifest): void {
  const keys: string[] = [];
  for (const line of readSmall(f.abs, 256 * 1024).split(/\r?\n/)) {
    const m = line.match(/^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_.]*)\s*=/);
    if (m) keys.push(m[1]);
  }
  d.info.envFiles.push({ path: f.rel, keys });
}

/** First real paragraph of the root README, stripped of Markdown. */
function readmeDescription(files: WalkedFile[]): string {
  const readme = files.find((f) => /^readme(\.md|\.rst|\.txt)?$/i.test(f.rel));
  if (!readme) return '';
  const paragraphs = readSmall(readme.abs, 512 * 1024).split(/\r?\n\s*\r?\n/).map((p) => p.trim());
  const para = paragraphs.find((p) => p.length > 20 && !/^(#|!\[|\[!|<)/.test(p));
  return para ? para.replace(/[*_`>#\[\]]/g, '').replace(/\(http[^)]*\)/g, '').replace(/\s+/g, ' ').slice(0, 300) : '';
}

/** Files each detected technology under its category, once. */
function summariseTechnologies(info: ProjectInfo, techs: DetectedTech[]): void {
  const seen = new Set<string>();
  for (const t of techs) {
    const key = `${t.category}:${t.name}`;
    if (seen.has(key)) continue;
    seen.add(key);
    if (t.category === 'database' || t.category === 'orm') info.databases.push(t);
    if (t.category === 'testing') info.testFrameworks.push(t.name);
    if (t.category === 'api') info.apiFrameworks.push(t.name);
    info.frameworks.push(t);
  }
}

export function discoverProject(root: string, files: WalkedFile[]): ProjectInfo {
  const d = new Discovery(root, new Set(files.map((f) => f.rel)));
  const { info } = d;
  for (const file of files) {
    const f: Manifest = { rel: file.rel, abs: file.abs, base: path.posix.basename(file.rel), dir: dirOf(file.rel) };
    if (manifestReader(f.base)?.(d, f) === false) continue;
    namedFile(d, f);
    if (file.language === 'env') envFile(d, f);
  }

  // Monorepo: multiple manifests in different directories
  const nestedDirs = new Set(info.workspaces.map((w) => w.path).filter((dir) => dir !== ''));
  if (nestedDirs.size >= 2) info.isMonorepo = true;
  if (!info.description) info.description = readmeDescription(files);
  summariseTechnologies(info, d.techs);
  info.packageManagers = [...d.packageManagers];
  const seen = new Set<string>();
  info.entryPoints = info.entryPoints.filter((e) => !seen.has(e.path) && seen.add(e.path));
  return info;
}

function infraKind(rel: string, base: string): string | null {
  const lower = base.toLowerCase();
  if (lower.startsWith('dockerfile')) return 'Docker';
  if (/^(docker-)?compose(\.[\w-]+)?\.ya?ml$/.test(lower)) return 'Docker Compose';
  if (/^\.github\/workflows\//.test(rel)) return 'GitHub Actions';
  if (lower === '.gitlab-ci.yml') return 'GitLab CI';
  if (lower === 'jenkinsfile') return 'Jenkins';
  if (lower.endsWith('.tf')) return 'Terraform';
  if (lower === 'vercel.json') return 'Vercel';
  if (lower === 'netlify.toml') return 'Netlify';
  if (/^serverless\.ya?ml$/.test(lower)) return 'Serverless Framework';
  if (lower === 'fly.toml') return 'Fly.io';
  if (lower === 'procfile') return 'Procfile (Heroku)';
  if (lower === 'chart.yaml') return 'Helm';
  if (/(^|\/)(k8s|kubernetes|manifests|deploy|helm)\//.test(rel) && /\.ya?ml$/.test(lower)) return 'Kubernetes';
  if (/nginx.*\.conf$/.test(lower)) return 'Nginx';
  if (lower === 'app.yaml' || lower === 'cloudbuild.yaml') return 'Google Cloud';
  if (lower === 'render.yaml') return 'Render';
  return null;
}
