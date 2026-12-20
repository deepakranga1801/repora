import type { RulesReport, RuleViolation } from '../graph/types.js';
import { mdEsc } from './escape.js';

const plural = (n: number, one: string): string => `${n} ${one}${n === 1 ? '' : 's'}`;
const placeOf = (v: RuleViolation): string => (v.path ? `${v.path}${v.line ? ':' + v.line : ''}` : 'project');

export function rulesSummary(r: RulesReport): string {
  const accepted = r.accepted ? `, ${r.accepted} accepted` : '';
  return `${r.passed ? 'passed' : 'failed'}: ${plural(r.rules.length, 'rule')}, ${plural(r.errors, 'error')}, ${plural(r.warnings, 'warning')}${accepted}`;
}

const notListed = (r: RulesReport): number => r.errors + r.warnings - r.violations.length;

export function rulesText(r: RulesReport): string {
  const lines: string[] = [];
  for (const rule of r.rules) {
    lines.push(`${rule.violations ? (rule.severity === 'error' ? '✗' : '!') : '✓'} ${rule.name}${rule.violations ? ` (${rule.violations})` : ''}`);
    if (rule.note) lines.push(`    note: ${rule.note}`);
    const found = r.violations.filter((v) => v.rule === rule.name);
    if (found.length && rule.reason) lines.push(`    why: ${rule.reason}`);
    for (const v of found) lines.push(`    ${v.severity} ${placeOf(v)}  ${v.message}${v.certainty === 'inferred' ? '  [inferred]' : ''}`, `        ${v.evidence}`);
  }
  if (notListed(r)) lines.push(`…and ${notListed(r)} more violations`);
  return [...lines, '', `Architecture check ${rulesSummary(r)}`].join('\n');
}

export function rulesMarkdown(r: RulesReport): string {
  const status = (n: number, severity: string): string => (n ? (severity === 'error' ? '❌' : '⚠️') : '✅');
  const row = (cells: unknown[]): string => `| ${cells.map(mdEsc).join(' | ')} |`;
  const lines = [`**Architecture check ${mdEsc(rulesSummary(r))}**`, '', '| | Rule | Violations | Reason |', '| --- | --- | --- | --- |'];
  for (const rule of r.rules) lines.push(row([status(rule.violations, rule.severity), rule.name, rule.violations, [rule.reason, rule.note && `Note: ${rule.note}`].filter(Boolean).join(' ')]));
  if (r.violations.length) {
    lines.push('', '| Severity | Rule | Location | Violation | Evidence |', '| --- | --- | --- | --- | --- |');
    for (const v of r.violations) lines.push(row([v.severity, v.rule, placeOf(v), v.message, `${v.evidence}${v.certainty === 'inferred' ? ' (inferred)' : ''}`]));
  }
  if (notListed(r)) lines.push('', `…and ${notListed(r)} more.`);
  return lines.join('\n') + '\n';
}

/** SARIF 2.1.0, which GitHub, GitLab and most editors show next to the code. */
export function rulesSarif(r: RulesReport, tool: { name: string; version: string }): string {
  const index = new Map(r.rules.map((rule, i) => [rule.name, i]));
  return JSON.stringify({
    $schema: 'https://json.schemastore.org/sarif-2.1.0.json',
    version: '2.1.0',
    runs: [{
      tool: { driver: {
        name: tool.name, version: tool.version,
        rules: r.rules.map((rule) => ({ id: rule.name, shortDescription: { text: rule.name }, fullDescription: { text: rule.reason ?? rule.name }, defaultConfiguration: { level: rule.severity } })),
      } },
      results: r.violations.map((v) => ({
        ruleId: v.rule, ruleIndex: index.get(v.rule), level: v.severity,
        message: { text: [`${v.message}.`, v.reason, `Evidence: ${v.evidence}`].filter(Boolean).join(' ') },
        // a violation of the whole project is reported at the rules file, because every result needs a place
        locations: [{ physicalLocation: { artifactLocation: { uri: encodeURI(v.path ?? r.file) }, region: { startLine: v.line ?? 1 } } }],
        partialFingerprints: { 'repoTopology/v1': v.id },
      })),
    }],
  }, null, 1);
}
