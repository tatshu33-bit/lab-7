// ЛР7. Рівень 3: геолокація, версіонування, вкладені коментарі, сповіщення.
// Запуск: mongosh --quiet --file scripts/06_level3.js
// Геодані постів зберігаються (їх використовує вебзастосунок), решта демонстраційних змін скасовується.
// Колекції post_versions і notifications створюються заново.

db = db.getSiblingDB("blog_system");

// ---------- 1. Геолокація ----------
const cities = [
  ["Київ", 30.5234, 50.4501], ["Львів", 24.0316, 49.8397], ["Одеса", 30.7233, 46.4825], ["Харків", 36.2304, 49.9935],
  ["Дніпро", 35.0462, 48.4647], ["Луцьк", 25.3424, 50.7472], ["Вінниця", 28.4682, 49.2328], ["Житомир", 28.6587, 50.2547],
  ["Полтава", 34.5514, 49.5883], ["Чернівці", 25.9358, 48.2921], ["Ужгород", 22.2879, 48.6208], ["Рівне", 26.2516, 50.6199],
  ["Тернопіль", 25.5948, 49.5535], ["Івано-Франківськ", 24.7111, 48.9226], ["Черкаси", 32.0598, 49.4444], ["Суми", 34.7981, 50.9077],
  ["Запоріжжя", 35.139, 47.8388], ["Миколаїв", 31.9946, 46.975], ["Чернігів", 31.2893, 51.4982], ["Хмельницький", 26.9871, 49.4229]
];
const ids = db.posts.find({}, { _id: 1 }).sort({ _id: 1 }).toArray();
let seed = 77; const r = () => { seed = (seed * 1664525 + 1013904223) % 4294967296; return seed / 4294967296; };
const geoOps = [];
ids.forEach((p, i) => {
  if (r() < 0.3) { geoOps.push({ updateOne: { filter: { _id: p._id }, update: { $unset: { location: "" } } } }); return; }  // ~30% постів без локації
  const c = cities[Math.floor(r() * cities.length)];
  const lon = +(c[1] + (r() - 0.5) * 0.1).toFixed(5), lat = +(c[2] + (r() - 0.5) * 0.1).toFixed(5);
  geoOps.push({ updateOne: { filter: { _id: p._id }, update: { $set: { location: { type: "Point", coordinates: [lon, lat], city: c[0] } } } } });
});
db.posts.bulkWrite(geoOps);
db.posts.createIndex({ location: "2dsphere" }, { name: "location_2dsphere" });
console.log("\n=== 1. Геолокація: пости з координатами:", db.posts.countDocuments({ location: { $exists: true } }), "із", ids.length, "===");

const lutsk = { type: "Point", coordinates: [25.3424, 50.7472] };
console.log("$geoNear від Луцька (відстань, км):");
console.table(db.posts.aggregate([
  { $geoNear: { near: lutsk, distanceField: "dist", spherical: true, query: { status: "published" } } },
  { $limit: 5 },
  { $project: { _id: 0, title: 1, city: "$location.city", km: { $round: [{ $divide: ["$dist", 1000] }, 1] } } }
]).toArray());
console.log("$geoWithin / $centerSphere (радіус 150 км від Луцька):");
console.log(db.posts.countDocuments({ location: { $geoWithin: { $centerSphere: [lutsk.coordinates, 150 / 6378.1] } } }), "постів");

// ---------- 2. Версіонування постів ----------
db.getCollection("post_versions").drop();
db.createCollection("post_versions", {
  validator: { $jsonSchema: {
    bsonType: "object",
    required: ["post_id", "version", "snapshot", "saved_by", "saved_at"],
    properties: {
      post_id: { bsonType: "objectId" },
      version: { bsonType: "number", minimum: 1 },
      snapshot: { bsonType: "object", required: ["title", "content", "status"] },
      saved_by: { bsonType: "object", required: ["user_id", "username"] },
      saved_at: { bsonType: "date" },
      change_summary: { bsonType: "string" },
      changed_fields: { bsonType: "array", items: { bsonType: "string" } }
    } } }
});
db.post_versions.createIndex({ post_id: 1, version: -1 }, { unique: true, name: "post_version" });

const demo = db.posts.findOne({ status: "published" }, { sort: { published_at: 1 } });
const original = db.posts.findOne({ _id: demo._id });
const editor = db.users.findOne({ _id: demo.author.user_id });

// Редагування: попередній стан зберігається в post_versions, поточна версія росте.
// Умова version у фільтрі — оптимістичне блокування (зміна за застарілою версією не виконується).
function edit(postId, changes, summary) {
  const cur = db.posts.findOne({ _id: postId });
  const keys = ["title", "content", "excerpt", "tags", "status"];
  const snapshot = {}; keys.forEach(k => { if (cur[k] !== undefined) snapshot[k] = cur[k]; });
  snapshot.category = cur.category;
  const changed = Object.keys(changes).filter(k => JSON.stringify(changes[k]) !== JSON.stringify(cur[k]));
  db.post_versions.insertOne({ post_id: postId, version: cur.version, snapshot, saved_by: { user_id: editor._id, username: editor.username }, saved_at: new Date(), change_summary: summary, changed_fields: changed });
  const res = db.posts.updateOne({ _id: postId, version: cur.version }, { $set: Object.assign({}, changes, { updated_at: new Date() }), $inc: { version: 1 } });
  return res.matchedCount;
}
console.log("\n=== 2. Версіонування ===");
console.log("редагування 1:", edit(demo._id, { title: demo.title + " (оновлено)" }, "Уточнено заголовок"), "оновлено");
console.log("редагування 2:", edit(demo._id, { excerpt: "Новий короткий опис статті." }, "Новий анонс"), "оновлено");
console.log("застаріла версія (кінцева версія зсунулася):",
  db.posts.updateOne({ _id: demo._id, version: 1 }, { $set: { title: "конфлікт" } }).matchedCount, "оновлено (очікується 0)");
console.table(db.post_versions.find({ post_id: demo._id }).sort({ version: 1 }).toArray()
  .map(v => ({ version: v.version, saved_by: v.saved_by.username, changed_fields: v.changed_fields.join(", "), summary: v.change_summary })));
// Відкат до версії 1: стан із версії стає новою версією (історія не губиться)
const v1 = db.post_versions.findOne({ post_id: demo._id, version: 1 });
console.log("відкат до версії 1:", edit(demo._id, { title: v1.snapshot.title, excerpt: v1.snapshot.excerpt }, "Відкат до версії 1"), "оновлено");
console.log("поточна версія:", db.posts.findOne({ _id: demo._id }).version, "| заголовок:", db.posts.findOne({ _id: demo._id }).title);

// ---------- 3. Вкладені коментарі: рекурсивне дерево ----------
function buildTree(flat) {
  const map = new Map();
  flat.forEach(c => map.set(String(c.comment_id), Object.assign({}, c, { replies: [] })));
  const roots = [];
  map.forEach(c => {
    if (!c.parent_id) roots.push(c);
    else if (map.has(String(c.parent_id))) map.get(String(c.parent_id)).replies.push(c);
  });
  return roots;
}
function printTree(nodes, depth) {  // рекурсивний обхід
  nodes.forEach(n => {
    console.log("  ".repeat(depth) + (depth ? "↳ " : "• ") + n.author.username + ": " + n.text.slice(0, 50));
    printTree(n.replies, depth + 1);
  });
}
const withReplies = db.posts.aggregate([
  { $addFields: { reply_count: { $size: { $filter: { input: "$comments", cond: { $ne: ["$$this.parent_id", null] } } } } } },
  { $sort: { reply_count: -1 } }, { $limit: 1 }]).toArray()[0];
console.log(`\n=== 3. Дерево коментарів поста "${withReplies.title}" (відповідей: ${withReplies.reply_count}) ===`);
printTree(buildTree(withReplies.comments.filter(c => c.status === "approved")), 0);

// ---------- 4. Сповіщення авторам ----------
db.getCollection("notifications").drop();
db.createCollection("notifications", {
  validator: { $jsonSchema: {
    bsonType: "object",
    required: ["user_id", "type", "text", "read", "created_at"],
    properties: {
      user_id: { bsonType: "objectId" },
      type: { enum: ["new_comment", "comment_reply", "comment_moderated"] },
      post: { bsonType: "object", properties: { post_id: { bsonType: "objectId" }, title: { bsonType: "string" } } },
      from: { bsonType: "object" },
      text: { bsonType: "string" },
      read: { bsonType: "bool" },
      created_at: { bsonType: "date" }
    } } }
});
db.notifications.createIndex({ user_id: 1, read: 1, created_at: -1 }, { name: "user_unread" });
const commenter = db.users.findOne({ username: "anna_reader" });
db.notifications.insertOne({
  user_id: demo.author.user_id, type: "new_comment",
  post: { post_id: demo._id, title: demo.title },
  from: { user_id: commenter._id, username: commenter.username },
  text: `${commenter.username} залишив(ла) коментар до вашого поста`, read: false, created_at: new Date() });
console.log("\n=== 4. Сповіщення: непрочитаних у автора", db.notifications.countDocuments({ user_id: demo.author.user_id, read: false }));
db.notifications.updateMany({ user_id: demo.author.user_id, read: false }, { $set: { read: true } });
console.log("після прочитання:", db.notifications.countDocuments({ user_id: demo.author.user_id, read: false }));

// ---------- скасування демонстраційних змін ----------
db.posts.replaceOne({ _id: demo._id }, original);
db.post_versions.deleteMany({});
db.notifications.deleteMany({});
console.log("\nДемонстраційні зміни скасовано (геодані й індекси залишено).");
