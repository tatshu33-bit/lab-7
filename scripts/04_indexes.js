// ЛР7. Крок 3 і 5: індекси для пошуку постів за автором, категорією та датою.
// Запуск: mongosh --quiet --file scripts/04_indexes.js
// Спочатку індекси створюються на колекції posts, потім ефект вимірюється на 100 000 документів (posts_perf).

db = db.getSiblingDB("blog_system");

// Українського стемера серед мов текстових індексів немає, тому default_language: "none"
// (розбиття на слова без стемінгу, пошук чутливий до словоформ).
const postIndexes = [
  [{ "author.user_id": 1, created_at: -1 }, { name: "author_date" }],
  [{ "category.category_id": 1, status: 1, published_at: -1 }, { name: "category_status_date" }],
  [{ status: 1, published_at: -1 }, { name: "status_date" }],
  [{ tags: 1 }, { name: "tags" }],
  [{ search_terms: 1 }, { name: "search_terms" }],
  [{ "comments.status": 1 }, { name: "comment_status" }]
];
postIndexes.forEach(([k, o]) => db.posts.createIndex(k, o));
db.posts.createIndex(
  { title: "text", excerpt: "text", content: "text" },
  { name: "posts_text", default_language: "none", weights: { title: 10, excerpt: 3, content: 1 } }
);
console.log("Індекси колекції posts:");
console.table(db.posts.getIndexes().map(i => ({ name: i.name, key: JSON.stringify(i.key), unique: !!i.unique })));

// ---------- вимірювання на 100 000 документів ----------
const N = 100000;
const perf = db.getCollection("posts_perf");
perf.drop();
const authorIds = db.users.find({ role: "author" }).toArray().map(u => u._id);
const catIds = db.categories.find().toArray().map(c => c._id);
const base = Date.now();
console.log(`\nГенерація ${N} документів у posts_perf...`);
for (let start = 0; start < N; start += 10000) {
  const batch = [];
  for (let i = start; i < start + 10000; i++) {
    const d = new Date(base - Math.floor(Math.random() * 730) * 86400000);
    batch.push({
      title: `Пост ${i}`,
      author: { user_id: authorIds[i % authorIds.length], username: "u" + (i % authorIds.length) },
      category: { category_id: catIds[(i * 7) % catIds.length], name: "c" + ((i * 7) % catIds.length) },
      status: i % 10 === 0 ? "draft" : "published",
      created_at: d,
      published_at: d,
      tags: ["t" + (i % 50)],
      statistics: { views: i % 1000 }
    });
  }
  perf.insertMany(batch);
}
const A = authorIds[0], C = catIds[0];
const from = new Date(base - 30 * 86400000), to = new Date(base);
const queries = [
  ["Q1: пости автора (нові першими)", { "author.user_id": A }, { created_at: -1 }],
  ["Q2: категорія + статус, за датою", { "category.category_id": C, status: "published" }, { published_at: -1 }],
  ["Q3: опубліковані за останні 30 днів", { status: "published", published_at: { $gte: from, $lte: to } }, { published_at: -1 }]
];
function measure() {
  return queries.map(([label, q, s]) => {
    const ex = perf.find(q).sort(s).limit(20).explain("executionStats");
    const plan = JSON.stringify(ex.queryPlanner.winningPlan);
    return {
      query: label,
      plan: plan.includes("IXSCAN") ? "IXSCAN" : "COLLSCAN",
      sort_in_memory: plan.includes('"stage":"SORT"') ? "так" : "ні",
      docs_examined: ex.executionStats.totalDocsExamined,
      returned: ex.executionStats.nReturned,
      ms: ex.executionStats.executionTimeMillis
    };
  });
}
console.log("\nДО індексів:");
const before = measure();
console.table(before);

perf.createIndex({ "author.user_id": 1, created_at: -1 });
perf.createIndex({ "category.category_id": 1, status: 1, published_at: -1 });
perf.createIndex({ status: 1, published_at: -1 });
console.log("ПІСЛЯ індексів:");
const after = measure();
console.table(after);

console.log("Порівняння (для звіту):");
console.table(before.map((b, i) => ({
  query: b.query,
  "до: мс": b.ms, "до: переглянуто": b.docs_examined,
  "після: мс": after[i].ms, "після: переглянуто": after[i].docs_examined
})));
perf.drop();
