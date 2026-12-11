import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { RunLogger } from '@denipetrov/spirit-link/logging';

import { AchievementApi } from '../blizzard/achievement.api.js';
import type { Region } from '../blizzard/blizzard.constants.js';
import { ItemApi } from '../blizzard/item.api.js';
import { JournalApi } from '../blizzard/journal.api.js';
import type { Achievement, AchievementRef } from '../blizzard/schemas/achievement.schema.js';
import type {
  JournalEncounter,
  JournalInstance,
  JournalRef,
} from '../blizzard/schemas/journal.schema.js';
import type { Env } from '../config/env.schema.js';
import type { SeasonAchievement } from '../rewards/season-achievement.entity.js';
import { distinctRewards, toSeasonAchievement } from '../rewards/season-achievements.js';
import { SeasonAchievementsService } from '../rewards/season-achievements.service.js';
import type { RaidMountDrop, RaidRewards } from './raid-rewards.entity.js';
import {
  journalInstancesFor,
  mountOfItem,
  namesMatch,
  namesRaid,
  raidFeats,
  raidHasEnded,
} from './raid-rewards.js';
import { RaidRewardsRepository, type RaidForRewards } from './raid-rewards.repository.js';

/** What a run did. */
export interface RaidRewardsResult {
  /** Raids read: never read before, still running, or unmatched last time. */
  raids: number;
  /** Of those, the ones no Adventure Guide raid matched, by slug. */
  missing: string[];
  /** Reward-bearing achievements, feats and mount drops stored, over all raids read. */
  achievements: number;
  feats: number;
  mounts: number;
}

/**
 * Everything one run reads more than once, read once: the Adventure Guide,
 * each boss's loot, the mount items, each achievement.
 */
class RunCache {
  journalRaids?: JournalRef[];
  readonly instances = new Map<number, JournalInstance | null>();
  readonly encounters = new Map<number, JournalEncounter | null>();
  mountItems?: Set<number>;
  readonly achievements = new Map<number, Achievement | null>();
}

/**
 * Keeps `raids.rewards` in step with Blizzard: what each raid awards.
 *
 * Raider.io's raids carry none of Blizzard's ids, so each is found in
 * Blizzard's Adventure Guide (`journal-expansion` → raids) by name, or for a
 * tier Raider.io lists as one raid, by its bosses (`journalInstancesFor`).
 * From there:
 *
 * - **Mounts**: each boss's loot (`journal-encounter`) that is a mount's item
 *   (Blizzard's item class for mounts, `ItemApi.searchMounts`), read for its
 *   Use spell, which is named as the mount (`mountOfItem`); the mount's model
 *   and image as a season's.
 * - **Achievements**: the raid category its achievements sit in is found from
 *   one that names the raid or a boss; every achievement there is read, and
 *   kept when its name or description names the raid and it awards something
 *   ("Mythic: Ula'tek" → "Title: Venom's End"). Same shape as a season's.
 * - **Feats**: "Ahead of the Curve: <boss>" and "Cutting Edge: <boss>" in the
 *   achievement index, for the raid's bosses.
 *
 * A raid is read until it has ended (`finalised`); the first run reads every
 * raid, about a thousand requests, and later runs only the running ones.
 * Static data, so the first configured region serves all.
 */
@Injectable()
export class RaidRewardsService {
  private readonly logger = new RunLogger(RaidRewardsService.name);
  private readonly region: Region;
  private running = false;

  constructor(
    config: ConfigService<Env, true>,
    private readonly journal: JournalApi,
    private readonly achievementsApi: AchievementApi,
    private readonly items: ItemApi,
    private readonly seasonAchievements: SeasonAchievementsService,
    private readonly repository: RaidRewardsRepository,
  ) {
    this.region = config.get('BLIZZARD_REGIONS', { infer: true })[0];
  }

  get isRunning(): boolean {
    return this.running;
  }

  /** One run. Returns null when one is already in progress. Failures propagate; what was stored stays. */
  async refresh(now = new Date()): Promise<RaidRewardsResult | null> {
    if (this.running) return null;
    this.running = true;

    try {
      const result: RaidRewardsResult = {
        raids: 0,
        missing: [],
        achievements: 0,
        feats: 0,
        mounts: 0,
      };
      const due = await this.repository.due();
      const cache = new RunCache();

      for (const raid of due) {
        const rewards = await this.read(raid, cache, now);
        await this.repository.record(raid.id, rewards);

        result.raids += 1;
        if (rewards.status === 'missing') result.missing.push(raid.slug);
        result.achievements += rewards.achievements.length;
        result.feats += rewards.feats.length;
        result.mounts += rewards.mounts.length;
      }

      this.logger.log(
        `Raid rewards: ${result.raids} raid(s) read, ${result.achievements} achievement reward(s), ` +
          `${result.feats} feat(s), ${result.mounts} mount drop(s)` +
          (result.missing.length > 0
            ? `; not in Blizzard's Adventure Guide: ${result.missing.join(', ')}`
            : ''),
      );

      return result;
    } finally {
      this.running = false;
    }
  }

  private async read(raid: RaidForRewards, cache: RunCache, now: Date): Promise<RaidRewards> {
    const instances = await this.instancesOf(raid, cache);
    if (instances.length === 0) {
      return {
        status: 'missing',
        journalInstanceIds: [],
        achievements: [],
        feats: [],
        mounts: [],
        fetchedAt: now,
        finalised: false,
      };
    }

    const bosses = instances.flatMap((instance) => instance.encounters);
    const index = await this.achievementsApi.getAchievementIndex(this.region);

    return {
      status: 'ok',
      journalInstanceIds: instances.map((instance) => instance.id),
      achievements: await this.achievementsOf(instances, bosses, index, cache),
      feats: raidFeats(
        index,
        bosses.map((boss) => boss.name),
      ),
      mounts: await this.mountsOf(raid, bosses, cache),
      fetchedAt: now,
      finalised: raidHasEnded(raid.ends, now),
    };
  }

  /** The Adventure Guide raids the raid is, read with their bosses. */
  private async instancesOf(raid: RaidForRewards, cache: RunCache): Promise<JournalInstance[]> {
    const refs = await this.journalRaids(cache);
    let ids = journalInstancesFor(raid, refs);

    if (ids.length === 0) {
      // No name matched: a tier listed as one raid. Its bosses need every
      // Adventure Guide raid's, read once a run.
      const all = [];
      for (const ref of refs) {
        const instance = await this.instance(ref.id, cache);
        if (instance) all.push(instance);
      }
      ids = journalInstancesFor(raid, all);
    }

    const instances = [];
    for (const id of ids) {
      const instance = await this.instance(id, cache);
      if (instance) instances.push(instance);
    }

    return instances;
  }

  /** Every raid of every expansion in the Adventure Guide, by id and name. */
  private async journalRaids(cache: RunCache): Promise<JournalRef[]> {
    if (cache.journalRaids) return cache.journalRaids;

    const raids = new Map<number, JournalRef>();
    for (const tier of await this.journal.getExpansionIndex(this.region)) {
      const expansion = await this.journal.getExpansion(this.region, tier.id);
      for (const raid of expansion?.raids ?? []) raids.set(raid.id, raid);
    }
    cache.journalRaids = [...raids.values()];

    return cache.journalRaids;
  }

  private async instance(id: number, cache: RunCache): Promise<JournalInstance | null> {
    if (!cache.instances.has(id)) {
      cache.instances.set(id, await this.journal.getInstance(this.region, id));
    }
    return cache.instances.get(id)!;
  }

  /** The mounts the bosses drop: their loot that is a mount's item. */
  private async mountsOf(
    raid: RaidForRewards,
    bosses: readonly JournalRef[],
    cache: RunCache,
  ): Promise<RaidMountDrop[]> {
    cache.mountItems ??= new Set(
      (await this.items.searchMounts(this.region)).map((item) => item.id),
    );
    const mountIndex = await this.achievementsApi.getMountIndex(this.region);
    const drops: RaidMountDrop[] = [];

    for (const boss of bosses) {
      if (!cache.encounters.has(boss.id)) {
        cache.encounters.set(boss.id, await this.journal.getEncounter(this.region, boss.id));
      }
      const loot = cache.encounters.get(boss.id)?.items ?? [];

      for (const { item } of loot) {
        if (!cache.mountItems.has(item.id)) continue;
        if (drops.some((drop) => drop.item.id === item.id)) continue;

        const read = await this.items.getItem(this.region, item.id);
        const spellNames = (read?.preview_item?.spells ?? []).flatMap((use) =>
          use.spell ? [use.spell.name] : [],
        );
        const mountId = mountOfItem({ name: item.name, spellNames }, mountIndex);
        const mount =
          mountId === null
            ? null
            : {
                id: mountId,
                name: mountIndex.find((entry) => entry.id === mountId)!.name,
                ...(await this.seasonAchievements.mountLook(this.region, mountId)),
              };

        drops.push({
          encounterId: raid.encounters.find((ours) => namesMatch(ours.name, boss.name))?.id ?? null,
          encounterName: boss.name,
          item: { id: item.id, name: item.name },
          mount,
        });
      }
    }

    return drops;
  }

  /**
   * The raid's achievements that award something. Its expansion's raid
   * category is found from an achievement named for the raid (or one of its
   * bosses), and every achievement there that names the raid is kept.
   */
  private async achievementsOf(
    instances: readonly JournalInstance[],
    bosses: readonly JournalRef[],
    index: readonly AchievementRef[],
    cache: RunCache,
  ): Promise<SeasonAchievement[]> {
    const raidNames = instances.map((instance) => instance.name);
    const categoryId = await this.categoryOf(raidNames, bosses, index, cache);
    if (categoryId === null) return [];

    const category = await this.achievementsApi.getAchievementCategory(this.region, categoryId);
    const mounts = new Map(
      (await this.achievementsApi.getMountIndex(this.region)).map((mount) => [
        mount.name,
        mount.id,
      ]),
    );
    const found: SeasonAchievement[] = [];

    for (const ref of category?.achievements ?? []) {
      const achievement = await this.achievement(ref.id, cache);
      if (!achievement || !namesRaid(achievement, raidNames)) continue;

      const entry = toSeasonAchievement(achievement, mounts);
      if (!entry) continue;
      if (entry.mount) {
        entry.mount = {
          ...entry.mount,
          ...(await this.seasonAchievements.mountLook(this.region, entry.mount.id)),
        };
      }
      found.push(entry);
    }

    return distinctRewards(found);
  }

  /**
   * The category of the raid's achievements: that of an achievement named as
   * the raid ("The Venomous Abyss"), else of one ending in a boss's name
   * ("Mythic: Ula'tek"). Feats sit in a category of their own and are passed by.
   */
  private async categoryOf(
    raidNames: readonly string[],
    bosses: readonly JournalRef[],
    index: readonly AchievementRef[],
    cache: RunCache,
  ): Promise<number | null> {
    const feats = new Set(
      raidFeats(
        index,
        bosses.map((boss) => boss.name),
      ).map((feat) => feat.achievementId),
    );
    const named = index.filter(
      (entry) => !feats.has(entry.id) && raidNames.some((name) => namesMatch(entry.name, name)),
    );
    const byBoss = index.filter(
      (entry) => !feats.has(entry.id) && bosses.some((boss) => namesMatch(entry.name, boss.name)),
    );

    for (const ref of [...named, ...byBoss]) {
      const categoryId = (await this.achievement(ref.id, cache))?.category?.id;
      if (categoryId !== undefined) return categoryId;
    }

    return null;
  }

  private async achievement(id: number, cache: RunCache): Promise<Achievement | null> {
    if (!cache.achievements.has(id)) {
      cache.achievements.set(id, await this.achievementsApi.getAchievement(this.region, id));
    }
    return cache.achievements.get(id)!;
  }
}
