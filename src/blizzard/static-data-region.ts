import type { ConfigService } from '@nestjs/config';

import type { Env } from '../config/env.schema.js';
import type { Region } from './blizzard.constants.js';

/**
 * The region static game data (items, mounts, achievements, the Adventure
 * Guide) is read from: the first configured. Static data is the same in every
 * region, so reading it once serves them all.
 */
export function staticDataRegion(config: ConfigService<Env, true>): Region {
  return config.get('BLIZZARD_REGIONS', { infer: true })[0];
}
