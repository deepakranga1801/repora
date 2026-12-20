/** What a change does to the project, for the people who review it: its reach, and what it makes worse or better. */
import { diffSnapshots, makeSnapshot, type SnapshotDiff } from '../history/snapshots.js';
import { diffImpact, type DiffImpact } from './diff-impact.js';
import { checkRules } from './rules.js';
import type { ArchitectureGraph, RuleViolation } from './types.js';

export interface ChangeReview {
  impact: DiffImpact;
  rules?: {
    /** All violations when there is no earlier version to compare with. */
    broken: RuleViolation[];
    fixed: RuleViolation[];
    total: number;
  };
  /** Only with an earlier version. */
  since?: Pick<SnapshotDiff, 'scoreDelta' | 'cycles' | 'complexity'> & { score: number };
}

/** Complexity from which a function is hard to follow, and growth that is worth a remark. */
const HARD = 10, GROWTH = 3;

/** The rules are those of the new version, for both: otherwise a change of the rules would look like a change of the code. */
function ruleChanges(after: ArchitectureGraph, before: ArchitectureGraph | undefined): ChangeReview['rules'] {
  const definitions = after.rules?.definitions;
  if (!definitions) return undefined;
  const now = checkRules(after, definitions, { limit: Infinity }).violations;
  const then = before ? checkRules(before, definitions, { limit: Infinity }).violations : [];
  const nowIds = new Set(now.map((v) => v.id)), thenIds = new Set(then.map((v) => v.id));
  return { broken: now.filter((v) => !thenIds.has(v.id)), fixed: then.filter((v) => !nowIds.has(v.id)), total: now.length };
}

export function reviewChange(after: ArchitectureGraph, diff: string, before?: ArchitectureGraph): ChangeReview {
  const review: ChangeReview = { impact: diffImpact(after, diff), rules: ruleChanges(after, before) };
  if (!before) return review;
  const { scoreDelta, cycles, complexity } = diffSnapshots(makeSnapshot(before), makeSnapshot(after));
  review.since = { score: after.health.score, scoreDelta, cycles, complexity: complexity.filter((c) => c.to > HARD && c.to - c.from >= GROWTH) };
  return review;
}
