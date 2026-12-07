import { z } from 'zod';

/**
 * Static Game Data endpoints read for the season reward catalogue. Only the
 * fields used are declared; the rest of each payload is dropped.
 */

/** GET /data/wow/mount/{mountId} (static namespace) */
export const mountSchema = z.object({
  id: z.number().int(),
  name: z.string(),
  creature_displays: z.array(z.object({ id: z.number().int() })).default([]),
  faction: z.object({ type: z.string() }).optional(),
});
export type GameDataMount = z.infer<typeof mountSchema>;

/** GET /data/wow/media/creature-display/{displayId} (static namespace) */
export const creatureDisplayMediaSchema = z.object({
  assets: z.array(z.object({ value: z.string() })).default([]),
});

/** GET /data/wow/achievement-category/{categoryId} (static namespace) */
export const achievementCategorySchema = z.object({
  id: z.number().int(),
  achievements: z.array(z.object({ id: z.number().int(), name: z.string() })).default([]),
});
export type GameDataAchievementCategory = z.infer<typeof achievementCategorySchema>;

/** GET /data/wow/achievement/{achievementId} (static namespace) */
export const achievementSchema = z.object({
  id: z.number().int(),
  name: z.string(),
  reward_description: z.string().optional(),
  reward_item: z.object({ id: z.number().int(), name: z.string() }).optional(),
});
export type GameDataAchievement = z.infer<typeof achievementSchema>;
