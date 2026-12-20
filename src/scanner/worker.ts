import { parentPort } from 'node:worker_threads';
import { parseFile, type ParseTask } from './parsers/index.js';
import { loadGrammars } from './parsers/syntax.js';

// Worker-thread entry: parses a batch of files and posts the IR back.
parentPort?.on('message', async (msg: { id: number; tasks: ParseTask[] }) => {
  await loadGrammars(msg.tasks.map((t) => t.language));
  const results = msg.tasks.map((t) => {
    try {
      return parseFile(t);
    } catch (e) {
      return { path: t.rel, error: (e as Error).message };
    }
  });
  parentPort!.postMessage({ id: msg.id, results });
});
