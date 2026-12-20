import { describe, it, expect } from 'vitest';
import { formatNumber } from './format';

describe('formatNumber', () => { it('formats', () => { expect(formatNumber(1000)).toBeTruthy(); }); });
