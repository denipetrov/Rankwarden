/** A date from a string `Date.parse` reads, or null for none or one it cannot. */
export function toDate(value: string | null | undefined): Date | null {
  if (!value) return null;

  const at = Date.parse(value);

  return Number.isFinite(at) ? new Date(at) : null;
}

/** Parses a keyed map of timestamps, dropping any entry that is not a date. */
export function toDates(values: Record<string, string> | null | undefined): Record<string, Date> {
  const dates: Record<string, Date> = {};

  for (const [key, value] of Object.entries(values ?? {})) {
    const at = toDate(value);
    if (at) dates[key] = at;
  }

  return dates;
}
