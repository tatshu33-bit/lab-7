-- Індекси, еквівалентні індексам MongoDB із scripts/04_indexes.js
CREATE INDEX idx_posts_author_date    ON posts (author_id, created_at DESC);
CREATE INDEX idx_posts_cat_status_date ON posts (category_id, status, published_at DESC);
CREATE INDEX idx_posts_status_date    ON posts (status, published_at DESC);
CREATE INDEX idx_post_tags_tag        ON post_tags (tag_id, post_id);
CREATE INDEX idx_comments_post        ON comments (post_id);
CREATE INDEX idx_comments_status      ON comments (status);
CREATE INDEX idx_comments_parent      ON comments (parent_id);
CREATE INDEX idx_posts_search         ON posts USING GIN (search);
CREATE INDEX idx_notifications_user   ON notifications (user_id, is_read, created_at DESC);
