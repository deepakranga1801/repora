import { analyzeImpact, type ImpactOptions, type ImpactResult } from './impact.js';
import type { ArchitectureGraph, GraphNode } from './types.js';

/**
 * Impact of a set of edits, read from a unified diff such as the output of `git diff`. The scanned project must
 * contain the edits already: line numbers are those of the new version.
 */

export interface DiffFile {
  path: string;
  status: 'modified' | 'added' | 'deleted' | 'renamed';
  /** The changed text with its line in the new version. Text that was `removed` without a replacement stood before that line. */
  lines: { line: number; text: string; removed?: boolean }[];
}

export interface ChangedFile {
  path: string;
  status: DiffFile['status'];
  /** Functions, methods and classes whose lines changed. */
  symbols: string[];
  /** Code outside all of them changed, or the file was renamed, so the whole file counts as changed. */
  wholeFile: boolean;
}

export interface DiffImpact extends ImpactResult {
  changed: ChangedFile[];
  /** Files of the diff that the scan does not know: deleted, ignored, or of a kind that is not scanned. */
  notInProject: { path: string; status: DiffFile['status'] }[];
}

const MAX_DIFF_FILES = 5000;

// ---------------------------------------------------------------- reading the diff

/** Reads a path as git writes it: in quotes, with octal bytes, when it has unusual characters. */
function diffPath(raw: string): string | undefined {
  let p = raw.replace(/\t.*$/, '').trim();
  if (p.startsWith('"')) {
    const bytes = p.slice(1, -1).replace(/\\([0-7]{3})|\\(.)/g, (_, octal: string | undefined, c: string) => (octal ? String.fromCharCode(parseInt(octal, 8)) : c));
    p = Buffer.from(bytes, 'latin1').toString('utf8');
  }
  return p === '/dev/null' ? undefined : p.replace(/^[abciow]\//, '');
}

class DiffReader {
  readonly files: DiffFile[] = [];
  private file: DiffFile | undefined;
  private old: string | undefined;
  private line = 0;
  private oldLeft = 0;
  private newLeft = 0;

  read(text: string): void {
    if (this.file && (this.oldLeft > 0 || this.newLeft > 0)) this.hunkLine(this.file, text); // here, "--- x" is a removed line
    else if (text.startsWith('--- ')) this.old = diffPath(text.slice(4));
    else if (text.startsWith('+++ ')) this.startFile(diffPath(text.slice(4)));
    else if (text.startsWith('rename to ')) this.add({ path: diffPath(text.slice(10)) ?? '', status: 'renamed', lines: [] });
    else this.startHunk(text);
  }

  private add(file: DiffFile | undefined): void {
    this.file = file;
    if (file) this.files.push(file);
    if (this.files.length > MAX_DIFF_FILES) throw new Error(`The diff changes more than ${MAX_DIFF_FILES} files`);
  }

  private startFile(now: string | undefined): void {
    if (this.file?.status === 'renamed' && this.file.path === now) return; // "rename to" announced it already
    const path = now ?? this.old;
    this.add(path === undefined ? undefined : { path, status: !now ? 'deleted' : this.old ? 'modified' : 'added', lines: [] });
  }

  private startHunk(text: string): void {
    const hunk = text.match(/^@@ -\d+(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/);
    if (!hunk) return;
    this.oldLeft = Number(hunk[1] ?? 1);
    this.newLeft = Number(hunk[3] ?? 1);
    this.line = Number(hunk[2]) + (this.newLeft ? 0 : 1); // a hunk without new lines names the line before it
  }

  private hunkLine({ lines }: DiffFile, text: string): void {
    const sign = text[0] ?? ' ';
    if (sign === '\\') return; // "\ No newline at end of file"
    if (sign === '-') lines.push({ line: this.line, text: text.slice(1), removed: true });
    if (sign === '+') {
      for (let i = lines.length - 1; lines[i]?.removed && lines[i].line === this.line; i--) delete lines[i].removed; // replaced
      lines.push({ line: this.line, text: text.slice(1) });
    }
    if (sign !== '+') this.oldLeft--;
    if (sign !== '-') { this.newLeft--; this.line++; }
  }
}

export function parseDiff(diff: string): DiffFile[] {
  const reader = new DiffReader();
  for (const text of diff.split(/\r?\n/)) reader.read(text);
  return reader.files;
}

// ---------------------------------------------------------------- what changed in the project

/** Lines that change nothing for other code: blank ones, comments, imports and closing brackets. */
const NO_EFFECT = /^\s*(?:$|\/\/|\/?\*|#(?!define|if|include)|<!--|import\b|from\s+\S+\s+import\b|export\s+\*?\{?.*\bfrom\b|use\s+[\w\\:]+|package\s|[)\]}>;,\s]+$)/;

/**
 * A diff of a whole repository names files from its root, while the scan may cover only a folder of it. Returns that
 * folder, such as "packages/api/": the one under which most files of the diff are found.
 */
function scannedFolder(files: DiffFile[], known: Map<string, GraphNode>): string {
  const found = new Map<string, number>([['', 0]]);
  for (const { path } of files) {
    for (let at = 0; at >= 0; at = path.indexOf('/', at) + 1 || -1) {
      if (known.has(path.slice(at))) found.set(path.slice(0, at), (found.get(path.slice(0, at)) ?? 0) + 1);
    }
  }
  return [...found].sort((a, b) => b[1] - a[1] || a[0].length - b[0].length)[0][0];
}

/** The innermost symbols around the changed lines; `outside` tells that code beyond all of them changed. */
function changedSymbols(symbols: GraphNode[], lines: DiffFile['lines']): { ids: string[]; outside: boolean } {
  const ids = new Set<string>();
  let outside = false;
  for (const { line, text, removed } of lines) {
    const around = symbols.filter((s) => s.line !== undefined && s.line <= (removed ? line - 1 : line) && line <= (s.endLine ?? s.line));
    const innermost = around.sort((a, b) => b.line! - a.line! || (a.endLine ?? a.line!) - (b.endLine ?? b.line!))[0];
    if (innermost) { if (!/^\s*$/.test(text)) ids.add(innermost.id); }
    else if (!NO_EFFECT.test(text)) outside = true;
  }
  return { ids: [...ids], outside };
}

/** Works out what may be affected by the edits in a diff. */
export function diffImpact(g: ArchitectureGraph, diff: string, opts: ImpactOptions = {}): DiffImpact {
  const files = parseDiff(diff);
  const byPath = new Map(g.nodes.filter((n) => n.kind === 'file').map((n) => [n.path!, n]));
  const symbols = new Map<string, GraphNode[]>();
  for (const n of g.nodes) {
    if (n.kind !== 'symbol' || !n.path) continue;
    const known = symbols.get(n.path);
    if (known) known.push(n); else symbols.set(n.path, [n]);
  }
  const folder = scannedFolder(files, byPath);
  const changed: ChangedFile[] = [], notInProject: DiffImpact['notInProject'] = [], targets: string[] = [];
  for (const f of files) {
    const path = f.path.slice(folder.length), node = f.path.startsWith(folder) ? byPath.get(path) : undefined;
    if (!node) { notInProject.push({ path: f.path, status: f.status }); continue; }
    const { ids, outside } = changedSymbols(symbols.get(path) ?? [], f.lines);
    const wholeFile = outside || f.status === 'renamed';
    targets.push(...(wholeFile ? [node.id] : ids));
    changed.push({ path, status: f.status, symbols: ids, wholeFile });
  }
  return { ...analyzeImpact(g, targets, opts), changed, notInProject };
}
