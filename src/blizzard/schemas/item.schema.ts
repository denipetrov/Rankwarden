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
 * use: the classes allowed to use it (`playable_classes`, absent when any can)
 * and the line Blizzard shows under its name ("Legion Season 1 & 2 Elite").
 */
export const itemSchema = z.object({
  id: z.number().int(),
  name: z.string(),
  preview_item: z
    .object({
      requirements: z
        .object({
          playable_classes: z.object({ links: z.array(namedRef).default([]) }).optional(),
        })
        .optional(),
      name_description: z.object({ display_string: z.string() }).optional(),
    })
    .optional(),
});

export type ItemSearchHit = { id: number; name: string };
export type Item = z.infer<typeof itemSchema>;
