// ЛР7. Рівень 2: теги, повнотекстовий пошук, рейтинги, пагінація, перегляди, модерація.
// Запуск: mongosh --quiet --file scripts/05_level2.js
// Усі демонстраційні зміни виконуються на одному пості, а наприкінці пост повертається в початковий стан.

db = db.getSiblingDB("blog_system");

// ---------- 1. Теги: пошук за кількома тегами ----------
console.log("\n=== 1а. Пости, що мають УСІ теги (docker І kubernetes) ===");
console.table(db.posts.find({ tags: { $all: ["docker", "kubernetes"] } }, { title: 1, tags: 1 }).toArray()
  .map(p => ({ title: p.title, tags: p.tags.join(", ") })));
console.log("=== 1б. Пости, що мають БУДЬ-ЯКИЙ тег (mongodb АБО nosql) ===");
console.table(db.posts.find({ tags: { $in: ["mongodb", "nosql"] } }, { title: 1, tags: 1 }).toArray()
  .map(p => ({ title: p.title, tags: p.tags.join(", ") })));

// ---------- 2. Повнотекстовий пошук ----------
console.log("\n=== 2а. $text: слово 'індекси' (за вагою) ===");
console.table(db.posts.find({ $text: { $search: "індекси" } }, { title: 1, score: { $meta: "textScore" } })
  .sort({ score: { $meta: "textScore" } }).limit(5).toArray().map(p => ({ title: p.title, score: +p.score.toFixed(2) })));
console.log("=== 2б. $text: точна фраза і виключення слова ===");
console.log("фраза \"нових можливостей\":", db.posts.countDocuments({ $text: { $search: "\"нових можливостей\"" } }));
console.log("'тестування -автоматизація':", db.posts.countDocuments({ $text: { $search: "тестування -автоматизація" } }));

// Стемінг для українських слів (та сама функція, що в seed і на сервері)
const STOP = new Set(["або", "але", "для", "що", "який", "яка", "яке", "які", "цей", "ця", "це", "ці", "такий", "від", "про", "при", "над", "під", "між", "його", "вона", "вони", "коли", "тому", "чому", "також", "після", "перед", "через"]);
function stems(text) {
  const words = (text || "").toLowerCase().replace(/['’ʼ`]/g, "").match(/[\p{L}\p{N}]+/gu) || [];
  const out = new Set();
  for (const w of words) { if (w.length >= 4 && !STOP.has(w)) out.add(w.slice(0, 5)); }
  return Array.from(out);
}
console.log("=== 2в. Обмеження $text для української: інша словоформа ===");
console.log("$text 'індексів' (родовий відмінок):", db.posts.countDocuments({ $text: { $search: "індексів" } }), "постів");
console.log("пошук за основами search_terms:", db.posts.countDocuments({ search_terms: { $all: stems("індексів") } }), "постів");

// ---------- вибір демонстраційного поста ----------
const demo = db.posts.findOne({ status: "published" }, { sort: { published_at: 1 } });
const original = db.posts.findOne({ _id: demo._id });
const user = db.users.findOne({ username: "anna_reader" });
const admin = db.users.findOne({ username: "oksana_admin" });
console.log(`\nДемонстраційний пост: "${demo.title}"`);

// ---------- 3. Рейтинги: лайки/дизлайки з перемиканням ----------
function vote(postId, userId, value) {
  const others = { $filter: { input: "$votes", cond: { $ne: ["$$this.user_id", userId] } } };
  const same = { $gt: [{ $size: { $filter: { input: "$votes", cond: { $and: [{ $eq: ["$$this.user_id", userId] }, { $eq: ["$$this.value", value] }] } } } }, 0] };
  db.posts.updateOne({ _id: postId }, [
    { $set: { votes: { $cond: [same, others, { $concatArrays: [others, [{ $literal: { user_id: userId, value: value, at: new Date() } }]] }] } } },
    { $set: {
        "statistics.likes": { $size: { $filter: { input: "$votes", cond: { $eq: ["$$this.value", 1] } } } },
        "statistics.dislikes": { $size: { $filter: { input: "$votes", cond: { $eq: ["$$this.value", -1] } } } } } }
  ]);
  const s = db.posts.findOne({ _id: postId }, { statistics: 1 }).statistics;
  return { likes: s.likes, dislikes: s.dislikes };
}
// Ми прибираємо голос anna_reader (якщо був), щоб демонстрація була чистою
db.posts.updateOne({ _id: demo._id }, { $pull: { votes: { user_id: user._id } } });
console.log("\n=== 3. Рейтинг (один голос на користувача, повторний клік скасовує) ===");
console.log("лайк:           ", vote(demo._id, user._id, 1));
console.log("лайк ще раз:    ", vote(demo._id, user._id, 1), "(голос скасовано)");
console.log("дизлайк:        ", vote(demo._id, user._id, -1));
console.log("лайк (змінено): ", vote(demo._id, user._id, 1));

// ---------- 4. Пагінація через $facet ----------
function page(p, perPage) {
  return db.posts.aggregate([
    { $match: { status: "published" } },
    { $sort: { published_at: -1, _id: -1 } },
    { $facet: {
        items: [{ $skip: (p - 1) * perPage }, { $limit: perPage }, { $project: { title: 1, published_at: 1 } }],
        total: [{ $count: "count" }] } }
  ]).toArray()[0];
}
console.log("\n=== 4. Пагінація через $facet (по 10 на сторінку) ===");
[1, 5].forEach(p => {
  const r = page(p, 10);
  const total = r.total[0].count;
  console.log(`сторінка ${p} із ${Math.ceil(total / 10)}, усього ${total}; перший пост: ${r.items[0].title}`);
});

// ---------- 5. Перегляди: атомарний інкремент ----------
const v0 = db.posts.findOne({ _id: demo._id }, { "statistics.views": 1 }).statistics.views;
db.posts.updateOne({ _id: demo._id }, { $inc: { "statistics.views": 1 } });
db.posts.updateOne({ _id: demo._id }, { $inc: { "statistics.views": 1 } });
const v1 = db.posts.findOne({ _id: demo._id }, { "statistics.views": 1 }).statistics.views;
console.log(`\n=== 5. Перегляди: ${v0} -> ${v1} (два $inc) ===`);

// ---------- 6. Модерація коментарів ----------
const cid = new ObjectId();
db.posts.updateOne({ _id: demo._id }, { $push: { comments: {
  comment_id: cid, parent_id: null, author: { user_id: user._id, username: user.username },
  text: "Новий коментар, який очікує перевірки.", status: "pending", likes: 0, created_at: new Date() } } });
const pendingNow = db.posts.aggregate([
  { $match: { "comments.status": "pending" } }, { $unwind: "$comments" }, { $match: { "comments.status": "pending" } },
  { $count: "pending" }]).toArray()[0].pending;
console.log(`\n=== 6. Модерація: у черзі на перевірку ${pendingNow} коментарів (разом із новим) ===`);
function moderate(postId, commentId, status) {
  const cur = db.posts.findOne({ _id: postId }, { comments: { $elemMatch: { comment_id: commentId } } }).comments[0];
  const delta = (status === "approved" ? 1 : 0) - (cur.status === "approved" ? 1 : 0);
  db.posts.updateOne(
    { _id: postId, comments: { $elemMatch: { comment_id: commentId, status: cur.status } } },
    { $set: { "comments.$[c].status": status, "comments.$[c].moderated_by": admin.username, "comments.$[c].moderated_at": new Date() },
      $inc: { "statistics.comments_count": delta } },
    { arrayFilters: [{ "c.comment_id": commentId }] }
  );
  const p = db.posts.findOne({ _id: postId });
  return { from: cur.status, to: status, comments_count: p.statistics.comments_count };
}
console.log("схвалення:  ", moderate(demo._id, cid, "approved"));
console.log("відхилення: ", moderate(demo._id, cid, "rejected"));

// ---------- повернення початкового стану ----------
db.posts.replaceOne({ _id: demo._id }, original);
console.log("\nДемонстраційні зміни скасовано: пост повернено до початкового стану.");
