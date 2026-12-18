import type { Account } from '$types/account';

/**
 * returns the account whose calendars should be listed directly under the
 * Accounts section (without its own collapsible header), or null when every
 * account should keep its header
 */
export const getFlattenedSidebarAccount = (
  accounts: Account[],
  flattenSingleAccount: boolean,
): Account | null => (flattenSingleAccount && accounts.length === 1 ? accounts[0] : null);
