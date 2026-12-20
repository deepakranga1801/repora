import { isOverdue } from './dates';
it('works', () => { expect(isOverdue('2000-01-01')).toBe(true); });
