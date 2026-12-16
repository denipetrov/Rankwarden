import { Injectable, Logger, type OnModuleInit } from '@nestjs/common';
import type { AnyBulkWriteOperation, Filter } from 'mongodb';

import {
  ACCOUNT_LINKS_COLLECTION,
  CHARACTERS_COLLECTION,
  MPLUS_CHARACTERS_COLLECTION,
} from '../database/collections.js';
import { MongoService } from '../database/mongo.service.js';
import type { CharacterDocument } from '../leaderboard/entities/character.entity.js';
import {
  mplusCharacterKey,
  mplusNameKey,
  type MplusCharacterDocument,
} from '../mplus/entities/mplus-character.entity.js';
import type { AccountLinkDocument } from './account-link.entity.js';
import type { AccountCharacter } from './dto/account-characters.dto.js';

/** The collections that carry `accountId`. */
const LINKED_COLLECTIONS = [CHARACTERS_COLLECTION, MPLUS_CHARACTERS_COLLECTION] as const;

/** Stored documents one change reached, per collection. */
export interface AccountDocumentCounts {
  characters: number;
  mplusCharacters: number;
}

export interface AccountLinkResult {
  accountId: string;
  /** Characters in the list, once each. */
  characters: number;
  /** Documents of listed characters, every season: they carry the account now. */
  linked: AccountDocumentCounts;
  /** Documents of characters that left the list, which carried an account and now carry none. */
  unlinked: AccountDocumentCounts;
}

/** What a PvP document is matched on: Blizzard's id survives renames and realm transfers. */
const characterIdOf = (region: string, characterId: number) => `${region}/${characterId}`;

/**
 * Which characters belong to which player account, held in memory and kept
 * in `account_links`.
 *
 * Shaped like `HiddenRegistry`, for the same reasons: every write of a
 * character asks it, the list changes only through this service, in this
 * process, and it is loaded in `onModuleInit`, ahead of any scheduler.
 *
 * Two maps, because the two collections share no id: `characters` is asked by
 * Blizzard's character id, `mplus_characters` (Raider.io's, which carries no
 * Blizzard id) by region, realm and name.
 */
@Injectable()
export class AccountLinkRegistry implements OnModuleInit {
  private readonly logger = new Logger(AccountLinkRegistry.name);
  private readonly byKey = new Map<string, AccountLinkDocument>();
  private readonly byCharacterId = new Map<string, string>();
  /** Changes are applied one at a time, so two lists cannot interleave their writes. */
  private queue: Promise<unknown> = Promise.resolve();

  constructor(private readonly mongo: MongoService) {}

  private get links() {
    return this.mongo.collection<AccountLinkDocument>(ACCOUNT_LINKS_COLLECTION);
  }

  private get characters() {
    return this.mongo.collection<CharacterDocument>(CHARACTERS_COLLECTION);
  }

  private get mplusCharacters() {
    return this.mongo.collection<MplusCharacterDocument>(MPLUS_CHARACTERS_COLLECTION);
  }

  async onModuleInit(): Promise<void> {
    this.byKey.clear();
    this.byCharacterId.clear();
    for (const link of await this.links.find({}).toArray()) this.remember(link);

    // Documents written before the field existed belong to no account: the
    // default, written once. The `accountId` indexes are partial (strings
    // only), so this reads the collection rather than an index range; on
    // every later boot it finds nothing to change.
    let defaulted = 0;
    for (const name of LINKED_COLLECTIONS) {
      const result = await this.mongo
        .collection(name)
        .updateMany({ accountId: { $exists: false } }, { $set: { accountId: null } });
      defaulted += result.modifiedCount;
    }

    this.logger.log(
      `${this.byKey.size} characters linked to ${new Set([...this.byKey.values()].map((link) => link.accountId)).size} accounts` +
        (defaulted > 0 ? `; ${defaulted} documents defaulted to no account` : ''),
    );
  }

  /** The account of a PvP character, by Blizzard's id; null when linked to none. */
  accountOfCharacter(region: string, characterId: number): string | null {
    return this.byCharacterId.get(characterIdOf(region, characterId)) ?? null;
  }

  /** The account of a character by its `mplusCharacterKey`; null when linked to none. */
  accountOfKey(key: string): string | null {
    return this.byKey.get(key)?.accountId ?? null;
  }

  /**
   * Replaces the account's characters with this list. Idempotent.
   *
   * - A listed character is linked to the account, moved from another account
   *   if it was linked to one: the last login wins.
   * - A character the account listed before and lists no longer is unlinked.
   * - So is a stale link to a listed character under its old name: the same
   *   Blizzard id, renamed or transferred within its region.
   *
   * The list first, so that writes from here on carry it, then the documents
   * that already exist, as `HiddenRegistry` does. A write already under way may
   * land the old value; the next write of each document corrects it.
   */
  link(accountId: string, characters: readonly AccountCharacter[]): Promise<AccountLinkResult> {
    const run = this.queue.then(() => this.apply(accountId, characters));
    this.queue = run.catch(() => undefined);
    return run;
  }

  private async apply(
    accountId: string,
    characters: readonly AccountCharacter[],
  ): Promise<AccountLinkResult> {
    const now = new Date();

    // Once per character; a name listed twice keeps its last entry.
    const listed = new Map<string, AccountLinkDocument>();
    for (const character of characters) {
      const key = mplusCharacterKey(character.region, character.realmSlug, character.name);
      listed.set(key, {
        key,
        region: character.region,
        realmSlug: character.realmSlug,
        name: character.name,
        characterId: character.characterId,
        accountId,
        linkedAt: now,
      });
    }
    const listedIds = new Set(
      [...listed.values()].map((l) => characterIdOf(l.region, l.characterId)),
    );

    // What leaves: the account's links the list no longer names, and links of
    // any account to a listed Blizzard id under a name the list does not use.
    const leaving = [...this.byKey.values()].filter(
      (link) =>
        !listed.has(link.key) &&
        (link.accountId === accountId ||
          listedIds.has(characterIdOf(link.region, link.characterId))),
    );

    // The list.
    const writes: AnyBulkWriteOperation<AccountLinkDocument>[] = [];
    for (const link of listed.values()) {
      const held = this.byKey.get(link.key);
      const unchanged =
        held?.accountId === link.accountId &&
        held.characterId === link.characterId &&
        held.realmSlug === link.realmSlug &&
        held.name === link.name;
      if (unchanged) continue;

      writes.push({
        updateOne: {
          filter: { key: link.key },
          update: {
            $set: {
              region: link.region,
              realmSlug: link.realmSlug,
              name: link.name,
              characterId: link.characterId,
              accountId: link.accountId,
              // A rename keeps the date it was linked; a move to this account
              // is a new link.
              linkedAt: held?.accountId === accountId ? held.linkedAt : now,
            },
          },
          upsert: true,
        },
      });
    }
    if (leaving.length > 0) {
      writes.push({ deleteMany: { filter: { key: { $in: leaving.map((link) => link.key) } } } });
    }
    if (writes.length > 0) await this.links.bulkWrite(writes, { ordered: true });

    for (const link of leaving) this.forget(link);
    for (const link of listed.values()) {
      const held = this.byKey.get(link.key);
      if (held) this.forget(held);
      this.remember({
        ...link,
        linkedAt: held?.accountId === accountId ? held.linkedAt : now,
      });
    }

    // The documents. Unlinked first: a renamed character's Blizzard id is in
    // both sets, and the link must be what stays.
    const unlinkById = leaving.filter(
      (link) => !listedIds.has(characterIdOf(link.region, link.characterId)),
    );
    const linking = [...listed.values()];
    // Read once for both writes, and not at all when neither names an id.
    const seasons =
      unlinkById.length > 0 || linking.length > 0
        ? ((await this.characters.distinct('seasonId')) as number[])
        : [];
    const unlinked = await this.unlinkDocuments(seasons, unlinkById, leaving);
    const linked = await this.linkDocuments(seasons, accountId, linking);

    this.logger.log(
      `Account ${accountId}: ${listed.size} characters; linked ${linked.characters} PvP and ` +
        `${linked.mplusCharacters} Mythic+ documents, unlinked ${unlinked.characters} and ` +
        `${unlinked.mplusCharacters}`,
    );

    return { accountId, characters: listed.size, linked, unlinked };
  }

  private async linkDocuments(
    seasons: readonly number[],
    accountId: string,
    links: readonly AccountLinkDocument[],
  ): Promise<AccountDocumentCounts> {
    if (links.length === 0) return { characters: 0, mplusCharacters: 0 };

    const characters = await this.characters.updateMany(this.byIds(seasons, links), {
      $set: { accountId },
    });
    const mplus = await this.mplusCharacters.updateMany(this.byNames(links), {
      $set: { accountId },
    });

    return { characters: characters.matchedCount, mplusCharacters: mplus.matchedCount };
  }

  /**
   * Nulls the account on the documents of characters that left. PvP by
   * Blizzard id, for the links whose id left too; Mythic+ by name, for every
   * link that left. Counts only documents that carried an account.
   */
  private async unlinkDocuments(
    seasons: readonly number[],
    byId: readonly AccountLinkDocument[],
    byName: readonly AccountLinkDocument[],
  ): Promise<AccountDocumentCounts> {
    const linked = { accountId: { $type: 'string' } } as const;
    const characters =
      byId.length === 0
        ? 0
        : (
            await this.characters.updateMany(
              { ...this.byIds(seasons, byId), ...linked },
              { $set: { accountId: null } },
            )
          ).modifiedCount;
    const mplusCharacters =
      byName.length === 0
        ? 0
        : (
            await this.mplusCharacters.updateMany(
              { ...this.byNames(byName), ...linked },
              { $set: { accountId: null } },
            )
          ).modifiedCount;

    return { characters, mplusCharacters };
  }

  /**
   * `characters` documents of these Blizzard ids, in every season of
   * `seasons` (the collection's distinct `seasonId`s). The seasons are named so
   * the identity index (`seasonId, region, characterId`) answers it; read from
   * that index's prefix, they cost next to nothing.
   */
  private byIds(
    seasons: readonly number[],
    links: readonly AccountLinkDocument[],
  ): Filter<CharacterDocument> {
    const regions = new Map<string, number[]>();
    for (const link of links) {
      regions.set(link.region, [...(regions.get(link.region) ?? []), link.characterId]);
    }

    return {
      $or: [...regions].map(([region, ids]) => ({
        seasonId: { $in: [...seasons] },
        region: region as CharacterDocument['region'],
        characterId: { $in: ids },
      })),
    };
  }

  /** `mplus_characters` documents of these names, every season, as `/hidden` matches them. */
  private byNames(links: readonly AccountLinkDocument[]): Filter<MplusCharacterDocument> {
    return {
      $or: links.map((link) => ({
        nameKey: mplusNameKey(link.name),
        realmSlug: link.realmSlug.toLowerCase(),
        region: link.region,
      })),
    };
  }

  private remember(link: AccountLinkDocument): void {
    this.byKey.set(link.key, link);
    this.byCharacterId.set(characterIdOf(link.region, link.characterId), link.accountId);
  }

  private forget(link: AccountLinkDocument): void {
    this.byKey.delete(link.key);
    const id = characterIdOf(link.region, link.characterId);
    // Another key may hold this id now (a rename): only drop it if it is ours.
    if (this.byCharacterId.get(id) === link.accountId) this.byCharacterId.delete(id);
  }
}
