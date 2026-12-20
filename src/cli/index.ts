#!/usr/bin/env node
/* RepoTopology CLI */
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { scanProject, TOOL_VERSION, type ScanOptions } from '../scanner/index.js';
import { ALL_FORMATS, writeExports, type ExportFormat } from '../renderer/exporter.js';
import { textSummary, architectureReport } from '../renderer/markdown.js';
import { compareProjectScans, defaultDirs, historyKeyFor } from '../sdk/index.js';
import { changeImpact, planFor, resolveNodeRef, searchGraph, traceDependencyPath, type ChangeImpact } from '../graph/query.js';
import { diffImpact, type ChangedFile, type DiffImpact } from '../graph/diff-impact.js';
import type { ImpactResult } from '../graph/impact.js';
import { explainNode, type Explanation } from '../graph/explain.js';
import { guideProject } from '../graph/guide.js';
import { CHANGE_KINDS, type ChangeKind } from '../graph/plan.js';
import { explainText, guideText, planText } from '../renderer/learn.js';
import { queryGraph } from '../graph/query-language.js';
import { checkRules, RULES_FILE } from '../graph/rules.js';
import { readJsonFile, readProjectRules, readRules } from '../scanner/rules-file.js';
import { rulesMarkdown, rulesSarif, rulesText } from '../renderer/rules.js';
import { SnapshotStore } from '../history/snapshots.js';
import { startMcpServer } from '../mcp/server.js';
import type { ArchitectureGraph, GraphNode, RulesReport } from '../graph/types.js';
import { generateHtml } from '../renderer/html.js';
import { safeFileName, SecurityError } from '../utils/paths.js';

const HELP = `RepoTopology ${TOOL_VERSION} — architecture universe for any repository (read-only static analysis)

Usage:
  repotopology scan <path> [options]          Scan and print a summary (or --format json|md)
  repotopology visualize <path> [options]     Scan and write a standalone interactive HTML universe
  repotopology report <path> [options]        Write Markdown/JSON/SVG reports (--formats)
  repotopology compare <path> [--base id] [--target id] [--format md|json]
  repotopology snapshots <path>               List recorded scans
  repotopology guide <path> [--area NAME]     What the project (or one area of it) is, and what to read first and why
  repotopology explain <path> <target>...     What a file, function or route does, in plain words
  repotopology plan <path> <request>          What a change would lead to: "add an endpoint to list invoices"
  repotopology search <path> <query>          Search symbols, files, routes
  repotopology trace <path> <from> <to>       Trace dependency paths between two nodes
  repotopology impact <path> <target>...      What may break if these files, symbols or routes change
  repotopology impact <path> --diff FILE      What may break because of a diff ("-" reads it from stdin)
  repotopology query <path> <query>           Find code by its properties and links (syntax: README, "Queries")
  repotopology check <path> [--rules FILE]    Check architecture rules (default: <path>/${RULES_FILE})
  repotopology mcp [--allow-root dir] [--output-dir dir]   Start the MCP server on stdio

Scan options:
  --ignore a,b,c          Extra ignore patterns (node_modules, .git, dist, build… are always ignored)
  --max-files N           Maximum files to scan (default 20000)
  --max-file-size BYTES   Skip parsing files larger than this (default 1048576)
  --depth N               Hierarchy depth 1-4 (domains, modules, files, functions; default 4)
  --no-gitignore          Do not apply .gitignore rules
  --no-default-ignores    Do not apply the built-in ignore list
  --follow-symlinks       Follow symlinks that stay inside the project root (default: skip all)
  --absolute-paths        Embed absolute paths (enables "Open source" editor links in the viewer)
  --no-cache              Disable the incremental parse cache
  --no-history            Do not record a snapshot
  --no-workers            Parse on the main thread
  --output-dir DIR        Output/history/cache root (default ./universe-output)
  --quiet                 No progress output

Output options:
  --format summary|json|md   scan: output format (default summary)
  --out PATH                 scan: write to file instead of stdout; visualize/report: output directory
  --formats a,b              report/visualize: ${ALL_FORMATS.join(', ')}, all
  --metrics                  visualize: also write health & dependency reports
  --view MODE                visualize: initial view (neural, universe, orbital, hierarchy, flow, deps, health, change)
  --max-distance N           impact: stop after N hops (1 = direct users only)
  --limit N                  search/impact/query: maximum lines per list
  --diff FILE                impact: a unified diff, such as the output of "git diff"
  --target REF               plan: the code to change (repeatable), instead of naming it in the request
  --change KIND              plan: add, edit, signature, remove or connect (default: taken from the request)
  --uses REF                 plan: code that the target is going to depend on
  --format text|json|md|sarif   check: output format (default text)
  --baseline FILE            check: ignore the violations recorded in this file
  --save-baseline FILE       check: record all current violations in this file
  --open                     visualize: open the HTML in the default browser

Examples:
  repotopology scan ./my-project
  repotopology visualize ./my-project --depth 4 --metrics
  repotopology visualize ./my-project --ignore node_modules,.git,dist,build
  repotopology plan ./my-project "add an endpoint to list invoices"
  repotopology plan ./my-project --target src/views/Home.tsx --uses src/db/client.ts
  repotopology scan ./my-project --format json > graph.json
  repotopology impact ./my-project src/models/User.ts
  git diff main | repotopology impact . --diff -
  repotopology query ./my-project "type:function complexity>15 tests=0 sort:complexity"
  repotopology check ./my-project --format sarif --out architecture.sarif
  repotopology mcp
`;

const BOOL_FLAGS = new Set(['metrics', 'open', 'quiet', 'no-gitignore', 'no-default-ignores', 'follow-symlinks', 'absolute-paths', 'no-cache', 'no-history', 'no-workers', 'help', 'version', 'json']);
interface Parsed { cmd: string; pos: string[]; flags: Record<string, string | boolean>; multi: Record<string, string[]> }
function parseArgs(argv: string[]): Parsed {
  const out: Parsed = { cmd: '', pos: [], flags: {}, multi: {} };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '-h') { out.flags.help = true; continue; }
    if (a === '-v') { out.flags.version = true; continue; }
    if (a.startsWith('--')) {
      let [k, v] = a.slice(2).split(/=(.*)/s, 2) as [string, string | undefined];
      if (v === undefined) {
        if (BOOL_FLAGS.has(k)) { out.flags[k] = true; continue; }
        v = argv[i + 1];
        if (v === undefined || v.startsWith('--')) throw new UsageError(`Option --${k} needs a value`);
        i++;
      }
      out.flags[k] = v;
      (out.multi[k] ??= []).push(v);
      continue;
    }
    if (!out.cmd) out.cmd = a; else out.pos.push(a);
  }
  return out;
}
class UsageError extends Error {}

const list = (v: string | boolean | undefined) => (typeof v === 'string' ? v.split(',').map((s) => s.trim()).filter(Boolean) : undefined);
const num = (v: string | boolean | undefined, name: string, min: number, max: number) => {
  if (v === undefined) return undefined;
  const n = Number(v);
  if (!Number.isInteger(n) || n < min || n > max) throw new UsageError(`--${name} must be an integer between ${min} and ${max}`);
  return n;
};

function scanOptions(p: Parsed, projectPath: string): ScanOptions & { outputDir: string } {
  const f = p.flags;
  const dirs = defaultDirs(typeof f['output-dir'] === 'string' ? f['output-dir'] : undefined);
  const quiet = !!f.quiet;
  let last = 0;
  return {
    projectPath,
    outputDir: dirs.outputDir,
    ignorePatterns: list(f.ignore),
    maxFiles: num(f['max-files'], 'max-files', 1, 1_000_000),
    maxFileSize: num(f['max-file-size'], 'max-file-size', 1024, 100 * 1024 * 1024),
    maxDepth: num(f.depth, 'depth', 1, 4),
    respectGitignore: !f['no-gitignore'],
    useDefaultIgnores: !f['no-default-ignores'],
    followSymlinks: !!f['follow-symlinks'],
    includeAbsolutePaths: !!f['absolute-paths'],
    cacheDir: f['no-cache'] ? false : dirs.cacheDir,
    historyDir: f['no-history'] ? false : dirs.historyDir,
    workers: !f['no-workers'],
    onProgress: quiet ? undefined : (stage, detail) => {
      const now = Date.now();
      if (now - last < 80 && stage === 'parse') return;
      last = now;
      process.stderr.write(`\r\x1b[2K  ⋯ ${stage}${detail ? ': ' + String(detail).slice(0, 70) : ''}`);
    },
  };
}
const doneProgress = (p: Parsed) => { if (!p.flags.quiet) process.stderr.write('\r\x1b[2K'); };

function writeFileSafe(file: string, content: string) {
  const abs = path.resolve(file);
  if (fs.existsSync(abs) && fs.lstatSync(abs).isSymbolicLink()) throw new SecurityError(`Refusing to overwrite symbolic link ${abs}`);
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  fs.writeFileSync(abs, content, 'utf8');
  return abs;
}

function parseFormats(v: string | boolean | undefined, d: ExportFormat[]): ExportFormat[] {
  const l = list(v);
  if (!l) return d;
  if (l.includes('all')) return [...ALL_FORMATS];
  const alias: Record<string, ExportFormat> = { md: 'architecture-md', markdown: 'architecture-md', architecture: 'architecture-md', dependencies: 'dependencies-md', deps: 'dependencies-md', health: 'health-md', flows: 'flows-md', flow: 'flows-md' };
  return l.map((x) => {
    const f = (alias[x] ?? x) as ExportFormat;
    if (!ALL_FORMATS.includes(f)) throw new UsageError(`Unknown format "${x}". Use: ${ALL_FORMATS.join(', ')}, all`);
    return f;
  });
}

function openFile(file: string) {
  const [cmd, args] = process.platform === 'win32' ? ['explorer.exe', [file]] : process.platform === 'darwin' ? ['open', [file]] : ['xdg-open', [file]];
  try { spawn(cmd, args, { detached: true, stdio: 'ignore', shell: false }).unref(); } catch { /* ignore */ }
}

/** Runs one subcommand; resolves to the exit code, or -1 to keep the process running. */
type Command = (p: Parsed) => Promise<number> | number;

const text = (v: string | boolean | undefined): string | undefined => (typeof v === 'string' ? v : undefined);
const print = (content: string): void => { process.stdout.write(content + '\n'); };

function projectPath(p: Parsed): string {
  if (!p.pos[0]) throw new UsageError(`"${p.cmd}" needs a project path`);
  return p.pos[0];
}

/** Scans the project named on the command line, clearing the progress line afterwards. */
async function scanFrom(p: Parsed, opts: ScanOptions): Promise<ArchitectureGraph> {
  const g = await scanProject(opts);
  doneProgress(p);
  return g;
}

function renderScan(g: ArchitectureGraph, format: string): string {
  switch (format) {
    case 'json': return JSON.stringify(g, null, 1);
    case 'md': return architectureReport(g);
    case 'summary': return textSummary(g);
    default: throw new UsageError('--format must be summary, json or md');
  }
}

const scanCommand: Command = async (p) => {
  const g = await scanFrom(p, scanOptions(p, projectPath(p)));
  const content = renderScan(g, text(p.flags.format) ?? (p.flags.json ? 'json' : 'summary'));
  const out = text(p.flags.out);
  if (out === undefined) print(content);
  else console.error(`wrote ${writeFileSafe(out, content)}`);
  return 0;
};

/** --out when given, otherwise the configured output root. */
function exportDir(p: Parsed, fallback: string): string {
  const out = text(p.flags.out);
  return out === undefined ? fallback : path.resolve(out);
}

function visualizeFormats(p: Parsed): ExportFormat[] {
  const formats = parseFormats(p.flags.formats, ['html', 'json']);
  return p.flags.metrics ? [...new Set<ExportFormat>([...formats, 'health-md', 'dependencies-md'])] : formats;
}

function initialView(p: Parsed): string | undefined {
  const view = text(p.flags.view);
  if (view && !/^(neural|universe|orbital|hierarchy|flow|deps|health|change)$/.test(view)) throw new UsageError('--view must be one of neural, universe, orbital, hierarchy, flow, deps, health, change');
  return view;
}

const visualizeCommand: Command = async (p) => {
  const opts = scanOptions(p, projectPath(p));
  const outputDir = exportDir(p, opts.outputDir);
  const g = await scanFrom(p, opts);
  const formats = visualizeFormats(p);
  const view = initialView(p);
  const html = formats.includes('html');
  // the HTML is written here rather than by writeExports so that it can carry the initial view
  const res = writeExports(g, { outputDir, formats: formats.filter((f) => f !== 'html') });
  const htmlPath = path.join(res.outputDir, `${safeFileName(g.project.name)}.universe.html`);
  if (html) writeFileSafe(htmlPath, generateHtml(g, { view }));
  console.log(textSummary(g));
  console.log('');
  if (html) console.log(`  ✦ Universe: ${htmlPath}`);
  for (const f of res.files) console.log(`  · ${f.format.padEnd(16)} ${f.path}`);
  if (html && p.flags.open) openFile(htmlPath);
  return 0;
};

const reportCommand: Command = async (p) => {
  const opts = scanOptions(p, projectPath(p));
  const outputDir = exportDir(p, opts.outputDir);
  const g = await scanFrom(p, opts);
  const res = writeExports(g, { outputDir, formats: parseFormats(p.flags.formats ?? p.flags.type, ['architecture-md', 'dependencies-md', 'health-md', 'flows-md']) });
  for (const f of res.files) console.log(`${f.format.padEnd(16)} ${f.path}`);
  return 0;
};

const compareCommand: Command = (p) => {
  const { historyDir } = defaultDirs(text(p.flags['output-dir']));
  const r = compareProjectScans(projectPath(p), { historyDir, baseId: text(p.flags.base), targetId: text(p.flags.target) });
  print(p.flags.format === 'json' ? JSON.stringify(r.diff, null, 1) : r.markdown);
  return 0;
};

const snapshotsCommand: Command = (p) => {
  const { historyDir } = defaultDirs(text(p.flags['output-dir']));
  const key = historyKeyFor(historyDir, projectPath(p));
  if (!key) { console.log('No snapshots recorded for this project yet.'); return 0; }
  for (const s of new SnapshotStore(historyDir).list(key)) console.log(`${s.id}  ${s.createdAt}  score ${s.score}  files ${s.files}`);
  return 0;
};

function searchHitLine(h: ReturnType<typeof searchGraph>[number]): string {
  const location = h.path ? `  (${h.path}${h.line ? ':' + h.line : ''})` : '';
  return `${h.kind === 'symbol' ? h.type : h.kind}`.padEnd(12) + ` ${h.name}  —  ${h.breadcrumb.join(' › ')}${location}`;
}

const searchCommand: Command = async (p) => {
  const q = p.pos.slice(1).join(' ');
  if (!q) throw new UsageError('search needs a query');
  const g = await scanFrom(p, { ...scanOptions(p, projectPath(p)), historyDir: false });
  for (const h of searchGraph(g, q, { limit: num(p.flags.limit, 'limit', 1, 500) ?? 25 })) console.log(searchHitLine(h));
  return 0;
};

function printTracedPath(traced: ReturnType<typeof traceDependencyPath>['paths'][number], i: number): void {
  console.log(`Path ${i + 1}:`);
  traced.nodes.forEach((n, j) => {
    console.log(`  ${j ? '↳' : '•'} ${n.name}${n.path ? `  (${n.path})` : ''}`);
    const e = traced.edges[j];
    if (e) console.log(`      ${e.type} [${e.certainty}] ${e.evidence}`);
  });
}

const traceCommand: Command = async (p) => {
  const [, from, to] = p.pos;
  if (!from || !to) throw new UsageError('trace needs <path> <from> <to>');
  const g = await scanFrom(p, { ...scanOptions(p, projectPath(p)), historyDir: false });
  const r = traceDependencyPath(g, from, to);
  if (p.flags.format === 'json') { console.log(JSON.stringify(r, null, 1)); return 0; }
  if (!r.paths.length) { console.log(r.note ?? 'No path found.'); return 1; }
  r.paths.forEach(printTracedPath);
  return 0;
};

const count = (n: number, one: string): string => `${n} ${one}${n === 1 ? '' : 's'}`;
const mark = (certainty: string): string => (certainty === 'inferred' ? '  [inferred]' : '');

function printList(title: string, lines: string[], limit: number): void {
  if (!lines.length) return;
  console.log(`\n${title} (${lines.length})`);
  for (const line of lines.slice(0, limit)) console.log(`  ${line}`);
  if (lines.length > limit) console.log(`  …and ${lines.length - limit} more (raise --limit to see them)`);
}

function affectedLine(a: ChangeImpact['affected'][number]): string {
  const where = a.path && a.path !== a.name && a.kind !== 'file' ? `  (${a.path}${a.line ? ':' + a.line : ''})` : '';
  return `${a.kind === 'file' ? a.path : a.name}${where}${mark(a.certainty)}\n      ${a.via.type}: ${a.via.evidence}`;
}

function printReferences(r: ChangeImpact): void {
  for (const a of r.ambiguous) console.log(`Note: ${a.similarOnly ? `nothing is named "${a.ref}" exactly; using` : `"${a.ref}" has several matches; using`} ${a.used}${a.others.length ? `\n  also: ${a.others.join(', ')}` : ''}`);
  for (const ref of r.unresolved) console.log(`Note: nothing matches "${ref}"`);
  console.log(`Changing ${r.targets.map((t) => (t.kind === 'file' ? t.path : t.path ? `${t.name} (${t.path})` : t.name)).join(', ')}`);
}

function changedFileLine(f: ChangedFile): string {
  const names = f.symbols.map((id) => id.slice(id.indexOf('#') + 1)).join(', ');
  const what = f.wholeFile ? `the whole file${names ? `, including ${names}` : ''}` : names || 'only comments, imports or blank lines, so no effect is followed';
  return `${f.path}  [${f.status}]  ${what}`;
}

function printDiff(r: DiffImpact, limit: number): void {
  printList('Changed', r.changed.map(changedFileLine), limit);
  printList('In the diff but not in the scan, so their effect is unknown', r.notInProject.map((f) => `${f.path}  [${f.status}]`), limit);
  if (r.targets.length) console.log('\nThis diff');
}

function printImpact(r: ImpactResult, limit: number): void {
  const s = r.summary;
  console.log(s.files || s.symbols
    ? `may affect ${s.files} of ${count(s.projectFiles, 'file')} (${s.directFiles} directly), ${count(s.routes, 'route')} and ${count(s.pages, 'page')}`
    : 'affects nothing else that the scan can see');
  const direct = r.affected.filter((a) => a.distance === 1);
  const named = new Set(direct.filter((a) => a.kind !== 'file').map((a) => a.path)); // a file adds nothing once its functions are listed
  printList('Direct users', direct.filter((a) => a.kind !== 'file' || !named.has(a.path)).map(affectedLine), limit);
  printList('Other files reached', r.files.filter((f) => f.distance > 1).map((f) => `${f.path}  ${f.distance} hops${mark(f.certainty)}`), limit);
  printList('Routes', r.routes.map((x) => `${x.name}  (${x.path})${mark(x.certainty)}`), limit);
  printList('Pages', r.pages.map((x) => `${x.route ? `${x.route}  (${x.path})` : x.path}${mark(x.certainty)}`), limit);
  printList('Tests to run', r.tests.map((t) => `${t.path}  ${t.reason}${mark(t.certainty)}`), limit);
  printList('Check by hand: these import the file, but how they use it is unclear', r.unresolvedImporters.map((f) => f.path), limit);
  console.log(`\n${r.note}`);
}

/** Reads a diff from a file, or from standard input for "-". */
function readDiff(source: string): string {
  if (source !== '-' && !fs.existsSync(source)) throw new UsageError(`--diff: file not found: ${source}`);
  const raw = fs.readFileSync(source === '-' ? 0 : source);
  // PowerShell 5 writes UTF-16 when it redirects output to a file
  return raw[0] === 0xff && raw[1] === 0xfe ? raw.toString('utf16le') : raw.toString('utf8');
}

async function diffCommand(p: Parsed, source: string, limit: number, maxDistance: number | undefined): Promise<number> {
  if (p.pos.length > 1) throw new UsageError('impact takes either targets or --diff, not both');
  const diff = readDiff(source);
  const r = diffImpact(await scanFrom(p, { ...scanOptions(p, projectPath(p)), historyDir: false }), diff, { maxDistance });
  if (p.flags.format === 'json' || p.flags.json) { print(JSON.stringify(r, null, 1)); return 0; }
  if (!r.changed.length && !r.notInProject.length) { console.log('The diff changes no files.'); return 0; }
  printDiff(r, limit);
  if (r.targets.length) printImpact(r, limit);
  else console.log('\nNothing to follow: no scanned code changed.');
  return 0;
}

const impactCommand: Command = async (p) => {
  const targets = p.pos.slice(1), diff = text(p.flags.diff);
  if (!targets.length && !diff) throw new UsageError('impact needs <path> and at least one file, symbol or route, or --diff');
  const limit = num(p.flags.limit, 'limit', 1, 100_000) ?? 25;
  const maxDistance = num(p.flags['max-distance'], 'max-distance', 1, 1000);
  if (diff) return diffCommand(p, diff, limit, maxDistance);
  const g = await scanFrom(p, { ...scanOptions(p, projectPath(p)), historyDir: false });
  const r = changeImpact(g, targets, { maxDistance });
  if (p.flags.format === 'json' || p.flags.json) print(JSON.stringify(r, null, 1));
  else if (r.targets.length) { printReferences(r); printImpact(r, limit); }
  else console.log(`Nothing in the project matches ${targets.map((t) => `"${t}"`).join(', ')}.`);
  return r.targets.length ? 0 : 1;
};

const wantsJson = (p: Parsed): boolean => p.flags.format === 'json' || !!p.flags.json;

const guideCommand: Command = async (p) => {
  const guide = guideProject(await scanFrom(p, { ...scanOptions(p, projectPath(p)), historyDir: false }), text(p.flags.area));
  print(wantsJson(p) ? JSON.stringify(guide, null, 1) : guideText(guide));
  return 0;
};

const explainCommand: Command = async (p) => {
  const refs = p.pos.slice(1);
  if (!refs.length) throw new UsageError('explain needs <path> and at least one file, function or route');
  const g = await scanFrom(p, { ...scanOptions(p, projectPath(p)), historyDir: false });
  const found = refs.map((ref) => explainNode(g, resolveNodeRef(g, ref) ?? ''));
  if (wantsJson(p)) print(JSON.stringify(found.filter(Boolean), null, 1));
  else print(found.map((x: Explanation | undefined, i) => (x ? explainText(x) : `Nothing in the project matches "${refs[i]}".`)).join('\n\n'));
  return found.every(Boolean) ? 0 : 1;
};

const planCommand: Command = async (p) => {
  const request = p.pos.slice(1).join(' '), targets = p.multi.target ?? [], change = text(p.flags.change), uses = text(p.flags.uses);
  if (!request && !targets.length) throw new UsageError('plan needs <path> and a request such as "add an endpoint to list invoices", or --target');
  if (change !== undefined && !CHANGE_KINDS.includes(change as ChangeKind)) throw new UsageError(`--change must be one of ${CHANGE_KINDS.join(', ')}`);
  const limit = num(p.flags.limit, 'limit', 1, 100_000) ?? 25;
  const g = await scanFrom(p, { ...scanOptions(p, projectPath(p)), historyDir: false });
  const r = planFor(g, { text: request, targets, change: change as ChangeKind | undefined, uses });
  if (r.unresolved.length) { console.error(`Nothing in the project matches ${r.unresolved.map((x) => `"${x}"`).join(', ')}.`); return 1; }
  print(wantsJson(p) ? JSON.stringify(r, null, 1) : planText(r, limit));
  return r.steps.length ? 0 : 1;
};

function queryLine(n: GraphNode): string {
  const m = n.metrics;
  const facts = [m.loc ? count(m.loc, 'line') : '', m.complexity ? `complexity ${m.complexity}` : '', `used by ${m.fanIn}`, `uses ${m.fanOut}`].filter(Boolean).join(', ');
  const where = n.kind === 'symbol' ? `  (${n.path}${n.line ? ':' + n.line : ''})` : '';
  return `${(n.kind === 'symbol' ? n.type : n.kind).padEnd(12)} ${n.kind === 'file' ? n.path : n.name}${where}  ${facts}`;
}

const queryCommand: Command = async (p) => {
  const q = p.pos.slice(1).join(' ');
  if (!q) throw new UsageError('query needs <path> and a query, such as "type:function complexity>15"');
  const limit = num(p.flags.limit, 'limit', 1, 100_000) ?? 50;
  const g = await scanFrom(p, { ...scanOptions(p, projectPath(p)), maxDepth: 4, historyDir: false });
  const r = queryGraph(g, q, limit);
  if (r.error) throw new UsageError(r.error);
  if (p.flags.format === 'json' || p.flags.json) { print(JSON.stringify(r, null, 1)); return 0; }
  for (const n of r.nodes) console.log(queryLine(n));
  console.log(`${r.nodes.length ? '\n' : ''}${count(r.total, 'match').replace(/matchs$/, 'matches')}${r.total > r.nodes.length ? `, ${r.nodes.length} shown` : ''}`);
  return 0;
};

function renderRules(r: RulesReport, format: string): string {
  switch (format) {
    case 'text': return rulesText(r);
    case 'json': return JSON.stringify(r, null, 1);
    case 'md': return rulesMarkdown(r);
    case 'sarif': return rulesSarif(r, { name: 'repotopology', version: TOOL_VERSION });
    default: throw new UsageError('--format must be text, json, md or sarif');
  }
}

function readBaseline(file: string | undefined): string[] {
  if (file === undefined) return [];
  const ids = (readJsonFile(file) as { accepted?: unknown } | null)?.accepted;
  if (!Array.isArray(ids)) throw new Error(`${file} is not a baseline: "accepted" is missing. Create one with --save-baseline.`);
  return ids.map(String);
}

/** Exits with 1 when a rule with severity "error" is broken, so that a build can fail on it. */
const checkCommand: Command = async (p) => {
  const root = projectPath(p), file = text(p.flags.rules), save = text(p.flags['save-baseline']), format = text(p.flags.format) ?? 'text';
  const rules = file === undefined ? readProjectRules(path.resolve(root)) : readRules(file);
  if (!rules) throw new UsageError(`${root} has no ${RULES_FILE}. Create one, for example:\n  { "rules": [{ "name": "ui-without-db", "from": "domain:Components", "mustNotUse": "domain:Database" }] }`);
  const accepted = readBaseline(text(p.flags.baseline));
  const g = await scanFrom(p, { ...scanOptions(p, root), maxDepth: 4, historyDir: false });
  const r = checkRules(g, rules, { file: file === undefined ? RULES_FILE : path.basename(file), accepted: save === undefined ? accepted : [], limit: Infinity });
  if (save !== undefined) {
    console.error(`wrote ${writeFileSafe(save, JSON.stringify({ accepted: r.violations.map((v) => v.id).sort() }, null, 1) + '\n')}: ${count(r.violations.length, 'accepted violation')}`);
    return 0;
  }
  const content = renderRules(r, format), out = text(p.flags.out);
  if (out === undefined) print(content);
  else console.error(`wrote ${writeFileSafe(out, content)}`);
  return r.passed ? 0 : 1;
};

const mcpCommand: Command = (p) => {
  const allowedRoots = (p.multi['allow-root'] ?? []).flatMap((x) => list(x) ?? []);
  startMcpServer({ allowedRoots, outputDir: text(p.flags['output-dir']) });
  return -1;
};

const COMMANDS = new Map<string, Command>([
  ['scan', scanCommand], ['visualize', visualizeCommand], ['report', reportCommand], ['compare', compareCommand],
  ['snapshots', snapshotsCommand], ['search', searchCommand], ['trace', traceCommand], ['impact', impactCommand], ['query', queryCommand], ['guide', guideCommand], ['explain', explainCommand], ['plan', planCommand], ['check', checkCommand], ['mcp', mcpCommand],
]);

async function main(argv: string[]): Promise<number> {
  const p = parseArgs(argv);
  if (p.flags.version) { console.log(TOOL_VERSION); return 0; }
  if (p.flags.help || !p.cmd || p.cmd === 'help') { console.log(HELP); return p.cmd || p.flags.help ? 0 : 2; }
  const command = COMMANDS.get(p.cmd);
  if (!command) throw new UsageError(`Unknown command "${p.cmd}". Run with --help.`);
  return command(p);
}

main(process.argv.slice(2)).then((code) => { if (code >= 0) process.exitCode = code; }, (e: Error) => {
  process.stderr.write('\r\x1b[2K');
  if (e instanceof UsageError) { console.error(`error: ${e.message}\n\nRun "repotopology --help" for usage.`); process.exitCode = 2; return; }
  console.error(`error: ${e instanceof SecurityError ? 'security: ' : ''}${e.message}`);
  if (process.env.UNIVERSE_DEBUG) console.error(e.stack);
  process.exitCode = 1;
});
