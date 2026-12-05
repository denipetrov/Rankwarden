import type { IndexDescription } from 'mongodb';

/**
 * Indexes on `forum_posts`.
 *
 * The identity index doubles as the newest-first order, which is the only
 * order a reader asks for. The category index serves a feed filtered to one
 * forum, such as only the hotfix notes.
 */
export const FORUM_POSTS_INDEXES: IndexDescription[] = [
  { key: { id: 1 }, name: 'forum_post_id', unique: true },
  { key: { categoryId: 1, id: -1 }, name: 'forum_post_category' },
];
