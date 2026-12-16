import type { Bracket, Region } from '../blizzard/blizzard.constants.js';
import type { PvpLeaderboard } from '../blizzard/schemas/pvp-leaderboard.schema.js';
import type { BracketStats } from './entities/character.entity.js';

export interface MapLeaderboardContext {
  region: Region;
  bracket: Bracket;
  seasonId: number;
  fetchedAt: Date;
}

/** One character's bracket result, ready to be merged into their document. */
export interface CharacterBracketUpdate {
  seasonId: number;
  region: Region;
  characterId: number;
  characterName: string;
  realmId: number;
  realmSlug: string;
  faction: string | null;
  bracket: Bracket;
  /** As read from the ladder; `previousRating` is taken from storage as it is written. */
  stats: Omit<BracketStats, 'previousRating'>;
}

type LeaderboardEntry = PvpLeaderboard['entries'][number];

/** Who a ladder entry is, as every document built from one records it. */
export function entryCharacter(entry: LeaderboardEntry) {
  return {
    characterId: entry.character.id,
    characterName: entry.character.name,
    realmId: entry.character.realm.id,
    realmSlug: entry.character.realm.slug,
    faction: entry.faction?.type ?? null,
  };
}

/** Where a ladder entry stands and its season's games, missing games read as 0. */
export function entryStanding(entry: LeaderboardEntry) {
  return {
    rank: entry.rank,
    rating: entry.rating,
    played: entry.season_match_statistics?.played ?? 0,
    won: entry.season_match_statistics?.won ?? 0,
    lost: entry.season_match_statistics?.lost ?? 0,
  };
}

/** Splits a Blizzard leaderboard payload into per-character bracket updates. */
export function toCharacterBracketUpdates(
  leaderboard: PvpLeaderboard,
  { region, bracket, seasonId, fetchedAt }: MapLeaderboardContext,
): CharacterBracketUpdate[] {
  return leaderboard.entries.map((entry) => ({
    seasonId,
    region,
    ...entryCharacter(entry),
    bracket,
    stats: { ...entryStanding(entry), fetchedAt },
  }));
}
