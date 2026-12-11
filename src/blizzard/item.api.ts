import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

import { fillPath } from '../common/utils/path-template.js';
import type { Env } from '../config/env.schema.js';
import type { Region } from './blizzard.constants.js';
import { BlizzardApiError } from './http/blizzard-api.error.js';
import { BlizzardHttpService } from './http/blizzard-http.service.js';
import {
  itemSchema,
  itemSearchSchema,
  type Item,
  type ItemSearchHit,
} from './schemas/item.schema.js';

/** Results Blizzard serves for one search, at most, however it is paged. */
export const ITEM_SEARCH_LIMIT = 1_000;

/** Blizzard's item class and subclass of a mount's item: Miscellaneous (15), Mount (5). */
const MISCELLANEOUS_ITEM_CLASS = 15;
const MOUNT_ITEM_SUBCLASS = 5;

/** Items from Blizzard's static game data. All static namespace. */
@Injectable()
export class ItemApi {
  private readonly searchPath: string;
  private readonly itemPath: string;

  constructor(
    private readonly http: BlizzardHttpService,
    config: ConfigService<Env, true>,
  ) {
    this.searchPath = config.get('BLIZZARD_PATH_ITEM_SEARCH', { infer: true });
    this.itemPath = config.get('BLIZZARD_PATH_ITEM', { infer: true });
  }

  /**
   * Every item whose English name matches `name` (Blizzard's word match), by
   * id, with its English name.
   *
   * A query serves at most `ITEM_SEARCH_LIMIT` results whatever the paging, so
   * the list is read in id order a window at a time (`id=[from,]`), each window
   * starting after the last id of the one before, until one comes back short.
   * `beforeRequest` runs before each request.
   */
  searchByName(
    region: Region,
    name: string,
    beforeRequest: () => Promise<void> = async () => {},
  ): Promise<ItemSearchHit[]> {
    return this.search(region, { 'name.en_US': name }, beforeRequest);
  }

  /**
   * Every item that teaches a mount: Blizzard's item class 15 (Miscellaneous),
   * subclass 5 (Mount), the classification its item API serves on every item.
   * About 1,700 items, two requests.
   */
  searchMounts(region: Region): Promise<ItemSearchHit[]> {
    return this.search(region, {
      'item_class.id': MISCELLANEOUS_ITEM_CLASS,
      'item_subclass.id': MOUNT_ITEM_SUBCLASS,
    });
  }

  private async search(
    region: Region,
    filter: Record<string, string | number>,
    beforeRequest: () => Promise<void> = async () => {},
  ): Promise<ItemSearchHit[]> {
    const hits: ItemSearchHit[] = [];
    let from = 0;

    for (;;) {
      await beforeRequest();
      const page = itemSearchSchema.parse(
        await this.http.get(region, fillPath(this.searchPath), {
          namespace: 'static',
          searchParams: {
            ...filter,
            orderby: 'id',
            _pageSize: ITEM_SEARCH_LIMIT,
            id: `[${from},]`,
          },
        }),
      );

      for (const { data } of page.results) {
        hits.push({ id: data.id, name: data.name.en_US ?? Object.values(data.name)[0] ?? '' });
      }
      if (page.results.length < ITEM_SEARCH_LIMIT) return hits;

      from = page.results[page.results.length - 1].data.id + 1;
    }
  }

  /** One item; null when Blizzard does not know it. */
  async getItem(region: Region, itemId: number): Promise<Item | null> {
    try {
      return itemSchema.parse(
        await this.http.get(region, fillPath(this.itemPath, { itemId }), { namespace: 'static' }),
      );
    } catch (error) {
      if (error instanceof BlizzardApiError && error.isNotFound) return null;
      throw error;
    }
  }
}
