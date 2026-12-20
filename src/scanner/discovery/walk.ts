import fs from 'node:fs';
import path from 'node:path';
import { IgnoreMatcher, DEFAULT_IGNORES, parseGitignore } from '../../utils/ignore.js';
import { isWithin, realpathSafe, toPosix } from '../../utils/paths.js';
import type { Language } from '../ir.js';

export interface WalkOptions {
  ignorePatterns?: string[];
  useDefaultIgnores?: boolean;
  respectGitignore?: boolean;
  maxFiles?: number;
  maxFileSize?: number;
  scanDepth?: number;
  followSymlinks?: boolean;
}

export interface WalkedFile {
  rel: string;
  abs: string;
  size: number;
  mtime: number;
  language: Language;
  oversized: boolean;
}

export interface WalkResult {
  files: WalkedFile[];
  skippedAssets: number;
  skippedSymlinks: string[];
  oversized: string[];
  truncated: boolean;
  ignoredDirs: number;
  warnings: string[];
  totalBytes: number;
}

const EXT_LANG: Record<string, Language> = {
  '.ts': 'typescript', '.tsx': 'typescript', '.mts': 'typescript', '.cts': 'typescript',
  '.js': 'javascript', '.jsx': 'javascript', '.mjs': 'javascript', '.cjs': 'javascript',
  '.vue': 'vue', '.svelte': 'svelte', '.py': 'python', '.php': 'php', '.java': 'java', '.kt': 'kotlin',
  '.go': 'go', '.rb': 'ruby', '.rake': 'ruby', '.cs': 'csharp', '.dart': 'dart', '.rs': 'rust',
  '.c': 'c', '.h': 'c', '.cc': 'cpp', '.cpp': 'cpp', '.cxx': 'cpp', '.c++': 'cpp', '.hpp': 'cpp', '.hh': 'cpp', '.hxx': 'cpp', '.inl': 'cpp', '.ipp': 'cpp', '.tpp': 'cpp',
  '.prisma': 'prisma', '.sql': 'sql', '.css': 'css', '.scss': 'css', '.sass': 'css', '.less': 'css',
  '.html': 'html', '.htm': 'html', '.erb': 'erb', '.json': 'json', '.yaml': 'yaml', '.yml': 'yaml',
  '.toml': 'toml', '.xml': 'xml', '.csproj': 'xml', '.gradle': 'other', '.tf': 'terraform', '.sh': 'shell',
  '.graphql': 'graphql', '.gql': 'graphql', '.ini': 'other', '.cfg': 'other', '.conf': 'other',
};

const SPECIAL_NAMES: Record<string, Language> = {
  dockerfile: 'docker', 'docker-compose.yml': 'yaml', 'docker-compose.yaml': 'yaml', procfile: 'other',
  makefile: 'other', jenkinsfile: 'other', gemfile: 'ruby', rakefile: 'ruby', artisan: 'php',
  '.env': 'env', 'go.mod': 'other', 'requirements.txt': 'other', 'pipfile': 'toml', '.gitlab-ci.yml': 'yaml',
};

export function languageFor(rel: string): Language | null {
  const base = path.posix.basename(rel).toLowerCase();
  if (base.endsWith('.blade.php')) return 'blade';
  if (base.startsWith('.env')) return 'env';
  if (base.startsWith('dockerfile')) return 'docker';
  if (SPECIAL_NAMES[base]) return SPECIAL_NAMES[base];
  if (base.endsWith('.d.ts')) return 'typescript';
  const ext = path.posix.extname(base);
  return EXT_LANG[ext] ?? null;
}

/**
 * Read-only, symlink-safe directory walk. Never follows links outside the root, never reads
 * file contents (only stats), and enforces file-count, file-size and depth limits.
 */
export function walkProject(root: string, opts: WalkOptions = {}): WalkResult {
  return new Walker(realpathSafe(root), opts).run();
}

/** What a directory entry stands for, after following a link. */
interface Target { abs: string; isDir: boolean; isFile: boolean }

class Walker {
  private readonly maxFiles: number;
  private readonly maxSize: number;
  private readonly maxDepth: number;
  private readonly matcher: IgnoreMatcher;
  private readonly visited: Set<string>;
  private readonly stack: { abs: string; depth: number }[];
  private readonly res: WalkResult = {
    files: [], skippedAssets: 0, skippedSymlinks: [], oversized: [], truncated: false, ignoredDirs: 0,
    warnings: [], totalBytes: 0,
  };

  constructor(private readonly root: string, private readonly opts: WalkOptions) {
    this.maxFiles = opts.maxFiles ?? 20000;
    this.maxSize = opts.maxFileSize ?? 1024 * 1024;
    this.maxDepth = opts.scanDepth ?? 40;
    this.matcher = ignoreRules(root, opts);
    this.visited = new Set([root.toLowerCase()]);
    this.stack = [{ abs: root, depth: 0 }];
  }

  run(): WalkResult {
    while (this.stack.length) {
      const { abs, depth } = this.stack.pop()!;
      for (const ent of this.entriesOf(abs)) this.visit(ent, path.join(abs, ent.name), depth);
    }
    this.addLimitWarnings();
    this.res.files.sort((a, b) => a.rel.localeCompare(b.rel));
    return this.res;
  }

  private relative(abs: string): string { return toPosix(path.relative(this.root, abs)); }

  private entriesOf(dir: string): fs.Dirent[] {
    try {
      return fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
    } catch (e) {
      this.res.warnings.push(`Cannot read directory ${this.relative(dir) || '.'}: ${(e as Error).message}`);
      return [];
    }
  }

  private visit(ent: fs.Dirent, abs: string, depth: number): void {
    const rel = this.relative(abs);
    if (this.matcher.ignores(rel)) {
      if (ent.isDirectory()) this.res.ignoredDirs++;
      return;
    }
    const target = ent.isSymbolicLink() ? this.follow(abs) : { abs, isDir: ent.isDirectory(), isFile: ent.isFile() };
    if (!target) this.res.skippedSymlinks.push(rel);
    else if (target.isDir) this.enter(target.abs, rel, depth + 1);
    else if (target.isFile) this.addFile(target.abs, rel);
  }

  /** The end of a link, unless links are not followed, it is broken, or it leaves the project. */
  private follow(link: string): Target | undefined {
    const real = realpathSafe(link);
    if (!this.opts.followSymlinks || !isWithin(this.root, real)) return undefined;
    try {
      const st = fs.statSync(real);
      return { abs: real, isDir: st.isDirectory(), isFile: st.isFile() };
    } catch { return undefined; }
  }

  private enter(dir: string, rel: string, depth: number): void {
    if (depth > this.maxDepth) {
      this.res.warnings.push(`Directory depth limit (${this.maxDepth}) reached at ${rel}`);
      return;
    }
    const key = realpathSafe(dir).toLowerCase();
    if (this.visited.has(key)) return; // links can form a loop
    this.visited.add(key);
    this.stack.push({ abs: dir, depth });
  }

  private addFile(abs: string, rel: string): void {
    const { res } = this, language = languageFor(rel);
    if (!language) { res.skippedAssets++; return; }
    if (res.files.length >= this.maxFiles) { res.truncated = true; return; }
    let st: fs.Stats;
    try { st = fs.statSync(abs); } catch { return; }
    const oversized = st.size > this.maxSize;
    if (oversized) res.oversized.push(rel);
    res.totalBytes += st.size;
    res.files.push({ rel, abs, size: st.size, mtime: st.mtimeMs, language, oversized });
  }

  private addLimitWarnings(): void {
    const { warnings, truncated, skippedSymlinks, oversized } = this.res;
    if (truncated) warnings.push(`File limit reached: only the first ${this.maxFiles} files were scanned (raise --max-files).`);
    if (skippedSymlinks.length) warnings.push(`${skippedSymlinks.length} symbolic link(s) skipped (not followed outside the project root).`);
    if (oversized.length) warnings.push(`${oversized.length} file(s) exceed the ${Math.round(this.maxSize / 1024)} KB size limit and were not parsed.`);
  }
}

function ignoreRules(root: string, opts: WalkOptions): IgnoreMatcher {
  const matcher = new IgnoreMatcher([...(opts.useDefaultIgnores === false ? [] : DEFAULT_IGNORES), ...(opts.ignorePatterns ?? [])]);
  if (opts.respectGitignore === false) return matcher;
  const file = path.join(root, '.gitignore');
  try {
    if (fs.statSync(file).isFile()) for (const p of parseGitignore(fs.readFileSync(file, 'utf8'))) matcher.add(p);
  } catch { /* no gitignore */ }
  return matcher;
}
