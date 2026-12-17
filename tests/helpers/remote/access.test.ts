import { describe, expect, it } from 'vitest';
import { planAccessChange } from '../../../src/helpers/remote/access';

const entries = [
  { login: 'boss', accessType: 'OWNER' as const },
  { login: 'alice', accessType: 'WRITE' as const },
];

describe('planAccessChange', () => {
  it('flags a raise, a lowering and a repeat', () => {
    expect(planAccessChange(entries, 'bob', 'READ')).toMatchObject({
      current: 'NONE',
      unchanged: false,
      lowers: false,
    });
    expect(planAccessChange(entries, 'Alice', 'READ').lowers).toBe(true);
    expect(planAccessChange(entries, 'alice', 'NONE').lowers).toBe(true);
    expect(planAccessChange(entries, 'alice', 'WRITE').unchanged).toBe(true);
  });
  it('refuses OWNER, groups, unknown types and a direct owner', () => {
    expect(() => planAccessChange(entries, 'bob', 'OWNER')).toThrow(
      /READ, WRITE/
    );
    expect(() => planAccessChange(entries, '@team', 'READ')).toThrow(/group/);
    expect(() => planAccessChange(entries, 'bob', 'ADMIN')).toThrow(
      /READ, WRITE/
    );
    expect(() => planAccessChange(entries, 'boss', 'READ')).toThrow(/owner/);
  });
});
