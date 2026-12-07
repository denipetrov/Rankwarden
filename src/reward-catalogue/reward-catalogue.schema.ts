import { z } from 'zod';

/**
 * The checked-in catalogue files, as `npm run rewards:generate` writes them and
 * a person may then correct. Validated at startup, so a hand edit that breaks
 * the shape stops the service rather than reaching a reader.
 *
 * `notes` is what the generator could not settle, for whoever reviews the
 * file. It stays in the file: the schema strips it before anything is stored.
 */

const mountSchema = z.object({
  mountId: z.number().int().positive(),
  name: z.string().min(1),
  spellId: z.number().int().positive().nullable(),
  faction: z.enum(['ALLIANCE', 'HORDE']).nullable(),
  achievementId: z.number().int().positive().nullable(),
  achievementName: z.string().nullable(),
  creatureDisplayId: z.number().int().positive().nullable(),
  image: z.url().nullable(),
});

const setSchema = z.object({
  transmogSetId: z.number().int().positive(),
  name: z.string().min(1),
  elite: z.boolean(),
  classes: z.array(z.object({ id: z.number().int().min(1), name: z.string().min(1) })),
  pieces: z.array(
    z.object({
      slot: z.enum([
        'HEAD',
        'SHOULDER',
        'BACK',
        'CHEST',
        'SHIRT',
        'TABARD',
        'WRIST',
        'HANDS',
        'WAIST',
        'LEGS',
        'FEET',
        'MAIN_HAND',
        'RANGED',
        'OFF_HAND',
      ]),
      appearanceId: z.number().int().positive(),
      displayId: z.number().int().nonnegative(),
      icon: z.url().nullable(),
      itemIds: z.array(z.number().int().positive()).min(1),
    }),
  ),
});

export const pvpCatalogueSeasonSchema = z.object({
  seasonId: z.number().int().positive(),
  expansion: z.string().min(1),
  expansionSeason: z.number().int().positive(),
  name: z.string().min(1),
  prefix: z.string().min(1),
  gladiatorMount: mountSchema.nullable(),
  viciousMounts: z.array(mountSchema),
  sets: z.array(setSchema),
});
export type PvpCatalogueSeason = z.infer<typeof pvpCatalogueSeasonSchema>;

export const mplusRewardSchema = z.object({
  achievementId: z.number().int().positive(),
  achievementName: z.string().min(1),
  tier: z.enum(['explorer', 'conqueror', 'master', 'hero', 'legend', 'myth', 'title', 'champion']),
  description: z.string(),
  title: z.string().nullable(),
  mount: mountSchema.nullable(),
  item: z.object({ id: z.number().int().positive(), name: z.string() }).nullable(),
});

export const mplusCatalogueSeasonSchema = z.object({
  slug: z.string().regex(/^season-[a-z]+-\d+$/),
  expansion: z.string().min(1),
  expansionSeason: z.number().int().positive(),
  name: z.string().min(1),
  rewards: z.array(mplusRewardSchema),
});
export type MplusCatalogueSeason = z.infer<typeof mplusCatalogueSeasonSchema>;

/** One season as the files hold it: the stored fields, plus the review notes. */
const withNotes = { notes: z.array(z.string()).default([]) };

function uniqueBy<T>(key: (entry: T) => unknown, what: string) {
  return (seasons: T[], context: z.RefinementCtx) => {
    const seen = new Set<unknown>();
    for (const season of seasons) {
      if (seen.has(key(season))) {
        context.addIssue({
          code: 'custom',
          message: `${what} ${String(key(season))} is listed twice`,
        });
      }
      seen.add(key(season));
    }
  };
}

export const pvpCatalogueFileSchema = z.object({
  generatedAt: z.string(),
  seasons: z
    .array(pvpCatalogueSeasonSchema.extend(withNotes))
    .superRefine(uniqueBy((season) => season.seasonId, 'PvP season')),
});
export type PvpCatalogueFile = z.infer<typeof pvpCatalogueFileSchema>;

export const mplusCatalogueFileSchema = z.object({
  generatedAt: z.string(),
  seasons: z
    .array(mplusCatalogueSeasonSchema.extend(withNotes))
    .superRefine(uniqueBy((season) => season.slug, 'Mythic+ season')),
});
export type MplusCatalogueFile = z.infer<typeof mplusCatalogueFileSchema>;

/** A season without its review notes: what is stored. */
export function withoutNotes<T extends { notes?: string[] }>(season: T): Omit<T, 'notes'> {
  const stored: Partial<T> = { ...season };
  delete stored.notes;
  return stored as Omit<T, 'notes'>;
}
