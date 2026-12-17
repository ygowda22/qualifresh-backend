// English names for admin: conversion rules, storage at order creation (website, WhatsApp popup,
// admin + Add Order), admin display (orders, users, dashboard, + Add Order lookup), the admin
// correction per mobile, customers' responses unchanged, and a forced conversion error still saving
// the order. Needs a LOCAL test MongoDB:  TEST_MONGO_URL=mongodb://127.0.0.1:27027 npm test
const { describe, it, before, after } = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const fs = require("node:fs");
const os = require("node:os");
const { spawn } = require("node:child_process");
const mongoose = require("mongoose");
const H = require("./helpers/apiHarness");
const { upcomingSlots, DEFAULT_DELIVERY_CONFIG: CFG, todayIn } = require("../dist/config/delivery");
const N = require("../dist/utils/nameEnglish");

const MONGO = process.env.TEST_MONGO_URL;
const DIST = path.join(__dirname, "..", "dist");
const P = k => String(H.IDS.product(k));

// Made-up names only.
describe("English name conversion (pure)", () => {
  it("E1 Korean, Devanagari (Hindi/Marathi), other Indian scripts, Chinese, Japanese kana, Latin", () => {
    const cases = {
      "김유신": "Kim Yu-sin", "이민호": "Lee Min-ho", "남궁민수": "Namgung Min-su", "박 지성": "Park Ji-seong",
      "रमेश कुमार": "Ramesh Kumar", "रचना शर्मा": "Rachna Sharma", "सुनीता देशपांडे": "Suneeta Deshpande", "शिवाजी पाटील": "Shivaji Patil",
      "लक्ष्मी": "Lakshmi", "नरेंद्र": "Narendra", "ज्ञानेश": "Gyanesh",
      "નરેશ પટેલ": "Naresh Patel", "ರಮೇಶ್": "Ramesh", "அருண்": "Arun", "অমিত": "Amit", "മനോജ്": "Manoj", "ప్రియ": "Priya",
      "王小明": "Wang Xiaoming", "欧阳娜娜": "Ouyang Nana", "张伟": "Zhang Wei",
      "さくら": "Sakura", "たなか はなこ": "Tanaka Hanako",
      "Ravi Kumar": "Ravi Kumar", "  José   Silva ": "José Silva", "Ravi रमेश": "Ravi Ramesh",
    };
    for (const [from, to] of Object.entries(cases)) assert.equal(N.toEnglishName(from), to, from);
  });
  it("E2 another script or nothing → \"\" (the screens show the original only)", () => {
    for (const s of ["Иван", "محمد", "", "   ", null, undefined]) assert.equal(N.toEnglishName(s), "", String(s));
    assert.equal(N.toEnglishName("😀"), "😀"); // no letters at all: same as the name (shown once)
  });
  it("E3 safeEnglishName never throws: an error → \"\" and a warning", () => {
    const real = N.englishName.convert, warn = console.warn; const seen = [];
    N.englishName.clearCache();
    N.englishName.convert = () => { throw new Error("boom"); };
    console.warn = m => seen.push(String(m));
    try { assert.equal(N.safeEnglishName("김유신"), ""); }
    finally { N.englishName.convert = real; console.warn = warn; N.englishName.clearCache(); }
    assert.equal(seen.length, 1); assert.match(seen[0], /\[nameEnglish\]/);
    assert.equal(N.safeEnglishName("김유신"), "Kim Yu-sin");
  });
});

describe("English names in the API (needs TEST_MONGO_URL)", { skip: !MONGO && "set TEST_MONGO_URL to a local test MongoDB" }, () => {
  let api, conn, db, base, ADMIN, CUST1;
  const dbName = `qf_test_english_names_${process.pid}`;
  const port = 4300 + (process.pid % 200);
  const slot = () => { const s = upcomingSlots(CFG)[0]; return { deliveryDay: s.key, deliveryDate: s.date }; };
  const order = id => db.collection("orders").findOne({ _id: new mongoose.Types.ObjectId(String(id)) });
  const adminList = async () => (await H.call(base, "GET", "/api/orders", { token: ADMIN })).body;
  const web = (body, token) => H.call(base, "POST", "/api/orders", { token, body: { items: [{ productId: P(2), quantity: 1 }], deliveryAddress: "1 Web Road", city: "Pune", ...slot(), ...body } });
  const wa = (body, token) => H.call(base, "POST", "/api/whatsapp-order", { token, body: { items: [{ productId: P(3), quantity: 1 }], city: "Pune", ...slot(), ...body } });
  const adminCreate = customer => H.call(base, "POST", "/api/orders/admin", { token: ADMIN, body: {
    customer: { address: "7 Phone Lane", city: "Pune", email: "", ...customer },
    orderedAt: new Date(Date.now() - 60_000).toISOString(), deliveryDate: todayIn("Asia/Kolkata"), items: [{ productId: P(2), quantity: 1 }] } });
  const correct = (orderId, nameEnglish, token = ADMIN) => H.call(base, "PUT", "/api/admin/customer-names", { token, body: { orderId, nameEnglish } });
  const settle = () => new Promise(r => setTimeout(r, 400)); // account orders store the name just after the reply

  before(async () => {
    conn = await H.seed(MONGO, dbName); db = conn.db;
    // unique phones; cust1 gets a Korean account name; an old Hindi guest order without nameEnglish (+91 format)
    await db.collection("users").updateOne({ _id: H.IDS.cust1 }, { $set: { name: "이민호", phone: "9111100001" } });
    await db.collection("users").updateOne({ _id: H.IDS.cust2 }, { $set: { phone: "9111100002" } });
    await db.collection("orders").insertOne({ _id: new mongoose.Types.ObjectId("0000000000000000000a0001"), orderNumber: "QF-900",
      guestName: "रमेश कुमार", guestPhone: "+91 91111-00009", items: [{ productId: H.IDS.product(0), name: "Test Product 0", slug: "test-product-0", quantity: 1, price: 100 }],
      subtotal: 100, deliveryCharge: 50, total: 150, deliveryAddress: "9 Old Road", city: "Pune", deliverySlot: "Wednesday", status: "delivered", source: "website",
      createdAt: new Date("2026-11-01T10:00:00Z"), updatedAt: new Date("2026-11-01T10:00:00Z") });
    api = await H.startApi({ distDir: DIST, mongoUrl: MONGO, dbName, port });
    base = api.base;
    ADMIN = (await H.call(base, "POST", "/api/auth/login", { body: { email: "admin@qf.test", password: "Test-Pass-1" } })).body.token;
    CUST1 = (await H.call(base, "POST", "/api/users/login", { body: { email: "cust1@qf.test", password: "Test-Pass-1" } })).body.token;
  });
  after(async () => { await api?.stop(); await conn?.db.dropDatabase(); await conn?.close(); });

  it("A1 website checkout (guest): Korean name stored in English; customer reply unchanged", async () => {
    const r = await web({ guestName: "김유신", guestPhone: "9111100011", guestEmail: "" });
    assert.equal(r.status, 201);
    assert.deepEqual(Object.keys(r.body).sort(), ["orderId", "orderNumber", "reviewToken", "success"]); // + reviewToken (guest, 09-12-2026)
    const o = await order(r.body.orderId);
    assert.equal(o.guestName, "김유신"); assert.equal(o.nameEnglish, "Kim Yu-sin");
  });

  it("A2 WhatsApp popup (guest): Hindi / Marathi / Japanese / Chinese / English names; message text keeps the name as typed", async () => {
    const names = { "रचना शर्मा": "Rachna Sharma", "शिवाजी पाटील": "Shivaji Patil", "さくら": "Sakura", "王小明": "Wang Xiaoming", "Ravi Kumar": "Ravi Kumar" };
    let n = 20;
    for (const [name, en] of Object.entries(names)) {
      const r = await wa({ name, phone: `91111000${n++}` });
      assert.equal(r.status, 201, name);
      assert.ok(decodeURIComponent(r.body.whatsappMessageUrl).includes(`Name: ${name}\n`), name);
      assert.equal((await order(r.body.orderId)).nameEnglish, en, name);
    }
  });

  it("A3 admin + Add Order: stored + shown; the lookup gives the English name", async () => {
    const r = await adminCreate({ name: "张伟", mobile: "9111100031" });
    assert.equal(r.status, 201);
    assert.equal(r.body.guestName, "张伟"); assert.equal(r.body.nameEnglish, "Zhang Wei"); assert.equal(r.body.nameCorrection, null);
    assert.equal((await order(r.body._id)).nameEnglish, "Zhang Wei");
    const lk = await H.call(base, "GET", "/api/orders/admin/customer?mobile=9111100031", { token: ADMIN });
    assert.equal(lk.body.nameEnglish, "Zhang Wei");
    const acc = await H.call(base, "GET", "/api/orders/admin/customer?mobile=9111100001", { token: ADMIN }); // cust1 account
    assert.equal(acc.body.nameEnglish, "Lee Min-ho");
  });

  it("A4 logged-in customer: the account's name is stored just after; My Orders has no nameEnglish", async () => {
    const r = await web({}, CUST1);
    assert.equal(r.status, 201);
    await settle();
    assert.equal((await order(r.body.orderId)).nameEnglish, "Lee Min-ho");
    const w = await wa({ name: "이민호", phone: "9111100001" }, CUST1);
    assert.equal(w.status, 201);
    await settle();
    assert.equal((await order(w.body.orderId)).nameEnglish, "Lee Min-ho");
    const my = await H.call(base, "GET", "/api/orders/my", { token: CUST1 });
    assert.equal(my.status, 200); assert.ok(my.body.length >= 2);
    for (const o of my.body) { assert.equal("nameEnglish" in o, false); assert.equal("nameCorrection" in o, false); }
  });

  it("A5 admin orders list: every order has nameEnglish; old orders converted for display only (no DB write)", async () => {
    const list = await adminList();
    const old = list.find(o => o.orderNumber === "QF-900");
    assert.equal(old.nameEnglish, "Ramesh Kumar"); assert.equal(old.guestName, "रमेश कुमार");
    assert.equal((await db.collection("orders").findOne({ orderNumber: "QF-900" })).nameEnglish, undefined);
    const latin = list.find(o => o.guestName === "Guest 2");
    assert.equal(latin.nameEnglish, "Guest 2");
    const acct = list.find(o => o.user && o.user._id === String(H.IDS.cust1));
    assert.equal(acct.nameEnglish, "Lee Min-ho"); assert.equal(acct.user.name, "이민호");
    for (const o of list) assert.equal(typeof o.nameEnglish, "string");
  });

  it("A6 admin correction: one save → every order of that mobile (any stored format), who/when recorded; '' → automatic again", async () => {
    // a second old order of the same mobile in another format
    await db.collection("orders").insertOne({ orderNumber: "QF-5001", guestName: "रमेश", guestPhone: "9111100009", items: [], subtotal: 0, deliveryCharge: 0, total: 0,
      deliveryAddress: "x", city: "Pune", deliverySlot: "Wednesday", status: "cancelled", source: "website", createdAt: new Date("2026-11-02T10:00:00Z") });
    const old = (await adminList()).find(o => o.orderNumber === "QF-900");
    const r = await correct(old._id, "Ramesh K. Sharma");
    assert.equal(r.status, 200);
    assert.equal(r.body.nameEnglish, "Ramesh K. Sharma"); assert.equal(r.body.nameEnglishAuto, "Ramesh Kumar");
    assert.equal(r.body.nameCorrection.by, "admin@qf.test");
    const list = await adminList();
    for (const no of ["QF-900", "QF-5001"]) {
      const o = list.find(x => x.orderNumber === no);
      assert.equal(o.nameEnglish, "Ramesh K. Sharma", no); assert.equal(o.nameCorrection.by, "admin@qf.test", no);
    }
    assert.equal((await db.collection("orders").findOne({ orderNumber: "QF-900" })).nameEnglish, undefined); // orders not rewritten
    // a future order of that mobile uses it too
    const nw = await adminCreate({ name: "रमेश कुमार", mobile: "9111100009" });
    assert.equal(nw.body.nameEnglish, "Ramesh K. Sharma");
    const doc = await db.collection("customer_names").findOne({ mobile: "9111100009" });
    assert.equal(doc.updatedBy, "admin@qf.test"); assert.ok(doc.updatedAt instanceof Date); assert.equal(doc.history.length, 1);
    // back to automatic
    const back = await correct(old._id, "   ");
    assert.equal(back.status, 200); assert.equal(back.body.nameEnglish, "Ramesh Kumar"); assert.equal(back.body.nameCorrection, null);
    assert.equal((await adminList()).find(o => o.orderNumber === "QF-900").nameEnglish, "Ramesh Kumar");
    assert.equal((await db.collection("customer_names").findOne({ mobile: "9111100009" })).history.length, 2);
  });

  it("A7 correction rules: admins only, English letters only, length, unknown fields, no mobile", async () => {
    const o = (await adminList()).find(x => x.orderNumber === "QF-900");
    const cust = await correct(o._id, "X", CUST1);
    assert.ok([401, 403].includes(cust.status));
    assert.equal((await correct(o._id, "X", null)).status, 401);
    assert.equal((await correct(o._id, "김유신")).status, 400);
    assert.equal((await correct(o._id, "a".repeat(101))).status, 400);
    assert.equal((await correct("not-an-id", "X")).status, 400);
    assert.equal((await correct(String(new mongoose.Types.ObjectId()), "X")).status, 404);
    assert.equal((await H.call(base, "PUT", "/api/admin/customer-names", { token: ADMIN, body: { orderId: o._id, nameEnglish: "X", mobile: "9" } })).status, 400);
    const noMobile = await db.collection("orders").insertOne({ orderNumber: "QF-5002", guestName: "김민수", items: [], subtotal: 0, deliveryCharge: 0, total: 0,
      deliveryAddress: "x", city: "Pune", deliverySlot: "Wednesday", status: "pending", source: "website", createdAt: new Date() });
    const nm = await correct(String(noMobile.insertedId), "Kim Minsu");
    assert.equal(nm.status, 400); assert.equal(nm.body.code, "NO_MOBILE");
    assert.equal(await db.collection("customer_names").countDocuments({ mobile: { $in: ["", null] } }), 0);
  });

  it("A7b numbers and . ' - / # ( ) allowed; other scripts, emoji and other symbols refused (message names the rule)", async () => {
    const o = (await adminList()).find(x => x.orderNumber === "QF-900");
    const before = await db.collection("customer_names").findOne({ mobile: "9111100009" });
    for (const ok of ["Tower 24 1201", "Flat 3B/12 (Ravi)", "No.7 O'Brien-Smith #2", "24 Ravi", "José Müller"]) {
      const r = await correct(o._id, ok);
      assert.equal(r.status, 200, `${ok} → ${JSON.stringify(r.body)}`);
      assert.equal(r.body.nameEnglish, ok);
      assert.equal((await adminList()).find(x => x.orderNumber === "QF-900").nameEnglish, ok);
    }
    for (const badName of ["김유신 24", "राम 12", "王伟", "Ravi 😀", "Ravi@home", "Ravi_1", "Ravi & Co", "(Ravi)", "#12", "Ravi ١٢"]) {
      const r = await correct(o._id, badName);
      assert.equal(r.status, 400, badName);
      assert.equal(r.body.message, "Use English letters and numbers only (spaces and . ' - / # are fine).");
    }
    // back to the name the later tests expect
    assert.equal((await correct(o._id, before.nameEnglish)).status, 200);
  });

  it("A8 Users list: nameEnglish (+ correction matched by the account phone)", async () => {
    let users = (await H.call(base, "GET", "/api/admin/users", { token: ADMIN })).body;
    let u = users.find(x => x._id === String(H.IDS.cust1));
    assert.equal(u.name, "이민호"); assert.equal(u.nameEnglish, "Lee Min-ho"); assert.equal(u.nameCorrection, null); assert.equal("password" in u, false);
    const anyOrder = (await adminList()).find(o => o.user && o.user._id === String(H.IDS.cust1));
    assert.equal((await correct(anyOrder._id, "Minho Lee")).status, 200);
    users = (await H.call(base, "GET", "/api/admin/users", { token: ADMIN })).body;
    u = users.find(x => x._id === String(H.IDS.cust1));
    assert.equal(u.nameEnglish, "Minho Lee"); assert.equal(u.nameCorrection.by, "admin@qf.test");
    // the account's orders follow
    for (const o of (await adminList()).filter(x => x.user && x.user._id === String(H.IDS.cust1))) assert.equal(o.nameEnglish, "Minho Lee");
  });

  it("A9 dashboard: customers carry nameEnglish; card has the correction + order id; no nudge (ordered today)", async () => {
    const d = (await H.call(base, "GET", "/api/admin/dashboard?preset=last30", { token: ADMIN })).body;
    const kim = d.customers.find(c => c.name === "김유신");
    assert.equal(kim.nameEnglish, "Kim Yu-sin");
    const lee = d.customers.find(c => c.name === "이민호");
    assert.equal(lee.nameEnglish, "Minho Lee");
    for (const o of d.recentOrders) assert.equal(typeof o.customerEnglish, "string");
    const card = (await H.call(base, "GET", `/api/admin/dashboard/customer/${lee.key}?preset=last30`, { token: ADMIN })).body;
    assert.equal(card.name, "이민호"); assert.equal(card.nameEnglish, "Minho Lee"); assert.equal(card.nameCorrection.by, "admin@qf.test");
    assert.match(card.nameOrderId, /^[0-9a-f]{24}$/);
    // this customer's orders were placed today in this test → no Nudge (the greeting "Hi 이민호! 👋" as typed is checked in adminDashboard M9)
    assert.equal(card.nudgeUrl, null);
    const filtered = (await H.call(base, "GET", `/api/admin/dashboard?preset=last30&customer=${lee.key}`, { token: ADMIN })).body;
    assert.deepEqual(filtered.filters.customer, { key: lee.key, name: "이민호", nameEnglish: "Minho Lee" });
  });

  it("A10 order editing keeps nameEnglish in the reply (items + delivery date)", async () => {
    const o = (await adminList()).find(x => x.guestName === "김유신");
    const it = await H.call(base, "PATCH", `/api/orders/${o._id}/items`, { token: ADMIN, body: { items: o.items.map(l => ({ productId: l.productId, name: l.name, slug: l.slug, quantity: l.quantity + 1, price: l.price })), expectedUpdatedAt: o.updatedAt } });
    assert.equal(it.status, 200); assert.equal(it.body.nameEnglish, "Kim Yu-sin");
    const s = upcomingSlots(CFG)[1];
    const dl = await H.call(base, "PATCH", `/api/orders/${o._id}/delivery`, { token: ADMIN, body: { deliveryDate: s.date, expectedUpdatedAt: it.body.updatedAt } });
    assert.equal(dl.status, 200); assert.equal(dl.body.nameEnglish, "Kim Yu-sin");
  });
});

describe("a forced transliteration error still saves every order (needs TEST_MONGO_URL)", { skip: !MONGO && "set TEST_MONGO_URL to a local test MongoDB" }, () => {
  let child, conn, db, base, log = "";
  const dbName = `qf_test_english_err_${process.pid}`;
  const port = 4100 + (process.pid % 200);
  const slot = () => { const s = upcomingSlots(CFG)[0]; return { deliveryDay: s.key, deliveryDate: s.date }; };

  before(async () => {
    conn = await H.seed(MONGO, dbName); db = conn.db;
    const cwd = fs.mkdtempSync(path.join(os.tmpdir(), "qf-api-"));
    const env = { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, TEMP: process.env.TEMP, TMP: process.env.TMP, PORT: String(port),
      MONGO_URI: `${MONGO}/${dbName}`, JWT_SECRET: H.SECRET, BREVO_API_KEY: "", EMAIL_HOST: "", EMAIL_USER: "", EMAIL_PASS: "",
      CLOUDINARY_CLOUD_NAME: "invalid-test-cloud", CLOUDINARY_API_KEY: "invalid", CLOUDINARY_API_SECRET: "invalid", STORAGE_PROVIDER: "cloudinary", QF_TEST_DIST: DIST };
    child = spawn(process.execPath, ["-r", path.join(__dirname, "helpers", "forceNameError.js"), path.join(DIST, "server.js")], { cwd, env, stdio: ["ignore", "pipe", "pipe"] });
    child.stdout.on("data", d => { log += d; }); child.stderr.on("data", d => { log += d; });
    base = `http://127.0.0.1:${port}`;
    for (let i = 0; i < 100; i++) { try { if ((await fetch(base + "/")).ok) break; } catch {} await new Promise(r => setTimeout(r, 150)); }
  });
  after(async () => { child?.kill(); await conn?.db.dropDatabase(); await conn?.close(); });

  it("F1 website, WhatsApp popup and + Add Order all save; nameEnglish empty; warning logged; admin list falls back", async () => {
    const w = await H.call(base, "POST", "/api/orders", { body: { items: [{ productId: P(2), quantity: 1 }], deliveryAddress: "1 Web Road", city: "Pune", guestName: "김유신", guestPhone: "9111100011", ...slot() } });
    assert.equal(w.status, 201);
    const p = await H.call(base, "POST", "/api/whatsapp-order", { body: { items: [{ productId: P(3), quantity: 1 }], city: "Pune", name: "रमेश", phone: "9111100012", ...slot() } });
    assert.equal(p.status, 201);
    const ADMIN = (await H.call(base, "POST", "/api/auth/login", { body: { email: "admin@qf.test", password: "Test-Pass-1" } })).body.token;
    const a = await H.call(base, "POST", "/api/orders/admin", { token: ADMIN, body: { customer: { name: "王小明", mobile: "9111100013", address: "7 Lane", city: "Pune" },
      orderedAt: new Date(Date.now() - 60_000).toISOString(), deliveryDate: todayIn("Asia/Kolkata"), items: [{ productId: P(2), quantity: 1 }] } });
    assert.equal(a.status, 201); assert.equal(a.body.nameEnglish, ""); assert.equal(a.body.guestName, "王小明");
    for (const id of [w.body.orderId, p.body.orderId, a.body._id]) {
      const o = await db.collection("orders").findOne({ _id: new mongoose.Types.ObjectId(String(id)) });
      assert.ok(o, "saved"); assert.equal(o.nameEnglish, undefined); assert.match(o.orderNumber, /^QF-\d+$/);
    }
    assert.match(log, /\[nameEnglish\] could not convert a customer name: forced transliteration failure/);
    const list = (await H.call(base, "GET", "/api/orders", { token: ADMIN })).body;
    assert.equal(list.find(o => o.guestName === "김유신").nameEnglish, ""); // the screens show the original only
  });
});
