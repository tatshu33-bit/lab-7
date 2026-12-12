// Спільний код вебінтерфейсу: запити до API, шапка з вибором користувача, допоміжні функції, прості SVG-графіки.
const App = (() => {
  const LS_KEY = "blog_user_id";
  let users = [];
  let me = null;

  function esc(v) {
    return String(v ?? "").replace(/[&<>"']/g, ch => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[ch]));
  }
  function fmtDate(v, withTime) {
    const d = new Date(v);
    if (isNaN(d)) return "";
    return withTime ? d.toLocaleString("uk-UA", { dateStyle: "medium", timeStyle: "short" }) : d.toLocaleDateString("uk-UA");
  }
  async function api(path, { method = "GET", body } = {}) {
    const headers = { "Content-Type": "application/json" };
    const id = localStorage.getItem(LS_KEY);
    if (id) headers["X-User-Id"] = id;
    const res = await fetch("/api" + path, { method, headers, body: body ? JSON.stringify(body) : undefined });
    let data = null;
    try { data = await res.json(); } catch (e) { /* порожня відповідь */ }
    if (!res.ok) throw new Error((data && data.error) || `Помилка ${res.status}`);
    return data;
  }
  function notify(el, type, text) {
    el.innerHTML = text ? `<div class="alert ${type}">${esc(text)}</div>` : "";
  }
  const ROLE = { admin: "адміністратор", author: "автор", reader: "читач" };

  async function init(active) {
    users = await api("/users");
    const saved = localStorage.getItem(LS_KEY);
    me = users.find(u => u._id === saved) || null;
    if (!me) localStorage.removeItem(LS_KEY);
    let unread = 0;
    if (me) { try { unread = (await api("/notifications?unread=1")).unread; } catch (e) { /* ігноруємо */ } }
    const links = [
      ["index.html", "Стрічка"],
      ...(me && me.role !== "reader" ? [["new.html", "Новий пост"]] : []),
      ["nearby.html", "Поруч"],
      ["analytics.html", "Аналітика"],
      ...(me && me.role === "admin" ? [["moderation.html", "Модерація"]] : []),
      ...(me ? [["notifications.html", `Сповіщення${unread ? `<span class="badge">${unread}</span>` : ""}`]] : [])
    ];
    document.body.insertAdjacentHTML("afterbegin", `
      <header class="top"><div class="container">
        <a class="brand" href="index.html">📝 Блог на MongoDB</a>
        <nav>${links.map(([h, t]) => `<a href="${h}" class="${h === active ? "active" : ""}">${t}</a>`).join("")}</nav>
        <div class="userbox"><select id="userSelect" title="Імітація входу">
          <option value="">Гість</option>
          ${users.map(u => `<option value="${esc(u._id)}" ${me && me._id === u._id ? "selected" : ""}>${esc(u.username)} (${ROLE[u.role]})</option>`).join("")}
        </select></div>
      </div></header>`);
    document.getElementById("userSelect").onchange = e => {
      if (e.target.value) localStorage.setItem(LS_KEY, e.target.value); else localStorage.removeItem(LS_KEY);
      location.reload();
    };
    return me;
  }

  // ---------- прості SVG-графіки (без зовнішніх бібліотек) ----------
  const COLORS = ["#2c7be5", "#2e9e5b", "#d9962b", "#d64545", "#7c5cd6", "#17a2b8", "#e0699a", "#6b7a89", "#8bb33a", "#c0763b"];
  function barChart(el, items, labelKey, valueKey, title) {
    if (!items.length) { el.innerHTML = '<div class="empty">Немає даних</div>'; return; }
    const max = Math.max(...items.map(i => i[valueKey]), 1), rowH = 26, left = 150, w = 620;
    const h = items.length * rowH + 30;
    el.innerHTML = `<svg viewBox="0 0 ${w} ${h}" role="img" aria-label="${esc(title)}">` +
      items.map((it, i) => {
        const bw = Math.round((it[valueKey] / max) * (w - left - 60));
        const y = 10 + i * rowH;
        return `<text x="${left - 8}" y="${y + 14}" text-anchor="end">${esc(String(it[labelKey]).slice(0, 22))}</text>
          <rect x="${left}" y="${y}" width="${bw}" height="18" rx="3" fill="${COLORS[i % COLORS.length]}"></rect>
          <text x="${left + bw + 6}" y="${y + 14}">${it[valueKey]}</text>`;
      }).join("") + "</svg>";
  }
  function lineChart(el, items, labelKey, valueKey, title) {
    if (!items.length) { el.innerHTML = '<div class="empty">Немає даних</div>'; return; }
    const w = 620, h = 240, pl = 40, pr = 16, pt = 16, pb = 36;
    const max = Math.max(...items.map(i => i[valueKey]), 1);
    const x = i => pl + (items.length === 1 ? (w - pl - pr) / 2 : (i * (w - pl - pr)) / (items.length - 1));
    const y = v => pt + (1 - v / max) * (h - pt - pb);
    const pts = items.map((it, i) => `${x(i)},${y(it[valueKey])}`).join(" ");
    const grid = [0, 0.5, 1].map(f => `<line x1="${pl}" x2="${w - pr}" y1="${y(max * f)}" y2="${y(max * f)}" stroke="#e1e6eb"></line><text x="${pl - 6}" y="${y(max * f) + 4}" text-anchor="end">${Math.round(max * f)}</text>`).join("");
    el.innerHTML = `<svg viewBox="0 0 ${w} ${h}" role="img" aria-label="${esc(title)}">${grid}
      <polyline points="${pts}" fill="none" stroke="#2c7be5" stroke-width="2.5"></polyline>
      ${items.map((it, i) => `<circle cx="${x(i)}" cy="${y(it[valueKey])}" r="4" fill="#2c7be5"><title>${esc(it[labelKey])}: ${it[valueKey]}</title></circle>
        <text x="${x(i)}" y="${h - 12}" text-anchor="middle">${esc(String(it[labelKey]).slice(2))}</text>`).join("")}</svg>`;
  }
  function donutChart(el, items, labelKey, valueKey, title) {
    const total = items.reduce((s, i) => s + i[valueKey], 0);
    if (!total) { el.innerHTML = '<div class="empty">Немає даних</div>'; return; }
    const r = 70, c = 2 * Math.PI * r;
    let offset = 0;
    const arcs = items.map((it, i) => {
      const len = (it[valueKey] / total) * c;
      const s = `<circle r="${r}" cx="100" cy="100" fill="none" stroke="${COLORS[i % COLORS.length]}" stroke-width="32" stroke-dasharray="${len} ${c - len}" stroke-dashoffset="${-offset}" transform="rotate(-90 100 100)"><title>${esc(it[labelKey])}: ${it[valueKey]}</title></circle>`;
      offset += len; return s;
    }).join("");
    el.innerHTML = `<svg viewBox="0 0 420 200" role="img" aria-label="${esc(title)}">${arcs}
      <text x="100" y="105" text-anchor="middle" style="font-size:22px;font-weight:700">${total}</text>
      ${items.map((it, i) => `<rect x="230" y="${40 + i * 26}" width="14" height="14" rx="3" fill="${COLORS[i % COLORS.length]}"></rect>
        <text x="252" y="${52 + i * 26}">${esc(it[labelKey])}: ${it[valueKey]} (${Math.round(it[valueKey] / total * 100)}%)</text>`).join("")}</svg>`;
  }

  return { init, api, esc, fmtDate, notify, barChart, lineChart, donutChart, get me() { return me; }, ROLE };
})();
