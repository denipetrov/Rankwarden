/**
 * The rule a finished Mythic+ season's figures read from upstream share — its
 * cutoffs (Raider.io) and its rewards (Blizzard). A live season is read on
 * every pass and never settled; once the season is archived it is read once
 * more, `finalised`, and then left alone, or given up on after a few failures.
 */

/**
 * Final reads before a finished season's figures are given up on.
 *
 * Three, because the failure this guards against is not transient: `cn` answers
 * 500 — not 404 — for every season before `season-df-4`, so without a cap the
 * archive would ask again on every tick for ever. Three still absorbs a real
 * outage across three ticks. A live season has no cap: it is read every pass.
 */
export const MAX_FINAL_ATTEMPTS = 3;

/** What either record keeps of its reads. */
interface FinalRead {
  status: string;
  attempts?: number;
  finalised?: boolean;
}

/**
 * Finally read, known absent, or given up on: anything but "ask again". Only
 * the archive's final read settles a record; nothing a live pass wrote does.
 */
export function isSettled(read: FinalRead | undefined): boolean {
  return read?.finalised === true && read.status !== 'failed';
}

/**
 * The attempt a failed read was. Counted afresh when the archive takes over
 * from the live passes: the cap is for final reads, and live failures say
 * nothing about them.
 */
export function failedAttempt(stored: FinalRead | undefined, final: boolean): number {
  return (stored?.finalised === final ? (stored?.attempts ?? 0) : 0) + 1;
}

/** A failed read's status: given up on only after the last final attempt. */
export function failureStatus(final: boolean, attempts: number): 'failed' | 'unavailable' {
  return final && attempts >= MAX_FINAL_ATTEMPTS ? 'unavailable' : 'failed';
}
