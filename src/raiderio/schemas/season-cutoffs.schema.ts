import { z } from 'zod';

/**
 * One faction's standing at a cutoff: the score that reaches it, and how many
 * characters are at or above it.
 *
 * Every numeric field is `nullish`, because a faction with too few characters
 * to compute a quantile is reported as `null` rather than omitted — Taiwan and
 * Korea both have seasons like that.
 */
const cutoffBandSchema = z.object({
  quantile: z.number().nullish(),
  quantileMinValue: z.number().nullish(),
  quantilePopulationCount: z.number().nullish(),
  quantilePopulationFraction: z.number().nullish(),
  totalPopulationCount: z.number().nullish(),
});

/**
 * One cutoff, per faction.
 *
 * `score` is the title's own threshold (2000 for Keystone Master) and is absent
 * from the percentile cutoffs, which have no fixed score.
 */
const cutoffEntrySchema = z.object({
  score: z.number().nullish(),
  alliance: cutoffBandSchema.nullish(),
  horde: cutoffBandSchema.nullish(),
  all: cutoffBandSchema.nullish(),
});

/**
 * How Raider.io names the two kinds of cutoff in the payload: a title tier is
 * `keystone<Title>` (`keystoneMaster`, `keystoneMyth`), a percentile is
 * `p<per-mille>` (`p999` the top 0.1%, `p990` the top 1%). Which tiers and
 * percentiles exist is read from each payload, never listed here: a title added
 * in a later season (`keystoneMyth` arrived with Midnight) is stored without a
 * new build.
 */
const TIER_KEY = /^keystone[A-Z]\w*$/;
const QUANTILE_KEY = /^p\d+$/;

/**
 * `mythic-plus/season-cutoffs` for one season and region, with its cutoffs
 * gathered by kind.
 *
 * The payload carries much more than cutoffs — `graphData`, `allTimed2..29`,
 * per-faction colours, the region — which is ignored. Every key named like a
 * tier or a percentile must be a cutoff, or `null` for a season that had no
 * such title; anything else fails the parse, as a malformed known key did when
 * the keys were listed.
 */
export const seasonCutoffsSchema = z.object({
  cutoffs: z
    .object({ updatedAt: z.string().nullish() })
    .catchall(z.unknown())
    .transform((payload, ctx) => {
      const tiers: Record<string, SeasonCutoffEntry | null> = {};
      const quantiles: Record<string, SeasonCutoffEntry | null> = {};

      for (const [key, value] of Object.entries(payload)) {
        const into = TIER_KEY.test(key) ? tiers : QUANTILE_KEY.test(key) ? quantiles : null;
        if (!into) continue;

        const entry = cutoffEntrySchema.nullish().safeParse(value);
        if (!entry.success) {
          for (const issue of entry.error.issues) {
            ctx.addIssue({ code: 'custom', message: issue.message, path: [key, ...issue.path] });
          }
          continue;
        }
        into[key] = entry.data ?? null;
      }

      return { updatedAt: payload.updatedAt ?? null, tiers, quantiles };
    }),
});

export type SeasonCutoffs = z.infer<typeof seasonCutoffsSchema>['cutoffs'];
export type SeasonCutoffEntry = z.infer<typeof cutoffEntrySchema>;
export type SeasonCutoffBand = z.infer<typeof cutoffBandSchema>;
