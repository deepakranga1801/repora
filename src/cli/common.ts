/* What every command shares: arguments, scan settings, and reading and writing files. */
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { scanProject, type ScanOptions } from '../scanner/index.js';
import { defaultDirs } from '../sdk/index.js';
import type { ArchitectureGraph } from '../graph/types.js';
import { collectCode, type ProjectCode } from '../scanner/source-code.js';
import { SecurityError } from '../utils/paths.js';

const BOOL_FLAGS = new Set(['metrics', 'open', 'quiet', 'no-gitignore', 'no-default-ignores', 'follow-symlinks', 'absolute-paths', 'no-cache', 'no-history', 'no-workers', 'help', 'version', 'json', 'global', 'dry-run', 'remove', 'print', 'include-code']);
export interface Parsed { cmd: string; pos: string[]; flags: Record<string, string | boolean>; multi: Record<string, string[]> }
export function parseArgs(argv: string[]): Parsed {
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
export class UsageError extends Error {}

export const list = (v: string | boolean | undefined) => (typeof v === 'string' ? v.split(',').map((s) => s.trim()).filter(Boolean) : undefined);
export const num = (v: string | boolean | undefined, name: string, min: number, max: number) => {
  if (v === undefined) return undefined;
  const n = Number(v);
  if (!Number.isInteger(n) || n < min || n > max) throw new UsageError(`--${name} must be an integer between ${min} and ${max}`);
  return n;
};

export function scanOptions(p: Parsed, projectPath: string): ScanOptions & { outputDir: string } {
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
/** The code to put into the page, if --include-code asks for it, with a note for whoever is going to share the file. */
export function codeFor(p: Parsed, opts: ScanOptions, g: ArchitectureGraph): ProjectCode | undefined {
  return p.flags['include-code'] ? collectCode(opts.projectPath, g, { maxFileSize: opts.maxFileSize }) : undefined;
}
export function codeNote(code: ProjectCode): string {
  const removed = Object.values(code.removed).reduce((a, b) => a + b, 0);
  return `The page holds the source code of ${count(Object.keys(code.files).length, 'file')}${code.leftOut ? ` (${code.leftOut} left out: settings, data or too large)` : ''}. ${removed ? `${count(removed, 'likely secret')} removed` : 'No secrets were recognised'}; this check cannot find every secret.\n  Share the file only with people who may read the code.`;
}
export const doneProgress = (p: Parsed) => { if (!p.flags.quiet) process.stderr.write('\r\x1b[2K'); };

export function writeFileSafe(file: string, content: string) {
  const abs = path.resolve(file);
  if (fs.existsSync(abs) && fs.lstatSync(abs).isSymbolicLink()) throw new SecurityError(`Refusing to overwrite symbolic link ${abs}`);
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  fs.writeFileSync(abs, content, 'utf8');
  return abs;
}

/** Runs one subcommand; resolves to the exit code, or -1 to keep the process running. */
export type Command = (p: Parsed) => Promise<number> | number;

export const text = (v: string | boolean | undefined): string | undefined => (typeof v === 'string' ? v : undefined);
export const print = (content: string): void => { process.stdout.write(content + '\n'); };

export function projectPath(p: Parsed): string {
  if (!p.pos[0]) throw new UsageError(`"${p.cmd}" needs a project path`);
  return p.pos[0];
}

/** Scans the project named on the command line, clearing the progress line afterwards. */
export async function scanFrom(p: Parsed, opts: ScanOptions): Promise<ArchitectureGraph> {
  const g = await scanProject(opts);
  doneProgress(p);
  return g;
}

export const wantsJson = (p: Parsed): boolean => p.flags.format === 'json' || !!p.flags.json;
export const count = (n: number, one: string): string => `${n} ${one}${n === 1 ? '' : 's'}`;

/** Reads a diff from a file, or from standard input for "-". */
export function readDiff(source: string): string {
  if (source !== '-' && !fs.existsSync(source)) throw new UsageError(`--diff: file not found: ${source}`);
  const raw = fs.readFileSync(source === '-' ? 0 : source);
  // PowerShell 5 writes UTF-16 when it redirects output to a file
  return raw[0] === 0xff && raw[1] === 0xfe ? raw.toString('utf16le') : raw.toString('utf8');
}

export function openFile(file: string) {
  const [cmd, args] = process.platform === 'win32' ? ['explorer.exe', [file]] : process.platform === 'darwin' ? ['open', [file]] : ['xdg-open', [file]];
  try { spawn(cmd, args, { detached: true, stdio: 'ignore', shell: false }).unref(); } catch { /* ignore */ }
}
