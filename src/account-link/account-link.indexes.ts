import type { IndexDescription } from 'mongodb';

/** Indexes on `account_links`. */
export const ACCOUNT_LINKS_INDEXES: IndexDescription[] = [
  { key: { key: 1 }, name: 'account_link_identity', unique: true },
  // An account's current links, which a new list replaces.
  { key: { accountId: 1 }, name: 'account_link_account' },
];

/**
 * The index on `accountId` that `characters` and `mplus_characters` each carry,
 * so a reader can list one account's characters. Partial: almost every
 * character is linked to no account, and a null would be an index entry each.
 *
 * The filter is `$gt: ''`, which admits every non-empty string and no null.
 * Not `$type: 'string'`, the obvious spelling: the planner does not see that an
 * equality on a string satisfies it, so `find({ accountId })` would ignore the
 * index and scan the collection.
 */
export function accountIndex(name: string): IndexDescription {
  return {
    key: { accountId: 1 },
    name,
    partialFilterExpression: { accountId: { $gt: '' } },
  };
}
