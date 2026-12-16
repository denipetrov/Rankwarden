/**
 * One faction at one cutoff.
 *
 * `minScore` is the figure a player is measured against: the lowest Mythic+
 * score that reaches this cutoff. The population fields say how many characters
 * are at or above it, and out of how many — the size of the faction's ladder in
 * that region, which is also what makes a percentile cutoff meaningful.
 *
 * Fields are nullable because a faction too small to compute a quantile for is
 * reported without one, rather than left out.
 */
export interface MplusCutoffBand {
  /** The quantile reached, 0–1: 0.999 for the top 0.1%. */
  quantile: number | null;
  minScore: number | null;
  populationCount: number | null;
  /** `populationCount / totalPopulation`, 0–1, as Raider.io computes it. */
  populationFraction: number | null;
  totalPopulation: number | null;
}

/**
 * One cutoff, per faction.
 *
 * `score` is the title's own threshold — 2000 for Keystone Master — and is null
 * for the percentile cutoffs, which have no fixed score. `all` is both factions
 * together, and is the figure to show unless a faction is being compared.
 */
export interface MplusCutoff {
  score: number | null;
  alliance: MplusCutoffBand | null;
  horde: MplusCutoffBand | null;
  all: MplusCutoffBand | null;
}

/**
 * Title and percentile cutoffs for one season in one region.
 *
 * Stored on the season's catalogue document under `cutoffs.<region>`, beside
 * the archive marker, so a season carries everything known about it.
 *
 * A tier the season did not award is **absent**, not null: Raider.io reports
 * `keystoneMyth` as null for every season before Midnight, and Taiwan's
 * `season-sl-4` has no Hero, Legend or Myth cutoff at all. Absent therefore
 * means "this season had no such title in this region", which is what a reader
 * needs to know.
 */
export interface MplusSeasonCutoffs {
  /**
   * `ok` — cutoffs were read. Re-read every pass while the season is live, and
   * never again once it is archived.
   * `missing` — Raider.io has none for this season (404). Never asked again:
   * no season before `season-sl-3` has any.
   * `failed` — the request failed and will be tried again on a later tick.
   * `unavailable` — it kept failing and is given up on. `cn` answers 500 rather
   * than 404 for every season before `season-df-4`, so without this the archive
   * would ask again on every tick, for ever.
   */
  status: 'ok' | 'missing' | 'failed' | 'unavailable';
  /** Raider.io's own timestamp for the figures, when it gave one. */
  updatedAt: Date | null;
  /**
   * Title cutoffs, keyed as Raider.io names them (`keystoneExplorer` …
   * `keystoneMyth`), lowest score first. Whichever tiers the payload carries:
   * none is listed in code, so a title Raider.io adds is stored as it comes.
   * Absent tiers are left out.
   */
  keystones: Record<string, MplusCutoff>;
  /**
   * Percentile cutoffs, keyed as Raider.io names them, highest first: `p999`
   * is the top 0.1% (a title), `p990` the top 1% (a title), and whatever
   * else it serves (`p900`, `p750`, `p600` today).
   */
  quantiles: Record<string, MplusCutoff>;
  fetchedAt: Date;
  /** Failed attempts so far; 0 once read. */
  attempts: number;
  lastError?: string;
  /**
   * Written by the archive's final read of a finished season, as opposed to a
   * live pass. Only a finalised record is ever "settled": a live season's
   * cutoffs are read again on every pass whatever the last answer was, because
   * a 404 in a season's first days or a run of 503s says nothing about the
   * figures that season will end with. The attempt cap applies to final reads
   * only.
   */
  finalised?: boolean;
}
