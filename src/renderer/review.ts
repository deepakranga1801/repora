import type { ChangeReview } from '../graph/review.js';
import type { RuleViolation } from '../graph/types.js';
import { counted } from '../graph/explain.js';
import { mdEsc } from './escape.js';

/** Text of the project inside a comment on GitHub. An "@" would otherwise notify the person of that name. */
const md = (s: unknown): string => mdEsc(s).replace(/@/g, '@\u200b').replace(/#(?=\d)/g, '#\u200b');
const code = (s: unknown): string => `\`${String(s ?? '').replace(/[`\r\n]/g, "'")}\``;
const guess = (certainty: string): string => (certainty === 'inferred' ? ' _(probably)_' : '');

function bullets(lines: string[], limit: number): string[] {
  return [...lines.slice(0, limit).map((l) => `- ${l}`), ...(lines.length > limit ? [`- …and ${lines.length - limit} more`] : [])];
}
const part = (title: string, lines: string[], limit: number): string[] => (lines.length ? ['', `**${title} (${lines.length})**`, '', ...bullets(lines, limit)] : []);
const folded = (title: string, lines: string[], limit: number): string[] => (lines.length ? ['', `<details><summary>${title} (${lines.length})</summary>`, '', ...bullets(lines, limit), '', '</details>'] : []);

function violation(v: RuleViolation): string {
  const place = v.path ? ` in ${code(`${v.path}${v.line ? `:${v.line}` : ''}`)}` : '';
  return `${v.severity === 'error' ? '❌' : '⚠️'} **${md(v.rule)}**${place}: ${md(v.message)}${guess(v.certainty)}${v.reason ? `<br>${md(v.reason)}` : ''}`;
}

function rulesPart({ rules, since }: ChangeReview, limit: number): string[] {
  if (!rules) return [];
  const which = since ? 'new ' : '';
  if (!rules.broken.length) return ['', `✅ ${since ? 'No architecture rule is newly broken.' : 'All architecture rules are kept.'}${rules.fixed.length ? ` ${counted(rules.fixed.length, 'earlier violation')} fixed.` : ''}`];
  return ['', `**This breaks architecture rules (${rules.broken.length} ${which}${rules.broken.length === 1 ? 'violation' : 'violations'})**`, '', ...bullets(rules.broken.map(violation), limit)];
}

function sincePart({ since }: ChangeReview, limit: number): string[] {
  if (!since) return [];
  return [
    ...part('New circular dependencies', since.cycles.introduced.map((c) => c.split(' | ').map(code).join(', ')), limit),
    ...part('Functions that became harder to follow', since.complexity.map((c) => `${code(c.symbol.replace('#', ' → '))}: complexity ${c.from} → ${c.to}`), limit),
    ...(since.scoreDelta ? ['', `Health score ${since.score} of 100 (${since.scoreDelta > 0 ? '+' : ''}${since.scoreDelta}).`] : []),
  ];
}

function summaryLine({ impact: r }: ChangeReview): string {
  const s = r.summary, changed = r.changed.length + r.notInProject.length;
  if (!changed) return 'This change contains no files.';
  const start = `Changes ${counted(changed, 'file')}`;
  if (!r.targets.length) return `${start}, none of them with an effect on scanned code.`;
  if (!s.files && !s.symbols) return `${start}. Nothing else that the scan can see depends on them.`;
  const reach = [s.routes && counted(s.routes, 'route'), s.pages && counted(s.pages, 'page')].filter(Boolean).join(' and ');
  return `${start}. May affect **${s.files} of ${counted(s.projectFiles, 'file')}** (${s.directFiles} directly)${reach ? `, including ${reach}` : ''}.`;
}

/** The comment on a pull request. Findings come first; long lists are folded or cut, with their real length. */
export function reviewMarkdown(review: ChangeReview, limit = 15): string {
  const r = review.impact;
  const direct = r.affected.filter((a) => a.distance === 1 && a.kind !== 'file');
  return [
    '### What this change affects', '', summaryLine(review),
    ...rulesPart(review, limit), ...sincePart(review, limit),
    ...part('Routes to check', r.routes.map((x) => `${code(x.name)}${guess(x.certainty)}`), limit),
    ...part('Pages to check', r.pages.map((x) => `${code(x.route ?? x.path)}${guess(x.certainty)}`), limit),
    ...part('Tests to run', r.tests.map((t) => `${code(t.path)}${guess(t.certainty)}`), limit),
    ...folded('Code that uses what changed', direct.map((a) => `${code(a.name)} in ${code(`${a.path}${a.line ? `:${a.line}` : ''}`)}${guess(a.certainty)}`), limit * 3),
    ...folded('Other files reached', r.files.filter((f) => f.distance > 1).map((f) => code(f.path)), limit * 3),
    ...folded('Check by hand: these import a changed file, but how they use it is unclear', r.unresolvedImporters.map((f) => code(f.path)), limit),
    ...folded('Changed files that are not part of the scan', r.notInProject.map((f) => `${code(f.path)} (${f.status})`), limit),
    '', `<sub>Found by Repora in the code, without running it. Use through reflection, configuration or other repositories is not visible.</sub>`,
  ].join('\n') + '\n';
}
