import { Injectable, Logger } from '@nestjs/common';
import type { AnyBulkWriteOperation } from 'mongodb';

import { MongoService } from '../database/mongo.service.js';
import { AccountLinkRegistry } from '../account-link/account-link.registry.js';
import { HiddenRegistry } from '../hidden/hidden.registry.js';
import type { RaiderIoRegion } from '../raiderio/raiderio.constants.js';
import { type MplusAffixDocument } from './entities/mplus-affix.entity.js';
import {
  type MplusCharacterDocument,
  type MplusCharacterProfile,
  type MplusDungeonRun,
} from './entities/mplus-character.entity.js';
import { type MplusRunDocument } from './entities/mplus-run.entity.js';
import { refreshCoverage } from './mplus-coverage.js';
import { mergeDungeonRuns, withDungeonRuns } from './mplus.mapper.js';
import {
  MPLUS_AFFIXES_COLLECTION,
  MPLUS_CHARACTERS_COLLECTION,
  MPLUS_RUNS_COLLECTION,
} from '../database/collections.js';

const BULK_CHUNK_SIZE = 1_000;

/**
 * The three Mythic+ collections.
 *
 * One repository rather than three because they are only ever written together,
 * in one pass, and a run's affixes have to be upserted before the run that
 * references them is readable — splitting that across repositories would put
 * the ordering in the service, where it is easier to get wrong.
 */
@Injectable()
export class MplusRepository {
  private readonly logger = new Logger(MplusRepository.name);

  constructor(
    private readonly mongo: MongoService,
    private readonly hidden: HiddenRegistry,
    private readonly accounts: AccountLinkRegistry,
  ) {}

  private get runs() {
    return this.mongo.collection<MplusRunDocument>(MPLUS_RUNS_COLLECTION);
  }

  private get characters() {
    return this.mongo.collection<MplusCharacterDocument>(MPLUS_CHARACTERS_COLLECTION);
  }

  private get affixes() {
    return this.mongo.collection<MplusAffixDocument>(MPLUS_AFFIXES_COLLECTION);
  }

  /** Upserts the affixes seen in a batch of runs. Cheap: there are three a week. */
  async upsertAffixes(affixes: readonly MplusAffixDocument[]): Promise<number> {
    if (affixes.length === 0) return 0;

    const result = await this.affixes.bulkWrite(
      affixes.map((affix) => ({
        updateOne: {
          filter: { id: affix.id },
          update: { $set: affix },
          upsert: true,
        },
      })),
      { ordered: false },
    );

    return result.upsertedCount + result.modifiedCount;
  }

  /**
   * Upserts runs by identity.
   *
   * A run is immutable once completed, so this is `$set` of the whole document
   * rather than a merge: re-reading the same run writes the same values, plus a
   * fresh `fetchedAt` — which is the point, since `fetchedAt` is what pruning
   * distinguishes a still-ranked run by.
   */
  async upsertRuns(runs: readonly MplusRunDocument[]): Promise<number> {
    let written = 0;

    for (let offset = 0; offset < runs.length; offset += BULK_CHUNK_SIZE) {
      const chunk = runs.slice(offset, offset + BULK_CHUNK_SIZE);
      const operations = chunk.map<AnyBulkWriteOperation<MplusRunDocument>>((run) => ({
        updateOne: {
          filter: { season: run.season, region: run.region, keystoneRunId: run.keystoneRunId },
          // Seen again, so no longer on its way out (see `missedSince`).
          update: { $set: run, $unset: { missedSince: '' } },
          upsert: true,
        },
      }));

      const result = await this.runs.bulkWrite(operations, { ordered: false });
      written += result.upsertedCount + result.modifiedCount;
    }

    return written;
  }

  /**
   * Upserts characters, keeping each dungeon's best run across passes.
   *
   * Read-merge-write rather than a blind `$set`, because `mythicScore` must not
   * fall (see `MplusCharacterDocument`). The stored `dungeonRuns` are merged
   * with the freshly computed ones by `mergeDungeonRuns`, and the score and
   * coverage are re-derived from the result — so the document always adds up,
   * whichever half each dungeon's entry came from.
   *
   * Everything *else* on the document is still overwritten wholesale: name,
   * realm, faction and profile are facts about the character now, and a rename
   * or a respec should follow along rather than being merged into the past.
   *
   * The read is chunked alongside the write rather than done once per region,
   * so memory stays bounded by `BULK_CHUNK_SIZE` instead of by the size of the
   * ladder, and it is a covered `$in` on the identity index.
   */
  async upsertCharacters(
    characters: readonly MplusCharacterDocument[],
    seasonDungeons: number,
  ): Promise<{ written: number; merged: number }> {
    let written = 0;
    let merged = 0;

    for (let offset = 0; offset < characters.length; offset += BULK_CHUNK_SIZE) {
      const chunk = characters.slice(offset, offset + BULK_CHUNK_SIZE);
      const stored = await this.storedFor(chunk);

      const operations = chunk.map<AnyBulkWriteOperation<MplusCharacterDocument>>((character) => {
        const held = stored.get(character.key);
        const previous = held?.dungeonRuns;
        const dungeonRuns = previous
          ? mergeDungeonRuns(previous, character.dungeonRuns)
          : character.dungeonRuns;

        if (previous && dungeonRuns.length > character.dungeonRuns.length) merged += 1;

        return {
          updateOne: {
            filter: { season: character.season, key: character.key },
            // The score stored now becomes the previous one, from the read the
            // merge needs anyway.
            update: {
              $set: {
                ...withDungeonRuns(character, dungeonRuns, seasonDungeons),
                previousMythicScore: held?.mythicScore ?? null,
                hidden: this.hidden.isCharacterHidden(
                  character.region,
                  character.realmSlug,
                  character.characterName,
                ),
                accountId: this.accounts.accountOfKey(character.key),
              },
            },
            upsert: true,
          },
        };
      });

      const result = await this.characters.bulkWrite(operations, { ordered: false });
      written += result.upsertedCount + result.modifiedCount;
    }

    return { written, merged };
  }

  /**
   * Updates one existing character from the sync endpoint. Never inserts.
   *
   * Never inserting is the same rule the PvP sync follows: a character absent
   * here is one no leaderboard lists, and creating one would fill the collection
   * with players the boards do not rank.
   *
   * `dungeonRuns` is **merged, not authoritative** — the opposite of the PvP
   * endpoint's `brackets`, and deliberately so. Monotonicity is a property of
   * the data rather than of one code path, so a push cannot lower a score that a
   * pass would have held. The consequence a caller has to know: sending fewer
   * runs does not remove the others, and an empty array is a profile-only update
   * rather than "this character has no runs".
   *
   * `fields` is applied wholesale and `profile` field by field, so a caller that
   * knows a character's realm cannot blank their spec by omitting it.
   */
  async syncCharacter(
    season: string,
    key: string,
    fields: Partial<MplusCharacterDocument>,
    profile: Partial<MplusCharacterProfile>,
    incoming: readonly MplusDungeonRun[],
    seasonDungeons: number,
  ): Promise<{
    matched: boolean;
    mythicScore: number;
    dungeonsCovered: number;
    isFullyCovered: boolean;
    added: number;
  }> {
    const existing = await this.characters.findOne(
      { season, key },
      { projection: { dungeonRuns: 1, mythicScore: 1 } },
    );

    if (!existing) {
      return {
        matched: false,
        mythicScore: 0,
        dungeonsCovered: 0,
        isFullyCovered: false,
        added: 0,
      };
    }

    const stored = existing.dungeonRuns ?? [];
    const dungeonRuns = mergeDungeonRuns(stored, incoming);
    const update: Record<string, unknown> = { ...fields };

    for (const [name, value] of Object.entries(profile)) {
      if (value !== undefined) update[`profile.${name}`] = value;
    }

    // Re-derived rather than trusted from the caller, the only way they cannot
    // drift apart. Over the merged runs, stored and pushed together, so a push
    // that supplies only the dungeons a character was missing completes it.
    const derived = withDungeonRuns({}, dungeonRuns, seasonDungeons);
    Object.assign(update, derived);
    update.previousMythicScore = existing.mythicScore ?? null;
    update.accountId = this.accounts.accountOfKey(key);

    await this.characters.updateOne({ season, key }, { $set: update });

    return {
      matched: true,
      mythicScore: derived.mythicScore,
      dungeonsCovered: derived.dungeonsCovered,
      isFullyCovered: derived.isFullyCovered,
      added: dungeonRuns.length - stored.length,
    };
  }

  /** Re-derives `isFullyCovered` for a season's characters a write did not reach. */
  refreshCoverage(season: string, seasonDungeons: number): Promise<number> {
    return refreshCoverage(this.characters, season, seasonDungeons);
  }

  /** What a chunk's characters hold now: the runs to merge, and the score that becomes the previous one. */
  private async storedFor(
    chunk: readonly MplusCharacterDocument[],
  ): Promise<Map<string, { dungeonRuns: MplusDungeonRun[]; mythicScore: number | null }>> {
    const rows = await this.characters
      .find(
        { season: chunk[0].season, key: { $in: chunk.map((character) => character.key) } },
        { projection: { key: 1, dungeonRuns: 1, mythicScore: 1 } },
      )
      .toArray();

    return new Map(
      rows.map((row) => [
        row.key,
        { dungeonRuns: row.dungeonRuns ?? [], mythicScore: row.mythicScore ?? null },
      ]),
    );
  }

  /**
   * Removes what has fallen off the leaderboard, in two stages and in this order.
   *
   * | # | Stage                          | Removes                                  |
   * | - | ------------------------------ | ---------------------------------------- |
   * | 1 | runs two clean passes missed   | a run pushed out of the top 20,020       |
   * | 2 | characters left in no run      | a player whose every run has fallen off  |
   *
   * **The order is load-bearing**, the same way steps 3-5 of the PvP sweep
   * cleanup are: stage 2 asks which characters no surviving run lists, so it has
   * to run *after* the runs are gone or every character still looks current.
   *
   * Stage 2 is a referential check rather than a timestamp check, and that is
   * the point. Now that a character keeps each dungeon's best run once earned,
   * "not seen this pass" no longer means "gone" — a character can be absent from
   * a pass and still hold a legitimate score. Only having no run at all on the
   * board does mean gone.
   *
   * Only ever called for a region whose pass finished cleanly. Both stages also
   * carry their own guard below, because the cost of being wrong is emptying a
   * region and refilling it next pass with a hole in the board each time.
   */
  async pruneStale(
    season: string,
    region: RaiderIoRegion,
    before: Date,
  ): Promise<{ runs: number; missed: number; characters: number }> {
    const { removed: runs, missed } = await this.pruneStaleRuns(season, region, before);
    const characters = await this.removeCharactersWithoutRuns(season, region);

    return { runs, missed, characters };
  }

  /**
   * Stage 1: runs two clean passes in a row did not refresh. The first miss
   * only marks a run (`missedSince`); the second removes it.
   *
   * Refuses outright when the pass refreshed nothing in the region. That is a
   * failed read, not a board every player left, and without this guard one
   * empty answer would delete the region — stage 2 has always refused on the
   * same grounds, and this stage now does too rather than relying on its
   * caller to check.
   */
  async pruneStaleRuns(
    season: string,
    region: RaiderIoRegion,
    before: Date,
  ): Promise<{ removed: number; missed: number }> {
    const refreshed = await this.runs.countDocuments(
      { season, region, fetchedAt: { $gte: before } },
      { limit: 1 },
    );
    if (refreshed === 0) return { removed: 0, missed: 0 };

    const stale = { season, region, fetchedAt: { $lt: before } };
    const removed = await this.runs.deleteMany({ ...stale, missedSince: { $exists: true } });
    const marked = await this.runs.updateMany(
      { ...stale, missedSince: { $exists: false } },
      { $set: { missedSince: before } },
    );

    return { removed: removed.deletedCount, missed: marked.modifiedCount };
  }

  /**
   * Stage 2: characters no surviving run lists.
   *
   * The Mythic+ counterpart to `RatingRepository.removeOrphans`, and computed
   * the same way — read both key sets, difference them, delete in chunks —
   * rather than with a `$nin` of thirty thousand keys or a `$lookup` per
   * document.
   */
  async removeCharactersWithoutRuns(season: string, region: RaiderIoRegion): Promise<number> {
    const live = await this.liveRosterKeys(season, region);

    // No runs at all means the pass failed for this region, not that every
    // player left the ladder. Without this guard one bad region is wiped — the
    // same trap `removeRetiredBrackets` refuses an empty bracket list for.
    if (live.size === 0) return 0;

    const stored = await this.characters
      .find({ season, region }, { projection: { key: 1 } })
      .toArray();
    const orphans = stored.map((row) => row.key).filter((key) => !live.has(key));

    let removed = 0;

    for (let offset = 0; offset < orphans.length; offset += BULK_CHUNK_SIZE) {
      const chunk = orphans.slice(offset, offset + BULK_CHUNK_SIZE);
      const result = await this.characters.deleteMany({ season, key: { $in: chunk } });
      removed += result.deletedCount;
    }

    if (removed > 0) {
      this.logger.log(`Removed ${removed} Mythic+ character(s) left in no run in ${region}`);
    }

    return removed;
  }

  /**
   * Every character key still named by a run in the region.
   *
   * Aggregated rather than `distinct`, which caps its reply at 16MB: a region is
   * up to 20,020 runs x 5 members, and while the deduplicated set fits today it
   * is not far enough under the cap to rely on.
   */
  private async liveRosterKeys(season: string, region: RaiderIoRegion): Promise<Set<string>> {
    const rows = await this.runs
      .aggregate<{ _id: string }>(
        [
          { $match: { season, region } },
          { $unwind: '$rosterKeys' },
          { $group: { _id: '$rosterKeys' } },
        ],
        { allowDiskUse: true },
      )
      .toArray();

    return new Set(rows.map((row) => row._id));
  }

  countRuns(season: string, region?: RaiderIoRegion): Promise<number> {
    return this.runs.countDocuments(region ? { season, region } : { season });
  }

  countCharacters(season: string, region?: RaiderIoRegion): Promise<number> {
    return this.characters.countDocuments(region ? { season, region } : { season });
  }
}
