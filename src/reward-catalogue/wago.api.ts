import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import got, { HTTPError, type Got } from 'got';
import { DependencyHealth } from '@denipetrov/spirit-link/health';

import { UpstreamProvider } from '../common/health/upstream-provider.js';
import type { Env } from '../config/env.schema.js';
import { parseCsv, type CsvRow, type GameTableName } from './game-tables.js';

/** Health is kept per region; wago.tools is one site, so it has one. */
const WAGO_REGION = 'global';

/** A non-2xx answer from wago.tools, with the status preserved. */
export class WagoApiError extends Error {
  constructor(
    readonly statusCode: number,
    readonly url: string,
    options?: { cause?: unknown },
  ) {
    super(`wago.tools ${statusCode} for ${url}`, options);
    this.name = 'WagoApiError';
  }
}

/**
 * Reads the game's data tables from wago.tools, which publishes each of the
 * client's DB2 tables as CSV for the current live build.
 *
 * A community site, not Blizzard: public, keyless, and with no quota of ours
 * to charge. It is the only source for transmog sets and for which season a
 * Vicious mount belongs to, so the reward catalogue reads it — but only for a
 * season the checked-in seed does not have.
 */
@Injectable()
export class WagoApi {
  private readonly logger = new Logger(WagoApi.name);
  private readonly client: Got;
  private readonly baseUrl: string;

  constructor(
    config: ConfigService<Env, true>,
    private readonly health: DependencyHealth<UpstreamProvider>,
  ) {
    this.baseUrl = config.get('WAGO_BASE_URL', { infer: true });
    const timeoutMs = config.get('WAGO_REQUEST_TIMEOUT_MS', { infer: true });

    this.client = got.extend({
      timeout: { request: timeoutMs },
      retry: {
        limit: 2,
        methods: ['GET'],
        statusCodes: [408, 429, 500, 502, 503, 504],
        maxRetryAfter: timeoutMs,
      },
      headers: { accept: 'text/csv', 'user-agent': 'Rankwarden' },
      hooks: {
        beforeRetry: [
          (error, retryCount) => {
            this.logger.warn(`Retry ${retryCount} for wago.tools: ${error.message}`);
          },
        ],
      },
    });
  }

  /** One table, every row, as the CSV export has it. */
  async table(name: GameTableName): Promise<CsvRow[]> {
    const url = `${this.baseUrl}/${name}/csv`;
    const startedAt = Date.now();

    try {
      const rows = parseCsv(await this.client.get(url).text());
      this.health.recordSuccess(UpstreamProvider.Wago, WAGO_REGION, Date.now() - startedAt);

      return rows;
    } catch (error) {
      if (error instanceof HTTPError) {
        const status = error.response.statusCode;
        this.health.recordFailure(
          UpstreamProvider.Wago,
          WAGO_REGION,
          `HTTP ${status} for ${url}`,
          status,
        );

        throw new WagoApiError(status, url, { cause: error });
      }

      const reason = error instanceof Error ? error.message : String(error);
      this.health.recordFailure(UpstreamProvider.Wago, WAGO_REGION, reason);

      throw error;
    }
  }
}
