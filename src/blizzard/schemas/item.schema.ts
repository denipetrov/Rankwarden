import { z } from 'zod';

const namedRef = z.object({ id: z.number().int(), name: z.string() });

/**
 * GET /data/wow/search/item (static namespace). Each result's name comes in
 * every locale. Blizzard serves at most 1,000 results for a query, however it
 * is paged, so a long list is walked by id range.
 */
export const itemSearchSchema = z.object({
  results: z
    .array(
      z.object({
        data: z.object({
          id: z.number().int(),
          name: z.record(z.string(), z.string()),
        }),
      }),
    )
    .default([]),
});

/**
 * GET /data/wow/item/{itemId} (static namespace), only what the Gladiator sets
 * use: the classes allowed to use it (`playable_classes`, absent when any can),
 * the faction it is for (`faction`, absent when either can: some tabards),
 * the line Blizzard shows under its name ("Legion Season 1 & 2 Elite") and its
 * Use text ("Use: Collect the appearances of the Gladiator's and Merciless
 * Gladiator's weapons sets."). A mount's item names its Use spell as the mount
 * ("Living Infernal Core" → "Felblaze Infernal").
 */
export const itemSchema = z.object({
  id: z.number().int(),
  name: z.string(),
  preview_item: z
    .object({
      requirements: z
        .object({
          playable_classes: z.object({ links: z.array(namedRef).default([]) }).optional(),
          faction: z.object({ value: z.object({ type: z.string() }) }).optional(),
        })
        .optional(),
      name_description: z.object({ display_string: z.string() }).optional(),
      spells: z
        .array(z.object({ spell: namedRef.optional(), description: z.string().nullish() }))
        .default([]),
    })
    .optional(),
});

export type ItemSearchHit = { id: number; name: string };
export type Item = z.infer<typeof itemSchema>;
