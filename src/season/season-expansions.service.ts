import { Injectable } from '@nestjs/common';
import { RunLogger } from '@denipetrov/spirit-link/logging';

import { seasonExpansions } from './season-expansions.js';
import { SeasonExpansionsRepository } from './season-expansions.repository.js';

/**
 * Keeps `expansionId` on every PvP season document, `archive_seasons` and
 * `season_state`, so a reader can group seasons by expansion. Worked out
 * from what is stored alone (`seasonExpansions`), no request: run after every
 * sweep's season rewards, so a new season, a newly archived one or a
 * newly matched Mythic+ season is reflected within the hour.
 */
@Injectable()
export class SeasonExpansionsService {
  private readonly logger = new RunLogger(SeasonExpansionsService.name);

  constructor(private readonly repository: SeasonExpansionsRepository) {}

  /** One run. Returns how many season documents changed. */
  async refresh(): Promise<number> {
    const seasons = await this.repository.seasons();
    const expansions = seasonExpansions(seasons, await this.repository.knownExpansions());
    const changed = await this.repository.record(expansions);

    const unknown = [...expansions].filter(([, expansionId]) => expansionId === null);
    if (changed > 0 || unknown.length > 0) {
      this.logger.log(
        `Season expansions: ${changed} season document(s) updated` +
          (unknown.length > 0
            ? `; no expansion known yet for season(s) ${unknown.map(([id]) => id).join(', ')}`
            : ''),
      );
    }

    return changed;
  }
}
