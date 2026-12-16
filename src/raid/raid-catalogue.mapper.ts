import type { StaticRaid } from '../raiderio/schemas/raid-static-data.schema.js';
import type { CataloguedBoss } from './boss.repository.js';
import type { CataloguedRaid } from './raid-catalogue.repository.js';
import { toDates } from '../common/utils/dates.js';

/** A static-data raid as the catalogue stores it. */
export function toRaidDocument(
  raid: StaticRaid,
  expansionId: number,
  catalogueUpdatedAt: Date,
): CataloguedRaid {
  return {
    id: raid.id,
    slug: raid.slug,
    name: raid.name,
    shortName: raid.short_name ?? null,
    icon: raid.icon ?? null,
    expansionId,
    starts: toDates(raid.starts),
    ends: toDates(raid.ends),
    encounters: (raid.encounters ?? []).map((encounter) => ({
      id: encounter.id,
      slug: encounter.slug,
      name: encounter.name,
    })),
    catalogueUpdatedAt,
  };
}

/** The bosses of a static-data raid, as `bosses` stores them before any board. */
export function toBossDocuments(raid: StaticRaid, catalogueUpdatedAt: Date): CataloguedBoss[] {
  return (raid.encounters ?? []).map((encounter) => ({
    id: encounter.id,
    raidId: raid.id,
    raidSlug: raid.slug,
    name: encounter.name,
    slug: encounter.slug,
    catalogueUpdatedAt,
  }));
}
