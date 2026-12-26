import type { LfgListingInput } from './dto/lfg-listing.dto.js';

/** `Omit` over each member of a union, so the `type` discriminant still narrows. */
type DistributiveOmit<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never;

/**
 * One Looking for group listing in `lfg_listings`.
 *
 * Soulseeker's: every field but four is stored exactly as it sent it, nested
 * times included (they stay ISO strings). Soulseeker reads the collection
 * directly and keeps every LFG rule; Rankwarden only stores and guards it.
 *
 * The four Rankwarden owns, set on every write whatever the body says:
 * - `_id`: the body's `listing.id`.
 * - `version`: 1 on insert, +1 on every replace; a replace names the version
 *   it read, so two concurrent changes cannot overwrite each other.
 * - `createdAt`, `updatedAt`, `expiresAt`: BSON dates, for the TTL index and
 *   the sorts.
 * - `requesterIds`: the distinct account ids in `pending`, `approved` and
 *   `rejected`, behind the `lfg_requester` index.
 */
export type LfgListingDocument = DistributiveOmit<
  LfgListingInput,
  'id' | 'createdAt' | 'updatedAt' | 'expiresAt'
> & {
  _id: string;
  version: number;
  createdAt: Date;
  updatedAt: Date;
  expiresAt: Date;
  requesterIds: string[];
};

/** A listing as the endpoints answer it: as sent, with `id`, the new `version` and ISO times. */
export type StoredLfgListing = LfgListingInput & { version: number };
