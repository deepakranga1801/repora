import fs from 'node:fs';
import path from 'node:path';
import type { ArchitectureGraph } from '../graph/types.js';
import { assertWithin, assertWithinAny, safeFileName, SecurityError } from '../utils/paths.js';
import { generateHtml } from './html.js';
import { generateSvg } from './svg.js';
import { architectureReport, dependencyReport, flowReport, healthReport } from './markdown.js';

export type ExportFormat = 'html' | 'json' | 'svg' | 'architecture-md' | 'dependencies-md' | 'health-md' | 'flows-md';
export const ALL_FORMATS: ExportFormat[] = ['html', 'json', 'svg', 'architecture-md', 'dependencies-md', 'health-md', 'flows-md'];

export interface ExportOptions {
  outputDir: string;
  formats?: ExportFormat[];
  /** File name stem; sanitised. Defaults to the project name. */
  baseName?: string;
  /** When given, outputDir must live inside one of these roots (MCP server mode). */
  approvedRoots?: string[];
  /** Extra graphs to include in the HTML project selector. */
  extraProjects?: ArchitectureGraph[];
}
export interface ExportResult {
  outputDir: string;
  files: { format: ExportFormat; path: string; bytes: number }[];
}

/** Resolves and validates an output directory, creating it if needed. Refuses symlinked directories. */
export function prepareOutputDir(dir: string, approvedRoots?: string[]): string {
  const abs = path.resolve(dir);
  if (approvedRoots && approvedRoots.length) assertWithinAny(approvedRoots, abs, 'output directory');
  if (fs.existsSync(abs)) {
    const st = fs.lstatSync(abs);
    if (st.isSymbolicLink()) throw new SecurityError(`Output directory "${dir}" is a symbolic link; refusing to write through it`);
    if (!st.isDirectory()) throw new Error(`Output path "${dir}" exists and is not a directory`);
  } else fs.mkdirSync(abs, { recursive: true });
  return abs;
}

function writeSafe(dir: string, name: string, content: string): string {
  const target = assertWithin(dir, safeFileName(name), 'output file');
  if (fs.existsSync(target) && fs.lstatSync(target).isSymbolicLink()) throw new SecurityError(`Refusing to overwrite symbolic link ${target}`);
  fs.writeFileSync(target, content, 'utf8');
  return target;
}

export function renderFormat(g: ArchitectureGraph, f: ExportFormat, extra: ArchitectureGraph[] = []): { name: string; content: string } {
  switch (f) {
    case 'html': return { name: 'universe.html', content: generateHtml([g, ...extra]) };
    case 'json': return { name: 'universe.json', content: JSON.stringify(g, null, 1) };
    case 'svg': return { name: 'universe.svg', content: generateSvg(g) };
    case 'architecture-md': return { name: 'architecture.md', content: architectureReport(g) };
    case 'dependencies-md': return { name: 'dependencies.md', content: dependencyReport(g) };
    case 'health-md': return { name: 'health.md', content: healthReport(g) };
    case 'flows-md': return { name: 'flows.md', content: flowReport(g) };
    default: throw new Error(`Unknown export format: ${String(f)}`);
  }
}

/** Writes the requested exports into a validated output directory. */
export function writeExports(g: ArchitectureGraph, opts: ExportOptions): ExportResult {
  const dir = prepareOutputDir(opts.outputDir, opts.approvedRoots);
  const base = safeFileName(opts.baseName ?? g.project.name);
  const files: ExportResult['files'] = [];
  for (const f of opts.formats ?? ['html', 'json']) {
    const { name, content } = renderFormat(g, f, opts.extraProjects);
    const p = writeSafe(dir, `${base}.${name}`, content);
    files.push({ format: f, path: p, bytes: Buffer.byteLength(content) });
  }
  return { outputDir: dir, files };
}
