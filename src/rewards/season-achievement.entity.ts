/** A mount, with what a page needs to show it. */
export interface SeasonMount {
  /** Blizzard's mount id. */
  id: number;
  name: string;
  /** The mount's model (`creature_displays[0]`); what a 3D viewer takes. Null if Blizzard lists none. */
  creatureDisplayId: number | null;
  /**
   * The model's rendered image, a public URL on Blizzard's render CDN (no token
   * needed), e.g. https://render.worldofwarcraft.com/us/npcs/zoom/creature-display-139090.jpg.
   * Null if Blizzard has none.
   */
  image: string | null;
}

/**
 * One achievement a season awards something for, as Blizzard describes it:
 * a title, a mount, or another item.
 *
 * Stored with a PvP season's titles and cutoffs (`season_state.achievements`,
 * `archive_seasons.achievements`) and on a Mythic+ season
 * (`mplus_seasons.rewards.achievements`). Every field is Blizzard's own data,
 * read at runtime — except for the seasons Blizzard does not cover, whose
 * entries are written in `legacy-pvp-seasons.ts` (`achievementsSource:
 * 'static'` on their `archive_seasons` documents).
 */
export interface SeasonAchievement {
  /** Null only for a static season's title no achievement belongs to. */
  achievementId: number | null;
  /** As Blizzard names it, e.g. "Gladiator: Midnight Season 2". */
  name: string;
  /** Blizzard's own wording of the reward, e.g. "Seasonal Character Title: Gladiator". */
  reward: string | null;
  /**
   * The title, where the reward text names one ("Gladiator"). Null when it
   * gives none, or names none ("Reward: Pennant & Seasonal Character Title").
   */
  title: string | null;
  /** The mount, where the reward item is one Blizzard's mount index lists. */
  mount: SeasonMount | null;
  /** The reward item as Blizzard gives it, a mount's own item included. */
  item: { id: number; name: string } | null;
}
