import type { Bracket, Region } from '../../blizzard/blizzard.constants.js';

/** A character's standing in one bracket. */
export interface BracketStats {
  /**
   * Place on the ladder, as the last sweep read it. Null for a ladder only the
   * sync endpoint has added so far: a rank comes from the ladder alone, so it
   * is filled in by the next sweep.
   */
  rank: number | null;
  rating: number;
  /**
   * The rating stored on this ladder before the latest write, whether or not
   * it changed: equal to `rating` when the character held steady. A reader
   * compares the two to show movement. Null the first time the character
   * appears on the ladder.
   */
  previousRating: number | null;
  played: number;
  won: number;
  lost: number;
  fetchedAt: Date;
}

/**
 * Where a character came from, which decides how its profile gets filled in.
 *
 * `PvP` characters are found by the ladder sweep, which knows little beyond
 * name, realm and rating, so the enrichment worker fetches their profile
 * separately. `M+` characters arrive with their profile bundled into the one
 * request that finds them, so there is nothing left to enrich.
 */
export type CharacterType = 'PvP' | 'M+';

/**
 * One document per character per season+region, with every bracket they appear
 * in nested under `brackets`. Identity (name, realm, faction) is stored once
 * instead of being repeated for each ladder they show up on.
 */
export interface CharacterDocument {
  seasonId: number;
  region: Region;
  characterId: number;
  /** Set once, when the document is created; nothing reclassifies it later. */
  characterType: CharacterType;
  characterName: string;
  /**
   * `characterName` folded by `searchNameOf`: lowercased, accents removed, so a
   * search for `biba` finds `Bìbà`. Written wherever the name is, never on
   * its own; readers fold their query the same way and match it as an anchored
   * prefix.
   */
  searchName: string;
  realmId: number;
  realmSlug: string;
  faction: string | null;
  /**
   * Whether the player is hidden from readers: false unless the hidden list
   * (`hidden_entries`) names it. Set on every write from that list, never
   * left alone, so a document a write creates is hidden from the start.
   */
  hidden: boolean;
  /**
   * The player account this character belongs to, as Soulseeker last said
   * (`account_links`); null when linked to none. Opaque, and safe to show, but
   * never for a hidden player. Set on every write from that list, matched on
   * `characterId`, which survives renames and realm transfers.
   */
  accountId: string | null;
  /** Full per-bracket payload. Never indexed — read, not searched. */
  brackets: Partial<Record<Bracket, BracketStats>>;
  /**
   * Rating per bracket, mirrored out of `brackets` purely so a single compound
   * wildcard index can serve ordered ladder queries for every bracket at once.
   * One index instead of one per bracket, which would blow MongoDB's cap of 64.
   */
  ratings: Partial<Record<Bracket, number>>;
  updatedAt: Date;
  profile?: CharacterProfile;
  profileStatus?: ProfileStatus;
  /**
   * The two profile endpoints age at different rates, so each carries its own
   * timestamp: race, class, realm and title rarely change, whereas spec and
   * hero talents move whenever a player respecs. Absent means never fetched.
   */
  profileFetchedAt?: Date;
  specsFetchedAt?: Date;
}

/** Blizzard's { id, name } reference, flattened to what we store. */
export interface NamedRef {
  id: number;
  name: string;
}

/**
 * Character detail from the profile endpoints. For `PvP` characters it is
 * filled in by the enrichment worker rather than the leaderboard sweep, because
 * it costs two API requests per character and the hourly quota does not allow
 * refetching every sweep.
 */
export interface CharacterProfile {
  race: NamedRef;
  class: NamedRef;
  spec: NamedRef | null;
  /** Null for characters below the hero-talent level, or with none chosen. */
  heroTalentTree: NamedRef | null;
  /**
   * The active loadout for each spec the character has built, so a UI filtering
   * by spec can show the matching build. The one being played is the entry whose
   * `spec.id` matches `spec` above. Empty when nothing is linkable.
   */
  talentLoadouts: SpecLoadout[];
  level: number;
  gender: string | null;
  guild: NamedRef | null;
  /** Realm display name, e.g. "Demon Soul" — the sweep only knows the slug. */
  realmName: string | null;
  /** Equipped title as Blizzard renders it, e.g. "Galactic Gladiator {name}". */
  title: string | null;
  averageItemLevel: number | null;
  equippedItemLevel: number | null;
  lastLoginAt: Date | null;
}

/** One specialisation's active build, kept paired with the spec it belongs to. */
export interface SpecLoadout {
  spec: NamedRef;
  /** Null when Blizzard reports the loadout without an importable code. */
  talentLoadoutCode: string | null;
  /**
   * The hero tree of *this* spec's build. Distinct from `profile.heroTalentTree`,
   * which is only the active spec's — attributing that one to another spec's
   * ladder yields combinations the game does not permit.
   */
  heroTalentTree: NamedRef | null;
  /**
   * The PvP talents this spec has chosen, in slot order; empty when none are.
   * They belong to the spec rather than to a loadout, and follow it whichever
   * loadout is active. Absent on a document whose specs were last fetched
   * before the field existed, until its next specs refresh.
   */
  pvpTalents: PvpTalent[];
}

/** One chosen PvP talent, as `pvp_talent_slots` reports it. */
export interface PvpTalent {
  /** Blizzard's slot number for it. */
  slot: number;
  /** The PvP talent: `/data/wow/pvp-talent/{id}`. */
  id: number;
  name: string;
  /** The spell it grants: `/data/wow/spell/{spellId}`. Null if Blizzard leaves it out. */
  spellId: number | null;
}

/**
 * Why a character has no profile, so the worker can skip known-gone ones.
 *
 * `unparseable` is deliberately distinct from `missing`: the character exists
 * and its ladder entries are fine, but the payload did not match the schema.
 * Folding the two together would report a live character as deleted and hide a
 * shape change on Blizzard's side behind a routine-looking count.
 */
export type ProfileStatus = 'ok' | 'missing' | 'unparseable';
