import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { RunLogger } from '@denipetrov/spirit-link/logging';

import type { Region } from '../blizzard/blizzard.constants.js';
import { ItemApi } from '../blizzard/item.api.js';
import type { Env } from '../config/env.schema.js';
import {
  GEAR_SEARCHES,
  gearType,
  gladiatorSet,
  placeGladiatorSets,
  seasonLookup,
} from './gladiator-sets.js';
import type { GearDocument } from './gear.entity.js';
import { GearRepository } from './gear.repository.js';

/** What a run found and did. */
export interface GearRefreshResult {
  /** Gladiator and Elite sets (armor and weapons) Blizzard lists. */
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
 * Each run walks the item search for every ensemble and every arsenal
 * (`ItemApi.searchByName`, about four requests), keeps the Gladiator and Elite
 * sets (armor and weapons), and reads each
 * one `gear` does not hold (one request: its classes and Blizzard's
 * description and Use text). A set's seasons come from its prefix, its
 * description and the sets its Use text names,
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
    const listed = [];
    for (const search of GEAR_SEARCHES) {
      for (const hit of await this.items.searchByName(this.region, search)) {
        const set = gladiatorSet(hit.name);
        if (set) listed.push({ ...hit, type: gearType(set) });
      }
    }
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
      const useText =
        item.preview_item?.spells.find((spell) => spell.description?.startsWith('Use: '))
          ?.description ?? null;
      added.push({
        id: item.id,
        type: hit.type,
        name: item.name,
        classes: (item.preview_item?.requirements?.playable_classes?.links ?? []).map(
          ({ id, name }) => ({ id, name }),
        ),
        seasonIds: [], // placed below, with every stored set
        description,
        useText,
        addedAt: now,
      });
    }
    // Every set placed together, the new and the stored: a season whose
    // achievements were stored since adds to stored sets, and a set with no
    // clue of its own takes the seasons of its prefix's other sets.
    const seasonsOf = placeGladiatorSets([...stored, ...added], lookup);
    for (const set of added) set.seasonIds = seasonsOf.get(set.id) ?? [];
    await this.repository.insert(added);

    const changed = new Map<number, number[]>();
    for (const set of stored) {
      const seasonIds = seasonsOf.get(set.id) ?? [];
      if (seasonIds.join() !== (set.seasonIds ?? []).join()) changed.set(set.id, seasonIds);
    }
    const updated = await this.repository.setSeasons(changed);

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
