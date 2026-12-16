import { z } from 'zod';

/**
 * One post of the Blue Tracker's feed, reduced to the fields kept.
 *
 * The feed carries much more — the excerpt, the author's avatar and title, a
 * nested `user` and `topic` — none of which is stored: the post itself is
 * fetched on demand by whoever opens it. Unknown keys are dropped, so the
 * forum adding a field changes nothing here.
 */
export const forumPostSchema = z.object({
  id: z.number().int().positive(),
  topic_id: z.number().int().positive(),
  topic_title: z.string(),
  topic_slug: z.string(),
  url: z.string(),
  posts_count: z.number().int().nonnegative(),
  // Discourse leaves `name` empty for an account that never set one; the
  // username is what the forum itself shows then.
  name: z.string().nullish(),
  username: z.string(),
  category_id: z.number().int(),
  post_type: z.number().int(),
  created_at: z.iso.datetime({ offset: true }).transform((value) => new Date(value)),
});
export type ForumPost = z.infer<typeof forumPostSchema>;

/** A page of the feed: twenty posts, newest first. Past the end, none. */
export const forumPostsPageSchema = z.object({
  posts: z.array(forumPostSchema),
});
