/**
 * A map of each key to its value, leaving out every key given two different
 * values: a key that clashes is not guessed at. A key given the same value
 * twice is kept.
 */
export function uniqueMap<K, V>(pairs: Iterable<readonly [K, V]>): Map<K, V> {
  const found = new Map<K, V>();
  const clashing = new Set<K>();

  for (const [key, value] of pairs) {
    if (found.has(key) && found.get(key) !== value) clashing.add(key);
    found.set(key, value);
  }
  for (const key of clashing) found.delete(key);

  return found;
}
