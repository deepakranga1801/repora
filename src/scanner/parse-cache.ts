import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { shortHash } from '../utils/hash.js';
import type { WalkedFile } from './discovery/walk.js';
import { PARSER_VERSION, type ParsedFile } from './ir.js';

/** What earlier scans parsed, so that only changed files are parsed again. */

/**
 * Parse-cache key: the declared parser version plus a fingerprint of the parser code actually installed, so a
 * rebuilt or upgraded parser never reuses results produced by an older one.
 */
const CACHE_VERSION = (() => {
  try {
    const here = path.dirname(fileURLToPath(import.meta.url));
    const files = ['ir.js', 'worker.js', 'go-paths.js', ...fs.readdirSync(path.join(here, 'parsers')).filter((f) => f.endsWith('.js')).map((f) => `parsers/${f}`)].sort();
    const parts = files.map((f) => { const st = fs.statSync(path.join(here, f)); return `${f}:${st.size}:${Math.floor(st.mtimeMs)}`; });
    return `${PARSER_VERSION}+${shortHash(parts.join('|'), 12)}`;
  } catch {
    return PARSER_VERSION;
  }
})();

interface CacheFile {
  version: string;
  files: Record<string, { size: number; mtime: number; parsed: ParsedFile }>;
}

export class ParseCache {
  private readonly files: CacheFile['files'];

  /** Without a path, nothing is read or written. */
  constructor(private readonly file: string | null) {
    this.files = file ? readCache(file) : {};
  }

  /** The earlier result for a file that has not changed since. */
  get(f: WalkedFile): ParsedFile | undefined {
    const hit = this.files[f.rel];
    return hit && hit.size === f.size && hit.mtime === f.mtime ? hit.parsed : undefined;
  }

  save(walked: WalkedFile[], parsed: ParsedFile[]): void {
    if (!this.file) return;
    try {
      fs.mkdirSync(path.dirname(this.file), { recursive: true });
      const next: CacheFile = { version: CACHE_VERSION, files: {} };
      const meta = new Map(walked.map((f) => [f.rel, f]));
      for (const p of parsed) { const m = meta.get(p.path); if (m) next.files[p.path] = { size: m.size, mtime: m.mtime, parsed: p }; }
      fs.writeFileSync(this.file, JSON.stringify(next));
    } catch { /* cache is best-effort */ }
  }
}

function readCache(file: string): CacheFile['files'] {
  if (!fs.existsSync(file)) return {};
  try {
    const c = JSON.parse(fs.readFileSync(file, 'utf8')) as CacheFile;
    return c.version === CACHE_VERSION ? c.files : {};
  } catch {
    return {}; // ignore corrupt cache
  }
}
