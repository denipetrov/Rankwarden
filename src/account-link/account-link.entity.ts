import type { AccountRegion } from './dto/account-characters.dto.js';

/**
 * One character linked to a player account, as Soulseeker last listed it.
 *
 * Present while the account lists the character; moved when another account
 * lists it (the last login wins); removed when its account sends a list
 * without it. Every write of `characters` and `mplus_characters` sets
 * `accountId` from here, so a document created later — a new season's, or one
 * re-earned after dropping off a ladder — carries the account from its first
 * write.
 *
 * The account id is opaque: an HMAC Soulseeker derives from the Battle.net
 * account id with a secret only it holds. It groups characters and can be shown
 * publicly; Rankwarden never derives anything from it.
 */
export interface AccountLinkDocument {
  /**
   * `region/realmSlug/lowercased-name`, as `mplusCharacterKey` builds it: the
   * key `mplus_characters` is matched on, and the one `hidden_entries` uses.
   */
  key: string;
  region: AccountRegion;
  realmSlug: string;
  /** As Blizzard spells it. */
  name: string;
  /** Blizzard's character id in its region: what `characters` is matched on. */
  characterId: number;
  accountId: string;
  /** When the character was linked to this account (or moved to it). */
  linkedAt: Date;
}
