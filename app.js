/* 館藏借閱系統 — 前端
 * 有設定 API_URL：資料存在 Google 試算表（所有人共用）
 * 沒設定：示範模式，資料存在這個瀏覽器的 localStorage
 *
 * 一般使用者：查詢、借書、查自己的借閱
 * 管理員（密碼）：新增／修改／刪除書籍、辦理歸還、查看所有借閱
 * 權限檢查在後端（Code.gs），這裡只負責顯示對應的按鈕。
 */
(() => {
  "use strict";

  const CONFIG = Object.assign({ API_URL: "", TITLE: "館藏借閱系統" }, window.LIBRARY_CONFIG || {});
  const API_URL = String(CONFIG.API_URL || "").trim();
  const DEMO = !API_URL;
  const DAY = 24 * 60 * 60 * 1000;
  const POLL_MS = 30 * 1000;
  const PW_KEY = "library-admin-pw";
  const ME_KEY = "library-borrower";

  // 分類顏色（背景, 文字）。沒列在這裡的新分類會從 EXTRA_COLORS 依名稱自動配色
  const CATEGORY_COLORS = {
    "大專班類": ["#5b84ad", "#fff"],
    "儀軌類": ["#c49a45", "#2a1f08"],
    "師長教誡類": ["#9c5440", "#fff"],
    "未分類": ["#6f7f86", "#fff"],
  };
  const EXTRA_COLORS = [["#8576ab", "#fff"], ["#4c8a8f", "#fff"], ["#d9cfb2", "#2a2a22"], ["#b86a4b", "#fff"]];

  /* =====================================================
   * 資料層
   *   get()                → 公開資料
   *   post(action, body)   → { ok, message, data, error, auth }
   * ===================================================== */

  class AuthError extends Error {}

  const remote = {
    async get() {
      const res = await fetch(API_URL, { method: "GET", cache: "no-store" });
      return unwrap(await res.json()).data;
    },
    async post(action, body) {
      const res = await fetch(API_URL, {
        method: "POST",
        headers: { "Content-Type": "text/plain;charset=utf-8" }, // 避免 CORS 預檢
        body: JSON.stringify(Object.assign({ action }, body)),
      });
      return unwrap(await res.json());
    },
  };
  function unwrap(json) {
    if (json && json.ok) return json;
    const msg = (json && json.error) || "伺服器回應格式不正確";
    throw json && json.auth === false ? new AuthError(msg) : new Error(msg);
  }

  /* ---------- 示範模式：在瀏覽器裡模擬 Code.gs ---------- */
  const local = (() => {
    const KEY = "library-demo-v4";
    const ORDER = ["大專班類", "儀軌類", "師長教誡類"];
    const PASSWORD = "demo1234";
    const MAX = 50, DAYS = [7, 14, 30];
    const SEED = [
      ["新世紀生命價值觀-如俊法師大專營專題講座", "大專班類", 21], ["創造成功的生命", "大專班類", 24],
      ["讓生命最高綻放生命的光彩", "大專班類", 38], ["福智青年社學習手冊", "大專班類", 10],
      ["師父給我們的金色城堡大專班", "大專班類", 34], ["廣大供養儀軌(含二十一度母讚)", "儀軌類", 64],
      ["二十一度母讚", "儀軌類", 17], ["上師教誡 業果", "師長教誡類", 40], ["關愛教育", "師長教誡類", 39],
      ["美不勝收的菩提道次第廣論", "師長教誡類", 4], ["給青年的心靈禮物", "師長教誡類", 5],
      ["值得生生世世學的菩提道次第廣論", "師長教誡類", 4], ["護老會議", "師長教誡類", 1],
      ["見青年談學佛", "師長教誡類", 1], ["見青年廣論班_真實受用廣論", "師長教誡類", 1],
    ];
    const uid = () => (crypto.randomUUID ? crypto.randomUUID() : Date.now().toString(36) + Math.random().toString(36).slice(2));
    const seed = () => ({ books: SEED.map(([title, category, total]) => ({ id: uid(), title, category, total })), loans: [] });
    let db;
    try { db = JSON.parse(localStorage.getItem(KEY)); } catch (_) { db = null; }
    if (!db || !Array.isArray(db.books)) db = seed();
    const persist = () => { try { localStorage.setItem(KEY, JSON.stringify(db)); } catch (_) {} };
    const digits = (p) => String(p || "").replace(/\D/g, "");
    const outstanding = (l) => (l.returnedAt ? 0 : l.qty - l.returnedQty);
    const stock = () => db.books.map((b) => {
      const out = db.loans.filter((l) => l.bookId === b.id).reduce((s, l) => s + outstanding(l), 0);
      return { id: b.id, title: b.title, category: b.category || "未分類", total: b.total, out, available: Math.max(0, b.total - out) };
    });
    const categories = () => {
      const found = [...new Set(db.books.map((b) => b.category || "未分類"))];
      return ORDER.filter((c) => found.includes(c)).concat(found.filter((c) => !ORDER.includes(c)));
    };
    const publicData = () => ({
      books: stock(),
      categories: categories(),
      overdue: db.loans.filter((l) => outstanding(l) > 0 && l.dueAt < Date.now()).reduce((s, l) => s + outstanding(l), 0),
      maxPerBorrow: MAX, loanDays: DAYS, defaultLoanDays: 14,
    });
    const adminData = () => {
      const view = (l) => Object.assign({}, l, { outstanding: outstanding(l) });
      return Object.assign(publicData(), {
        admin: true,
        loans: db.loans.filter((l) => outstanding(l) > 0).sort((a, b) => a.dueAt - b.dueAt).map(view),
        history: db.loans.filter((l) => outstanding(l) === 0).sort((a, b) => b.returnedAt - a.returnedAt).slice(0, 50).map(view),
      });
    };
    const find = (id) => db.books.find((b) => b.id === id);
    const bookStock = (id) => stock().find((b) => b.id === id);
    const pub = {
      borrow({ bookId, borrower, phone, qty, days }) {
        borrower = String(borrower || "").trim(); phone = String(phone || "").replace(/[^\d+]/g, ""); qty = parseInt(qty, 10);
        if (!borrower) throw new Error("請填寫借閱人姓名");
        if (digits(phone).length < 8) throw new Error("請填寫正確的電話號碼");
        if (!(qty >= 1 && qty <= MAX)) throw new Error(`一次最多借 ${MAX} 本`);
        const b = bookStock(bookId);
        if (!b) throw new Error("找不到這本書，可能已經被下架");
        if (b.available <= 0) throw new Error(`《${b.title}》剛剛已全部借出`);
        if (qty > b.available) throw new Error(`《${b.title}》目前只剩 ${b.available} 本在架上`);
        const now = Date.now();
        db.loans.push({ id: uid(), bookId, title: b.title, borrower, phone, qty, returnedQty: 0, borrowedAt: now, dueAt: now + Number(days) * DAY, returnedAt: null });
        return `${borrower} 已借閱《${b.title}》${qty} 本，在架剩 ${b.available - qty} 本`;
      },
    };
    const admin = {
      login: () => "已登入管理員模式",
      adminData: () => "",
      add({ title, category, copies }) {
        title = String(title || "").replace(/\s+/g, " ").trim(); copies = parseInt(copies, 10);
        category = String(category || "").trim() || "未分類";
        if (!title) throw new Error("請填寫書名");
        if (!(copies >= 1 && copies <= 9999)) throw new Error("冊數請輸入 1 到 9999");
        const ex = db.books.find((b) => b.title === title);
        if (ex) { ex.total += copies; return `《${title}》增加 ${copies} 本，共 ${ex.total} 本`; }
        db.books.push({ id: uid(), title, category, total: copies });
        return `已新增《${title}》${copies} 本到${category}`;
      },
      update({ bookId, title, category, total }) {
        const b = find(bookId); if (!b) throw new Error("找不到這本書，可能已經被刪除");
        title = String(title || "").trim(); total = parseInt(total, 10);
        if (!title) throw new Error("請填寫書名");
        if (db.books.some((x) => x.id !== bookId && x.title === title)) throw new Error(`已經有另一本書叫《${title}》`);
        const out = bookStock(bookId).out;
        if (!(total >= out && total <= 9999)) throw new Error(`總冊數不能少於目前借出中的 ${out} 本`);
        b.title = title; b.total = total; b.category = String(category || "").trim() || "未分類";
        return `已更新《${title}》，總冊數 ${total} 本`;
      },
      delete({ bookId }) {
        const b = bookStock(bookId); if (!b) throw new Error("找不到這本書，可能已經被刪除");
        if (b.out) throw new Error(`《${b.title}》還有 ${b.out} 本借出中，請先歸還才能刪除`);
        db.books = db.books.filter((x) => x.id !== bookId);
        return `已刪除《${b.title}》`;
      },
      return({ loanId, qty }) {
        const l = db.loans.find((x) => x.id === loanId);
        if (!l) throw new Error("找不到這筆借閱紀錄");
        const o = outstanding(l);
        if (o <= 0) throw new Error("這筆借閱已經全部歸還了");
        qty = qty == null ? o : parseInt(qty, 10);
        if (!(qty >= 1 && qty <= o)) throw new Error(`歸還數量請輸入 1 到 ${o}`);
        l.returnedQty += qty;
        if (l.returnedQty >= l.qty) { l.returnedAt = Date.now(); return `《${l.title}》${l.borrower} 已全部歸還`; }
        return `《${l.title}》${l.borrower} 歸還 ${qty} 本，還有 ${l.qty - l.returnedQty} 本未還`;
      },
    };
    return {
      async get() { return publicData(); },
      async post(action, body) {
        await new Promise((r) => setTimeout(r, 150));
        if (action === "myLoans") {
          const p = digits(body.phone);
          if (p.length < 8) throw new Error("請輸入借書時填的電話");
          return { ok: true, data: { loans: db.loans.filter((l) => outstanding(l) > 0 && digits(l.phone) === p).sort((a, b) => a.dueAt - b.dueAt)
            .map((l) => ({ title: l.title, borrower: l.borrower, outstanding: outstanding(l), qty: l.qty, borrowedAt: l.borrowedAt, dueAt: l.dueAt, overdue: l.dueAt < Date.now() })) } };
        }
        if (admin[action]) {
          if (body.password !== PASSWORD) throw new AuthError("管理員密碼不正確");
          const message = admin[action](body); persist();
          return { ok: true, message, data: adminData() };
        }
        if (pub[action]) { const message = pub[action](body); persist(); return { ok: true, message, data: publicData() }; }
        throw new Error("不支援的操作");
      },
      reset() { db = seed(); persist(); },
    };
  })();

  const api = DEMO ? local : remote;

  /* ===================== 狀態 ===================== */
  let data = null;
  let lastSync = null;
  let syncError = null;
  let loading = false;
  let adminPw = sessionGet(PW_KEY);
  let myPhone = "";
  const ui = { query: "", status: "all", category: "all", loanQuery: "", highlight: null, newBookId: null };

  const isAdmin = () => !!adminPw;
  const $ = (s) => document.querySelector(s);
  const esc = (s) => String(s == null ? "" : s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const fmtDate = (t) => { const d = new Date(t); return `${d.getMonth() + 1}/${d.getDate()}`; };
  const fmtTime = (t) => { const d = new Date(t); return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`; };
  const fmtPhone = (p) => { const d = String(p).replace(/\D/g, ""); return d.length === 10 ? `${d.slice(0, 4)}-${d.slice(4, 7)}-${d.slice(7)}` : p; };
  function hash(s) { let h = 0; for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) >>> 0; return h; }
  const catColor = (c) => CATEGORY_COLORS[c] || EXTRA_COLORS[hash(c || "") % EXTRA_COLORS.length];
  const colorOf = (b) => catColor(b.category);
  const categories = () => (data && data.categories) || [];
  /** 依分類順序排列，同分類內維持試算表順序 */
  function sortedBooks() {
    const order = categories();
    const rank = (c) => { const i = order.indexOf(c); return i < 0 ? order.length : i; };
    return data.books.map((b, i) => ({ b, i })).sort((x, y) => rank(x.b.category) - rank(y.b.category) || x.i - y.i).map((x) => x.b);
  }
  const findBook = (id) => data && data.books.find((b) => b.id === id);
  const loansOf = (bookId) => (data && data.loans ? data.loans.filter((l) => l.bookId === bookId) : []);

  function sessionGet(k) { try { return sessionStorage.getItem(k) || ""; } catch (_) { return ""; } }
  function sessionSet(k, v) { try { v ? sessionStorage.setItem(k, v) : sessionStorage.removeItem(k); } catch (_) {} }
  function savedMe() { try { return JSON.parse(localStorage.getItem(ME_KEY) || "null"); } catch (_) { return null; } }

  /* ===================== 同步 ===================== */
  async function load() {
    if (isAdmin()) {
      try {
        return (await api.post("adminData", { password: adminPw })).data;
      } catch (err) {
        if (err instanceof AuthError) { logout(err.message); return api.get(); }
        throw err;
      }
    }
    return api.get();
  }

  async function refresh({ quiet = false } = {}) {
    if (loading) return;
    loading = true;
    $("#refreshBtn").disabled = true;
    if (!quiet) $("#syncText").textContent = "正在更新…";
    try {
      data = await load();
      lastSync = Date.now();
      syncError = null;
    } catch (err) {
      syncError = err;
      if (!quiet || !data) toast("讀取館藏失敗：" + friendly(err), true);
    } finally {
      loading = false;
      $("#refreshBtn").disabled = false;
      render();
      const book = findBook(currentBookId);
      if (book && $("#borrowDialog").open) setBorrowLimits(book);
    }
  }

  function friendly(err) {
    const msg = (err && err.message) || "";
    if (/Failed to fetch|NetworkError|Load failed|Unexpected token|JSON/i.test(msg)) return "連不上資料庫，請確認網路，或檢查 config.js 的網址";
    return msg || "發生未知錯誤";
  }

  /** 送出寫入操作。成功回傳 true */
  async function run(action, body, form) {
    const submit = form && form.querySelector("[type=submit]");
    const errorEl = form && form.querySelector(".form-error");
    const label = submit && submit.textContent;
    if (submit) { submit.disabled = true; submit.classList.add("is-busy"); submit.textContent = "處理中…"; }
    if (errorEl) errorEl.textContent = "";
    const payload = Object.assign({}, body);
    if (action !== "borrow") payload.password = adminPw;
    try {
      const res = await api.post(action, payload);
      data = res.data;
      lastSync = Date.now();
      syncError = null;
      if (form) closeDialog(form.closest("dialog"));
      render();
      toast(res.message);
      if (isAdmin() && !data.admin) refresh({ quiet: true }); // 管理員借書後，補抓完整借閱清單
      return true;
    } catch (err) {
      if (err instanceof AuthError) {
        if (form) closeDialog(form.closest("dialog"));
        logout(err.message);
        return false;
      }
      const msg = friendly(err);
      if (errorEl) errorEl.textContent = msg; else toast(msg, true);
      refresh({ quiet: true });
      return false;
    } finally {
      if (submit) { submit.disabled = false; submit.classList.remove("is-busy"); submit.textContent = label; }
    }
  }

  /* ===================== 管理員 ===================== */
  function logout(reason) {
    adminPw = "";
    sessionSet(PW_KEY, "");
    if (data) { delete data.loans; delete data.history; data.admin = false; }
    render();
    toast(reason || "已登出管理員模式", !!reason);
    refresh({ quiet: true });
  }

  $("#adminLogin").addEventListener("click", () => {
    $("#loginForm").reset();
    openDialog("loginDialog");
    $("#loginForm").password.focus();
  });

  $("#loginForm").addEventListener("submit", async (e) => {
    e.preventDefault();
    const f = e.target;
    const pw = f.password.value;
    if (!pw) return invalid(f, f.password, "請輸入管理員密碼。");
    const submit = f.querySelector("[type=submit]");
    submit.disabled = true; submit.textContent = "登入中…";
    try {
      const res = await api.post("login", { password: pw });
      adminPw = pw;
      sessionSet(PW_KEY, pw);
      data = res.data; lastSync = Date.now(); syncError = null;
      closeDialog($("#loginDialog"));
      render();
      toast(res.message);
    } catch (err) {
      invalid(f, f.password, friendly(err));
    } finally {
      submit.disabled = false; submit.textContent = "登入";
    }
  });

  $("#adminLogout").addEventListener("click", () => logout());

  /* ===================== 畫面 ===================== */
  function render() {
    renderMode();
    renderSync();
    if (!data) { renderLoading(); return; }
    renderSummary();
    renderBooks();
    if (isAdmin()) renderAdminLoans();
    ui.newBookId = null;
  }

  function renderMode() {
    const admin = isAdmin();
    document.body.classList.toggle("is-admin", admin);
    $("#adminBadge").hidden = !admin;
    $("#openAdd").hidden = !admin;
    $("#adminLogout").hidden = !admin;
    $("#adminLogin").hidden = admin;
    $("#mySection").hidden = admin;
    $("#adminSection").hidden = !admin;
  }

  function renderLoading() {
    if (syncError) {
      $("#summaryText").textContent = "目前讀不到館藏資料。";
      $("#bookList").innerHTML = "";
      const empty = $("#emptyState");
      empty.hidden = false;
      empty.innerHTML = `<p>${esc(friendly(syncError))}。</p><button class="btn btn--primary" type="button" data-retry>再試一次</button>`;
    } else {
      $("#bookList").innerHTML = Array.from({ length: 5 }, () => `<li class="skeleton" aria-hidden="true"></li>`).join("");
    }
  }

  function renderSync() {
    const bar = $("#syncBar");
    bar.classList.toggle("is-demo", DEMO);
    bar.classList.toggle("is-error", !!syncError && !DEMO);
    if (loading && !data) return;
    if (DEMO) $("#syncText").textContent = "示範模式";
    else if (syncError) $("#syncText").textContent = lastSync ? `連線中斷，顯示的是 ${fmtTime(lastSync)} 的資料` : "無法連線到 Google 試算表";
    else if (lastSync) $("#syncText").textContent = `已連線 Google 試算表，${fmtTime(lastSync)} 更新`;
  }

  function renderSummary() {
    const total = data.books.reduce((s, b) => s + b.total, 0);
    const out = data.books.reduce((s, b) => s + b.out, 0);
    $("#summaryText").innerHTML =
      `館內共有 <strong>${data.books.length}</strong> 種書、<strong>${total}</strong> 本，` +
      `目前在架 <strong>${total - out}</strong> 本，借出 <strong class="is-out">${out}</strong> 本` +
      (data.overdue ? `，其中 ${data.overdue} 本已逾期。` : "。");

    let prevCat = null;
    $("#heroShelf").innerHTML = sortedBooks().map((b) => {
      const [bg, fg] = colorOf(b);
      const groupStart = b.category !== prevCat;
      prevCat = b.category;
      const h = Math.round(150 + Math.min(Math.sqrt(b.total) * 7, 60) + (hash(b.id) % 14));
      const w = 40 + (hash(b.title + "w") % 12);
      const cls = ["spine", groupStart ? "is-group-start" : "", b.available === 0 ? "is-out" : "", b.id === ui.newBookId ? "is-new" : ""].join(" ").replace(/\s+/g, " ").trim();
      return `<button class="${cls}" type="button" data-jump="${esc(b.id)}" style="--c:${bg};--t:${fg};--h:${h}px;--w:${w}px"
        title="${esc(b.title)}：在架 ${b.available} / ${b.total} 本" aria-label="${esc(b.title)}，在架 ${b.available} / ${b.total} 本">
        <span class="spine__title">${esc(b.title)}</span><span class="spine__count">${b.available}/${b.total}</span></button>`;
    }).join("");

    $("#titleList").innerHTML = data.books.map((b) => `<option value="${esc(b.title)}"></option>`).join("");
    $("#categoryList").innerHTML = categories().map((c) => `<option value="${esc(c)}"></option>`).join("");

    $("#legend").innerHTML = categories().map((c) => {
      const n = data.books.filter((b) => b.category === c).length;
      return `<li><button type="button" data-cat="${esc(c)}"><i style="--c:${catColor(c)[0]}"></i>${esc(c)} <small>${n} 種</small></button></li>`;
    }).join("");

    const sel = $("#categoryFilter");
    if (ui.category !== "all" && !categories().includes(ui.category)) ui.category = "all";
    sel.innerHTML = `<option value="all">所有分類</option>` + categories().map((c) => `<option value="${esc(c)}">${esc(c)}</option>`).join("");
    sel.value = ui.category;
  }

  function matches(b) {
    const q = ui.query.trim().toLowerCase();
    if (q && !b.title.toLowerCase().includes(q)) return false;
    if (ui.category !== "all" && b.category !== ui.category) return false;
    if (ui.status === "available" && b.available <= 0) return false;
    if (ui.status === "out" && b.available > 0) return false;
    if (ui.status === "partial" && !(b.available > 0 && b.available < b.total)) return false;
    return true;
  }

  const TRASH = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 7h16M10 11v6M14 11v6M6 7l1 12a2 2 0 0 0 2 2h6a2 2 0 0 0 2-2l1-12M9 7V4h6v3"/></svg>`;

  function renderBooks() {
    const admin = isAdmin();
    const list = sortedBooks().filter(matches);
    $("#resultCount").textContent = `${list.length} / ${data.books.length} 種`;
    let prevCat = null;
    $("#bookList").innerHTML = list.map((b) => {
      let head = "";
      if (b.category !== prevCat) {
        const n = list.filter((x) => x.category === b.category).length;
        head = `<li class="group-head" style="--c:${catColor(b.category)[0]}"><i aria-hidden="true"></i>${esc(b.category)}<small>${n} 種</small></li>`;
        prevCat = b.category;
      }
      const [bg] = colorOf(b);
      const pct = b.total ? Math.round((b.available / b.total) * 100) : 0;
      const adminBtns = admin ? `
          <button class="btn" type="button" data-act="return" ${b.out <= 0 ? "disabled" : ""}>歸還</button>
          <button class="btn" type="button" data-act="edit">修改</button>
          <button class="icon-btn" type="button" data-act="delete" aria-label="刪除《${esc(b.title)}》" title="刪除">${TRASH}</button>` : "";
      return head + `
        <li class="book${b.id === ui.highlight ? " is-flash" : ""}" data-id="${esc(b.id)}" id="book-${esc(b.id)}">
          <span class="book__tab" style="--c:${bg}"></span>
          <div>
            <div class="book__title">${esc(b.title)}</div>
            <div class="book__meta">總館藏 ${b.total} 本${b.out ? `，借出 ${b.out} 本` : ""}</div>
          </div>
          <div class="stock">
            <div class="stock__bar" aria-hidden="true"><span style="--p:${pct}%"></span></div>
            <div class="stock__text${b.available <= 0 ? " is-out" : ""}">${b.available > 0 ? `在架 <b>${b.available}</b> 本` : "全部借出"}</div>
          </div>
          <div class="book__actions">
            <button class="btn btn--borrow" type="button" data-act="borrow" ${b.available <= 0 ? "disabled" : ""}>借閱</button>${adminBtns}
          </div>
        </li>`;
    }).join("");
    ui.highlight = null;

    const empty = $("#emptyState");
    if (list.length) { empty.hidden = true; return; }
    empty.hidden = false;
    empty.innerHTML = data.books.length === 0
      ? (admin ? `<p>館藏還是空的，先新增第一本書。</p><button class="btn btn--primary" type="button" data-open-add>新增書籍</button>` : `<p>目前沒有館藏。</p>`)
      : `<p>沒有符合條件的書，換個關鍵字或清除篩選試試。</p><button class="btn" type="button" data-clear>清除篩選</button>`;
  }

  function dueText(l, now) {
    return l.dueAt < now
      ? `逾期 ${Math.ceil((now - l.dueAt) / DAY)} 天（${fmtDate(l.dueAt)} 到期）`
      : `${fmtDate(l.dueAt)} 到期，剩 ${Math.ceil((l.dueAt - now) / DAY)} 天`;
  }

  function renderAdminLoans() {
    const now = Date.now();
    const q = ui.loanQuery.trim().toLowerCase();
    const qd = q.replace(/\D/g, "");
    const all = data.loans || [];
    const list = all.filter((l) => !q || l.borrower.toLowerCase().includes(q) || l.title.toLowerCase().includes(q) || (qd && String(l.phone).replace(/\D/g, "").includes(qd)));
    const totalOut = all.reduce((s, l) => s + l.outstanding, 0);
    $("#loanCount").textContent = all.length ? `${all.length} 筆，共 ${totalOut} 本` : "";
    $("#loanEmpty").hidden = all.length > 0;
    $("#loanFilter").hidden = all.length === 0;
    $("#loanList").innerHTML = list.map((l) => `
        <li class="loan">
          <span class="loan__book">${esc(l.title)}<span class="loan__qty">×${l.outstanding}</span></span>
          <button class="btn" type="button" data-return="${esc(l.id)}">歸還</button>
          <span class="loan__who">${esc(l.borrower)}，<a href="tel:${esc(String(l.phone).replace(/[^\d+]/g, ""))}">${esc(fmtPhone(l.phone))}</a>，${fmtDate(l.borrowedAt)} 借出${l.returnedQty ? `，已還 ${l.returnedQty} 本` : ""}</span>
          <span class="loan__due${l.dueAt < now ? " is-overdue" : ""}">${dueText(l, now)}</span>
        </li>`).join("") || (all.length ? `<li class="my-empty">找不到符合的借閱。</li>` : "");

    const history = data.history || [];
    $("#historyList").innerHTML = history.length
      ? history.map((l) => `<li class="loan"><span class="loan__book">${esc(l.title)}<span class="loan__qty">×${l.qty}</span></span>
          <span class="loan__who">${esc(l.borrower)}，${fmtDate(l.borrowedAt)} 借出，${fmtDate(l.returnedAt)} 歸還</span></li>`).join("")
      : `<li class="loan"><span class="loan__who">還沒有歸還紀錄。</span></li>`;
  }

  /* ===================== 我的借閱 ===================== */
  async function lookupMine(phone, { silent = false } = {}) {
    const f = $("#myForm");
    const err = f.querySelector(".form-error");
    const list = $("#myList");
    err.textContent = "";
    if (phone.replace(/\D/g, "").length < 8) { if (!silent) invalid(f, f.phone, "請輸入借書時填的電話。"); return; }
    const btn = f.querySelector("[type=submit]");
    btn.disabled = true; btn.textContent = "查詢中…";
    try {
      const res = await api.post("myLoans", { phone });
      myPhone = phone;
      const now = Date.now();
      list.hidden = false;
      list.innerHTML = res.data.loans.length
        ? res.data.loans.map((l) => `
          <li class="loan loan--simple">
            <span class="loan__book">${esc(l.title)}<span class="loan__qty">×${l.outstanding}</span></span>
            <span class="loan__who">${esc(l.borrower)}，${fmtDate(l.borrowedAt)} 借出</span>
            <span class="loan__due${l.overdue ? " is-overdue" : ""}">${dueText(l, now)}</span>
          </li>`).join("")
        : `<li class="my-empty">這支電話目前沒有借閱中的書。</li>`;
    } catch (e) {
      if (!silent) err.textContent = friendly(e);
    } finally {
      btn.disabled = false; btn.textContent = "查詢";
    }
  }
  $("#myForm").addEventListener("submit", (e) => { e.preventDefault(); lookupMine(e.target.phone.value.trim()); });

  /* ===================== 提示 ===================== */
  let toastTimer;
  function toast(msg, isError = false) {
    if (!msg) return;
    const el = $("#toast");
    el.textContent = msg;
    el.classList.toggle("is-error", isError);
    el.classList.add("is-on");
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.classList.remove("is-on"), isError ? 5000 : 3000);
  }

  /* ===================== 對話框 ===================== */
  let currentBookId = null;
  let confirmAction = null;

  function openDialog(id) {
    const d = document.getElementById(id);
    d.querySelectorAll(".form-error").forEach((e) => (e.textContent = ""));
    d.querySelectorAll("[aria-invalid]").forEach((e) => e.removeAttribute("aria-invalid"));
    if (typeof d.showModal === "function") d.showModal(); else d.setAttribute("open", "");
  }
  function closeDialog(d) {
    if (!d) return;
    if (typeof d.close === "function") d.close(); else d.removeAttribute("open");
  }
  const anyDialogOpen = () => !!document.querySelector("dialog[open]");
  document.querySelectorAll("dialog").forEach((d) => {
    d.addEventListener("click", (e) => { if (e.target === d || e.target.closest("[data-close]")) closeDialog(d); });
  });

  function invalid(form, input, msg) {
    input.setAttribute("aria-invalid", "true");
    input.focus();
    form.querySelector(".form-error").textContent = msg;
  }

  /* ---------- 新增 ---------- */
  function openAdd() {
    const f = $("#addForm");
    f.reset();
    if (ui.category !== "all") f.category.value = ui.category;
    openDialog("addDialog");
    f.bookTitle.focus();
  }
  $("#openAdd").addEventListener("click", openAdd);

  $("#addForm").addEventListener("submit", async (e) => {
    e.preventDefault();
    const f = e.target;
    const title = f.bookTitle.value.trim();
    const category = f.category.value.trim();
    const copies = parseInt(f.copies.value, 10);
    if (!title) return invalid(f, f.bookTitle, "請填寫書名。");
    if (!category) return invalid(f, f.category, "請選擇或輸入分類。");
    if (!(copies >= 1 && copies <= 9999)) return invalid(f, f.copies, "冊數請輸入 1 到 9999。");
    const existed = data.books.some((b) => b.title === title);
    if (await run("add", { title, category, copies }, f)) {
      const book = data.books.find((b) => b.title === title);
      if (book) { ui.highlight = book.id; if (!existed) ui.newBookId = book.id; render(); jumpTo(book.id); }
    }
  });

  /* ---------- 修改 ---------- */
  $("#editForm").addEventListener("submit", (e) => {
    e.preventDefault();
    const f = e.target;
    const book = findBook(currentBookId);
    const title = f.bookTitle.value.trim();
    const total = parseInt(f.total.value, 10);
    const category = f.category.value.trim();
    if (!title) return invalid(f, f.bookTitle, "請填寫書名。");
    if (!category) return invalid(f, f.category, "請選擇或輸入分類。");
    if (!(total >= (book ? book.out : 0) && total <= 9999)) return invalid(f, f.total, `總冊數不能少於目前借出中的 ${book ? book.out : 0} 本。`);
    run("update", { bookId: currentBookId, title, category, total }, f);
  });

  /* ---------- 借閱 ---------- */
  function setBorrowLimits(book) {
    const max = Math.max(1, Math.min(book.available, data.maxPerBorrow || 50));
    const f = $("#borrowForm");
    f.qty.max = max;
    $("#borrowBook").textContent = `《${book.title}》在架 ${book.available} 本`;
    $("#qtyHint").textContent = book.available > 0 ? `這次最多可以借 ${max} 本。` : "這本書目前已全部借出。";
  }

  $("#borrowForm").addEventListener("submit", (e) => {
    e.preventDefault();
    const f = e.target;
    const book = findBook(currentBookId);
    const borrower = f.borrower.value.trim();
    const phone = f.phone.value.trim();
    const qty = parseInt(f.qty.value, 10);
    const max = parseInt(f.qty.max, 10) || 1;
    if (!borrower) return invalid(f, f.borrower, "請填寫借閱人姓名。");
    const d = phone.replace(/\D/g, "");
    if (d.length < 8 || d.length > 15 || /[^\d\s\-+()]/.test(phone)) return invalid(f, f.phone, "請填寫正確的電話號碼，例如 0912345678。");
    if (!(qty >= 1 && qty <= max)) return invalid(f, f.qty, book && book.available > 0 ? `借閱數量請輸入 1 到 ${max}。` : "這本書目前已全部借出。");
    try {
      if (f.remember.checked) localStorage.setItem(ME_KEY, JSON.stringify({ borrower, phone }));
      else localStorage.removeItem(ME_KEY);
    } catch (_) {}
    run("borrow", { bookId: currentBookId, borrower, phone, qty, days: Number(f.days.value) }, f).then((ok) => {
      if (ok && !isAdmin()) { $("#myForm").phone.value = phone; lookupMine(phone, { silent: true }); }
    });
  });

  /* ---------- 歸還（管理員） ---------- */
  function openReturn(bookId, loanId) {
    const book = findBook(bookId);
    const loans = loansOf(bookId);
    if (!book || !loans.length) return;
    currentBookId = bookId;
    $("#returnBook").textContent = `《${book.title}》借出 ${book.out} 本`;
    const box = $("#returnChoices");
    box.querySelectorAll(".choice").forEach((n) => n.remove());
    loans.forEach((l) => {
      const label = document.createElement("label");
      label.className = "choice";
      label.innerHTML = `<input type="radio" name="loan" value="${esc(l.id)}" data-out="${l.outstanding}" ${l.id === (loanId || loans[0].id) ? "checked" : ""} />
        <span>${esc(l.borrower)}，未還 ${l.outstanding} 本<small>${esc(fmtPhone(l.phone))}，${fmtDate(l.borrowedAt)} 借出，${fmtDate(l.dueAt)} 到期</small></span>`;
      box.appendChild(label);
    });
    syncReturnQty();
    openDialog("returnDialog");
  }
  function syncReturnQty() {
    const picked = $("#returnForm").querySelector("input[name=loan]:checked");
    const qty = $("#returnForm").qty;
    const out = picked ? parseInt(picked.dataset.out, 10) : 1;
    qty.max = out;
    qty.value = out;
  }
  $("#returnChoices").addEventListener("change", syncReturnQty);

  $("#returnForm").addEventListener("submit", (e) => {
    e.preventDefault();
    const f = e.target;
    const picked = f.querySelector("input[name=loan]:checked");
    if (!picked) { f.querySelector(".form-error").textContent = "請選擇要歸還的借閱。"; return; }
    const max = parseInt(picked.dataset.out, 10);
    const qty = parseInt(f.qty.value, 10);
    if (!(qty >= 1 && qty <= max)) return invalid(f, f.qty, `歸還數量請輸入 1 到 ${max}。`);
    run("return", { loanId: picked.value, qty }, f);
  });

  $("#confirmForm").addEventListener("submit", async (e) => {
    e.preventDefault();
    if (confirmAction) await confirmAction(e.target);
  });

  /* ===================== 列表事件 ===================== */
  function jumpTo(id) {
    const el = document.getElementById("book-" + id);
    if (!el) return;
    el.scrollIntoView({ behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth", block: "center" });
  }

  $("#heroShelf").addEventListener("click", (e) => {
    const s = e.target.closest("[data-jump]");
    if (!s) return;
    const id = s.dataset.jump;
    if (!data.books.filter(matches).some((b) => b.id === id)) {
      ui.query = ""; ui.status = "all"; ui.category = "all"; $("#search").value = ""; $("#statusFilter").value = "all"; $("#categoryFilter").value = "all";
    }
    ui.highlight = id;
    renderBooks();
    jumpTo(id);
  });

  $("#bookList").addEventListener("click", (e) => {
    const btn = e.target.closest("[data-act]");
    if (!btn) return;
    const book = findBook(btn.closest(".book").dataset.id);
    if (!book) return;
    currentBookId = book.id;
    const act = btn.dataset.act;

    if (act === "borrow") {
      const f = $("#borrowForm");
      f.reset();
      f.days.innerHTML = (data.loanDays || [7, 14, 30]).map((d) => `<option value="${d}" ${d === (data.defaultLoanDays || 14) ? "selected" : ""}>${d} 天</option>`).join("");
      const me = !isAdmin() && savedMe();
      if (me) { f.borrower.value = me.borrower || ""; f.phone.value = me.phone || ""; }
      f.remember.checked = !isAdmin();
      setBorrowLimits(book);
      openDialog("borrowDialog");
      (f.borrower.value ? f.qty : f.borrower).focus();
    }

    if (act === "return") openReturn(book.id);

    if (act === "edit") {
      const f = $("#editForm");
      f.bookTitle.value = book.title;
      f.category.value = book.category;
      f.total.value = book.total;
      f.total.min = book.out;
      $("#editHint").textContent = book.out ? `目前借出 ${book.out} 本，總冊數不能少於 ${book.out}。` : "目前沒有借出。";
      openDialog("editDialog");
      f.bookTitle.focus();
    }

    if (act === "delete") {
      $("#confirmTitle").textContent = "刪除書籍";
      const cb = $("#confirmBtn");
      cb.textContent = "刪除書籍";
      if (book.out > 0) {
        $("#confirmMessage").textContent = `《${book.title}》還有 ${book.out} 本借出中，請先辦理歸還才能刪除。`;
        cb.hidden = true;
        confirmAction = null;
      } else {
        $("#confirmMessage").textContent = `確定要刪除《${book.title}》全部 ${book.total} 本嗎？刪除後所有人都會看不到這本書。`;
        cb.hidden = false;
        confirmAction = (form) => run("delete", { bookId: book.id }, form);
      }
      openDialog("confirmDialog");
    }
  });

  $("#loanList").addEventListener("click", (e) => {
    const btn = e.target.closest("[data-return]");
    if (!btn) return;
    const loan = (data.loans || []).find((l) => l.id === btn.dataset.return);
    if (loan) openReturn(loan.bookId, loan.id);
  });

  $("#emptyState").addEventListener("click", (e) => {
    if (e.target.closest("[data-open-add]")) openAdd();
    if (e.target.closest("[data-retry]")) refresh();
    if (e.target.closest("[data-clear]")) {
      ui.query = ""; ui.status = "all"; ui.category = "all"; $("#search").value = ""; $("#statusFilter").value = "all"; $("#categoryFilter").value = "all";
      render();
    }
  });

  $("#search").addEventListener("input", (e) => { ui.query = e.target.value; if (data) renderBooks(); });
  $("#statusFilter").addEventListener("change", (e) => { ui.status = e.target.value; if (data) renderBooks(); });
  $("#categoryFilter").addEventListener("change", (e) => { ui.category = e.target.value; if (data) renderBooks(); });
  $("#legend").addEventListener("click", (e) => {
    const btn = e.target.closest("[data-cat]");
    if (!btn) return;
    ui.category = ui.category === btn.dataset.cat ? "all" : btn.dataset.cat;
    $("#categoryFilter").value = ui.category;
    renderBooks();
    $("#catalog").scrollIntoView({ behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" });
  });
  $("#loanFilter").addEventListener("input", (e) => { ui.loanQuery = e.target.value; if (data) renderAdminLoans(); });
  $("#refreshBtn").addEventListener("click", () => refresh());

  $("#resetData").addEventListener("click", () => {
    $("#confirmTitle").textContent = "還原示範資料";
    $("#confirmMessage").textContent = "要清除這個瀏覽器裡的示範資料和借閱紀錄，回到初始館藏嗎？";
    const cb = $("#confirmBtn");
    cb.hidden = false;
    cb.textContent = "還原示範資料";
    confirmAction = async (form) => { local.reset(); closeDialog(form.closest("dialog")); $("#myList").hidden = true; await refresh(); toast("已還原示範資料"); };
    openDialog("confirmDialog");
  });

  /* ===================== 自動同步 ===================== */
  if (!DEMO) {
    setInterval(() => {
      if (document.visibilityState === "visible" && !anyDialogOpen()) refresh({ quiet: true });
    }, POLL_MS);
    document.addEventListener("visibilitychange", () => {
      if (document.visibilityState === "visible" && (!lastSync || Date.now() - lastSync > 10000)) refresh({ quiet: true });
    });
  }

  /* ===================== 初始化 ===================== */
  document.title = CONFIG.TITLE;
  $("#siteTitle").textContent = CONFIG.TITLE;
  $("#demoBanner").hidden = !DEMO;
  $("#resetData").hidden = !DEMO;
  $("#footerText").textContent = DEMO
    ? "示範模式：資料只存在這個瀏覽器，清除瀏覽資料就會消失。"
    : "資料存在 Google 試算表，所有人看到的都是同一份，頁面每 30 秒自動更新。";
  const me = savedMe();
  if (me && me.phone) $("#myForm").phone.value = me.phone;
  render();
  refresh();
})();
