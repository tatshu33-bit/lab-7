// ЛР7: REST API блог-системи на Express + MongoDB, а також роздача вебінтерфейсу з теки public.
// Запуск: node server.js  (MongoDB на localhost:27017, база blog_system)
const express = require("express");
const path = require("path");
const { MongoClient, ObjectId } = require("mongodb");

const MONGO_URL = process.env.MONGO_URL || "mongodb://localhost:27017";
const DB_NAME = process.env.DB_NAME || "blog_system";
const PORT = Number(process.env.PORT) || 3000;

const client = new MongoClient(MONGO_URL);   // один клієнт (пул з'єднань) на весь застосунок
let db, Posts, Users, Categories, Versions, Notifications;

// ===================== допоміжні функції =====================
class HttpError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}
const wrap = fn => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);

function toOid(value, what = "id") {
  if (typeof value !== "string" || !ObjectId.isValid(value) || String(new ObjectId(value)) !== value.toLowerCase()) {
    throw new HttpError(400, `Некоректний ${what}`);
  }
  return new ObjectId(value);
}

const TR = { а:"a",б:"b",в:"v",г:"h",ґ:"g",д:"d",е:"e",є:"ie",ж:"zh",з:"z",и:"y",і:"i",ї:"i",й:"i",к:"k",л:"l",м:"m",н:"n",о:"o",п:"p",р:"r",с:"s",т:"t",у:"u",ф:"f",х:"kh",ц:"ts",ч:"ch",ш:"sh",щ:"shch",ь:"",ю:"iu",я:"ia" };
function slugify(s) {
  return s.toLowerCase().replace(/['’ʼ`]/g, "")
    .split("").map(ch => (TR[ch] !== undefined ? TR[ch] : ch)).join("")
    .replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 80) || "post";
}

const STOP = new Set(["або", "але", "для", "що", "який", "яка", "яке", "які", "цей", "ця", "це", "ці", "такий", "від", "про", "при", "над", "під", "між", "його", "вона", "вони", "коли", "тому", "чому", "також", "після", "перед", "через"]);
function stems(text) {   // спрощений стемінг для української: перші 5 літер слова
  const words = (text || "").toLowerCase().replace(/['’ʼ`]/g, "").match(/[\p{L}\p{N}]+/gu) || [];
  const out = new Set();
  for (const w of words) { if (w.length >= 4 && !STOP.has(w)) out.add(w.slice(0, 5)); }
  return Array.from(out);
}

function normalizeTags(input) {
  const arr = Array.isArray(input) ? input : String(input || "").split(",");
  const tags = arr.map(t => String(t).trim().toLowerCase().replace(/^#/, "").replace(/\s+/g, "-")).filter(Boolean);
  const unique = Array.from(new Set(tags));
  if (unique.length > 10) throw new HttpError(400, "Не більше 10 тегів");
  if (unique.some(t => t.length > 30 || !/^[\p{L}\p{N}_-]+$/u.test(t))) throw new HttpError(400, "Тег може містити лише літери, цифри, '-' та '_'");
  return unique;
}

function parseLocation(loc) {
  if (loc === undefined) return undefined;
  if (loc === null || loc === "" || (loc.lat === "" && loc.lon === "")) return null;   // null = прибрати локацію
  const lat = Number(loc.lat), lon = Number(loc.lon);
  if (!Number.isFinite(lat) || !Number.isFinite(lon) || lat < -90 || lat > 90 || lon < -180 || lon > 180) {
    throw new HttpError(400, "Некоректні координати");
  }
  const res = { type: "Point", coordinates: [lon, lat] };   // GeoJSON: [довгота, широта]
  if (loc.city) res.city = String(loc.city).slice(0, 80);
  return res;
}

// Дерево коментарів із плоского масиву (parent_id). Обхід рекурсивний.
function buildTree(flat) {
  const map = new Map();
  flat.forEach(c => map.set(String(c.comment_id), { ...c, replies: [] }));
  const roots = [];
  map.forEach(c => {
    if (!c.parent_id) roots.push(c);
    else if (map.has(String(c.parent_id))) map.get(String(c.parent_id)).replies.push(c);
    // відповіді на приховані (не схвалені) коментарі теж приховуються
  });
  const sortRec = nodes => {
    nodes.sort((a, b) => new Date(a.created_at) - new Date(b.created_at));
    nodes.forEach(n => sortRec(n.replies));
    return nodes;
  };
  return sortRec(roots);
}
const countTree = nodes => nodes.reduce((s, n) => s + 1 + countTree(n.replies), 0);

// ===================== кеш популярних запитів =====================
class TtlCache {
  constructor(ttlMs, max) { this.ttl = ttlMs; this.max = max; this.map = new Map(); this.hits = 0; this.misses = 0; }
  get(key) {
    const e = this.map.get(key);
    if (!e || e.exp < Date.now()) { if (e) this.map.delete(key); this.misses++; return undefined; }
    this.map.delete(key); this.map.set(key, e);   // LRU: переносимо в кінець
    this.hits++;
    return e.value;
  }
  set(key, value) {
    if (this.map.size >= this.max) this.map.delete(this.map.keys().next().value);
    this.map.set(key, { value, exp: Date.now() + this.ttl });
  }
  clear() { const n = this.map.size; this.map.clear(); return n; }
  stats() {
    const total = this.hits + this.misses;
    return { entries: this.map.size, max: this.max, ttl_seconds: this.ttl / 1000, hits: this.hits, misses: this.misses, hit_rate: total ? +(this.hits / total).toFixed(3) : 0 };
  }
}
const cache = new TtlCache(60 * 1000, 200);
const cacheMw = (req, res, next) => {
  if (req.method !== "GET" || req.query.nocache || req.query.mine) return next();
  const key = req.originalUrl;
  const hit = cache.get(key);
  if (hit !== undefined) { res.set("X-Cache", "HIT"); return res.json(hit); }
  const send = res.json.bind(res);
  res.json = body => { if (res.statusCode === 200) cache.set(key, JSON.parse(JSON.stringify(body))); res.set("X-Cache", "MISS"); return send(body); };
  next();
};

// ===================== автентифікація (імітація входу) =====================
// Користувач передається заголовком X-User-Id; роль перевіряє сервер.
const auth = wrap(async (req, res, next) => {
  const id = req.get("X-User-Id");
  if (id) {
    if (!ObjectId.isValid(id)) throw new HttpError(400, "Некоректний X-User-Id");
    const user = await Users.findOne({ _id: new ObjectId(id), status: "active" }, { projection: { password_hash: 0 } });
    if (!user) throw new HttpError(401, "Користувача не знайдено");
    req.user = user;
  }
  next();
});
const need = (...roles) => (req, res, next) => {
  if (!req.user) return next(new HttpError(401, "Потрібно увійти (заголовок X-User-Id)"));
  if (roles.length && !roles.includes(req.user.role)) return next(new HttpError(403, "Недостатньо прав для цієї дії"));
  next();
};
const isOwnerOrAdmin = (req, post) => req.user && (req.user.role === "admin" || String(post.author.user_id) === String(req.user._id));

// ===================== лічильники (патерн Computed) =====================
async function adjustCounters(oldPost, newPost) {
  const contrib = p => (p && p.status === "published" ? { u: String(p.author.user_id), c: String(p.category.category_id) } : null);
  const a = contrib(oldPost), b = contrib(newPost);
  if (JSON.stringify(a) === JSON.stringify(b)) return;
  const ops = [];
  if (a) { ops.push(Users.updateOne({ _id: new ObjectId(a.u) }, { $inc: { "statistics.posts_count": -1 } })); ops.push(Categories.updateOne({ _id: new ObjectId(a.c) }, { $inc: { "statistics.posts_count": -1 } })); }
  if (b) { ops.push(Users.updateOne({ _id: new ObjectId(b.u) }, { $inc: { "statistics.posts_count": 1 } })); ops.push(Categories.updateOne({ _id: new ObjectId(b.c) }, { $inc: { "statistics.posts_count": 1 } })); }
  await Promise.all(ops);
}

// ===================== валідація полів поста =====================
function validatePostFields(body, partial) {
  const out = {};
  if (!partial || body.title !== undefined) {
    const t = String(body.title || "").trim();
    if (t.length < 3 || t.length > 200) throw new HttpError(400, "Назва має містити від 3 до 200 символів");
    out.title = t;
  }
  if (!partial || body.content !== undefined) {
    const c = String(body.content || "").trim();
    if (c.length < 100) throw new HttpError(400, "Текст статті має містити щонайменше 100 символів");
    out.content = c;
  }
  if (body.excerpt !== undefined) out.excerpt = String(body.excerpt).trim().slice(0, 300);
  if (body.tags !== undefined) out.tags = normalizeTags(body.tags);
  if (body.status !== undefined) {
    if (!["draft", "published", "archived"].includes(body.status)) throw new HttpError(400, "Некоректний статус");
    out.status = body.status;
  }
  return out;
}

// ===================== застосунок =====================
const app = express();
app.use(express.json({ limit: "200kb" }));
app.use(express.static(path.join(__dirname, "public")));
app.use("/api", auth);

const ROUTES = [
  ["GET", "/api", "опис API", "будь-хто"],
  ["GET", "/api/users", "користувачі для імітації входу", "будь-хто"],
  ["GET", "/api/categories", "категорії", "будь-хто (кеш)"],
  ["GET", "/api/tags", "теги з кількістю постів", "будь-хто (кеш)"],
  ["GET", "/api/posts", "список: q, tags, mode=all|any, category, author, sort=new|popular|rating, page, perPage, mine=1", "будь-хто (кеш)"],
  ["GET", "/api/posts/nearby", "пости поруч: lat, lon, radius (км)", "будь-хто"],
  ["GET", "/api/posts/:id", "пост із деревом коментарів (збільшує лічильник переглядів)", "будь-хто"],
  ["POST", "/api/posts", "створити пост", "author, admin"],
  ["PUT", "/api/posts/:id", "редагувати пост (нова версія)", "власник, admin"],
  ["DELETE", "/api/posts/:id", "видалити пост", "власник, admin"],
  ["GET", "/api/posts/:id/history", "історія версій", "власник, admin"],
  ["POST", "/api/posts/:id/rollback", "відкат до версії {version}", "власник, admin"],
  ["GET", "/api/posts/:id/comments", "дерево коментарів", "будь-хто"],
  ["POST", "/api/posts/:id/comments", "новий коментар {text, parent_id?}", "будь-який користувач"],
  ["POST", "/api/posts/:id/vote", "лайк/дизлайк {value: 1|-1}", "будь-який користувач"],
  ["GET", "/api/moderation/comments", "коментарі за статусом: status=pending|approved|rejected", "admin"],
  ["POST", "/api/moderation/comments", "змінити статус {post_id, comment_id, status}", "admin"],
  ["GET", "/api/notifications", "сповіщення користувача", "будь-який користувач"],
  ["POST", "/api/notifications/read", "позначити прочитаними {ids?}", "будь-який користувач"],
  ["GET", "/api/stats/dashboard", "статистика для аналітичної панелі", "будь-хто (кеш)"],
  ["GET", "/api/cache/stats", "стан кешу", "будь-хто"],
  ["POST", "/api/cache/clear", "очистити кеш", "admin"]
];
app.get("/api", (req, res) => res.json({
  name: "Blog API (ЛР7)", auth: "заголовок X-User-Id (значення _id із /api/users)",
  routes: ROUTES.map(([method, path, description, access]) => ({ method, path, description, access }))
}));

app.get("/api/users", wrap(async (req, res) => {
  const users = await Users.find({ status: "active" }, { projection: { username: 1, role: 1, "profile.full_name": 1, "profile.avatar_url": 1 } })
    .sort({ role: 1, username: 1 }).toArray();
  res.json(users);
}));

app.get("/api/categories", cacheMw, wrap(async (req, res) => {
  res.json(await Categories.find({}, { projection: { name: 1, slug: 1, description: 1, "statistics.posts_count": 1 } }).sort({ name: 1 }).toArray());
}));

app.get("/api/tags", cacheMw, wrap(async (req, res) => {
  res.json(await Posts.aggregate([
    { $match: { status: "published" } }, { $unwind: "$tags" },
    { $group: { _id: "$tags", posts: { $sum: 1 } } },
    { $sort: { posts: -1, _id: 1 } }, { $limit: 40 },
    { $project: { _id: 0, tag: "$_id", posts: 1 } }
  ]).toArray());
}));

// ---------- список постів: пошук, теги, категорія, пагінація через $facet ----------
app.get("/api/posts", cacheMw, wrap(async (req, res) => {
  const q = String(req.query.q || "").trim();
  const perPage = Math.min(Math.max(parseInt(req.query.perPage, 10) || 9, 1), 50);
  const page = Math.max(parseInt(req.query.page, 10) || 1, 1);
  const match = {};
  if (req.query.mine) {
    if (!req.user) throw new HttpError(401, "Потрібно увійти");
    match["author.user_id"] = req.user._id;
  } else {
    match.status = "published";
    if (req.query.author) match["author.user_id"] = toOid(String(req.query.author), "author");
  }
  if (req.query.category) {
    const c = String(req.query.category);
    match["category.category_id"] = ObjectId.isValid(c) && c.length === 24 ? new ObjectId(c)
      : (await Categories.findOne({ slug: c }, { projection: { _id: 1 } }))?._id || new ObjectId();
  }
  const tags = req.query.tags ? normalizeTags(String(req.query.tags)) : [];
  if (tags.length) match.tags = req.query.mode === "any" ? { $in: tags } : { $all: tags };

  let useText = false;
  if (q) {
    // 1) повнотекстовий пошук ($text); 2) якщо нічого — пошук за основами слів (для словоформ української)
    const probe = { ...match, $text: { $search: q } };
    if (await Posts.countDocuments(probe, { limit: 1 })) { Object.assign(match, { $text: { $search: q } }); useText = true; }
    else {
      const st = stems(q);
      if (!st.length) match._id = new ObjectId();   // порожній результат
      else match.search_terms = { $all: st };
    }
  }

  let sort = { published_at: -1, _id: -1 };
  const mode = req.query.sort || (useText ? "relevance" : "new");
  const pipeline = [{ $match: match }];
  if (mode === "popular") sort = { "statistics.views": -1, _id: -1 };
  else if (mode === "rating") { pipeline.push({ $addFields: { _rating: { $subtract: ["$statistics.likes", "$statistics.dislikes"] } } }); sort = { _rating: -1, _id: -1 }; }
  else if (mode === "relevance" && useText) { pipeline.push({ $addFields: { _score: { $meta: "textScore" } } }); sort = { _score: -1, _id: -1 }; }
  pipeline.push({ $sort: sort });
  pipeline.push({ $facet: {
    items: [
      { $skip: (page - 1) * perPage }, { $limit: perPage },
      { $project: { content: 0, comments: 0, votes: 0, search_terms: 0, _score: 0, _rating: 0 } }
    ],
    total: [{ $count: "count" }]
  } });
  const [r] = await Posts.aggregate(pipeline).toArray();
  const total = r.total[0]?.count || 0;
  res.json({ items: r.items, total, page, perPage, pages: Math.max(Math.ceil(total / perPage), 1), search: q ? (useText ? "text" : "stems") : null });
}));

// ---------- пости поруч ($geoNear) ----------
app.get("/api/posts/nearby", wrap(async (req, res) => {
  const lat = Number(req.query.lat), lon = Number(req.query.lon);
  const radius = Number(req.query.radius || 200);
  if (!Number.isFinite(lat) || !Number.isFinite(lon) || lat < -90 || lat > 90 || lon < -180 || lon > 180) throw new HttpError(400, "Потрібні коректні lat і lon");
  if (!Number.isFinite(radius) || radius <= 0 || radius > 20000) throw new HttpError(400, "Радіус має бути в межах від 0 до 20000 км");
  const items = await Posts.aggregate([
    { $geoNear: { near: { type: "Point", coordinates: [lon, lat] }, distanceField: "distance_m", maxDistance: radius * 1000, spherical: true, query: { status: "published" } } },
    { $limit: 100 },
    { $project: { title: 1, excerpt: 1, "author.username": 1, "category.name": 1, location: 1, "statistics.views": 1, distance_km: { $round: [{ $divide: ["$distance_m", 1000] }, 1] } } }
  ]).toArray();
  res.json({ center: { lat, lon }, radius_km: radius, count: items.length, items });
}));

// ---------- створення поста ----------
app.post("/api/posts", need("author", "admin"), wrap(async (req, res) => {
  const f = validatePostFields(req.body, false);
  const cat = await Categories.findOne({ _id: toOid(String(req.body.category_id || ""), "category_id") });
  if (!cat) throw new HttpError(400, "Категорію не знайдено");
  const loc = parseLocation(req.body.location);
  const now = new Date();
  const status = f.status || "published";
  const excerpt = f.excerpt || (f.content.length > 160 ? f.content.slice(0, 157) + "..." : f.content);
  const doc = {
    title: f.title, slug: slugify(f.title), content: f.content, excerpt,
    author: { user_id: req.user._id, username: req.user.username, avatar_url: req.user.profile?.avatar_url || "" },
    category: { category_id: cat._id, name: cat.name },
    tags: f.tags || [],
    search_terms: stems(`${f.title} ${excerpt} ${f.content}`),
    featured_image: req.body.featured_image ? String(req.body.featured_image).slice(0, 500) : `https://picsum.photos/seed/${Date.now()}/800/400`,
    status, version: 1, votes: [], comments: [],
    statistics: { views: 0, likes: 0, dislikes: 0, comments_count: 0 },
    created_at: now, updated_at: now, published_at: status === "published" ? now : null
  };
  if (loc) doc.location = loc;
  for (let attempt = 0; ; attempt++) {
    try { await Posts.insertOne(doc); break; }
    catch (e) {
      if (e.code === 11000 && attempt < 3) { doc.slug = `${slugify(f.title)}-${Date.now().toString(36)}`; delete doc._id; continue; }
      if (e.code === 121) throw new HttpError(400, "Документ не пройшов валідацію схеми");
      throw e;
    }
  }
  await adjustCounters(null, doc);
  cache.clear();
  res.status(201).json({ id: doc._id, slug: doc.slug });
}));

// ---------- один пост (збільшує лічильник переглядів) ----------
app.get("/api/posts/:id", wrap(async (req, res) => {
  const id = toOid(req.params.id);
  const post = await Posts.findOne({ _id: id }, { projection: { search_terms: 0 } });
  if (!post) throw new HttpError(404, "Пост не знайдено");
  if (post.status !== "published" && !isOwnerOrAdmin(req, post)) throw new HttpError(404, "Пост не знайдено");
  if (!req.query.noview) { await Posts.updateOne({ _id: id }, { $inc: { "statistics.views": 1 } }); post.statistics.views += 1; }
  const isAdmin = req.user?.role === "admin";
  const visible = post.comments.filter(c => c.status === "approved" || isAdmin || (req.user && String(c.author.user_id) === String(req.user._id)));
  const tree = buildTree(visible);
  const mine = req.user ? (post.votes || []).find(v => String(v.user_id) === String(req.user._id)) : null;
  delete post.votes; delete post.comments;
  res.json({ ...post, comments: tree, comments_total: countTree(tree), my_vote: mine ? mine.value : 0 });
}));

// ---------- редагування, версії, відкат ----------
const VERSION_KEYS = ["title", "content", "excerpt", "tags", "status"];
async function saveNewVersion(post, changes, user, summary) {
  const changed = Object.keys(changes).filter(k => JSON.stringify(changes[k]) !== JSON.stringify(post[k]));
  if (!changed.length) throw new HttpError(400, "Немає змін для збереження");
  const snapshot = { category: post.category };
  VERSION_KEYS.forEach(k => { if (post[k] !== undefined) snapshot[k] = post[k]; });
  if (post.location) snapshot.location = post.location;
  try {
    await Versions.insertOne({
      post_id: post._id, version: post.version, snapshot,
      saved_by: { user_id: user._id, username: user.username }, saved_at: new Date(),
      change_summary: String(summary || "").slice(0, 200), changed_fields: changed
    });
  } catch (e) {
    if (e.code === 11000) throw new HttpError(409, "Пост щойно відредагував інший користувач. Оновіть сторінку.");
    throw e;
  }
  const set = { ...changes, updated_at: new Date() };
  const next = { ...post, ...changes };
  set.search_terms = stems(`${next.title} ${next.excerpt || ""} ${next.content}`);
  if (changes.status === "published" && !post.published_at) set.published_at = new Date();
  const unset = changes.location === null ? { location: "" } : undefined;
  if (changes.location === null) delete set.location;
  const update = { $set: set, $inc: { version: 1 } };
  if (unset) update.$unset = unset;
  // фільтр за version — оптимістичне блокування
  const r = await Posts.updateOne({ _id: post._id, version: post.version }, update);
  if (!r.matchedCount) {
    await Versions.deleteOne({ post_id: post._id, version: post.version });
    throw new HttpError(409, "Пост щойно відредагував інший користувач. Оновіть сторінку.");
  }
  await adjustCounters(post, { ...post, ...changes });
  cache.clear();
  return { version: post.version + 1, changed_fields: changed };
}

app.put("/api/posts/:id", need(), wrap(async (req, res) => {
  const post = await Posts.findOne({ _id: toOid(req.params.id) });
  if (!post) throw new HttpError(404, "Пост не знайдено");
  if (!isOwnerOrAdmin(req, post)) throw new HttpError(403, "Редагувати можна лише власні пости");
  const changes = validatePostFields(req.body, true);
  if (req.body.category_id) {
    const cat = await Categories.findOne({ _id: toOid(String(req.body.category_id), "category_id") });
    if (!cat) throw new HttpError(400, "Категорію не знайдено");
    changes.category = { category_id: cat._id, name: cat.name };
  }
  const loc = parseLocation(req.body.location);
  if (loc !== undefined) changes.location = loc;
  if (changes.location === null && !post.location) delete changes.location;
  res.json(await saveNewVersion(post, changes, req.user, req.body.change_summary));
}));

app.get("/api/posts/:id/history", need(), wrap(async (req, res) => {
  const post = await Posts.findOne({ _id: toOid(req.params.id) }, { projection: { title: 1, version: 1, updated_at: 1, author: 1 } });
  if (!post) throw new HttpError(404, "Пост не знайдено");
  if (!isOwnerOrAdmin(req, post)) throw new HttpError(403, "Історія доступна автору та адміністратору");
  const versions = await Versions.find({ post_id: post._id }).sort({ version: -1 }).toArray();
  res.json({ post_id: post._id, title: post.title, current_version: post.version, updated_at: post.updated_at, versions });
}));

app.post("/api/posts/:id/rollback", need(), wrap(async (req, res) => {
  const post = await Posts.findOne({ _id: toOid(req.params.id) });
  if (!post) throw new HttpError(404, "Пост не знайдено");
  if (!isOwnerOrAdmin(req, post)) throw new HttpError(403, "Недостатньо прав");
  const v = Number(req.body.version);
  const old = Number.isInteger(v) ? await Versions.findOne({ post_id: post._id, version: v }) : null;
  if (!old) throw new HttpError(404, "Версію не знайдено");
  const s = old.snapshot, changes = {};
  ["title", "content", "excerpt", "tags", "status", "category"].forEach(k => { if (s[k] !== undefined) changes[k] = s[k]; });
  // відкат створює НОВУ версію зі старим вмістом: історія не втрачається
  const result = await saveNewVersion(post, changes, req.user, `Відкат до версії ${v}`);
  res.json({ ...result, restored_from: v });
}));

app.delete("/api/posts/:id", need(), wrap(async (req, res) => {
  const post = await Posts.findOne({ _id: toOid(req.params.id) });
  if (!post) throw new HttpError(404, "Пост не знайдено");
  if (!isOwnerOrAdmin(req, post)) throw new HttpError(403, "Видаляти можна лише власні пости");
  await Posts.deleteOne({ _id: post._id });
  await Promise.all([Versions.deleteMany({ post_id: post._id }), Notifications.deleteMany({ "post.post_id": post._id }), adjustCounters(post, null)]);
  // лічильники коментарів користувачів (схвалені коментарі зникають разом із постом)
  const perUser = {};
  post.comments.filter(c => c.status === "approved").forEach(c => { perUser[c.author.user_id] = (perUser[c.author.user_id] || 0) + 1; });
  await Promise.all(Object.entries(perUser).map(([uid, n]) => Users.updateOne({ _id: new ObjectId(uid) }, { $inc: { "statistics.comments_count": -n } })));
  cache.clear();
  res.json({ deleted: true });
}));

// ---------- коментарі ----------
app.get("/api/posts/:id/comments", wrap(async (req, res) => {
  const post = await Posts.findOne({ _id: toOid(req.params.id) }, { projection: { comments: 1, status: 1, author: 1 } });
  if (!post || (post.status !== "published" && !isOwnerOrAdmin(req, post))) throw new HttpError(404, "Пост не знайдено");
  const isAdmin = req.user?.role === "admin";
  const tree = buildTree(post.comments.filter(c => c.status === "approved" || isAdmin || (req.user && String(c.author.user_id) === String(req.user._id))));
  res.json({ total: countTree(tree), comments: tree });
}));

app.post("/api/posts/:id/comments", need(), wrap(async (req, res) => {
  const text = String(req.body.text || "").trim();
  if (!text || text.length > 2000) throw new HttpError(400, "Коментар має містити від 1 до 2000 символів");
  const post = await Posts.findOne({ _id: toOid(req.params.id), status: "published" }, { projection: { title: 1, author: 1, comments: 1 } });
  if (!post) throw new HttpError(404, "Пост не знайдено");
  let parentId = null;
  if (req.body.parent_id) {
    parentId = toOid(String(req.body.parent_id), "parent_id");
    const parent = post.comments.find(c => String(c.comment_id) === String(parentId));
    if (!parent) throw new HttpError(400, "Батьківський коментар не знайдено");
    if (parent.status !== "approved") throw new HttpError(400, "Відповідати можна лише на схвалені коментарі");
  }
  const status = req.user.role === "admin" ? "approved" : "pending";   // коментарі читачів і авторів проходять модерацію
  const comment = {
    comment_id: new ObjectId(), parent_id: parentId,
    author: { user_id: req.user._id, username: req.user.username },
    text, status, likes: 0, created_at: new Date()
  };
  await Posts.updateOne({ _id: post._id }, { $push: { comments: comment }, $inc: { "statistics.comments_count": status === "approved" ? 1 : 0 } });
  if (status === "approved") await Users.updateOne({ _id: req.user._id }, { $inc: { "statistics.comments_count": 1 } });
  if (String(post.author.user_id) !== String(req.user._id)) {
    await Notifications.insertOne({
      user_id: post.author.user_id, type: parentId ? "comment_reply" : "new_comment",
      post: { post_id: post._id, title: post.title }, comment_id: comment.comment_id,
      from: { user_id: req.user._id, username: req.user.username },
      text: `${req.user.username} ${parentId ? "відповів(ла) у коментарях" : "залишив(ла) коментар"} до вашого поста${status === "pending" ? " (очікує модерації)" : ""}`,
      read: false, created_at: new Date()
    });
  }
  cache.clear();
  res.status(201).json({ comment_id: comment.comment_id, status });
}));

// ---------- рейтинг: лайк/дизлайк (повторний клік скасовує голос) ----------
app.post("/api/posts/:id/vote", need(), wrap(async (req, res) => {
  const value = Number(req.body.value);
  if (value !== 1 && value !== -1) throw new HttpError(400, "value має бути 1 або -1");
  const uid = req.user._id, id = toOid(req.params.id);
  const others = { $filter: { input: "$votes", cond: { $ne: ["$$this.user_id", uid] } } };
  const same = { $gt: [{ $size: { $filter: { input: "$votes", cond: { $and: [{ $eq: ["$$this.user_id", uid] }, { $eq: ["$$this.value", value] }] } } } }, 0] };
  // одна атомарна операція: оновлення через aggregation pipeline
  const r = await Posts.updateOne({ _id: id, status: "published" }, [
    { $set: { votes: { $cond: [same, others, { $concatArrays: [others, [{ $literal: { user_id: uid, value, at: new Date() } }]] }] } } },
    { $set: {
        "statistics.likes": { $size: { $filter: { input: "$votes", cond: { $eq: ["$$this.value", 1] } } } },
        "statistics.dislikes": { $size: { $filter: { input: "$votes", cond: { $eq: ["$$this.value", -1] } } } } } }
  ]);
  if (!r.matchedCount) throw new HttpError(404, "Пост не знайдено");
  const p = await Posts.findOne({ _id: id }, { projection: { statistics: 1, votes: 1 } });
  const mine = p.votes.find(v => String(v.user_id) === String(uid));
  cache.clear();
  res.json({ likes: p.statistics.likes, dislikes: p.statistics.dislikes, my_vote: mine ? mine.value : 0 });
}));

// ---------- модерація ----------
app.get("/api/moderation/comments", need("admin"), wrap(async (req, res) => {
  const status = String(req.query.status || "pending");
  if (!["pending", "approved", "rejected"].includes(status)) throw new HttpError(400, "Некоректний статус");
  const [items, counts] = await Promise.all([
    Posts.aggregate([
      { $match: { "comments.status": status } }, { $unwind: "$comments" }, { $match: { "comments.status": status } },
      { $project: { _id: 0, post_id: "$_id", post_title: "$title", comment: "$comments" } },
      { $sort: { "comment.created_at": -1 } }, { $limit: 200 }
    ]).toArray(),
    Posts.aggregate([{ $unwind: "$comments" }, { $group: { _id: "$comments.status", n: { $sum: 1 } } }]).toArray()
  ]);
  res.json({ status, items, counts: Object.fromEntries(counts.map(c => [c._id, c.n])) });
}));

app.post("/api/moderation/comments", need("admin"), wrap(async (req, res) => {
  const status = req.body.status;
  if (!["pending", "approved", "rejected"].includes(status)) throw new HttpError(400, "Некоректний статус");
  const postId = toOid(String(req.body.post_id || ""), "post_id"), commentId = toOid(String(req.body.comment_id || ""), "comment_id");
  const post = await Posts.findOne({ _id: postId }, { projection: { title: 1, author: 1, comments: { $elemMatch: { comment_id: commentId } } } });
  const cur = post?.comments?.[0];
  if (!cur) throw new HttpError(404, "Коментар не знайдено");
  if (cur.status === status) return res.json({ status, unchanged: true });
  const delta = (status === "approved" ? 1 : 0) - (cur.status === "approved" ? 1 : 0);
  const r = await Posts.updateOne(
    { _id: postId, comments: { $elemMatch: { comment_id: commentId, status: cur.status } } },
    { $set: { "comments.$[c].status": status, "comments.$[c].moderated_by": req.user.username, "comments.$[c].moderated_at": new Date() },
      $inc: { "statistics.comments_count": delta } },
    { arrayFilters: [{ "c.comment_id": commentId }] }
  );
  if (!r.matchedCount) throw new HttpError(409, "Статус коментаря вже змінено");
  if (delta) await Users.updateOne({ _id: cur.author.user_id }, { $inc: { "statistics.comments_count": delta } });
  if (String(cur.author.user_id) !== String(req.user._id)) {
    await Notifications.insertOne({
      user_id: cur.author.user_id, type: "comment_moderated", post: { post_id: postId, title: post.title }, comment_id: commentId,
      from: { user_id: req.user._id, username: req.user.username },
      text: status === "approved" ? "Ваш коментар схвалено" : status === "rejected" ? "Ваш коментар відхилено модератором" : "Ваш коментар повернуто на перевірку",
      read: false, created_at: new Date()
    });
  }
  cache.clear();
  res.json({ status, from: cur.status });
}));

// ---------- сповіщення ----------
app.get("/api/notifications", need(), wrap(async (req, res) => {
  const filter = { user_id: req.user._id };
  if (req.query.unread) filter.read = false;
  const [items, unread] = await Promise.all([
    Notifications.find(filter).sort({ created_at: -1 }).limit(100).toArray(),
    Notifications.countDocuments({ user_id: req.user._id, read: false })
  ]);
  res.json({ unread, items });
}));

app.post("/api/notifications/read", need(), wrap(async (req, res) => {
  const filter = { user_id: req.user._id, read: false };
  if (Array.isArray(req.body.ids) && req.body.ids.length) filter._id = { $in: req.body.ids.map(i => toOid(String(i))) };
  const r = await Notifications.updateMany(filter, { $set: { read: true } });
  res.json({ marked: r.modifiedCount });
}));

// ---------- аналітика ----------
app.get("/api/stats/dashboard", cacheMw, wrap(async (req, res) => {
  const published = { $match: { status: "published" } };
  const [totals, topAuthors, categories, tags, byMonth, commentStatus, topPosts, usersCount] = await Promise.all([
    Posts.aggregate([published, { $group: {
      _id: null, posts: { $sum: 1 }, views: { $sum: "$statistics.views" }, likes: { $sum: "$statistics.likes" },
      dislikes: { $sum: "$statistics.dislikes" }, comments: { $sum: { $size: "$comments" } } } }]).toArray(),
    Posts.aggregate([published, { $group: { _id: "$author.username", posts: { $sum: 1 }, views: { $sum: "$statistics.views" } } },
      { $sort: { posts: -1, views: -1 } }, { $limit: 10 }, { $project: { _id: 0, username: "$_id", posts: 1, views: 1 } }]).toArray(),
    Posts.aggregate([published, { $group: { _id: "$category.name", posts: { $sum: 1 }, views: { $sum: "$statistics.views" } } },
      { $sort: { posts: -1, views: -1 } }, { $project: { _id: 0, category: "$_id", posts: 1, views: 1 } }]).toArray(),
    Posts.aggregate([published, { $unwind: "$tags" }, { $group: { _id: "$tags", posts: { $sum: 1 } } },
      { $sort: { posts: -1, _id: 1 } }, { $limit: 10 }, { $project: { _id: 0, tag: "$_id", posts: 1 } }]).toArray(),
    Posts.aggregate([published, { $group: { _id: { $dateToString: { format: "%Y-%m", date: "$published_at" } }, posts: { $sum: 1 }, views: { $sum: "$statistics.views" } } },
      { $sort: { _id: 1 } }, { $project: { _id: 0, month: "$_id", posts: 1, views: 1 } }]).toArray(),
    Posts.aggregate([{ $unwind: "$comments" }, { $group: { _id: "$comments.status", n: { $sum: 1 } } }]).toArray(),
    Posts.aggregate([published, { $sort: { "statistics.views": -1 } }, { $limit: 5 },
      { $project: { title: 1, views: "$statistics.views", likes: "$statistics.likes" } }]).toArray(),
    Users.countDocuments({ status: "active" })
  ]);
  res.json({
    totals: { ...(totals[0] || { posts: 0, views: 0, likes: 0, dislikes: 0, comments: 0 }), _id: undefined, users: usersCount },
    topAuthors, categories, tags, byMonth, topPosts,
    commentStatus: Object.fromEntries(commentStatus.map(c => [c._id, c.n])),
    generated_at: new Date()
  });
}));

app.get("/api/cache/stats", (req, res) => res.json(cache.stats()));
app.post("/api/cache/clear", need("admin"), (req, res) => res.json({ cleared: cache.clear() }));

// ---------- помилки ----------
app.use("/api", (req, res, next) => next(new HttpError(404, "Маршрут не знайдено")));
app.use((err, req, res, next) => {
  if (err.type === "entity.parse.failed") err = new HttpError(400, "Некоректний JSON");
  if (err.code === 121) err = new HttpError(400, "Дані не пройшли валідацію схеми колекції");
  const status = err.status || 500;
  if (status >= 500) console.error(err);
  res.status(status).json({ error: status >= 500 ? "Внутрішня помилка сервера" : err.message });
});

// ===================== запуск =====================
(async () => {
  await client.connect();
  db = client.db(DB_NAME);
  Posts = db.collection("posts"); Users = db.collection("users"); Categories = db.collection("categories");
  Versions = db.collection("post_versions"); Notifications = db.collection("notifications");
  try { await Posts.createIndex({ location: "2dsphere" }, { name: "location_2dsphere" }); } catch (e) { console.warn("2dsphere:", e.message); }
  app.listen(PORT, () => console.log(`Сервер працює: http://localhost:${PORT}  (API: /api)`));
})().catch(e => { console.error("Не вдалося запустити сервер:", e.message); process.exit(1); });
