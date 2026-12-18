import { describe, expect, it } from 'vitest';
import { getFlattenedSidebarAccount } from '$utils/sidebar';
import { makeAccount } from '../fixtures';

describe('getFlattenedSidebarAccount', () => {
  it('returns the only account when flattening is enabled', () => {
    const account = makeAccount({ id: 'only' });
    expect(getFlattenedSidebarAccount([account], true)).toBe(account);
  });

  it('keeps the account header when flattening is disabled', () => {
    expect(getFlattenedSidebarAccount([makeAccount({ id: 'only' })], false)).toBeNull();
  });

  it('keeps account headers when there are no accounts or several', () => {
    expect(getFlattenedSidebarAccount([], true)).toBeNull();
    expect(
      getFlattenedSidebarAccount([makeAccount({ id: 'a' }), makeAccount({ id: 'b' })], true),
    ).toBeNull();
  });
});
