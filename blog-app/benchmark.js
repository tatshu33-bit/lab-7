// Порівняння швидкості відповідей API з кешем і без нього.
// Сервер має працювати: node server.js. Запуск: node benchmark.js [кількість запитів]
const BASE = process.env.BASE_URL || "http://localhost:3000";
const N = Number(process.argv[2]) || 100;

async function time(url) {
  const t = performance.now();
  const res = await fetch(BASE + url);
  await res.arrayBuffer();
  return { ms: performance.now() - t, cache: res.headers.get("x-cache") };
}
const stat = arr => {
  const s = arr.slice().sort((a, b) => a - b);
  return { avg: s.reduce((a, b) => a + b, 0) / s.length, median: s[Math.floor(s.length / 2)], p95: s[Math.floor(s.length * 0.95)] };
};

(async () => {
  const targets = [
    ["Панель статистики", "/api/stats/dashboard"],
    ["Стрічка (сторінка 1)", "/api/posts?page=1&perPage=9"],
    ["Пошук за тегами", "/api/posts?tags=mongodb,nosql&mode=any"],
    ["Теги", "/api/tags"]
  ];
  const rows = [];
  for (const [label, url] of targets) {
    await time(url + (url.includes("?") ? "&" : "?") + "nocache=1");   // прогрів
    const nocache = [], cached = [];
    for (let i = 0; i < N; i++) nocache.push((await time(url + (url.includes("?") ? "&" : "?") + "nocache=1")).ms);
    await time(url);                                                       // заповнення кешу
    let hits = 0;
    for (let i = 0; i < N; i++) { const r = await time(url); cached.push(r.ms); if (r.cache === "HIT") hits++; }
    const a = stat(nocache), b = stat(cached);
    rows.push({
      "Запит": label,
      "без кешу, середнє мс": +a.avg.toFixed(2), "без кешу, p95 мс": +a.p95.toFixed(2),
      "з кешем, середнє мс": +b.avg.toFixed(2), "з кешем, p95 мс": +b.p95.toFixed(2),
      "прискорення": +(a.avg / b.avg).toFixed(1) + "x", "влучань": `${hits}/${N}`
    });
  }
  console.log(`Запитів на кожен варіант: ${N}`);
  console.table(rows);
  console.log("Стан кешу:", await (await fetch(BASE + "/api/cache/stats")).json());
})().catch(e => { console.error("Не вдалося виконати (чи запущено сервер?):", e.message); process.exit(1); });
