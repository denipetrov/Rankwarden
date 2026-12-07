import { existsSync } from 'node:fs';
import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';

import {
  achievementCategorySchema,
  achievementSchema,
  creatureDisplayMediaSchema,
  mountSchema,
} from './blizzard/schemas/game-data.schema.js';
import { buildGameTables, GAME_TABLES, parseCsv } from './reward-catalogue/game-tables.js';
import { KNOWN_PVP_SEASONS } from './reward-catalogue/pvp-seasons.js';
import {
  buildMplusSeasons,
  buildPvpSeason,
  MPLUS_EXPANSIONS,
  type Built,
  type RewardSources,
} from './reward-catalogue/reward-catalogue.builder.js';
import {
  mplusCatalogueFileSchema,
  pvpCatalogueFileSchema,
  type MplusCatalogueSeason,
  type PvpCatalogueSeason,
} from './reward-catalogue/reward-catalogue.schema.js';

/**
 * Writes the checked-in reward catalogue: `npm run rewards:generate`.
 *
 *   src/reward-catalogue/data/pvp-season-rewards.json    every known PvP season
 *   src/reward-catalogue/data/mplus-season-rewards.json  every Mythic+ season with rewards
 *
 * Run from the repository root, after `npm run build`, with the Blizzard
 * client id and secret in the environment (`.env` is read).
 *
 *   --season <id>   rebuild one PvP season (repeatable)
 *   --mplus <slug>  rebuild one Mythic+ season (repeatable)
 *   --all           rebuild everything
 *
 * With no flags only seasons missing from the files are built, so a season
 * corrected by hand is never overwritten. Optional maintenance: the service
 * builds and settles every season the files lack at runtime, with the same
 * rules (`RewardCatalogueService`), so nothing here is needed for a new
 * season. Use it only to pin a hand correction into the seed. Whatever the
 * rules could not settle is printed and kept in the season's `notes`.
 *
 * Standalone, without Nest: it charges no quota and needs no database.
 */
const DATA_DIR = path.resolve('src/reward-catalogue/data');
const PVP_FILE = path.join(DATA_DIR, 'pvp-season-rewards.json');
const MPLUS_FILE = path.join(DATA_DIR, 'mplus-season-rewards.json');
const WAGO_BASE_URL = process.env.WAGO_BASE_URL ?? 'https://wago.tools/db2';
const BLIZZARD_API = 'https://us.api.blizzard.com';
const BLIZZARD_TOKEN = 'https://oauth.battle.net/token';

const args = process.argv.slice(2);
const named = (flag: string) =>
  args.flatMap((arg, index) => (args[index - 1] === flag ? [arg] : []));
const regenerateAll = args.includes('--all');
const pvpNamed = new Set(named('--season').map(Number));
const mplusNamed = new Set(named('--mplus'));

let token: string | undefined;

async function blizzard(pathname: string): Promise<unknown> {
  if (!token) {
    const id = process.env.BLIZZARD_CLIENT_ID;
    const secret = process.env.BLIZZARD_CLIENT_SECRET;
    if (!id || !secret)
      throw new Error('BLIZZARD_CLIENT_ID and BLIZZARD_CLIENT_SECRET are required');

    const response = await fetch(BLIZZARD_TOKEN, {
      method: 'POST',
      headers: {
        authorization: `Basic ${Buffer.from(`${id}:${secret}`).toString('base64')}`,
        'content-type': 'application/x-www-form-urlencoded',
      },
      body: 'grant_type=client_credentials',
    });
    if (!response.ok) throw new Error(`Blizzard token: HTTP ${response.status}`);
    token = ((await response.json()) as { access_token: string }).access_token;
  }

  const url = new URL(`${BLIZZARD_API}/${pathname}`);
  url.searchParams.set('namespace', 'static-us');
  url.searchParams.set('locale', 'en_US');

  for (let attempt = 1; ; attempt++) {
    const response = await fetch(url, { headers: { authorization: `Bearer ${token}` } });
    if (response.ok) return response.json();
    if (response.status === 404) return null;
    if (attempt >= 3 || ![429, 500, 502, 503, 504].includes(response.status)) {
      throw new Error(`Blizzard ${pathname}: HTTP ${response.status}`);
    }
    await new Promise((resolve) => setTimeout(resolve, 1_000 * attempt));
  }
}

const sources: RewardSources = {
  mount: async (id) => {
    const payload = await blizzard(`data/wow/mount/${id}`);
    return payload ? mountSchema.parse(payload) : null;
  },
  creatureDisplayImage: async (id) => {
    const payload = await blizzard(`data/wow/media/creature-display/${id}`);
    return payload ? (creatureDisplayMediaSchema.parse(payload).assets[0]?.value ?? null) : null;
  },
  achievementCategory: async (id) => {
    const payload = await blizzard(`data/wow/achievement-category/${id}`);
    return payload ? achievementCategorySchema.parse(payload) : null;
  },
  achievement: async (id) => {
    const payload = await blizzard(`data/wow/achievement/${id}`);
    return payload ? achievementSchema.parse(payload) : null;
  },
};

async function readTables() {
  const raw = {} as Parameters<typeof buildGameTables>[0];
  for (const name of GAME_TABLES) {
    const response = await fetch(`${WAGO_BASE_URL}/${name}/csv`, {
      headers: { 'user-agent': 'Rankwarden' },
    });
    if (!response.ok) throw new Error(`wago.tools ${name}: HTTP ${response.status}`);
    raw[name] = parseCsv(await response.text());
  }

  return buildGameTables(raw);
}

async function readFileSeasons<T>(file: string, parse: (value: unknown) => { seasons: T[] }) {
  return existsSync(file) ? parse(JSON.parse(await readFile(file, 'utf8'))).seasons : [];
}

function report(label: string, notes: string[], facts: string[]): void {
  console.log(`${label}: ${facts.join(', ')}`);
  for (const note of notes) console.log(`  needs review: ${note}`);
}

async function writeCatalogue(file: string, seasons: unknown[]): Promise<void> {
  const generatedAt = new Date().toISOString().slice(0, 10);
  await writeFile(file, `${JSON.stringify({ generatedAt, seasons }, null, 2)}\n`);
  console.log(`Wrote ${path.relative(process.cwd(), file)} (${seasons.length} seasons)`);
}

async function main(): Promise<void> {
  const tables = await readTables();

  const pvp = new Map<number, Built<PvpCatalogueSeason>>(
    (await readFileSeasons(PVP_FILE, (value) => pvpCatalogueFileSchema.parse(value))).map(
      (season) => [season.seasonId, season],
    ),
  );
  for (const identity of KNOWN_PVP_SEASONS) {
    const wanted = regenerateAll || pvpNamed.has(identity.seasonId) || !pvp.has(identity.seasonId);
    if (!wanted) continue;

    const season = await buildPvpSeason(identity, tables, sources);
    pvp.set(season.seasonId, season);
    report(`PvP ${season.seasonId} ${season.name} (${season.prefix})`, season.notes, [
      `Gladiator mount ${season.gladiatorMount?.name ?? '-'}`,
      `${season.viciousMounts.length} Vicious`,
      `${season.sets.length} sets`,
    ]);
  }

  const mplus = new Map<string, Built<MplusCatalogueSeason>>(
    (await readFileSeasons(MPLUS_FILE, (value) => mplusCatalogueFileSchema.parse(value))).map(
      (season) => [season.slug, season],
    ),
  );
  for (const season of await buildMplusSeasons(sources, tables, null)) {
    const wanted = regenerateAll || mplusNamed.has(season.slug) || !mplus.has(season.slug);
    if (!wanted) continue;

    mplus.set(season.slug, season);
    report(`Mythic+ ${season.slug}`, season.notes, [`${season.rewards.length} rewards`]);
  }

  await writeCatalogue(
    PVP_FILE,
    [...pvp.values()].sort((a, b) => a.seasonId - b.seasonId),
  );
  const order = Object.values(MPLUS_EXPANSIONS);
  await writeCatalogue(
    MPLUS_FILE,
    [...mplus.values()].sort(
      (a, b) =>
        order.indexOf(a.expansion) - order.indexOf(b.expansion) ||
        a.expansionSeason - b.expansionSeason,
    ),
  );
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
