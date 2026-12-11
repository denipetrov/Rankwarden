import { z } from 'zod';

const namedRef = z.object({ id: z.number().int(), name: z.string() });

/** GET /data/wow/achievement/index (static namespace): every achievement, id and name. */
export const achievementIndexSchema = z.object({
  achievements: z.array(namedRef),
});

/**
 * GET /data/wow/achievement/{achievementId} (static namespace).
 *
 * `reward_description` is Blizzard's own wording of what the achievement gives
 * ("Seasonal Character Title: Gladiator", "Mount: Calamitous Carrion"); absent
 * when it gives nothing. `reward_item` is the item it hands out, a mount's
 * included.
 */
export const achievementSchema = z.object({
  id: z.number().int(),
  name: z.string(),
  /** What it asks, e.g. "Defeat Ula'tek in the Venomous Abyss on Mythic difficulty." */
  description: z.string().nullish(),
  category: namedRef.optional(),
  reward_description: z.string().nullish(),
  reward_item: namedRef.nullish(),
});

/** GET /data/wow/achievement-category/{categoryId} (static namespace). */
export const achievementCategorySchema = z.object({
  id: z.number().int(),
  name: z.string(),
  achievements: z.array(namedRef).default([]),
});

/** GET /data/wow/mount/index (static namespace): every mount, id and name. */
export const mountIndexSchema = z.object({
  mounts: z.array(namedRef),
});

/**
 * GET /data/wow/mount/{mountId} (static namespace). `creature_displays` are the
 * models the mount is shown with; the first is its own look. `faction` is set
 * on a mount only one side can use (`ALLIANCE`, `HORDE`).
 */
export const mountSchema = z.object({
  id: z.number().int(),
  name: z.string(),
  creature_displays: z.array(z.object({ id: z.number().int() })).default([]),
  faction: z.object({ type: z.string() }).nullish(),
});

/**
 * GET /data/wow/media/creature-display/{creatureDisplayId} (static namespace):
 * the rendered images of a model, `zoom` among them — a public URL on
 * Blizzard's render CDN, e.g.
 * https://render.worldofwarcraft.com/us/npcs/zoom/creature-display-139090.jpg.
 */
export const creatureDisplayMediaSchema = z.object({
  assets: z.array(z.object({ key: z.string(), value: z.string() })).default([]),
});

export type AchievementRef = z.infer<typeof namedRef>;
export type Achievement = z.infer<typeof achievementSchema>;
export type AchievementCategory = z.infer<typeof achievementCategorySchema>;
export type Mount = z.infer<typeof mountSchema>;
