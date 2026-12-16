import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { RunLogger } from '@denipetrov/spirit-link/logging';

import { AchievementApi } from '../blizzard/achievement.api.js';
import type { Region } from '../blizzard/blizzard.constants.js';
import { ItemApi } from '../blizzard/item.api.js';
import { staticDataRegion } from '../blizzard/static-data-region.js';
import { JournalApi } from '../blizzard/journal.api.js';
import type { Achievement, AchievementRef } from '../blizzard/schemas/achievement.schema.js';
import type {
  JournalEncounter,
  JournalInstance,
  JournalRef,
} from '../blizzard/schemas/journal.schema.js';
import { mapWithConcurrency } from '../common/utils/concurrency.js';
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
 * each boss's loot, the mount items, each achievement. Reads are kept as
 * promises, so two reads of one id at the same moment share a request.
 */
class RunCache {
  journalRaids?: JournalRef[];
  readonly instances = new Map<number, Promise<JournalInstance | null>>();
  readonly encounters = new Map<number, Promise<JournalEncounter | null>>();
  mountItems?: Set<number>;
  readonly achievements = new Map<number, Promise<Achievement | null>>();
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
  /**
   * Requests in flight for each of the two halves of a raid's read (its
   * achievements, its mounts), which run side by side: half the sweep's
   * `BLIZZARD_CONCURRENCY` each, so the two together stay within it.
   */
  private readonly concurrency: number;
  private running = false;

  constructor(
    config: ConfigService<Env, true>,
    private readonly journal: JournalApi,
    private readonly achievementsApi: AchievementApi,
    private readonly items: ItemApi,
    private readonly seasonAchievements: SeasonAchievementsService,
    private readonly repository: RaidRewardsRepository,
  ) {
    this.region = staticDataRegion(config);
    this.concurrency = Math.max(
      1,
      Math.floor(config.get('BLIZZARD_CONCURRENCY', { infer: true }) / 2),
    );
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
    const [index, mountIndex] = await Promise.all([
      this.achievementsApi.getAchievementIndex(this.region),
      this.achievementsApi.getMountIndex(this.region),
    ]);
    // Independent halves. Both are awaited before either's failure is thrown,
    // so no read outlives the run that started it.
    const [achievements, mounts] = await settled([
      this.achievementsOf(instances, bosses, index, mountIndex, cache),
      this.mountsOf(raid, bosses, mountIndex, cache),
    ]);

    return {
      status: 'ok',
      journalInstanceIds: instances.map((instance) => instance.id),
      achievements,
      feats: raidFeats(
        index,
        bosses.map((boss) => boss.name),
      ),
      mounts,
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
      ids = journalInstancesFor(
        raid,
        await this.instances(
          refs.map((ref) => ref.id),
          cache,
        ),
      );
    }

    return this.instances(ids, cache);
  }

  /** The Adventure Guide raids of these ids that Blizzard serves, in order. */
  private async instances(ids: readonly number[], cache: RunCache): Promise<JournalInstance[]> {
    const read = await mapWithConcurrency(ids, this.concurrency, (id) => this.instance(id, cache));
    return read.filter((instance): instance is JournalInstance => instance !== null);
  }

  /** Every raid of every expansion in the Adventure Guide, by id and name. */
  private async journalRaids(cache: RunCache): Promise<JournalRef[]> {
    if (cache.journalRaids) return cache.journalRaids;

    const tiers = await this.journal.getExpansionIndex(this.region);
    const expansions = await mapWithConcurrency(tiers, this.concurrency, (tier) =>
      this.journal.getExpansion(this.region, tier.id),
    );
    // In index order, as one at a time read them: a raid listed by two
    // expansions keeps the later one's entry.
    const raids = new Map<number, JournalRef>();
    for (const expansion of expansions) {
      for (const raid of expansion?.raids ?? []) raids.set(raid.id, raid);
    }
    cache.journalRaids = [...raids.values()];

    return cache.journalRaids;
  }

  private instance(id: number, cache: RunCache): Promise<JournalInstance | null> {
    let read = cache.instances.get(id);
    if (!read) {
      read = this.journal.getInstance(this.region, id);
      cache.instances.set(id, read);
    }
    return read;
  }

  private encounter(id: number, cache: RunCache): Promise<JournalEncounter | null> {
    let read = cache.encounters.get(id);
    if (!read) {
      read = this.journal.getEncounter(this.region, id);
      cache.encounters.set(id, read);
    }
    return read;
  }

  /** The mounts the bosses drop: their loot that is a mount's item. */
  private async mountsOf(
    raid: RaidForRewards,
    bosses: readonly JournalRef[],
    mountIndex: readonly AchievementRef[],
    cache: RunCache,
  ): Promise<RaidMountDrop[]> {
    cache.mountItems ??= new Set(
      (await this.items.searchMounts(this.region)).map((item) => item.id),
    );
    const mountItems = cache.mountItems;
    const encounters = await mapWithConcurrency(bosses, this.concurrency, (boss) =>
      this.encounter(boss.id, cache),
    );

    // Each mount item once, under the first boss (in journal order) that drops it.
    const seen = new Set<number>();
    const candidates: { boss: JournalRef; item: { id: number; name: string } }[] = [];
    bosses.forEach((boss, at) => {
      for (const { item } of encounters[at]?.items ?? []) {
        if (!mountItems.has(item.id) || seen.has(item.id)) continue;
        seen.add(item.id);
        candidates.push({ boss, item });
      }
    });

    return mapWithConcurrency(candidates, this.concurrency, async ({ boss, item }) => {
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

      return {
        encounterId: raid.encounters.find((ours) => namesMatch(ours.name, boss.name))?.id ?? null,
        encounterName: boss.name,
        item: { id: item.id, name: item.name },
        mount,
      };
    });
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
    mountIndex: readonly AchievementRef[],
    cache: RunCache,
  ): Promise<SeasonAchievement[]> {
    const raidNames = instances.map((instance) => instance.name);
    const categoryId = await this.categoryOf(raidNames, bosses, index, cache);
    if (categoryId === null) return [];

    const category = await this.achievementsApi.getAchievementCategory(this.region, categoryId);
    const mounts = new Map(mountIndex.map((mount) => [mount.name, mount.id]));

    const found = await mapWithConcurrency(
      category?.achievements ?? [],
      this.concurrency,
      async (ref): Promise<SeasonAchievement | null> => {
        const achievement = await this.achievement(ref.id, cache);
        if (!achievement || !namesRaid(achievement, raidNames)) return null;

        const entry = toSeasonAchievement(achievement, mounts);
        if (entry?.mount) {
          entry.mount = {
            ...entry.mount,
            ...(await this.seasonAchievements.mountLook(this.region, entry.mount.id)),
          };
        }
        return entry;
      },
    );

    // In the category's order, as one at a time read them.
    return distinctRewards(found.filter((entry): entry is SeasonAchievement => entry !== null));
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

  private achievement(id: number, cache: RunCache): Promise<Achievement | null> {
    let read = cache.achievements.get(id);
    if (!read) {
      read = this.achievementsApi.getAchievement(this.region, id);
      cache.achievements.set(id, read);
    }
    return read;
  }
}

/**
 * Both results, once both have finished. `Promise.all` would reject on the
 * first failure while the other half went on reading after the run had ended.
 */
async function settled<A, B>(work: [Promise<A>, Promise<B>]): Promise<[A, B]> {
  const [a, b] = await Promise.allSettled(work);
  if (a.status === 'rejected') throw a.reason;
  if (b.status === 'rejected') throw b.reason;
  return [a.value, b.value];
}
