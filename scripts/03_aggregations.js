// ЛР7. Крок 5: агрегаційні запити для статистики блогу.
// Запуск: mongosh --quiet --file scripts/03_aggregations.js

db = db.getSiblingDB("blog_system");

console.log("\n=== 1. Топ 10 авторів за кількістю постів ===");
console.table(db.posts.aggregate([
  { $match: { status: "published" } },
  { $group: {
      _id: "$author.user_id",
      username: { $first: "$author.username" },
      posts_count: { $sum: 1 },
      total_views: { $sum: "$statistics.views" },
      total_likes: { $sum: "$statistics.likes" } } },
  { $sort: { posts_count: -1, total_views: -1 } },
  { $limit: 10 },
  { $lookup: { from: "users", localField: "_id", foreignField: "_id", as: "user" } },
  { $unwind: "$user" },
  { $project: {
      _id: 0,
      username: 1,
      full_name: "$user.profile.full_name",
      posts_count: 1,
      total_views: 1,
      total_likes: 1,
      avg_views_per_post: { $round: [{ $divide: ["$total_views", "$posts_count"] }, 0] } } }
]).toArray());

console.log("\n=== 2. Популярні категорії за кількістю постів ===");
console.table(db.posts.aggregate([
  { $match: { status: "published" } },
  { $group: {
      _id: "$category.category_id",
      category_name: { $first: "$category.name" },
      posts_count: { $sum: 1 },
      total_views: { $sum: "$statistics.views" },
      avg_likes: { $avg: "$statistics.likes" } } },
  { $sort: { posts_count: -1, total_views: -1 } },
  { $project: { _id: 0, category_name: 1, posts_count: 1, total_views: 1, avg_likes: { $round: ["$avg_likes", 2] } } }
]).toArray());

console.log("\n=== 3. Статистика коментарів: загальна та середня на пост ===");
console.table(db.posts.aggregate([
  { $match: { status: "published" } },
  { $project: {
      total: { $size: "$comments" },
      approved: { $size: { $filter: { input: "$comments", cond: { $eq: ["$$this.status", "approved"] } } } },
      pending: { $size: { $filter: { input: "$comments", cond: { $eq: ["$$this.status", "pending"] } } } },
      rejected: { $size: { $filter: { input: "$comments", cond: { $eq: ["$$this.status", "rejected"] } } } },
      replies: { $size: { $filter: { input: "$comments", cond: { $ne: ["$$this.parent_id", null] } } } } } },
  { $group: {
      _id: null,
      posts: { $sum: 1 },
      total_comments: { $sum: "$total" },
      approved: { $sum: "$approved" },
      pending: { $sum: "$pending" },
      rejected: { $sum: "$rejected" },
      replies: { $sum: "$replies" },
      avg_per_post: { $avg: "$total" },
      max_per_post: { $max: "$total" },
      min_per_post: { $min: "$total" } } },
  { $project: { _id: 0, posts: 1, total_comments: 1, approved: 1, pending: 1, rejected: 1, replies: 1,
      avg_per_post: { $round: ["$avg_per_post", 2] }, max_per_post: 1, min_per_post: 1 } }
]).toArray());

console.log("\n=== 3а. Найактивніші коментатори (схвалені коментарі) ===");
console.table(db.posts.aggregate([
  { $unwind: "$comments" },
  { $match: { "comments.status": "approved" } },
  { $group: { _id: "$comments.author.username", comments: { $sum: 1 }, likes: { $sum: "$comments.likes" } } },
  { $sort: { comments: -1, likes: -1 } },
  { $limit: 5 },
  { $project: { _id: 0, username: "$_id", comments: 1, likes: 1 } }
]).toArray());

console.log("\n=== 4. Розподіл постів за тегами (топ 10) ===");
console.table(db.posts.aggregate([
  { $match: { status: "published" } },
  { $unwind: "$tags" },
  { $group: { _id: "$tags", posts_count: { $sum: 1 }, avg_views: { $avg: "$statistics.views" } } },
  { $sort: { posts_count: -1, _id: 1 } },
  { $limit: 10 },
  { $project: { _id: 0, tag: "$_id", posts_count: 1, avg_views: { $round: ["$avg_views", 0] } } }
]).toArray());

console.log("\n=== 5. Кількість постів за місяцями ===");
console.table(db.posts.aggregate([
  { $match: { status: "published" } },
  { $group: { _id: { $dateToString: { format: "%Y-%m", date: "$published_at" } }, posts: { $sum: 1 }, views: { $sum: "$statistics.views" } } },
  { $sort: { _id: 1 } },
  { $project: { _id: 0, month: "$_id", posts: 1, views: 1 } }
]).toArray());
