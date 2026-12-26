import type { INestApplication, LoggerService } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { expect } from 'vitest';

import {
  BLIZZARD_TOKEN_PROVIDER,
  type BlizzardTokenProvider,
} from '../../src/blizzard/auth/token-provider.js';
import { BlizzardHttpService } from '../../src/blizzard/http/blizzard-http.service.js';
import { configureApp } from '../../src/configure-app.js';
import { RaiderIoHttpService } from '../../src/raiderio/http/raiderio-http.service.js';
import { REPRESENTATION_CUTOFFS } from '../../src/representation/representation.constants.js';
import { assertTestDatabase, testDbName, testMongoUri } from './database.js';
import { FakeBlizzard } from './fake-blizzard.js';
import { FakeRaiderIo } from './fake-raiderio.js';
import { MplusWorld } from './mplus-world.js';
import type { World } from './world.js';

export interface TestApp {
  app: INestApplication;
  world: World;
  blizzard: FakeBlizzard;
  /** The Raider.io side of the world, and the fake serving it. */
  mplusWorld: MplusWorld;
  raiderIo: FakeRaiderIo;
  dbName: string;
  /** Resolves anything a scheduler started at bootstrap, and anything it went on to start. */
  settle: () => Promise<void>;
  /** Base URL once `listen` has been called; throws before that. */
  url: () => string;
  listen: () => Promise<string>;
  close: () => Promise<void>;
}

/**
 * Environment every test app boots with. Intervals are pushed beyond the
 * lifetime of any test, and the startup sweep is off, so jobs are driven by
 * hand rather than raced against.
 */
const BASE_ENV: Record<string, string> = {
  NODE_ENV: 'test',
  LOG_LEVEL: 'error',
  BLIZZARD_CLIENT_ID: 'test-client-id',
  BLIZZARD_CLIENT_SECRET: 'test-client-secret',
  INGEST_RUN_ON_STARTUP: 'false',
  INGEST_INTERVAL_MS: '3600000',
  PROFILE_INTERVAL_MS: '3600000',
  ARCHIVE_CHECK_INTERVAL_MS: '3600000',
  REPRESENTATION_CHECK_INTERVAL_MS: '3600000',
  SEASON_REFRESH_INTERVAL_MS: '3600000',
  SEASON_TRANSITION_CHECK_INTERVAL_MS: '3600000',
  // Every background job off unless a test asks for it. Each can be re-enabled
  // through `env`, which is how the scheduler-wiring cases turn one back on.
  PROFILE_ENRICHMENT_ENABLED: 'false',
  REPRESENTATION_ENABLED: 'false',
  ARCHIVE_ENABLED: 'false',
  SEASON_REFRESH_ENABLED: 'false',
  SEASON_REWARDS_ENABLED: 'false',
  SEASON_TRANSITION_ENABLED: 'false',
  MPLUS_ENABLED: 'false',
  MPLUS_INTERVAL_MS: '3600000',
  // A pass stops at once for live ingestion rather than waiting ten minutes
  // for a hold a test may never release. Files about pausing raise it.
  MPLUS_YIELD_WAIT_MS: '0',
  // A test world is a handful of runs, so a full 1,001-page pass would be a
  // thousand requests to serve twenty. Tests that want the pagination boundary
  // raise this deliberately.
  RAIDERIO_MAX_PAGES: '5',
  RAIDERIO_PAGE_BATCH: '5',
  // A pass reads a batch of every dungeon board in every region — 80 requests
  // for two regions of an eight-dungeon season, empty boards included — and a
  // file runs a dozen passes inside one minute. Files about the budget set
  // their own.
  RAIDERIO_MINUTE_LIMIT: '100000',
  // A spent minute is waited out in production. Here it has to be observable
  // without a sixty-second sleep, so a spent budget stops at once.
  RAIDERIO_BUDGET_WAIT_MS: '0',
  MPLUS_ARCHIVE_ENABLED: 'false',
  // An archive tick skips at once when anything above it runs, rather than
  // waiting twenty minutes; the phase-lock files raise it.
  ARCHIVE_WAIT_FOR_IDLE_MS: '0',
  MPLUS_ARCHIVE_CHECK_INTERVAL_MS: '3600000',
  MPLUS_ARCHIVE_PAGES: '3',
  // The fake world lists its seasons under Midnight, and the catalogue walk
  // stops at the first expansion with none, so it starts there.
  MPLUS_CATALOGUE_FIRST_EXPANSION: '11',
  MPLUS_SEASON_REFRESH_ENABLED: 'false',
  MPLUS_SEASON_CHECK_INTERVAL_MS: '3600000',
  MPLUS_TRANSITION_ENABLED: 'false',
  MPLUS_TRANSITION_CHECK_INTERVAL_MS: '3600000',
  RAID_CATALOGUE_ENABLED: 'false',
  RAID_RANKINGS_ENABLED: 'false',
  BOSS_RANKINGS_ENABLED: 'false',
  RAID_RANKINGS_INTERVAL_MS: '3600000',
  // One board at a time, so the order requests are made in is the order the
  // boards are due in; the file about reading them at once raises it.
  RAID_RANKINGS_CONCURRENCY: '1',
  RAID_CATALOGUE_CHECK_INTERVAL_MS: '3600000',
  // The fake world lists its raids under The War Within and Midnight.
  RAID_CATALOGUE_FIRST_EXPANSION: '10',
  RAIDER_IO_API_KEY: 'test-raiderio-key',
  // Never the real forum: the news files point NEWS_FORUM_URL at their own.
  NEWS_ENABLED: 'false',
  NEWS_FORUM_URL: 'http://127.0.0.1:9/unused',
  // Off whatever .env says: a test that wants the Gladiator sets calls GearService itself.
  GEAR_ENABLED: 'false',
  // Likewise: a test that wants the raid rewards calls RaidRewardsService itself.
  RAID_REWARDS_ENABLED: 'false',
  NEWS_INTERVAL_MS: '3600000',
  NEWS_REQUEST_DELAY_MS: '0',
  NEWS_WAIT_FOR_IDLE_MS: '0',
};

/** The configuration the first boot in this file locked in. */
let bootedConfig: Record<string, string> | null = null;

/**
 * Refuses a second boot in the same file that asks for different configuration.
 *
 * `ConfigModule.forRoot()` reads the environment when `app.module.ts` is first
 * imported, and ESM caches that module for the lifetime of the test file — so a
 * later boot silently inherits the first boot's configuration instead of its
 * own. That failure is quiet and confusing: the app comes up, but against the
 * wrong database and the wrong regions, and the assertion that eventually fails
 * has nothing to do with the cause.
 *
 * Rebooting with identical configuration is fine and is what the restart cases
 * do, so only a difference is rejected. To boot with different configuration,
 * put it in its own test file.
 */
function assertConfigUnchanged(resolved: Record<string, string>): void {
  if (!bootedConfig) {
    bootedConfig = resolved;
    return;
  }

  const changed = Object.keys(resolved).filter((key) => bootedConfig![key] !== resolved[key]);
  if (changed.length === 0) return;

  throw new Error(
    `This file already booted an app with different configuration (${changed.join(', ')}). ` +
      'ConfigModule reads the environment once per module graph, and the graph is cached ' +
      'per test file, so the second boot would silently reuse the first configuration. ' +
      'Move this scenario into its own test file.',
  );
}

/** Clears the per-file configuration lock. Only for testing the harness itself. */
export function resetBootGuard(): void {
  bootedConfig = null;
}

/**
 * Boots the real `AppModule` against a real MongoDB and a fake Blizzard.
 *
 * Configuration is applied through `process.env` before `AppModule` is
 * imported, rather than by overriding `ConfigService`. `ConfigModule` is
 * registered with `isGlobal: true, cache: true` and reads its env files when
 * `forRoot()` runs — which happens while `app.module.ts` is being imported — so
 * an override handed to the testing module afterwards is racing a decision that
 * has already been made. Setting the environment first sidesteps the question
 * entirely. Vitest isolates the module graph per test file, so each file gets
 * its own `forRoot()` and therefore its own configuration.
 */
export async function bootTestApp(
  world: World,
  env: Record<string, string> = {},
  tokens: BlizzardTokenProvider = { getAccessToken: async () => 'test-token' },
  logger?: LoggerService,
  mplusWorld: MplusWorld = new MplusWorld(),
): Promise<TestApp> {
  const dbName = assertTestDatabase(env.MONGODB_DB ?? testDbName(expect.getState().testPath));
  const resolved = {
    ...BASE_ENV,
    MONGODB_URI: testMongoUri(),
    BLIZZARD_REGIONS: world.regions.join(','),
    ...env,
    MONGODB_DB: dbName,
  };

  assertConfigUnchanged(resolved);

  for (const [key, value] of Object.entries(resolved)) {
    process.env[key] = value;
  }

  // Imported only now, so `ConfigModule.forRoot()` sees the environment above.
  const { AppModule } = await import('../../src/app.module.js');

  const blizzard = new FakeBlizzard(world);
  const raiderIo = new FakeRaiderIo(mplusWorld);
  const builder = Test.createTestingModule({ imports: [AppModule] });

  // The cutoffs are a shared constant, not configuration, so a test that wants
  // its own — 0 counts every row — overrides the injected value instead.
  if (env.TEST_REPRESENTATION_CUTOFFS !== undefined) {
    builder
      .overrideProvider(REPRESENTATION_CUTOFFS)
      .useValue(env.TEST_REPRESENTATION_CUTOFFS.split(',').map(Number));
  }
  // `compile()` silences Nest's logger unless one is set here, and everything a
  // bootstrap-ordering case wants to read happens inside `app.init()` — which
  // `app.useLogger` is already too late for.
  if (logger) builder.setLogger(logger);

  const moduleRef = await builder
    .overrideProvider(BlizzardHttpService)
    .useValue(blizzard)
    .overrideProvider(BLIZZARD_TOKEN_PROVIDER)
    .useValue(tokens)
    .overrideProvider(RaiderIoHttpService)
    .useValue(raiderIo)
    .compile();

  // The fake stands in for the service that mints the bearer token, so it has
  // to consult the same seam — otherwise a failing token provider changes
  // nothing and an OAuth outage cannot be expressed at all.
  blizzard.tokens = tokens;

  // The fake stands in for the service that feeds DependencyHealth, so hand it
  // the real instance or readiness reports `unknown` for Blizzard forever.
  const { DependencyHealth } = await import('@denipetrov/spirit-link/health');
  blizzard.health = moduleRef.get(DependencyHealth);

  // And the shared quota, which the real client charges on every attempt.
  const { QuotaBudget } = await import('../../src/common/quota/quota-budget.service.js');
  blizzard.budget = moduleRef.get(QuotaBudget);

  // The Raider.io fake needs the same two, for the same two reasons: without
  // the health instance readiness reports `unknown` for Raider.io forever, and
  // without the budget every test runs against a ceiling that never fills.
  raiderIo.health = moduleRef.get(DependencyHealth);
  const { RaiderIoBudget } = await import('../../src/common/quota/raiderio-budget.service.js');
  raiderIo.budget = moduleRef.get(RaiderIoBudget);

  const app = moduleRef.createNestApplication<NestExpressApplication>();
  configureApp(app);
  // Runs onModuleInit (indexes) and onApplicationBootstrap (schedulers).
  await app.init();

  let baseUrl: string | null = null;

  const settle = async () => {
    const { schedulerSeams } = await import('./seams.js');

    // Several rounds, because the jobs form a chain: a sweep finishing starts an
    // enrichment pass, which warms the coordinator up, which releases the
    // archive. One round awaits only what was already in flight when it began,
    // so the work each link starts is left running with nobody waiting on it.
    for (let round = 0; round < 4; round += 1) {
      await Promise.all(schedulerSeams(app).map((seam) => seam.whenSettled()));
    }
  };

  return {
    app,
    world,
    blizzard,
    mplusWorld,
    raiderIo,
    dbName,
    settle,
    url: () => {
      if (!baseUrl) throw new Error('call listen() before url()');

      return baseUrl;
    },
    listen: async () => {
      await app.listen(0);
      baseUrl = (await app.getUrl()).replace('[::1]', '127.0.0.1');

      return baseUrl;
    },
    close: async () => {
      // Drain first: closing while a scheduler is mid-query shuts MongoDB down
      // underneath it, which surfaces as an intermittent "MongoClient must be
      // connected" that looks like a bug in the test.
      await settle();
      await app.close();
    },
  };
}
