import { z } from 'zod';

import {
  DEFAULT_OAUTH_REGION,
  OAUTH_REGIONS,
  REGIONS,
  type Region,
} from '../blizzard/blizzard.constants.js';
import { placeholdersIn } from '../common/utils/path-template.js';
import {
  AGGREGATE_REGION,
  DEFAULT_RAID_RANKING_REGIONS,
  MAX_RUNS_PAGE,
  MPLUS_SEASON_DUNGEONS,
  RAID_DIFFICULTIES,
  RAID_RANKING_MAX_PAGE_SIZE,
  RAID_RANKING_PAGE_SIZE,
  RAID_RANKING_TOP,
  RAID_RANKING_REGIONS,
  RAIDERIO_REGIONS,
  RUNS_PER_PAGE,
  type RaidDifficulty,
  type RaiderIoRegion,
  type RaidRankingRegion,
} from '../raiderio/raiderio.constants.js';

const split = (value: string) =>
  value
    .split(',')
    .map((part) => part.trim())
    .filter(Boolean);

const trimTrailingSlashes = (value: string) => {
  let trimmed = value;
  while (trimmed.endsWith('/')) trimmed = trimmed.slice(0, -1);

  return trimmed;
};

/**
 * The path of one upstream endpoint, relative to that upstream's host.
 *
 * Configuration rather than code, so a path the upstream renames can be
 * corrected in the deployment without a new build. `placeholders` are the
 * `{name}` parts the service fills in per request. A template must use each of
 * them and no other: one left out would send every request to the same
 * address, and a misspelt one would fail on the first call, mid-run, instead of
 * at boot.
 */
const pathTemplate = (fallback: string, placeholders: readonly string[] = []) =>
  z
    .string()
    .default(fallback)
    .transform((value, ctx) => {
      let path = trimTrailingSlashes(value.trim());
      while (path.startsWith('/')) path = path.slice(1);

      if (path.length === 0) {
        ctx.addIssue({ code: 'custom', message: 'must not be empty' });
        return z.NEVER;
      }

      if (/[\s?#]/.test(path) || path.includes('://')) {
        ctx.addIssue({
          code: 'custom',
          message: 'must be a path only: no host, query string, fragment or whitespace',
        });
        return z.NEVER;
      }

      const used = placeholdersIn(path);
      const braces = (names: readonly string[]) => names.map((name) => `{${name}}`).join(', ');
      const missing = placeholders.filter((name) => !used.includes(name));
      const unknown = used.filter((name) => !placeholders.includes(name));

      if (missing.length > 0 || unknown.length > 0) {
        ctx.addIssue({
          code: 'custom',
          message:
            `expects ${placeholders.length > 0 ? braces(placeholders) : 'no placeholders'}` +
            (missing.length > 0 ? `; missing ${braces(missing)}` : '') +
            (unknown.length > 0 ? `; unknown ${braces(unknown)}` : ''),
        });
        return z.NEVER;
      }

      return path;
    });

/**
 * Comma-separated regions, every one of which must be a region we actually
 * serve. Previously a free-form list filtered by `isRegion` at four separate
 * call sites, so `us,eur` booted reporting two regions and ingested one. A typo
 * in the deployment config is a boot failure, not a silent halving of coverage.
 */
const regionCsv = (fallback: string) =>
  z
    .string()
    .default(fallback)
    .transform((value, ctx) => {
      const parts = split(value).map((part) => part.toLowerCase());

      if (parts.length === 0) {
        ctx.addIssue({ code: 'custom', message: 'must name at least one region' });
        return z.NEVER;
      }

      const unknown = parts.filter((part) => !(REGIONS as readonly string[]).includes(part));

      if (unknown.length > 0) {
        ctx.addIssue({
          code: 'custom',
          message: `unknown region(s) ${unknown.join(', ')}; expected any of ${REGIONS.join(', ')}`,
        });
        return z.NEVER;
      }

      return [...new Set(parts)] as Region[];
    });

/**
 * Comma-separated Raider.io regions.
 *
 * Its own validator rather than a reuse of `regionCsv`, because the two lists
 * genuinely differ: Raider.io serves `cn`, which the global Blizzard Game Data
 * API does not. It also rejects `world` by name - that pseudo-region is the
 * union of the real ones, so ingesting it alongside them would fetch every run
 * twice and leave the runs with no region of their own to be filtered by, and
 * the failure would look like duplicated data rather than a configuration
 * mistake.
 */
const raiderIoRegionCsv = (fallback: string) =>
  z
    .string()
    .default(fallback)
    .transform((value, ctx) => {
      const parts = split(value).map((part) => part.toLowerCase());

      if (parts.length === 0) {
        ctx.addIssue({ code: 'custom', message: 'must name at least one region' });
        return z.NEVER;
      }

      if (parts.includes(AGGREGATE_REGION)) {
        ctx.addIssue({
          code: 'custom',
          message:
            `"${AGGREGATE_REGION}" is the union of every other region, so ingesting it ` +
            'alongside them would store each run twice; list the real regions instead',
        });
        return z.NEVER;
      }

      const unknown = parts.filter(
        (part) => !(RAIDERIO_REGIONS as readonly string[]).includes(part),
      );

      if (unknown.length > 0) {
        ctx.addIssue({
          code: 'custom',
          message:
            `unknown region(s) ${unknown.join(', ')}; ` +
            `expected any of ${RAIDERIO_REGIONS.join(', ')}`,
        });
        return z.NEVER;
      }

      return [...new Set(parts)] as RaiderIoRegion[];
    });

/**
 * Comma-separated raid-ranking boards. `world` is welcome here, unlike in
 * `RAIDERIO_REGIONS`: the world ranking is a board of its own, not a second
 * copy of the regional ones.
 */
const raidRankingRegionCsv = (fallback: string) =>
  z
    .string()
    .default(fallback)
    .transform((value, ctx) => {
      const parts = split(value).map((part) => part.toLowerCase());

      if (parts.length === 0) {
        ctx.addIssue({ code: 'custom', message: 'must name at least one region' });
        return z.NEVER;
      }

      const unknown = parts.filter(
        (part) => !(RAID_RANKING_REGIONS as readonly string[]).includes(part),
      );

      if (unknown.length > 0) {
        ctx.addIssue({
          code: 'custom',
          message:
            `unknown region(s) ${unknown.join(', ')}; ` +
            `expected any of ${RAID_RANKING_REGIONS.join(', ')}`,
        });
        return z.NEVER;
      }

      return [...new Set(parts)] as RaidRankingRegion[];
    });

/** Comma-separated raid difficulties, each of which the rankings endpoint must know. */
const raidDifficultyCsv = (fallback: string) =>
  z
    .string()
    .default(fallback)
    .transform((value, ctx) => {
      const parts = split(value).map((part) => part.toLowerCase());

      if (parts.length === 0) {
        ctx.addIssue({ code: 'custom', message: 'must name at least one difficulty' });
        return z.NEVER;
      }

      const unknown = parts.filter(
        (part) => !(RAID_DIFFICULTIES as readonly string[]).includes(part),
      );

      if (unknown.length > 0) {
        ctx.addIssue({
          code: 'custom',
          message:
            `unknown difficulty(ies) ${unknown.join(', ')}; ` +
            `expected any of ${RAID_DIFFICULTIES.join(', ')}`,
        });
        return z.NEVER;
      }

      return [...new Set(parts)] as RaidDifficulty[];
    });

/**
 * Every environment variable the service reads, validated once at boot.
 * Anything missing or malformed fails fast instead of surfacing mid-sweep.
 */
export const envSchema = z.object({
  // Blizzard OAuth — consumed by @denipetrov/blizz-auth.
  BLIZZARD_CLIENT_ID: z.string().min(1),
  BLIZZARD_CLIENT_SECRET: z.string().min(1),
  BLIZZARD_REGION: z.enum(OAUTH_REGIONS).default(DEFAULT_OAUTH_REGION),

  // Blizzard Game Data API.
  BLIZZARD_REGIONS: regionCsv(REGIONS.join(',')),
  /**
   * Host template for the Game Data API; `{region}` is substituted per call.
   * Also what lets a runtime rehearsal point a running binary at a fake server.
   * Left unset it produces exactly the production URLs.
   */
  BLIZZARD_API_HOST_TEMPLATE: z
    .string()
    .default('https://{region}.api.blizzard.com')
    .refine((value) => value.includes('{region}'), {
      message: 'must contain the {region} placeholder',
    })
    .refine((value) => value.startsWith('http://') || value.startsWith('https://'), {
      message: 'must start with http:// or https://',
    })
    .transform(trimTrailingSlashes),
  // Endpoint paths under that host. See `pathTemplate`.
  BLIZZARD_PATH_PVP_SEASON_INDEX: pathTemplate('data/wow/pvp-season/index'),
  BLIZZARD_PATH_PVP_SEASON: pathTemplate('data/wow/pvp-season/{seasonId}', ['seasonId']),
  BLIZZARD_PATH_PVP_LEADERBOARD_INDEX: pathTemplate(
    'data/wow/pvp-season/{seasonId}/pvp-leaderboard/index',
    ['seasonId'],
  ),
  BLIZZARD_PATH_PVP_LEADERBOARD: pathTemplate(
    'data/wow/pvp-season/{seasonId}/pvp-leaderboard/{bracket}',
    ['seasonId', 'bracket'],
  ),
  BLIZZARD_PATH_PVP_REWARD_INDEX: pathTemplate('data/wow/pvp-season/{seasonId}/pvp-reward/index', [
    'seasonId',
  ]),
  BLIZZARD_PATH_PLAYABLE_SPECIALIZATION: pathTemplate('data/wow/playable-specialization/{specId}', [
    'specId',
  ]),
  // Static game data for season titles and mounts (`SeasonAchievementsService`).
  BLIZZARD_PATH_ACHIEVEMENT_INDEX: pathTemplate('data/wow/achievement/index'),
  BLIZZARD_PATH_ACHIEVEMENT: pathTemplate('data/wow/achievement/{achievementId}', [
    'achievementId',
  ]),
  BLIZZARD_PATH_ACHIEVEMENT_CATEGORY: pathTemplate('data/wow/achievement-category/{categoryId}', [
    'categoryId',
  ]),
  BLIZZARD_PATH_MOUNT_INDEX: pathTemplate('data/wow/mount/index'),
  BLIZZARD_PATH_MOUNT: pathTemplate('data/wow/mount/{mountId}', ['mountId']),
  BLIZZARD_PATH_CREATURE_DISPLAY_MEDIA: pathTemplate(
    'data/wow/media/creature-display/{creatureDisplayId}',
    ['creatureDisplayId'],
  ),
  /** Item search: `name.en_US`, `orderby`, `_pageSize` and an `id=[from,]` range as query. */
  BLIZZARD_PATH_ITEM_SEARCH: pathTemplate('data/wow/search/item'),
  BLIZZARD_PATH_ITEM: pathTemplate('data/wow/item/{itemId}', ['itemId']),
  BLIZZARD_PATH_JOURNAL_EXPANSION_INDEX: pathTemplate('data/wow/journal-expansion/index'),
  BLIZZARD_PATH_JOURNAL_EXPANSION: pathTemplate('data/wow/journal-expansion/{expansionId}', [
    'expansionId',
  ]),
  BLIZZARD_PATH_JOURNAL_INSTANCE: pathTemplate('data/wow/journal-instance/{instanceId}', [
    'instanceId',
  ]),
  BLIZZARD_PATH_JOURNAL_ENCOUNTER: pathTemplate('data/wow/journal-encounter/{encounterId}', [
    'encounterId',
  ]),
  BLIZZARD_PATH_CHARACTER_PROFILE: pathTemplate(
    'profile/wow/character/{realmSlug}/{characterName}',
    ['realmSlug', 'characterName'],
  ),
  BLIZZARD_PATH_CHARACTER_SPECIALIZATIONS: pathTemplate(
    'profile/wow/character/{realmSlug}/{characterName}/specializations',
    ['realmSlug', 'characterName'],
  ),
  /**
   * How long reference data read from Blizzard is reused before it is asked
   * for again: a season's bracket list, and the record of a season that has
   * finished. Held in memory, so a restart empties it. 0 switches it off.
   *
   * Half a day by default. A bracket list changes when a specialisation is
   * added, which happens with a patch, not within a day; the cost of a stale
   * one is a new ladder picked up at most this much late.
   */
  BLIZZARD_REFERENCE_CACHE_TTL_MS: z.coerce.number().int().nonnegative().default(43_200_000),
  BLIZZARD_LOCALE: z.string().default('en_US'),
  BLIZZARD_REQUEST_TIMEOUT_MS: z.coerce.number().int().positive().default(30_000),
  BLIZZARD_RETRY_LIMIT: z.coerce.number().int().nonnegative().default(3),
  /**
   * Retries for the per-character profile endpoints, which are the ones that
   * scale with the population rather than with the bracket count.
   *
   * Deliberately lower than `BLIZZARD_RETRY_LIMIT`. At the defaults a pass is
   * 500 characters x 2 requests every 5 minutes — 12,000 requests an hour
   * before a single retry, against a 36,000/hour quota. Retrying each of those
   * three times turns a degraded upstream into 48,000 and puts enrichment alone
   * over the cap, starving the sweep that actually serves the boards. A ladder
   * fetch is worth several attempts because there are only ~332 of them; a
   * character is not.
   */
  PROFILE_RETRY_LIMIT: z.coerce.number().int().nonnegative().default(1),
  BLIZZARD_CONCURRENCY: z.coerce.number().int().positive().default(8),

  // MongoDB.
  MONGODB_URI: z.string().min(1),
  MONGODB_DB: z.string().min(1).default('rankwarden'),
  /**
   * What the service may do to the database structure at startup.
   *
   * `ensure` creates collections and indexes itself: right for development and
   * for tests, which start from an empty database. `verify` only checks them and
   * refuses to start when something is missing: right for production, where the
   * structure belongs to the deploy step (`npm run db:schema`) and the service
   * runs as a database user that cannot create an index even if it tried.
   */
  DB_SCHEMA_MODE: z.enum(['ensure', 'verify']).default('ensure'),
  /**
   * How long one socket read may wait before the driver gives up on it. The
   * driver's own default is no limit, which lets a query on a half-open
   * connection hang for good — and a hung query holds its job "running", which
   * blocks every job below it in priority for as long. Five minutes is far
   * above the slowest aggregation here (representation over a full board).
   */
  MONGODB_SOCKET_TIMEOUT_MS: z.coerce.number().int().positive().default(300_000),

  // Ingestion cadence.
  INGEST_INTERVAL_MS: z.coerce.number().int().positive().default(3_600_000),
  INGEST_RUN_ON_STARTUP: z
    .enum(['true', 'false'])
    .default('true')
    .transform((value) => value === 'true'),

  // Profile enrichment (race, class, spec, hero talents).
  PROFILE_ENRICHMENT_ENABLED: z
    .enum(['true', 'false'])
    .default('true')
    .transform((value) => value === 'true'),
  PROFILE_INTERVAL_MS: z.coerce.number().int().positive().default(300_000),
  /**
   * Upper bound on characters per enrichment run — a safety ceiling on memory
   * and run length, not the working batch. The working batch is computed each
   * run from how many characters are due and what the hourly quota share still
   * allows, and is only ever lowered by this.
   *
   * It has to sit comfortably above what the share needs, or it silently
   * becomes the binding limit: at the old 500, a specs-only pass bought 500
   * requests a run, 6,000 an hour — against ~6,800 an hour of steady demand at
   * 143k characters, so the queue was already on the edge of falling behind.
   */
  PROFILE_BATCH_SIZE: z.coerce.number().int().positive().default(2_000),
  /** Race, class, realm, title — changes rarely, so refreshed weekly. */
  PROFILE_SUMMARY_TTL_MS: z.coerce.number().int().positive().default(604_800_000),
  /** Spec and hero talents — moves whenever a player respecs. */
  PROFILE_SPECS_TTL_MS: z.coerce.number().int().positive().default(86_400_000),
  PROFILE_CONCURRENCY: z.coerce.number().int().positive().default(8),
  /**
   * How long a character waits after a transient enrichment failure before it
   * is eligible again. Short, because the data is fine and only the fetch
   * failed — but non-zero, because a character that is never stamped sorts
   * ahead of everything forever and starves the queue.
   */
  PROFILE_RETRY_BACKOFF_MS: z.coerce.number().int().positive().default(900_000),
  PROFILE_REQUESTS_PER_SECOND: z.coerce.number().positive().default(20),

  /** Every other scheduler has an off switch; this one needs it for the same
   * reason, so a test or a rehearsal can boot without it calling out. */
  SEASON_REFRESH_ENABLED: z
    .enum(['true', 'false'])
    .default('true')
    .transform((value) => value === 'true'),
  /** How often to re-check which season is active, independently of sweeps. */
  SEASON_REFRESH_INTERVAL_MS: z.coerce.number().int().positive().default(86_400_000),
  /**
   * Re-reads the current season's title cutoffs onto `season_state` after every
   * sweep: one request per region. Off, the current season shows no cutoffs.
   */
  SEASON_REWARDS_ENABLED: z
    .enum(['true', 'false'])
    .default('true')
    .transform((value) => value === 'true'),

  // Season transition: retiring a finished season from the live collections.
  SEASON_TRANSITION_ENABLED: z
    .enum(['true', 'false'])
    .default('true')
    .transform((value) => value === 'true'),
  /** Fallback cadence; a detected rollover also ticks immediately. */
  SEASON_TRANSITION_CHECK_INTERVAL_MS: z.coerce.number().int().positive().default(3_600_000),
  /** Only purge a season the archive already holds in full. */
  SEASON_PURGE_REQUIRE_ARCHIVE: z
    .enum(['true', 'false'])
    .default('true')
    .transform((value) => value === 'true'),
  /**
   * Log the full plan at warn level and delete nothing.
   *
   * Defaults to ON, unlike the other flags. On a first deploy mid-season the
   * purge gate is already open — `transitionAt` is the current season's start,
   * which is in the past — so a live default would delete every archived season
   * below the current one at boot, before anyone had seen a plan. Deleting is
   * therefore an explicit opt-in.
   */
  SEASON_PURGE_DRY_RUN: z
    .enum(['true', 'false'])
    .default('true')
    .transform((value) => value === 'true'),

  // Archive of finished seasons.
  ARCHIVE_ENABLED: z
    .enum(['true', 'false'])
    .default('true')
    .transform((value) => value === 'true'),
  ARCHIVE_CHECK_INTERVAL_MS: z.coerce.number().int().positive().default(3_600_000),
  /**
   * How long an archive tick — PvP or Mythic+ — waits for the jobs above it to
   * finish before giving up on the tick. Waited for rather than skipped: every
   * hourly job starts at boot, so an archive tick lands on the hourly sweep
   * every time, and skipping it meant the archives ran only at warm-up. Below
   * the hourly interval, so a tick that gives up never overlaps the next.
   * 0 skips at once.
   */
  ARCHIVE_WAIT_FOR_IDLE_MS: z.coerce.number().int().nonnegative().default(1_200_000),
  /** Breather between seasons so a backfill does not monopolise the quota. */
  ARCHIVE_SEASON_PAUSE_MS: z.coerce.number().int().nonnegative().default(5_000),
  ARCHIVE_CONCURRENCY: z.coerce.number().int().positive().default(4),
  /** Top N by rating kept per bracket. Blizzard already returns about this many. */
  ARCHIVE_MAX_ENTRIES_PER_BRACKET: z.coerce.number().int().positive().default(5_000),
  /**
   * Oldest season to archive; 0 means every season Blizzard still serves. The
   * full history is roughly 20M rows / 5GB, so this is the knob for trading
   * completeness against disk.
   */
  ARCHIVE_MIN_SEASON: z.coerce.number().int().nonnegative().default(0),
  /** Newest season to archive; 0 means no upper bound. Pairs with the minimum
   * to target a single season or a range. */
  ARCHIVE_MAX_SEASON: z.coerce.number().int().nonnegative().default(0),
  ARCHIVE_REQUESTS_PER_SECOND: z.coerce.number().positive().default(10),

  // Daily spec-representation snapshots ("flavour of the month").
  REPRESENTATION_ENABLED: z
    .enum(['true', 'false'])
    .default('true')
    .transform((value) => value === 'true'),
  REPRESENTATION_CHECK_INTERVAL_MS: z.coerce.number().int().positive().default(3_600_000),
  // The rating cutoffs are not a setting: they are `REPRESENTATION_MIN_RATINGS`
  // from `@denipetrov/spirit-link/constants`, shared with the backend and the
  // front end so all three agree on which cutoffs exist.

  // Raider.io - the Mythic+ upstream. Metered separately from Blizzard.
  /**
   * Application key from https://raider.io/settings/apps. Optional, because the
   * service runs perfectly well with Mythic+ switched off, and requiring it
   * would break every existing deployment at boot. `MPLUS_ENABLED` without a
   * key is rejected below, which is the case that actually matters.
   */
  RAIDER_IO_API_KEY: z.string().default(''),
  /** Base url. Also what lets the integration harness point at a dead port. */
  RAIDERIO_API_BASE_URL: z
    .string()
    .default('https://raider.io/api/v1')
    .refine((value) => value.startsWith('http://') || value.startsWith('https://'), {
      message: 'must start with http:// or https://',
    })
    .transform(trimTrailingSlashes),
  // Endpoint paths under that base url. See `pathTemplate`.
  RAIDERIO_PATH_MPLUS_RUNS: pathTemplate('mythic-plus/runs'),
  RAIDERIO_PATH_MPLUS_SEASON_CUTOFFS: pathTemplate('mythic-plus/season-cutoffs'),
  RAIDERIO_PATH_MPLUS_STATIC_DATA: pathTemplate('mythic-plus/static-data'),
  RAIDERIO_PATH_RAID_STATIC_DATA: pathTemplate('raiding/static-data'),
  RAIDERIO_PATH_RAID_RANKINGS: pathTemplate('raiding/raid-rankings'),
  RAIDERIO_PATH_BOSS_RANKINGS: pathTemplate('raiding/boss-rankings'),
  /** Regions to ingest M+ runs for. Includes `cn`, which Blizzard's list cannot. */
  RAIDERIO_REGIONS: raiderIoRegionCsv(RAIDERIO_REGIONS.join(',')),
  RAIDERIO_REQUEST_TIMEOUT_MS: z.coerce.number().int().positive().default(30_000),
  RAIDERIO_RETRY_LIMIT: z.coerce.number().int().nonnegative().default(2),
  /** Pages fetched in parallel. At ~0.65s a page, 12 is ~18 pages a second. */
  RAIDERIO_CONCURRENCY: z.coerce.number().int().positive().default(12),
  /**
   * Pages fetched between budget checks and writes.
   *
   * The batch is what bounds memory: a page is 20 runs of 5 characters, so 50
   * pages is ~1,000 runs held before a write. It is also how often the
   * per-minute budget and the coordinator are re-consulted, which matters
   * because a full pass runs for minutes and both can change underneath it.
   */
  RAIDERIO_PAGE_BATCH: z.coerce.number().int().positive().default(50),
  /**
   * Pages per region per pass, counted from zero. The endpoint refuses `page`
   * above 1000, so 1001 is the whole leaderboard: 20,020 runs. Lower it to
   * trade coverage for time - `mythicScore` gets less complete as it falls.
   */
  RAIDERIO_MAX_PAGES: z.coerce
    .number()
    .int()
    .positive()
    .default(MAX_RUNS_PAGE + 1),
  /**
   * Runs Raider.io serves per page of `/mythic-plus/runs`. Not a choice: the
   * endpoint takes no page size, so this states what upstream does and must be
   * changed only when upstream changes. It is how a complete archive is told
   * from a short one.
   */
  RAIDERIO_RUNS_PER_PAGE: z.coerce.number().int().positive().default(RUNS_PER_PAGE),
  /**
   * The highest `page` the runs endpoint accepts, counted from zero. Likewise a
   * statement about upstream: `RAIDERIO_MAX_PAGES` and `MPLUS_ARCHIVE_PAGES`
   * may not ask for more pages than this allows.
   */
  RAIDERIO_MAX_RUNS_PAGE: z.coerce.number().int().nonnegative().default(MAX_RUNS_PAGE),
  /**
   * Raider.io's cap, in requests a minute, across the whole client.
   *
   * Their documentation states 200/minute for unauthenticated callers and lifts
   * it for registered applications; a 300-request burst on the configured key
   * drew no 429, and no rate-limit header is exposed on a success, so this is
   * configuration rather than something readable from a response. Lower it if
   * 429s appear - the client honours `Retry-After`, but a budget that never
   * runs short is better than retries that do.
   */
  RAIDERIO_MINUTE_LIMIT: z.coerce.number().int().positive().default(1_000),
  /** Fraction of the cap ever planned against; the rest absorbs in-flight requests. */
  RAIDERIO_UTILISATION: z.coerce.number().positive().max(1).default(0.9),
  /**
   * Token bucket, paced to the per-minute ceiling. Kept a little under
   * `RAIDERIO_MINUTE_LIMIT x RAIDERIO_UTILISATION / 60` so a burst at the start
   * of a minute cannot spend the window before the budget notices.
   */
  RAIDERIO_REQUESTS_PER_SECOND: z.coerce.number().positive().default(14),
  /**
   * The most of each minute's usable budget the Mythic+ archive may spend.
   *
   * A cap, not a courtesy: the archive and the live pass draw from one
   * per-minute window, and the archive runs in exactly the gaps before a live
   * pass begins. Capped at half, a live pass always starts with at least half
   * the minute and has the rest within one window.
   */
  RAIDERIO_ARCHIVE_SHARE: z.coerce.number().positive().max(1).default(0.5),
  /**
   * How long a job waits for a spent minute to free before giving up.
   *
   * One window by default, which is always enough once lower-priority spend
   * has stopped. Zero restores the old behaviour of stopping on the spot, which
   * is what the test harness uses so a spent budget is observable without a
   * sixty-second sleep.
   */
  RAIDERIO_BUDGET_WAIT_MS: z.coerce.number().int().nonnegative().default(60_000),

  // Mythic+ ingestion.
  /**
   * Off by default, unlike every other job's flag.
   *
   * Mythic+ is the only job that needs a credential the service did not
   * previously have, so a default of on would stop an existing deployment from
   * booting the moment it took this build — the `RAIDER_IO_API_KEY` check below
   * would fire on configuration that was complete yesterday. Opting in is one
   * line next to the key it needs.
   */
  MPLUS_ENABLED: z
    .enum(['true', 'false'])
    .default('false')
    .transform((value) => value === 'true'),
  /**
   * How often the M+ pass re-runs. A pass is ~1,001 requests a region, so at
   * five regions and six hours it is ~20,000 requests a day against a ceiling
   * of 1,000 a minute - the interval is chosen for how fast the ladder moves
   * and how much Mongo churn is reasonable, not for the quota.
   */
  MPLUS_INTERVAL_MS: z.coerce.number().int().positive().default(21_600_000),
  /**
   * How far apart a Mythic+ season's start and a PvP season's start may be for
   * the two to count as the same game season. Blizzard's Mythic+ season record
   * names nothing, so a Mythic+ season finds its titles and mounts through the
   * PvP season that opened with it (whose achievements Blizzard does name).
   * Measured: 0 days for most seasons, 7 for The War Within 1 and Midnight 1,
   * 15 for Dragonflight 1. 30 days by default.
   */
  MPLUS_REWARDS_PVP_START_TOLERANCE_MS: z.coerce.number().int().positive().default(2_592_000_000),
  /**
   * How long a Mythic+ pass waits for live PvP ingestion (a sweep or
   * enrichment) before giving up on its remaining regions. The pass pauses at
   * its next batch boundary and resumes where it was; a scheduled pass that
   * finds live ingestion running waits the same way before starting. 0 makes
   * the pass stop at once, as it did before pausing existed.
   */
  MPLUS_YIELD_WAIT_MS: z.coerce.number().int().nonnegative().default(600_000),

  // Mythic+ archive of finished seasons.
  /**
   * Off by default for the same reason as `MPLUS_ENABLED`: it needs the
   * Raider.io key, which a deployment that predates Mythic+ does not have.
   */
  MPLUS_ARCHIVE_ENABLED: z
    .enum(['true', 'false'])
    .default('false')
    .transform((value) => value === 'true'),
  /**
   * How often the archive looks for work. Cheap once history is in: a tick is
   * one indexed read, plus the catalogue refresh when that is due.
   */
  MPLUS_ARCHIVE_CHECK_INTERVAL_MS: z.coerce.number().int().positive().default(3_600_000),
  /**
   * Pages of each region's board archived per season, counted from zero — the
   * same boards the live pass reads, one per `RAIDERIO_REGIONS` entry. 100 is
   * 2,000 runs a region, ~500 requests a season at five regions. Kept shallow:
   * the archive is a record of the top of each region's season, not a copy.
   */
  MPLUS_ARCHIVE_PAGES: z.coerce.number().int().positive().default(100),
  /**
   * First expansion the catalogue walks from. The walk continues upward until an
   * expansion answers with no seasons, so a new expansion needs no change here.
   */
  MPLUS_CATALOGUE_FIRST_EXPANSION: z.coerce.number().int().positive().default(6),
  /**
   * How long the season catalogue is trusted before it is re-read.
   *
   * It has to be re-read at all because a season only becomes archivable when
   * it ends, and Raider.io lists a running season with a placeholder end
   * (`2030-01-01`) that it replaces with the real date afterwards. A catalogue
   * read once and never again would never see a season finish.
   */
  MPLUS_CATALOGUE_TTL_MS: z.coerce.number().int().positive().default(86_400_000),

  /**
   * Keeps the raid catalogue (`raids`) loaded from Raider.io. Off by default
   * for the same reason as the Mythic+ jobs: it needs `RAIDER_IO_API_KEY`,
   * which a deployment predating it does not have.
   */
  RAID_CATALOGUE_ENABLED: z
    .enum(['true', 'false'])
    .default('false')
    .transform((value) => value === 'true'),
  /**
   * First expansion the raid catalogue walks from; 6 is Legion, the first
   * Raider.io lists raids for. The walk continues upward until an expansion is
   * unsupported, so a new expansion needs no change here.
   */
  RAID_CATALOGUE_FIRST_EXPANSION: z.coerce.number().int().positive().default(6),
  /** How stale the raid catalogue may get before a check re-reads it. */
  RAID_CATALOGUE_TTL_MS: z.coerce.number().int().positive().default(86_400_000),
  /** How often the catalogue's age is checked. Costs no request inside the TTL. */
  RAID_CATALOGUE_CHECK_INTERVAL_MS: z.coerce.number().int().positive().default(3_600_000),

  /**
   * Keeps the latest Blizzard posts from the official forums' Blue Tracker in
   * `forum_posts`, for a news section. Off by default like every job added
   * after the first release, so a deployment opts in.
   */
  NEWS_ENABLED: z
    .enum(['true', 'false'])
    .default('false')
    .transform((value) => value === 'true'),
  /**
   * The tracker's post list. A Discourse group feed: twenty posts a page,
   * newest first, paged with `before_post_id` — it ignores `page`.
   */
  NEWS_FORUM_URL: z
    .string()
    .url()
    .default('https://us.forums.blizzard.com/en/wow/groups/blizzard-tracker/posts.json'),
  /**
   * Pages read per run. Twenty posts a page, so 25 keeps the latest 500, and
   * the collection is trimmed to that many after every run.
   */
  NEWS_PAGES: z.coerce.number().int().min(1).max(100).default(25),
  /**
   * How often the tracker is read. A run is `NEWS_PAGES` requests. The lowest
   * priority in the service: nothing is read at boot, the first run comes once
   * the first sweep, enrichment pass and Mythic+ pass are done, and every run
   * waits for the other jobs to be idle first.
   */
  NEWS_INTERVAL_MS: z.coerce.number().int().positive().default(10_800_000),
  /**
   * How long a run waits for the other jobs to be idle before giving up until
   * the next tick. Below `NEWS_INTERVAL_MS`, so a run that gives up never
   * overlaps the next one. 0 skips at once.
   */
  NEWS_WAIT_FOR_IDLE_MS: z.coerce.number().int().nonnegative().default(3_600_000),
  /**
   * Pause between two pages of a run. The forum rate-limits anonymous clients,
   * and nothing about a news feed is urgent enough to risk that.
   */
  NEWS_REQUEST_DELAY_MS: z.coerce.number().int().nonnegative().default(1_000),
  NEWS_REQUEST_TIMEOUT_MS: z.coerce.number().int().positive().default(15_000),

  /**
   * Keeps the PvP Gladiator sets in `gear`: Blizzard's "Ensemble: [Elite ]<Prefix>
   * Gladiator's …" (armor) and "Arsenal: …" (weapons) items and "<Prefix>
   * Gladiator's Tabard", each with its classes, faction and seasons. Off by default like every job added after
   * the first release, so a deployment opts in.
   */
  GEAR_ENABLED: z
    .enum(['true', 'false'])
    .default('false')
    .transform((value) => value === 'true'),
  /**
   * How often Blizzard's item search is walked for new Gladiator sets and
   * tabards: about five requests, plus one per set not stored yet. The first run comes once the
   * first sweep and enrichment pass are done.
   */
  GEAR_INTERVAL_MS: z.coerce.number().int().positive().default(86_400_000),

  /**
   * Keeps `raids.rewards`: each raid's titles and other achievement rewards,
   * its Ahead of the Curve and Cutting Edge achievements and its boss mounts,
   * from Blizzard. Reads the raids the catalogue stores, so it does nothing
   * without them. Off by default, so a deployment opts in.
   */
  RAID_REWARDS_ENABLED: z
    .enum(['true', 'false'])
    .default('false')
    .transform((value) => value === 'true'),
  /**
   * How often the raids still running are read again. The first run reads every
   * raid (about a thousand requests, once); a raid read after it ended is kept.
   */
  RAID_REWARDS_INTERVAL_MS: z.coerce.number().int().positive().default(86_400_000),

  /**
   * Keeps each raid's boards — the top hundred guilds at each difficulty — and
   * the guilds on them (`guilds`). Needs the catalogue it hangs off, so it is refused
   * without `RAID_CATALOGUE_ENABLED`.
   */
  /**
   * Keeps a board per boss as well (`bosses`): the first fifty guilds to kill
   * each boss, on every board and difficulty the raid rankings read, in the
   * same run. One request a board: 245 bosses make the first run some 3,700
   * requests. Needs `RAID_RANKINGS_ENABLED`.
   */
  BOSS_RANKINGS_ENABLED: z
    .enum(['true', 'false'])
    .default('false')
    .transform((value) => value === 'true'),
  RAID_RANKINGS_ENABLED: z
    .enum(['true', 'false'])
    .default('false')
    .transform((value) => value === 'true'),
  /**
   * The boards read for each raid: `world` and any real region. `cn` is served
   * too and left out by default; its guilds still appear on the world board.
   */
  RAID_RANKINGS_REGIONS: raidRankingRegionCsv(DEFAULT_RAID_RANKING_REGIONS.join(',')),
  /** The difficulties read on each board, in the order they are read. */
  RAID_RANKINGS_DIFFICULTIES: raidDifficultyCsv(RAID_DIFFICULTIES.join(',')),
  /**
   * Boards read at once. A board's own pages stay in order, so this is also the
   * most ranking requests in flight; upstream is slow at this endpoint, and the
   * shared token bucket still paces them.
   */
  RAID_RANKINGS_CONCURRENCY: z.coerce.number().int().positive().max(20).default(5),
  /**
   * How often the boards are read. Every run reads each open raid's boards; a
   * finished raid's are read once after it finished and then left.
   */
  RAID_RANKINGS_INTERVAL_MS: z.coerce.number().int().positive().default(3_600_000),
  /**
   * Timeout for one board, in place of `RAIDERIO_REQUEST_TIMEOUT_MS`. An old
   * raid's board that upstream has not cached took 40-60s when checked live,
   * and its gateway gives up at 60s, so the usual 30s would abandon requests
   * that were about to answer.
   */
  RAID_RANKINGS_REQUEST_TIMEOUT_MS: z.coerce.number().int().positive().default(75_000),
  /** Guilds kept per board: the top this many. */
  RAID_RANKINGS_TOP: z.coerce.number().int().positive().default(RAID_RANKING_TOP),
  /**
   * Guilds asked for per ranking request, so a board is
   * `RAID_RANKINGS_TOP / RAID_RANKINGS_PAGE_SIZE` requests. Small on purpose:
   * the endpoint's cost is per guild and far from flat, and a hundred in one
   * request times out at upstream's gateway on older raids. The endpoint
   * serves 200 at most.
   */
  RAID_RANKINGS_PAGE_SIZE: z.coerce
    .number()
    .int()
    .positive()
    .max(RAID_RANKING_MAX_PAGE_SIZE)
    .default(RAID_RANKING_PAGE_SIZE),

  // Mythic+ seasons: which one is current, and retiring the one it replaced.
  /**
   * Checks the Mythic+ season on its own schedule: the catalogue at boot and
   * whenever its TTL is up, and which season is current in each region. Idle
   * unless `MPLUS_ENABLED` or `MPLUS_ARCHIVE_ENABLED` is on. A live pass checks
   * for itself too, so switching this off delays noticing a transition rather
   * than breaking ingestion.
   */
  MPLUS_SEASON_REFRESH_ENABLED: z
    .enum(['true', 'false'])
    .default('true')
    .transform((value) => value === 'true'),
  /**
   * How often. Hourly where the PvP check is daily, because a check here costs
   * no request unless the catalogue is due; this is how late a season opening
   * or ending is noticed when no pass runs first.
   */
  MPLUS_SEASON_CHECK_INTERVAL_MS: z.coerce.number().int().positive().default(3_600_000),
  MPLUS_TRANSITION_ENABLED: z
    .enum(['true', 'false'])
    .default('true')
    .transform((value) => value === 'true'),
  /** Fallback cadence; a detected rollover also ticks, once any running pass has finished. */
  MPLUS_TRANSITION_CHECK_INTERVAL_MS: z.coerce.number().int().positive().default(3_600_000),
  /**
   * Only retire a superseded season once the Mythic+ archive holds it
   * (`complete`, or `unarchivable` when Raider.io refuses it). With the archive
   * switched off, nothing is ever retired while this is on.
   */
  MPLUS_PURGE_REQUIRE_ARCHIVE: z
    .enum(['true', 'false'])
    .default('true')
    .transform((value) => value === 'true'),
  /**
   * Log the plan and delete nothing.
   *
   * Off by default, where `SEASON_PURGE_DRY_RUN` is on. The PvP default guards
   * a first deploy deleting every archived season at boot. Here the live pass
   * already deleted a superseded season the moment it rolled, with no archive
   * check at all, so there is no stored history to protect on a first deploy -
   * and a dry-run default would leave every rolled season in place until
   * someone remembered to flip it.
   */
  MPLUS_PURGE_DRY_RUN: z
    .enum(['true', 'false'])
    .default('false')
    .transform((value) => value === 'true'),

  // Runtime.
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().int().positive().default(3000),
  LOG_LEVEL: z.enum(['error', 'warn', 'log', 'debug', 'verbose']).default('log'),

  // Shared Blizzard quota. One hourly budget that every job draws from.
  /** Blizzard's documented cap on the whole client. */
  QUOTA_HOURLY_LIMIT: z.coerce.number().int().positive().default(36_000),
  /**
   * Fraction of the cap ever planned against. The rest absorbs requests already
   * in flight when a check is made, and retries on batches sized before they
   * failed — neither of which a budget can see coming.
   */
  QUOTA_UTILISATION: z.coerce.number().positive().max(1).default(0.9),
  /** Enrichment plans at most `QUOTA_HOURLY_LIMIT / this` requests an hour. */
  QUOTA_ENRICHMENT_HEADROOM: z.coerce.number().min(1).default(3),
  /**
   * Requests an hour held back for the sweep before anything else may spend.
   * A sweep is ~340 at four regions; this leaves room for its retries.
   */
  QUOTA_SWEEP_RESERVE: z.coerce.number().int().nonnegative().default(1_000),
});

/**
 * The shares have to fit inside what is usable, or the budget promises the
 * sweep and enrichment more than it can ever give them and the archive's
 * allowance is negative from the first request. A boot failure beats that.
 */
const validatedEnvSchema = envSchema.superRefine((env, ctx) => {
  const usable = Math.floor(env.QUOTA_HOURLY_LIMIT * env.QUOTA_UTILISATION);
  const promised =
    env.QUOTA_SWEEP_RESERVE + Math.floor(env.QUOTA_HOURLY_LIMIT / env.QUOTA_ENRICHMENT_HEADROOM);

  if (promised > usable) {
    ctx.addIssue({
      code: 'custom',
      path: ['QUOTA_SWEEP_RESERVE'],
      message:
        `the sweep reserve and enrichment share come to ${promised} requests an hour, ` +
        `more than the ${usable} that QUOTA_HOURLY_LIMIT x QUOTA_UTILISATION leaves usable`,
    });
  }

  // A key-less M+ job fails every request and reports an outage it caused
  // itself. Better to refuse to boot naming the variable.
  if (env.MPLUS_ARCHIVE_ENABLED && env.RAIDER_IO_API_KEY.length === 0) {
    ctx.addIssue({
      code: 'custom',
      path: ['RAIDER_IO_API_KEY'],
      message:
        'is required when MPLUS_ARCHIVE_ENABLED is true; set it or set MPLUS_ARCHIVE_ENABLED=false',
    });
  }

  if (env.RAID_CATALOGUE_ENABLED && env.RAIDER_IO_API_KEY.length === 0) {
    ctx.addIssue({
      code: 'custom',
      path: ['RAIDER_IO_API_KEY'],
      message:
        'is required when RAID_CATALOGUE_ENABLED is true; set it or set RAID_CATALOGUE_ENABLED=false',
    });
  }

  if (env.NEWS_WAIT_FOR_IDLE_MS >= env.NEWS_INTERVAL_MS) {
    ctx.addIssue({
      code: 'custom',
      path: ['NEWS_WAIT_FOR_IDLE_MS'],
      message:
        `must be below NEWS_INTERVAL_MS (${env.NEWS_INTERVAL_MS}), ` +
        'or a run still waiting would overlap the next one',
    });
  }

  if (env.BOSS_RANKINGS_ENABLED && !env.RAID_RANKINGS_ENABLED) {
    ctx.addIssue({
      code: 'custom',
      path: ['BOSS_RANKINGS_ENABLED'],
      message:
        'is read by the raid rankings job; set RAID_RANKINGS_ENABLED=true ' +
        'or set BOSS_RANKINGS_ENABLED=false',
    });
  }

  if (env.RAID_RANKINGS_ENABLED && !env.RAID_CATALOGUE_ENABLED) {
    ctx.addIssue({
      code: 'custom',
      path: ['RAID_RANKINGS_ENABLED'],
      message:
        'needs the raid catalogue it reads rankings for; set RAID_CATALOGUE_ENABLED=true ' +
        'or set RAID_RANKINGS_ENABLED=false',
    });
  }

  // Bounds that used to be compiled in, now that the bound is itself a setting.
  for (const setting of ['RAIDERIO_MAX_PAGES', 'MPLUS_ARCHIVE_PAGES'] as const) {
    if (env[setting] > env.RAIDERIO_MAX_RUNS_PAGE + 1) {
      ctx.addIssue({
        code: 'custom',
        path: [setting],
        message:
          `${env[setting]} pages is more than the ${env.RAIDERIO_MAX_RUNS_PAGE + 1} that ` +
          `RAIDERIO_MAX_RUNS_PAGE (${env.RAIDERIO_MAX_RUNS_PAGE}, counted from zero) allows`,
      });
    }
  }

  if (env.MPLUS_ENABLED && env.RAIDER_IO_API_KEY.length === 0) {
    ctx.addIssue({
      code: 'custom',
      path: ['RAIDER_IO_API_KEY'],
      message: 'is required when MPLUS_ENABLED is true; set it or set MPLUS_ENABLED=false',
    });
  }

  // The token bucket and the per-minute budget have to agree, or one of them is
  // decorative. A bucket above the budget lets a burst spend the window before
  // the budget is next consulted; a bucket far below it means the budget can
  // never be reached and the real limit is the bucket, unreported.
  const raiderIoUsable = Math.floor(env.RAIDERIO_MINUTE_LIMIT * env.RAIDERIO_UTILISATION);
  const bucketPerMinute = env.RAIDERIO_REQUESTS_PER_SECOND * 60;

  if (bucketPerMinute > raiderIoUsable) {
    ctx.addIssue({
      code: 'custom',
      path: ['RAIDERIO_REQUESTS_PER_SECOND'],
      message:
        `${env.RAIDERIO_REQUESTS_PER_SECOND}/second is ${bucketPerMinute} requests a minute, ` +
        `more than the ${raiderIoUsable} that RAIDERIO_MINUTE_LIMIT x RAIDERIO_UTILISATION ` +
        'leaves usable',
    });
  }

  // A pass that cannot finish inside its own interval means each pass is still
  // running when the next is due, so the cadence in the configuration is not
  // the cadence in reality. A pass reads every dungeon's board, and how many
  // dungeons a season lists is not known until the catalogue is read, so this
  // assumes the usual eight; the pass's own outlook judges the real count.
  const pagesPerPass = env.RAIDERIO_MAX_PAGES * MPLUS_SEASON_DUNGEONS * env.RAIDERIO_REGIONS.length;
  const passMs = (pagesPerPass / Math.max(1, bucketPerMinute)) * 60_000;

  if (env.MPLUS_ENABLED && passMs > env.MPLUS_INTERVAL_MS) {
    ctx.addIssue({
      code: 'custom',
      path: ['MPLUS_INTERVAL_MS'],
      message:
        `a pass is ${pagesPerPass} pages, which at ${env.RAIDERIO_REQUESTS_PER_SECOND}/second ` +
        `takes about ${Math.round(passMs / 60_000)} minutes - longer than the ` +
        `${Math.round(env.MPLUS_INTERVAL_MS / 60_000)} minute interval it is given`,
    });
  }
});

export type Env = z.infer<typeof envSchema>;

export function validateEnv(raw: Record<string, unknown>): Env {
  const result = validatedEnvSchema.safeParse(raw);

  if (!result.success) {
    const issues = result.error.issues
      .map((issue) => `  - ${issue.path.join('.') || '(root)'}: ${issue.message}`)
      .join('\n');
    throw new Error(`Invalid environment configuration:\n${issues}`);
  }

  return result.data;
}
