import type {
  SeasonCutoffBand,
  SeasonCutoffEntry,
  SeasonCutoffs,
} from '../raiderio/schemas/season-cutoffs.schema.js';
import type {
  MplusCutoff,
  MplusCutoffBand,
  MplusSeasonCutoffs,
} from './entities/mplus-cutoffs.entity.js';

function toBand(band: SeasonCutoffBand | null | undefined): MplusCutoffBand | null {
  if (!band) return null;

  return {
    quantile: band.quantile ?? null,
    minScore: band.quantileMinValue ?? null,
    populationCount: band.quantilePopulationCount ?? null,
    populationFraction: band.quantilePopulationFraction ?? null,
    totalPopulation: band.totalPopulationCount ?? null,
  };
}

/**
 * One cutoff, or null when the season had none.
 *
 * A cutoff with no faction at all counts as none: Raider.io reports a tier that
 * did not exist as `null`, and one with every faction empty says the same thing
 * in a different shape.
 */
function toCutoff(entry: SeasonCutoffEntry | null | undefined): MplusCutoff | null {
  if (!entry) return null;

  const cutoff: MplusCutoff = {
    score: entry.score ?? null,
    alliance: toBand(entry.alliance),
    horde: toBand(entry.horde),
    all: toBand(entry.all),
  };

  if (!cutoff.alliance && !cutoff.horde && !cutoff.all) return null;

  return cutoff;
}

/** Raider.io's `Mon Jan 19 2026 22:41:01 GMT+0000 (…)`, or null if unparseable. */
function toDate(value: string | null | undefined): Date | null {
  if (!value) return null;

  const at = Date.parse(value);

  return Number.isFinite(at) ? new Date(at) : null;
}

/**
 * The cutoffs of one kind that the season awarded, in the order given, each
 * under its own name. Tiers the season did not award are left out entirely
 * (see `MplusSeasonCutoffs`).
 */
function awarded(
  entries: Record<string, SeasonCutoffEntry | null>,
  order: (left: [string, MplusCutoff], right: [string, MplusCutoff]) => number,
): Record<string, MplusCutoff> {
  const kept = Object.entries(entries).flatMap(([name, entry]) => {
    const cutoff = toCutoff(entry);
    return cutoff ? [[name, cutoff] as [string, MplusCutoff]] : [];
  });

  return Object.fromEntries(kept.sort(order));
}

/** The per-mille a percentile is named by: `p999` → 999. */
const perMille = (name: string) => Number(name.slice(1));

/**
 * The cutoffs a season and region are stored with.
 *
 * Every title tier and every percentile the payload carries, as the schema
 * gathered them by name: none is listed here. Tiers go lowest score first
 * (Explorer … Myth, a tier with no score last), percentiles highest first
 * (`p999`, `p990`, …). The rest of the payload (`graphData`, the count of
 * every timed key from +2 to +29) is not stored.
 */
export function toSeasonCutoffs(cutoffs: SeasonCutoffs, fetchedAt: Date): MplusSeasonCutoffs {
  return {
    status: 'ok',
    updatedAt: toDate(cutoffs.updatedAt),
    keystones: awarded(
      cutoffs.tiers,
      ([, left], [, right]) => (left.score ?? Infinity) - (right.score ?? Infinity),
    ),
    quantiles: awarded(cutoffs.quantiles, ([left], [right]) => perMille(right) - perMille(left)),
    fetchedAt,
    attempts: 0,
  };
}
