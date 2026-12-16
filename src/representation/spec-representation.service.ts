import { Inject, Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

import {
  RATING_FAMILIES,
  SPEC_SPLIT_FAMILIES,
  type RatingFamily,
  type Region,
} from '../blizzard/blizzard.constants.js';
import { mapWithConcurrency } from '../common/utils/concurrency.js';
import { describeError } from '../common/utils/errors.js';
import type { Env } from '../config/env.schema.js';
import { MongoService } from '../database/mongo.service.js';
import { SeasonService } from '../season/season.service.js';
import { REPRESENTATION_CUTOFFS } from './representation.constants.js';
import {
  startOfUtcDay,
  toSlug,
  type SpecRepresentationDocument,
  type SpecShare,
} from './entities/spec-representation.entity.js';
import { CHARACTERS_COLLECTION, SPEC_REPRESENTATION_COLLECTION } from '../database/collections.js';

/**
 * Snapshot counts in flight at once. Each is a full aggregation over a
 * region's characters, so this bounds the load on the database rather than
 * any upstream: enough to overlap them, few enough not to crowd out the sweep.
 */
const SNAPSHOT_COUNT_CONCURRENCY = 3;

interface HeroTalentRef {
  id: number;
  name: string;
}

/** One (class, spec, hero tree) combination and how many players held it. */
interface Tally {
  class: string;
  spec: string;
  heroTalent: HeroTalentRef | null;
  count: number;
}

interface Counted {
  total: number;
  classified: number;
  tallies: Tally[];
}

export interface SnapshotSummary {
  date: Date;
  written: number;
  skipped: number;
  durationMs: number;
}

/**
 * Builds the daily "flavour of the month" snapshot: what share of the players
 * above a rating cutoff is each specialisation, and within a specialisation,
 * each hero talent tree.
 *
 * Everything is counted from `characters`, because that is the only place the
 * two dimensions meet — the bracket name gives class and spec, the enriched
 * profile gives the hero tree. Counting from one source also means the spec
 * totals and the hero talent totals can never disagree.
 */
@Injectable()
export class SpecRepresentationService {
  private readonly logger = new Logger(SpecRepresentationService.name);
  private readonly regions: Region[];

  constructor(
    config: ConfigService<Env, true>,
    private readonly mongo: MongoService,
    private readonly seasons: SeasonService,
    /** `REPRESENTATION_MIN_RATINGS` from spirit-link, shared with the readers. */
    @Inject(REPRESENTATION_CUTOFFS) private readonly minRatings: readonly number[],
  ) {
    this.regions = config.get('BLIZZARD_REGIONS', { infer: true });
  }

  private get collection() {
    return this.mongo.collection<SpecRepresentationDocument>(SPEC_REPRESENTATION_COLLECTION);
  }

  private get characters() {
    return this.mongo.collection(CHARACTERS_COLLECTION);
  }

  /**
   * Whether today still needs a snapshot, keyed on `(date, region, season)`
   * rather than the date alone.
   *
   * A rollover lands mid-UTC-day, so a day that already has an old-season
   * snapshot still needs a new-season one. Keying on the date alone made the
   * first day of every season permanently missing: the early tick wrote the old
   * season, and no later tick that day could correct it.
   */
  async isSnapshotDue(now = new Date()): Promise<boolean> {
    const date = startOfUtcDay(now);

    for (const region of this.regions) {
      const seasonId = this.seasons.getCurrentSeason(region);
      // Unknown season: let `snapshot()` resolve it rather than deciding here.
      if (seasonId === undefined) return true;

      const written = await this.collection.countDocuments(
        { date, region, seasonId },
        { limit: 1 },
      );
      if (written === 0) return true;
    }

    return false;
  }

  /**
   * Computes and stores one day's snapshot for every region, family and cutoff.
   * Re-running for the same day overwrites it rather than duplicating.
   */
  async snapshot(now = new Date()): Promise<SnapshotSummary> {
    const date = startOfUtcDay(now);
    const startedAt = Date.now();
    const computedAt = new Date();
    let written = 0;
    let skipped = 0;

    for (const region of this.regions) {
      // Refreshed unconditionally rather than preferring the cache. The cache is
      // only updated by the sweep and the daily refresher, so a tick inside the
      // rollover window would file day one of a new season under the old one —
      // permanently, since a snapshot is written once per day. One request per
      // region per tick buys the correct attribution.
      const seasonId = await this.resolveSeason(region);

      // Each count is an aggregation over the region's characters, so a few at
      // a time rather than every family and cutoff at once; the writes then go
      // in one round trip, in the same order one at a time made them.
      const series = RATING_FAMILIES.flatMap((family) =>
        this.minRatings.map((minRating) => ({ family, minRating })),
      );
      const counts = await mapWithConcurrency(series, SNAPSHOT_COUNT_CONCURRENCY, (entry) =>
        this.count(entry.family, seasonId, region, entry.minRating),
      );

      const writes = series.flatMap(({ family, minRating }, at) => {
        const counted = counts[at];
        if (counted.total === 0) {
          skipped += 1;
          return [];
        }

        return [
          {
            updateOne: {
              filter: { date, seasonId, region, family, minRating },
              update: {
                $set: {
                  total: counted.total,
                  classified: counted.classified,
                  specs: this.toShares(counted.tallies, counted.classified),
                  computedAt,
                },
                $setOnInsert: { date, seasonId, region, family, minRating },
              },
              upsert: true,
            },
          },
        ];
      });

      if (writes.length > 0) {
        await this.collection.bulkWrite(writes, { ordered: true });
        written += writes.length;
      }
    }

    const durationMs = Date.now() - startedAt;
    this.logger.log(
      `Representation snapshot for ${date.toISOString().slice(0, 10)}: ` +
        `${written} series written, ${skipped} empty, ${durationMs}ms`,
    );

    return { date, written, skipped, durationMs };
  }

  /**
   * The season to file this snapshot under, read fresh and falling back to the
   * cache only if the API cannot be reached — a snapshot under a slightly stale
   * season beats no snapshot for the day.
   */
  private async resolveSeason(region: Region): Promise<number> {
    try {
      return await this.seasons.refresh(region);
    } catch (error) {
      const cached = this.seasons.getCurrentSeason(region);
      if (cached === undefined) throw error;

      this.logger.warn(
        `Could not refresh the season for ${region}: ${describeError(error)}; ` +
          `falling back to the cached season ${cached}`,
      );

      return cached;
    }
  }

  /** Folds flat tallies into specs, each carrying its own hero talent breakdown. */
  private toShares(tallies: Tally[], classified: number): SpecShare[] {
    const bySpec = new Map<string, SpecShare>();

    for (const tally of tallies) {
      const key = `${tally.class}/${tally.spec}`;
      const spec = bySpec.get(key) ?? {
        class: tally.class,
        spec: tally.spec,
        count: 0,
        share: 0,
        heroTalentsClassified: 0,
        heroTalents: [],
      };

      spec.count += tally.count;

      if (tally.heroTalent) {
        spec.heroTalentsClassified += tally.count;
        const existing = spec.heroTalents.find((entry) => entry.id === tally.heroTalent?.id);

        if (existing) {
          existing.count += tally.count;
        } else {
          spec.heroTalents.push({
            id: tally.heroTalent.id,
            name: tally.heroTalent.name,
            count: tally.count,
            share: 0,
          });
        }
      }

      bySpec.set(key, spec);
    }

    const ratio = (count: number, of: number) => (of === 0 ? 0 : Number((count / of).toFixed(4)));

    return [...bySpec.values()]
      .map((spec) => ({
        ...spec,
        share: ratio(spec.count, classified),
        heroTalents: spec.heroTalents
          .map((tree) => ({ ...tree, share: ratio(tree.count, spec.heroTalentsClassified) }))
          .sort((a, b) => b.count - a.count),
      }))
      .sort((a, b) => b.count - a.count);
  }

  private count(
    family: RatingFamily,
    seasonId: number,
    region: Region,
    minRating: number,
  ): Promise<Counted> {
    return (SPEC_SPLIT_FAMILIES as readonly string[]).includes(family)
      ? this.countSpecSplit(family, seasonId, region, minRating)
      : this.countCore(family, seasonId, region, minRating);
  }

  /**
   * Shuffle and blitz: class and spec come from the bracket key, so they are
   * always known. The hero tree has to be the one from *that spec's* loadout —
   * `profile.heroTalentTree` belongs to whichever spec the character is
   * currently playing, and using it here credits a Fury warrior's Mountain Thane
   * to the Arms ladder, a pairing the game does not allow.
   */
  private async countSpecSplit(
    family: RatingFamily,
    seasonId: number,
    region: Region,
    minRating: number,
  ): Promise<Counted> {
    const rows = await this.characters
      .aggregate<{ _id: { bracket: string; heroTalent: HeroTalentRef | null }; count: number }>(
        [
          { $match: { seasonId, region } },
          {
            $project: {
              ratings: { $objectToArray: '$ratings' },
              loadouts: { $ifNull: ['$profile.talentLoadouts', []] },
            },
          },
          { $unwind: '$ratings' },
          {
            $match: {
              'ratings.k': { $regex: `^${family}-` },
              'ratings.v': { $gte: minRating },
            },
          },
          {
            // "shuffle-hunter-beastmastery" -> "beastmastery". Class and spec
            // slugs never contain a hyphen, so the third part is the spec.
            $addFields: {
              specSlug: { $arrayElemAt: [{ $split: ['$ratings.k', '-'] }, 2] },
            },
          },
          {
            $addFields: {
              heroTalent: {
                $first: {
                  $map: {
                    input: {
                      $filter: {
                        input: '$loadouts',
                        cond: {
                          $eq: [
                            {
                              $replaceAll: {
                                input: { $toLower: '$$this.spec.name' },
                                find: ' ',
                                replacement: '',
                              },
                            },
                            '$specSlug',
                          ],
                        },
                      },
                    },
                    in: '$$this.heroTalentTree',
                  },
                },
              },
            },
          },
          {
            $group: {
              _id: { bracket: '$ratings.k', heroTalent: '$heroTalent' },
              count: { $sum: 1 },
            },
          },
        ],
        { allowDiskUse: true },
      )
      .toArray();

    const tallies: Tally[] = [];
    let total = 0;

    for (const row of rows) {
      // "shuffle-demonhunter-havoc" -> class "demonhunter", spec "havoc".
      const [className, specName] = row._id.bracket.slice(family.length + 1).split('-');
      // Counted only once the key has parsed. The `^family-` match also accepts
      // "shuffle-overall", which has no third segment, and counting it before
      // the check inflated `total` — which is returned as `classified` — with
      // rows that produced no tally at all.
      if (!className || !specName) continue;

      total += row.count;

      tallies.push({
        class: className,
        spec: specName,
        heroTalent: row._id.heroTalent ?? null,
        count: row.count,
      });
    }

    return { total, classified: total, tallies };
  }

  /**
   * 2v2, 3v3 and rbg: one rating per character, so class, spec and hero tree all
   * come from the enriched profile. Characters without one count toward `total`
   * but not `classified`, which is what says how trustworthy the shares are.
   */
  private async countCore(
    family: RatingFamily,
    seasonId: number,
    region: Region,
    minRating: number,
  ): Promise<Counted> {
    const rows = await this.characters
      .aggregate<{
        _id: { class?: string; spec?: string; heroTalent: HeroTalentRef | null };
        count: number;
      }>([
        { $match: { seasonId, region, [`ratings.${family}`]: { $gte: minRating } } },
        {
          $group: {
            _id: {
              class: '$profile.class.name',
              spec: '$profile.spec.name',
              heroTalent: '$profile.heroTalentTree',
            },
            count: { $sum: 1 },
          },
        },
      ])
      .toArray();

    const tallies: Tally[] = [];
    let total = 0;
    let classified = 0;

    for (const row of rows) {
      total += row.count;
      if (!row._id.class || !row._id.spec) continue;

      classified += row.count;
      tallies.push({
        class: toSlug(row._id.class),
        spec: toSlug(row._id.spec),
        heroTalent: row._id.heroTalent ?? null,
        count: row.count,
      });
    }

    return { total, classified, tallies };
  }
}
