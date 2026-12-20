import { reviewChange } from '../graph/review.js';
import { reviewMarkdown } from '../renderer/review.js';
import { scanProject } from '../scanner/index.js';
import { doneProgress, num, print, projectPath, readDiff, scanOptions, text, UsageError, wantsJson, writeFileSafe, type Command } from './common.js';

/** Exits with 1 when the change newly breaks a rule of severity "error", so that a build can fail on it. */
export const reviewCommand: Command = async (p) => {
  const source = text(p.flags.diff), earlier = text(p.flags['compare-to']), limit = num(p.flags.limit, 'limit', 1, 1000), out = text(p.flags.out);
  if (!source) throw new UsageError('review needs <path> and --diff FILE ("-" reads it from standard input)');
  const diff = readDiff(source), options = { ...scanOptions(p, projectPath(p)), maxDepth: 4, historyDir: false as const };
  const after = await scanProject(options);
  const before = earlier === undefined ? undefined : await scanProject({ ...options, projectPath: earlier });
  doneProgress(p);
  const review = reviewChange(after, diff, before);
  const content = wantsJson(p) ? JSON.stringify(review, null, 1) : reviewMarkdown(review, limit);
  if (out === undefined) print(content);
  else console.error(`wrote ${writeFileSafe(out, content)}`);
  return review.rules?.broken.some((v) => v.severity === 'error') ? 1 : 0;
};
