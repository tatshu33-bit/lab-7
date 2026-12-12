// ЛР7, рівень 3: порівняльний аналіз MongoDB і PostgreSQL на однакових даних.
// Підготовка: MongoDB на localhost:27017, PostgreSQL з sql/docker-compose.yml (порт 5433).
// Запуск: npm install && node benchmark.js
// Параметри (змінні середовища): POSTS (за замовчуванням 20000), RUNS (30), MONGO_URL, PG_URL.
// PowerShell: $env:POSTS=5000; node benchmark.js
const fs = require("fs");
const path = require("path");
const { MongoClient, ObjectId } = require("mongodb");
const { Client } = require("pg");

const POSTS = Number(process.env.POSTS) || 20000;
const USERS = 200, CATS = 10, TAGS = 40, RUNS = Number(process.env.RUNS) || 30;
const COMMENTS_PER_POST = [3, 8];   // від 3 до 8 коментарів на пост
const MONGO_URL = process.env.MONGO_URL || "mongodb://localhost:27017";
const PG_URL = process.env.PG_URL || "postgres://blog:blog@localhost:5433/blog";

// ---------- детерміновані випадкові дані ----------
let seed = 12345;
const rnd = () => { seed = (seed * 1664525 + 1013904223) % 4294967296; return seed / 4294967296; };
const rint = (a, b) => a + Math.floor(rnd() * (b - a + 1));
const pick = arr => arr[Math.floor(rnd() * arr.length)];
const VOCAB = Array.from({ length: 300 }, (_, i) => "word" + i);
const text = n => Array.from({ length: n }, () => VOCAB[Math.floor(Math.pow(rnd(), 2) * VOCAB.length)]).join(" ");   // нерівномірний розподіл слів
const DAY = 86400000, NOW = Date.now();

function generate() {
  const users = Array.from({ length: USERS }, (_, i) => ({ id: i + 1, username: "user" + (i + 1), email: `user${i + 1}@blog.example.com`, role: i < 2 ? "admin" : i < 40 ? "author" : "reader" }));
  const authors = users.filter(u => u.role !== "reader");
  const tags = Array.from({ length: TAGS }, (_, i) => "tag" + (i + 1));
  const posts = [];
  const comments = [];
  let cid = 0;
  for (let i = 1; i <= POSTS; i++) {
    const a = pick(authors);
    const pub = new Date(NOW - rint(1, 700) * DAY - rint(0, 86399) * 1000);
    const nTags = rint(1, 4);
    const ptags = Array.from(new Set(Array.from({ length: nTags }, () => pick(tags))));
    const post = { id: i, title: "Пост " + i + " " + text(4), slug: "post-" + i, content: text(60) + " " + "x".repeat(40), excerpt: text(12), author_id: a.id,
      category_id: rint(1, CATS), status: i % 12 === 0 ? "draft" : "published", views: rint(0, 3000), likes: rint(0, 100), dislikes: rint(0, 15), created_at: pub, published_at: pub, tags: ptags, comments: [] };
    for (let k = rint(...COMMENTS_PER_POST); k > 0; k--) {
      const c = { id: ++cid, post_id: i, user_id: rint(1, USERS), text: text(12), status: pick(["approved", "approved", "approved", "pending", "rejected"]), created_at: new Date(pub.getTime() + rint(1, 30) * DAY) };
      post.comments.push(c); comments.push(c);
    }
    posts.push(post);
  }
  return { users, tags, posts, comments };
}

// ---------- вимірювання ----------
async function bench(label, fn, runs = RUNS) {
  for (let i = 0; i < 3; i++) await fn(i);                    // прогрів
  const t = [];
  for (let i = 0; i < runs; i++) { const s = process.hrtime.bigint(); await fn(i + 3); t.push(Number(process.hrtime.bigint() - s) / 1e6); }
  t.sort((a, b) => a - b);
  return { avg: t.reduce((a, b) => a + b, 0) / t.length, median: t[Math.floor(t.length / 2)], p95: t[Math.floor(t.length * 0.95)] };
}
const ms = x => +x.toFixed(3);
async function timed(fn) { const s = Date.now(); const r = await fn(); return { ms: Date.now() - s, r }; }

async function pgBulk(pg, table, cols, rows, batch) {
  const per = batch || Math.floor(60000 / cols.length);
  for (let i = 0; i < rows.length; i += per) {
    const chunk = rows.slice(i, i + per), params = [];
    const values = chunk.map(r => `(${r.map(v => { params.push(v); return "$" + params.length; }).join(",")})`).join(",");
    await pg.query(`INSERT INTO ${table} (${cols.join(",")}) OVERRIDING SYSTEM VALUE VALUES ${values}`, params);
  }
}

(async () => {
  console.log(`Параметри: постів ${POSTS}, користувачів ${USERS}, повторів на запит ${RUNS}\n`);
  const data = generate();
  console.log(`Згенеровано: ${data.posts.length} постів, ${data.comments.length} коментарів`);

  const mongo = new MongoClient(MONGO_URL); await mongo.connect();
  const mdb = mongo.db("blog_compare");
  const pg = new Client({ connectionString: PG_URL }); await pg.connect();
  const result = { params: { posts: POSTS, users: USERS, comments: data.comments.length, runs: RUNS }, load: {}, size: {}, queries: [] };

  // ---------- завантаження у MongoDB (документи з вбудованими коментарями) ----------
  await mdb.dropDatabase();
  const userDocs = data.users.map(u => ({ _id: u.id, username: u.username, role: u.role }));
  const catNames = Array.from({ length: CATS }, (_, i) => "Категорія " + (i + 1));
  const postDocs = data.posts.map(p => ({
    _id: p.id, title: p.title, slug: p.slug, content: p.content, excerpt: p.excerpt,
    author: { user_id: p.author_id, username: "user" + p.author_id },
    category: { category_id: p.category_id, name: catNames[p.category_id - 1] },
    tags: p.tags, status: p.status, statistics: { views: p.views, likes: p.likes, dislikes: p.dislikes, comments_count: p.comments.length },
    comments: p.comments.map(c => ({ comment_id: c.id, user_id: c.user_id, text: c.text, status: c.status, created_at: c.created_at })),
    created_at: p.created_at, published_at: p.published_at
  }));
  let r = await timed(async () => { await mdb.collection("users").insertMany(userDocs); for (let i = 0; i < postDocs.length; i += 2000) await mdb.collection("posts").insertMany(postDocs.slice(i, i + 2000)); });
  result.load.mongo_data_ms = r.ms;
  r = await timed(async () => {
    const P = mdb.collection("posts");
    await P.createIndex({ status: 1, published_at: -1 });
    await P.createIndex({ tags: 1, published_at: -1 });
    await P.createIndex({ "author.user_id": 1, created_at: -1 });
    await P.createIndex({ title: "text", content: "text" }, { default_language: "none" });
  });
  result.load.mongo_index_ms = r.ms;

  // ---------- завантаження у PostgreSQL (нормалізована схема) ----------
  const sqlDir = path.join(__dirname, "..", "sql");
  await pg.query(fs.readFileSync(path.join(sqlDir, "01_schema.sql"), "utf8"));
  const hash = "$2b$10$" + "x".repeat(53);
  r = await timed(async () => {
    await pgBulk(pg, "users", ["user_id", "username", "email", "password_hash", "role"], data.users.map(u => [u.id, u.username, u.email, hash, u.role]));
    await pgBulk(pg, "categories", ["category_id", "name", "slug"], catNames.map((n, i) => [i + 1, n, "cat-" + (i + 1)]));
    await pgBulk(pg, "tags", ["tag_id", "name"], data.tags.map((t, i) => [i + 1, t]));
    const tagId = Object.fromEntries(data.tags.map((t, i) => [t, i + 1]));
    await pgBulk(pg, "posts", ["post_id", "title", "slug", "content", "excerpt", "author_id", "category_id", "status", "views", "likes", "dislikes", "created_at", "published_at"],
      data.posts.map(p => [p.id, p.title, p.slug, p.content, p.excerpt, p.author_id, p.category_id, p.status, p.views, p.likes, p.dislikes, p.created_at, p.published_at]));
    await pgBulk(pg, "post_tags", ["post_id", "tag_id"], data.posts.flatMap(p => p.tags.map(t => [p.id, tagId[t]])));
    await pgBulk(pg, "comments", ["comment_id", "post_id", "user_id", "text", "status", "created_at"], data.comments.map(c => [c.id, c.post_id, c.user_id, c.text, c.status, c.created_at]));
  });
  result.load.pg_data_ms = r.ms;
  r = await timed(async () => { await pg.query(fs.readFileSync(path.join(sqlDir, "02_indexes.sql"), "utf8")); await pg.query("ANALYZE"); });
  result.load.pg_index_ms = r.ms;

  // ---------- розміри ----------
  const ps = await mdb.command({ collStats: "posts" });
  result.size.mongo_mb = +((ps.storageSize + ps.totalIndexSize) / 1048576).toFixed(1);
  result.size.mongo_data_mb = +(ps.storageSize / 1048576).toFixed(1);
  result.size.mongo_index_mb = +(ps.totalIndexSize / 1048576).toFixed(1);
  const sz = await pg.query(`SELECT sum(pg_total_relation_size(c.oid)) AS total, sum(pg_relation_size(c.oid)) AS heap
    FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = 'public' AND c.relkind = 'r'`);
  result.size.pg_mb = +(Number(sz.rows[0].total) / 1048576).toFixed(1);
  result.size.pg_data_mb = +(Number(sz.rows[0].heap) / 1048576).toFixed(1);
  result.size.pg_index_mb = +((Number(sz.rows[0].total) - Number(sz.rows[0].heap)) / 1048576).toFixed(1);

  // ---------- запити ----------
  const P = mdb.collection("posts");
  const pubPost = i => 1 + ((i * 37) % POSTS);                       // детермінований набір id
  const tagOf = i => "tag" + (1 + (i % TAGS));
  const wordOf = i => "word" + (5 + (i % 40));
  const cases = [
    ["1. Картка поста (пост + автор + категорія + теги + коментарі)",
      i => P.findOne({ _id: pubPost(i) }),
      i => pg.query(`SELECT p.post_id, p.title, p.content, u.username, c.name,
          (SELECT array_agg(t.name) FROM post_tags pt JOIN tags t USING (tag_id) WHERE pt.post_id = p.post_id) AS tags,
          (SELECT json_agg(json_build_object('text', cm.text, 'user', cu.username) ORDER BY cm.created_at) FROM comments cm JOIN users cu ON cu.user_id = cm.user_id WHERE cm.post_id = p.post_id) AS comments
        FROM posts p JOIN users u ON u.user_id = p.author_id JOIN categories c ON c.category_id = p.category_id WHERE p.post_id = $1`, [pubPost(i)])],
    ["2. Стрічка: 10 найновіших постів",
      () => P.find({ status: "published" }, { projection: { content: 0, comments: 0 } }).sort({ published_at: -1 }).limit(10).toArray(),
      () => pg.query(`SELECT p.post_id, p.title, p.excerpt, u.username, c.name FROM posts p JOIN users u ON u.user_id = p.author_id JOIN categories c ON c.category_id = p.category_id
        WHERE p.status = 'published' ORDER BY p.published_at DESC LIMIT 10`)],
    ["3. Пости за тегом (10 найновіших)",
      i => P.find({ tags: tagOf(i), status: "published" }, { projection: { content: 0, comments: 0 } }).sort({ published_at: -1 }).limit(10).toArray(),
      i => pg.query(`SELECT p.post_id, p.title FROM posts p JOIN post_tags pt ON pt.post_id = p.post_id JOIN tags t ON t.tag_id = pt.tag_id
        WHERE t.name = $1 AND p.status = 'published' ORDER BY p.published_at DESC LIMIT 10`, [tagOf(i)])],
    ["4. Топ 10 авторів за кількістю постів",
      () => P.aggregate([{ $match: { status: "published" } }, { $group: { _id: "$author.user_id", posts: { $sum: 1 }, views: { $sum: "$statistics.views" } } }, { $sort: { posts: -1 } }, { $limit: 10 }]).toArray(),
      () => pg.query(`SELECT author_id, count(*) AS posts, sum(views) AS views FROM posts WHERE status = 'published' GROUP BY author_id ORDER BY posts DESC LIMIT 10`)],
    ["5. Статистика коментарів (усього та середня на пост)",
      () => P.aggregate([{ $match: { status: "published" } }, { $group: { _id: null, total: { $sum: { $size: "$comments" } }, avg: { $avg: { $size: "$comments" } } } }]).toArray(),
      () => pg.query(`SELECT count(cm.comment_id) AS total, count(cm.comment_id)::numeric / count(DISTINCT p.post_id) AS avg FROM posts p LEFT JOIN comments cm ON cm.post_id = p.post_id WHERE p.status = 'published'`)],
    ["6. Повнотекстовий пошук (10 результатів)",
      i => P.find({ $text: { $search: wordOf(i) } }, { projection: { title: 1, score: { $meta: "textScore" } } }).sort({ score: { $meta: "textScore" } }).limit(10).toArray(),
      i => pg.query(`SELECT post_id, title, ts_rank(search, q) AS rank FROM posts, plainto_tsquery('simple', $1) q WHERE search @@ q ORDER BY rank DESC LIMIT 10`, [wordOf(i)])],
    ["7. Додавання коментаря (запис)",
      i => P.updateOne({ _id: pubPost(i) }, { $push: { comments: { comment_id: 9000000 + i, user_id: 1, text: "новий коментар", status: "pending", created_at: new Date() } }, $inc: { "statistics.comments_count": 1 } }),
      i => pg.query(`INSERT INTO comments (post_id, user_id, text) VALUES ($1, 1, 'новий коментар')`, [pubPost(i)])],
    ["8. Збільшення лічильника переглядів (запис)",
      i => P.updateOne({ _id: pubPost(i) }, { $inc: { "statistics.views": 1 } }),
      i => pg.query(`UPDATE posts SET views = views + 1 WHERE post_id = $1`, [pubPost(i)])]
  ];
  for (const [label, mongoFn, pgFn] of cases) {
    const m = await bench(label, mongoFn), p = await bench(label, pgFn);
    result.queries.push({ query: label, mongo_avg_ms: ms(m.avg), mongo_median_ms: ms(m.median), mongo_p95_ms: ms(m.p95), pg_avg_ms: ms(p.avg), pg_median_ms: ms(p.median), pg_p95_ms: ms(p.p95) });
    console.log(`${label}\n   MongoDB: ${ms(m.avg)} мс (медіана ${ms(m.median)}) | PostgreSQL: ${ms(p.avg)} мс (медіана ${ms(p.median)})`);
  }

  fs.writeFileSync(path.join(__dirname, "results.json"), JSON.stringify(result, null, 2));
  console.log("\nЗавантаження, мс:", result.load);
  console.log("Розмір, МБ:", result.size);
  console.log("\n| Запит | MongoDB, мс | PostgreSQL, мс |\n|---|---|---|");
  result.queries.forEach(q => console.log(`| ${q.query} | ${q.mongo_avg_ms} | ${q.pg_avg_ms} |`));
  console.log("\nРезультати збережено в compare/results.json");
  await mongo.close(); await pg.end();
})().catch(e => { console.error("Помилка:", e.message); process.exit(1); });
