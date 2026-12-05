import type { ForumPost } from '../schemas/forum-posts.schema.js';

/**
 * A Blizzard post from the forums' Blue Tracker, as `forum_posts` keeps it.
 *
 * Only what a news list needs. Opening a post fetches the post itself from the
 * forum, so nothing here has to carry its body. Posts are ordered by `id`,
 * which the forum assigns in posting order.
 */
export interface ForumPostDocument {
  /** The post's id on the forum. Unique. */
  id: number;
  topicId: number;
  topicTitle: string;
  topicSlug: string;
  /**
   * The post's path on the forum, relative to its locale root:
   * `/t/<topic slug>/<topic id>/<post number>`, so a client prefixes
   * `https://us.forums.blizzard.com/en/wow`.
   */
  url: string;
  /** Posts in the topic, the original included. */
  postsCount: number;
  /** The author's display name, or their username where they set none. */
  name: string;
  categoryId: number;
  /** Discourse's post type: 1 regular, 2 moderator action, 3 small action, 4 whisper. */
  postType: number;
  /** When the post was published. */
  createdAt: Date;
}

/** The document a feed entry is stored as. */
export function toForumPostDocument(post: ForumPost): ForumPostDocument {
  return {
    id: post.id,
    topicId: post.topic_id,
    topicTitle: post.topic_title,
    topicSlug: post.topic_slug,
    url: post.url,
    postsCount: post.posts_count,
    name: post.name || post.username,
    categoryId: post.category_id,
    postType: post.post_type,
    createdAt: post.created_at,
  };
}
