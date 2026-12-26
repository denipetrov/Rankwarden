import type { NestExpressApplication } from '@nestjs/platform-express';

/**
 * The largest JSON body accepted. Express's default, 100 KB, is below what a
 * Looking for group listing can reach: a guild post with 50 approved members
 * is about 60 KB, and its pending and rejected requests come on top
 * (about 1 KB each). 1 MB holds roughly a thousand requests.
 */
export const JSON_BODY_LIMIT = '1mb';

/**
 * What the running service and the test app share beyond the module graph,
 * applied before `init()` so the body parser is registered with this limit
 * rather than Nest's default.
 */
export function configureApp(app: NestExpressApplication): void {
  app.useBodyParser('json', { limit: JSON_BODY_LIMIT });
}
