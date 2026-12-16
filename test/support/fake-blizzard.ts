import type { DependencyHealth } from '@denipetrov/spirit-link/health';
import { currentRunKind } from '@denipetrov/spirit-link/logging';

import {
  BlizzardApiError,
  BlizzardEmptyResponseError,
} from '../../src/blizzard/http/blizzard-api.error.js';
import type { BlizzardGetOptions } from '../../src/blizzard/http/blizzard-http.service.js';
import type { Region } from '../../src/blizzard/blizzard.constants.js';
import type { BlizzardTokenProvider } from '../../src/blizzard/auth/token-provider.js';
import { UpstreamProvider } from '../../src/common/health/upstream-provider.js';
import type { RunKind } from '../../src/common/logging/run-kind.js';
import { quotaConsumerFor, type QuotaBudget } from '../../src/common/quota/quota-budget.service.js';
import type { World, WorldPlayer, WorldRegion } from './world.js';

export interface RecordedRequest {
  region: string;
  path: string;
  namespace: string;
  at: number;
}

/**
 * Stands in for `BlizzardHttpService`, serving raw JSON out of the World.
 *
 * This is the right seam. Overriding `PvpApi` or `ProfileApi` instead would
 * take every zod schema out of the test, and the schemas are exactly where the
 * payload traps live — an aggregate bracket with no third segment,
 * `season_name` arriving as null, `leaderboards[].id` present only on the first
 * entry. Here the real schemas parse the fake payloads.
 */
export class FakeBlizzard {
  readonly requests: RecordedRequest[] = [];
  /** Artificial latency, for asserting concurrency and rate limits. */
  delayMs = 0;
  /**
   * Where observed Blizzard health is recorded.
   *
   * The real `BlizzardHttpService` is what feeds `DependencyHealth`, and this
   * fake replaces it — so without this wiring the readiness endpoint would
   * report `unknown` for Blizzard in every integration test, and the whole
   * degraded path would be untestable. Set by `bootTestApp`.
   */
  health?: DependencyHealth;
  /**
   * The token provider, consulted once per request.
   *
   * The real `BlizzardHttpService` mints a bearer token in a `beforeRequest`
   * hook on every call, so a provider that throws fails every request. Without
   * this the fake never touches the seam at all, and an OAuth outage is simply
   * not expressible — the whole credentials-failed scenario becomes unreachable
   * rather than merely unwritten. Set by `bootTestApp`.
   */
  tokens?: BlizzardTokenProvider;
  /**
   * The shared quota, charged once per request exactly as the real client
   * charges it. The fake replaces that client, so without this every
   * integration test would run against a budget that never fills and the
   * throttling paths could not be reached. Set by `bootTestApp`.
   */
  budget?: QuotaBudget;
  peakInFlight = 0;
  /**
   * Static achievement and mount data — achievements, their categories, the
   * achievement and mount indexes — served by path as is. One not here is a 404,
   * which the client reads as "Blizzard does not know it".
   */
  readonly staticData = new Map<string, unknown>();
  /**
   * The items the item search finds (`data/wow/search/item`), by id and English
   * name. Served as Blizzard does: a word match on `name.en_US`, in id order,
   * from the `id=[from,]` range, at most 1,000 results however paged. An item
   * marked `mount` is also found by the mount item class
   * (`item_class.id=15&item_subclass.id=5`), and only those are.
   */
  readonly searchableItems: { id: number; name: string; mount?: boolean }[] = [];
  private inFlight = 0;

  constructor(private readonly world: World) {}

  /** Requests issued for one path fragment, for quota assertions. */
  countMatching(fragment: string): number {
    return this.requests.filter((request) => request.path.includes(fragment)).length;
  }

  reset(): void {
    this.requests.length = 0;
    this.peakInFlight = 0;
  }

  async get(region: Region, path: string, options: BlizzardGetOptions = {}): Promise<unknown> {
    this.requests.push({
      region,
      path,
      namespace: `${options.namespace ?? 'dynamic'}-${region}`,
      at: Date.now(),
    });

    this.inFlight += 1;
    this.peakInFlight = Math.max(this.peakInFlight, this.inFlight);
    // Charged to the job in progress, as the real client's beforeRequest hook
    // does. The fake never retries, so one call is one charge.
    this.budget?.record(quotaConsumerFor(currentRunKind<RunKind>()));

    const startedAt = Date.now();

    try {
      // Before anything else, exactly as the real service does: no token, no
      // request, whatever the World would have served.
      await this.tokens?.getAccessToken();

      if (this.delayMs > 0) await new Promise((resolve) => setTimeout(resolve, this.delayMs));

      const payload =
        options.namespace === 'static' && path === 'data/wow/search/item'
          ? this.searchItems(options.searchParams ?? {})
          : options.namespace === 'static' &&
              /^data\/wow\/(achievement|mount|media\/creature-display|item\/|journal-)/.test(path)
            ? this.routeStatic(path)
            : this.route(region as WorldRegion, path);

      // Mirrors the real client, which rejects an empty body as a transport
      // failure rather than letting `''` travel on to fail at the zod boundary
      // and be misread as a payload Blizzard shaped wrongly. Without this the
      // fake would answer differently from the service it stands in for, and
      // any test injecting an empty body would prove the wrong thing.
      if (payload === '' || payload === null || payload === undefined) {
        throw new BlizzardEmptyResponseError(path);
      }

      this.health?.recordSuccess(UpstreamProvider.Blizzard, region, Date.now() - startedAt);

      return payload;
    } catch (error) {
      const status = error instanceof BlizzardApiError ? error.statusCode : null;
      const reason = error instanceof Error ? error.message : String(error);
      this.health?.recordFailure(UpstreamProvider.Blizzard, region, reason, status);

      throw error;
    } finally {
      this.inFlight -= 1;
    }
  }

  private searchItems(params: Record<string, string | number>): unknown {
    const words = String(params['name.en_US'] ?? '')
      .toLowerCase()
      .split(/\s+/)
      .filter(Boolean);
    const from = Number(/^\[(\d+),\]$/.exec(String(params.id ?? ''))?.[1] ?? 0);
    const size = Math.min(Number(params._pageSize ?? 100), 1_000);
    const mountsOnly = params['item_class.id'] === 15 && params['item_subclass.id'] === 5;
    const matching = this.searchableItems
      .filter((item) => item.id >= from)
      .filter((item) => !mountsOnly || item.mount === true)
      .filter((item) => words.every((word) => item.name.toLowerCase().includes(word)))
      .sort((a, b) => a.id - b.id)
      .slice(0, size);

    return {
      page: 1,
      pageSize: matching.length,
      results: matching.map((item) => ({
        data: { id: item.id, name: { en_US: item.name, de_DE: `${item.name} (de)` } },
      })),
    };
  }

  private routeStatic(path: string): unknown {
    if (!this.staticData.has(path)) throw this.error(404, path, `no static data for ${path}`);
    return this.staticData.get(path);
  }

  private route(region: WorldRegion, path: string): unknown {
    if (!this.world.regions.includes(region)) {
      throw this.error(404, path, `region ${region} is not in this world`);
    }

    if (/^data\/wow\/pvp-season\/index$/.test(path)) {
      return this.serve(region, 'index', path, () => this.world.seasonIndex(region));
    }

    const season = /^data\/wow\/pvp-season\/(\d+)$/.exec(path);
    if (season) {
      return this.serve(region, 'season', path, () => {
        const payload = this.world.seasonPayload(region, Number(season[1]));
        if (!payload) throw this.error(404, path, `no season ${season[1]}`);

        return payload;
      });
    }

    const bracketIndex = /^data\/wow\/pvp-season\/(\d+)\/pvp-leaderboard\/index$/.exec(path);
    if (bracketIndex) {
      // Two keys, most specific first, as with the profile halves below.
      // `brackets:<season>` fails one season's bracket list while its
      // neighbours keep working, which is the only way to express a season
      // Blizzard has stopped serving while the backlog around it still moves.
      const narrow = `brackets:${bracketIndex[1]}`;
      const key = this.hasFault(region, narrow) ? narrow : 'brackets';

      return this.serve(region, key, path, () => {
        if (!this.knowsSeason(region, Number(bracketIndex[1]))) {
          throw this.error(404, path, `no season ${bracketIndex[1]}`);
        }

        return {
          // Blizzard sends `id` on the first entry only, which is why the
          // schema has it optional. Reproduced, so a regression is caught here.
          leaderboards: this.world.brackets(region).map((bracket, index) => ({
            name: bracket,
            ...(index === 0 ? { id: 1 } : {}),
          })),
        };
      });
    }

    const rewards = /^data\/wow\/pvp-season\/(\d+)\/pvp-reward\/index$/.exec(path);
    if (rewards) {
      // `rewards:<season>` fails one season's rewards alone, as with brackets.
      const narrow = `rewards:${rewards[1]}`;
      const key = this.hasFault(region, narrow) ? narrow : 'rewards';

      return this.serve(region, key, path, () => {
        const payload = this.world.rewardsPayload(region, Number(rewards[1]));
        if (!payload) throw this.error(404, path, `no season ${rewards[1]}`);

        return payload;
      });
    }

    const specialization = /^data\/wow\/playable-specialization\/(\d+)$/.exec(path);
    if (specialization) {
      return this.serve(region, `specialization:${specialization[1]}`, path, () => {
        const payload = this.world.specializationPayload(Number(specialization[1]));
        if (!payload) throw this.error(404, path, `no specialization ${specialization[1]}`);

        return payload;
      });
    }

    const ladder = /^data\/wow\/pvp-season\/(\d+)\/pvp-leaderboard\/(.+)$/.exec(path);
    if (ladder) {
      const seasonId = Number(ladder[1]);
      const bracket = decodeURIComponent(ladder[2]);
      // `ladder:<season>/<bracket>` fails one season's copy of a ladder, so the
      // live sweep and the other archived seasons keep being served.
      const narrow = `ladder:${seasonId}/${bracket}`;
      const key = this.hasFault(region, narrow) ? narrow : bracket;

      return this.serve(region, key, path, () => {
        if (!this.world.brackets(region).includes(bracket)) {
          throw this.error(404, path, `bracket ${bracket} is not published`);
        }
        if (!this.knowsSeason(region, seasonId)) {
          throw this.error(404, path, `no season ${seasonId}`);
        }

        return this.world.ladder(region, seasonId, bracket);
      });
    }

    const specs = /^profile\/wow\/character\/([^/]+)\/([^/]+)\/specializations$/.exec(path);
    if (specs) {
      // Two keys, most specific first. `specs:<realm>/<name>` targets this
      // response alone; `character:<realm>/<name>` still covers both halves, so
      // faults injected against the shared key keep working. Without the
      // narrow key a test aiming at the specializations response has to supply
      // a payload that also satisfies the profile schema, which is indirect
      // enough to be mistaken for a product behaviour.
      const narrow = `specs:${specs[1]}/${specs[2]}`;
      const key = this.hasFault(region, narrow) ? narrow : `character:${specs[1]}/${specs[2]}`;

      return this.serve(region, key, path, () =>
        this.world.specsPayload(this.characterAt(region, specs[1], specs[2], path)),
      );
    }

    const profile = /^profile\/wow\/character\/([^/]+)\/([^/]+)$/.exec(path);
    if (profile) {
      return this.serve(region, `character:${profile[1]}/${profile[2]}`, path, () =>
        this.world.profilePayload(this.characterAt(region, profile[1], profile[2], path)),
      );
    }

    throw this.error(404, path, `no route for ${path}`);
  }

  /** Whether any fault is registered against a key. */
  private hasFault(region: WorldRegion, key: string): boolean {
    return (
      this.world.failureFor(region, key) !== undefined ||
      this.world.corruptionFor(region, key) !== undefined
    );
  }

  /**
   * Applies injected faults, then builds the payload.
   *
   * A corruption short-circuits the build and is returned as-is, so the caller
   * parses a structurally wrong payload with the real schema — which is the
   * behaviour under test, not an error the fake should raise itself.
   */
  private serve(region: WorldRegion, key: string, path: string, build: () => unknown): unknown {
    const status = this.world.failureFor(region, key);
    if (status !== undefined) throw this.error(status, path, `injected ${status}`);

    const corruption = this.world.corruptionFor(region, key);
    if (corruption !== undefined) return corruption;

    return build();
  }

  private characterAt(
    region: WorldRegion,
    realmSlug: string,
    encodedName: string,
    path: string,
  ): WorldPlayer {
    const player = this.world.findPlayer(region, realmSlug, decodeURIComponent(encodedName));

    // A renamed, transferred or deleted character 404s here while its ladder
    // entries stay put. Routine, not a failure.
    if (!player || player.deleted) throw this.error(404, path, 'character not found');

    return player;
  }

  private knowsSeason(region: WorldRegion, seasonId: number): boolean {
    return this.world.seasonPayload(region, seasonId) !== null;
  }

  /**
   * Mirrors the message `BlizzardHttpService` builds, attempt count included.
   *
   * Anything asserting on error text — and the sweep's own failure lines carry
   * it straight through — is meaningless if the fake's wording drifts from the
   * real one.
   */
  private error(status: number, path: string, message: string, attempts = 1): BlizzardApiError {
    return new BlizzardApiError(
      status,
      path,
      `Blizzard API ${status} for ${path} after ${attempts} ` +
        `${attempts === 1 ? 'attempt' : 'attempts'}: ${message}`,
      { attempts },
    );
  }
}
