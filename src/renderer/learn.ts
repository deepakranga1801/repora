import type { Explanation } from '../graph/explain.js';
import type { ProjectGuide } from '../graph/guide.js';
import type { PlanResult, PlanStep } from '../graph/plan.js';

/** Explanations, the tour and plans as plain text for a terminal. */

const indent = (text: string): string => `  ${text}`;

export function explainText(x: Explanation): string {
  const where = x.path && x.path !== x.name ? `  (${x.path}${x.line ? `:${x.line}` : ''})` : '';
  const lines = [`${x.name}${where}`, indent(x.summary), indent(x.basis === 'comment' ? '[the author\'s own words]' : '[worked out from links in the code]')];
  if (x.meaning) lines.push('', indent(`${x.what}. ${x.meaning}`));
  if (x.points.length) lines.push('', ...x.points.map((p) => indent(`${`${p.label}:`.padEnd(18)} ${p.text}`)));
  if (x.cautions.length) lines.push('', indent('Before you change it'), ...x.cautions.map((c) => indent(`- ${c}`)));
  return lines.join('\n');
}

export function guideText(g: ProjectGuide): string {
  const lines = [g.name, indent(g.about)];
  if (g.builtWith.length) lines.push(indent(`Built with ${g.builtWith.join(', ')}`));
  let n = 0;
  for (const c of g.chapters) {
    lines.push('', c.title, indent(c.intro));
    for (const s of c.stops) lines.push(`  ${String(++n).padStart(2)}. ${s.name}`, `      ${s.why}`, `      ${s.summary}`);
  }
  lines.push('', g.area ? 'Other areas' : 'Areas', ...g.areas.map((a) => indent(`${a.name}: ${a.summary}${a.relies.length ? ` Relies on ${a.relies.slice(0, 4).join(', ')}.` : ''}`)), '', g.note);
  return lines.join('\n');
}

const HEADINGS: [PlanStep['action'], string][] = [['create', 'Create'], ['change', 'Change'], ['remove', 'Remove'], ['check', 'Check by hand'], ['reuse', 'Use as it is']];
const MARKS: Record<PlanStep['certainty'], string> = { confirmed: '', inferred: '  [likely]', suggested: '  [suggested name]' };

export function planText(r: PlanResult, limit = 25): string {
  const lines = [r.outcome, '', `Risk: ${r.risk.level}`, ...r.risk.reasons.map((x) => indent(`- ${x}`))];
  const section = (title: string, items: string[]): void => {
    if (!items.length) return;
    lines.push('', `${title} (${items.length})`, ...items.slice(0, limit).map(indent));
    if (items.length > limit) lines.push(indent(`…and ${items.length - limit} more (raise --limit to see them)`));
  };
  if (r.change === 'add' && r.understood.unknown.length) lines.push('', `New to this project: ${r.understood.unknown.join(', ')}`);
  for (const w of r.warnings) lines.push('', `Note: ${w}`);
  for (const [action, title] of HEADINGS) section(title, r.steps.filter((s) => s.action === action).map((s) => `${s.path}${action === 'reuse' ? '' : MARKS[s.certainty]}\n      ${s.why}`));
  if (r.example) section(`Copy from ${r.example.title}, ${r.example.why}`, r.example.steps.map((s) => `${s.name}${s.path ? `  (${s.path})` : ''}`));
  section('Tests to run', r.tests.map((t) => `${t.path}  ${t.reason}`));
  if (r.change !== 'add') section('Can reach', [...r.reach.files.map((f) => `${f.path}${f.certainty === 'inferred' ? '  [inferred]' : ''}`), ...r.reach.routes]);
  if (!r.example) section('Related code', r.related.map((x) => `${x.name}${x.path ? `  (${x.path})` : ''}  ${x.why}`));
  return [...lines, '', r.note].join('\n');
}
