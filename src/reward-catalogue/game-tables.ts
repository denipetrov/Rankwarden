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

/** The tables reduced to what the catalogue needs, so the CSVs can be dropped. */
export interface GameTables {
  mounts: MountRow[];
  achievements: AchievementRow[];
  transmogSets: TransmogSetRow[];
  /** Transmog set id to the item ids it is made of. */
  itemsBySet: Map<number, number[]>;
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
    TransmogSetItem: ['TransmogSetID', 'ItemModifiedAppearanceID'],
    ItemModifiedAppearance: ['ID', 'ItemID'],
  };
  for (const [table, columns] of Object.entries(required) as [GameTableName, string[]][]) {
    const first = raw[table][0];
    const missing = first ? columns.filter((column) => !(column in first)) : columns;
    if (missing.length > 0) {
      throw new Error(`Game table ${table} has no ${missing.join(', ')} (or no rows)`);
    }
  }

  const itemByAppearance = new Map(
    raw.ItemModifiedAppearance.map((row) => [row.ID, toNumber(row.ItemID)]),
  );
  const itemsBySet = new Map<number, number[]>();
  for (const row of raw.TransmogSetItem) {
    const item = itemByAppearance.get(row.ItemModifiedAppearanceID);
    if (!item) continue;

    const setId = toNumber(row.TransmogSetID);
    const items = itemsBySet.get(setId) ?? [];
    items.push(item);
    itemsBySet.set(setId, items);
  }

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
    itemsBySet,
  };
}
