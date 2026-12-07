/**
 * The game's own data tables that the reward catalogue reads, as wago.tools
 * publishes them (CSV exports of the client's DB2 files).
 *
 * Blizzard's Web API has no transmog sets at all, and does not say which
 * season a Vicious mount belongs to; the seasons before the API's first have
 * nothing there either. These tables have all of it.
 */

/** The tables read, by their DB2 names. */
export const GAME_TABLES = [
  'Mount',
  'Achievement',
  'TransmogSet',
  'TransmogSetItem',
  'ItemModifiedAppearance',
  'ItemAppearance',
] as const;
export type GameTableName = (typeof GAME_TABLES)[number];

export type CsvRow = Record<string, string>;

export interface MountRow {
  id: number;
  name: string;
  /** The source text with the client's colour codes removed and line breaks as " / ". */
  source: string;
  spellId: number | null;
}

export interface AchievementRow {
  id: number;
  name: string;
  reward: string;
}

export interface TransmogSetRow {
  id: number;
  name: string;
  classMask: number;
  /** ItemNameDescription id: `ELITE_DESCRIPTION` marks the Elite appearance. */
  descriptionId: number;
}

/** Where a piece is worn, from `ItemAppearance.DisplayType`. */
export type RewardSlot =
  | 'HEAD'
  | 'SHOULDER'
  | 'BACK'
  | 'CHEST'
  | 'SHIRT'
  | 'TABARD'
  | 'WRIST'
  | 'HANDS'
  | 'WAIST'
  | 'LEGS'
  | 'FEET'
  | 'MAIN_HAND'
  | 'RANGED'
  | 'OFF_HAND';

/**
 * `ItemAppearance.DisplayType` to the slot. Checked against every set piece's
 * `Item.InventoryType` in the game data (December 2026): one slot each, with
 * chest and robe both 3. Listed in the order the game's paper doll shows them.
 */
const SLOT_BY_DISPLAY_TYPE: ReadonlyMap<number, RewardSlot> = new Map([
  [0, 'HEAD'],
  [1, 'SHOULDER'],
  [9, 'BACK'],
  [3, 'CHEST'],
  [2, 'SHIRT'],
  [10, 'TABARD'],
  [7, 'WRIST'],
  [8, 'HANDS'],
  [4, 'WAIST'],
  [5, 'LEGS'],
  [6, 'FEET'],
  [11, 'MAIN_HAND'],
  [12, 'RANGED'],
  [13, 'OFF_HAND'],
  [15, 'OFF_HAND'],
]);
const SLOT_ORDER: readonly RewardSlot[] = [...new Set(SLOT_BY_DISPLAY_TYPE.values())];

/** Blizzard's render CDN serves every icon by its file id; public, no token. */
const ICON_URL = 'https://render.worldofwarcraft.com/us/icons/56/';

/** One piece of a transmog set: one appearance, whichever of its items is shown. */
export interface RewardSetPiece {
  slot: RewardSlot;
  /** `ItemAppearance` id. */
  appearanceId: number;
  /** `ItemDisplayInfo` id: what a 3D model viewer is given for the slot. */
  displayId: number;
  /** The appearance's icon on Blizzard's render CDN, or null where the game has none. */
  icon: string | null;
  /** The items with this appearance in the set, the set's own item first. */
  itemIds: number[];
}

/** The tables reduced to what the catalogue needs, so the CSVs can be dropped. */
export interface GameTables {
  mounts: MountRow[];
  achievements: AchievementRow[];
  transmogSets: TransmogSetRow[];
  /** Transmog set id to its pieces, in paper-doll order. */
  piecesBySet: Map<number, RewardSetPiece[]>;
}

/** ItemNameDescription "Elite". */
export const ELITE_DESCRIPTION = 3859;

/** Parses a CSV with quoted fields, as wago.tools exports it. */
export function parseCsv(text: string): CsvRow[] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let quoted = false;

  for (let index = 0; index < text.length; index++) {
    const char = text[index];

    if (quoted) {
      if (char === '"' && text[index + 1] === '"') {
        field += '"';
        index++;
      } else if (char === '"') {
        quoted = false;
      } else {
        field += char;
      }
    } else if (char === '"') {
      quoted = true;
    } else if (char === ',') {
      row.push(field);
      field = '';
    } else if (char === '\n') {
      row.push(field.endsWith('\r') ? field.slice(0, -1) : field);
      rows.push(row);
      row = [];
      field = '';
    } else {
      field += char;
    }
  }
  if (field !== '' || row.length > 0) rows.push([...row, field]);

  const [header, ...body] = rows;
  if (!header) return [];

  return body.map((cells) => Object.fromEntries(header.map((name, i) => [name, cells[i] ?? ''])));
}

/** A mount's source text as plain text: "Achievement: Gladiator: Midnight Season 2 / Category: …". */
export function plainSource(text: string): string {
  return text
    .replace(/\|c[0-9A-Fa-f]{8}|\|r/g, '')
    .replace(/\|n/g, ' / ')
    .replace(/\s+/g, ' ')
    .trim();
}

const toNumber = (value: string | undefined): number => Number(value ?? '') || 0;

/**
 * Reduces the raw tables. Throws if one lacks a column it needs, so a change
 * in the export's shape fails the build loudly instead of producing a season
 * with no sets.
 */
export function buildGameTables(raw: Record<GameTableName, CsvRow[]>): GameTables {
  const required: Record<GameTableName, string[]> = {
    Mount: ['ID', 'Name_lang', 'SourceText_lang', 'SourceSpellID'],
    Achievement: ['ID', 'Title_lang', 'Reward_lang'],
    TransmogSet: ['ID', 'Name_lang', 'ClassMask', 'ItemNameDescriptionID'],
    TransmogSetItem: ['TransmogSetID', 'ItemModifiedAppearanceID', 'Flags'],
    ItemModifiedAppearance: ['ID', 'ItemID', 'ItemAppearanceID'],
    ItemAppearance: ['ID', 'DisplayType', 'ItemDisplayInfoID', 'DefaultIconFileDataID'],
  };
  for (const [table, columns] of Object.entries(required) as [GameTableName, string[]][]) {
    const first = raw[table][0];
    const missing = first ? columns.filter((column) => !(column in first)) : columns;
    if (missing.length > 0) {
      throw new Error(`Game table ${table} has no ${missing.join(', ')} (or no rows)`);
    }
  }

  const piecesBySet = buildPieces(raw);

  return {
    mounts: raw.Mount.map((row) => ({
      id: toNumber(row.ID),
      name: row.Name_lang,
      source: plainSource(row.SourceText_lang),
      spellId: toNumber(row.SourceSpellID) || null,
    })),
    achievements: raw.Achievement.map((row) => ({
      id: toNumber(row.ID),
      name: row.Title_lang,
      reward: row.Reward_lang,
    })),
    transmogSets: raw.TransmogSet.map((row) => ({
      id: toNumber(row.ID),
      name: row.Name_lang,
      classMask: toNumber(row.ClassMask),
      descriptionId: toNumber(row.ItemNameDescriptionID),
    })),
    piecesBySet,
  };
}

/**
 * Groups each set's items by appearance: a set lists every item that carries
 * a look (the PvP and the honor version, say), and one look is one piece.
 * Pieces whose appearance or slot the tables do not know are left out.
 */
function buildPieces(raw: Record<GameTableName, CsvRow[]>): Map<number, RewardSetPiece[]> {
  const modified = new Map(raw.ItemModifiedAppearance.map((row) => [row.ID, row]));
  const appearances = new Map(raw.ItemAppearance.map((row) => [row.ID, row]));
  const bySet = new Map<number, Map<number, RewardSetPiece & { primary: Set<number> }>>();

  for (const row of raw.TransmogSetItem) {
    const link = modified.get(row.ItemModifiedAppearanceID);
    const appearance = link && appearances.get(link.ItemAppearanceID);
    const slot = appearance && SLOT_BY_DISPLAY_TYPE.get(toNumber(appearance.DisplayType));
    const itemId = toNumber(link?.ItemID);
    if (!appearance || !slot || !itemId) continue;

    const setId = toNumber(row.TransmogSetID);
    const pieces = bySet.get(setId) ?? new Map();
    bySet.set(setId, pieces);

    const appearanceId = toNumber(appearance.ID);
    const icon = toNumber(appearance.DefaultIconFileDataID);
    const piece = pieces.get(appearanceId) ?? {
      slot,
      appearanceId,
      displayId: toNumber(appearance.ItemDisplayInfoID),
      icon: icon ? `${ICON_URL}${icon}.jpg` : null,
      itemIds: [],
      primary: new Set<number>(),
    };
    pieces.set(appearanceId, piece);

    if (!piece.itemIds.includes(itemId)) piece.itemIds.push(itemId);
    // Flag 1 marks the item the set is collected through.
    if (toNumber(row.Flags) & 1) piece.primary.add(itemId);
  }

  const result = new Map<number, RewardSetPiece[]>();
  for (const [setId, pieces] of bySet) {
    result.set(
      setId,
      [...pieces.values()]
        .map(({ primary, itemIds, ...piece }) => ({
          ...piece,
          itemIds: itemIds.sort((a, b) => Number(primary.has(b)) - Number(primary.has(a)) || a - b),
        }))
        .sort(
          (a, b) =>
            SLOT_ORDER.indexOf(a.slot) - SLOT_ORDER.indexOf(b.slot) ||
            a.appearanceId - b.appearanceId,
        ),
    );
  }

  return result;
}
