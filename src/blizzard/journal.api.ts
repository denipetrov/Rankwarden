import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { ZodType } from 'zod';

import { fillPath } from '../common/utils/path-template.js';
import type { Env } from '../config/env.schema.js';
import type { Region } from './blizzard.constants.js';
import { BlizzardApiError } from './http/blizzard-api.error.js';
import { BlizzardHttpService } from './http/blizzard-http.service.js';
import {
  journalEncounterSchema,
  journalExpansionIndexSchema,
  journalExpansionSchema,
  journalInstanceSchema,
  type JournalEncounter,
  type JournalExpansion,
  type JournalInstance,
  type JournalRef,
} from './schemas/journal.schema.js';

/**
 * Blizzard's Adventure Guide: expansions, their raids, each raid's bosses and
 * each boss's loot. All static namespace; a 404 answers null.
 */
@Injectable()
export class JournalApi {
  private readonly paths: {
    expansionIndex: string;
    expansion: string;
    instance: string;
    encounter: string;
  };

  constructor(
    private readonly http: BlizzardHttpService,
    config: ConfigService<Env, true>,
  ) {
    this.paths = {
      expansionIndex: config.get('BLIZZARD_PATH_JOURNAL_EXPANSION_INDEX', { infer: true }),
      expansion: config.get('BLIZZARD_PATH_JOURNAL_EXPANSION', { infer: true }),
      instance: config.get('BLIZZARD_PATH_JOURNAL_INSTANCE', { infer: true }),
      encounter: config.get('BLIZZARD_PATH_JOURNAL_ENCOUNTER', { infer: true }),
    };
  }

  async getExpansionIndex(region: Region): Promise<JournalRef[]> {
    const index = await this.read(
      region,
      fillPath(this.paths.expansionIndex),
      journalExpansionIndexSchema,
    );
    return index?.tiers ?? [];
  }

  getExpansion(region: Region, expansionId: number): Promise<JournalExpansion | null> {
    return this.read(
      region,
      fillPath(this.paths.expansion, { expansionId }),
      journalExpansionSchema,
    );
  }

  getInstance(region: Region, instanceId: number): Promise<JournalInstance | null> {
    return this.read(region, fillPath(this.paths.instance, { instanceId }), journalInstanceSchema);
  }

  getEncounter(region: Region, encounterId: number): Promise<JournalEncounter | null> {
    return this.read(
      region,
      fillPath(this.paths.encounter, { encounterId }),
      journalEncounterSchema,
    );
  }

  private async read<T>(region: Region, path: string, schema: ZodType<T>): Promise<T | null> {
    try {
      return schema.parse(await this.http.get(region, path, { namespace: 'static' }));
    } catch (error) {
      if (error instanceof BlizzardApiError && error.isNotFound) return null;
      throw error;
    }
  }
}
