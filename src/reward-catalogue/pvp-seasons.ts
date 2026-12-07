/**
 * Every PvP season, by Blizzard's PvP season id — which is the game's own
 * running season count, so the seasons before the API's first still line up.
 *
 * `prefix` is the season's name as its titles and gear carry it. `mount` names
 * the Gladiator mount where it is not "<prefix> Gladiator's …": The Burning
 * Crusade's Nether Drakes.
 *
 * A season missing here is identified at runtime from Blizzard's season name
 * and the game's mount table (`identifyPvpSeason`), so a new season needs no
 * edit; adding it here only pins what was found.
 */
export interface PvpSeasonIdentity {
  seasonId: number;
  expansion: string;
  expansionSeason: number;
  prefix: string;
  mount?: string;
}

const season = (
  seasonId: number,
  expansion: string,
  expansionSeason: number,
  prefix: string,
  mount?: string,
): PvpSeasonIdentity => ({
  seasonId,
  expansion,
  expansionSeason,
  prefix,
  ...(mount ? { mount } : {}),
});

export const KNOWN_PVP_SEASONS: readonly PvpSeasonIdentity[] = [
  season(1, 'The Burning Crusade', 1, 'Gladiator', 'Swift Nether Drake'),
  season(2, 'The Burning Crusade', 2, 'Merciless', 'Merciless Nether Drake'),
  season(3, 'The Burning Crusade', 3, 'Vengeful', 'Vengeful Nether Drake'),
  season(4, 'The Burning Crusade', 4, 'Brutal', 'Brutal Nether Drake'),
  season(5, 'Wrath of the Lich King', 1, 'Deadly'),
  season(6, 'Wrath of the Lich King', 2, 'Furious'),
  season(7, 'Wrath of the Lich King', 3, 'Relentless'),
  season(8, 'Wrath of the Lich King', 4, 'Wrathful'),
  season(9, 'Cataclysm', 1, 'Vicious'),
  season(10, 'Cataclysm', 2, 'Ruthless'),
  season(11, 'Cataclysm', 3, 'Cataclysmic'),
  season(12, 'Mists of Pandaria', 1, 'Malevolent'),
  season(13, 'Mists of Pandaria', 2, 'Tyrannical'),
  season(14, 'Mists of Pandaria', 3, 'Grievous'),
  season(15, 'Mists of Pandaria', 4, 'Prideful'),
  season(16, 'Warlords of Draenor', 1, 'Primal'),
  season(17, 'Warlords of Draenor', 2, 'Wild'),
  season(18, 'Warlords of Draenor', 3, 'Warmongering'),
  season(19, 'Legion', 1, 'Vindictive'),
  season(20, 'Legion', 2, 'Fearless'),
  season(21, 'Legion', 3, 'Cruel'),
  season(22, 'Legion', 4, 'Ferocious'),
  season(23, 'Legion', 5, 'Fierce'),
  season(24, 'Legion', 6, 'Dominant'),
  season(25, 'Legion', 7, 'Demonic'),
  season(26, 'Battle for Azeroth', 1, 'Dread'),
  season(27, 'Battle for Azeroth', 2, 'Sinister'),
  season(28, 'Battle for Azeroth', 3, 'Notorious'),
  season(29, 'Battle for Azeroth', 4, 'Corrupted'),
  season(30, 'Shadowlands', 1, 'Sinful'),
  season(31, 'Shadowlands', 2, 'Unchained'),
  season(32, 'Shadowlands', 3, 'Cosmic'),
  season(33, 'Shadowlands', 4, 'Eternal'),
  season(34, 'Dragonflight', 1, 'Crimson'),
  season(35, 'Dragonflight', 2, 'Obsidian'),
  season(36, 'Dragonflight', 3, 'Verdant'),
  season(37, 'Dragonflight', 4, 'Draconic'),
  season(38, 'The War Within', 1, 'Forged'),
  season(39, 'The War Within', 2, 'Prized'),
  season(40, 'The War Within', 3, 'Astral'),
  season(41, 'Midnight', 1, 'Galactic'),
  season(42, 'Midnight', 2, 'Venomous'),
];

/**
 * "Midnight Season 2" out of Blizzard's season name, "Player vs. Player
 * (Midnight Season 2)". Null for a name without one: Blizzard sent none for
 * the seasons before Dragonflight.
 */
export function parseSeasonLabel(
  seasonName: string | undefined,
): { expansion: string; expansionSeason: number } | null {
  const match = /\(?\s*(.+?) Season (\d+)\s*\)?$/.exec(
    seasonName?.replace(/^Player vs\. Player\s*/, '') ?? '',
  );
  if (!match) return null;

  return { expansion: match[1].trim(), expansionSeason: Number(match[2]) };
}
