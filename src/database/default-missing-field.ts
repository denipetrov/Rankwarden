import type { MongoService } from './mongo.service.js';

/**
 * Sets `field` to `value` on every document of `collections` that lacks it,
 * and returns how many changed. For a field added to documents written before
 * it existed: run at boot, it finds nothing to change after the first time.
 */
export async function defaultMissingField(
  mongo: MongoService,
  collections: readonly string[],
  field: string,
  value: unknown,
): Promise<number> {
  let defaulted = 0;

  for (const name of collections) {
    const result = await mongo
      .collection(name)
      .updateMany({ [field]: { $exists: false } }, { $set: { [field]: value } });
    defaulted += result.modifiedCount;
  }

  return defaulted;
}
