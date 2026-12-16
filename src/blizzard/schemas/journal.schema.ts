import { z } from 'zod';

const namedRef = z.object({ id: z.number().int(), name: z.string() });

/** GET /data/wow/journal-expansion/index (static namespace): every expansion of the Adventure Guide. */
export const journalExpansionIndexSchema = z.object({
  tiers: z.array(namedRef).default([]),
});

/**
 * GET /data/wow/journal-expansion/{id} (static namespace): an expansion's raids
 * as the Adventure Guide lists them, world bosses ("Midnight") included.
 */
export const journalExpansionSchema = z.object({
  id: z.number().int(),
  name: z.string(),
  raids: z.array(namedRef).default([]),
});

/** GET /data/wow/journal-instance/{id} (static namespace): a raid and its bosses, in order. */
export const journalInstanceSchema = z.object({
  id: z.number().int(),
  name: z.string(),
  encounters: z.array(namedRef).default([]),
});

/** GET /data/wow/journal-encounter/{id} (static namespace): a boss and its loot. */
export const journalEncounterSchema = z.object({
  id: z.number().int(),
  name: z.string(),
  items: z.array(z.object({ item: namedRef })).default([]),
});

export type JournalRef = z.infer<typeof namedRef>;
export type JournalExpansion = z.infer<typeof journalExpansionSchema>;
export type JournalInstance = z.infer<typeof journalInstanceSchema>;
export type JournalEncounter = z.infer<typeof journalEncounterSchema>;
