/**
 * 館藏借閱系統 — Google 試算表後端（Google Apps Script）
 *
 * 權限：
 *   一般使用者：查詢館藏、借書、用電話查自己的借閱
 *   管理員（需密碼）：新增／修改／刪除書籍、辦理歸還、查看所有借閱人
 *
 * 安裝步驟請看 README.md。
 * 管理員密碼存在「指令碼屬性」ADMIN_PASSWORD，不會出現在程式碼或網站裡。
 * 設定方式：在試算表上方選單「館藏系統 → 設定管理員密碼」。
 */

/* ================= 可以調整的設定 ================= */
const MAX_PER_BORROW = 50;          // 一次最多借幾本（同一種書）
const CATEGORY_ORDER = ["大專班類", "儀軌類", "師長教誡類"]; // 分類的顯示順序；新的分類會排在後面
const LOAN_DAYS = [7, 14, 30];      // 可選的借閱天數
const DEFAULT_LOAN_DAYS = 14;
const HISTORY_LIMIT = 50;           // 管理員看得到的歸還紀錄筆數
const LOGIN_MAX_FAILS = 10;         // 密碼連續錯幾次就暫時鎖住
const LOGIN_LOCK_SECONDS = 600;     // 鎖住多久（秒）

/* ================= 試算表結構 ================= */
const SHEET_BOOKS = "館藏";
const SHEET_LOANS = "借閱紀錄";
const BOOK_HEADERS = ["id", "書名", "分類", "總冊數", "建立時間"];
const DEFAULT_CATEGORY = "未分類";
const LOAN_HEADERS = ["id", "書籍id", "書名", "借閱人", "電話", "借閱數量", "借出時間", "到期日", "已歸還數量", "全部歸還時間"];
const L = { id: 0, bookId: 1, title: 2, borrower: 3, phone: 4, qty: 5, borrowedAt: 6, dueAt: 7, returnedQty: 8, returnedAt: 9 };
const DAY_MS = 24 * 60 * 60 * 1000;

const SEED_BOOKS = [
  ["新世紀生命價值觀-如俊法師大專營專題講座", "大專班類", 21],
  ["創造成功的生命", "大專班類", 24],
  ["讓生命最高綻放生命的光彩", "大專班類", 38],
  ["福智青年社學習手冊", "大專班類", 10],
  ["師父給我們的金色城堡大專班", "大專班類", 34],
  ["廣大供養儀軌(含二十一度母讚)", "儀軌類", 64],
  ["二十一度母讚", "儀軌類", 17],
  ["上師教誡 業果", "師長教誡類", 40],
  ["關愛教育", "師長教誡類", 39],
  ["美不勝收的菩提道次第廣論", "師長教誡類", 4],
  ["給青年的心靈禮物", "師長教誡類", 5],
  ["值得生生世世學的菩提道次第廣論", "師長教誡類", 4],
  ["護老會議", "師長教誡類", 1],
  ["見青年談學佛", "師長教誡類", 1],
  ["見青年廣論班_真實受用廣論", "師長教誡類", 1],
];

/* ================= 試算表選單 ================= */

function onOpen() {
  SpreadsheetApp.getUi()
    .createMenu("館藏系統")
    .addItem("設定管理員密碼", "promptAdminPassword")
    .addItem("初始化工作表", "setup")
    .addToUi();
}

function promptAdminPassword() {
  const ui = SpreadsheetApp.getUi();
  const res = ui.prompt("設定管理員密碼", "請輸入新的管理員密碼（至少 6 個字元）。設定後舊密碼立即失效。", ui.ButtonSet.OK_CANCEL);
  if (res.getSelectedButton() !== ui.Button.OK) return;
  const pw = res.getResponseText().trim();
  if (pw.length < 6) { ui.alert("密碼至少要 6 個字元，沒有變更。"); return; }
  PropertiesService.getScriptProperties().setProperty("ADMIN_PASSWORD", pw);
  CacheService.getScriptCache().remove("login-fails");
  ui.alert("管理員密碼已更新。");
}

/* ================= 初始化（執行一次） ================= */

function setup() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();

  let books = ss.getSheetByName(SHEET_BOOKS);
  if (!books) books = ss.insertSheet(SHEET_BOOKS);
  if (books.getLastRow() === 0) {
    books.appendRow(BOOK_HEADERS);
    const now = new Date();
    SEED_BOOKS.forEach(([title, category, total]) => books.appendRow([Utilities.getUuid(), title, category, total, now]));
  } else {
    // 舊版工作表沒有「分類」欄：補在最後一欄，並幫初始館藏填上分類
    const header = books.getDataRange().getValues()[0].map(String);
    if (header.indexOf("分類") < 0) {
      const col = header.length + 1;
      books.getRange(1, col).setValue("分類");
      const seedCat = {};
      SEED_BOOKS.forEach(([title, category]) => (seedCat[title] = category));
      rows(SHEET_BOOKS).forEach((r) => books.getRange(r.row, col).setValue(seedCat[String(r.v[1]).trim()] || DEFAULT_CATEGORY));
    }
  }
  books.setFrozenRows(1);

  let loans = ss.getSheetByName(SHEET_LOANS);
  if (!loans) loans = ss.insertSheet(SHEET_LOANS);
  if (loans.getLastRow() <= 1) {
    // 還沒有借閱資料時，確保欄位是最新版本
    loans.clear();
    loans.appendRow(LOAN_HEADERS);
  }
  loans.setFrozenRows(1);
  loans.getRange("E:E").setNumberFormat("@"); // 電話保留開頭的 0

  const blank = ss.getSheetByName("工作表1") || ss.getSheetByName("Sheet1");
  if (blank && ss.getSheets().length > 2 && blank.getLastRow() === 0) ss.deleteSheet(blank);
}

/* ================= 網頁 API ================= */

function doGet() {
  try {
    return json({ ok: true, data: publicData() });
  } catch (err) {
    return json({ ok: false, error: err.message || String(err) });
  }
}

const PUBLIC_ACTIONS = { borrow: borrowBook, myLoans: myLoans };
const ADMIN_ACTIONS = { login: () => "已登入管理員模式", adminData: () => "", add: addBook, update: updateBook, delete: deleteBook, return: returnLoan };

function doPost(e) {
  let req;
  try {
    req = JSON.parse((e && e.postData && e.postData.contents) || "{}");
  } catch (err) {
    return json({ ok: false, error: "請求格式不正確" });
  }

  const isAdminAction = Object.prototype.hasOwnProperty.call(ADMIN_ACTIONS, req.action);
  const isPublicAction = Object.prototype.hasOwnProperty.call(PUBLIC_ACTIONS, req.action);
  if (!isAdminAction && !isPublicAction) return json({ ok: false, error: "不支援的操作" });

  if (isAdminAction) {
    const auth = checkPassword(req.password);
    if (auth) return json({ ok: false, error: auth, auth: false });
  }

  // 只讀的操作不用排隊
  if (req.action === "myLoans") {
    try { return json({ ok: true, data: myLoans(req) }); }
    catch (err) { return json({ ok: false, error: err.message || String(err) }); }
  }

  const lock = LockService.getScriptLock();
  try {
    lock.waitLock(15000); // 同一時間只處理一筆寫入，避免兩人借到同一本最後一冊
  } catch (err) {
    return json({ ok: false, error: "系統忙碌中，請稍後再試一次" });
  }
  try {
    const message = isAdminAction ? ADMIN_ACTIONS[req.action](req) : PUBLIC_ACTIONS[req.action](req);
    SpreadsheetApp.flush();
    return json({ ok: true, message: message, data: isAdminAction ? adminData() : publicData() });
  } catch (err) {
    return json({ ok: false, error: err.message || String(err) });
  } finally {
    lock.releaseLock();
  }
}

function json(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON);
}

/* ================= 管理員驗證 ================= */

/** 通過回傳 null，失敗回傳錯誤訊息 */
function checkPassword(password) {
  const expected = PropertiesService.getScriptProperties().getProperty("ADMIN_PASSWORD");
  if (!expected) return "尚未設定管理員密碼，請在試算表選單「館藏系統 → 設定管理員密碼」設定";

  const cache = CacheService.getScriptCache();
  const fails = parseInt(cache.get("login-fails") || "0", 10);
  if (fails >= LOGIN_MAX_FAILS) return "密碼錯誤次數太多，請 10 分鐘後再試";

  if (!safeEqual(String(password || ""), expected)) {
    cache.put("login-fails", String(fails + 1), LOGIN_LOCK_SECONDS);
    return "管理員密碼不正確";
  }
  return null;
}

function safeEqual(a, b) {
  let diff = a.length ^ b.length;
  for (let i = 0; i < Math.max(a.length, b.length); i++) diff |= (a.charCodeAt(i) || 0) ^ (b.charCodeAt(i) || 0);
  return diff === 0;
}

/* ================= 讀取 ================= */

function sheet(name) {
  const s = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(name);
  if (!s) throw new Error("找不到「" + name + "」工作表，請先執行 setup");
  return s;
}

function rows(name) {
  return sheet(name).getDataRange().getValues().slice(1).map((r, i) => ({ row: i + 2, v: r }));
}

const toMs = (v) => (v instanceof Date ? v.getTime() : v ? new Date(v).getTime() : null);
const toInt = (v, d) => { const n = parseInt(v, 10); return isNaN(n) ? d : n; };

function maskPhone(phone) {
  const d = String(phone || "").replace(/\D/g, "");
  if (d.length < 6) return "***";
  return d.slice(0, 4) + "-***-" + d.slice(-3);
}
const digits = (p) => String(p || "").replace(/\D/g, "");

/** 依標題找「館藏」各欄位的位置（從 0 開始），讓管理員調整欄位順序也不會出錯 */
function bookCols() {
  const header = sheet(SHEET_BOOKS).getDataRange().getValues()[0].map((h) => String(h).trim());
  const col = (name) => header.indexOf(name);
  const c = { id: col("id"), title: col("書名"), category: col("分類"), total: col("總冊數"), createdAt: col("建立時間") };
  if (c.id < 0 || c.title < 0 || c.total < 0) throw new Error("「館藏」工作表缺少 id、書名或總冊數欄位");
  return c;
}

function readBooks() {
  const c = bookCols();
  const list = rows(SHEET_BOOKS).filter((r) => String(r.v[c.title]).trim());
  // 管理員直接在試算表新增、沒有 id 的列，自動補上 id
  list.filter((r) => !r.v[c.id]).forEach((r) => {
    r.v[c.id] = Utilities.getUuid();
    sheet(SHEET_BOOKS).getRange(r.row, c.id + 1).setValue(r.v[c.id]);
  });
  return list.map((r) => ({
    row: r.row,
    id: String(r.v[c.id]),
    title: String(r.v[c.title]).trim(),
    category: (c.category >= 0 && String(r.v[c.category]).trim()) || DEFAULT_CATEGORY,
    total: Math.max(0, toInt(r.v[c.total], 0)),
    createdAt: c.createdAt >= 0 ? toMs(r.v[c.createdAt]) : null,
  }));
}

/** 依 bookCols 的位置組出一整列 */
function bookRow(fields) {
  const c = bookCols();
  const width = Math.max(c.id, c.title, c.category, c.total, c.createdAt) + 1;
  const row = new Array(width).fill("");
  Object.keys(fields).forEach((k) => { if (c[k] >= 0) row[c[k]] = fields[k]; });
  return row;
}

function setBookCell(rowNum, key, value) {
  const c = bookCols();
  if (c[key] < 0) throw new Error("「館藏」工作表缺少「" + key + "」欄位，請先執行 setup");
  sheet(SHEET_BOOKS).getRange(rowNum, c[key] + 1).setValue(value);
}

function categoryList(books) {
  const found = [];
  books.forEach((b) => { if (found.indexOf(b.category) < 0) found.push(b.category); });
  return CATEGORY_ORDER.filter((c) => found.indexOf(c) >= 0).concat(found.filter((c) => CATEGORY_ORDER.indexOf(c) < 0));
}

function readLoans() {
  return rows(SHEET_LOANS)
    .filter((r) => r.v[L.id])
    .map((r) => {
      const qty = Math.max(1, toInt(r.v[L.qty], 1));
      const returnedQty = Math.min(qty, Math.max(0, toInt(r.v[L.returnedQty], 0)));
      return {
        row: r.row,
        id: String(r.v[L.id]),
        bookId: String(r.v[L.bookId]),
        title: String(r.v[L.title]),
        borrower: String(r.v[L.borrower]),
        phone: String(r.v[L.phone]),
        qty: qty,
        returnedQty: returnedQty,
        outstanding: r.v[L.returnedAt] ? 0 : qty - returnedQty,
        borrowedAt: toMs(r.v[L.borrowedAt]),
        dueAt: toMs(r.v[L.dueAt]),
        returnedAt: toMs(r.v[L.returnedAt]),
      };
    });
}

function booksWithStock(books, loans) {
  const out = {};
  loans.forEach((l) => { if (l.outstanding > 0) out[l.bookId] = (out[l.bookId] || 0) + l.outstanding; });
  return books.map((b) => ({ id: b.id, title: b.title, category: b.category, total: b.total, out: out[b.id] || 0, available: Math.max(0, b.total - (out[b.id] || 0)) }));
}

/** 所有人看得到的資料：只有館藏和數量，沒有借閱人 */
function publicData() {
  const loans = readLoans();
  const books = readBooks();
  const now = Date.now();
  return {
    books: booksWithStock(books, loans),
    categories: categoryList(books),
    overdue: loans.filter((l) => l.outstanding > 0 && l.dueAt < now).reduce((s, l) => s + l.outstanding, 0),
    maxPerBorrow: MAX_PER_BORROW,
    loanDays: LOAN_DAYS,
    defaultLoanDays: DEFAULT_LOAN_DAYS,
    serverTime: now,
  };
}

/** 管理員資料：加上完整的借閱人和電話 */
function adminData() {
  const loans = readLoans();
  const pub = publicData();
  const view = (l) => ({
    id: l.id, bookId: l.bookId, title: l.title, borrower: l.borrower, phone: l.phone,
    qty: l.qty, returnedQty: l.returnedQty, outstanding: l.outstanding,
    borrowedAt: l.borrowedAt, dueAt: l.dueAt, returnedAt: l.returnedAt,
  });
  pub.loans = loans.filter((l) => l.outstanding > 0).sort((a, b) => a.dueAt - b.dueAt).map(view);
  pub.history = loans.filter((l) => l.outstanding === 0).sort((a, b) => b.returnedAt - a.returnedAt).slice(0, HISTORY_LIMIT).map(view);
  pub.admin = true;
  return pub;
}

/* ================= 一般使用者 ================= */

function myLoans(req) {
  const phone = digits(req.phone);
  if (phone.length < 8) throw new Error("請輸入借書時填的電話");
  const now = Date.now();
  return {
    loans: readLoans()
      .filter((l) => l.outstanding > 0 && digits(l.phone) === phone)
      .sort((a, b) => a.dueAt - b.dueAt)
      .map((l) => ({ title: l.title, borrower: l.borrower, outstanding: l.outstanding, qty: l.qty, borrowedAt: l.borrowedAt, dueAt: l.dueAt, overdue: l.dueAt < now })),
  };
}

function clean(s, max) {
  return String(s || "").replace(/\s+/g, " ").trim().slice(0, max);
}

function borrowBook(req) {
  const borrower = clean(req.borrower, 30);
  const phone = String(req.phone || "").replace(/[^\d+]/g, "");
  const qty = toInt(req.qty, 1);
  const days = LOAN_DAYS.indexOf(Number(req.days)) >= 0 ? Number(req.days) : DEFAULT_LOAN_DAYS;
  if (!borrower) throw new Error("請填寫借閱人姓名");
  if (digits(phone).length < 8 || phone.length > 15) throw new Error("請填寫正確的電話號碼");
  if (!(qty >= 1 && qty <= MAX_PER_BORROW)) throw new Error("一次最多借 " + MAX_PER_BORROW + " 本");

  const book = booksWithStock(readBooks(), readLoans()).find((b) => b.id === req.bookId);
  if (!book) throw new Error("找不到這本書，可能已經被下架");
  if (book.available <= 0) throw new Error("《" + book.title + "》剛剛已全部借出");
  if (qty > book.available) throw new Error("《" + book.title + "》目前只剩 " + book.available + " 本在架上");

  const now = new Date();
  sheet(SHEET_LOANS).appendRow([
    Utilities.getUuid(), book.id, book.title, borrower, phone, qty, now, new Date(now.getTime() + days * DAY_MS), 0, "",
  ]);
  return borrower + " 已借閱《" + book.title + "》" + qty + " 本，在架剩 " + (book.available - qty) + " 本";
}

/* ================= 管理員 ================= */

function addBook(req) {
  const title = clean(req.title, 80);
  const category = clean(req.category, 20) || DEFAULT_CATEGORY;
  const copies = toInt(req.copies, 0);
  if (!title) throw new Error("請填寫書名");
  if (!(copies >= 1 && copies <= 9999)) throw new Error("冊數請輸入 1 到 9999");

  const existing = readBooks().find((b) => b.title === title);
  if (existing) {
    const total = existing.total + copies;
    setBookCell(existing.row, "total", total);
    return "《" + title + "》增加 " + copies + " 本，共 " + total + " 本";
  }
  sheet(SHEET_BOOKS).appendRow(bookRow({ id: Utilities.getUuid(), title: title, category: category, total: copies, createdAt: new Date() }));
  return "已新增《" + title + "》" + copies + " 本到" + category;
}

function updateBook(req) {
  const books = readBooks();
  const book = books.find((b) => b.id === req.bookId);
  if (!book) throw new Error("找不到這本書，可能已經被刪除");
  const title = clean(req.title, 80);
  const category = clean(req.category, 20) || DEFAULT_CATEGORY;
  const total = toInt(req.total, -1);
  if (!title) throw new Error("請填寫書名");
  if (books.some((b) => b.id !== book.id && b.title === title)) throw new Error("已經有另一本書叫《" + title + "》");
  const out = booksWithStock([book], readLoans())[0].out;
  if (!(total >= out && total <= 9999)) throw new Error("總冊數不能少於目前借出中的 " + out + " 本");
  setBookCell(book.row, "title", title);
  setBookCell(book.row, "category", category);
  setBookCell(book.row, "total", total);
  return "已更新《" + title + "》，總冊數 " + total + " 本";
}

function deleteBook(req) {
  const book = readBooks().find((b) => b.id === req.bookId);
  if (!book) throw new Error("找不到這本書，可能已經被刪除");
  const out = booksWithStock([book], readLoans())[0].out;
  if (out > 0) throw new Error("《" + book.title + "》還有 " + out + " 本借出中，請先歸還才能刪除");
  sheet(SHEET_BOOKS).deleteRow(book.row);
  return "已刪除《" + book.title + "》";
}

function returnLoan(req) {
  const loan = readLoans().find((l) => l.id === req.loanId);
  if (!loan) throw new Error("找不到這筆借閱紀錄");
  if (loan.outstanding <= 0) throw new Error("這筆借閱已經全部歸還了");
  const qty = req.qty == null ? loan.outstanding : toInt(req.qty, 0);
  if (!(qty >= 1 && qty <= loan.outstanding)) throw new Error("歸還數量請輸入 1 到 " + loan.outstanding);

  const returned = loan.returnedQty + qty;
  const s = sheet(SHEET_LOANS);
  s.getRange(loan.row, L.returnedQty + 1).setValue(returned);
  if (returned >= loan.qty) {
    s.getRange(loan.row, L.returnedAt + 1).setValue(new Date());
    return "《" + loan.title + "》" + loan.borrower + " 已全部歸還";
  }
  return "《" + loan.title + "》" + loan.borrower + " 歸還 " + qty + " 本，還有 " + (loan.qty - returned) + " 本未還";
}
