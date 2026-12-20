/**
 * The program code for the viewer's code screen. It is collected only when the user asks for it, is kept apart from the
 * graph (so no JSON, snapshot, cache or report ever holds it), and leaves out settings files, where secrets live.
 */
import fs from 'node:fs';
import path from 'node:path';
import type { ArchitectureGraph } from '../graph/types.js';
import { assertWithin, realpathSafe } from '../utils/paths.js';
import { redactCode } from '../utils/redact.js';

/** Languages of programs. Settings, data and shell scripts are left out: they are where secrets are usually written. */
const PROGRAM_LANGUAGES = new Set([
  'typescript', 'javascript', 'vue', 'svelte', 'python', 'php', 'java', 'kotlin', 'go', 'ruby', 'csharp', 'dart', 'rust', 'c', 'cpp',
  'blade', 'erb', 'html', 'css', 'graphql', 'prisma',
]);

export interface ProjectCode {
  /** Text of each file by its path, with secrets replaced. */
  files: Record<string, string>;
  /** How many secrets were replaced, for the files that had any. */
  removed: Record<string, number>;
  /** Files whose code is not here, because they hold settings, are too large or could not be read. */
  leftOut: number;
}

export interface CodeOptions {
  /** Larger files are left out. Default 1 MiB. */
  maxFileSize?: number;
  /** No more files are added once this much text is collected. Default 24 MiB. */
  maxTotalSize?: number;
}

/** A file's text, or undefined when it may not or cannot be shown. */
function readProgram(root: string, rel: string, maxSize: number): string | undefined {
  try {
    const abs = assertWithin(root, rel, 'source file');
    const info = fs.statSync(abs);
    if (!info.isFile() || info.size > maxSize) return undefined;
    const text = fs.readFileSync(abs, 'utf8').replace(/^\uFEFF/, '');
    return text.includes('\0') ? undefined : text;
  } catch { return undefined; }
}

/** Reads the program files of a scan from `projectPath`, the folder that was scanned. */
export function collectCode(projectPath: string, g: ArchitectureGraph, opts: CodeOptions = {}): ProjectCode {
  const root = realpathSafe(path.resolve(projectPath)), most = opts.maxTotalSize ?? 24 * 1024 * 1024;
  const code: ProjectCode = { files: {}, removed: {}, leftOut: 0 };
  let total = 0;
  for (const n of g.nodes) {
    if (n.kind !== 'file' || !n.path) continue;
    const raw = PROGRAM_LANGUAGES.has(n.language ?? '') ? readProgram(root, n.path, opts.maxFileSize ?? 1024 * 1024) : undefined;
    if (raw === undefined || total + raw.length > most) { code.leftOut++; continue; }
    const { text, removed } = redactCode(raw);
    total += text.length;
    code.files[n.path] = text;
    if (removed) code.removed[n.path] = removed;
  }
  return code;
}
