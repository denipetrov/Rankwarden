import { z } from 'zod';

import { REGIONS } from '../../blizzard/blizzard.constants.js';

/**
 * Soulseeker's login covers Blizzard's four regions; China has its own
 * Battle.net, which it does not log in with.
 */
export type AccountRegion = (typeof REGIONS)[number];

/**
 * One character of the account: named as `POST /hidden` names a player, plus
 * Blizzard's id.
 */
const accountCharacter = z.object({
  region: z.enum(REGIONS),
  realmSlug: z.string().trim().min(1),
  /** As Blizzard spells it; compared lowercased, as `/hidden` does. */
  name: z.string().trim().min(1),
  /** Blizzard's character id in its region: what `characters.characterId` holds. */
  characterId: z.number().int().positive(),
});

/**
 * The body of `POST /accounts/characters`: every WoW character of one
 * Battle.net account, in every region. Replaces what was held for the account.
 *
 * Kept identical to Soulseeker's `src/rankwarden/dto/account-characters.dto.ts`,
 * which validates the body before sending it: a 400 from here means the two
 * have drifted.
 */
export const accountCharactersSchema = z.object({
  /** Opaque: an HMAC of the Battle.net id, never the id itself. */
  accountId: z.string().regex(/^[\w-]{22}$/),
  characters: z.array(accountCharacter).max(1000),
});

export type AccountCharactersInput = z.infer<typeof accountCharactersSchema>;
export type AccountCharacter = AccountCharactersInput['characters'][number];
