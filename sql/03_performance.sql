-- Аналіз планів виконання. Запуск (після compare/benchmark.js, який наповнює базу):
--   docker exec -i blog_pg psql -U blog -d blog < sql/03_performance.sql

\echo '--- 1. Картка поста: JOIN-и з користувачем, категорією, тегами та коментарями ---'
EXPLAIN (ANALYZE, BUFFERS)
SELECT p.post_id, p.title, p.content, u.username AS author, c.name AS category,
       (SELECT array_agg(t.name) FROM post_tags pt JOIN tags t USING (tag_id) WHERE pt.post_id = p.post_id) AS tags,
       (SELECT json_agg(json_build_object('text', cm.text, 'user', cu.username) ORDER BY cm.created_at)
          FROM comments cm JOIN users cu ON cu.user_id = cm.user_id WHERE cm.post_id = p.post_id) AS comments
FROM posts p
JOIN users u ON u.user_id = p.author_id
JOIN categories c ON c.category_id = p.category_id
WHERE p.post_id = 100;

\echo '--- 2. Стрічка: 10 найновіших опублікованих постів ---'
EXPLAIN (ANALYZE, BUFFERS)
SELECT p.post_id, p.title, p.excerpt, u.username, c.name
FROM posts p JOIN users u ON u.user_id = p.author_id JOIN categories c ON c.category_id = p.category_id
WHERE p.status = 'published' ORDER BY p.published_at DESC LIMIT 10;

\echo '--- 3. Пости за тегом ---'
EXPLAIN (ANALYZE, BUFFERS)
SELECT p.post_id, p.title FROM posts p
JOIN post_tags pt ON pt.post_id = p.post_id JOIN tags t ON t.tag_id = pt.tag_id
WHERE t.name = 'tag5' AND p.status = 'published' ORDER BY p.published_at DESC LIMIT 10;

\echo '--- 4. Топ 10 авторів ---'
EXPLAIN (ANALYZE, BUFFERS)
SELECT u.username, count(*) AS posts, sum(p.views) AS views
FROM posts p JOIN users u ON u.user_id = p.author_id
WHERE p.status = 'published' GROUP BY u.username ORDER BY posts DESC LIMIT 10;

\echo '--- 5. Статистика коментарів: усього та середня на пост ---'
EXPLAIN (ANALYZE, BUFFERS)
SELECT count(*) AS total, round(count(*)::numeric / (SELECT count(*) FROM posts WHERE status = 'published'), 2) AS avg_per_post
FROM comments cm JOIN posts p ON p.post_id = cm.post_id WHERE p.status = 'published';

\echo '--- 6. Повнотекстовий пошук (GIN) ---'
EXPLAIN (ANALYZE, BUFFERS)
SELECT post_id, title, ts_rank(search, q) AS rank
FROM posts, plainto_tsquery('simple', 'word10') q
WHERE search @@ q ORDER BY rank DESC LIMIT 10;
