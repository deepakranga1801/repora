import path from 'node:path';
import { compareGraphs } from '../sdk/index.js';
import { generateHtml } from '../renderer/html.js';
import { writeExports } from '../renderer/exporter.js';
import { relPosix, isWithin, safeFileName } from '../utils/paths.js';
import { watchProject } from '../scanner/watch.js';
import type { ArchitectureGraph } from '../graph/types.js';
import { codeFor, codeNote, count, doneProgress, num, openFile, projectPath, scanOptions, text, writeFileSafe, type Command } from './common.js';

const signed = (n: number): string => `${n > 0 ? '+' : ''}${n}`;

/** One line on what changed since the last scan. */
function changeLine(before: ArchitectureGraph, now: ArchitectureGraph): string {
  const { files, scoreDelta, cycles } = compareGraphs(before, now);
  const named = [...files.modified, ...files.added.map((f) => `${f} (new)`), ...files.removed.map((f) => `${f} (removed)`)];
  const facts = [`${named.slice(0, 3).join(', ') || 'settings'}${named.length > 3 ? ` and ${named.length - 3} more` : ''}`];
  if (scoreDelta) facts.push(`health ${now.health.score} (${signed(scoreDelta)})`);
  if (cycles.introduced.length) facts.push(`${count(cycles.introduced.length, 'new circular dependency').replace(/ys$/, 'ies')}`);
  const known = new Set(before.rules?.violations.map((v) => v.id));
  const broken = (now.rules?.violations ?? []).filter((v) => !known.has(v.id));
  return [facts.join(', '), ...broken.slice(0, 5).map((v) => `  breaks "${v.rule}": ${v.message}`)].join('\n');
}

export const watchCommand: Command = async (p) => {
  const { outputDir: root, ...scan } = scanOptions(p, projectPath(p));
  const outputDir = text(p.flags.out) === undefined ? root : path.resolve(text(p.flags.out)!);
  const project = path.resolve(scan.projectPath);
  // what is written here must not count as a change of the project
  const own = isWithin(project, outputDir) && project !== outputDir ? [`/${relPosix(project, outputDir)}`] : ['/*.repora.html', '/*.repora.json'];
  const watcher = watchProject({
    ...scan, ignorePatterns: [...(scan.ignorePatterns ?? []), ...own], interval: num(p.flags.interval, 'interval', 100, 3_600_000),
    onError: (e) => { doneProgress(p); console.error(`could not scan: ${e.message}`); },
    onScan: (g, earlier) => {
      doneProgress(p);
      const html = path.join(outputDir, `${safeFileName(g.project.name)}.repora.html`);
      const code = codeFor(p, scan, g);
      writeFileSafe(html, generateHtml(g, { view: text(p.flags.view), live: true, code }));
      writeExports(g, { outputDir, formats: ['json'] });
      if (earlier) { console.log(`${new Date().toLocaleTimeString()}  ${changeLine(earlier, g)}`); return; }
      console.log(`${g.project.name}: ${count(g.project.totals.files, 'file')}, health ${g.health.score}\n  ${html}\nWatching for changes. The page shows the latest scan whenever you return to it. Press Ctrl+C to stop.`);
      if (code) console.log(codeNote(code));
      if (p.flags.open) openFile(html);
    },
  });
  await watcher.ready;
  return -1;
};
