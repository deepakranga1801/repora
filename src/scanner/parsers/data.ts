import type { ParsedFile, SymbolInfo } from '../ir.js';
import { LineIndex, lexicalComplexity, maskSource } from './common.js';

export function parsePrisma(text: string, _rel: string, out: ParsedFile): void {
  const li = new LineIndex(text);
  const names = [...text.matchAll(/^\s*(model|enum|type)\s+(\w+)/gm)].map((m) => m[2]);
  for (const m of text.matchAll(/^\s*(model|enum)\s+(\w+)\s*\{([^}]*)\}/gm)) {
    const line = li.line(m.index!);
    const end = li.line(m.index! + m[0].length);
    out.symbols.push({ name: m[2], qname: m[2], kind: m[1] === 'model' ? 'model' : 'enum', line, endLine: end, signature: `${m[1]} ${m[2]}`, exported: true, complexity: 0, cognitive: 0, loc: end - line + 1, params: 0, calls: [], renders: [], decorators: ['prisma'] });
    if (m[1] !== 'model') continue;
    const rels: { type: string; target: string }[] = [];
    const fields: string[] = [];
    for (const f of m[3].matchAll(/^\s*(\w+)\s+(\w+)(\[\])?(\?)?(.*)$/gm)) {
      if (f[1].startsWith('@@')) continue;
      fields.push(f[1]);
      if (names.includes(f[2])) rels.push({ type: f[3] ? 'one-to-many' : f[5].includes('@relation') ? 'many-to-one' : 'one-to-one', target: f[2] });
    }
    out.models.push({ name: m[2], line, orm: 'prisma', table: m[3].match(/@@map\(\s*"(\w+)"/)?.[1], relations: rels, fields });
  }
  out.flags.push('schema');
}

export function parseSql(text: string, _rel: string, out: ParsedFile): void {
  const { code } = maskSource(text, { line: ['--'], block: [['/*', '*/']], quotes: ["'"] });
  const li = new LineIndex(code);
  for (const m of code.matchAll(/CREATE\s+TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?[`"[]?(?:\w+[`"\]]?\.)?[`"[]?(\w+)[`"\]]?\s*\(([\s\S]*?)\)\s*;/gi)) {
    const rels = [...m[2].matchAll(/REFERENCES\s+[`"[]?(\w+)/gi)].map((r) => ({ type: 'foreign-key', target: `table:${r[1]}` }));
    out.models.push({ name: m[1], line: li.line(m.index!), orm: 'sql', table: m[1], relations: rels, fields: [...m[2].matchAll(/^\s*[`"[]?(\w+)[`"\]]?\s+\w+/gm)].map((x) => x[1]).filter((x) => !/^(PRIMARY|FOREIGN|CONSTRAINT|UNIQUE|KEY|INDEX|CHECK)$/i.test(x)).slice(0, 40) });
    out.symbols.push({ name: m[1], qname: m[1], kind: 'model', line: li.line(m.index!), endLine: li.line(m.index! + m[0].length), signature: `TABLE ${m[1]}`, exported: true, complexity: 0, cognitive: 0, loc: 1, params: 0, calls: [], renders: [], decorators: ['sql'] });
  }
  for (const m of code.matchAll(/CREATE\s+(?:OR\s+REPLACE\s+)?(FUNCTION|PROCEDURE|VIEW|TRIGGER)\s+[`"]?([\w.]+)/gi)) {
    out.symbols.push({ name: m[2], qname: m[2], kind: 'function', line: li.line(m.index!), endLine: li.line(m.index!), signature: `${m[1].toUpperCase()} ${m[2]}`, exported: true, complexity: 1, cognitive: 0, loc: 1, params: 0, calls: [], renders: [], decorators: ['sql'] });
  }
  out.flags.push('schema');
}

export function parseCss(text: string, _rel: string, out: ParsedFile): void {
  const li = new LineIndex(text);
  for (const m of text.matchAll(/@(?:import|use|forward)\s+(?:url\()?["']([^"']+)["']/g)) {
    if (/^https?:/.test(m[1])) continue;
    out.imports.push({ specifier: m[1].startsWith('.') ? m[1] : './' + m[1], kind: 'static', locals: {}, line: li.line(m.index!) });
  }
  out.meta.selectors = (text.match(/[^{}]+\{/g) ?? []).length;
}

export function parseHtml(text: string, _rel: string, out: ParsedFile): void {
  const li = new LineIndex(text);
  for (const m of text.matchAll(/<script\b[^>]*\ssrc\s*=\s*["']([^"']+)["']|<link\b[^>]*\shref\s*=\s*["']([^"']+\.css)["']/g)) {
    const spec = m[1] ?? m[2];
    if (/^(https?:)?\/\//.test(spec)) { out.meta.externalAssets = ((out.meta.externalAssets as number) ?? 0) + 1; continue; }
    out.imports.push({ specifier: spec.startsWith('/') ? '.' + spec : spec.startsWith('.') ? spec : './' + spec, kind: 'include', locals: {}, line: li.line(m.index!) });
  }
  for (const m of text.matchAll(/<a\b[^>]*href\s*=\s*["'](\/[^"'#?]*)["']/g)) out.navigations.push({ to: m[1], line: li.line(m.index!), kind: 'html-link' });
  for (const m of text.matchAll(/<form\b[^>]*action\s*=\s*["'](\/[^"']*)["'][^>]*>/g)) out.httpCalls.push({ method: (m[0].match(/method\s*=\s*["'](\w+)/)?.[1] ?? 'GET').toUpperCase(), url: m[1], line: li.line(m.index!), client: 'form', dynamic: false });
}

/** Config/infra files: structure only. Env files are never read here (values are secrets). */
export function parseConfig(text: string, rel: string, out: ParsedFile): void {
  const li = new LineIndex(text);
  const base = rel.split('/').pop()!.toLowerCase();
  if (/^(docker-)?compose(\.[\w-]+)?\.ya?ml$/.test(base)) {
    const services: string[] = [];
    const images: string[] = [];
    let inServices = false;
    for (const line of text.split(/\r?\n/)) {
      if (/^services:\s*$/.test(line)) { inServices = true; continue; }
      if (/^\S/.test(line)) inServices = false;
      const sm = inServices && line.match(/^ {2}([\w.-]+):\s*$/);
      if (sm) services.push(sm[1]);
      const im = line.match(/^\s+image:\s*["']?([\w./-]+)(?::[\w.-]+)?/);
      if (im) images.push(im[1]);
    }
    out.meta.services = services;
    out.meta.images = images;
  }
  if (/\.github\/workflows\//.test(rel) || /^\.gitlab-ci\.yml$/.test(base)) {
    for (const m of text.matchAll(/cron:\s*["']([^"']+)["']/g)) out.jobs.push({ name: `${base} schedule`, kind: 'cron', schedule: m[1], line: li.line(m.index!) });
  }
  if (/kind:\s*CronJob/.test(text)) {
    const name = text.match(/metadata:\s*\n\s+name:\s*([\w.-]+)/)?.[1] ?? base;
    out.jobs.push({ name, kind: 'cron', schedule: text.match(/schedule:\s*["']?([^"'\n]+)/)?.[1], line: 1 });
  }
  if (base === 'vercel.json') for (const m of text.matchAll(/"schedule"\s*:\s*"([^"]+)"/g)) out.jobs.push({ name: 'vercel cron', kind: 'cron', schedule: m[1], line: li.line(m.index!) });
  if (base.endsWith('.tf')) {
    for (const m of text.matchAll(/^resource\s+"([\w-]+)"\s+"([\w-]+)"/gm)) out.symbols.push({ name: `${m[1]}.${m[2]}`, qname: `${m[1]}.${m[2]}`, kind: 'module', line: li.line(m.index!), endLine: li.line(m.index!), signature: `resource "${m[1]}" "${m[2]}"`, exported: true, complexity: 0, cognitive: 0, loc: 1, params: 0, calls: [], renders: [], decorators: ['terraform'] });
  }
  if (/kind:\s*(Deployment|Service|Ingress|StatefulSet)/.test(text)) out.meta.k8sKinds = [...new Set([...text.matchAll(/kind:\s*(\w+)/g)].map((m) => m[1]))];
}

/** Fallback for languages without a dedicated parser: functions, imports and complexity by lexical patterns. */
export function parseGeneric(text: string, rel: string, out: ParsedFile): void {
  const style = /\.(sh|bash|zsh|py|rb|ya?ml|toml|r)$/.test(rel) ? { line: ['#'], block: [] as [string, string][] } : { line: ['//', '#'], block: [['/*', '*/']] as [string, string][] };
  const { code, masked, commentLines } = maskSource(text, { ...style, quotes: ['"', "'"] });
  out.commentLines = commentLines;
  const li = new LineIndex(code);
  const funcRe = /\b(?:pub\s+(?:\([\w ]+\)\s+)?)?(?:async\s+)?(?:fn|fun|func|function|def|sub|proc)\s+([A-Za-z_]\w*)\s*[(<]/g;
  let m: RegExpExecArray | null;
  while ((m = funcRe.exec(masked))) {
    const open = masked.indexOf('{', m.index);
    let end = m.index;
    if (open >= 0 && open - m.index < 400) {
      let d = 0;
      for (let i = open; i < masked.length; i++) {
        if (masked[i] === '{') d++;
        else if (masked[i] === '}') { d--; if (d === 0) { end = i; break; } }
      }
    }
    const slice = masked.slice(m.index, end + 1);
    const cx = lexicalComplexity(slice);
    const sym: SymbolInfo = { name: m[1], qname: m[1], kind: 'function', line: li.line(m.index), endLine: li.line(end), signature: code.slice(m.index, masked.indexOf(')', m.index) + 1).replace(/\s+/g, ' ').slice(0, 200), exported: /\bpub\b/.test(m[0]) || !m[1].startsWith('_'), complexity: cx.cyclomatic, cognitive: cx.cognitive, loc: li.line(end) - li.line(m.index) + 1, params: 0, calls: [...slice.matchAll(/\b([a-zA-Z_][\w:.]*)\s*\(/g)].map((x) => x[1]).slice(1), renders: [], decorators: [] };
    out.symbols.push(sym);
  }
  for (const t of masked.matchAll(/\b(?:pub\s+)?(struct|enum|trait|impl|class|interface|object)\s+([A-Z]\w*)/g)) {
    out.symbols.push({ name: t[2], qname: `${t[1]}:${t[2]}`, kind: t[1] === 'trait' ? 'trait' : t[1] === 'enum' ? 'enum' : t[1] === 'struct' ? 'struct' : 'class', line: li.line(t.index!), endLine: li.line(t.index!), signature: `${t[1]} ${t[2]}`, exported: true, complexity: 0, cognitive: 0, loc: 1, params: 0, calls: [], renders: [], decorators: [] });
    out.declaredTypes.push(t[2]);
  }
  for (const im of code.matchAll(/^\s*(?:use\s+(crate::[\w:]+|super::[\w:]+|self::[\w:]+)|mod\s+(\w+)\s*;|#include\s*"([^"]+)"|(?:source|\.)\s+([\w./-]+\.sh)|import\s+([\w.]+))/gm)) {
    const spec = im[1] ?? (im[2] ? `mod:${im[2]}` : undefined) ?? im[3] ?? im[4] ?? im[5];
    if (spec) out.imports.push({ specifier: spec, kind: 'static', locals: {}, line: li.line(im.index!) });
  }
  // Kotlin / Spring style routes in generic files
  for (const r of code.matchAll(/@(Get|Post|Put|Patch|Delete)Mapping\(\s*(?:value\s*=\s*)?\[?\s*"([^"]*)"/g)) out.routes.push({ method: r[1].toUpperCase(), path: r[2] || '/', line: li.line(r.index!), framework: 'spring', middleware: [], confidence: 0.7, evidence: r[0].slice(0, 80) });
  if (/fn\s+main\s*\(|fun\s+main\s*\(/.test(code)) out.flags.push('entry');
}
