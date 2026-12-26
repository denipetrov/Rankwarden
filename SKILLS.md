# Rankwarden — capabilities reference

Ingestion service for World of Warcraft competitive data. It pulls PvP leaderboards and
character detail from the Blizzard Game Data API and top Mythic+ runs from the Raider.io
API, keeps them in MongoDB in shapes tuned for the queries a front end actually makes, and
maintains a daily record of specialisation representation plus an archive of finished
seasons.

The two upstreams are metered, budgeted and health-checked **independently**. Nothing
Raider.io costs is ever charged against Blizzard's quota, and vice versa.

This document is written for agents that need to test or extend the service. It covers
what exists, why it is shaped that way, and the domain traps that are easy to
reintroduce. Read [Domain rules](#9-domain-rules-and-traps) before changing ingestion or
aggregation logic — several of those rules were found by observing wrong data, not by
reading the API docs. [README.md](README.md) is the human introduction; this file is the
reference, and it wins where the two differ in detail.

---

## Scope

**In scope — what this service owns:**

- Ingesting, normalising and storing PvP ladders, character profiles, PvP season archives
  and title cutoffs (Blizzard); Mythic+ runs, characters, seasons, dungeons, affixes, cutoffs
  and archives, and raid catalogues and guild rankings (Raider.io); the latest Blizzard posts
  from the forums' Blue Tracker, for a news section.
- The MongoDB structure all of that lives in: 30 collections and their indexes, created by
  the deploy's schema step.
- Retiring finished seasons from the live collections once they are archived.
- Three write endpoints for a trusted caller (`POST /characters/sync`,
  `POST /mplus/characters/sync`, `POST /hidden`), the health endpoints, and dev-only job
  triggers.
- Its own deployment: Dockerfile, Helm charts, scripts, CI.

**Out of scope — belongs elsewhere:**

- **Serving data to users.** A separate backend application reads MongoDB directly (as the
  read-only `rankwarden_backend` user) and serves the front end. Rankwarden has no read
  API and must not grow one.
- **Authentication and public exposure.** The service is cluster-internal; nothing here
  faces the internet.
- **Shared logging, health and name-search logic.** That lives in `@denipetrov/spirit-link` (§1).
- **Blizzard OAuth.** That lives in `@denipetrov/blizz-auth`.

---

## Agent directives

Rules that hold for every change. Each is explained further in the section named.

**Working with the owner**

- **Do not commit, push or merge** unless asked. The owner commits and merges `develop` →
  `main` themselves. Leave the working tree ready and say what changed.
- **Never write a credential anywhere it persists**: not in `.npmrc` (it holds only the
  registry line), not in a committed file, not in `production.env`, not in a log or a
  health payload. Tokens are passed through environment variables or BuildKit secrets.
- **Never touch the development database from tests.** Test databases are named
  `rankwarden_test_*` and the harness refuses anything else (§10.3). Destructive operations
  on the developer's own database need the owner's explicit go-ahead.
- **Report what was verified and what was not**, with the failing output when something
  fails. Do not describe unrun steps as done.

**Before calling a change finished** — all of these, and all must pass:

```bash
npm run typecheck && npx eslint "{src,test}/**/*.ts" && npx prettier --check "src/**/*.ts" "test/**/*.ts"
npm run build && npm test && npm run test:int      # test:int needs `npm run db:up`
```

A change to configuration also needs `production.env` updated (`production-env.spec.ts`
fails until it is). A change to a chart needs `helm lint` on it. A change in behaviour needs
this file updated in the same change.

**Architecture that must not be broken**

- **Exactly one instance** (§4, §12). Schedulers, the job coordinator and the Blizzard budget
  are in-process. Never add replicas, a rolling update or an autoscaler.
- **The deploy owns the database structure** (§5). Declare collections in
  `src/database/collections.ts`, indexes in the folder's `*.indexes.ts`, and pair them in
  `DATABASE_SCHEMA`. No repository creates an index; production starts with
  `DB_SCHEMA_MODE=verify` and refuses to start if the structure is missing.
- **Every setting is validated** by the zod schema in `src/config/env.schema.ts`. No
  `process.env` reads elsewhere, no hardcoded upstream host or path: paths are
  `pathTemplate` settings (§6).
- **Shared logic goes to spirit-link**, released as a new version; never a local copy (§1).
- **Each upstream has its own budget and health**; nothing Raider.io costs is charged to
  Blizzard (§4.0, §4.0.1). Every request is charged at the HTTP client, retries included.
- **Jobs keep their priority order** and wait for higher jobs rather than skip (§4). A new
  job takes a deliberate slot in `IngestionCoordinator`.
- **Admin routes 404 when `NODE_ENV=production`**; health payloads never carry a credential
  or a full connection string.

**Data rules that produce wrong results when forgotten** (§9)

- Never hardcode the bracket list; never store `shuffle-overall` / `blitz-overall`.
- Rating queries on `characters.ratings` need `$gt: 0`; paginate with a rating cursor.
- Hero talents per ladder come from `profile.talentLoadouts`, not `profile.heroTalentTree`.
- Raider.io and Blizzard character ids are different id spaces; M+ characters live in
  `mplus_characters`, keyed by `region/realm/lowercased-name`.
- `mythicScore` never decreases; nothing may lower it.
- `previousRating` (each ladder in `characters`) and `previousMythicScore` (`mplus_characters`)
  are the stored value before the latest write, written on **every** write even when unchanged.
  Never skip it, never compute it with a separate read (§5.1).
- A season is retired only after the next one has started in that region, and only once
  archived. A running season is never archived.
- Every write of a character or guild name writes its `searchName` too, through
  `searchNameOf` and nothing else (§5.13).
- Every write of a `characters`, `mplus_characters` or `guilds` document sets `hidden`
  from `HiddenRegistry`, never leaves it alone and never hard-codes it (§5.15).
- Every write of a `characters` or `mplus_characters` document sets `accountId` from
  `AccountLinkRegistry`, the same way (§5.19).

**Code conventions**

- ESM: relative imports end in `.js`. Native `mongodb` driver, no ODM. `got` for HTTP.
- Comments explain _why_, in full sentences, at the density of the surrounding code.
- Tests: unit specs beside the code; integration specs in `test/` through `bootTestApp`
  with the fakes at the HTTP seam (§10). One configuration per integration file.

---

## 1. Stack and hard constraints

|             |                                                                                                   |
| ----------- | ------------------------------------------------------------------------------------------------- |
| Runtime     | Node ≥ 22; the production image runs Node 24. **ESM** (`"type": "module"`)                        |
| Framework   | NestJS 12                                                                                         |
| HTTP client | got 16 (ESM-only — this is why the project is ESM)                                                |
| Validation  | zod 4                                                                                             |
| Database    | MongoDB 8 via the official `mongodb` driver 7 (no ODM)                                            |
| Tests       | Vitest 4, transformed through SWC so `emitDecoratorMetadata` works                                |
| Auth        | `@denipetrov/blizz-auth` (private, GitHub Packages); Raider.io uses a query-string key            |
| Shared      | `@denipetrov/spirit-link` 0.2 (private, GitHub Packages): logging, dependency health, name search |

**Logging, health and name search come from `@denipetrov/spirit-link`**, shared with the other
services: `withRunId`, `RunLogger`, `currentRunKind` and `logLevelsFor` from `/logging`;
`DependencyHealth`, `redactSecrets`, `hostOf`, `probeObservation` and `worstOf` from `/health`;
`searchNameOf` and `escapeRegex` from `/search`.
What stays here is Rankwarden's own vocabulary: the job names (`RunKind`,
`src/common/logging/run-kind.ts`), the upstream names and the secrets the tracker redacts
(`src/common/health/upstream-provider.ts`). `CommonModule` registers the one shared
`DependencyHealth` through `DependencyHealthModule.forRootAsync`. A change to the logic itself
belongs in spirit-link, released as a new version, never in a local copy.

**Relative imports must carry the `.js` extension.** `module: nodenext` requires it. A
missing extension fails at runtime, not at compile time.

Both private packages resolve through `.npmrc` (`@denipetrov:registry=https://npm.pkg.github.com`)
and need a token with `read:packages` in the developer's user-level npm config — never in the
repository's `.npmrc`:

```bash
npm config set //npm.pkg.github.com/:_authToken=$(gh auth token)
```

---

## 2. Getting a working environment

```bash
npm install
cp .env.example .env       # fill BLIZZARD_CLIENT_ID / BLIZZARD_CLIENT_SECRET
npm run db:up              # mongo:8 + mongo-express on 27017 / 8081
npm run start:dev
```

Credentials come from https://develop.battle.net/access/clients. Without them the app
exits at boot with a zod error naming the missing variables — that is by design.

| Command                                  | Purpose                                                  |
| ---------------------------------------- | -------------------------------------------------------- |
| `npm test` / `test:watch` / `test:cov`   | Unit project: 51 files, 561 tests, no database           |
| `npm run test:int` / `test:all`          | Integration (78 files, 596 tests; needs `db:up`) / both  |
| `npm run typecheck`                      | `tsc --noEmit`                                           |
| `npm run lint` / `format`                | ESLint / Prettier                                        |
| `npm run build` / `start:prod`           | Compile to `dist/`, run compiled output                  |
| `npm run db:up` / `db:down` / `db:reset` | Start / stop stack; `db:reset` drops the volume          |
| `npm run db:check`                       | Connectivity plus a full ingestion report                |
| `npm run db:schema`                      | Build collections and indexes; `-- --verify` only checks |
| `npm run config:check`                   | Validate the environment with the service's own schema   |
| `npm run db:shell`                       | `mongosh` inside the container                           |

`.vscode/launch.json` has seven debug configurations, including one that boots with
`INGEST_RUN_ON_STARTUP=false` so a sweep can be stepped through deliberately.

**Live verification tools** (`scripts/`, not part of any test project). They compare what a
real run stored with what the upstreams publish separately, and only read the database:
`live-crosscheck.mjs` (PvP against drustvar.com and Blizzard; writes a working file,
`crosscheck-plan.json`, which is gitignored), `live-mplus-crosscheck.mjs` and
`live-raid-crosscheck.mjs` (against Raider.io), and `live-invariants.live.ts` with
`vitest.live.config.ts` (the integration invariants run over a `rankwarden_check_*`
database). Each script's header gives its command line. Run them with the app stopped, so
their requests do not share a quota window with it.

---

## 3. Module map

```
src/
  main.ts                     bootstrap, log level, shutdown hooks
  app.module.ts               composition root
  config/                     zod env schema, global config module
  common/
    ingestion-coordinator.service.ts   job priority + warm-up gate
    events/sweep-events.service.ts     rxjs Subject for "sweep finished"
    pipes/zod-validation.pipe.ts       request body validation
    quota/rolling-window.ts            the counter both budgets are built on
    quota/quota-budget.service.ts      Blizzard's hourly budget + priority shares
    quota/raiderio-budget.service.ts   Raider.io's per-minute budget
    utils/concurrency.ts               bounded parallel map
    utils/rate-limiter.ts              token bucket
  blizzard/
    blizzard.constants.ts       regions, brackets, families, exclusions
    auth/                       token provider seam + blizz-auth adapter
    http/                       shared got instance, typed BlizzardApiError
    schemas/                    zod schemas for every payload consumed
    pvp.api.ts                  season index/detail, bracket index, leaderboards
    profile.api.ts              character summary + specializations
  raiderio/
    raiderio.constants.ts       regions (cn included), page cap, first M+ expansion
    http/                       shared got instance, key injection, typed errors
    schemas/                    zod schemas for every Raider.io payload consumed
    mythic-plus.api.ts          runs pages, season static data, season cutoffs
    raiding.api.ts              raid static data, raid rankings
  mplus-season/
    mplus-catalogue.service.ts  every main season + dungeon, walked across expansions
    mplus-catalogue.mapper.ts   catalogue mapping; which season is current per region
    mplus-catalogue.repository.ts  mplus_seasons + mplus_dungeons (+ archive markers)
    mplus-cutoffs.service.ts    title + percentile cutoffs per season and region
    mplus-cutoffs.mapper.ts     cutoffs payload -> what is stored
    mplus-season.service.ts     current season per region, observed + announced
    mplus-season.scheduler.ts   catalogue at boot, season check hourly
    mplus-season-events.service.ts   rxjs Subject for "ended" / "rollover"
    mplus-season-state.repository.ts mplus_season_state + mplus_season_transitions
    mplus-season-transition.service.ts   retires a superseded season per region
    mplus-season-transition.scheduler.ts interval + on every rollover
  mplus/
    mplus.mapper.ts             payload -> documents; the per-character score fold
    mplus.repository.ts         mplus_runs + mplus_characters + mplus_affixes
    mplus.service.ts            the pass
    mplus.scheduler.ts          interval + warm-up gate
  raid/
    raid-catalogue.service.ts   walks expansions; one document per raid in `raids`
    raid-catalogue.scheduler.ts boot tick + interval; outside the coordinator
    raid-rankings.service.ts    per raid, board and difficulty: the top hundred, in pages of twenty
    raid-rankings.mapper.ts     entry -> guild document + ranked guild tied to encounters
    raid-rankings.repository.ts `raids.guilds.<board>.<difficulty>` and its stamp; nothing else
    guild.repository.ts         `guilds`: one document per guild
    raid-rankings.scheduler.ts  after every first pass, then per interval; yields to every job
    boss.repository.ts          `bosses`: identity from the catalogue, boards from the rankings
  mplus-representation/
    mplus-spec-representation.mapper.ts   tallies -> per region/dungeon + all documents
    mplus-spec-representation.service.ts  live after each pass; archive once per season
  mplus-archive/
    mplus-archive.mapper.ts     which seasons are still owed
    mplus-archive.repository.ts mplus_archive_runs + mplus_archive_characters
    mplus-archive.service.ts    archives each finished season once
    mplus-archive.scheduler.ts  interval + two warm-up gates
  season/                       active season per region, daily refresh; each season's
                                expansionId (SeasonExpansionsService, after every sweep)
  leaderboard/                  the sweep, character + rating repositories
  profile/                      background profile enrichment
  representation/               daily spec-representation snapshots
  archive/                      finished seasons, fetched once
  rewards/                      season titles + cutoffs: the mapper and SeasonRewardsService,
                                shared by the archive and the current season; and
                                SeasonAchievementsService, the season's titles and mounts
                                read from Blizzard's achievements (§5.10.1)
  gear/                         PvP Gladiator and Elite armor, weapons and tabards and their seasons,
                                in `gear` (§5.17): the prefix, description and Use text
                                match, GearService, GearScheduler (daily)
  mounts/                       PvP Vicious mounts and their seasons, in `mounts` (§5.10.2):
                                the shipped seasons, assignViciousMounts, ViciousMountsService
  raid-rewards/                 each raid's titles, achievement rewards, feats and boss mounts,
                                in `raids.rewards` (§5.18): name matching to Blizzard's
                                Adventure Guide, RaidRewardsService, RaidRewardsScheduler (daily)
  sync/                         POST /characters/sync, POST /mplus/characters/sync
  hidden/                       POST /hidden, and HiddenRegistry: the hidden list every
                                character and guild write consults
  account-link/                 POST /accounts/characters, and AccountLinkRegistry: which
                                characters belong to which player account (§5.19)
  lfg/                          POST, PUT, DELETE /lfg/listings: Soulseeker's Looking for
                                group listings in lfg_listings (§5.20)
  news/                         the Blue Tracker feed into forum_posts: ForumApi (public
                                Discourse endpoint, no quota), NewsService, NewsScheduler
  health/                       GET /health, /health/ready, /health/seasons
  admin/                        POST /admin/* job triggers (404 in production)
  database/
    collections.ts              every collection name, in one place
    mongo.service.ts            the MongoClient lifecycle and ping
    schema/                     DATABASE_SCHEMA, SchemaService (apply / verify), bootstrap
  common/logging/run-kind.ts    Rankwarden's job names (correlation itself: spirit-link)
  common/health/upstream-provider.ts  upstream names and secrets to redact (tracker: spirit-link)
  schema.main.ts                the schema step: `node dist/schema.main.js [--verify]`
  config-check.main.ts          validates an environment without starting
scripts/db-check.mjs            standalone ingestion report
scripts/live-*                  live verification tools (§2)
deploy/                         Helm charts (mongodb, rankwarden, log-collector) and scripts (§12)
Dockerfile, .github/workflows/  the image; CI, release and deploy workflows
```

---

## 4. Background jobs and their priority

The jobs below run on intervals. They compete for an upstream quota, for MongoDB, and in part
for the same documents, so [`IngestionCoordinator`](src/common/ingestion-coordinator.service.ts)
ranks them:

| Priority | Job                        | Cadence                                                          | Yields to                    | Upstream  |
| -------- | -------------------------- | ---------------------------------------------------------------- | ---------------------------- | --------- |
| 1        | **Leaderboard sweep**      | `INGEST_INTERVAL_MS` (1h)                                        | nothing                      | Blizzard  |
| 2        | **Profile enrichment**     | `PROFILE_INTERVAL_MS` (5m) + after each sweep                    | the sweep                    | Blizzard  |
| 3        | **Mythic+ pass**           | `MPLUS_INTERVAL_MS` (6h), after warm-up                          | sweep **and** enrichment     | Raider.io |
| 3        | **Spec representation**    | `REPRESENTATION_CHECK_INTERVAL_MS` (1h), writes once per UTC day | the sweep                    | none      |
| 4        | **Season archive**         | `ARCHIVE_CHECK_INTERVAL_MS` (1h)                                 | sweep, enrichment **and** M+ | Blizzard  |
| 5        | **Mythic+ archive**        | `MPLUS_ARCHIVE_CHECK_INTERVAL_MS` (1h), after both warm-ups      | **every** job above          | Raider.io |
| 6        | **Raid rankings**          | `RAID_RANKINGS_INTERVAL_MS` (1h), after both warm-ups            | **every** job above          | Raider.io |
| 7        | **Forum news**             | `NEWS_INTERVAL_MS` (3h), after both warm-ups                     | **every** job above          | Forums    |
| —        | **Season refresh**         | `SEASON_REFRESH_INTERVAL_MS` (1d)                                | nothing (2 requests)         | Blizzard  |
| —        | **Current-season rewards** | after every sweep                                                | nothing (1 request a region) | Blizzard  |
| —        | **Season transition**      | `SEASON_TRANSITION_CHECK_INTERVAL_MS` (1h) + on every rollover   | nothing (no API calls)       | none      |
| —        | **M+ season check**        | `MPLUS_SEASON_CHECK_INTERVAL_MS` (1h) + at boot                  | nothing (catalogue only)     | Raider.io |
| —        | **M+ season transition**   | `MPLUS_TRANSITION_CHECK_INTERVAL_MS` (1h) + on every rollover    | a running M+ pass (waits)    | none      |

The coordinator exposes `isSweepActive`, `isEnrichmentActive`, `isMplusActive`,
`isArchiveActive`, `isMplusArchiveActive`, `isLiveIngestionActive`,
`isAboveMplusArchiveActive`, `isAboveRaidRankingsActive`, `isWarmedUp`, `isMplusWarmedUp`, `warmedUp$` and
`mplusWarmedUp$`. `duringSweep()` / `duringEnrichment()` / `duringMplus()` /
`duringArchive()` / `duringMplusArchive()` wrap the work.

> **Why the PvP archive now registers itself.** Nothing above it waits on it, so it never
> needed to. It does now purely so the Mythic+ archive — the one job below it — can yield
> to it. Without that, the two lowest-priority jobs would share every gap the live jobs
> leave, which is exactly what "lowest priority" rules out.

> **The raid rankings are last, and are not a job on the coordinator.** Nothing waits for
> them, so there is no `duringRaidRankings`; they only read it. Nothing at boot: the first
> run comes once the first sweep, enrichment pass and Mythic+ pass are done (a job switched
> off releases its gate), then one per interval. A run waits for every job above to be idle
> before it starts and again **before each board**, so a job that starts mid-run — enrichment
> does, every five minutes — pauses it and it carries on where it was; past
> `ARCHIVE_WAIT_FOR_IDLE_MS` the run ends and the boards it did not reach are due next tick.
> The raid catalogue is not part of this: six requests, still loaded at boot.

> **Why M+ yields at all.** The two upstreams meter separately, so no _request_ of the M+
> pass competes with a Blizzard job — it yields because it shares MongoDB and the process,
> and a minutes-long pass writing hundreds of thousands of documents alongside a sweep
> would slow the boards that serve live traffic. `isMplusActive` is deliberately **not**
> folded into `isLiveIngestionActive`: the archive must wait for M+, but enrichment must
> not. Enrichment spends Blizzard quota and M+ spends none, so making enrichment yield
> would cost the PvP profiles freshness to protect a job it is not competing with.

> **No job waits without a bound, and no job skips a tick because a higher one is running.**
> The waits only ever point up the priority order (sweep → enrichment → M+ pass → PvP archive
> → M+ archive → raid rankings), so there is no cycle to deadlock on; what remains is starvation, and two
> things caused it. Every hourly job starts its interval at boot, and Node fires timers of
> one length together, in the order they were set, for the life of the process — so the
> archives' hourly ticks landed on the hourly sweep every time, and the 6-hour pass on it
> every sixth time. A tick that _skipped_ whenever something above it ran therefore never
> ran after warm-up (the M+ archive not even then: its warm-up tick lands on the PvP
> archive's). Each now _waits_, via `IngestionCoordinator.waitFor(condition, maxWaitMs)`,
> which re-checks whenever any job ends: the archives for `ARCHIVE_WAIT_FOR_IDLE_MS` (20
> min), the M+ pass for `MPLUS_YIELD_WAIT_MS`, the M+ transition for one check interval. A
> job that never ends therefore costs a waiter one tick, not every tick after it — and the
> Mongo client's `socketTimeoutMS` (`MONGODB_SOCKET_TIMEOUT_MS`, 5 min) keeps a query on a
> dead connection from being that job. `scheduler-phase-lock-*.spec.ts` run the real
> schedulers on deliberately equal intervals.

> **It pauses; it does not stop.** A full pass (~10 minutes at the defaults, ~8 pages a second) is longer than
> the 5-minute enrichment interval, so it always meets an enrichment start. At every batch
> boundary and between regions the pass waits for live ingestion to end
> (`waitForLiveIngestion`, at most `MPLUS_YIELD_WAIT_MS`, 10 minutes) and then resumes where
> it was; only a wait that runs out stops it, with `stoppedEarly`. A scheduled tick that
> finds live ingestion running waits the same way rather than skipping to the next interval.
> Time spent paused is reported as `pausedMs` on the pass and in the outlook. Until
> 2026-09-26 it stopped instead, which left every later region for a whole interval (F1).

**Warm-up gate.** The archive does not tick at bootstrap. It subscribes to `warmedUp$`,
which fires once the first sweep _and_ first enrichment pass have both completed.
`markEnrichmentDisabled()` releases the gate when enrichment is switched off — without it
the archive would wait forever for a pass that never comes.

**The Mythic+ archive has a second gate**, `mplusWarmedUp$`, which fires when the first live
Mythic+ pass finishes — or at boot, from `markMplusDisabled()`, when Mythic+ is off. It is
separate from `warmedUp$` so the PvP archive never starts waiting on a Mythic+ job it has
nothing to do with. The scheduler subscribes to **both** and re-checks both conditions at
every tick, because they arrive in either order.

> **A gate that the boot order hides.** At a real boot the live pass subscribes to
> `warmedUp$` before the archive does, so it is already active when the archive checks —
> which protects the archive even with the second gate removed. The integration test passed
> with the gate deleted. The gates are therefore pinned by a unit spec
> (`mplus-archive.scheduler.spec.ts`) where nothing else can stand in for them.

### 4.0 The shared Blizzard quota budget

The coordinator decides who runs _now_. [`QuotaBudget`](src/common/quota/quota-budget.service.ts)
decides how much each may spend _this hour_. They are separate because they fail
separately: a job can be allowed to run and still have nothing left to spend.

Blizzard enforces **36,000 requests an hour** across the whole client. Before the budget,
each job carried a private rate limiter sized as if it owned that quota — the archive
alone was allowed 10/s, which _is_ the whole hourly cap — and nothing added them up. During
a backfill the archive runs in every gap between enrichment passes, so archive, enrichment
and sweep together came to roughly 41,000 an hour.

Every real request is charged, **retries included**, by the HTTP client's `beforeRequest`
hook, which fires once per attempt. It is attributed to the job in progress through the
run context (`withRunId`), so a season refresh inside a sweep is the sweep's without any
call site saying so. The window is a rolling hour of one-minute buckets, errring towards
over-counting.

Shares, in priority order:

| Job        | Share                                                         | Throttled?                  |
| ---------- | ------------------------------------------------------------- | --------------------------- |
| Sweep      | `QUOTA_SWEEP_RESERVE` (1,000) held back until it spends it    | **never**                   |
| Enrichment | `QUOTA_HOURLY_LIMIT / QUOTA_ENRICHMENT_HEADROOM` (12,000)     | yes — batch shrinks to fit  |
| Archive    | what is left after the reserve and enrichment's unspent share | yes — pauses until it rolls |
| Other      | season refreshes, snapshots, admin calls                      | never, but counted          |

Only `usable` = `QUOTA_HOURLY_LIMIT × QUOTA_UTILISATION` (32,400) is ever planned against.
The margin absorbs requests already in flight when a check is made, and retries on batches
sized before they failed — neither of which a budget can see coming. A boot-time check
refuses shares that promise more than is usable.

At the defaults: sweep ~340/h, enrichment up to 12,000/h, archive up to 19,400/h — a total
that fits, where the old per-job limiters did not.

> **Known gap.** The budget lives in memory, so a restart forgets the last hour. Persisting
> every request would cost more than the overrun it guards against; Blizzard's own 429s,
> which the client retries, are the backstop.

### 4.0.1 The Raider.io budget

[`RaiderIoBudget`](src/common/quota/raiderio-budget.service.ts) is a **separate budget for
a separate upstream**, and the separation is load-bearing rather than tidy. `QuotaBudget`
models Blizzard's 36,000-an-hour cap and divides it between the sweep, enrichment and the
archive; charging foreign requests to it would throttle all three for no reason and make
`/health/ready` misreport every one of them.

|                 | Blizzard (`QuotaBudget`)             | Raider.io (`RaiderIoBudget`)           |
| --------------- | ------------------------------------ | -------------------------------------- |
| Window          | rolling hour, one-minute buckets     | rolling **minute**, one-second buckets |
| Ceiling         | `QUOTA_HOURLY_LIMIT` (36,000)        | `RAIDERIO_MINUTE_LIMIT` (1,000)        |
| Planned against | `x QUOTA_UTILISATION` (32,400)       | `x RAIDERIO_UTILISATION` (900)         |
| Consumers       | sweep / enrichment / archive / other | mplus / other                          |
| Shares          | three, in priority order             | one flat allowance                     |

**What they share is [`RollingWindow`](src/common/quota/rolling-window.ts), not the policy
on top of it.** That was the choice the brief asked to be justified: the counter is the
only fiddly part — a bucket ring that forgets old events without holding a timestamp per
event — and the policies have nothing in common, so a provider-keyed budget with two sets
of share logic inside it would have been one class doing two unrelated jobs. `QuotaBudget`
was refactored onto the shared window in the same change, so both are exercised by the
existing budget tests.

The bucket size differs on purpose. Raider.io enforces a **minute**, so a minute-resolution
window would be a single bucket: the budget would read zero for 59 seconds and then the
whole minute's spend at once.

Properties it keeps from the Blizzard one: charged **per attempt including retries**, at
the HTTP client's `beforeRequest` hook rather than at call sites, attributed through
`withRunId('mplus', …)` so no call site passes a label, readable from memory for readiness,
and sanity-checked at boot (`superRefine` refuses a token bucket that exceeds the per-minute
allowance, and an M+ interval too short for a full pass at the permitted rate).

**The numbers, and where they came from.** Raider.io's documentation states **200
requests/minute unauthenticated**, lifted for applications registered at
`raider.io/settings/apps`. A measured 300-request burst at concurrency 20 on the configured
key drew **zero 429s** (2026-09-14), and **no `X-RateLimit-*` header is exposed on a
success** — so the ceiling is configuration, not something readable back from a response.
`RAIDERIO_MINUTE_LIMIT` defaults to the 1,000/minute the key is provisioned for; lower it
if 429s appear. `Retry-After` _is_ honoured, by got's own delay calculation, capped by
`maxRetryAfter` so a long header cannot park a request past the request timeout.

> **Persisted across a restart**, unlike the hour. `RaiderIoBudgetStore` writes the
> minute's buckets to `quota_windows` every 5s while requests are being made and once more
> before Mongo closes, and restores them at bootstrap; bucket indices are absolute time, so
> a restored bucket ages out on schedule. Best effort: a failed read or write is logged, never
> fatal. Without it a quick restart handed the next pass a second fresh minute.

**The archive's share.** The live pass and the Mythic+ archive spend from one per-minute
window, so the budget has a second consumer, `mplusArchive`, capped at
`RAIDERIO_ARCHIVE_SHARE` (half) of the usable minute. The live pass may use the whole
window; `allowanceFor('mplusArchive')` is the lesser of the room left and the archive's
unspent share.

The cap protects the live pass, and the reason is specific. The archive runs in exactly the
gaps _before_ a live pass begins, so without a cap it could fill the minute seconds before a
pass started — and the live pass used to **stop** the moment its allowance read zero,
skipping its prune and reporting degraded for a whole six-hour interval. Capped, a live pass
always starts with at least `usable - archiveShare`.

**Jobs now wait for a spent minute instead of giving up — a behaviour change to the live
pass.** A per-minute ceiling is a rate: the window frees itself within sixty seconds.
`waitForAllowance(consumer, needed, maxWaitMs, abandon)` polls until there is room, up to
`RAIDERIO_BUDGET_WAIT_MS` (one window). The live pass stops only when the window stays spent
for longer than that, which means something is genuinely over-spending. The archive passes an
`abandon` that is true whenever a higher-priority job is running, so it lets go of the wait
the moment the minute is most needed elsewhere. The test harness sets the wait to 0, so a
spent budget is still observable without a sixty-second sleep.

### 4.6 Mythic+ ingestion

`MplusService.sweep()` — the top Mythic+ runs of the current season, per region.

1. Make sure the season catalogue is loaded (`ensureCatalogue`) — **before any runs
   request**. Usually already fresh from the boot-time season check; otherwise read now.
2. Resolve and observe the season current in **each region** (§4.6.2). A region no
   catalogued season has opened in is skipped; on the day a season rolls, regions ingest
   different seasons side by side.
3. Per region, in `RAIDERIO_REGION_PRIORITY` order (**us, eu, cn, kr, tw**, whatever order
   `RAIDERIO_REGIONS` lists them in), read **each dungeon the season lists** in turn:
   `mythic-plus/runs?dungeon=<slug>` in batches of `RAIDERIO_PAGE_BATCH`, at
   `RAIDERIO_CONCURRENCY` in flight, until an empty page or the page cap. The slugs come from
   the catalogue (`mplus_seasons.dungeonIds` → `mplus_dungeons.slug`); a season whose
   dungeons the catalogue cannot all name is read from `dungeon=all` instead, with a warning,
   so the region is still read rather than skipped.
4. Write each batch's runs and affixes as it arrives; fold characters across every board of
   the region; write the characters at the end.
5. Clean up in two stages — **only if the pass finished cleanly**: runs this pass did not
   refresh, then characters no surviving run lists (§5.6).
6. Recompute spec representation for the seasons just read (§5.9) — unless the archive
   already holds the season everywhere, when its figures are the archive's. Never fails the
   pass.
7. Re-read the season cutoffs of each region (§5.10): one request a region, because a live
   season's title cutoffs move with the ladder. Never fails the pass.
8. Nothing else. A superseded season is **not** deleted by the pass; the M+ season
   transition retires it once the archive holds it (§4.6.2).

A full pass is **1,001 requests per dungeon board** — `page` 0–1000 inclusive, 20 runs a
page, 20,020 runs; every dungeon board serves the same depth (checked live 2026-11-05:
`voidscar-arena` in US answered page 1000 with ranks 20,001–20,020). An eight-dungeon season
is 8,008 requests a region, and at five regions **40,040 requests and up to ~800,000 runs per
pass**: about 45 minutes at the 900-a-minute usable budget (~85 at the throughput the
single-board pass measured), roughly 160,000 requests a day at the 6-hour default. Until
2026-11-05 the pass read the single `dungeon=all` board — 5,005 requests and ~100,000 runs —
which held only ~2,000–3,500 runs of each dungeon, so most characters were missing dungeons
(§5.5).

An empty or short board still costs one whole batch, because a batch is fetched before any
of it is read. Real boards are full to the cap, so this only shows in tests and at the very
start of a season.

The character's identity and profile (name, realm, faction, class, spec, race, role) come
from its **highest-scoring run anywhere in the region**, not from the first run seen: boards
are read one dungeon after another, so the first run seen is the first dungeon's.

**Two things are streamed and one is not.** Runs are written per batch, because a region is
~100,000 roster rows and holding all of them before the first write would make memory scale
with the ladder. The character fold cannot be: `mythicScore` is a character's best run in
each dungeon summed across the _whole_ region, so it is only correct once the last page is
read. The fold keeps ~8 entries per distinct character, so its working set is bounded by
characters rather than by rows.

**The prune guard is the dangerous part.** A pass that stopped early — spent budget, a
yielded coordinator, failed pages — looks exactly like a leaderboard that lost most of its
runs. Pruning on that basis deletes the region and refills it next pass, with a hole in the
board each time. Same reasoning as `removeRetiredBrackets` refusing an empty bracket list
(§9.8). There are three guards: the service skips the whole cleanup after a shortfall;
a region that answers an **empty board while runs are stored for it** is reported as
`stoppedEarly: 'the board came back empty'` and not pruned (an empty page is also how the
data ends, so nothing else tells the two apart); and each prune stage independently refuses a
region the pass refreshed nothing in, so a future caller that forgets the others still cannot
empty a region.

The per-region result carries **`mergedCharacters`** — how many characters kept a stored
dungeon the freshly computed set no longer had (§5.6). It is worth watching rather than
ignoring: a number that climbs pass after pass says the ingested window is falling behind
the ladder, and the fix is `RAIDERIO_MAX_PAGES`, not more merging.

Where the data ends is signalled two ways, and both are handled: a region with fewer runs
than the page ceiling answers `200` with `rankings: []`, and `page` above 1000 answers
`400 {"message":"\"page\" must be less than or equal to 1000"}` — the documented end of
the data, not a failure, so `400` is deliberately absent from the retryable statuses.

### 4.6.1 Mythic+ archive

`MplusArchiveService.archiveBacklog()` — finished Mythic+ seasons, each archived once.

1. Refresh the season and dungeon catalogue if it is empty or past `MPLUS_CATALOGUE_TTL_MS`
   (§5.8).
2. Pick the newest season still owed: finished in **every** region, not `unarchivable`, and
   with at least one configured region (`RAIDERIO_REGIONS`) not `complete` (`regionsOwed`).
   Every catalogued season is a main season, so there is nothing else to filter.
3. For each region owed: if the season has no marker and the region's rows prove a full read,
   adopt them; otherwise read **that region's own board** — the same query as the live pass —
   pages `0..MPLUS_ARCHIVE_PAGES-1` (100 by default: 2,000 runs), writing runs per batch and
   folding characters across the region.
4. Write the marker **after** the rows. When it is `complete`, write the season's spec
   representation from the archived runs and read its cutoffs — once each (§5.9, §5.10).
   Then take the next season.
5. At the end of the tick, write representation and read cutoffs for any season archived
   everywhere that is missing them — the backstop for a crash between the marker and either.

**Per region, not `world`.** Until 2026-09-21 the archive read the `world` board. It is gone,
for two reasons. The world top 2,000 is dominated by one region — 1,212 of `season-tww-3`'s
were `cn`, 45 `tw` — so it held only the very top of the other boards. And a region's ranks,
scores and title cutoffs are read against that region's board, which the world board cannot
give. Each region now contributes its own top 2,000: **~500 requests and up to 10,000 runs a
season** at five regions, against 100 and 2,000 before.

A region with no board for a season answers **`200` with no rankings**, not an error —
Legion and BfA have none in `cn` — so it is `complete` with 0 runs. **A `404` is never retried**:
it does not change with time. On a first read with nothing held it names the whole season
`unarchivable`; once any region is held it names that region's board, which is recorded the way a
region with no board is — `complete`, 0 runs, flagged `unserved` with the 404 in `lastError`; and
partway through a region it ends the board there, as a `400` does.

Observed live (2026-09-16), at the defaults, when the archive still read the `world` board: 6 expansions and 56 seasons listed, of which the
21 main seasons and their 74 dungeons are catalogued; **all 20 finished main seasons archived** — 39,997 runs, 31,837 characters, in
280s for the whole backlog, paced by the archive's share of the minute. 103MB of data,
25.6MB on disk plus 12MB of indexes. A second tick made no requests at all.

**"Once" is a marker, never a row count** — and it is kept **per region**, in
`archive.regions`. A board shorter than the page limit and a fetch that died halfway both
store fewer rows; only the marker tells them apart. A region whose marker was lost (the
collection dropped, say) is **adopted** from its rows only when they are exactly a full
read's worth; anything else is refetched, since adopting ambiguous rows would make a partial
region permanent, and the refetch costs 100 requests. One season can mix both: in the test,
the US is adopted and Europe, with a shallower board, is read again.

| Outcome for a region                      | Recorded                                    | Retried                  |
| ----------------------------------------- | ------------------------------------------- | ------------------------ |
| every page read, or the board ended first | region `complete`                           | never                    |
| a page failed (5xx, timeout, schema)      | region `incomplete`, season `incomplete`    | that region, **in full** |
| 404 on a first read, nothing held yet     | season `unarchivable`                       | never                    |
| 404 on a region's board, another held     | region `complete`, 0 runs, `unserved`       | never                    |
| 404 partway through a region              | the board ends there; region `complete`     | never                    |
| a higher-priority job started mid-region  | regions already read kept; season `partial` | the rest, next tick      |

The season's `status` is judged over the configured regions: `complete` when every one is.
Only the regions owed are read on a retry, so one flaky region costs 100 requests, not 500.
A region is retried **in full**, not page by page, because its character fold needs every page
in one pass. Within one tick an `incomplete` season is set aside after failing, so it is retried
once a tick rather than in a loop until the share is spent — the trap `failedThisTick` exists
for in the PvP archive.

A **yield records no failure**. The region interrupted is read again from its first page;
regions finished before it are kept under a `partial` marker, so a long season is not restarted
from scratch every time the live jobs pre-empt it. A yield before any region finished writes
nothing at all.

**Archives from the `world` board are re-read.** A marker with no `regions` came from the old
reader and says nothing about any one region, so the season is owed again and read region by
region. Its rows are overwritten in place rather than deleted first: every run in the world
top 2,000 has a region rank at most its world rank, so it is inside its region's top 2,000
too, and every character on those runs is folded again. A region added to `RAIDERIO_REGIONS`
later is owed the same way, and read without refetching the others.

**No monotonic merge.** Archived characters are written with a plain `$set`: a finished
season cannot gain a run, and each document comes from one complete read.

### 4.6.2 Mythic+ seasons and transitions

The Mythic+ counterpart of §4.7 and §4.8, following the same rules. There is **no season
setting**: `RAIDERIO_SEASON` and `CURRENT_EXPANSION_ID` are gone, and the season comes from
the catalogue (`mplus_seasons`, §5.8), which already holds every main season with per-region
start and end dates.

**Which season is current** — `currentSeasonIn(seasons, region, now)`: the catalogued season
that most recently **opened in that region**. Decided on start dates only — never list order,
never end dates, since a running season carries Raider.io's `2030-01-01` placeholder end. A
region the season lists no start for takes its earliest start; a season with no start at all
is never current. Every catalogued season is a main season, so a side event cannot be picked.

**Catalogue before runs.** `MplusSeasonScheduler` ticks at boot: `ensureCatalogue()` (read
Raider.io if empty or past `MPLUS_CATALOGUE_TTL_MS`) then `observe()`. The live pass does the
same two things before its first page, so the ordering does not depend on the boot tick
winning a race. A refresh in flight is shared between callers. With the catalogue still empty
afterwards, the pass throws rather than guess. The check is idle unless `MPLUS_ENABLED` or
`MPLUS_ARCHIVE_ENABLED` is on — without one there is no key to read the catalogue with.

**Observing** — `MplusSeasonService.observe()` compares each region with what was last seen,
persisted in `mplus_season_state` and rehydrated in `onModuleInit`, so a rollover while the
process was down is still a rollover (`acrossRestart: true`). It publishes on
`MplusSeasonEvents.transitions$`:

| Event      | When                                               | Reacts          |
| ---------- | -------------------------------------------------- | --------------- |
| `ended`    | same season, its end in the region has just passed | logs only       |
| `rollover` | a different season is now current in the region    | transition tick |

A season replaced before an `ended` observation was made emits only `rollover`, as on the
PvP side. A region that resolves **back** to a season that started earlier than the one it
replaces — Raider.io moving the newer season's start into the future — is followed, since the
dates decide, but logged as a _correction_ and emits nothing: it is not a new season opening,
and nothing should retire a season because of it.

**A season's life, per region:**

1. **Running.** Ingested by the pass.
2. **Ended, successor not open.** Still current; the pass keeps ingesting it with no churn
   (the board does not empty between seasons). Archivable only once it has ended in **every**
   region (`isFinished`, §4.6.1).
3. **Successor open in the region.** The pass moves the region onto the new season. The old
   season's rows stay.
4. **Old season archived** (`complete`, or `unarchivable`). `MplusSeasonTransitionService`
   deletes the old season **in that region only** — characters first, then runs, so I18 holds
   at every moment — and records it in `mplus_season_transitions`.

`plan()` is read-only and on `GET /health/seasons`. It abstains with an empty catalogue
(every stored season would look like a leftover) and while a pass is running (it may still
be writing the old season). Candidates are stored seasons in the region that are not current
and opened before the current one; a slug the catalogue does not list is a leftover and is a
candidate too — retired even under the archive interlock, since the archive reads only what
the catalogue lists and would never hold it; waiting for it would be for ever. Such a season
is deleted without an archive copy. There is **no once-only guard**: candidates come from stored rows, so a
retired pair only returns if rows did, and retiring it again is right.

**The rollover tick waits for the pass.** A rollover is most often noticed by the pass
itself, before its first page — so the tick it triggers would find that pass running and
abstain until the next hourly check. `whenMplusIdle()` on the coordinator lets it wait
instead and run the moment the pass finishes.

- `MPLUS_PURGE_REQUIRE_ARCHIVE` (default on) holds back a season the archive does not
  hold. Because the archive waits for the **last** region to end, the first region to roll
  keeps its old board for hours longer. Harmless: every read is scoped by season. With the
  archive switched off nothing is ever retired, which the scheduler warns about at boot.
- `MPLUS_PURGE_DRY_RUN` defaults to **off**, unlike `SEASON_PURGE_DRY_RUN`. The PvP default
  guards a first deploy deleting archived history at boot; here the pass used to delete a
  superseded season on the spot with no archive check, so there is no live history to
  protect, and an on default would leave every rolled season in place indefinitely.

### 4.1 Leaderboard sweep

`LeaderboardService.sweep()` — the live data path.

1. Per region: refresh the season, then ask the API which brackets exist
   (`GET /pvp-season/{id}/pvp-leaderboard/index`). **Never hardcode the bracket list.**
2. Filter out `EXCLUDED_BRACKETS`, expand to `region × bracket` jobs (currently 332).
3. Run them through `mapWithConcurrency` at `BLIZZARD_CONCURRENCY` (8).
4. Each job: fetch → zod-validate → map → upsert into `characters` → mirror into the
   family's ratings collection → prune that bracket in both.
5. Once per region afterwards: `removeUnranked`, then the rating rows of the characters it
   removed (`removeForCharacters`, or the full `removeOrphans`: see §9), `removeRetiredBrackets`.
6. Emit `SweepEvents.completed$` **after** the coordinator releases.

Observed: 332/332 brackets in ~35s.

**Overlapping sweeps are skipped, not queued.** The post-sweep cleanup takes its season id
from the jobs it built, not from `SeasonService` — a rollover detected mid-sweep would
otherwise clean the new season while every write went to the old one.

### 4.2 Profile enrichment

`ProfileEnrichmentService.run(onlyNew?)` — fills race, class, spec, hero talents, realm
name, title, guild, item level, last login.

Two endpoints with **separate TTLs**, because they age differently:

| Half            | Fields                                              | TTL                           | Timestamp          |
| --------------- | --------------------------------------------------- | ----------------------------- | ------------------ |
| Summary         | race, class, realm, title, guild, level, item level | `PROFILE_SUMMARY_TTL_MS` (7d) | `profileFetchedAt` |
| Specializations | spec, hero tree, talent loadouts                    | `PROFILE_SPECS_TTL_MS` (1d)   | `specsFetchedAt`   |

Only the due halves are fetched, so a refresh costs one request rather than two. Writes
are field-level (`profile.race`, `profile.spec`, …) so the halves never clobber each other.

**Only `characterType: 'PvP'` characters are enriched.** The ladder sweep knows little
beyond name, realm and rating, so a ladder character needs these two requests to get a
profile. An `M+` character arrives with its profile bundled into the one request that finds
it, so there is nothing left to fetch. Selection, the demand count, the population and the
stalest-refresh age all filter on the type through one `ENRICHABLE` constant in
`CharacterRepository`, so the outlook never counts demand no request will be made for.

Selection is `specsFetchedAt` ascending. Specs have the shorter TTL, so anything due for a
summary refresh is necessarily due for specs too — one timestamp paces the queue. The
field is absent until first enrichment, and absent sorts before any date, so newcomers win.

**The batch is computed every run**, not configured. It is the smallest of:

1. **the characters actually due** — counted with the same filter selection uses, so the
   two cannot disagree about which set they mean;
2. **what the request budget buys** at the average cost of those characters — one request
   when only specs are due, two when the summary is too. The same budget buys twice as many
   specs-only refreshes, which a fixed batch could not tell apart;
3. **`PROFILE_BATCH_SIZE`** (2,000) — now only a safety ceiling on run length and memory.

The request budget is the enrichment allowance from the shared quota, **paced** to this
run's even share of the hour (12,000 / 12 runs = 1,000) with a catch-up factor of 2, so a
run skipped for a sweep can be made up without one run draining the hour in a burst.

Each run also publishes an **outlook** — population, what is due, projected demand,
capacity, and what binds it — which readiness reports from memory (§7):

| Signal        | Means                                                          | Readiness |
| ------------- | -------------------------------------------------------------- | --------- |
| `infeasible`  | steady-state demand exceeds capacity; no budget keeps the TTLs | degraded  |
| `behind`      | the stalest spec refresh is older than twice its TTL           | degraded  |
| large backlog | many characters due, e.g. first fill                           | _healthy_ |

Demand is `population × (1h/specsTTL + 1h/summaryTTL)`: at 143,203 characters, ~6,800
requests an hour against a 12,000 share. **Past ~252,000 characters no budget formula keeps
the 1-day specs TTL** at a third of the quota — the lever then is the TTL, not the batch.

> **Why `PROFILE_BATCH_SIZE` moved from 500 to 2,000.** At 500 the batch, not the quota,
> was the binding limit: it capped the sustainable population at ~144,000 against 143,203
> in the database — a 0.6% margin, with nothing reporting it. The outlook names the binding
> constraint so a limit like that cannot hide again.
> A finished sweep also fires an immediate **new-characters-only** pass.

**Every outcome stamps a timestamp.** This is load-bearing, not housekeeping: selection
sorts by `specsFetchedAt` ascending and an absent field sorts before every date, so a
character that fails without being stamped is re-selected on every pass forever — and once
enough of them fill a batch, nothing else is ever enriched again while the job goes on
reporting successful runs.

| Outcome           | Written                                                         | Retried |
| ----------------- | --------------------------------------------------------------- | ------- |
| 404               | `profileStatus: 'missing'`, both timestamps, `profile` unset    | no      |
| schema failure    | `profileStatus: 'unparseable'`, the failing half stamped as now | one TTL |
| transient failure | the failing half backdated to `TTL - PROFILE_RETRY_BACKOFF_MS`  | ~15m    |

Permanence is decided by `error instanceof ZodError`. A schema failure is deterministic —
the same payload will not start parsing next time — so it waits out the full TTL; anything
else could be a blip and comes back sooner. The backoff is expressed by backdating the
timestamp rather than carrying another field and another index. Stored profile data survives
both: unlike a 404 the character still exists, and stale-but-real beats nothing.

That test is only sound because **an empty body never reaches it**. `got` resolves an empty
`200` to `''` rather than raising a parse error, so it would otherwise arrive as a `ZodError`
and be read as payload drift — parking every character a load-shedding gateway touched for
seven days, where a `502` from the same gateway would have returned within the backoff.
`BlizzardHttpService` rejects it as a `BlizzardEmptyResponseError` instead, at the one place
that still knows the response was a 200 with nothing in it (§6).

### 4.3 Spec representation

`SpecRepresentationService.snapshot()` — one row per UTC day per region/family/cutoff.

A tick checks whether the current UTC day already has a snapshot; if not it computes one.
That is deliberately not a fixed daily alarm — a restart or outage cannot silently lose a
day, and re-running upserts. Ticks also fire on sweep completion, which is what covers
startup: the bootstrap tick always lands while the startup sweep holds the coordinator.

**Cutoffs are a shared constant, not a setting:** `REPRESENTATION_MIN_RATINGS` from
`@denipetrov/spirit-link/constants` (1500, 1800, 2100, 2300, 2700), the same list the backend
and the front end use, so every cutoff a reader asks for is one that is written. It reaches the
service through the `REPRESENTATION_CUTOFFS` injection token (`representation.constants.ts`),
only so a test can count at cutoffs of its own: the harness key `TEST_REPRESENTATION_CUTOFFS`
(e.g. `'0'`, which counts every row) overrides it. Changing the cutoffs is a spirit-link
release, taken by all three applications.

**The snapshot job deletes nothing.** Snapshots accumulate for the whole season, about 80 a
day. They are removed only by the season purge (§4.8), which deletes `spec_representation`
rows of the finished season per region, once that region's new season has started and the
archive holds the old one. No copy is kept: the archive has a finished season's standings and
title cutoffs, not its spec popularity. (Until 2026-09-07 the snapshot job also deleted
snapshots from before the current season itself; the season purge replaced that.)

### 4.4 Season archive

`ArchiveService` — finished seasons, fetched once, stored separately.

`nextPending()` walks regions × finished seasons (newest first, bounded by
`ARCHIVE_MIN_SEASON` / `ARCHIVE_MAX_SEASON`) and returns the first that is neither complete
nor known unfetchable.

**A running season is never archived.** Older seasons qualify outright; the season the index
calls current qualifies only when `SeasonService.hasEnded(region, current)` says so — the
cached record must be **that** season and its end date must have **passed**. Both halves
matter: right after a rollover the cache still holds the finished season with its end date,
and an end date can be announced before it arrives. An archive is written once and never
refreshed, so taking a season early would keep unfinished standings for good.

For a season with **no marker at all** — a crash mid-season, or a dropped `archive_seasons`
collection — it first tries to recover one: it compares the brackets already covered (§5.4)
against the list the API publishes, and writes the marker back if they match, turning ~83
requests into one. A shortfall is recorded as `failedBrackets` and the season stays pending.

Recovery runs **only** when no marker exists. A marker naming outstanding brackets is an
explicit record of what failed, and re-deriving completeness from the data would overrule
it. The retry is cheap regardless, because `archiveSeason` fetches only what is genuinely
outstanding.

The scheduler takes one season per pass and comes straight back while work remains, pausing
`ARCHIVE_SEASON_PAUSE_MS` between seasons. A season Blizzard refuses (403 or 404: seasons
22–26 answer 403, 20–21 answer 404) is marked `unarchivable` and skipped permanently, so one
dead season cannot block the backlog behind it or be asked for again every tick. The ladder
archive and both kinds of season rewards (PvP and Mythic+) share that rule through `isRefusedSeason` (`blizzard-api.error.ts`). Any other
failure, and any season that comes back **incomplete** (a failed bracket), is skipped for
the rest of that tick only. The incomplete case matters because `nextPending` would hand the
same season straight back: before it was skipped, one bracket that kept failing was retried
every pause until the archive's share of the quota ran out.

**Season rewards** are a separate pass, `archivePendingRewards()`, run at the end of every
tick once the backlog is done, and from `POST /admin/archive-rewards`. It is **driven by
`archive_seasons` alone**. It asks only about seasons whose standings are archived in full:
`failedBrackets` empty, not `unarchivable`, in a configured region, with no rewards yet. A
season Blizzard will not serve (22–26 answer 403) is `unarchivable`, so it never costs a
rewards request. A season still missing brackets waits until they land. A season finished
in a tick gets its rewards in the same tick.

Fetching and placing are `SeasonRewardsService` (`src/rewards/`), shared with the
current-season rewards (§4.7.1) so the spec lookups are made once for both.

Each season costs one request, to `pvp-season/{id}/pvp-reward/index`. Rewards are placed
against the ladders the archive itself recorded (`archive_brackets` ∪ stored rows), so no
bracket list or season record is fetched for them. Add one `playable-specialization/{id}`
lookup the first time a spec is seen. A reward names
its spec only by id and bare name, and four names exist on two classes (Holy, Frost,
Protection, Restoration), so the class is what places a reward on its ladder. Class and spec
names, lowercased with spaces removed, give the bracket key (`Death Knight` + `Unholy` →
`shuffle-deathknight-unholy`; verified against all 40 live specs). The lookup is cached for
the life of the process, since a spec never changes class.

| Blizzard bracket type | Ladder                 | Split by       | Title (Midnight S1)                 |
| --------------------- | ---------------------- | -------------- | ----------------------------------- |
| `ARENA_3v3`           | `3v3`                  | —              | Galactic Gladiator                  |
| `BATTLEGROUNDS`       | `rbg`                  | faction        | Hero of the Alliance / of the Horde |
| `SHUFFLE`             | `shuffle-<class-spec>` | spec           | Galactic Legend                     |
| `BLITZ`               | `blitz-<class-spec>`   | spec + faction | Galactic Marshal / Warlord          |

2v2 awards no title. A live season carries 123 rewards (1 + 2 + 40 + 80). Faction cutoffs
normally match, but Shadowlands 3v3 had different ones for each side, so the faction is kept
wherever Blizzard splits a reward. A reward that cannot be placed (an unknown bracket type, a
spec Blizzard 404s, or a ladder the archive has no record of) is logged and left out rather
than guessed at.

| Rewards response                           | Recorded                                    | Asked again |
| ------------------------------------------ | ------------------------------------------- | ----------- |
| 200                                        | `rewards`, `rewardsFetchedAt`               | never       |
| **403 / 404**                              | `rewardsFailed: { statusCode, reason, at }` | **never**   |
| 5xx, timeout, empty body, spec lookup fail | nothing                                     | next pass   |

The pass reads its list once, so each season is asked at most once per pass whatever
happens. It yields to live ingestion and to a spent archive budget, leaving the rest pending.
Seasons archived before rewards existed have no `rewardsFetchedAt`, so the first pass fills
them in. A lost marker recovered from stored rows comes back without rewards and is picked up
the same way. To ask Blizzard again about a season recorded as failed, unset its
`rewardsFailed`.

### 4.7 Season refresh

`SeasonScheduler` re-reads the active season daily, independently of sweeps, so a rollover
is caught even when ingestion is disabled or failing. Logs two distinct warn-level
transitions: a season **ending** and a **rollover**, and publishes both on
`SeasonEvents.transitions$`.

State is **persisted** in `season_state` and rehydrated in `SeasonService.onModuleInit()`.
This is not a cache optimisation: without it `previous` is `undefined` on a fresh process,
so a rollover that happened while the service was down took the "first observation" branch
and was never recognised as a rollover at all. The transition purge hangs off that
comparison, so the persisted copy is what makes a rollover across a restart detectable.

### 4.7.1 Current-season rewards

`SeasonRewardsScheduler` keeps the running season's titles and rating cutoffs on
`season_state` (`rewards`, `rewardsFetchedAt`), in exactly the shape `archive_seasons.rewards`
has for a finished season. A reader compares a character's rating on a ladder with that
ladder's `ratingCutoff` to show who would earn the title if the season ended now.

- **When.** After every sweep (`SweepEvents.completed$`), when the standings the cutoffs are
  compared with have just been refreshed. The cutoffs move with the ladder and are final only
  once the season ends, so they are re-read every time rather than once. Switch:
  `SEASON_REWARDS_ENABLED` (on).
- **Vicious mounts.** After the regions, the same run checks Blizzard's mount index for
  Vicious mounts `mounts` does not hold and gives them a season (§5.10.2). A failure there is
  logged and retried after the next sweep; it never holds up the cutoffs.
- **Expansions.** Then every PvP season document, `archive_seasons` and `season_state` in
  every region, is given its `expansionId` (`SeasonExpansionsService`), in Blizzard's
  numbering (1 The Burning Crusade … 11 Midnight), the one `mplus_seasons.expansionId` and
  Raider.io use, for grouping seasons. From what is stored alone, no request
  (`seasonExpansions`):
  1. seasons 1–26: the shipped `expansionId` in `legacy-pvp-seasons.ts` (as the client's item
     data has it for each season's sets);
  2. else Raider.io's: the expansion of the Mythic+ season matched to it
     (`mplus_seasons.rewards.pvpSeasonId`, 32–42 today);
  3. else its label's expansion name, as another season with a known expansion carries it:
     "Battle for Azeroth Season 2" (27) takes Battle for Azeroth Season 1's (7). That places
     27–31, which no Mythic+ season was matched to, and a new season before its Mythic+ season
     is. A season's label: the shipped one, else its achievements', else Blizzard's season
     name ("Player vs. Player (Midnight Season 2)").
  Null while nothing says; a name two expansions claim is left unmatched. A rollover clears
  `season_state.expansionId` with the old season's rewards; the next sweep sets the new one.
- **Cost.** One `pvp-reward/index` request per region an hour. The bracket list comes from
  the sweep's cached read; spec lookups are shared with the archive through
  `SeasonRewardsService`. Charged as `other` (`RunKind.SeasonRewards`), never throttled.
- **Failure keeps the last answer.** A failed read — a 5xx, or the 404 a new season can give
  in its first hours — leaves the last cutoffs read for the same season in place and is
  retried after the next sweep. One region failing does not stop the others.
- **A rollover clears them.** `SeasonStateRepository.save` unsets `rewards` whenever the
  stored `seasonId` changes, and `recordRewards` writes only onto the season it read for,
  so a new season never shows the old one's cutoffs, even for a moment.
- **Never overwritten by a season refresh.** `save` takes the state without the reward
  fields, so the daily refresh cannot blank them.
- **Titles and mounts.** The same read also stores `achievements`: every achievement of the
  season that rewards something, with the title and mount it awards (§5.10.1). A rollover
  clears them with the cutoffs.

Observed live (2026-10-19): 123 rewards per region (3v3 1, rbg 2, shuffle 40, blitz 80) for
season 42; the us 3v3 Gladiator cutoff stood at 2858, with 50 characters at or above it.

### 4.8 Season transition (retiring a finished season)

`SeasonTransitionService` removes a finished season from the live collections **once the
next season actually begins** — not when the old one ends, so the boards stay readable
through the gap between seasons.

- `plan(now)` is read-only and exposed on `GET /health/seasons`. It abstains if any
  configured region has never been observed (one region failing at boot must not look like
  a rollover), and again if `now` is before `transitionAt`.
- `transitionAt` = the earliest `startsAt` among the regions already on the newest season.
- The delete is scoped **per region** to `seasonId < current(R)`, and a region is only
  considered once **its own** current season has started (`now >= startsAt(R)`). Regions
  stagger by up to 32 hours; deleting every region at the earliest start would empty a
  trailing region's live board, its next sweep would rewrite it, and the next tick would
  remove it again.
- During the gap between seasons nothing is removed: Blizzard still names the ended season
  as current, so there is no older season to retire, and its boards stay readable.
- `SEASON_PURGE_REQUIRE_ARCHIVE` (default on) holds back any season the archive does not
  hold in full — after a purge the archive is the only surviving copy. An archive whose
  recorded `endsAt` is still in the future does not count either; one with no end date (the
  season record could not be read) does.
- `SEASON_PURGE_DRY_RUN` logs the full plan and deletes nothing. **Defaults to `true`**,
  unlike every other flag, so deleting is an explicit opt-in (see the hazard below).
- Order within `purge()`: ratings rows → characters → spec_representation → marker. Rating
  rows go first so invariant "no orphan rating rows" holds at every intermediate moment,
  not only at the end.

> **Deployment hazard.** On a first deploy mid-season the gate is _already open_, because
> `transitionAt` is the current season's start and that is in the past. Any archived season
> below the current one is then purged on the first tick — at boot, not at the next
> rollover. Production runs with `SEASON_PURGE_DRY_RUN=false`, which is harmless on a database
> that starts empty; a first deploy over **restored** data overrides it to `true` once and
> reads the logged plan (`deploy/README.md`).

---

## 5. Data model

Every collection name is declared in one file, [`src/database/collections.ts`](src/database/collections.ts),
grouped by area (PvP live and archive, Mythic+ live and archive, raiding, infrastructure).
It is the single source of truth: the document interfaces stay in each module's
`entities/`, but no module declares a collection name of its own. `ALL_COLLECTIONS` lists
them all for diagnostics and census-style checks. A name is a wire contract, since data
already sits under it, so renaming one is a migration rather than an edit. The standalone
`scripts/*.mjs` cannot import TypeScript and repeat the names as literals.

Indexes follow the same idea one level down. Each folder that owns collections has a single
`<folder>.indexes.ts` declaring every index on them, one constant per collection named after
it (`ARCHIVE_ENTRIES_COLLECTION` → `ARCHIVE_ENTRIES_INDEXES`), with the comment saying which
query each index serves. Index names retired by a later build are declared in the same
file, so it shows what was removed as well as what exists.

**No repository creates an index.** `src/database/schema/schema.definition.ts` pairs every
collection with its indexes (`DATABASE_SCHEMA`), and `SchemaService` does two things with
that list, kept apart because in production two different actors perform them:

- `apply()` creates missing collections, builds indexes and drops retired ones (always after
  their replacements exist). Structure only: it never reads or changes a document.
  Idempotent. This is `npm run db:schema`, the deploy step.
- `verify()` reads only, and returns every difference between the database and the
  declaration: a missing collection or index, an index of the right name over the wrong
  fields or without its uniqueness, a retired index still present. An index nobody
  declared is left alone, so an operator can add one without blocking a start.

`DB_SCHEMA_MODE` decides what startup does (`SchemaBootstrap`, in `onModuleInit`, so before
any scheduler). `ensure`, the default, calls `apply()`: development and every test start
from an empty database. `verify` calls `verify()` and **refuses to start** when anything
is reported: production, where the service runs as a database user with no right to
create or drop an index, and a restart must never alter the structure. Refusing matters as
much as not building: a service without its unique indexes does not fail, it writes
duplicates and reports success.

### 5.1 `characters` — one document per character per season+region

```js
{
  seasonId: 42, region: 'us', characterId: 195802602,
  characterType: 'PvP',                          // 'PvP' | 'M+'; set on insert only
  characterName: 'Goküü', realmId: 61, realmSlug: 'emerald-dream', faction: 'HORDE',

  brackets: {                                    // full payload, never indexed
    '3v3':               { rank, rating, previousRating, played, won, lost, fetchedAt },
    'shuffle-mage-fire': { rank, rating, previousRating, played, won, lost, fetchedAt },
  },
  ratings: { '3v3': 2093, 'shuffle-mage-fire': 2688 },   // indexed mirror
  updatedAt: Date,

  profile: {                                     // enrichment only
    race: { id, name }, class: { id, name }, spec: { id, name },
    heroTalentTree: { id, name } | null,
    talentLoadouts: [{ spec: {id,name}, talentLoadoutCode: string|null,
                       heroTalentTree: {id,name}|null,
                       pvpTalents: [{ slot, id, name, spellId: number|null }] }],
    realmName, title, level, gender, guild,
    averageItemLevel, equippedItemLevel, lastLoginAt,
  },
  profileStatus: 'ok' | 'missing' | 'unparseable',
  profileFetchedAt: Date,   // summary half
  specsFetchedAt: Date,     // spec half
}
```

Indexes: `character_identity` (unique `seasonId+region+characterId`), `character_lookup`
(`characterName+realmSlug`), `enrichment_specs_staleness` and `enrichment_profile_staleness`
(`characterType` then the timestamp), `character_search` (§5.13), `character_hidden` (§5.15),
`character_account` (§5.19), and **`bracket_ratings`** — a compound wildcard `{ seasonId: 1, region: 1, 'ratings.$**': 1 }`.

**`characterType`** says where a character came from: `PvP` from the ladder sweep, `M+`
from the Mythic+ ingestion. It decides whether enrichment owes the character a profile
(§4.2). The sweep sets it with `$setOnInsert`, so a document another source created is never
reclassified into the enrichment queue. That upsert is the only insert into `characters`,
so no document can be without a type (invariant I11). The sync endpoint never touches it.

> **In practice `characters` holds only `PvP` today.** M+ characters live in their own
> collection (§5.5) — three findings ruled out sharing this one, and they are worth knowing
> before anyone moves them back:
>
> 1. **Raider.io's character id is not Blizzard's.** Cross-checked against the Blizzard
>    profile API on 2026-09-14: exxibae-stormrage is `258653729` to Blizzard and
>    `228420218` to Raider.io; skollcat-area-52 `246128989` vs `237437412`;
>    noxiv-zuljin `265250912` vs `257799685`; shakyaa-illidan `233519897` vs `308211232`.
>    Both id spaces are nine-digit integers in the same range, so one written where the
>    other is expected collides **silently** under `character_identity`.
>    (`realm.wowRealmId` _is_ Blizzard's realm id — verified for stormrage 60, area-52
>    1566, zuljin 61, illidan 57.)
> 2. **About 1 roster entry in 200 is anonymised, and every one carries `id: 0`** with the
>    placeholder realm `anonymous`. The id is not unique even within Raider.io's own data.
> 3. **The seasons collide.** M+ season 2 of Midnight is Blizzard season **18** while the
>    live PvP season is **42**, and `SeasonTransitionService.purge()` deletes from
>    `characters` by `{ seasonId, region }` with **no type filter** (nor does
>    `RatingRepository.removeOrphans` when it builds its known-set). PvP season 18 is a
>    real historic season, so retiring it would have silently deleted M+ documents.
>
> The audit the brief asked for, for the record: `removeUnranked` matches `brackets: {}`,
> which an M+ document without a `brackets` field would not match — but one written with an
> empty map **would** be deleted on every sweep. `pruneBracket`, `removeRetiredBrackets` and
> the excluded-bracket purge are all keyed on bracket names an M+ document has none of, so
> they are genuine no-ops. The purge and `removeOrphans` are the two that are not.

Enrichment's `ENRICHABLE` filter and the two `characterType`-led staleness indexes are
therefore belt-and-braces rather than load-bearing today. **Keep them.** They are what makes
putting an `M+` document in this collection safe if that is ever wanted, and the index
prefix costs nothing.

> **Why the staleness indexes lead with the type.** A character that is never enriched
> never gets a timestamp, and an absent field sorts ahead of every date. Keyed on the
> timestamp alone, every M+ character would sit at the front of the index order, and each
> enrichment run would read all of them before reaching one it can use. The superseded
> `specs_staleness` / `profile_staleness` are dropped by the schema step, after their
> replacements exist.

> **Why the wildcard.** MongoDB caps a collection at 64 indexes; one per bracket would need
> 85+. Mirroring only `rating` (the sole searchable field) into a flat map lets a single
> index serve every bracket. Measured on 138k documents: 50 keys / 50 docs examined,
> index-ordered, no blocking sort — for core _and_ per-spec ladders — from one 2.3MB index.

**Previous rating, for movement.** Every ladder entry carries `previousRating`: the rating it
held before its latest write — sweep or sync — written every time, so it equals `rating` when
nothing moved, and `null` the first time a character appears on that ladder. The front end
compares the two and decides what to show. Kept on `characters` only, not on the
`*_ratings` rows; a board shows movement through the join it already makes for names.

The sweep writes it with an update pipeline (`upsertBracketEntries`): the stored
`brackets.<ladder>.rating` becomes `previousRating` in the same write that replaces it, so
there is no read first. Values inside the pipeline are wrapped in `$literal`, and since a
pipeline has no `$setOnInsert`, `characterType` is kept with `$ifNull`. Measured: the
character write alone is about 70% slower than a plain `$set` (4.0 s → 6.8 s per 100,000
rows), which disappears in the sweep's overall time because writes overlap the ladder
requests — two real sweeps took 63 s and 55 s, against 56 s before. The sync endpoint reads
the character anyway (for the ranks it keeps), so it takes the stored ratings from that read.

`mplus_characters.previousMythicScore` follows the same rule; the pass already reads each
stored character to merge its runs (§5.6), so it costs nothing. Null on the archive's copies,
which are written once. Invariant **I33** checks both fields everywhere, and that a previous
Mythic+ score is never above the current one.

### 5.2 Ratings collections — one row per rating

`2v2_ratings`, `3v3_ratings`, `rbg_ratings`, `shuffle_ratings`, `blitz_ratings`

```js
{
  (seasonId, region, bracket, characterId, class, spec, rating, fetchedAt);
}
```

Core brackets give a character one row; shuffle and blitz give one row **per spec played**.
That is the point: an "all classes, all specs" board must list a character once per spec.

**`class` and `spec`** are slugs as Blizzard spells them in ladder names (`deathknight`,
`beastmastery`), so a board can be narrowed to a class or to a class and spec — never filter by
spec alone, since Holy, Frost, Protection and Restoration each exist on two classes.

- **Shuffle and blitz:** read from the bracket name (`classSpecOfBracket`), always set.
- **2v2, 3v3, rbg:** read from the character's enriched profile — `toSlug` of `profile.class`
  and `profile.spec` — so they are the character's **active** spec, not necessarily the one
  played on that ladder (the same limit `spec_representation` has, §9.6). `null` until the
  character is enriched. Written two ways: `upsertBracket` looks the profiles up for each chunk
  it writes (one query), and `labelFromProfile` relabels a character's three core rows after
  every enrichment, so a first enrichment or a respec reaches the boards without waiting for a
  sweep. A sweep never blanks a known label.
- Invariant **I32** checks every row: the bracket's labels on per-spec rows, the profile's (or
  null) on core rows.

Indexes: `board_order` (`seasonId+region+rating desc`), `entry_identity` (unique
`seasonId+region+bracket+characterId`), `character`, `class_board`
(`seasonId+region+class+rating desc`) and `spec_board` (`seasonId+region+class+spec+rating desc`).
The class board needs its own index: one led by class then spec cannot return every spec of a
class in rating order without an in-memory sort. On shuffle and blitz `spec_board` is also the
only rating-ordered index for a single ladder.

```js
db.shuffle_ratings
  .find({ seasonId: 42, region: 'us', class: 'mage' })
  .sort({ rating: -1 })
  .limit(50);
db['3v3_ratings']
  .find({ seasonId: 42, region: 'us', class: 'priest', spec: 'holy' })
  .sort({ rating: -1 });
// both: keys examined = rows returned, no in-memory sort
```

```js
db.shuffle_ratings.find({ seasonId: 42, region: 'us' }).sort({ rating: -1 }).limit(50);
// 50 keys / 50 docs, index-ordered; ~12ms including a $lookup into characters
```

### 5.3 `spec_representation` — daily FOTM snapshot

```js
{ date: <UTC midnight>, seasonId, region, family, minRating,
  total: 8248,        // characters/rows at or above the cutoff
  classified: 8248,   // of those, with a known spec
  specs: [
    { class: 'priest', spec: 'holy', count: 825, share: 0.1000,
      heroTalentsClassified: 7,
      heroTalents: [{ id: 42, name: 'Oracle', count: 7, share: 1.0 }] },
  ],
  computedAt }
```

`class`/`spec` are Blizzard's own slugs (`Death Knight` → `deathknight`), so a spec from a
profile and one from a bracket name resolve to the same key. A spec's `share` is a fraction
of `classified`; a hero talent's `share` is a fraction of that spec's `heroTalentsClassified`.

Indexes: `snapshot_identity` (unique), `series` (the time-series read, ~1ms).

### 5.4 Archive — `archive_entries` + `archive_seasons` + `archive_brackets`

```js
// archive_entries — the standings themselves
{ seasonId, region, bracket, characterId, characterName, realmId, realmSlug,
  faction, rank, rating, played, won, lost }

// archive_seasons — the run-once marker
{ seasonId, region, name, startsAt, endsAt, brackets, entries,
  failedBrackets: [], archivedAt, unarchivable?, lastError?,
  rewards: [                                   // one per ladder, per faction where split
    { bracket: 'shuffle-warrior-fury', faction: null, ratingCutoff: 3184,
      title: 'Galactic Legend: Midnight Season 1', achievementId: 61179,
      specialization: { id: 72, name: 'Fury' } },
    { bracket: 'rbg', faction: 'HORDE', ratingCutoff: 2684,
      title: 'Hero of the Horde: Galactic', achievementId: 61196, specialization: null },
  ],
  rewardsFetchedAt,                            // set with rewards
  achievements: [ SeasonAchievement ],         // the season's titles and mounts (§5.10.1)
  achievementsSource: 'live',                  // | 'static': before season 27, shipped data
  expansionId: 11,                             // Blizzard's numbering (1 TBC … 11 Midnight), as mplus_seasons; §4.7.1
  rewardsFailed? }                             // { statusCode, reason, at } on 403/404; never retried

// archive_brackets — what was fetched, whatever it contained
{ seasonId, region, bracket, entries, fetchedAt }
```

Archive rows are **self-contained** — no reference into `characters`. Historical standings
must keep reading correctly forever, and a character can be renamed, transferred or deleted
long after the season it played in. No profile enrichment: it costs two requests per
character and would describe the player _today_, not during that season.

**Why `archive_brackets` exists.** Completeness used to be inferred from stored rows, which
cannot tell a ladder nobody qualified for from one that was never fetched — both store
nothing. On a small region plenty of the 80 spec ladders finish a season empty, so such a
season could never be adopted from its rows and the cheap recovery path was defeated exactly
where it mattered. Recording the fetch removes the inference. It is a separate collection so
`archive_entries` stays purely the standings and needs no filtering, and so the record
survives losing `archive_seasons`.

Coverage is `archive_brackets ∪ rows`. The union matters: the fetch record is written after
the rows, so a crash between the two leaves rows that still count. Seasons archived before
the collection existed have no records, so their rows stand in — the old inference, with the
old blind spot, but far better than treating archived history as missing.

A season's standings are **settled** when `failedBrackets` is empty or it is `unarchivable`.
Rewards are tracked apart from that and never hold the backlog up: a season awaits them
while it is settled, not `unarchivable`, and has neither `rewardsFetchedAt` nor
`rewardsFailed`. `rewards[].bracket` uses the same keys as `archive_entries`, and
`specialization.id` is Blizzard's spec id, the same one `characters.profile.spec` carries.

Indexes: `archive_board`, `archive_identity` (unique), `archive_character`, and
`bracket_identity` (unique) on `archive_brackets`.

### 5.5 Mythic+ — `mplus_runs` + `mplus_characters` + `mplus_affixes`

```js
// mplus_runs - one completed run from the Raider.io leaderboard
{ season: 'season-mn-2', region: 'us', keystoneRunId: 10211398,
  rank: 1, score: 502.6,
  dungeon: { id: 16368, name: 'Den of Nalorakk', slug: 'den-of-nalorakk', shortName: 'DON' },
  mythicLevel: 21, clearTimeMs: 1785294, keystoneTimeMs: 1920999,
  timeRemainingMs: 135705, numChests: 1, completedAt: Date,
  affixIds: [9, 10, 147],                      // names live once, in mplus_affixes
  faction: 'alliance',
  roster: [                                    // all five, anonymised members included
    { rioCharacterId: 228420218,               // Raider.io's id, NOT Blizzard's
      characterName: 'Exxibae', realmSlug: 'stormrage',
      realmId: 60,                             // wowRealmId; null when anonymised
      region: 'us', classId: 1, className: 'Warrior',
      specId: 71, specName: 'Arms', role: 'dps',
      faction: 'alliance', anonymized: false },
  ],
  rosterKeys: ['us/stormrage/exxibae', …],     // flat mirror, named members only
  fetchedAt: Date }

// mplus_characters - one per character per M+ season + region
{ season: 'season-mn-2', seasonId: 18,         // Blizzard's M+ id; reference only
  region: 'eu', realmSlug: 'nemesis', nameKey: 'lairasp',
  characterName: 'Lairasp', characterType: 'M+',
  rioCharacterId: 224292179, realmId: 1316, realmName: 'Nemesis', faction: 'alliance',
  profile: { classId, className, specId, specName, raceId, raceName, level, role },
  mythicScore: 3506.7,                         // see the warning below
  previousMythicScore: 3480.2,                 // the score before the last write; null on the first
  dungeonsCovered: 7,                          // of the season's 8
  isFullyCovered: false,                       // dungeonsCovered reaches the season's count
  dungeonRuns: [                               // best run per dungeon, best score first
    { dungeon: {…}, keystoneRunId, mythicLevel, score, clearTimeMs,
      timeRemainingMs, numChests, completedAt, specId, role },
  ],
  updatedAt: Date }

// mplus_affixes - learned from payloads, never hardcoded
{ id: 9, name: 'Tyrannical', slug: 'tyrannical', description: '…', icon, updatedAt }
```

Identity is **`season + key`**, where `key` is `region/realmSlug/lowercased-name` —
Blizzard's own notion of a character, needing no id from either upstream. One canonical
string rather than a four-field tuple, because the same key is what `mplus_runs.rosterKeys`
stores: the orphan cleanup becomes a set difference instead of a join, and the merge read
can `$in` on it. Invariant I17 asserts it never drifts from the fields beside it — a
drifted key is unreachable by lookup _and_ invisible to the cleanup, so it would survive
every pass forever.

> **`mythicScore` is bounded by what was ingested, not by what the character played.** It is
> the sum of `score` over the best run in each dungeon **among the runs on the ingested
> leaderboard**. The feed is the top ~20,020 runs **of each dungeon** per region, so a
> dungeon the character has no top-20k run in contributes nothing. It is therefore _not_
> Raider.io's own mythic+ score, and is only comparable between characters with the same
> `dungeonsCovered` — which is why that field is stored next to it and a front end must gate
> on it, the same way §9.6 gates on `classified`.
>
> When the feed was the single all-dungeons board (top ~20,020 runs per region across all
> dungeons, until 2026-11-05), the gap was large: over the top 1,200 US runs, 392 of 1,096
> characters appeared in exactly one dungeon and only 150 in all eight, and after a full
> pass of season-mn-2 only 29% of characters were complete, completeness ending about
> 3,500–4,150 characters deep in each region. Reading each dungeon's own board takes every
> dungeon to the same depth (US Voidscar Arena: score floor 431.5 per dungeon, against 485.2
> on the all-dungeons board). The first per-dungeon pass (dev, 2026-11-05: 800,800 runs, 66
> minutes) left 95,885 of 269,722 characters complete, against 19,385 before; us, eu and cn
> are complete without a gap down to ~21,500-22,200 characters deep (lowest complete score
> ~3,500-3,800), while kr and tw break at ~2,700-3,800 deep, where their thinner boards reach
> players who simply have not played every dungeon.
>
> **`isFullyCovered`** is that gate, stored: true when `dungeonRuns` holds every dungeon
> the season lists (`mplus_seasons.dungeonIds`), so `mythicScore` is the whole score; false
> otherwise, and false for a season whose dungeon list is unknown. It is set by every write
> (pass, archive, sync endpoint, through `withDungeonRuns`) and re-derived by
> `refreshCoverage` for what a write does not reach — after each live pass for the seasons
> it read, and on every archive tick for every catalogued season, which is also what fills
> it in on documents written before the field existed. Same field and the same two indexes
> on `mplus_archive_characters`. A complete board is
> `find({ season, isFullyCovered: true }).sort({ mythicScore: -1 })`, served by
> `mplus_covered_board` (`mplus_covered_region_board` with a region).

**Anonymised players are kept in `roster` and excluded from `mplus_characters`.** The run is
a fact and a five-person party listing four would be wrong; but they all share `id: 0` and
the realm `anonymous`, so a character document for one would be all of them folded together
under one player's name. `isAnonymised` checks three independent signals — the character
flag, the realm flag, and the `id: 0` / `anonymous` pair — so dropping any one upstream
degrades into nothing rather than into that fold.

**Runs are self-contained**, for the same reason `archive_entries` are (§5.4): a run is a
historical fact that must keep reading after the character is renamed, transferred, or
pruned off the board. `rosterKeys` is a flat mirror purely so one index answers "every run
this character is in" without scanning nested documents.

**Affixes are a collection, not a constant.** The pool changes between seasons and Blizzard
has reworded affixes mid-expansion, so names are learned from the payloads that carry them —
the same approach `season-rewards.ts` takes to specialisations (§7 "things that are not
improvements"). The saving is real: three affixes with a ~120-character description each,
across ~100,000 runs a pass, is about **36MB of duplicated prose** not written.

**Runs are upserted with a whole-document `$set`**, which makes no difference to their
content (a finished run is immutable) but does refresh `fetchedAt`, which is what the prune
distinguishes a still-ranked run by.

**Characters are read-merge-write**, because `mythicScore` must never fall — see §5.6.
Everything _except_ `dungeonRuns` is still overwritten wholesale: name, realm, faction and
profile are facts about the character now, and a rename or a respec should follow along
rather than be merged into the past.

Indexes — `mplus_runs`: `run_identity` (unique `season+region+keystoneRunId`), `run_board`
(`season+region+score` desc), `run_dungeon_board`, `run_roster` (`rosterKeys`),
`run_freshness` (drives stage 1 of the cleanup). `mplus_characters`:
`mplus_character_identity` (unique `season+key`, and what the merge read `$in`s on),
`mplus_score_board` (`season+region+mythicScore` desc — the front end's sort),
`mplus_character_lookup`, `mplus_character_search` (§5.13), `mplus_character_hidden` (§5.15),
`mplus_character_account` (§5.19),
and the filtered boards: `mplus_class_board`, `mplus_spec_board`,
`mplus_role_board` (`season` + `profile.classId` / `profile.specId` / `profile.role` +
`mythicScore` desc, across regions) and their `…_region_board` twins with `region` after
`season`. A page filtered to one class, spec or role is then an index range in score order:
50 keys read for the top 50 (checked on the development data, 2026-11-04), not the whole
board. `mplus_covered_board` (`season+isFullyCovered+mythicScore` desc) and
`mplus_covered_region_board` serve the complete-score board (§5.5). Combined with a class,
spec or role filter, the planner takes the filtered board and skips the incomplete
characters, which are rare near the top where such a page reads. There is deliberately **no** freshness index on characters: since
§5.7 stage 2 replaced the timestamp check with a referential one, nothing queries
`updatedAt`, and an index nothing reads only costs write throughput.

**Season rollover is retired per region, after the archive.** A superseded season is
not deleted by the pass. It stays until its successor has opened in the region **and** the
Mythic+ archive holds it, then `MplusSeasonTransitionService` removes it from that region —
the same gate as §4.8. See §4.6.2.

### 5.6 Why `mythicScore` only ever goes up

A real Mythic+ score cannot fall: it is your best run in each dungeon, ever. A score
recomputed from a **window** of the leaderboard can, because a run that sat inside the top
20,020 last pass can be pushed out of it by other people's newer runs while the player does
nothing at all. Recomputing blindly would render that as the player losing points, hourly.

So each dungeon keeps the better of its stored and its freshly computed run
(`mergeDungeonRuns`), and the score is re-derived from the result.

**Merging per dungeon rather than clamping the total is the part worth keeping.** Clamping
(`mythicScore = max(stored, computed)`) would leave the document describing a set of runs
that does not add up to the score printed on it, with `dungeonsCovered` counting a third
set again — invariant I12 could never hold, and nothing downstream could recompute or audit
the number. Merging per term makes the sum monotonic _because_ each term is, and the
document stays self-consistent. A tie keeps the stored run, so `dungeonRuns` does not churn
for a reader diffing one pass against the next.

Monotonic does not mean frozen: a better run for a dungeon replaces it immediately, and a
dungeon never seen before is simply added.

> **The consequence to know.** A dungeon's entry is kept once earned, so
> `dungeonRuns[].keystoneRunId` may point at a run that has since fallen off the board and
> been pruned from `mplus_runs`. That is deliberate — `mplus_runs` mirrors the _current_
> leaderboard, `dungeonRuns` remembers a best run — so **a reader must treat that join as
> optional.** An integration case asserts the dangling reference exists, so it cannot be
> "fixed" by accident; invariant I18 deliberately checks only the other direction.

The rule lives in one place and every write path goes through it: the pass, and
`POST /mplus/characters/sync` (§7). There is no payload and no pass that lowers a score.

### 5.7 Mythic+ cleanup — two stages, in this order

Run once per region at the end of every clean pass, mirroring §9.8 on the PvP side:

| #   | Stage                                         | Removes                           | Case                               |
| --- | --------------------------------------------- | --------------------------------- | ---------------------------------- |
| 1   | `pruneStaleRuns` (missed by two clean passes) | a run two passes in a row missed  | pushed out of the top 20,020       |
| 2   | `removeCharactersWithoutRuns`                 | characters no surviving run lists | every run of theirs has fallen off |

**The order is load-bearing**, exactly as steps 3–5 of the PvP cleanup are: stage 2 asks
which characters no surviving run names, so it has to run _after_ the runs are gone or every
character still looks current.

**Stage 2 is a referential check, not a timestamp check**, and that is the point. Once a
character keeps each dungeon's best run (§5.6), "not seen this pass" no longer means "gone"
— a character can be absent from a pass and still hold a legitimate score. Only being named
by no run at all means gone. It is the Mythic+ counterpart to
`RatingRepository.removeOrphans` and is computed the same way: read both key sets, difference
them, delete in chunks, rather than a `$nin` of thirty thousand keys or a `$lookup` per
document. The live set is aggregated rather than read with `distinct`, which caps its reply
at 16MB — a region is up to 20,020 runs × 5 members, and the deduplicated set fits today but
not with room to spare.

Both stages refuse to act on a region the pass refreshed nothing in, for the reason
`removeRetiredBrackets` refuses an empty bracket list: that state means the pass failed, not
that the ladder emptied.

**Two-pass grace.** Stage 1 does not delete a run the first clean pass misses; it marks it
`missedSince`, and the mark is cleared the next time a pass sees the run. Only a second clean
pass that also misses it deletes it (`missedRuns` and `prunedRuns` on the region result). The
board moves while a pass reads it: a run can slide above the read cursor between two pages and
be missed while still ranked, and pruning it would take every member no other run names with
it for a whole interval. A run that really left the board goes one pass later instead. Readers
of `mplus_runs` should skip runs carrying `missedSince`; spec representation does.

### 5.8 Mythic+ catalogue and archive — `mplus_seasons`, `mplus_dungeons`, `mplus_archive_*`

```js
// mplus_seasons - every main season of every expansion
{ slug: 'season-df-2', name: 'DF Season 2', shortName: 'DF2', expansionId: 9,
  blizzardSeasonId: 10,                 // 0 for all of Legion; reference only
  starts: { us: Date, eu: Date, … }, ends: { us: Date, eu: Date, … },
  dungeonIds: [14032, 9391, …],         // details live in mplus_dungeons
  catalogueUpdatedAt: Date,
  archive: {                            // absent until the archive tries the season
    status: 'complete',                 // | 'incomplete' | 'partial' | 'unarchivable'
    pagesPlanned: 100,                  // per region
    pagesFetched: 500, failedPages: [], // failed pages as 'eu:7'
    runs: 10000, characters: 6100,      // totals over regions
    regions: {                          // one per region read
      us: { status: 'complete',         // | 'incomplete'
            pagesFetched: 100, failedPages: [], runs: 2000, characters: 1200,
            archivedAt: Date, source: 'fetched',     // | 'adopted'
            unserved?: true, lastError? },            // board answered 404: settled, 0 runs
      eu: { … }, kr: { … }, tw: { … }, cn: { … } },
    archivedAt: Date, source: 'fetched', // 'adopted' only when every region was
    lastError? } }

// mplus_dungeons - one per dungeon, however many seasons ran it
{ id: 7805, slug: 'black-rook-hold', name: 'Black Rook Hold', shortName: 'BRH',
  challengeModeId: 199, keystoneTimerSeconds: 2340, iconUrl, backgroundImageUrl,
  expansionIds: [6, 8, 9, 10], updatedAt: Date }

// mplus_season_state       - per region: { region, season, name, startsAt, endsAt,
//                            ended, observedAt } - what was last observed (§4.6.2)
// mplus_season_transitions - { season, region, purgedAt, removed, triggeredBy, dryRun }

// mplus_archive_runs       - the shape of mplus_runs (§5.5): the region's own board,
//                            rank within the region
// mplus_archive_characters - the shape of mplus_characters (§5.5), score over the
//                            region's top runs only
```

**Main seasons only.** Raider.io lists 56 seasons; 35 are side events — break-the-meta weeks,
"post" tails, Legion Timewalking and Remix. None is archived, so none is catalogued: an entry
for one would describe a season the database holds no data for. `mainSeasonsOf` treats a
season with no `is_main_season` flag as main, since guessing "side event" would silently drop
a real season. Dungeons are taken from main seasons too, so every stored dungeon belongs to a
stored season — and nothing is lost by it, because the 21 main seasons list all 74 dungeons.

The walk's stopping rule is the one place side events still count. It stops at the first
expansion that lists **nothing**, decided before filtering: decided on main seasons alone, an
expansion listing only side events would end the walk and hide every expansion after it. A
unit spec pins this.

**Separate collections from the live ones**, as the PvP archive is (§5.4). The live
collections are rewritten, pruned and merged every pass, and a superseded season is deleted
from them once archived (§4.6.2). Sharing documents would put history within reach of every
cleanup written for the live board. An integration case runs a live pass over an archive and
asserts the archive is untouched.

**The catalogue and the marker share a document, and that is the one trap here.** A refresh
writes the catalogue fields with a field-level `$set` and never the whole document; a
wholesale replace would erase every marker, and the next tick would silently refetch the
entire archive. `toSeasonDocument` returns the document minus `archive` so the type makes the
mistake harder, and an integration case refreshes the catalogue over a finished archive and
asserts no request is made — the test that caught this when the replace was put back.

**The catalogue is refreshed; the archive is not.** Seasons change after the fact in exactly
one way that matters: a running season is listed with Raider.io's placeholder end
`2030-01-01`, replaced by the real date once it is over. A catalogue read once would never see
a season finish. Freshness is judged by the **oldest** `catalogueUpdatedAt`, not the newest —
a refresh that fails at expansion 8 stamps 6 and 7 fresh, and judged by the newest stamp the
catalogue would read as fresh while 8 onward stayed stale for a whole TTL. A season a
**complete** walk (one that reached an expansion with no seasons) no longer lists is marked
`unlistedAt` and left out of freshness — it is never stamped again, and would otherwise keep
the catalogue due on every call. The mark is cleared if a later walk lists it.

**Dungeon ids are stable across expansions**: Black Rook Hold is 7805 in Legion, Shadowlands,
Dragonflight and The War Within; 31 of 74 dungeons recur. So `mplus_dungeons` holds one
document per id, `expansionIds` grows with `$addToSet`, and seasons reference ids. Affixes
work the same way and share `mplus_affixes` with the live pass — Legion's simply join it (30
affixes after a full archive).

**Archived `mythicScore` is narrower than the live one** (§5.5): at 100 pages it sums the
best run per dungeon among the **region's** top 2,000 runs on the all-dungeons board, where
the live pass reads up to 20,020 runs of each dungeon's own board. Compare it only within a
season and region, and only between characters with the same `dungeonsCovered` — never with a
live score. The archive still reads `dungeon=all`; reading per dungeon there too would be 8x
its requests per season.

Indexes — `mplus_seasons`: `season_identity` (unique `slug`), `season_expansion`.
`mplus_dungeons`: `dungeon_identity` (unique `id`). `mplus_archive_runs`:
`archive_run_identity` (unique `season+keystoneRunId`), `archive_run_board`
(`season+score`), `archive_run_region_board`, `archive_run_dungeon_board`,
`archive_run_roster`. `mplus_archive_characters`: `archive_character_identity` (unique
`season+key`), `archive_score_board`, `archive_score_region_board`,
`archive_character_lookup`, and the same six filtered boards as the live collection:
`archive_class_board`, `archive_spec_board`, `archive_role_board` and their
`…_region_board` twins, plus `archive_covered_board` and `archive_covered_region_board`
for `isFullyCovered`.

### 5.9 Mythic+ spec representation — `mplus_spec_representation`

```js
// one per season x region x dungeon: region 'all' combines every region, and
// dungeonId null combines every dungeon
{ season: 'season-tww-3', seasonId: 15, region: 'eu',   // | 'us' … | 'all'
  dungeonId: 12773,                    // | null for every dungeon together
  dungeon: { id: 12773, name: 'Operation: Floodgate', slug: 'operation-floodgate',
             shortName: 'FLOOD' },     // | null with dungeonId
  source: 'archive',                   // | 'live'
  runs: 2000,
  slots: 10000,                        // roster slots counted, anonymised included
  classified: 10000,                   // slots with a known spec; percent is of these
  roles: { tank: 2000, healer: 2000, dps: 6000 },
  specs: [                             // highest count first, ties by specId
    { classId: 6, className: 'Death Knight', specId: 250, specName: 'Blood', role: 'tank',
      count: 812, percent: 8.12, rolePercent: 40.6 }, … ],
  computedAt: Date }
```

**Split by region and by dungeon, as separate documents.** For each region, and for `all`,
there is one document over every dungeon (`dungeonId: null`) and one per dungeon the region's
runs include — at eight dungeons and five regions, 54 documents a season. Separate documents
rather than a nested breakdown, so the front end's filter is one read on the key index
(`season`, `region`, `dungeonId`) and every document has the same shape. The dungeons
partition their region: per-dungeon runs and slots add up to the all-dungeon document. A
dungeon a region never ran gets no document.

**Counted by roster slot.** Every member of every stored run counts once for their spec, so
a player in forty runs counts forty times. That measures how often a spec is **brought** to
the top of a board — Raider.io's own spec-usage figures — not how many players play it.
Anonymised members count: their spec is still reported. A slot with no spec counts in
`slots` but not `classified`.

**`rolePercent` is the figure to compare specs by.** A run is always one tank, one healer and
three damage dealers, so the most-played tank has a smaller `percent` than a mid-table damage
spec while being the tank almost every group brings. Percentages are 0–100, two decimals.

**Two writers, one rule each.** The live pass recomputes the current season after every pass
(`source: 'live'`). The archive writes a finished season **once**, from `mplus_archive_runs`,
when its marker becomes `complete` (`source: 'archive'`), and nothing recomputes it after.
Between them: **once a season is archived in every configured region, the live pass leaves
its figures alone.** A season stays current in a region until its successor opens (§4.6.2),
so a pass can still be reading an ended season the archive has taken, and would otherwise
overwrite the archived figures every pass until the region rolled. An `unarchivable` season
keeps whatever the live board last showed. While a season is **partly** archived, a live
recomputation counts the regions the archive holds from `mplus_archive_runs` and the rest from
the live board, so a region whose live rows the transition retired keeps its figures and `all`
still sums every region. "Archived everywhere" is one rule for every reader
(`isArchivedEverywhere`: judged by the configured regions owed, not the stored status). A
season archived with no runs anywhere has no figures and is not recomputed on every tick.

It describes **what was stored**: the top of each region's board to the depth read — up to
20,020 runs a region live, 2,000 archived — not every run played. Live and archived figures
for the same spec are therefore not like for like; compare within a source.

Counted in the database: one `$unwind`/`$group` over the season's runs returns a few thousand
(region, dungeon, spec) totals, and every other document is summed from them in the process.
The documents for a season are replaced whole, and whatever this computation did not write —
a region or a dungeon no longer present — is deleted by `computedAt`, so they always describe
one computation. A region or dungeon with no runs gets no document rather than an empty one,
which would read as "nothing was played".

**Documents from before the split (2026-09-22).** They have no `dungeonId` field. The live
season is simply rewritten by the next pass — `dungeonId: null` matches a missing field, so the
old document is replaced rather than kept beside the new one. An archived season is written
again **once** by the backfill, which looks for archived seasons with no per-dungeon document:
the one time an archived season's figures are recomputed. The old unique index
`mplus_representation_identity` (`season+region`) would reject every per-dungeon document, so
the schema step drops it (`mplus-representation.indexes.ts`).

Indexes: `mplus_representation_key` (unique `season+region+dungeonId`, also the front end's
filter), `mplus_representation_by_region`.

### 5.10 Mythic+ season cutoffs — `mplus_seasons.cutoffs`

```js
// on the season document, one entry per region
cutoffs: {
  us: {
    status: 'ok',                    // | 'missing' | 'failed' | 'unavailable'
    updatedAt: Date,                 // Raider.io's own stamp for the figures
    keystones: {                     // the titles the season awarded, lowest score first
      keystoneExplorer:  { score: 750,  alliance: Band, horde: Band, all: Band },
      keystoneConqueror: { score: 1500, … },
      keystoneMaster:    { score: 2000, … },
      keystoneHero:      { score: 2500, … },
      keystoneLegend:    { score: 3000, … },   // Dragonflight onwards
      keystoneMyth:      { score: 3500, … } }, // Midnight onwards
    quantiles: {                     // every percentile served, highest first
      p999: { score: null, alliance: Band, horde: Band, all: Band },   // top 0.1% (title)
      p990: { … },                                                     // top 1% (title)
      p900: { … }, p750: { … }, p600: { … } },
    fetchedAt: Date, attempts: 0, lastError? } }

// Band: { quantile, minScore, populationCount, populationFraction, totalPopulation }
```

Read from `mythic-plus/season-cutoffs`, **one request per season and region**. Worth a
request rather than a calculation: Raider.io computes these over the **whole** ladder, and
the runs stored here are only the top of each board (§4.6.1), so a cutoff derived from them
would be wrong by construction.

`minScore` is the figure a player is measured against. `all` is both factions together and
is what a board should show unless factions are being compared; `alliance` and `horde` have
their own cutoffs, and differ by 200+ score in some regions. `populationCount` /
`totalPopulation` say how big the ladder behind the cutoff is — the reason a percentile
means anything.

**A tier absent means the season had no such title**, in that region. Raider.io reports it as
`null` and it is dropped, so a reader never has to tell "not awarded" from "not read":
`keystoneMyth` is null before Midnight, `keystoneLegend` before Dragonflight, and Taiwan's
`season-sl-4` has no Hero, Legend or Myth cutoff at all.

**No tier or percentile is named in code.** The schema gathers every `keystone<Title>` key as
a tier and every `p<per-mille>` key as a percentile, so a title Raider.io adds (as
`keystoneMyth` arrived with Midnight) is stored without a new build; a key of either pattern
that is not shaped like a cutoff fails the parse. Tiers are stored lowest `score` first,
percentiles highest first. The rest of the payload — `graphData`, `allTimed2..29`, faction
colours, `bracketDungeonLevels` — is not kept.

**Live seasons move; finished ones do not.** The live pass re-reads the current season's
regions on **every** pass (five requests, §4.6), whatever the last answer was: a 404 in a
season's first days or a run of failures says nothing about the figures it will end with, so
it is recorded (`missing` / `failed`, with the figures already read kept) and asked again.
The archive reads a finished season once more per region as it completes it — the final
figures, `finalised: true` — and only a finalised record is ever settled.

**What "no cutoffs" looks like, and why there is an attempt cap** (checked live, 2026-09-23):

| Seasons                                    | Answer                | Recorded                                 |
| ------------------------------------------ | --------------------- | ---------------------------------------- |
| `season-sl-3` onward, `us`/`eu`/`kr`/`tw`  | 200                   | `ok`                                     |
| `season-df-4` onward, `cn`                 | 200                   | `ok`                                     |
| before `season-sl-3` (BfA, Legion, sl-1/2) | 404 "Could not find"  | `missing`; final read: never asked again |
| before `season-df-4` in `cn`               | **500**, consistently | `failed`, then `unavailable`             |

The 500 is why a cap exists: it is not a 404 and does not settle itself, so without one the
archive would ask again on every tick for ever. Three final attempts (`MAX_FINAL_ATTEMPTS` in `final-reads.ts`, shared with the season rewards) still
absorb a real outage spread over three ticks. The cap applies to the archive's final reads
only; a live season is never given up on, and a finalised record from before this rule
(2026-09-26) is read once more to be finalised.

### 5.10.1 Season titles and mounts — `achievements`, `mplus_seasons.rewards`

```js
// SeasonAchievement — one achievement of the season that awards something
{ achievementId: 62930, name: 'Gladiator: Midnight Season 2',
  reward: 'Seasonal Character Title: Gladiator',   // Blizzard's reward_description
  title: 'Gladiator',                              // from the reward text; null if none
  mount: { id: 2821, name: "Venomous Gladiator's Goredrake", // null if not a mount
           creatureDisplayId: 139090,                            // the model, for a 3D viewer
           image: 'https://render.worldofwarcraft.com/us/npcs/zoom/creature-display-139090.jpg' },
  item:  { id: 275302, name: "Venomous Gladiator's Goredrake" } } // Blizzard's reward_item

// mplus_seasons.rewards
{ status: 'ok',                      // | 'missing' | 'failed' | 'unavailable'
  pvpSeasonId: 42, label: 'Midnight Season 2',
  achievements: [ SeasonAchievement ],
  fetchedAt: Date, finalised: false, attempts?: 0, lastError? }
```

**Everything comes from Blizzard's static achievement data**, read at runtime: no season,
expansion, class, category or achievement id is written into the code, so a new season's
rewards appear without a release. `SeasonAchievementsService` (`src/rewards/`) reads
`achievement/{id}`, `achievement-category/{id}`, `achievement/index` and `mount/index`, all
cached for `BLIZZARD_REFERENCE_CACHE_TTL_MS`.

- **PvP** (`season_state.achievements`, `archive_seasons.achievements`). The season's
  reward titles (from `pvp-reward/index`) name its **label**, the suffix after the last
  `": "` (`'Midnight Season 2'`). The first title achievement's **category** is read, and
  every achievement in it whose name ends in `: <label>` is kept, with the titles
  themselves. That picks up the Gladiator mount achievement next to the titles.
- **Mythic+** (`mplus_seasons.rewards`). Blizzard's Mythic+ season carries only an id and
  dates, so a Mythic+ season is linked to the **PvP season that opened with it**: the one
  whose start is nearest, within `MPLUS_REWARDS_PVP_START_TOLERANCE_MS` (30 days; measured
  gaps are 0, 7 and 14.7 days). That PvP season's label selects `<Expansion> Keystone …:
Season N` achievements from the index. Older seasons spell N as a word (`Season Four`),
  so the spellings within an expansion are ranked by their lowest achievement id. Then the
  keystone category's achievements ending in `: <label>` are added (e.g. `Venomous Hero:`).
- **Mount.** An achievement's `reward_item` is a mount when the mount index lists a mount of
  that exact name; otherwise `mount` is null and the item is kept as is. The mount's own record
  (`mount/{id}`) gives its model, `creature_displays[0]` → `creatureDisplayId`, and that
  model's media (`media/creature-display/{id}`) its rendered image, the `zoom` asset → `image`:
  a public URL on Blizzard's render CDN that a page can use as is, no token. Two requests per
  mount, cached. The static seasons carry the same two fields, copied from the same endpoints.
- **Only achievements that award something** (a `reward_description`) are stored, **one per
  reward**: Blizzard keeps an Alliance and a Horde copy of some achievements ("Fearless
  Combatant" is 11003 and 11004) with the same name and reward, and only the first (lowest id)
  is kept. Copies that differ in name ("Hero of the Alliance" / "of the Horde") both stay.

The Mythic+ record follows the cutoffs' rules (§5.10): the live pass re-reads the current
season every pass; the archive reads a finished season once more, `finalised: true`; a 403 or
404 for the PvP season gives `missing`; failures keep the last achievements and end as
`unavailable` after three final attempts.

**PvP seasons before 27 are shipped with the service** (`src/rewards/legacy-pvp-seasons.ts`).
Blizzard refuses their rewards (403), so nothing links them to their achievements, and those
achievements mostly carry no reward data either ("Merciless Gladiator" and "Deadly
Gladiator's Frost Wyrm" have no reward text or item). Each season's achievements and mount
are therefore written in the file, the mount on the achievement that awards it (the season's
`Gladiator` achievement, or its `<Name> Gladiator` title before tiers existed) and not as an
entry of its own (the mount's feat, "Deadly Gladiator's Frost Wyrm", only names it), with every id and name copied from Blizzard's achievement
and mount data (2026-12-07). `LegacyAchievementsSeeder` writes them to `archive_seasons` in
every region at each start (with `ARCHIVE_ENABLED`; no request), marked
`achievementsSource: 'static'`; a season with no marker gets one marked `unarchivable`. A
season Blizzard did serve (`'live'`) is never overwritten. In that file `achievementId` is
null for the one title no achievement belongs to (season 1's Gladiator), and `reward` is null
where Blizzard has no reward text. Blizzard lists two "Merciless Nether Drake" mounts; 207 is used, as 206 shows the Swift Nether Drake's model (20344) rather than its own (22620).

A season whose rewards were read before achievements were kept (no `achievements`) is offered
to the rewards pass once more, which fills them in for one request.

**What Blizzard does not cover otherwise** (checked live, 2026-12-07): Legion and BfA season 1
have no PvP season opening with them, so their Mythic+ record is `missing`; and the Vicious
mounts are not achievement rewards Blizzard serves (Legion's Combatant achievements award a
"Vicious Saddle"; later seasons' Vicious achievements, such as 63103 "Venomous Combatant", are
hidden from the API), so they are kept apart, in `mounts` (§5.10.2).

### 5.10.2 Vicious mounts — `mounts`

```js
{ id: 3002, type: 'vicious', name: 'Vicious Lightbloom Boar',
  itemId: null,                 // the item that teaches it (Wowhead /item=); null if not known
  itemCandidateIds: [275432, 275433], // when itemId is null for a same-named pair: both items
  faction: 'ALLIANCE',          // | 'HORDE' | null (a mount both sides use)
  creatureDisplayId: 144739,    // the model, for a 3D viewer; null if none
  image: 'https://render.worldofwarcraft.com/us/npcs/zoom/creature-display-144739.jpg',
  seasonId: 42,                 // the PvP season whose pair it is; null = no season's
  source: 'live',               // | 'static' (shipped with the service)
  addedAt: Date }
// Indexes: mount_id (unique id) · mount_season (seasonId, faction).
// A season's pair: db.mounts.find({ seasonId: 42 })
```

Every PvP season since BfA Season 1 (26) adds **one pair** of Vicious mounts, an Alliance and
a Horde one, for winning rated games at Combatant or above. Blizzard serves no link from a mount
to its season: the achievement awarding it is hidden from the API (404, not in the index), and
the mount's record says only "Achievement" or "Vendor". So:

- **Finished seasons ship with the service** (`src/mounts/static-vicious-mounts.ts`): seasons
  26–41, each pair's id, name, faction, model and image copied from Blizzard's mount data, the
  season from warcraft.wiki.gg's PvP mounts table (2026-12-08), checked against the game
  client's tables on wago.tools: each season's hidden `<Gladiator prefix> Combatant`
  achievements (Dread 26 … Galactic 41, Venomous 42) award exactly that pair. The file also lists, with
  `seasonId: null`, every Vicious mount no season awards: the 20 added by patch before BfA
  (now bought with a Vicious Saddle), "Vicious Gladiator's Twilight Drake" (season 9's Gladiator
  mount) and the Trading Post's "Vicious Snapvine". `ViciousMountsService` writes the file at
  every start (with `SEASON_REWARDS_ENABLED`), overwriting the same ids, no request.
- **`itemId`**, for a Wowhead link as a Gladiator mount's `item.id`. Blizzard's mount record
  names no item, and from Dragonflight on an Alliance and a Horde mount share a name and their
  items require no faction, so the shipped ids come from the one exact link: the Blizzard item
  whose Use spell is the mount's summon spell (the client's Mount `SourceSpellID`, wago.tools),
  each read back from Blizzard (2026-12-10). The older items are named for the reins ("Reins of
  the Vicious Warsaber").
- **Later pairs are placed at runtime.** After each sweep (`SeasonRewardsScheduler`) Blizzard's
  `mount/index` is read (cached 12 hours: one request) and every mount named `Vicious …` that
  `mounts` does not hold is read (`mount/{id}` for its faction and model, the model's media for
  its image: two requests each, once), and its item is searched by its name (one more request;
  `isMountItemName` keeps the item of that name or of its reins, and an item already stored
  against another mount is left out). With two left, each is read for the faction it requires
  (`pickMountItem`): the one requiring the mount's side, else the one not requiring the other.
  A pair Blizzard cannot tell apart (no faction on either item: every pair since Dragonflight,
  season 42's Lightbloom Boars included) is not guessed: each mount gets `itemId: null` and
  both items in `itemCandidateIds` (ascending; one is the other side's), with a warning.
  Nothing for the current or upcoming seasons is shipped. A mount stored
  before the field existed is looked up the same way, once. `assignViciousMounts` then gives
  them seasons:
  - Starting at the last season with mounts and up to the current one (the newest season any
    region is in), each season takes the new mount of each faction it is missing that is
    **closest by id** to the season before it. Ids are near but not in order (TWW Season 1's
    Skyflayers are 2150 and 2211), so closeness is measured per faction.
  - With the current season's pair stored, a new pair is the **next season's**: Blizzard adds it
    with the patch, before that season starts. Anything beyond waits for a later run.
  - A new Vicious mount with **no faction** is no season's pair; it is stored with
    `seasonId: null` so it is not read again.
  - A mount once stored keeps its season; nothing is moved by a later run.
- The source filter is the faction, not Blizzard's `source`: older pairs now read "Vendor"
  (sold for a Vicious Saddle), so a source test would reject them once Blizzard sells a pair.

### 5.11 Raid catalogue — `raids`

```js
{ id: 16178,                         // Raider.io's raid id; the identity
  slug: 'manaforge-omega',           // what the raiding endpoints take as `raid=`
  name: 'Manaforge Omega', shortName: 'MFO',
  icon: 'inv_112_achievement_raid_manaforgeomega',   // null before Shadowlands
  expansionId: 10,
  starts: { us: Date, eu: Date, kr: Date, tw: Date, cn: Date },
  ends:   { us: Date, … },           // 2030-01-01 while the raid is open
  encounters: [ { id: 197124, slug: 'plexus-sentinel', name: 'Plexus Sentinel' }, … ],
  catalogueUpdatedAt: Date,
  unlistedAt?: Date,                 // a complete walk no longer listed it
  guilds?: { world: { mythic: [...], heroic: [...], normal: [...] }, us: {…}, … },   // §5.12
  guildsUpdatedAt?: { world: { mythic: Date, … }, … } }
```

One document per raid, from `GET /raiding/static-data?expansion_id=N`, one request per
expansion. Indexes: `raid_identity` (unique `id`), `raid_slug`, `raid_expansion`.

Checked live 2026-10-01: expansions **6 (Legion) to 11 (Midnight)** answer, with **30 raids
and 244 encounters**; `id` and `slug` are each unique across all of them.

- **The list ends on a 400**, not on an empty answer. Any expansion with no raids — below 6
  or above the newest — answers `400 "Requested unsupported expansion_id"`, where the Mythic+
  static data answers 200 with no seasons. The walk reads that 400, and only that, as the
  end; any other failure stops the walk without reaching it, so later expansions are left as
  they were rather than taken for gone. `expansion_id` is required: without it, 400 too.
- **A 400 below the newest stored expansion is a hole, not the end.** If expansion 10
  answers 400 while raids of 11 are stored, the walk warns, carries on to 11 and 12, and is
  not "complete": nothing is marked unlisted on the strength of it. One bad answer must not
  take two expansions' raids — and the boards read for them — out of service until the next
  walk.
- **That 400 is not a failure of Raider.io.** The HTTP client records a 400 as the upstream
  answering (§9.18); before it did, every successful walk left readiness `degraded`.
- **A re-release is a raid of its own.** Fated (Shadowlands) and Awakened (Dragonflight)
  raids have their own id — the original's plus 100,000,000 — their own slug, dates and
  encounter slugs (`fated-shriekwing`). They are stored as separate documents: each had its
  own progression race.
- **`icon` is absent on every Legion raid** (5 of 30), stored as `null`.
- **Re-read on a TTL** (`RAID_CATALOGUE_TTL_MS`, a day), judged by the oldest stamp among
  raids still listed, exactly as the Mythic+ catalogue is (§5.8): a new raid is listed before
  it opens, and an open raid's placeholder end is replaced once the tier is over. A raid a
  complete walk no longer lists is marked `unlistedAt` and kept.
- **Field-level writes**, so anything a later raiding job stores on a raid document survives
  a refresh.
- The scheduler ticks at boot and then every `RAID_CATALOGUE_CHECK_INTERVAL_MS`. It takes no
  part in the coordinator's ordering: six requests and thirty writes compete with nothing.
  Requests are charged to the Raider.io budget's `raidCatalogue` consumer.
- `POST /admin/raid-catalogue` (development only) re-reads it now, ignoring the TTL.
- `RaidCatalogueRepository.allRaids()` and `findBySlug()` project the boards (`guilds`) out:
  they are the bulk of a raid document and nothing in the catalogue reads them.

### 5.12 Raid rankings — `raids.guilds` and `guilds`

```js
// on a raid document
guilds: {
  world: {                                   // also us, eu, kr, tw
   mythic: [                                 // best first; also heroic, normal
    { rank: 1,                               // on this board, as served
      regionRank: 1,                         // within the guild's own region
      guildId: 1047044,                      // -> guilds.id
      encountersPulled: [
        { encounterId: 210008,               // -> this raid's encounters[].id, matched by slug
          slug: 'the-abyssal-queen',
          numPulls: 335,                     // null when the guild hides its pulls
          pullStartedAt: Date,               // null likewise
          bestPercent: 0,                    // boss health left on the best pull; 0 once dead
          isDefeated: true }, … ],
      encountersDefeated: [
        { encounterId: 210008, slug: 'the-abyssal-queen',
          firstDefeated: Date, lastDefeated: Date }, … ] }, … ] } },
guildsUpdatedAt: { world: { mythic: Date, heroic: Date, normal: Date }, … }   // per board

// guilds
{ id: 1047044, name: 'Echo', faction: 'horde',
  logo: 'https://…/image.png',               // always a url: a default icon when none was uploaded
  region: 'eu',                              // the guild's own, not the board's
  realm: { slug: 'tarren-mill', name: 'Tarren Mill' },
  updatedAt: Date }                          // when a board last listed it
```

`GET /raiding/raid-rankings?raid=<slug>&difficulty=<d>&region=<board>&limit=20&page=N`.
Indexes on `guilds`: `guild_identity` (unique `id`), `guild_region_realm_name`.

- **A board is a raid, a region and a difficulty**: the top hundred, for each of
  `RAID_RANKINGS_REGIONS` (default `world,us,eu,kr,tw`) at each of
  `RAID_RANKINGS_DIFFICULTIES` (default `mythic,heroic,normal`) — fifteen boards a raid,
  stored as `guilds.<region>.<difficulty>`. Each difficulty is a ranking of its own: a guild
  can be on the Heroic board and on no Mythic one. `world` is a board of its own here —
  unlike Mythic+, where it is refused — and it is where `cn` guilds enter `guilds` when no
  `cn` board is read.
- **Boards are read several at once** (`RAID_RANKINGS_CONCURRENCY`, default 5), started raid
  by raid and, within a raid, in the configured difficulty order. Two boards read together
  name the same guilds, so `GuildRepository.upsertGuilds` retries a duplicate-key once: the
  guild the other board inserted is by then there to update.
- **Read twenty at a time, up to five pages a board** (§9.17). The pages are read in order
  and stop at the first **empty** one — never at a short one (§9.19): a page is a window of
  ranks, and a rank upstream does not show leaves its page with 19. A guild appearing on two
  pages (the board moved between them) is kept once, at its first place.
- **A board is replaced whole or not at all.** If any page fails, the stored board and its
  stamp stay as they were and the board is due again next run. Guilds are written before the
  board that names them, so a `guildId` always resolves (invariant I26).
- **What is read when.** An open raid — any region's `ends` still ahead, or no `ends` — has
  every board read every run (`RAID_RANKINGS_INTERVAL_MS`, hourly). A closed raid's board is
  read until one read of that board lands after the raid closed in its last region, then
  left: of 30 raids only the open ones cost anything after the first run. `POST /admin/raid-rankings?raid=<slug>`
  re-reads one raid whole; without `raid` it runs what is due.
- **`encountersPulled[].encounterId` is ours, not upstream's.** Upstream's `id` on a pull is
  not the encounter's id; the boss is matched to the raid's `encounters` by `slug`, which
  matched on all 30 raids when checked live. A slug the catalogue does not list is stored
  with `encounterId: null` and logged.
- **`encountersPulled` is often empty**: for every guild on every raid before Shadowlands,
  and for a good share of later ones (57 of the top 100 `cn` guilds on the current raid).
  `encountersDefeated` is then the only progress the entry carries, so both are stored.
- **Ranks are as served**, never the position in the list: a board can skip a rank (The
  Emerald Nightmare's top 100 has 97 entries). A board nobody is ranked on — Blackrock Depths
  has Normal and Heroic and no Mythic — is an empty board, stored as `[]` with its stamp.
- **A refused board is an answer.** A 400 or a 404 (a raid, region or difficulty upstream
  does not know) is logged, counted (`refused`), and stamped in
  `guildsRefusedAt.<region>.<difficulty>`; any board stored before is kept. The refusal
  settles the board as a read does: a closed raid's is not asked for again, an open raid's
  once a day, where it used to be asked — and warned about — every hour for ever. Reading the
  board clears the stamp, and `?raid=<slug>` asks regardless.
- **Other failures.** Anything else is logged, the board keeps what it had, and after three
  failures with no board succeeding in between the run starts no more boards until the next
  interval (those already in flight finish). A guild is never deleted.
- **A guild's description never blanks what is known.** `upsertGuilds` sets only the fields
  an answer carries a value for; one it leaves out (`realm`, `faction`, …) keeps what an
  earlier answer gave, and is written as null only for a guild that is new.
- **Size.** A raid document with all fifteen boards is a few megabytes — the Mythic boards
  alone reached 1.0 MB on the largest raid when checked live — against MongoDB's 16 MB cap.
  Read a raid with a projection (`guilds.world.mythic`), never whole, unless every board is
  wanted.
- **Lowest priority in the service** (§4): no run at boot; the first comes after the first
  sweep, enrichment pass and Mythic+ pass, then one per interval, each waiting for every
  other job to be idle and pausing between boards for any that starts. A run still going is
  not stacked on, and a shutdown ends it at the next board — also when it comes while the
  run is paused. The scheduler logs once when a run pauses and once when it resumes or gives
  up. `POST /admin/raid-rankings` is not held back: an operator asked for it now. That holds
  because a run by hand and a scheduled run are **two runs** (`refreshDue()` against
  `refreshDue(now, control)`): callers of one kind share a run, the kinds never do, or a
  hand-started run would wait on a paused scheduled one and a scheduled one riding a
  hand-started run would stop yielding. Requests are charged to
  the Raider.io budget's `raidRankings` consumer: counted against the same per-minute window
  the Mythic+ jobs draw on (so their allowances shrink by it) and reported under
  `raiderIoQuota.spent` on `/health/ready`, but not capped by a share of its own — the
  client's shared token bucket keeps the total under the limit, and the job steps aside for
  a Mythic+ pass anyway. Needs `RAID_CATALOGUE_ENABLED`, refused at boot
  otherwise; each run checks the catalogue first, so a first boot finds its raids.
- **Health.** `/health` `jobs` carries `raidCatalogue` (`running`, `lastWalk` with
  `complete`), `raidRankingsRunning` and `raidRankings` (the last run's `boards`, `failed`,
  `refused`, `settled`, `raids`, `guilds`, `stopped`, `finishedAt`). Ranking requests are
  observed as their own upstream, `raiderioRankings`, shown on `/health/ready` and **never
  folded into its status**: the endpoint times out on its own, and a failing `eu` board must
  not read as Raider.io being down for Mythic+ in `eu`.
- **A configured difficulty or region that is later removed** leaves its boards where they
  are: stale, never refreshed, never deleted.

### 5.13 Name search — `searchName`

`characters`, `mplus_characters`, `mplus_archive_characters` and `guilds` carry
`searchName`: the name (`characterName`, or a guild's `name`) folded by
`searchNameOf` from `@denipetrov/spirit-link/search`. It exists for the backend's character and
guild search, which matches by prefix and must find `Bìbà` from `biba`.

The fold: lowercase; NFKD; drop every combining mark; spell out the letters NFKD cannot split
(`ß`→`ss`, `æ`→`ae`, `œ`→`oe`, `ø`→`o`, `đ`/`ð`→`d`, `ł`→`l`, `þ`→`th`,
`ı`→`i`); NFC; trim. Full-width letters become plain ones. Hangul and Chinese pass through
unchanged; Cyrillic loses its own diacritics (`й`→`и`), which is what a prefix search wants.
In the live data about one character in five (50,250 of 230,085) has a `searchName` that
differs from the lowercased name — `Títø`→`tito`, `Tragül`→`tragul`.

**How to query it**, from any reader:

```js
import { escapeRegex, searchNameOf } from '@denipetrov/spirit-link/search';

const prefix = searchNameOf(userInput); // the same fold, or results are wrong
db.characters.find({ searchName: { $regex: '^' + escapeRegex(prefix) } }).limit(100);
```

Anchored and case-sensitive (no `i` flag — the fold already lowercased), which MongoDB
answers as an index range: indexes `character_search`, `mplus_character_search`,
`guild_search`, all `{ searchName: 1 }`. Measured on the full live data: 0–1 ms, keys
examined = matches + 1. A regex that is not anchored, or has the `i` flag, scans the index.

Rules for writers:

- **Written beside the name, every time.** The sweep's upsert, the Mythic+ fold, the guild
  mapper and both sync endpoints set it in the same `$set` as the name, so a rename moves
  it. The field is required on all three document types, so a new writer that forgets it
  does not compile. Invariant **I31** checks every stored value is the fold of its name.
- **One fold, shared.** Writer and reader import the same function from spirit-link, so they
  cannot drift. Changing the fold means a spirit-link release that both applications take
  together — and re-folding every stored `searchName`, since old values would no longer
  match folded queries.
- **No backfill runs at startup.** A database filled before the field existed needs a one-off
  `$set` of `searchNameOf(name)` per document; production starts empty and never needs it.

### 5.14 Bosses — `bosses`

```js
{ id: 210001,                        // the encounter id from the raid's encounters; the identity
  raidId: 16915,                     // -> raids.id
  raidSlug: 'the-venomous-abyss',    // -> raids.slug, kept in step by every walk; search by it
  name: 'Gatekeeper', slug: 'gatekeeper',
  catalogueUpdatedAt: Date,
  bossRankings: {                    // absent until a board is read
    world: {                         // also us, eu, kr, tw
      mythic: [                      // also heroic, normal; best first, fifty at most
        { guildId: 1047044,          // -> guilds.id
          rank: 1,                   // on this board, as served
          itemLevelAvg: 327.866,     // null when unknown; the last known value is kept
          attempts: 9,               // pulls before the FIRST kill; often null upstream
          firstDefeated: Date },     // the first kill; null for a guild still progressing
        … ] } },
  bossRankingsUpdatedAt: { world: { mythic: Date, … }, … },
  bossRankingsRefusedAt?: { … } }    // as on raids (§5.12)
```

`GET /raiding/boss-rankings?raid=<slug>&boss=<slug>&difficulty=<d>&region=<board>`. Indexes:
`boss_identity` (unique `id`), `boss_raid_slug` (`raidId`, `slug`), `boss_raid_slug_name`
(`raidSlug`, `slug`) — `{ raidSlug: 'the-venomous-abyss' }` lists a raid's bosses.

- **The catalogue writes the bosses.** Each walk upserts one document per encounter of every
  raid it lists, after the raids themselves, field-level — so a walk never touches a board,
  and a rename upstream reaches the boss. 245 bosses across 30 raids when checked live
  (2026-11-02). The encounter `id` is unique across all of them; the `slug` is not
  (`artificer-xymox` is in Castle Nathria and its Fated re-release), hence the index on
  `raidId` and `slug` together.
- **The raid rankings job reads the boards** (`BOSS_RANKINGS_ENABLED`, off by default; needs
  `RAID_RANKINGS_ENABLED`), in the same run, for the same regions and difficulties, by the
  same rules: an open raid's bosses every run, a closed raid's until one read lands after it
  closed; refusals stamped and settled; the run's pauses, concurrency and give-up apply to
  boss boards as to raid boards, and `?raid=<slug>` re-reads a raid's bosses too. A raid's
  own boards are started before its bosses'. The bosses read are the raid's current
  `encounters`, so a boss the catalogue stops listing is left as it was.
- **One request a board, fifty guilds at most.** The endpoint takes no `page` or `limit` —
  either is a 400 — and answers in 0.2-0.6s (checked live), unlike the raid rankings (§9.17).
  245 bosses × 5 boards × 3 difficulties make a first run of ~3,700 requests; after it, only
  the open raids' bosses are read.
- **`itemLevelAvg`: 0 is "unknown", and the last known value is kept.** Upstream serves
  `0` for a guild it has no item level for, and which guilds get one changes from hour to hour
  (Ula'tek's world board: Liquid `0` and Method `325.847` one day, the other way round the next).
  A `0` is stored as `null`, and a board read with `null` for a guild keeps the value the board
  it replaces had for that guild; a new value always wins. Before this, 14% of entries held a
  `0` (fixed in the development database on 2026-11-03).
- **Only the first kill is kept.** Upstream lists every kill of the boss by the guild, oldest
  first; `attempts` and `firstDefeated` come from the earliest. `attempts` is null for many
  kills and every kill before Shadowlands, as served.
- **A guild still progressing is ranked too**, after the ones that killed the boss, with no
  kill (`firstDefeated` and `attempts` null).
- **Guilds first.** A boss board can name a guild no raid board does, so its guilds are
  written to `guilds` before the board, as for a raid's (invariant I32).
- Requests are charged to the `raidRankings` consumer (the same run), and counted in the
  run's result as `bossBoards`, a part of `boards`.

### 5.15 Hidden players and guilds — `hidden` and `hidden_entries`

`characters`, `mplus_characters` and `guilds` carry `hidden: boolean`: `false` unless the
player or guild was hidden through `POST /hidden` (§7). It is for the backend, which leaves
hidden ones off its boards and searches. Rankwarden still collects them like anyone else.

- **A player is one name on one realm in one region**, across both games and every
  season. The key is `region/realmSlug/lowercased-NFC-name` (`mplusCharacterKey`), so one
  call hides the character's `characters` documents and their `mplus_characters` documents
  alike. A guild is its Raider.io `id`.
- **The list is `hidden_entries`**, `{ kind: 'character' | 'guild', key, hiddenAt }`, unique
  on `{ kind, key }`. An entry exists while hidden and is deleted when shown again.
  `HiddenRegistry` loads it in `onModuleInit` (before any scheduler starts) and keeps it in
  memory, which is safe only because the service runs as exactly one instance (§12).
- **Every write sets `hidden` from the list**: the sweep's upsert, the PvP sync, the
  Mythic+ fold's write and the guild upsert. So a document created after the call — the next
  season's, or one a character re-earns after dropping off a ladder — is hidden from its
  first write. The endpoint also updates the documents that exist at once.
- **It follows the name.** A renamed or transferred character no longer matches the entry
  and shows again on its next write; hide the new name. A guild keeps its id through renames.
- **A write already running when the endpoint is called** can land the old value on the
  documents it was writing; the next write of each puts it right.
- **Indexes**: `character_hidden`, `mplus_character_hidden`, `guild_hidden`, all
  `{ hidden: 1 }`. They answer "who is hidden"; a board query keeps using its own index and
  applies `hidden: false` as a filter, which costs nothing while almost everyone is visible.
- **Documents from before the field existed** are set to `false` at boot: one
  `updateMany({ hidden: { $exists: false } })` per collection, an empty index range once done.
- **Not carried**: the `*_ratings` rows, the PvP archive and `mplus_archive_characters`. A
  reader of those checks the character. Invariant **I34** holds every stored value to the list.

### 5.16 Forum news — `forum_posts`

The latest Blizzard posts from the forums' Blue Tracker
(`us.forums.blizzard.com/en/wow/groups/blizzard-tracker/posts.json`), for the backend's news
section. Only the listing is kept; the backend fetches a post's body from the forum when a
reader opens it, and caches it itself.

```js
{
  id: 31190437,                 // the post's forum id; unique, and the order (newest = highest)
  topicId: 2437078,
  topicTitle: 'World of Warcraft: Midnight Hotfixes - December 4',
  topicSlug: 'world-of-warcraft-midnight-hotfixes-december-4',
  url: '/t/world-of-warcraft-midnight-hotfixes-december-4/2437078/11', // under /en/wow
  postsCount: 11,               // posts in the topic, the original included
  name: 'Linxy',                // display name, or the username where none is set
  categoryId: 171,
  postType: 1,                  // Discourse: 1 regular, 2 moderator action, 3 small action, 4 whisper
  createdAt: ISODate('2026-12-05T02:24:43.897Z'), // when the post was published
}
```

- **The feed pages by cursor**, `before_post_id=<lowest id of the previous page>`, twenty
  posts a page; it ignores `page`. So a page that fails ends the run there, and what was
  read is kept.
- **At most `NEWS_PAGES` x 20 posts (500).** Not a capped collection, on purpose: a capped
  collection refuses any update that changes a document's size, and a topic that is renamed
  or replied to changes exactly these fields; it would also evict by insertion order rather
  than by id. Posts are upserted by `id` instead, and then trimmed: a complete run deletes
  every post it did not list (pushed past the last page, or taken down by the forum); a run
  that stopped short keeps only the newest 500, since it cannot tell the two apart.
- **The lowest priority there is.** Not critical data, so nothing is read at boot: the first
  run comes once the first sweep, enrichment pass and Mythic+ pass are done (the raid
  rankings' two gates), then one every `NEWS_INTERVAL_MS` (3h). Every run first waits, up to
  `NEWS_WAIT_FOR_IDLE_MS` (1h), for every job on the coordinator **and** the raid catalogue
  and raid rankings to be idle — the raid jobs are not on the coordinator, so
  `NewsScheduler` asks them directly — and gives up until the next tick if they are not. A
  run is ~35 s, so once started it does not pause.
- **No quota.** The forum is public and unauthenticated, so the job charges neither budget.
  It waits `NEWS_REQUEST_DELAY_MS` between pages, because the forum rate-limits anonymous
  clients; a 429 is retried after its `Retry-After`.
- **Indexes**: `forum_post_id` (`{ id: 1 }`, unique — also the newest-first order) and
  `forum_post_category` (`{ categoryId: 1, id: -1 }`, for a feed of one forum).
- Readiness reports the forum as `blizzardForum` and the job as `jobs.news`, **never
  judged**: the posts already stored still serve. `POST /admin/news` (development only) runs
  a read now.

### 5.17 PvP Gladiator sets and tabards — `gear`

```js
{ id: 149463, type: 'elite-set',   // gladiator-set | elite-set | gladiator-weapons | elite-weapons | gladiator-tabard
  name: "Ensemble: Elite Fierce Gladiator's Satin Armor",
  label: 'Fierce',                                 // its season's prefix, from the name; null for season 1's plain "Gladiator's"
  classes: [ { id: 5, name: 'Priest' } ],        // Blizzard's playable_classes; [] if it names none (every arsenal, tabard)
  faction: null,                                 // 'ALLIANCE' | 'HORDE' from Blizzard's requirements; null when either can
  seasonIds: [ 23, 24, 25 ],                      // every season it was earned in; [] until any is known
  description: 'Legion Season 5, 6, & 7 Elite',   // the line Blizzard shows under the name, seasons named by expansion; null if none
  useText: "Use: Collect the appearances of the Elite Fierce Gladiator's Satin armor set.", // null if none
  addedAt: Date }
// Indexes: gear_id (unique id) · gear_season (seasonIds, type; multikey).
// A season's sets: db.gear.find({ seasonIds: 24 }); one kind: add type: 'elite-set'.
```

Blizzard sells each season's rated gear as items that teach every appearance of a set:

- **Armor, an ensemble**: "Ensemble: <Prefix> Gladiator's <Piece>" (`gladiator-set`, every
  season; season 1's has no prefix, "Ensemble: Gladiator's Plate Armor"), and in Legion and
  since Dragonflight its Elite look, "Ensemble: Elite <Prefix> Gladiator's <Piece>"
  (`elite-set`).
- **Weapons, an arsenal**: "Arsenal: <Prefix> Gladiator's Weapons" (`gladiator-weapons`, every
  season but Legion's, whose weapons were artifacts; Sinful's come in four, one per
  covenant), and since Dragonflight "Arsenal: Elite <Prefix> Gladiator's Weapons"
  (`elite-weapons`). Arsenals name no class.
- **The season's tabard**: "<Prefix> Gladiator's Tabard" (`gladiator-tabard`), from Wrath's
  Furious (6). Some seasons have one per faction (Warlords 2–3, Legion, BfA, Midnight), told
  apart by `faction`. None for seasons 1–5, 9–12, 19 or 20. Legion Season 6's Horde one is
  named "Dominating" (the title is "Dominant"): its description places it, and its `label` is
  "Dominating" as its name says.

**Elite sets for the seasons from Cataclysm to Shadowlands are not stored, on purpose.** The
game client already holds them (Elite armor from Cataclysm, Elite weapons from Wrath season 2, to
Shadowlands: 225 armor and 20 weapon sets,
seen on wago.tools 2026-12-10), but Blizzard's search does not list them and its item data
answers 404 for every one: they are not released yet (expected with the next patch). Once
Blizzard serves them, the daily run lists and stores them like any other set, with no change
here.

The honor sets ("Combatant's", "Aspirant's", "Warmonger's") are left out (`gladiatorSet`).
`GearService` (`src/gear/`), once a day (`GEAR_INTERVAL_MS`, first run after the first sweep
and enrichment; `GEAR_ENABLED`, off by default, on in production):

- **Lists every ensemble, arsenal and tabard** with Blizzard's item search
  (`name.en_US=Ensemble:`, then `Arsenal:`, then `Tabard`; `GEAR_SEARCHES`). A search serves **at most 1,000 results however it is
  paged** (`_page=11` of 100 comes back empty), so `ItemApi.searchByName` reads it in id order
  1,000 at a time, each window an `id=[from,]` range after the last id read, until one comes
  back short: 3 requests for the 2,044 ensembles of 2026-12-08, 1 for the 201 arsenal hits, 1
  for the 331 tabards. The Gladiator ones (693 armor, 56 weapons, 44 tabards) are kept by name.
- **Reads each set `gear` does not hold** (`data/wow/item/{id}`, one request, once): its
  classes (`preview_item.requirements.playable_classes`, kept as an array), description
  (`preview_item.name_description`), Use text (`preview_item.spells[].description`) and faction
  (`preview_item.requirements.faction`). A set Blizzard lists but does not serve (404) is
  retried the next run. A set stored before `faction` was kept is read once more for it.
- **Gives it its seasons** (`placeGladiatorSets`, `gladiatorSetSeasons`), matched against the
  achievements stored for each season on `archive_seasons` (finished, shipped or live) and
  `season_state` (running; §5.10.1), from:
  - the **prefix** of its name: the season whose Gladiator title is `<Prefix> Gladiator`;
  - the **Use text**, which names the sets it teaches: "Use: Collect the appearances of the
    Gladiator's and Merciless Gladiator's weapons sets." → the plain prefix and "Merciless".
    The plain "Gladiator's" is the season whose only Gladiator title is the plain one
    (season 1; every later season also awards a prefixed one). A name without a prefix places
    nothing by itself, so only a Use text naming a set can: "Ensemble: Gladiator's Ragged
    Armor" ("… of the Gladiator's Ragged Armor.", no set) stays unplaced;
  - the **description**, which names every season the set was earned in: "Legion Season 5, 6,
    & 7 Elite" → the labels "Legion Season 5", "… 6", "… 7", each the season whose
    achievements carry it (`seasonLabelOf`). Legion's sets served two or three seasons each,
    Cosmic's two ("Shadowlands Season 3 & 4"), Verdant's Elite weapons two (36–37). A bare
    "Season 13" is Blizzard's **overall season number**: seasons 1–15 carry no label in their
    achievements' names, so it is the stored season of that number when no label matches.
    A season shipped in `legacy-pvp-seasons.ts` also matches its **name by expansion**
    (`label` there: "Mists of Pandaria Season 3" for 14, "Warlords of Draenor Season 1" for
    16), the form the client's newer descriptions use;
    That places the sets whose prefix is no title (Dreadful "Season 12", Hateful and Savage
    "Season 5", Bloodthirsty "Season 9");
  - and, for a set none of that places, **its prefix's other sets**: the seasons the sets of
    the same prefix get from their descriptions ("Arsenal: Hateful Gladiator's Weapons" names
    no season; Hateful's armor says "Season 5").
  - **One specific case**, `WORN_AGAIN`: Dragonflight Season 4 (Draconic, 37) brought no sets
    and wore Season 3's Verdant ones again, so every Verdant set is also 37's. Blizzard's
    Verdant armor says only "Dragonflight Season 3". Not its tabard: Draconic has its own.
  A prefix or label two seasons share is left unmatched rather than guessed.
- **Names seasons by expansion in the description** (`properDescription`): one naming a
  season with a shipped name is stored with it, "Season 14" → "Mists of Pandaria Season 3",
  "Season 14 Elite" → "… Elite", "Warlords Season 1" → "Warlords of Draenor Season 1". Legion's
  and later are kept as Blizzard writes them. A season not stored yet keeps the bare form
  until it is.
- **Labels it with its prefix** (`label`, `gladiatorLabel`): "Notorious" for Battle for Azeroth
  Season 3's sets.
- **Works seasons, description and label out again for every stored set on every run**, from
  what is stored alone (no request), so a season whose achievements arrive later is added to
  its sets then, and a set stored before either field existed gets them.

What Blizzard lists (2026-12-08; tabards 2026-12-10), 793 items:
- **Armor (693):** one Gladiator set per armor class from season 1 (9–11 a season; season 5
  also Hateful and Savage, 9 Bloodthirsty, 12 Dreadful, as Blizzard describes them), two per
  armor class from Mists season 13 to Warlords (22), Legion's Gladiator and Elite sets per
  armor type, each item twice (Vindictive 19–20, Cruel 21–22, Fierce 23–25: 24 each), BfA's
  and Shadowlands' Gladiator sets (Dread 26 … Unchained 31: 4–8; Cosmic 32–33: 12), then 13
  Gladiator and 13 Elite a season from Dragonflight Season 1 (Crimson 34 … Venomous 42).
  **Season 37** (Draconic, Dragonflight Season 4) has no ensemble of its own: it gets
  Verdant's (`WORN_AGAIN`).
- **Weapons (56):** one or two Gladiator arsenals a season, 1–18 and 26–42 (seasons 1 and 2
  share theirs, by the Use text), none in Legion (19–25), season 37 by Verdant's
  (`WORN_AGAIN`); Elite arsenals from 34, Verdant's covering 36–37.
- **Tabards (44):** seasons 6–8, 13–18 and 21–42, each placed in its own season.
- **Unplaced (2):** "Ensemble: Gladiator's Ragged Armor" and "… Battered Armor" match the name
  but name no season (no description, no classes, no set in their Use text): stored with
  `seasonIds: []`.

`POST /admin/gear` (development only) runs one read now.

---

### 5.18 Raid rewards — `raids.rewards`

```js
{ ..., // a raids document (§5.11)
  rewards: {
    status: 'ok',                        // | 'missing': no raid of Blizzard's Adventure Guide matched
    journalInstanceIds: [ 1320 ],        // Blizzard's raids it is; several for a tier Raider.io lists as one
    achievements: [ {                    // SeasonAchievement, as a season's (§5.10.1)
      achievementId: 63476, name: "Mythic: Ula'tek", reward: "Title: Venom's End",
      title: "Venom's End", mount: null, item: null } ],
    feats: [ { achievementId: 63651, name: "Cutting Edge: Ula'tek",
               kind: 'cutting-edge', encounterName: "Ula'tek" } ],   // | 'ahead-of-the-curve'
    mounts: [ { encounterId: 197170,     // raids.encounters[].id; null if no boss matched
                encounterName: "Ula'tek", // as Blizzard names it
                item: { id: 275658, name: 'Primeval Skyfriend' },
                mount: { id: 3030, name: 'Primeval Skyfriend', creatureDisplayId: …, image: '…' } } ],
    fetchedAt: Date,
    finalised: false } }                 // true once read after the raid ended: not read again
// A raid's titles: db.raids.findOne({ slug: 'the-venomous-abyss' }, { rewards: 1 })
```

What each raid awards, from Blizzard alone (`RaidRewardsService`, `src/raid-rewards/`). Raider.io's
raids carry none of Blizzard's ids, so each is matched by **name**, nothing about a raid written
down here (`raid-rewards.ts`):

- **The raid**: Blizzard's Adventure Guide (`journal-expansion/index` → each expansion's `raids`)
  holds every raid. Raider.io's name matches Blizzard's when it is the same, or the same after a
  prefix of its own: "Fated Castle Nathria" is Castle Nathria, so a **re-release (Fated,
  Awakened) takes its original's rewards** — Blizzard has no raid of its own for it. A raid no
  name matches is a tier Raider.io lists as one ("MN Tier 1 (VS / DR / MQD)"): it is every
  Blizzard raid whose bosses are all among its own (The Voidspire, The Dreamrift, March on
  Quel'Danas). A boss name also matches Blizzard's with the epithet Blizzard adds after a comma
  ("Dimensius" is "Dimensius, the All-Devouring").
- **Achievements**: the raid's are in its expansion's raid category ("Dungeons & Raids ›
  Midnight Raid"), found from one achievement named as the raid or ending in a boss's name.
  Every achievement there is read and kept when its **name or description names the raid**
  ("Defeat Ula'tek in the Venomous Abyss on Mythic difficulty") and it **awards something**:
  the end boss's Mythic title ("Mythic: Ula'tek" → *Venom's End*; every raid from Legion on has
  one), and pets, toys, decor and other titles ("Garbage In, Garbage Out" → *Junkmaestro*).
- **Feats**: "Ahead of the Curve: <boss>" and "Cutting Edge: <boss>" from the achievement index,
  for the raid's bosses by Blizzard's exact name ("The Eye of the Jailer" is not "The Jailer").
  They award nothing but the feat.
- **Mounts**: each boss's loot (`journal-encounter/{id}`) that is a mount's item — every item
  of Blizzard's mount item class, `ItemApi.searchMounts` (item class 15, subclass 5: about
  1,700 items, two requests) — read for its Use spell, which **Blizzard names as the mount**
  ("Living Infernal Core" teaches "Felblaze Infernal", "Keys to the Big G" "The Big G"); else
  the mount the item is named as. The mount's model and image as a season's
  (`SeasonAchievementsService.mountLook`).

Not in Blizzard's API, so not stored: the Hall of Fame titles ("Famed Slayer of …"). The raids
from Legion on (the catalogue's) have no Glory meta-achievement mounts.

Once a day (`RAID_REWARDS_INTERVAL_MS`, first run after the first sweep and enrichment;
`RAID_REWARDS_ENABLED`, off by default, on in production). A raid is read until it has
ended in every region (`finalised`), and one no Blizzard raid matched is tried again each run:
the first run read all 31 raids of 2026-12-11 in about a thousand requests (35 achievement
rewards, 56 feats, 23 mount drops, every mount linked), later runs only the running ones.
`POST /admin/raid-rewards` runs it now.

### 5.19 Account links — `accountId` and `account_links`

`characters` and `mplus_characters` carry `accountId: string | null`: which player account
the character belongs to, so the leaderboards can group a player's characters. Soulseeker
sends it through `POST /accounts/characters` (§7) after a Battle.net login. The contract is
Soulseeker's `src/docs/rankwarden-account-link.md`.

- **The id is opaque.** It is not the Battle.net id: Soulseeker derives it with an HMAC and
  a secret only it holds (22 characters of `[A-Za-z0-9_-]`). It can be shown, except for a
  hidden character (§5.15): a hidden player must not be findable through their alts.
  Rankwarden never derives anything from it.
- **The list is `account_links`**, one document per linked character:
  `{ key, region, realmSlug, name, characterId, accountId, linkedAt }`, `key` being
  `mplusCharacterKey`. Indexes `account_link_identity` (unique `key`) and
  `account_link_account` (`accountId`). `AccountLinkRegistry` loads it in `onModuleInit` and
  keeps two maps in memory: by `region/characterId` for `characters`, by key for
  `mplus_characters` (Raider.io's documents carry no Blizzard id).
- **A list replaces the account's last one.** Listed characters are linked (moved from
  another account if need be: the last login wins); characters the account no longer lists
  are unlinked; an empty list unlinks everything. A link to a listed Blizzard id under an old
  name (a rename or transfer) is dropped too: the PvP documents follow the id and stay
  linked, the Mythic+ documents under the old name are unlinked. Idempotent; never a 404.
  Changes are applied one at a time.
- **Every write sets `accountId` from the list**: the sweep's upsert and the PvP sync by
  `region+characterId`, the Mythic+ fold and the Mythic+ sync by key. So a new season's
  document carries the account from its first write. The endpoint writes the list first, then
  the documents that exist (PvP by `region+characterId` across every season, Mythic+ by
  `region+realmSlug+nameKey`, as `/hidden` does).
- **Indexes**: `character_account` and `mplus_character_account`, `{ accountId: 1 }`,
  partial on `{ accountId: { $gt: '' } }`, so the many unlinked characters cost no entry.
  Not `$type: 'string'`: the planner does not use such an index for `find({ accountId })`.
- **Documents from before the field existed** are set to `null` at boot. The indexes are
  partial, so this reads the collection (about a second for 500k documents), and finds
  nothing once done.
- **Not carried**: the `*_ratings` rows and the archives. Invariant **I35** holds every
  stored value to the list.

### 5.20 Looking for group — `lfg_listings`

Soulseeker's Looking for group listings, one document per listing. Soulseeker writes them
through `/lfg/listings` (§7), as its database user is read-only, and reads the collection
directly. The contract is Soulseeker's `docs/rankwarden-lfg-listings.md`.

- **Rankwarden stores and guards; it applies no LFG rule.** Capacity, the per-account
  limits, who may post, ask, approve or see what, and hidden players are all Soulseeker's.
  No Rankwarden job reads or writes the collection.
- **Stored as sent**, nested times included (ISO strings), except four fields Rankwarden
  owns: `_id` (the body's `listing.id`, 12 `[A-Za-z0-9_-]`); `version` (1 on insert, +1 on
  every replace); `createdAt`, `updatedAt`, `expiresAt` as BSON dates; `requesterIds`, the
  distinct `accountId`s of `pending`, `approved` and `rejected`, recomputed on every write.
  `accountId`s are the opaque ids of §5.19, never a Battle.net id.
- **Indexes**, named in Soulseeker's `hint`s, so part of the contract: `lfg_newest`
  (`createdAt: -1`), `lfg_type_newest` (`type, createdAt: -1`), `lfg_owner`
  (`owner.accountId, expiresAt`), `lfg_requester` (`requesterIds, expiresAt`), and
  `lfg_expiry` (`expiresAt`, TTL `expireAfterSeconds: 0`). Schema verification compares
  `expireAfterSeconds` too.
- **A listing ends at `expiresAt`.** The TTL monitor runs about once a minute, so every
  lookup and write here, and every read in Soulseeker, filters on `expiresAt > now`.
- **Size**: thousands of documents (at most 30 days, 5 per account), usually 2–20 KB; a full
  guild post about 60 KB, hence the 1 MB JSON body limit (`src/configure-app.ts`; Express's
  default is 100 KB).

## 6. Blizzard API surface

All calls go through `BlizzardHttpService`: one shared got instance, bearer auth injected
per request, retries on 408/429/5xx, namespace and locale applied automatically.
Non-2xx becomes `BlizzardApiError` with `statusCode` and `isNotFound`.

| Endpoint                                                | Namespace | Used by                                      |
| ------------------------------------------------------- | --------- | -------------------------------------------- |
| `/data/wow/pvp-season/index`                            | dynamic   | current + last completed season, season list |
| `/data/wow/pvp-season/{id}`                             | dynamic   | start/end timestamps, name                   |
| `/data/wow/pvp-season/{id}/pvp-leaderboard/index`       | dynamic   | bracket list                                 |
| `/data/wow/pvp-season/{id}/pvp-leaderboard/{bracket}`   | dynamic   | the ladder                                   |
| `/profile/wow/character/{realm}/{name}`                 | profile   | race, class, realm, title, guild             |
| `/profile/wow/character/{realm}/{name}/specializations` | profile   | spec, hero tree, loadouts                    |

**No address is written in the code.** The host is `BLIZZARD_API_HOST_TEMPLATE` and each
path above is a `BLIZZARD_PATH_*` variable (§8); Raider.io has `RAIDERIO_API_BASE_URL` and
`RAIDERIO_PATH_*` the same way. `PvpApi`, `ProfileApi`, `MythicPlusApi` and `RaidingApi` read
them once at construction and fill the `{name}` placeholders per request with `fillPath`
(`src/common/utils/path-template.ts`). The defaults are the paths the upstreams serve today,
so a renamed path is corrected in `production.env` and a deploy, with no new image. A new
endpoint gets a variable declared with `pathTemplate(default, placeholders)` in
`env.schema.ts`, never a string literal in an API class. Validation refuses a path that
drops a placeholder, names one the service does not fill, or is more than a path. Only the
address is configurable: a change in what an endpoint returns still needs its schema changed.

**Two answers are cached in memory**, in `PvpApi`, for `BLIZZARD_REFERENCE_CACHE_TTL_MS`
(half a day): a season's bracket list, and the record of a season whose end date has
passed. Both are asked for by every sweep and archive pass and change with a patch, not
within a day. A hit makes no request, so it costs nothing against the quota. An empty
bracket list is never kept. Two things are deliberately **not** cached, and must stay so:
the season index, which is how a rollover is noticed, and the record of a running season,
which is where its end date appears. The cache is per process and empty after a restart.

**Quota: 100 requests/second, 36,000/hour.** Everything else follows from that. The hour is
governed by the shared budget (§4.0); the second by each job's own `RateLimiter`.

Retries get two budgets as well. A sweep is ~332 ladder fetches whatever the population,
so retrying one three times costs little and saves a bracket. Enrichment is one request per
character per half, so the same retry limit would multiply a far larger number.
Profile-namespace calls therefore use `PROFILE_RETRY_LIMIT` (1) rather than
`BLIZZARD_RETRY_LIMIT` (3); only the limit differs, so the same statuses are retryable
either way. Because retries are charged to the budget like any other attempt, a
retry-heavy run simply leaves less for the next one — it can no longer push the hour over.

Namespaces are derived per endpoint (`namespaceFor('profile', 'eu')` → `profile-eu`), not
configured. Character names must be lowercased and percent-encoded (`Zëph`).

### Failures the client classifies

| Condition            | Raised as                    | Seen by callers as         |
| -------------------- | ---------------------------- | -------------------------- |
| non-2xx              | `BlizzardApiError`           | the status; 404 is routine |
| empty 2xx body       | `BlizzardEmptyResponseError` | transient; no HTTP status  |
| unparseable 2xx body | the underlying parse error   | transient at this layer    |
| schema mismatch      | `ZodError`, at the API layer | **permanent** — see §4.2   |

The empty-body case is the one worth knowing about. `got` resolves an empty body to `''`
instead of raising a parse error, so without an explicit check it flows on and only fails at
the zod boundary — indistinguishable there from Blizzard shaping a payload wrongly, and
therefore classified as permanent. It is caught in `BlizzardHttpService`, which is the last
place that still knows the response was a 200 carrying nothing, and it counts against
Blizzard's observed health rather than for it: a gateway shedding load answers exactly this
way, and recording it as a success is how readiness reports green through an outage.

### 6.1 Raider.io API surface

All calls go through `RaiderIoHttpService`: one shared got instance, the access key injected
per request, retries on 408/429/5xx, per-second pacing and per-attempt budget accounting.
Non-2xx becomes `RaiderIoApiError` with `statusCode`, `isNotFound` and `isBadRequest`.

| Endpoint                                                          | Used by                                                                                         |
| ----------------------------------------------------------------- | ----------------------------------------------------------------------------------------------- |
| `/api/v1/mythic-plus/runs?season&region&dungeon&page`             | the M+ pass — 1,001 pages per dungeon board (`dungeon=<slug>`); the archive reads `dungeon=all` |
| `/api/v1/mythic-plus/static-data?expansion_id`                    | the current season; the whole catalogue, one call per expansion                                 |
| `/api/v1/mythic-plus/runs?…&region=<region>` (archive)            | the archive — 100 pages a region, a finished season                                             |
| `/api/v1/mythic-plus/season-cutoffs?season&region`                | title + percentile cutoffs, one per season and region (§5.10)                                   |
| `/api/v1/raiding/static-data?expansion_id`                        | the raid catalogue, one expansion at a time; 400 past the last (§5.11)                          |
| `/api/v1/raiding/raid-rankings?raid&difficulty&region&limit&page` | a raid's ranked guilds on one board, 20 a page (§5.12)                                          |
| `/api/v1/raiding/boss-rankings?raid&boss&difficulty&region`       | a boss's first fifty killers on one board, one request (§5.14)                                  |

**The access key travels as a query parameter**, which Raider.io requires and which means it
lands inside every url — including the ones got bakes into its own error messages. It is
therefore added in `beforeRequest`, exactly where the bearer token is added for Blizzard, so
no url this class builds, logs or reports contains it; `DependencyHealth` redacts it as a
second line of defence for messages the client did not build. **An integration case asserts
the key appears nowhere in `/health/ready`.**

**The token bucket lives in the HTTP client, not in the job.** `RAIDERIO_MINUTE_LIMIT` is a
per-minute ceiling, so pacing has to hold across every call site sharing the budget, not just
the one loop that happens to be the biggest spender — the mistake §4.0 records, one layer
down. It is acquired before the request, never inside the hook: the hook runs again for each
retry and sleeping in it would hold got's own backoff open on top of the wait already taken.

#### Failures the client classifies

| Condition       | Raised as                    | Seen by callers as                              |
| --------------- | ---------------------------- | ----------------------------------------------- |
| **400**         | `RaiderIoApiError`           | **end of the data** — not retried, not an error |
| 404             | `RaiderIoApiError`           | routine (unknown season/region)                 |
| other non-2xx   | `RaiderIoApiError`           | the status                                      |
| empty 2xx body  | `RaiderIoEmptyResponseError` | transient; no HTTP status                       |
| schema mismatch | `ZodError`, at the API layer | a failed page; the region is not pruned         |

The `400` row is the one that is specific to this upstream: the runs endpoint answers `400`
rather than an empty page once `page` passes 1000, so retrying it would be three wasted
requests for a reply that cannot change — which is why 400 is **absent** from the retryable
statuses while 408/429/5xx are present.

The empty-body case exists for the same reason as Blizzard's (§6): `got` resolves an empty
body to `''` instead of raising, so without an explicit check it would only fail at the zod
boundary, indistinguishable there from payload drift. It matters more here, not less —
Raider.io sits behind Cloudflare, which is exactly the kind of front that answers
200-with-nothing while shedding load.

---

## 7. HTTP endpoints

### `GET /health` — liveness

Process-local only: no database command, no upstream call. It answers under any dependency
outage and cannot time out behind one, so a slow dependency can never get a healthy process
killed. **Always 200 while the process is up.**

```json
{
  "status": "ok",
  "uptimeSeconds": 20,
  "sweepRunning": false,
  "seasons": { "us": { "id": 42, "name": "…", "startsAt": "…", "endsAt": null } },
  "jobs": {
    "sweepRunning": false,
    "enrichmentRunning": false,
    "warmedUp": true,
    "lastSweep": { "finishedAt": "…", "brackets": 332, "failed": 0, "removedCharacters": 41 }
  }
}
```

### `GET /health/ready` — readiness

Pings Mongo (cached ~3s) and reports what real traffic has already observed of Blizzard,
**per region**. This is what an orchestrator should poll.

| Condition                               | `status`   | HTTP    |
| --------------------------------------- | ---------- | ------- |
| everything healthy                      | `ok`       | **200** |
| Blizzard failing (any/all regions)      | `degraded` | **200** |
| **Raider.io failing (any/all regions)** | `degraded` | **200** |
| raid-ranking endpoint failing           | unchanged  | **200** |
| no sweep for 2× `INGEST_INTERVAL_MS`    | `degraded` | **200** |
| enrichment infeasible or behind         | `degraded` | **200** |
| **M+ infeasible, failing or cut short** | `degraded` | **200** |
| Mongo unreachable                       | `down`     | **503** |

Mongo is a **hard** dependency; Blizzard and Raider.io are both **soft** ones. Without Mongo the service can
do nothing, so readiness fails and traffic should be withdrawn. Without Blizzard it still
holds every row already ingested, so only ingestion is degraded — failing readiness there
would have an orchestrator restart-loop the service through an incident it cannot fix.
**Do not "fix" the Blizzard case into a 503.**

Readiness also carries `quota` — the rolling-hour spend per job, current allowances and
shares — `enrichment`, the outlook from the last run plus any `problems` in plain words, and
their Raider.io counterparts `raiderIoQuota` and `mplus`. All four are read from memory, so
none adds I/O to a probe.

`mplus.problems` separates two distinct failures, deliberately not folded together:
`feasible: false` is arithmetic — a full pass cannot finish inside its own interval, so the
configured cadence is a fiction and no amount of waiting fixes it — while `pagesFailed` and
`stoppedEarly` describe a pass that did not complete. Neither fails readiness: the runs
already stored still serve. `MplusOutlook` is the Raider.io counterpart to
`EnrichmentOutlook`, published by the job on each pass.

Two further rules this endpoint must keep:

- **Never probe Blizzard.** State is recorded passively by `BlizzardHttpService` on real
  calls. The endpoint is unauthenticated, so an active probe per hit would be free
  amplification into a metered third-party API.
- **Never leak a credential.** The Mongo host is reported, never the URI, and every
  reported string passes through `redactSecrets` — driver connection errors routinely echo
  the whole connection string.

### `GET /health/seasons`

Per-region season detail plus the read-only season-transition `plan()`, and under `mplus`
the same pair for Mythic+: what was last observed per region and the M+ transition `plan()`
(current season per region, `candidates`, `blockedByArchive`). Kept off the readiness path
because both read the database. Liveness (`GET /health`) carries `mplusSeasons` from memory.

### `POST /admin/*` — dev-only job triggers

`sweep`, `enrich`, `snapshot`, `archive`, `archive-rewards`, `mplus`, `mplus-season`,
`mplus-season-transition`, `mplus-archive`, `mplus-catalogue`, `raid-catalogue`,
`raid-rankings`, `raid-rewards`, `gear`, `news`, `season-refresh`, `season-transition`. Each drives
exactly **one** cycle and returns that cycle's own result object. Every route **404s when
`NODE_ENV=production`**.

They exist because the alternative — shrinking the intervals through configuration — makes
every job race every other one, so a runtime rehearsal stops being a controlled
observation.

`mplus-archive` runs one archive tick directly, so it runs whatever else is active — a
rehearsal is the point — though it still yields between batches if a higher-priority job
starts. `mplus-catalogue` re-reads the catalogue ignoring its TTL. `mplus-season` does that
and then observes the season per region, announcing an end or rollover exactly as the
scheduled check would. `mplus-season-transition` plans and runs the M+ transition, honouring
its dry-run flag.

Liveness also carries `jobs.archiveRunning`, `jobs.mplusArchiveRunning` and
`jobs.mplusArchive` — the archive's last tick (seasons attempted, still pending, why it
stopped) from memory. It is **reported, never judged**: a season still owed is history that
has already waited years, and no state of the archive makes the service less able to serve,
so it cannot degrade readiness.

### `POST /characters/sync`

Push a whole character record so a search API can keep all three collections consistent
without waiting for the next sweep.

```http
{ "seasonId": 42, "region": "us", "characterId": 195802602,
  "characterName": "Goküü", "realmId": 61, "realmSlug": "emerald-dream",
  "faction": "HORDE",
  "brackets": { "3v3": { "rating": 2093, "played": 10, "won": 5, "lost": 5 } },
  "profile": { … } }
→ 200 { "brackets": 1, "ignoredBrackets": [], "ratingRows": { … } }
```

| Response | Meaning                                                                 |
| -------- | ----------------------------------------------------------------------- |
| 200      | Written                                                                 |
| 400      | Invalid payload (every offending field listed), or no storable brackets |
| 404      | No such character — **the endpoint never creates one**                  |
| 409      | A sweep is running; retry when it finishes (~35s)                       |

Semantics that will bite a caller:

- **`brackets` is authoritative for every bracket at once.** A bracket absent from the
  payload means "the character left that ladder" and its rating row is deleted. Sending a
  subset deletes the rest. Send the whole document.
- **`profile` is merged field by field.** Absent leaves the stored value; explicit `null`
  clears it. Only the halves supplied get their enrichment timestamp stamped.
- **`rank` is not accepted** in a bracket. A rank is a position on the ladder, which only the
  ladder knows — Blizzard's character data has none — so only the sweep writes it. A ladder the
  character already has keeps the rank the last sweep recorded; one the sync adds is stored with
  `rank: null` until the next sweep ranks it. A `rank` sent anyway is stripped like any unknown
  key.
- `ratings` is **not accepted** — it is recomputed from `brackets`, which is the only way
  the mirror cannot drift. Unknown keys are stripped, so a document read from Mongo can be
  posted back unchanged.
- The 409 is a check, not a lock. A sweep starting microseconds later would overwrite the
  push with fresher data — the harmless direction.

**No authentication.** It mutates data and is open on the configured port. Put a shared
secret or network policy in front of it before it runs anywhere but localhost.

### `POST /mplus/characters/sync`

The Mythic+ counterpart, for the same reason: a search API keeping `mplus_characters`
current without waiting for the next pass.

```http
{ "season": "season-mn-2", "region": "us",
  "realmSlug": "area-52", "characterName": "Skollcat",
  "dungeonRuns": [ { "dungeon": { "id": 9527, "name": "…", "slug": "…", "shortName": "TOS" },
                     "keystoneRunId": 11626563, "mythicLevel": 22, "score": 515.3,
                     "clearTimeMs": 1906389, "timeRemainingMs": 14610, "numChests": 1,
                     "completedAt": "2026-09-13T08:00:10.000Z", "specId": 62, "role": "dps" } ],
  "profile": { "specId": 63, "specName": "Fire" } }
→ 200 { "key": "us/area-52/skollcat", "dungeonRuns": 1, "addedDungeons": 1,
        "mythicScore": 4227.6, "dungeonsCovered": 8, "isFullyCovered": true }
```

| Response | Meaning                                                                                                 |
| -------- | ------------------------------------------------------------------------------------------------------- |
| 200      | Merged; the body reports what the merge settled on                                                      |
| 400      | Invalid payload (every offending field listed), or a run for a dungeon the season does not list (named) |
| 404      | No such character — **the endpoint never creates one**                                                  |
| 409      | A Mythic+ pass is running; retry when it finishes                                                       |

It follows the PvP endpoint's three rules — never creates a character, refuses to interleave
with the job that owns the same documents, recomputes every derived field — and differs in
exactly one, which a caller has to know:

- **`dungeonRuns` is merged, not authoritative.** On the PvP side an omitted bracket means
  "left that ladder" and its rating row is deleted. Here omission means "nothing new to
  say": the stored entry is kept. That is not a convenience, it is §5.6 — monotonicity is a
  property of the data rather than of one code path, so there is no payload that lowers a
  score. A worse run for a dungeon already held is accepted and changes nothing; a better
  one replaces it. **An empty `dungeonRuns` is therefore a valid profile-only update**,
  where the PvP endpoint rejects an empty `brackets` outright.
- `profile` is merged field by field — absent leaves the stored value, explicit `null`
  clears it — as on the PvP side.
- `mythicScore`, `dungeonsCovered` and `key` are **not accepted**; they are derived from
  `dungeonRuns` and the identity fields, which is the only way they cannot drift. Unknown
  keys are stripped, so a document read from Mongo can be posted back unchanged.
- **Keys are normalised**: the realm slug is lowercased and the name NFC-normalised before
  it is lowercased, at every key-building site (the fold, `rosterKeys`, sync), so `Area-52`
  and a name sent decomposed find the same character. The stored `characterName` is NFC.
- **Every pushed dungeon must be one the season lists** (`mplus_seasons.dungeonIds`); a push
  naming another is refused whole, so `dungeonsCovered` cannot exceed the season's count.
- The 409 is a real interlock rather than a courtesy: the pass's own write is a
  read-merge-write, so a push landing between its two halves would lose whichever arrived
  first.

> **To lower a score there is no endpoint.** Delete the character and let the next pass
> rebuild it from the board. That is deliberate — see §5.6.

**No authentication**, exactly as above.

### `POST /hidden`

Hides or shows a player or a guild, for the backend to leave off its boards (§5.15).

```http
{ "kind": "character", "region": "eu", "realmSlug": "tarren-mill", "name": "Grøäx", "hidden": true }
→ 200 { "kind": "character", "region": "eu", "realmSlug": "tarren-mill", "name": "Grøäx",
        "hidden": true, "updated": { "characters": 2, "mplusCharacters": 1 } }

{ "kind": "guild", "guildId": 1047044, "hidden": true }
→ 200 { "kind": "guild", "guildId": 1047044, "hidden": true, "updated": { "guilds": 1 } }
```

| Response | Meaning                                                                            |
| -------- | ---------------------------------------------------------------------------------- |
| 200      | Recorded; `updated` counts the stored documents it reached (one per season)        |
| 400      | Invalid payload: unknown `kind`, a missing field, a region not in `us eu kr tw cn` |

- **A player is hidden in PvP and Mythic+ at once**, in every season, and stays hidden in
  documents created later. The name matches whatever its case or Unicode composition.
- **Never a 404.** A player or guild not stored yet is recorded all the same, and comes in
  hidden when a ladder or board first lists them; `updated` then reads 0.
- **Idempotent**, and not blocked by a running job, unlike the sync endpoints.
- `hidden: false` shows them again and removes the entry.

**No authentication**, exactly as above.

### `POST /accounts/characters`

Replaces the characters linked to one player account (§5.19). Soulseeker sends every
character of the Battle.net account after a login, at most once per account per 10 minutes.

```http
{ "accountId": "q7Xk2mP9vR4sT1wY8zB3cD",
  "characters": [
    { "region": "eu", "realmSlug": "tarren-mill", "name": "Somename", "characterId": 210000001 },
    { "region": "us", "realmSlug": "illidan", "name": "Othername", "characterId": 98000002 } ] }
→ 200 { "accountId": "q7Xk2mP9vR4sT1wY8zB3cD", "characters": 2,
        "linked": { "characters": 5, "mplusCharacters": 3 },
        "unlinked": { "characters": 0, "mplusCharacters": 0 } }
```

| Response | Meaning                                                                                  |
| -------- | ---------------------------------------------------------------------------------------- |
| 200      | Recorded; `linked` and `unlinked` count the stored documents reached, every season       |
| 400      | Invalid payload: an `accountId` that is not 22 `[A-Za-z0-9_-]`, a region not in `us eu kr tw`, an empty name or realm, a non-positive id, more than 1000 characters |

- The schema is Soulseeker's `account-characters.dto.ts`, copied: a 400 means they drifted.
- **Never a 404**; an empty list is valid and unlinks the whole account.
- **Idempotent**, and not blocked by a running job.

**No authentication**, exactly as above.

### `POST /lfg/listings`, `PUT /lfg/listings/:id`, `DELETE /lfg/listings/:id`

Soulseeker's Looking for group listings (§5.20). One attempt each: Soulseeker does not
retry, and shows any failure as "try again".

```http
POST /lfg/listings          { "listing": { "id": "Xq3k9PzA0bLm", "type": "pvp", … } }
→ 200 { "listing": { "id": "Xq3k9PzA0bLm", "version": 1, …as sent, ISO times… } }

PUT /lfg/listings/Xq3k9PzA0bLm   { "version": 1, "listing": { …the whole listing as it should now be… } }
→ 200 { "listing": { …, "version": 2 } }
→ 412 { "message": "The listing has changed", "version": 2 }

DELETE /lfg/listings/Xq3k9PzA0bLm
→ 200 { "deleted": true }
```

| Status | `POST` | `PUT` | `DELETE` |
| ------ | ------ | ----- | -------- |
| 200 | stored at version 1 | replaced, at version + 1 | removed |
| 400 | invalid body, or `expiresAt` not in the future | as `POST`, or `listing.id` differs from the path, or `type`, `region`, `createdAt` or `owner.accountId` changed | – |
| 404 | – | no live listing (none, or `expiresAt` passed) | no live listing |
| 409 | id already taken | – | – |
| 412 | – | the stored version is no longer the one sent | – |

- **The schema is Soulseeker's `lfg-listing.dto.ts`, copied** into `src/lfg/dto/`. A body
  that fails it, an id mismatch or a changed fixed field is logged at `error` (the two have
  drifted); an end already past at `warn`.
- **`PUT` is one atomic `replaceOne`** filtered on `_id`, the version sent and
  `expiresAt > now`, never a read-compare-write. When it matches nothing the listing is
  looked up again: still live is 412 with its version (Soulseeker re-reads and retries, up
  to 5 times), gone is 404. Two replaces at one version: exactly one wins.
- `expiresAt` may move later or earlier on a `PUT`; the TTL and index entries follow the
  document.

**No authentication**, exactly as above.

---

## 8. Configuration

Every variable is validated by zod at boot; anything missing or malformed fails fast.

| Variable                                  | Default                                                             | Notes                                                                                  |
| ----------------------------------------- | ------------------------------------------------------------------- | -------------------------------------------------------------------------------------- |
| `BLIZZARD_CLIENT_ID` / `_SECRET`          | —                                                                   | **Required**                                                                           |
| `BLIZZARD_REGION`                         | `us`                                                                | OAuth host region only (`us,eu,kr,tw,cn`)                                              |
| `BLIZZARD_REGIONS`                        | `us,eu,kr,tw`                                                       | Ladders to ingest — distinct from the above                                            |
| `BLIZZARD_LOCALE`                         | `en_US`                                                             |                                                                                        |
| `BLIZZARD_REFERENCE_CACHE_TTL_MS`         | `43200000`                                                          | In-memory reuse of bracket lists and finished season records (§6); 0 = off             |
| `BLIZZARD_API_HOST_TEMPLATE`              | `https://{region}.api.blizzard.com`                                 | Must contain `{region}`; also the L3 test seam                                         |
| `BLIZZARD_PATH_PVP_SEASON_INDEX`          | `data/wow/pvp-season/index`                                         | Endpoint paths under the host: see §6                                                  |
| `BLIZZARD_PATH_PVP_SEASON`                | `data/wow/pvp-season/{seasonId}`                                    |                                                                                        |
| `BLIZZARD_PATH_PVP_LEADERBOARD_INDEX`     | `data/wow/pvp-season/{seasonId}/pvp-leaderboard/index`              |                                                                                        |
| `BLIZZARD_PATH_PVP_LEADERBOARD`           | `data/wow/pvp-season/{seasonId}/pvp-leaderboard/{bracket}`          |                                                                                        |
| `BLIZZARD_PATH_PVP_REWARD_INDEX`          | `data/wow/pvp-season/{seasonId}/pvp-reward/index`                   |                                                                                        |
| `BLIZZARD_PATH_ACHIEVEMENT_INDEX`         | `data/wow/achievement/index`                                        | Static; titles and mounts (§5.10.1)                                                    |
| `BLIZZARD_PATH_ACHIEVEMENT`               | `data/wow/achievement/{achievementId}`                              | Static                                                                                 |
| `BLIZZARD_PATH_ACHIEVEMENT_CATEGORY`      | `data/wow/achievement-category/{categoryId}`                        | Static                                                                                 |
| `BLIZZARD_PATH_MOUNT_INDEX`               | `data/wow/mount/index`                                              | Static                                                                                 |
| `BLIZZARD_PATH_MOUNT`                     | `data/wow/mount/{mountId}`                                          | Static; the mount's model                                                              |
| `BLIZZARD_PATH_CREATURE_DISPLAY_MEDIA`    | `data/wow/media/creature-display/{creatureDisplayId}`               | Static; the model's rendered image                                                     |
| `BLIZZARD_PATH_ITEM_SEARCH`               | `data/wow/search/item`                                              | Static; the ensembles and arsenals, by id range (§5.17)                                |
| `BLIZZARD_PATH_ITEM`                      | `data/wow/item/{itemId}`                                            | Static; a Gladiator set's classes, description and Use text                            |
| `BLIZZARD_PATH_JOURNAL_EXPANSION_INDEX`   | `data/wow/journal-expansion/index`                                  | Static; the Adventure Guide's expansions                                              |
| `BLIZZARD_PATH_JOURNAL_EXPANSION`         | `data/wow/journal-expansion/{expansionId}`                          | Static; an expansion's raids                                                          |
| `BLIZZARD_PATH_JOURNAL_INSTANCE`          | `data/wow/journal-instance/{instanceId}`                            | Static; a raid's bosses                                                               |
| `BLIZZARD_PATH_JOURNAL_ENCOUNTER`         | `data/wow/journal-encounter/{encounterId}`                          | Static; a boss's loot, for its mounts                                                 |
| `BLIZZARD_PATH_PLAYABLE_SPECIALIZATION`   | `data/wow/playable-specialization/{specId}`                         |                                                                                        |
| `BLIZZARD_PATH_CHARACTER_PROFILE`         | `profile/wow/character/{realmSlug}/{characterName}`                 |                                                                                        |
| `BLIZZARD_PATH_CHARACTER_SPECIALIZATIONS` | `profile/wow/character/{realmSlug}/{characterName}/specializations` |                                                                                        |
| `BLIZZARD_REQUEST_TIMEOUT_MS`             | `30000`                                                             |                                                                                        |
| `BLIZZARD_RETRY_LIMIT`                    | `3`                                                                 | Ladder and season endpoints                                                            |
| `PROFILE_RETRY_LIMIT`                     | `1`                                                                 | Per-character endpoints; lower on purpose                                              |
| `BLIZZARD_CONCURRENCY`                    | `8`                                                                 | Parallel bracket fetches per sweep                                                     |
| `MONGODB_URI`                             | —                                                                   | **Required**                                                                           |
| `MONGODB_DB`                              | `rankwarden`                                                        |                                                                                        |
| `DB_SCHEMA_MODE`                          | `ensure`                                                            | `ensure` builds the structure at startup; `verify` checks it and refuses to start (§5) |
| `MONGODB_SOCKET_TIMEOUT_MS`               | `300000`                                                            | Longest wait on one socket read; the driver's default is none                          |
| `INGEST_INTERVAL_MS`                      | `3600000`                                                           |                                                                                        |
| `INGEST_RUN_ON_STARTUP`                   | `true`                                                              |                                                                                        |
| `PROFILE_ENRICHMENT_ENABLED`              | `true`                                                              | `false` releases the archive warm-up gate                                              |
| `PROFILE_INTERVAL_MS`                     | `300000`                                                            |                                                                                        |
| `PROFILE_BATCH_SIZE`                      | `2000`                                                              | Per-run ceiling; the batch itself is computed                                          |
| `PROFILE_SUMMARY_TTL_MS`                  | `604800000`                                                         | 7 days                                                                                 |
| `PROFILE_SPECS_TTL_MS`                    | `86400000`                                                          | 1 day                                                                                  |
| `PROFILE_CONCURRENCY`                     | `8`                                                                 |                                                                                        |
| `PROFILE_RETRY_BACKOFF_MS`                | `900000`                                                            | Wait after a transient enrichment failure                                              |
| `PROFILE_REQUESTS_PER_SECOND`             | `20`                                                                | Token bucket                                                                           |
| `SEASON_REFRESH_ENABLED`                  | `true`                                                              | Off switch for the daily season re-check                                               |
| `SEASON_REFRESH_INTERVAL_MS`              | `86400000`                                                          |                                                                                        |
| `SEASON_REWARDS_ENABLED`                  | `true`                                                              | Re-read the current season's cutoffs after every sweep (§4.7.1), and place new Vicious mounts (§5.10.2) |
| `SEASON_TRANSITION_ENABLED`               | `true`                                                              | Retiring finished seasons                                                              |
| `SEASON_TRANSITION_CHECK_INTERVAL_MS`     | `3600000`                                                           | A rollover also ticks immediately                                                      |
| `SEASON_PURGE_REQUIRE_ARCHIVE`            | `true`                                                              | Only purge what the archive holds in full                                              |
| `SEASON_PURGE_DRY_RUN`                    | `true`                                                              | Log the plan, delete nothing; set `false` to arm                                       |
| `REPRESENTATION_ENABLED`                  | `true`                                                              |                                                                                        |
| `REPRESENTATION_CHECK_INTERVAL_MS`        | `3600000`                                                           |                                                                                        |
| `ARCHIVE_ENABLED`                         | `true`                                                              |                                                                                        |
| `ARCHIVE_CHECK_INTERVAL_MS`               | `3600000`                                                           |                                                                                        |
| `ARCHIVE_WAIT_FOR_IDLE_MS`                | `1200000`                                                           | An archive tick's wait for the jobs above it (PvP and M+); 0 = skip                    |
| `ARCHIVE_SEASON_PAUSE_MS`                 | `5000`                                                              | Breather between seasons                                                               |
| `ARCHIVE_CONCURRENCY`                     | `4`                                                                 |                                                                                        |
| `ARCHIVE_REQUESTS_PER_SECOND`             | `10`                                                                |                                                                                        |
| `ARCHIVE_MIN_SEASON` / `_MAX_SEASON`      | `0` / `0`                                                           | 0 = unbounded; the real size lever                                                     |
| `ARCHIVE_MAX_ENTRIES_PER_BRACKET`         | `5000`                                                              | Top N by rating; saves only ~1%                                                        |
| `NODE_ENV` / `PORT` / `LOG_LEVEL`         | `development` / `3000` / `log`                                      |                                                                                        |
| `QUOTA_HOURLY_LIMIT`                      | `36000`                                                             | Blizzard's cap on the whole client                                                     |
| `QUOTA_UTILISATION`                       | `0.9`                                                               | Fraction ever planned against                                                          |
| `QUOTA_ENRICHMENT_HEADROOM`               | `3`                                                                 | Enrichment plans at most cap / this                                                    |
| `QUOTA_SWEEP_RESERVE`                     | `1000`                                                              | Held back for the sweep each hour                                                      |
| `RAIDER_IO_API_KEY`                       | —                                                                   | **Required when `MPLUS_ENABLED=true`**                                                 |
| `RAIDERIO_API_BASE_URL`                   | `https://raider.io/api/v1`                                          | Also the test seam for the second upstream                                             |
| `RAIDERIO_PATH_MPLUS_RUNS`                | `mythic-plus/runs`                                                  | Endpoint paths under the base url; no placeholders                                     |
| `RAIDERIO_PATH_MPLUS_SEASON_CUTOFFS`      | `mythic-plus/season-cutoffs`                                        |                                                                                        |
| `RAIDERIO_PATH_MPLUS_STATIC_DATA`         | `mythic-plus/static-data`                                           |                                                                                        |
| `RAIDERIO_PATH_RAID_STATIC_DATA`          | `raiding/static-data`                                               |                                                                                        |
| `RAIDERIO_PATH_RAID_RANKINGS`             | `raiding/raid-rankings`                                             |                                                                                        |
| `RAIDERIO_REGIONS`                        | `us,eu,kr,tw,cn`                                                    | Includes `cn`; `world` is rejected                                                     |
| `RAIDERIO_REQUEST_TIMEOUT_MS`             | `30000`                                                             | Also caps `Retry-After`                                                                |
| `RAIDERIO_RETRY_LIMIT`                    | `2`                                                                 | 408/429/5xx only — never 400                                                           |
| `RAIDERIO_CONCURRENCY`                    | `12`                                                                | Pages in flight; ~0.65s a page measured                                                |
| `RAIDERIO_PAGE_BATCH`                     | `50`                                                                | Memory bound, and how often budget/priority are re-checked                             |
| `RAIDERIO_MAX_PAGES`                      | `1001`                                                              | The whole leaderboard; the `mythicScore` lever                                         |
| `RAIDERIO_RUNS_PER_PAGE`                  | `20`                                                                | What the runs endpoint serves a page; change only with it                              |
| `RAIDERIO_MAX_RUNS_PAGE`                  | `1000`                                                              | Highest page it accepts; bounds the two page counts                                    |
| `RAIDERIO_MINUTE_LIMIT`                   | `1000`                                                              | Raider.io's cap on the whole client                                                    |
| `RAIDERIO_UTILISATION`                    | `0.9`                                                               | Fraction ever planned against                                                          |
| `RAIDERIO_REQUESTS_PER_SECOND`            | `14`                                                                | Token bucket; must fit inside the minute                                               |
| `MPLUS_ENABLED`                           | **`false`**                                                         | Opt-in — it needs a credential older deploys lack                                      |
| `MPLUS_INTERVAL_MS`                       | `21600000`                                                          | 6h; ~40,040 requests a pass at five regions, eight dungeons                            |
| `MPLUS_REWARDS_PVP_START_TOLERANCE_MS`    | `2592000000`                                                        | 30 days; furthest a PvP season may start from the Mythic+ one it labels (§5.10.1)      |
| `RAIDERIO_ARCHIVE_SHARE`                  | `0.5`                                                               | Most of each minute the archive may spend (§4.0.1)                                     |
| `RAIDERIO_BUDGET_WAIT_MS`                 | `60000`                                                             | Wait for a spent minute before giving up; 0 = stop at once                             |
| `MPLUS_YIELD_WAIT_MS`                     | `600000`                                                            | A pass's longest pause for live PvP ingestion; 0 = stop at once                        |
| `MPLUS_ARCHIVE_ENABLED`                   | **`false`**                                                         | Opt-in — needs `RAIDER_IO_API_KEY`                                                     |
| `MPLUS_ARCHIVE_CHECK_INTERVAL_MS`         | `3600000`                                                           | Cheap once history is in                                                               |
| `MPLUS_ARCHIVE_PAGES`                     | `100`                                                               | Pages per region per season: 2,000 runs a region                                       |
| `MPLUS_CATALOGUE_FIRST_EXPANSION`         | `6`                                                                 | Legion; the walk continues until an empty expansion                                    |
| `MPLUS_CATALOGUE_TTL_MS`                  | `86400000`                                                          | How a new or finished season is noticed (§5.8)                                         |
| `RAID_CATALOGUE_ENABLED`                  | `false`                                                             | Keep `raids` loaded (§5.11); needs `RAIDER_IO_API_KEY`                                 |
| `RAID_CATALOGUE_FIRST_EXPANSION`          | `6`                                                                 | Legion; the walk continues until an unsupported expansion                              |
| `RAID_CATALOGUE_TTL_MS`                   | `86400000`                                                          | How a new raid or a real end date is noticed                                           |
| `RAID_CATALOGUE_CHECK_INTERVAL_MS`        | `3600000`                                                           | How often its age is checked; free inside the TTL                                      |
| `RAID_RANKINGS_ENABLED`                   | `false`                                                             | Keep `raids.guilds` and `guilds` (§5.12); needs the catalogue                          |
| `RAID_RANKINGS_REGIONS`                   | `world,us,eu,kr,tw`                                                 | Boards read per raid; `cn` is accepted                                                 |
| `RAID_RANKINGS_DIFFICULTIES`              | `mythic,heroic,normal`                                              | Difficulties read per board, in this order                                             |
| `RAID_RANKINGS_CONCURRENCY`               | `5`                                                                 | Boards read at once (1-20); a board's pages stay in order                              |
| `RAID_RANKINGS_INTERVAL_MS`               | `3600000`                                                           | How often open raids' boards are re-read                                               |
| `RAID_RANKINGS_REQUEST_TIMEOUT_MS`        | `75000`                                                             | Per ranking request; upstream's gateway gives up at 60s                                |
| `RAID_RANKINGS_TOP`                       | `100`                                                               | Guilds kept per board                                                                  |
| `RAID_RANKINGS_PAGE_SIZE`                 | `20`                                                                | Guilds per ranking request (max 200); keep small (§9.17)                               |
| `BOSS_RANKINGS_ENABLED`                   | `false`                                                             | A board per boss too, in `bosses` (§5.14); needs the rankings                          |
| `RAIDERIO_PATH_BOSS_RANKINGS`             | `raiding/boss-rankings`                                             | Path of the boss-ranking endpoint                                                      |
| `NEWS_ENABLED`                            | `false`                                                             | Keep `forum_posts` (§5.16); production sets `true`                                     |
| `NEWS_FORUM_URL`                          | the us Blue Tracker feed                                            | A Discourse group `posts.json`                                                         |
| `NEWS_PAGES`                              | `25`                                                                | Pages read per run (1-100); keeps 20 posts each                                        |
| `NEWS_INTERVAL_MS`                        | `10800000`                                                          | Every 3 hours; the first run after both warm-ups                                       |
| `NEWS_WAIT_FOR_IDLE_MS`                   | `3600000`                                                           | Wait for every other job to be idle; below the interval                                |
| `NEWS_REQUEST_DELAY_MS`                   | `1000`                                                              | Pause between pages; the forum rate-limits                                             |
| `NEWS_REQUEST_TIMEOUT_MS`                 | `15000`                                                             | Per page                                                                               |
| `GEAR_ENABLED`                            | `false`                                                             | Keep the PvP Gladiator sets in `gear` (§5.17); production sets `true`                  |
| `GEAR_INTERVAL_MS`                        | `86400000`                                                          | How often the item search is walked: about 3 requests, plus 1 per new set             |
| `RAID_REWARDS_ENABLED`                    | `false`                                                             | Keep each raid's rewards in `raids.rewards` (§5.18); production sets `true`            |
| `RAID_REWARDS_INTERVAL_MS`                | `86400000`                                                          | How often the running raids are read again; the first run reads all (~1,000 requests) |
| `MPLUS_SEASON_REFRESH_ENABLED`            | `true`                                                              | Catalogue at boot + hourly season check; idle without M+                               |
| `MPLUS_SEASON_CHECK_INTERVAL_MS`          | `3600000`                                                           | No request unless the catalogue is due                                                 |
| `MPLUS_TRANSITION_ENABLED`                | `true`                                                              | Retire superseded M+ seasons (§4.6.2)                                                  |
| `MPLUS_TRANSITION_CHECK_INTERVAL_MS`      | `3600000`                                                           | A rollover also ticks, after any running pass                                          |
| `MPLUS_PURGE_REQUIRE_ARCHIVE`             | `true`                                                              | Only once the M+ archive holds the season                                              |
| `MPLUS_PURGE_DRY_RUN`                     | **`false`**                                                         | Unlike the PvP flag — see §4.6.2                                                       |

---

## 9. Domain rules and traps

These cost real debugging. Violating them produces data that looks plausible and is wrong.

### 9.1 `shuffle-overall` and `blitz-overall` are excluded

Solo Shuffle and Blitz are rated **per specialisation**. The aggregate board does not track
a character's best spec: one character ranks 1st in `shuffle-mage-fire` at 2688 while their
overall reads 2454 — their _frost_ rating. Measured, **748 of 11,105** characters had a spec
rating higher than their overall, by up to 2006 points.

They are in `EXCLUDED_BRACKETS`, skipped at `buildJobs`, rejected by `ratingFamilyOf`,
rejected by the sync endpoint, and purged from existing documents at startup.

**Consequence:** there is no single "shuffle rating" per character. A UI must pick — best
spec, or the one matching `profile.spec`.

### 9.2 Hero talents must correlate with the ladder's spec

`profile.heroTalentTree` is the **active spec's** tree. Using it for a character on another
spec's ladder produces combinations the game forbids — a Fury warrior's Mountain Thane
credited to the Arms ladder.

Always read the tree from `profile.talentLoadouts`, matching the ladder's spec. Measured,
**5 of 6** characters ranked on a non-active spec's ladder were mis-attributed the other way.

The same applies to talent codes: every spec has its own `is_active` loadout, so a flat scan
of the payload mixes builds.

And to PvP talents. Blizzard sends them per spec (`specializations[].pvp_talent_slots`, a
sibling of the loadouts), and they are stored on that spec's `talentLoadouts` entry as
`pvpTalents`: slot, PvP talent id and name, and the spell id. They are kept in slot order, with
empty slots left out and the tooltip text dropped, since that text is static game data.

- **The PvP talent id differs by spec for the same talent.** Smoke Bomb is `1209` for
  Subtlety, `3480` for Assassination and `3483` for Outlaw, but always spell `212182`. Group a
  talent across specs by `spellId`, not by `id`.
- **They come with the specs half** of enrichment: the same request, no extra quota. A
  document whose specs were last fetched before the field existed has no `pvpTalents` until
  its next specs refresh, so readers treat the field as absent-or-empty.
- **Specs with no active loadout have no entry**, so their PvP talents are not stored
  either. That is the same rule as for the code and the hero tree.

### 9.3 `$gt: 0` is required on every rating query

Characters who do not play a bracket have no key for it; missing fields index as `null`, and
`null` sorts before every number. Omitting the predicate silently returns players from other
brackets at the top of the ladder.

| Predicate           | Keys examined | Time           |
| ------------------- | ------------- | -------------- |
| `{ $gt: 0 }`        | 50            | 0ms            |
| `{ $exists: true }` | 11,032        | 20ms           |
| _(omitted)_         | 50            | **wrong rows** |

Use `$gt: 0`, never `$exists: true` — the latter cannot be resolved from index bounds.

### 9.4 Paginate with a rating cursor, not `skip`

`skip: 5000` examines 5,050 keys. `rating: { $lt: lastSeen }` stays at 50 at any depth.

### 9.5 Blizzard payload shapes are inconsistent

| Field                  | Shapes observed                                                           | Handling                                        |
| ---------------------- | ------------------------------------------------------------------------- | ----------------------------------------------- |
| `leaderboards[].id`    | present on the **first** entry only                                       | `.optional()`; key off `name`                   |
| `season_name`          | string (39), absent (33), **null** (40)                                   | `.nullish()` — `.optional()` alone rejects null |
| `season_end_timestamp` | absent while running, appears **on the same record** when the season ends | re-read while null, then cache forever          |
| `active_title`         | absent when none equipped                                                 | `.optional()`, store `display_string`           |

A too-strict schema fails the _whole_ parse. That is preferable to silent partial ingestion,
but it means new seasons can break a job — validate against a real payload before shipping
a schema change.

### 9.6 Spec coverage is not uniform

| Dimension    | Family         | Source                            | Coverage                     |
| ------------ | -------------- | --------------------------------- | ---------------------------- |
| class + spec | shuffle, blitz | bracket name                      | **100%** immediately         |
| class + spec | 2v2, 3v3, rbg  | enriched `profile.spec`           | as far as enrichment reached |
| hero talent  | **all**        | enriched `profile.heroTalentTree` | as far as enrichment reached |

The bracket name never carries the hero tree, so that level always depends on enrichment.
Snapshots therefore report `classified`/`total` and `heroTalentsClassified`/`count`. A
front end should gate on those ratios — early-season data has the shape of an answer with
none of the substance.

### 9.7 Concurrent upserts race on the identity index

Two brackets of the same region write the same character document, so an upsert can lose
the race on the unique index (E11000). `CharacterRepository.writeChunk` replays only the
losing operations, which then settle as plain updates. Anything that is not a duplicate-key
error still propagates.

### 9.8 Cleanup has five distinct paths

Run **in this order**, once per region, at the end of every sweep:

| #   | Cleanup                                                       | Removes                             | Case                       |
| --- | ------------------------------------------------------------- | ----------------------------------- | -------------------------- |
| 1   | `CharacterRepository.pruneBracket` (per bracket, `fetchedAt`) | a bracket not refreshed             | character left that ladder |
| 2   | `CharacterRepository.removeRetiredBrackets`                   | bracket keys no longer published    | a spec ladder disappears   |
| 3   | `CharacterRepository.removeUnranked`                          | characters ranking in nothing       | left every ladder          |
| 4   | `RatingRepository.removeForCharacters` (ids from step 3)      | rows of the characters just removed | character deleted          |
| 4b  | `RatingRepository.removeOrphans` (vs `characters`)            | rows whose character is gone        | in place of 4, see below   |
| 5   | `RatingRepository.removeRetiredBrackets`                      | rows for unpublished brackets       | a spec ladder disappears   |

**The order matters twice.** Step 2 must precede step 3: a character ranked _only_ in
retired brackets never reaches an empty `brackets` map otherwise, so `removeUnranked` can
never see them and they persist for the rest of the season, still queryable through the
`bracket_ratings` wildcard index. And steps 4–5 must follow step 3, so the rows are
genuinely orphans by the time they are reconciled.

**Step 4 has a cheap form and a full form.** `removeUnranked` returns the ids it deleted, and
`removeForCharacters` deletes exactly those characters' rows: it reads nothing, and its cost
follows the handful who left. `removeOrphans` does the same job the expensive way, reading
every character id and every rated character id in the region to compare them, which is
hundreds of thousands of ids on a large region. `LeaderboardService` runs the full form only
when it cannot vouch for the rows (`reconciledAt`): on the first cleanup of a season and
region after a start, which covers a process killed between the two deletes; on the one
after a cleanup that threw; and once every 24 hours, for anything deleted by hand. A row
orphaned by some other route therefore survives until the next full pass, at most a day.

Both `removeRetiredBrackets` implementations **refuse to act on an empty bracket list** —
that means the sweep failed for the region, not that every ladder retired. Without the
guard a single failed region is wiped.

A sixth path, the season purge (§4.8), is separate: it retires a whole finished season and
is gated on the _next_ season starting, not on a sweep.

### 9.9 Raider.io's character id is not Blizzard's

Cross-checked against the Blizzard profile API on 2026-09-14 (§5.1 has the four pairs).
Both are nine-digit integers in the same range, so writing one where the other is expected
produces a collision that nothing reports. `realm.wowRealmId` **is** Blizzard's realm id,
which makes the mismatch easier to miss — one id in the payload maps across and the other
does not.

**Consequence:** a character cannot be joined between `characters` and `mplus_characters`
by id. Join on `region + realmSlug + lowercased name`, which is what
`mplusCharacterKey()` builds and what `mplus_characters` is keyed on.

### 9.10 One roster entry in 200 is anonymised, and they all share `id: 0`

Players who opt out of public Raider.io profiles arrive as:

```js
{ id: 0, name: 'Anon12627389', anonymized: true,
  realm: { id: 0, slug: 'anonymous', anonymized: true } }   // no wowRealmId
```

Measured 10 of 2,000 roster rows (0.5%) across a spread of pages and regions. Two things
follow. **The realm omits `wowRealmId`** — along with `altName`, `locale` and `realmType` —
so a schema requiring any of them fails the _whole page_, and at that rate nearly every page
carries one. And **`id: 0` is shared by all of them**, so keying anything on it folds every
anonymous player in a region into one document.

They are kept in `mplus_runs.roster` and excluded from `mplus_characters` (§5.5). Invariant
I14 asserts the exclusion; a unit case asserts `isAnonymised` still works with both
`anonymized` flags removed, so the fallback signals are not merely present but tested.

### 9.11 The M+ leaderboard only publishes timed runs

Every run in a 2,000-run sample was `status: "finished"` with `num_chests >= 1` and
`time_remaining_ms > 0`. `timeRemainingMs` is stored because "timed by 14 seconds" and
"timed by 8 minutes" are very different runs — but it does **not** distinguish a timed run
from a depleted one, because a depleted one never appears. A UI must not present it as
a pass/fail flag.

### 9.12 `is_main_season` excludes side events

`season-mn-1-break-the-meta` ran for a week _inside_ season 1, with its own slug and its own
leaderboard. Picking the newest season by start date alone would have swapped the whole
ladder out for a week and swapped it back. Side events never reach the catalogue
(`mainSeasonsOf`), so `currentSeasonIn` only ever chooses among main seasons — the newest
one already opened **in that region**, because regions stagger by up to 32 hours exactly as
PvP seasons do (§4.8).

### 9.13 `static-data` is per expansion

`static-data?expansion_id=6` answers with **Legion's six seasons and nothing else**. The full
history is one call per expansion: 6 (Legion) to 11 (Midnight) today, with 5 answering
dungeons but no seasons and 12 answering nothing. The catalogue therefore walks upward from
`MPLUS_CATALOGUE_FIRST_EXPANSION` and stops at the first expansion with no seasons, so a new
expansion needs no change. A **failed** expansion also stops the walk rather than being
skipped: skipped, a transient failure on expansion 8 would look identical to 8 having ended
the list, and 9 onward would silently go unrefreshed.

### 9.14 Old payloads carry placeholders the current ones do not

Two shapes found only by archiving the **whole** history against the real API, each of which
failed its page and would have left a season `incomplete` forever. Sampling four pages of
three seasons per era had passed cleanly — which is why the rehearsal read everything.

| Field                     | Observed in                            | Shape                                            | Read as |
| ------------------------- | -------------------------------------- | ------------------------------------------------ | ------- |
| `character.spec` / `race` | `season-7.2.5` (1 run in 20 on a page) | `{ "name": "", "slug": "" }` — no id, empty name | `null`  |
| `realm.wowRealmId`        | `season-df-2`, `eu-mythic-dungeons`    | `null`, on a `realmType: "tr"` tournament realm  | `null`  |

The second is the §9.5 trap again: the field was `.optional()`, which accepts _absent_ (the
anonymised realm) and rejects `null` (the tournament realm). Every non-identity realm field
is now `.nullish()`. Tournament-realm characters are real — the MDI is played there — so they
are stored with `realmId: null` rather than skipped; 26 of them in a full archive.
`character.class` is deliberately still required: a run cannot be displayed without it, and a
class placeholder is worth failing loudly on.

### 9.15 Rosters are not always five

Most are, but two of thirteen sampled seasons had a 399-member page, and Raider.io publishes a
`season-tww-3-legion-remix-1-player` board. Nothing in the schema or the fold assumes five; do
not introduce anything that does.

### 9.16 The raid static data ends its list with a 400

`/raiding/static-data` answers `400 "Requested unsupported expansion_id"` for an expansion
with no raids, where `/mythic-plus/static-data` answers 200 with an empty list. A walk copied
from the Mythic+ one would read the end of the list as a failure, stop "incomplete", and so
never learn that a raid had stopped being listed. `RaidCatalogueService` treats that 400 —
and no other failure — as the end.

### 9.17 A raid ranking is slow by the guild, and nothing upstream stays cached

`/raiding/raid-rankings` takes `limit` up to 200, and one request for the top hundred looks
like the obvious read. Its cost is per guild and far from flat: checked live (2026-10-02),
a hundred guilds of an older raid took 40-60s in one request, Amirdrassil's world board
answered 504 from upstream's gateway at 60s on every attempt, and asking again a minute
later was just as slow. The same boards twenty at a time took 1-2s a page when probed one
by one — and 2.6 to 25s for a page nothing had asked for lately, during a real backfill
(2026-10-05), which the 75s timeout covers. So a board is
five requests of twenty (`RAID_RANKINGS_PAGE_SIZE`, kept `RAID_RANKINGS_TOP`), several boards at a time rather than
several pages of one, with a timeout of its own
(`RAID_RANKINGS_REQUEST_TIMEOUT_MS`) through `RaiderIoGetOptions.timeoutMs`. Raising the page
size to save requests brings the 504s back.

### 9.18 A 400 from Raider.io is an answer, not an outage

Two callers read a 400 as the end of a list: the Mythic+ pass past page 1000 and the raid
catalogue past the last expansion. `RaiderIoHttpService` used to record every non-2xx as a
failure of the upstream, so the last request of every successful catalogue walk left the
`global` region with a consecutive failure and `/health/ready` saying `degraded` until some
other `global` request succeeded — found by running it (2026-10-05). A 400 is now recorded
as a success: the upstream answered. Everything else non-2xx is still a failure.

### 9.19 A short ranking page is not the last page

`/raiding/raid-rankings` pages by **rank**, not by position: page 0 is ranks 1-20, page 1 is
21-40. A rank Raider.io does not show is simply left out, so its page comes back with 19
guilds and the board carries on — The Emerald Nightmare's world Mythic board serves 19, 20,
20, 19 and 19. Ending a board at the first page shorter than twenty, the obvious rule, cut
54 of 450 boards when checked live, most to 19 guilds of about 97, and marked them read for
good because their raids are finished. A board ends at an **empty** page or after five. The
cost is one request more for a board that really is shorter than a hundred. A whole window
of twenty hidden ranks would still end a board early; that has not been seen.

The fake paged by position until this was found, which is why no test caught it:
`WorldGuild.notServed` and rank-window paging in `MplusWorld.raidRankings()` are the fix on
the harness side, and invariant I28 compares stored boards with what the world serves.

---

## 10. Testing

> **Raid catalogue:** `test/raid-catalogue.spec.ts` (boot, shape, indexes, TTL, re-releases,
> corrections, unlisted raids, a failing expansion, the admin route), with unit specs beside
> the service, mapper and scheduler in `src/raid/`. `MplusWorld.raids` and
> `raidStaticData()` serve the payload, 400 included.
>
> **Raid rankings:** `test/raid-rankings.spec.ts` (boot order, board shape, world against
> region ranks, a board per difficulty, `guilds`, hidden pulls, empty boards, open against
> finished raids, paging and the top hundred, a failed page, giving up, a refused board,
> drift, unlisted raids, the admin route) reads one board at a time so request order can be
> asserted (`RAID_RANKINGS_CONCURRENCY=1` in the harness); `test/raid-rankings-parallel.spec.ts`
> reads five at once; `test/raid-rankings-scheduler.spec.ts` has the real gates (nothing at
> boot, after the Mythic+ pass, pausing mid-run for each job above). The ranking files open
> the gates with a sweep in `beforeAll`, as the harness runs none at startup. The raid test
> plan's cases are in `test/raid-plan-*.spec.ts`: `findings` (one regression guard per defect
> found, RG1-RG6), `catalogue` (R1), `boards` (R2-R7: rank windows, what is due, guilds,
> failures, health), `scheduling` (R5: a slow backfill pausing, a shutdown mid-pause, the
> restart after it) and `config` (a `cn` board, a difficulty no longer configured);
> `raid-disabled.spec.ts` is both jobs off. `FakeRaiderIo.slow(matcher, ms)` makes chosen
> requests slow. Unit specs sit beside the service, mapper, scheduler and guild
> repository. `MplusWorld.guilds` (`progress` is Mythic; `heroic`, `normal`) and
> `raidRankings()` serve the boards; `raid:<slug>` and `difficulty:<d>` are `RequestMatcher`
> keys. Invariants
> **I26** (every ranked `guildId` is a guild document), **I27** (a board is best first, no
> rank or guild twice, at most a hundred, stamped, each boss tied to its raid's encounter),
> **I29** (a guild document is whole) and **I30** (a raid document keeps its catalogue
> fields and stays well under 16 MB) run with every `expectInvariants`, and so does **I32**
> (a boss names a stored raid that lists it; its boards are stamped, best first, at most
> fifty, every `guildId` a guild). Boss boards: `test/boss-rankings.spec.ts`; the fake serves
> them from `MplusWorld.bossRankings()`, with `boss:<slug>` as a `RequestMatcher` key. **I28** (a stored
> board holds exactly what the world serves for ranks 1-100) is opt-in — pass the
> `MplusWorld` as the third argument, straight after the boards were read — because
> self-consistency cannot see a board cut short.

> **Mythic+ specifically:** the files are named by part — `mplus-ingestion`, `mplus-failures`,
> `mplus-coordination`, `mplus-sync`, `mplus-archive*`, `mplus-cutoffs`,
> `mplus-season-transition`, `mplus-spec-representation`, `mplus-lifecycle` — and
> `MplusWorld` / `FakeRaiderIo` in `test/support/` are how each drives Raider.io (below).

Two Vitest projects, because the layers have different prerequisites.

| Command            | Project       | Covers                                                      | Needs   |
| ------------------ | ------------- | ----------------------------------------------------------- | ------- |
| `npm test`         | `unit`        | `src/**/*.spec.ts` — pure functions, mocked DI              | nothing |
| `npm run test:int` | `integration` | `test/**/*.spec.ts` — real Mongo, fake Blizzard + Raider.io | Docker  |
| `npm run test:all` | both          |                                                             | Docker  |

The integration project is deliberately out of `npm test`, so a push does not demand a
running container. Vitest runs through SWC in both, so Nest DI works.

### 10.1 Unit patterns

- **Pure functions** tested directly: `mapWithConcurrency`, `RateLimiter`, `toSlug`,
  `startOfUtcDay`, `activeLoadoutsBySpec`, `ratingFamilyOf`, `isIngestableBracket`,
  `describeError`, `redactSecrets`, `PendingWork`.
- **Services** via `Test.createTestingModule` with repositories and API clients replaced by
  `vi.fn()`. See `profile-enrichment.service.spec.ts` and `archive.service.spec.ts`.
- **`ConfigService`** stubbed as `{ get: (key) => env[key] }` over a plain object.
- **`IngestionCoordinator`** used real, not mocked — it is pure state, and its interaction
  with the service under test is the thing worth asserting.
- **`app.module.spec.ts`** compiles the whole graph without initialising it, which catches a
  provider missing from its module or a cycle between two modules.

### 10.2 The integration harness

Everything lives in `test/support/`:

| Piece              | Role                                                                     |
| ------------------ | ------------------------------------------------------------------------ |
| `world.ts`         | Mutable model of Blizzard. Scenarios are mutations to it between sweeps. |
| `specs.ts`         | The 40 real specialisations, so a world publishes the same 85 brackets.  |
| `fake-blizzard.ts` | Replaces `BlizzardHttpService`, serving the World as raw JSON.           |
| `mplus-world.ts`   | Mutable model of Raider.io: seasons, runs, rosters.                      |
| `fake-raiderio.ts` | Replaces `RaiderIoHttpService`, serving the M+ world as raw JSON.        |
| `app.ts`           | `bootTestApp` — real `AppModule`, real Mongo, both fakes.                |
| `invariants.ts`    | `expectInvariants` and the individual I1–I20 checks.                     |
| `database.ts`      | Test database naming and the guard below.                                |
| `http.ts`          | `fetch` against a real listener; no supertest dependency.                |
| `seams.ts`         | Every scheduler whose bootstrap work can be awaited.                     |

**The fake sits at the HTTP seam, not at `PvpApi`.** That keeps `PvpApi`, `ProfileApi` and
every zod schema inside the test, which is where the payload traps of §9.5 live. The fake
reproduces them deliberately: `leaderboards[].id` on the first entry only, and
`season_end_timestamp` absent rather than null while a season runs.

`FakeRaiderIo` is built the same way and reproduces its own upstream's quirks: an anonymised
realm with `wowRealmId`, `altName`, `locale` and `realmType` **absent** (§9.10), a `null`
`loadout`, a `400` rather than an empty page past `page` 1000, and an empty `rankings` array
for a region shallower than the page ceiling. Like `FakeBlizzard` it is handed the real
`DependencyHealth` **and** the real `RaiderIoBudget` by `bootTestApp` — without both, every
test would run against a budget that never fills and readiness would report `unknown` for
Raider.io forever.

`test/setup/integration-env.ts` points `RAIDERIO_API_BASE_URL` at a dead port and sets a
placeholder key, for the same reason it does so for Blizzard: a missed seam must fail
locally rather than spend the owner's real Raider.io allowance.

Four M+ files, split by the one-configuration-per-file rule: `mplus-ingestion.spec.ts`
(the pass, the score fold, both cleanup stages, monotonicity, idempotence),
`mplus-failures.spec.ts` (budget exhaustion, failed pages, empty bodies, the prune guard and
the cleanup's own guard), `mplus-coordination.spec.ts` (job priority, readiness, key
redaction, moving onto a new season) and `mplus-sync.spec.ts` (the endpoint).

`mplus-season-transition.spec.ts` tells one season's life in order, with the season check
and the transition switched on: the catalogue read at boot with no runs requested; a pass
reading a missing catalogue before its first runs request; a season ending in one region and
staying live without churn, unarchived; the next season opening in the US only, the US
rolling alone and its old board held by the archive interlock; the archive taking the old
season and only the US being retired; Europe opening it and being retired by the rollover
event with nothing calling the transition; and a rollover during downtime recognised at the
next boot (`acrossRestart`). Dates are relative to the real clock. The rollover-during-a-pass
wait is pinned by `mplus-season-transition.scheduler.spec.ts`, since the story never meets it
with an archived season to retire.

Two more for the archive. `mplus-archive.spec.ts` drives it by hand: the catalogue walk,
main-season selection, per-region depth and ranks, never asking for `world`, a region with no
board, fetch-once, markers surviving a catalogue refresh, per-region adoption and its refusal
of ambiguous rows, `incomplete` retrying only the failed region, `unarchivable`, yielding to
each job above it before, **during** and **between** regions (keeping the regions read), a
`world`-era marker re-read per region, and a live pass running beside the archive.
`mplus-cutoffs.spec.ts` covers §5.10: the live season read per region and re-read each pass,
the tiers and percentiles stored, a tier the season did not award left out, a finished season
read once as it is archived and never again, a region left outstanding picked up by the
backfill, a 404 recorded as `missing` and never asked again, and repeated failures giving up
after three attempts. `MplusWorld.cutoffs` serves the payload, with `seasonsWithoutCutoffs`
for the 404 and `cutoffBase` so each season and region has its own figures.

`mplus-spec-representation.spec.ts` covers §5.9: live documents per region and for all,
per-dungeon documents that add up to their region, slot counts, shares adding to 100 overall
and per role, a later pass recomputing, the archive writing a completed season once and never
again, the backfill, a pre-split season gaining its dungeons, the old index being dropped, and
the live pass leaving an archived season alone. `mplus-archive-scheduler.spec.ts` switches the archive and the live pass on and
proves the real boot order: nothing at boot, then the live pass, then the archive — every
live request before every archive one.

`MplusWorld` grew for it: seasons carry `expansionId`, `ends` and `firstDungeonId`; runs carry
an optional `season` so one archived board does not leak into another (absent means every
season, which the live-pass files rely on); runs carry optional `affixes`, so an old
season's board can rotate weekly sets the way `season-sl-4`'s does (absent means Tyrannical
and Fortified); `unservedSeasons` answers 404; `region=world` answers 404, so a regression to
the aggregate board fails loudly. `FakeRaiderIo.beforeServe` runs as each request is served, which is how a
test starts a higher-priority job partway through a season at a moment the archive cannot
see coming.

I12–I14 now take a collection and run against the archive too. I19 asserts a `complete`
marker describes exactly the rows stored for it, region by region and in total; I20 that every dungeon a season lists is
catalogued. All five were also checked against the real, full archive during the rehearsal.

### 10.3 Two rules the harness enforces

**One configuration per test file.** `ConfigModule.forRoot()` reads the environment when
`app.module.ts` is imported, and ESM caches that module for the file's lifetime — so a
second `bootTestApp` with different settings would silently reuse the first. Configuration
is applied through `process.env` _before_ the dynamic import, and a second boot that asks
for something different throws rather than misleading you. Rebooting with identical
configuration is fine, and is how the restart cases work.

**Never the development database.** `ConfigModule` falls back to `.env`, where `MONGODB_DB`
is the real database — so a test that boots `AppModule` without overriding it would have a
sweep write into live data. Every test database is named `rankwarden_test_<file>`, and
`assertTestDatabase` refuses anything without that prefix. `test/setup/integration-env.ts`
applies it before any module is imported, and also points `BLIZZARD_API_HOST_TEMPLATE` at a
dead port so a missed seam fails locally instead of spending real quota.

### 10.4 Awaiting background work

Schedulers start work from lifecycle hooks and timers, neither of which can await anything.
Each therefore exposes `whenSettled()`, and `TestApp.settle()` drains all of them.

This is not a convenience. `season_state` is written by exactly that un-awaitable call, so
without the seam a test polls for it or races it; and `app.close()` while a tick is mid-query
shuts MongoDB down underneath a live read, which surfaces as an intermittent "MongoClient
must be connected" that looks like a bug in the test. `TestApp.close()` drains before closing
for that reason.

### 10.5 What is still not covered

Repositories and aggregation pipelines have no _unit_ coverage — they are exercised through
the integration project instead. When changing a pipeline, verify against real data: one
that returns plausible numbers can still be wrong, as §9.2 shows. A useful technique is to
keep extra per-document detail in the pipeline, run it against Mongo, and compare old versus
new attribution side by side.

---

## 11. Extending

**Adding a bracket family.** `RATING_FAMILIES` in `blizzard.constants.ts` drives collection
names, the sweep's mirroring, the sync endpoint's fan-out, and the representation job. Add
the family and the collection appears with its indexes on the next schema step. `specSplitFamilyOf`
decides whether a family is spec-split (spec from the bracket name) or core (spec from the
profile).

**Adding a scheduled job.** Follow `SeasonScheduler`: `SchedulerRegistry.addInterval` in
`onApplicationBootstrap`, delete it in `onModuleDestroy`, guard re-entry with a `running`
flag, and decide where it sits in the priority order (§4). Anything below live ingestion
should check `coordinator.isLiveIngestionActive`, and anything genuinely low priority should
wait on `warmedUp$`.

**Adding a profile field.** Extend `characterProfileSchema`, `CharacterProfile`, the
appropriate key list (`PROFILE_SUMMARY_KEYS` or `PROFILE_SPEC_KEYS` — they are
`satisfies keyof CharacterProfile`, so a typo fails to compile), the repository's `$set`,
and the sync DTO. Existing characters need `profileFetchedAt`/`specsFetchedAt` cleared to
pick the field up before the TTL expires.

**Adding a searchable name.** Add `searchName: string` to the document type, set it with
`searchNameOf` beside every write of the name, declare a `{ searchName: 1 }` index, and add
the collection to I31 (`expectSearchNamesFolded`).

**Adding a collection.** Declare its name in `src/database/collections.ts` and add it to
`ALL_COLLECTIONS`; put the document interface in the module's `entities/`; declare its indexes
in the folder's `<folder>.indexes.ts`; and pair the two in `DATABASE_SCHEMA`
(`src/database/schema/schema.definition.ts`). A unit test fails until the last step is done:
a collection left out would still be created in production, by its first insert, with no
indexes at all.

**Adding an index.** Declare it in the folder's `<folder>.indexes.ts`, with a comment naming the
query it serves; never inline in a repository. Replacing one means adding the old name to the
retired list in the same file, or it lingers and costs write throughput. `characters` is near
no cap, but remember the 64-index limit and prefer extending the wildcard-covered maps over
adding per-key indexes.

**Adding a third upstream.** The pattern is now established rather than improvised, and
Raider.io is the worked example: a module under `src/<upstream>/` with `http/`, `schemas/`
and a typed `*.api.ts`; its **own** budget built on `RollingWindow` (never a share of
another upstream's); a `RunKind` in `src/common/logging/run-kind.ts` plus a `consumerFor` mapping; a
provider key in `src/common/health/upstream-provider.ts` so `DependencyHealth` reports it **soft**; a readiness block read from
memory; a fake at the HTTP seam wired into `bootTestApp` with both the health instance and
the budget; the scheduler added to `test/support/seams.ts`; and a slot in
`IngestionCoordinator` decided deliberately rather than by omission. Check
`quotaConsumerFor` too: a new `RunKind` falls into Blizzard's never-throttled `other`
bucket by default, which is only correct if the job makes no Blizzard requests.

**Adding a job that shares an upstream budget with another.** The Mythic+ archive is the
worked example. Give it its own consumer and a **capped share** (`allowanceFor`), so it cannot
fill a window a higher-priority job is about to need; have both **wait** for a spent window
(`waitForAllowance`) rather than stop, bounded by one window; and give the lower one an
`abandon` that releases the wait the moment anything above it starts.

**Validating a schema against history.** Read everything the job will read, not a sample.
Both placeholders in §9.14 were invisible at four pages per season and surfaced only in a
full read; the full archive is ~2,000 requests and five minutes. Drop the rehearsal database
afterwards.

---

## 12. Deployment

The procedure is in [deploy/README.md](deploy/README.md). The decisions behind it:

| Decision     | Choice                                                                                 |
| ------------ | -------------------------------------------------------------------------------------- |
| Hosting      | DOKS, Frankfurt (FRA1), 2 × s-2vcpu-4gb-intel (autoscale to 3), no HA, ~$76 a month    |
| Database     | MongoDB 8.3.8 self-hosted in the cluster: one StatefulSet, standalone, 20 GiB volume   |
| Backups      | Daily `mongodump` (03:17 UTC) to a DigitalOcean Spaces bucket, kept 14 days            |
| Images       | GitHub Container Registry, one tag per release, never `latest`                         |
| Logs         | Grafana Cloud Logs (free plan) through an in-cluster Grafana Alloy collector           |
| Public entry | None for this service. The future front end gets one through a Gateway API controller  |
|              | (ingress-nginx was retired in March 2026)                                              |
| Backend      | Soulseeker, in namespace `soulseeker`: reads MongoDB as `rankwarden_backend` and calls |
|              | the sync endpoints; a front end calls it                                               |

What an agent changing this service has to keep true:

- **One image, three commands.** `Dockerfile` builds it on Node 24, non-root. It runs the
  service (`dist/main.js`), the schema step (`dist/schema.main.js`) and the configuration
  check (`dist/config-check.main.js`). The token for the private `@denipetrov` packages is a
  build secret and reaches no layer; CI needs read access to both packages.
- **Exactly one instance.** The Deployment is hard-coded to one replica with the `Recreate`
  strategy, because the schedulers, the coordinator and the Blizzard budget are in-process.
  Anything that would let two run together — a rolling update, an autoscaler — is a bug.
- **Structure belongs to the deploy.** A schema Job runs before the service on every
  release; the service starts with `DB_SCHEMA_MODE=verify` (§5). A change that needs a new
  index needs nothing extra: declare it, and the next release builds it.
- **Production settings live in `deploy/helm/rankwarden/env/production.env`.** A new
  variable in `env.schema.ts` must be added there too; `production-env.spec.ts` fails until
  it is. The four credentials never go in that file.
- **No public entry.** The service is `ClusterIP` only, and a NetworkPolicy admits just the
  `soulseeker` namespace (the backend), because its endpoints have no authentication.
- **Logs leave the cluster through a separate release.** The service only writes to
  standard output. `deploy/helm/log-collector` (Grafana Alloy) reads every pod's output
  through the Kubernetes API and forwards it to Grafana Cloud Logs; it is installed only
  when `secret/grafana-cloud` exists. Nothing in `src/` knows about it, and nothing should.
- **CI runs with no `.env`.** A test that passes only because a developer's `.env` supplied a
  value fails there; set what a test needs in the test.

---

## 13. Known limitations

- **No authentication** on `POST /characters/sync` or on the health endpoints. The
  `/admin/*` triggers are unauthenticated too, which is why they 404 outside development.
- **Repositories and aggregation pipelines have no unit coverage.** They are exercised only
  through the integration project (§10.5).
- **Completeness for pre-`archive_brackets` seasons is still inferred from rows**, so one of
  those with an empty ladder stays unadoptable if its marker is lost. Re-archiving the season
  once populates the record and closes it.
- **A season Blizzard stops serving is marked `unarchivable`** and skipped forever. That is
  right for seasons below 22, but a prolonged 404 on a season that _should_ exist would be
  recorded the same way; clear the marker by hand to retry it.
- **The sync endpoint's 409 is a check, not a lock** (§7).
- **The archive covers seasons 27 onwards in production** (`ARCHIVE_MIN_SEASON=27`). Blizzard
  answers 403 for 22–26 and 404 below that. Size is driven by breadth (83 brackets × seasons ×
  4 regions), not depth — `ARCHIVE_MAX_ENTRIES_PER_BRACKET` saves only ~1%;
  `ARCHIVE_MIN_SEASON` is the real lever.
- **Enrichment backlog.** At default batch size a full pass over ~138k characters takes
  roughly two days, and the archive yields to enrichment, so a backfill running alongside it
  progresses only in the gaps.
- **The season purge is irreversible and fires at boot on a first deploy** (§4.8). Production
  runs with `SEASON_PURGE_DRY_RUN=false` (`production.env`). That is harmless on a database
  that starts empty, which has no finished season to retire. A first deploy over **restored**
  data should override it to `true` once and read the logged plan (`deploy/README.md`).
- **The Blizzard budget lives in memory**, so a restart forgets the hour already spent
  (§4.0). Avoid repeated deploys within an hour during an archive backfill.
- **MongoDB 8.x will not start on Linux kernels 6.19 to 7.0.13** (SERVER-121912: the TCMalloc it
  bundles clashes with those kernels, and 8.3 refuses at startup rather than risk crashing). CI
  runs its MongoDB job on `ubuntu-22.04` (kernel 6.8) for that reason; the ubuntu-24.04 runner
  image moved into the range on 2026-10-18. The same check applies to the production nodes:
  before upgrading the DOKS node pool, confirm its kernel (`kubectl get nodes -o wide`) is below
  6.19 or at least 7.0.14, or MongoDB will refuse to start after the nodes roll.
- **MongoDB is a single standalone instance**: a node failure means minutes of downtime until
  the pod and volume move, with the nightly backup as the safety net. A replica set is the
  upgrade path when that matters.
- **MongoDB's own log lines are ~99% of shipped logs**, mostly connection messages from the
  health probes. Harmless within the free allowance; quieting them is open.
- **Cross-region boards need four queries merged**, or a `seasonId + rating` index; the
  current index is prefixed by region.
- **`mplus_characters.mythicScore` is not Raider.io's mythic+ score** (§5.5). It sums only
  the runs on the ingested leaderboard, so it ranks leaderboard presence and is comparable
  only between characters with the same `dungeonsCovered`; `isFullyCovered` marks the ones
  whose score is whole. Reading each dungeon's board (since 2026-11-05) pushes completeness
  far deeper than the all-dungeons board did, but a character below a dungeon's top 20,020
  still misses that dungeon.
- **M+ and PvP records for the same player are not joined.** They live in separate
  collections with no shared id (§9.9); join on `region + realmSlug + lowercased name`.
- **Anonymised M+ players are reachable only through a run's roster**, never as characters
  (§9.10). There is no way to give them a board entry, and nothing is lost by it.
- **The Raider.io rate limit is configuration, not a negotiated value.** No rate-limit
  header is exposed on a success, so `RAIDERIO_MINUTE_LIMIT` is a stated figure with a
  measured floor (300 requests, no 429). If Raider.io tightens it, the first sign will be
  429s in the logs rather than anything readiness could have predicted.
- **A full M+ pass is ~40,040 requests and ~800,000 runs written**, at five regions and eight
  dungeons, and ~66 minutes of the Raider.io budget (measured 2026-11-05: 3,942s, 10-16
  minutes a region) during which the archive and raid rankings, below it in priority, wait.
  Measured stored: `mplus_runs` 800,781 documents, 1.38GB of data, 341MB on disk compressed
  plus 85MB of indexes; `mplus_characters` 269,722 documents, 117MB on disk plus 84MB of
  indexes. The whole ladder is rewritten each time rather than diffed, which is what
  makes `mythicScore` recomputable but means the write volume does not fall as the season
  settles.
- **`mythicScore` only rises, so a correction needs a delete.** There is no pass and no
  payload that lowers one (§5.6). If bad data inflates a score — a payload bug, a bad
  manual sync — the character has to be deleted and rebuilt by the next pass. Watch
  `mergedCharacters` in the pass result: it climbing steadily means the ingested window is
  falling behind the ladder rather than that anything is wrong.
- **A kept dungeon can outlive the run it names.** `dungeonRuns[].keystoneRunId` may point
  at a pruned run, so the join into `mplus_runs` is optional by design (§5.6). A UI that
  assumes it resolves will show gaps.
- **A character with no runs left loses their peak score entirely.** Stage 2 of the cleanup
  deletes them (§5.7), so a player who drops off the board and returns later starts from
  what the board then shows rather than from what they had. Keeping them would mean an
  ever-growing collection of players no board ranks.
- **The Mythic+ archive is shallow by design.** 100 pages is each region's top 2,000 runs,
  so archived `mythicScore` covers fewer dungeons per character than the live one and is
  comparable only within a season and region (§5.8). Title cutoffs read from it are exact
  only while the cutoff sits inside that window — the top of each region. Deepening it later
  means raising `MPLUS_ARCHIVE_PAGES` and clearing the `archive` markers so the seasons are
  read again.
- **Side-event seasons are neither catalogued nor archived.** Adding them later means
  storing them in the catalogue again (`mainSeasonsOf` in `MplusCatalogueService.refresh`)
  and archiving them — 35 seasons, about 3,500 more requests.
- **A new Mythic+ season is noticed up to a catalogue TTL late** if Raider.io lists it only
  after it has opened. Normally it is listed days ahead and the switch happens within the
  hour of opening (the season check) or at the next pass. `POST /admin/mplus-season` forces it.
- **An undated season is never current.** A catalogued season with no parseable start in any
  region cannot be placed against the others, so it is skipped rather than guessed at. Not
  observed in the real catalogue.
- **The live board keeps only the archive's copy of a retired season.** The archive is 100
  pages a region; the live board was up to 1,001. Retiring a season trades that
  depth for storage, by design — disable `MPLUS_TRANSITION_ENABLED` to keep it.
- **An archived season is never re-read.** If Raider.io corrects a finished season's board
  after it was archived, the archive keeps the version it read. Clear the season's `archive`
  field to fetch it again.
- **A catalogue season Raider.io stops listing is still resolvable** as a current season by
  its dates; only freshness ignores it (§5.8). Not observed.
