// Автоматична перевірка REST API. Сервер має працювати: node server.js
// Запуск: node api-test.js   (змінна BASE_URL задає адресу, за замовчуванням http://localhost:3000)
// Тест створює тестовий пост і наприкінці його видаляє.
const BASE = process.env.BASE_URL || "http://localhost:3000";
let passed = 0, failed = 0;

async function call(method, url, { user, body } = {}) {
  const headers = { "Content-Type": "application/json" };
  if (user) headers["X-User-Id"] = user._id;
  const res = await fetch(BASE + url, { method, headers, body: body ? JSON.stringify(body) : undefined });
  let data = null;
  try { data = await res.json(); } catch (e) { /* порожня відповідь */ }
  return { status: res.status, data, cache: res.headers.get("x-cache") };
}
function check(name, cond, extra = "") {
  if (cond) { passed++; console.log(`  ✓ ${name}`); }
  else { failed++; console.log(`  ✗ ${name} ${extra}`); }
}

(async () => {
  console.log(`Перевірка API: ${BASE}\n`);
  let r = await call("GET", "/api");
  check("GET /api повертає опис маршрутів", r.status === 200 && r.data.routes.length > 10);

  const users = (await call("GET", "/api/users")).data;
  const admin = users.find(u => u.role === "admin"), author = users.find(u => u.role === "author"), reader = users.find(u => u.role === "reader");
  check("є користувачі всіх ролей", !!(admin && author && reader));

  console.log("\nСписок, пошук, теги, пагінація");
  r = await call("GET", "/api/posts?perPage=10&page=1");
  check("пагінація: 10 постів на сторінці, total >= 50", r.status === 200 && r.data.items.length === 10 && r.data.total >= 50, JSON.stringify(r.data).slice(0, 120));
  const page5 = await call("GET", "/api/posts?perPage=10&page=5");
  check("п'ята сторінка існує", page5.data.items.length > 0 && page5.data.page === 5);
  r = await call("GET", "/api/posts?tags=docker,kubernetes&mode=all");
  check("пошук за множинними тегами (усі)", r.status === 200 && r.data.items.every(p => p.tags.includes("docker") && p.tags.includes("kubernetes")));
  const any = await call("GET", "/api/posts?tags=docker,kubernetes&mode=any");
  check("теги (будь-який) дають не менше, ніж (усі)", any.data.total >= r.data.total);
  r = await call("GET", "/api/posts?q=" + encodeURIComponent("індекси"));
  check("повнотекстовий пошук знаходить пости", r.status === 200 && r.data.total >= 1 && r.data.search === "text");
  r = await call("GET", "/api/posts?q=" + encodeURIComponent("індексів"));
  check("пошук за основою слова (інша словоформа)", r.status === 200 && r.data.total >= 1 && r.data.search === "stems");

  console.log("\nГеолокація");
  r = await call("GET", "/api/posts/nearby?lat=50.7472&lon=25.3424&radius=150");
  check("пости поруч із Луцьком (відсортовані за відстанню)", r.status === 200 && r.data.items.every((p, i, a) => i === 0 || a[i - 1].distance_km <= p.distance_km));
  r = await call("GET", "/api/posts/nearby?lat=abc&lon=1");
  check("некоректні координати -> 400", r.status === 400);

  console.log("\nСтворення поста та права доступу");
  const cat = (await call("GET", "/api/categories")).data[0];
  const newPost = { title: "Тестовий пост для перевірки API", category_id: cat._id, tags: "test, API", status: "published",
    content: "Це тестовий пост, створений автоматично скриптом api-test.js. ".repeat(3), location: { lat: 50.75, lon: 25.34, city: "Луцьк" } };
  r = await call("POST", "/api/posts", { user: reader, body: newPost });
  check("читач не може створювати пости (403)", r.status === 403);
  r = await call("POST", "/api/posts", { body: newPost });
  check("гість не може створювати пости (401)", r.status === 401);
  r = await call("POST", "/api/posts", { user: author, body: { ...newPost, content: "закоротко" } });
  check("валідація: короткий текст -> 400", r.status === 400);
  r = await call("POST", "/api/posts", { user: author, body: newPost });
  check("автор створює пост (201)", r.status === 201 && !!r.data.id, JSON.stringify(r.data));
  const id = r.data.id;

  console.log("\nПерегляди та рейтинг");
  const v1 = (await call("GET", `/api/posts/${id}`)).data;
  const v2 = (await call("GET", `/api/posts/${id}`)).data;
  check("лічильник переглядів збільшується", v2.statistics.views === v1.statistics.views + 1, `${v1.statistics.views} -> ${v2.statistics.views}`);
  r = await call("POST", `/api/posts/${id}/vote`, { user: reader, body: { value: 1 } });
  check("лайк: likes = 1", r.data.likes === 1 && r.data.my_vote === 1);
  r = await call("POST", `/api/posts/${id}/vote`, { user: reader, body: { value: -1 } });
  check("зміна на дизлайк: likes = 0, dislikes = 1", r.data.likes === 0 && r.data.dislikes === 1 && r.data.my_vote === -1);
  r = await call("POST", `/api/posts/${id}/vote`, { user: reader, body: { value: -1 } });
  check("повторний клік скасовує голос", r.data.dislikes === 0 && r.data.my_vote === 0);
  r = await call("POST", `/api/posts/${id}/vote`, { user: reader, body: { value: 5 } });
  check("некоректне значення голосу -> 400", r.status === 400);

  console.log("\nКоментарі, модерація, вкладені відповіді, сповіщення");
  r = await call("POST", `/api/posts/${id}/comments`, { user: reader, body: { text: "Перший коментар читача" } });
  check("коментар читача отримує статус pending", r.status === 201 && r.data.status === "pending");
  const cid = r.data.comment_id;
  let post = (await call("GET", `/api/posts/${id}?noview=1`)).data;
  check("гість не бачить непідтверджений коментар", post.comments.length === 0);
  post = (await call("GET", `/api/posts/${id}?noview=1`, { user: reader })).data;
  check("автор коментаря бачить його", post.comments.length === 1);
  r = await call("GET", "/api/notifications?unread=1", { user: author });
  check("автор поста отримав сповіщення", r.status === 200 && r.data.items.some(n => String(n.comment_id) === cid));
  r = await call("POST", "/api/moderation/comments", { user: reader, body: { post_id: id, comment_id: cid, status: "approved" } });
  check("читач не може модерувати (403)", r.status === 403);
  r = await call("GET", "/api/moderation/comments?status=pending", { user: admin });
  check("адміністратор бачить чергу модерації", r.status === 200 && r.data.items.some(i => String(i.comment.comment_id) === cid));
  r = await call("POST", "/api/moderation/comments", { user: admin, body: { post_id: id, comment_id: cid, status: "approved" } });
  check("адміністратор схвалює коментар", r.status === 200 && r.data.status === "approved");
  post = (await call("GET", `/api/posts/${id}?noview=1`)).data;
  check("схвалений коментар видно всім, comments_count = 1", post.comments.length === 1 && post.statistics.comments_count === 1);
  r = await call("POST", `/api/posts/${id}/comments`, { user: admin, body: { text: "Відповідь адміністратора", parent_id: cid } });
  check("відповідь на коментар (адміністратор: одразу approved)", r.status === 201 && r.data.status === "approved");
  post = (await call("GET", `/api/posts/${id}?noview=1`)).data;
  check("вкладеність: відповідь лежить у replies батьківського коментаря", post.comments.length === 1 && post.comments[0].replies.length === 1 && post.comments_total === 2);
  r = await call("POST", "/api/notifications/read", { user: author, body: {} });
  check("сповіщення можна позначити прочитаними", r.status === 200 && r.data.marked >= 1);

  console.log("\nВерсіонування");
  r = await call("PUT", `/api/posts/${id}`, { user: reader, body: { title: "Чужа зміна заголовка" } });
  check("чужий пост редагувати не можна (403)", r.status === 403);
  r = await call("PUT", `/api/posts/${id}`, { user: author, body: { title: "Оновлений заголовок тестового поста", change_summary: "Новий заголовок" } });
  check("редагування створює версію 2", r.status === 200 && r.data.version === 2, JSON.stringify(r.data));
  r = await call("PUT", `/api/posts/${id}`, { user: author, body: { title: "Оновлений заголовок тестового поста" } });
  check("редагування без змін -> 400", r.status === 400);
  r = await call("GET", `/api/posts/${id}/history`, { user: author });
  check("історія містить версію 1", r.status === 200 && r.data.current_version === 2 && r.data.versions.length === 1);
  r = await call("POST", `/api/posts/${id}/rollback`, { user: author, body: { version: 1 } });
  check("відкат створює версію 3", r.status === 200 && r.data.version === 3);
  post = (await call("GET", `/api/posts/${id}?noview=1`)).data;
  check("після відкату повернувся початковий заголовок", post.title === "Тестовий пост для перевірки API" && post.version === 3);

  console.log("\nКеш");
  await call("GET", "/api/stats/dashboard?nocache=1");
  const m = await call("GET", "/api/stats/dashboard");
  const h = await call("GET", "/api/stats/dashboard");
  check("перший запит MISS, повторний HIT", m.cache === "MISS" && h.cache === "HIT", `${m.cache}/${h.cache}`);
  check("панель містить totals і графіки", h.data.totals.posts >= 50 && h.data.topAuthors.length > 0 && h.data.byMonth.length > 0);
  await call("POST", `/api/posts/${id}/vote`, { user: reader, body: { value: 1 } });
  const afterWrite = await call("GET", "/api/stats/dashboard");
  check("запис скидає кеш (MISS після зміни даних)", afterWrite.cache === "MISS");
  r = await call("POST", "/api/cache/clear", { user: author });
  check("очищати кеш може лише admin (403)", r.status === 403);
  r = await call("GET", "/api/cache/stats");
  check("статистика кешу доступна", r.status === 200 && typeof r.data.hit_rate === "number");

  console.log("\nВидалення");
  r = await call("DELETE", `/api/posts/${id}`, { user: reader });
  check("читач не може видалити чужий пост (403)", r.status === 403);
  r = await call("DELETE", `/api/posts/${id}`, { user: author });
  check("автор видаляє власний пост", r.status === 200 && r.data.deleted === true);
  r = await call("GET", `/api/posts/${id}`);
  check("видалений пост -> 404", r.status === 404);
  r = await call("GET", "/api/posts/not-an-id");
  check("некоректний id -> 400", r.status === 400);

  console.log(`\nПідсумок: пройдено ${passed}, провалено ${failed}`);
  process.exit(failed ? 1 : 0);
})().catch(e => { console.error("Тест не вдалося виконати (чи запущено сервер?):", e.message); process.exit(2); });
