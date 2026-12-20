import fs from 'node:fs';
import { sha1 } from '../../utils/hash.js';
import { emptyParsed, type Language, type ParsedFile, type SecurityMarker } from '../ir.js';
import { LineIndex, attachSymbols, countLines, finalizeSymbols, fingerprints, isTestPath, maskSource, scanSecrets } from './common.js';
import { parseJsLike, parseSfc } from './typescript.js';
import { parsePython } from './python.js';
import { parseBlade, parsePhp } from './php.js';
import { parseJava } from './java.js';
import { parseCsharp } from './csharp.js';
import { parseKotlin } from './jvm.js';
import { parseGo } from './golang.js';
import { parseRust } from './rust.js';
import { parseC } from './cfamily.js';
import { parseDart, parseRuby } from './ruby-dart.js';
import { attachDocs } from './docs.js';
import { parseConfig, parseCss, parseGeneric, parseHtml, parsePrisma, parseSql } from './data.js';

export interface ParseTask {
  abs: string;
  rel: string;
  language: Language;
  size: number;
  mtime: number;
  oversized: boolean;
}

const CODE_LANGS = new Set<Language>(['typescript', 'javascript', 'vue', 'svelte', 'python', 'php', 'java', 'kotlin', 'go', 'ruby', 'csharp', 'dart', 'rust', 'c', 'cpp', 'shell', 'blade']);

/** Files whose text can hold a credential. */
const MAY_HOLD_SECRETS = new Set<Language>([...CODE_LANGS, 'yaml', 'json', 'xml', 'toml', 'other']);

type Parser = (text: string, rel: string, out: ParsedFile) => void;
const PARSERS: Partial<Record<Language, Parser>> = {
  typescript: parseJsLike, javascript: parseJsLike, vue: parseSfc, svelte: parseSfc,
  python: parsePython, php: parsePhp, blade: parseBlade, go: parseGo, ruby: parseRuby, dart: parseDart,
  java: (text, _, out) => parseJava(text, out),
  kotlin: (text, _, out) => parseKotlin(text, out),
  csharp: parseCsharp,
  rust: parseRust, c: parseC, cpp: parseC,
  erb: parseHtml, html: parseHtml, css: parseCss, prisma: parsePrisma, sql: parseSql,
  yaml: parseConfig, json: parseConfig, toml: parseConfig, xml: parseConfig, docker: parseConfig, terraform: parseConfig, other: parseConfig,
};

/**
 * Parses one file into the normalized IR. Never executes code: files are read as text and
 * analysed with a syntax tree (TypeScript compiler API for JS/TS, tree-sitter for most other languages) or
 * structured lexical parsers.
 * Any exception is contained and reported as a parse error for that file only.
 */
export function parseFile(task: ParseTask): ParsedFile {
  const out = emptyParsed(task.rel, task.language);
  out.size = task.size;
  out.mtime = task.mtime;
  out.isTest = isTestPath(task.rel);
  const text = readSource(task, out);
  if (text === undefined) return out;
  const { loc, blank } = countLines(text);
  out.loc = loc;
  try {
    (PARSERS[task.language] ?? parseGeneric)(text, task.rel, out);
  } catch (e) {
    out.parseErrors.push(`Parser failure (file skipped for symbol analysis): ${(e as Error).message.slice(0, 200)}`);
  }
  const isCode = CODE_LANGS.has(task.language);
  if (isCode && !out.commentLines) out.commentLines = countCommentLines(text, task.language);
  out.sloc = Math.max(0, loc - blank - out.commentLines);
  if (MAY_HOLD_SECRETS.has(task.language)) out.security.push(...scanSecrets(text, new LineIndex(text)));
  if (isCode && !out.isTest) out.fingerprints = fingerprints(text);
  if (isCode && out.language !== 'blade') attachDocs(text, out);
  finalizeSymbols(out.symbols, out.routes);
  attachSymbols(out);
  limitSize(out);
  if (out.isTest) out.security = secretsInTests(out.security);
  return out;
}

/** Text of the file; undefined when it is not to be parsed, with the reason in `out`. */
function readSource(task: ParseTask, out: ParsedFile): string | undefined {
  // Environment files: content never enters the model (keys are collected by discovery).
  if (task.language === 'env' || task.oversized) {
    out.flags.push(task.language === 'env' ? 'env' : 'oversized');
    if (task.language !== 'env') out.parseErrors.push(`File exceeds size limit (${Math.round(task.size / 1024)} KB) — not parsed`);
    out.hash = sha1(`${task.size}:${task.mtime}`);
    return undefined;
  }
  try {
    const buf = fs.readFileSync(task.abs);
    out.hash = sha1(buf);
    if (!buf.subarray(0, 8000).includes(0)) return buf.toString('utf8').replace(/^\ufeff/, '');
    out.flags.push('binary');
  } catch (e) {
    out.parseErrors.push(`Cannot read file: ${(e as Error).message}`);
  }
  return undefined;
}

function countCommentLines(text: string, language: Language): number {
  const quotes = ['"', "'"];
  const hashComments = language === 'python' || language === 'ruby';
  return maskSource(text, hashComments ? { line: ['#'], block: [], quotes } : { line: ['//'], block: [['/*', '*/']], quotes }).commentLines;
}

/** Keeps collections bounded for adversarial inputs. */
function limitSize(out: ParsedFile): void {
  out.symbols = out.symbols.slice(0, 1500);
  out.imports = out.imports.slice(0, 800);
  out.routes = out.routes.slice(0, 600);
  out.httpCalls = out.httpCalls.slice(0, 400);
  out.security = dedupeSecurity(out.security).slice(0, 120);
}

/**
 * Test code legitimately spawns processes, uses eval-like helpers and holds fake credentials as fixtures:
 * keep real-looking token formats as low-severity notes, drop the rest.
 */
function secretsInTests(markers: SecurityMarker[]): SecurityMarker[] {
  return markers
    .filter((s) => s.rule === 'hardcoded-secret' && s.severity === 'critical')
    .map((s) => ({ ...s, severity: 'low', message: `${s.message} — in a test file (fixture?)` }));
}

function dedupeSecurity<T extends { rule: string; line: number }>(arr: T[]): T[] {
  const seen = new Set<string>();
  return arr.filter((x) => {
    const k = `${x.rule}:${x.line}`;
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
}
