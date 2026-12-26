import type { IndexDescription } from 'mongodb';

/**
 * Indexes on `lfg_listings`. Soulseeker's reads name them (`hint`), so the
 * names and keys are part of the contract with it
 * (`docs/rankwarden-lfg-listings.md` in Soulseeker): renaming one breaks its
 * reads with "hint provided does not correspond to an existing index".
 */
export const LFG_LISTINGS_INDEXES: IndexDescription[] = [
  // Browsing every type, newest first.
  { key: { createdAt: -1 }, name: 'lfg_newest' },
  // Browsing one type.
  { key: { type: 1, createdAt: -1 }, name: 'lfg_type_newest' },
  // An account's own listings.
  { key: { 'owner.accountId': 1, expiresAt: 1 }, name: 'lfg_owner' },
  // The listings an account asked to join.
  { key: { requesterIds: 1, expiresAt: 1 }, name: 'lfg_requester' },
  // Removes a listing when it ends. The TTL monitor runs about once a minute,
  // so every read and write also filters on `expiresAt > now`.
  { key: { expiresAt: 1 }, name: 'lfg_expiry', expireAfterSeconds: 0 },
];
