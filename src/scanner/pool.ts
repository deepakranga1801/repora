import os from 'node:os';
import { Worker } from 'node:worker_threads';
import { fileURLToPath } from 'node:url';
import fs from 'node:fs';
import { parseFile, type ParseTask } from './parsers/index.js';
import { loadGrammars } from './parsers/syntax.js';
import { emptyParsed, type ParsedFile } from './ir.js';

/**
 * Parses files with a worker-thread pool when the batch is large enough to benefit,
 * falling back to in-process parsing for small projects or if workers are unavailable.
 */
export async function parseAll(tasks: ParseTask[], opts: { workers?: number; threshold?: number; onProgress?: (done: number, total: number) => void } = {}): Promise<ParsedFile[]> {
  const threshold = opts.threshold ?? 250;
  const workerCount = Math.max(0, Math.min(opts.workers ?? Math.max(1, os.cpus().length - 1), 8));
  const workerPath = fileURLToPath(new URL('./worker.js', import.meta.url));
  if (tasks.length < threshold || workerCount <= 1 || !fs.existsSync(workerPath)) {
    await loadGrammars(tasks.map((t) => t.language));
    const out: ParsedFile[] = [];
    tasks.forEach((t, i) => {
      out.push(parseFile(t));
      if (opts.onProgress && i % 50 === 0) opts.onProgress(i, tasks.length);
    });
    return out;
  }
  const chunkSize = Math.max(20, Math.ceil(tasks.length / (workerCount * 4)));
  const chunks: ParseTask[][] = [];
  for (let i = 0; i < tasks.length; i += chunkSize) chunks.push(tasks.slice(i, i + chunkSize));
  const results: ParsedFile[][] = new Array(chunks.length);
  let next = 0;
  let done = 0;
  const runWorker = () => new Promise<void>((resolve) => {
    let w: Worker;
    try {
      w = new Worker(workerPath);
    } catch {
      resolve(); // workers unavailable: the chunks are parsed inline below
      return;
    }
    const feed = () => {
      if (next >= chunks.length) { w.terminate().then(() => resolve()); return; }
      const id = next++;
      w.postMessage({ id, tasks: chunks[id] });
    };
    w.on('message', (msg: { id: number; results: (ParsedFile | { path: string; error: string })[] }) => {
      results[msg.id] = msg.results.map((r) => {
        if ('error' in r) { const e = emptyParsed(r.path, 'other'); e.parseErrors.push(r.error); return e; }
        return r;
      });
      done += chunks[msg.id].length;
      opts.onProgress?.(done, tasks.length);
      feed();
    });
    w.on('error', () => resolve()); // a crashed worker: its outstanding work is redone inline below
    feed();
  });
  await Promise.all(Array.from({ length: Math.min(workerCount, chunks.length) }, runWorker));
  const missing = chunks.flatMap((_, i) => (results[i] ? [] : [i]));
  if (missing.length) await loadGrammars(tasks.map((t) => t.language));
  for (const i of missing) results[i] = chunks[i].map(parseFile);
  return results.flat();
}
