import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { RunLogger } from '@denipetrov/spirit-link/logging';

import type { Region } from '../blizzard/blizzard.constants.js';
import { ItemApi } from '../blizzard/item.api.js';
import type { Env } from '../config/env.schema.js';
import {
  ENSEMBLE_SEARCH,
  gladiatorSet,
  gladiatorSetSeasons,
  seasonLookup,
} from './gladiator-sets.js';
import type { GearDocument } from './gear.entity.js';
import { GearRepository } from './gear.repository.js';

/** What a run found and did. */
export interface GearRefreshResult {
  /** Gladiator and Elite sets Blizzard lists. */
  listed: number;
  /** Of those, read and stored for the first time. */
  added: number;
  /** Stored sets whose seasons changed this run (a season's achievements stored since). */
  updated: number;
  /**
   * Sets with no season: none of their seasons' achievements are stored yet,
   * or they name none ("Ensemble: Gladiator's Ragged Armor").
   */
  unplaced: number;
  /** Listed sets Blizzard would not serve (404); tried again next run. */
  missing: number;
}

/**
 * Keeps `gear` in step with Blizzard's PvP Gladiator and Elite sets.
 *
 * Each run walks the item search for every ensemble (`ItemApi.searchByName`,
 * about three requests), keeps the Gladiator and Elite sets, and reads each
 * one `gear` does not hold (one request: its classes and Blizzard's
 * description). A set's seasons come from its prefix and its description,
 * matched against the seasons whose achievements are stored
 * (`gladiatorSetSeasons`). They are worked
 * out again for every stored set on every run, from what is stored alone (no
 * request), so a season whose achievements arrive later is added then.
 * Static data, so the first configured region serves all.
 */
@Injectable()
export class GearService {
  private readonly logger = new RunLogger(GearService.name);
  private readonly region: Region;
  private running = false;

  constructor(
    config: ConfigService<Env, true>,
    private readonly items: ItemApi,
    private readonly repository: GearRepository,
  ) {
    this.region = config.get('BLIZZARD_REGIONS', { infer: true })[0];
  }

  /** Whether a run is in progress. */
  get isRunning(): boolean {
    return this.running;
  }

  /** One run. Returns null when one is already in progress. */
  async refresh(): Promise<GearRefreshResult | null> {
    if (this.running) return null;
    this.running = true;

    try {
      return await this.run();
    } finally {
      this.running = false;
    }
  }

  private async run(): Promise<GearRefreshResult> {
    const listed = (await this.items.searchByName(this.region, ENSEMBLE_SEARCH)).flatMap((hit) => {
      const set = gladiatorSet(hit.name);
      return set ? [{ ...hit, elite: set.elite }] : [];
    });
    const stored = await this.repository.sets();
    const known = new Set(stored.map((set) => set.id));
    const lookup = seasonLookup(await this.repository.seasonNames());

    const now = new Date();
    const added: GearDocument[] = [];
    let missing = 0;
    for (const hit of listed.filter((entry) => !known.has(entry.id))) {
      const item = await this.items.getItem(this.region, hit.id);
      if (!item) {
        missing++;
        continue;
      }

      const description = item.preview_item?.name_description?.display_string ?? null;
      added.push({
        id: item.id,
        type: hit.elite ? 'elite-set' : 'gladiator-set',
        name: item.name,
        classes: (item.preview_item?.requirements?.playable_classes?.links ?? []).map(
          ({ id, name }) => ({ id, name }),
        ),
        seasonIds: gladiatorSetSeasons({ name: item.name, description }, lookup),
        description,
        addedAt: now,
      });
    }
    await this.repository.insert(added);

    // Stored sets, again: a season whose achievements were stored since adds to them.
    const changed = new Map<number, number[]>();
    for (const set of stored) {
      const seasonIds = gladiatorSetSeasons(set, lookup);
      if (seasonIds.join() !== (set.seasonIds ?? []).join()) changed.set(set.id, seasonIds);
    }
    const updated = await this.repository.setSeasons(changed);

    const seasonsOf = new Map([
      ...stored.map((set) => [set.id, changed.get(set.id) ?? set.seasonIds ?? []] as const),
      ...added.map((set) => [set.id, set.seasonIds] as const),
    ]);
    const result = {
      listed: listed.length,
      added: added.length,
      updated,
      unplaced: [...seasonsOf.values()].filter((seasons) => seasons.length === 0).length,
      missing,
    };
    this.logger.log(
      `Gladiator sets: ${result.listed} listed, ${result.added} new, ${result.updated} with seasons ` +
        `updated, ${result.unplaced} waiting for their seasons' achievements` +
        (missing > 0 ? `, ${missing} not served (retried next run)` : ''),
    );

    return result;
  }
}
