// Admin-entered orders (POST /api/orders/admin, GET /api/orders/admin/customer) and delivery-date
// changes (PATCH /api/orders/:id/delivery). Needs a LOCAL test MongoDB:
//   TEST_MONGO_URL=mongodb://127.0.0.1:27027 npm test
const { describe, it, before, after } = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const mongoose = require("mongoose");
const H = require("./helpers/apiHarness");
const { todayIn, upcomingSlots, DEFAULT_DELIVERY_CONFIG: CFG } = require("../dist/config/delivery");

const MONGO = process.env.TEST_MONGO_URL;
const DIST = path.join(__dirname, "..", "dist");
const oid = n => new mongoose.Types.ObjectId(n.toString(16).padStart(24, "0"));
const P = k => String(H.IDS.product(k));
const TZ = "Asia/Kolkata";
const today = () => todayIn(TZ);
const addDays = (iso, n) => { const d = new Date(`${iso}T00:00:00Z`); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
const DAY = iso => ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"][new Date(`${iso}T00:00:00Z`).getUTCDay()];
const nextWeekday = (from, wd) => { let d = from; while (new Date(`${d}T00:00:00Z`).getUTCDay() !== wd) d = addDays(d, 1); return d; };

describe("admin-entered orders (needs TEST_MONGO_URL)", { skip: !MONGO && "set TEST_MONGO_URL to a local test MongoDB" }, () => {
  let api, conn, db, base, ADMIN, CUST, T;
  const dbName = `qf_test_admin_order_${process.pid}`;
  const port = 4500 + (process.pid % 200);
  const start = async () => {
    api = await H.startApi({ distDir: DIST, mongoUrl: MONGO, dbName, port });
    base = api.base;
    for (let i = 0; i < 100; i++) { try { if ((await fetch(base + "/")).ok) break; } catch {} await new Promise(r => setTimeout(r, 100)); }
  };
  const create = (body, token = ADMIN) => H.call(base, "POST", "/api/orders/admin", { token, body });
  const lookup = (mobile, token = ADMIN) => H.call(base, "GET", `/api/orders/admin/customer?mobile=${encodeURIComponent(mobile)}`, { token });
  const setDate = (o, deliveryDate, extra = {}, token = ADMIN) =>
    H.call(base, "PATCH", `/api/orders/${o._id}/delivery`, { token, body: { deliveryDate, expectedUpdatedAt: new Date(o.updatedAt || o.createdAt).toISOString(), ...extra } });
  const get = id => db.collection("orders").findOne({ _id: new mongoose.Types.ObjectId(String(id)) });
  const valid = (over = {}) => ({
    customer: { name: "Phone Buyer", mobile: "91234 00001", email: "", address: "7 Phone Lane", city: "Pune", ...(over.customer || {}) },
    orderedAt: new Date(Date.now() - 60_000).toISOString(), deliveryDate: today(),
    items: [{ productId: P(2), quantity: 1 }], ...over, ...(over.customer ? { customer: { name: "Phone Buyer", mobile: "91234 00001", address: "7 Phone Lane", city: "Pune", ...over.customer } } : {}),
  });
  const qfNum = s => Number(String(s).replace("QF-", ""));
  const brevoAttempts = () => (api.log().match(/Brevo/gi) || []).length;

  before(async () => {
    conn = await H.seed(MONGO, dbName); db = conn.db;
    // unique phones (the seed gives every account the same number); one in +91 / dash format
    await db.collection("users").updateOne({ _id: H.IDS.cust1 }, { $set: { phone: "9000000001" } });
    await db.collection("users").updateOne({ _id: H.IDS.cust2 }, { $set: { phone: "+91 90000-00002" } });
    for (let k = 0; k < H.VICTIMS; k++) await db.collection("users").updateOne({ _id: H.IDS.adminUserVictim(k) }, { $set: { phone: `98000000${String(k).padStart(2, "0")}` } });
    await db.collection("products").insertMany([
      { _id: H.IDS.product(60), name: "Per Kg Veg", slug: "per-kg-veg", category: "veg", quantityLabel: "1kg", unit: "kg", price: 400, priceUnit: "per_kg", isActive: true, stock: 5 },
      { _id: H.IDS.product(70), name: "Price 300", slug: "price-300", category: "veg", quantityLabel: "1", unit: "pc", price: 300, isActive: true, stock: 5 },
      { _id: H.IDS.product(71), name: "Hidden Product", slug: "hidden-product", category: "veg", quantityLabel: "1", unit: "pc", price: 80, isActive: false, stock: 5 },
      { _id: H.IDS.product(72), name: "Price 499", slug: "price-499", category: "veg", quantityLabel: "1", unit: "pc", price: 499, isActive: true, stock: 5 },
      { _id: H.IDS.product(73), name: "Price 500", slug: "price-500", category: "veg", quantityLabel: "1", unit: "pc", price: 500, isActive: true, stock: 5 },
    ]);
    await start();
    T = await H.tokens(base);
    ADMIN = T["admin (login token)"]; CUST = T["customer token"];
  });
  after(async () => { if (api) await api.stop(); if (conn) { await db.dropDatabase(); await conn.close(); } });

  it("B1 guest order: server prices, next number, defaults (WhatsApp, Confirmed), audit; no account, no email", async () => {
    const users = await db.collection("users").countDocuments(), mails = brevoAttempts();
    const counter = (await db.collection("counters").findOne({ _id: "orderNumber" })).seq;
    const r = await create(valid());
    assert.equal(r.status, 201, JSON.stringify(r.body));
    assert.equal(r.body.orderNumber, `QF-${counter + 1}`);
    assert.deepEqual([r.body.subtotal, r.body.deliveryCharge, r.body.total], [102, 50, 152]);
    assert.equal(r.body.source, "whatsapp"); assert.equal(r.body.status, "confirmed");
    assert.equal(r.body.guestPhone, "9123400001"); assert.equal(r.body.guestName, "Phone Buyer"); assert.equal(r.body.user, undefined);
    assert.equal(r.body.createdBy.email, "admin@qf.test"); assert.equal(r.body.createdBy.adminId, String(H.IDS.admin));
    const stored = await db.collection("orders").findOne({ orderNumber: r.body.orderNumber });
    assert.ok(stored.orderedAt < stored.createdAt, "order date kept separate from the real creation time");
    assert.equal(stored.editHistory.length, 1); assert.equal(stored.editHistory[0].kind, "created"); assert.equal(stored.editHistory[0].editedBy, "admin@qf.test");
    assert.equal(await db.collection("users").countDocuments(), users, "no account created");
    await new Promise(r => setTimeout(r, 500));
    assert.equal(brevoAttempts(), mails, "no email attempted");
  });

  it("B2 existing account (any mobile format) → linked, name/email from the account, in their My Orders; createdBy hidden there", async () => {
    const r = await create(valid({ customer: { name: "Someone Else", email: "other@x.test", mobile: "090000 00001", address: "9 New Address" }, source: "phone" }));
    assert.equal(r.status, 201, JSON.stringify(r.body));
    assert.equal(r.body.user._id, String(H.IDS.cust1)); assert.equal(r.body.guestName, undefined); assert.equal(r.body.guestEmail, undefined);
    assert.equal(r.body.deliveryAddress, "9 New Address"); assert.equal(r.body.source, "phone");
    const my = await H.call(base, "GET", "/api/orders/my", { token: CUST });
    const mine = my.body.find(o => o.orderNumber === r.body.orderNumber);
    assert.ok(mine, "shows in My Orders"); assert.ok(mine.orderedAt); assert.equal(mine.createdBy, undefined); assert.equal(mine.editHistory, undefined);
    const list = await H.call(base, "GET", "/api/orders", { token: ADMIN });
    assert.equal(list.body.find(o => o.orderNumber === r.body.orderNumber).createdBy.email, "admin@qf.test");
    assert.ok(list.body.filter(o => !o.createdBy).length > 0, "website orders have no createdBy");
    const r2 = await create(valid({ customer: { mobile: "+91-90000-00002" } }));
    assert.equal(r2.body.user._id, String(H.IDS.cust2), "stored '+91 90000-00002' matches");
  });

  it("B3 customer lookup: account / guest prefill / unknown; open orders for the duplicate notice; bad mobile", async () => {
    const a = await lookup("+91 9000000001");
    assert.equal(a.status, 200); assert.equal(a.body.account.id, String(H.IDS.cust1)); assert.equal(a.body.mobile, "9000000001");
    assert.ok(a.body.prefill.address);
    assert.ok(a.body.openOrders.length > 0 && a.body.openOrders.every(o => ["pending", "confirmed", "out_for_delivery"].includes(o.status)));
    const g = await lookup("98765 00000");
    assert.equal(g.body.account, null); assert.match(g.body.prefill.name, /^Guest \d+$/); assert.equal(g.body.prefill.address, "1 Test Street");
    assert.ok(g.body.openOrders.length > 0);
    const u = await lookup("7000000000");
    assert.deepEqual([u.body.account, u.body.prefill.name, u.body.openOrders.length], [null, "", 0]);
    for (const bad of ["12345", "5000000000", "abc9000000001", ""]) {
      const r = await lookup(bad);
      assert.equal(r.status, 400, bad); assert.equal(r.body.field, "customer.mobile");
    }
    // the order created in B1 is open for 9123400001 on today's date → the form shows the notice
    const d = await lookup("9123400001");
    assert.ok(d.body.openOrders.some(o => o.deliveryDate === today()));
  });

  it("B4 totals: ₹499 → +₹50, ₹500 → free (default rule); per-kg with/without weight; tampered prices ignored", async () => {
    const t = async items => (await create(valid({ items }))).body;
    let o = await t([{ productId: P(72), quantity: 1 }]); assert.deepEqual([o.subtotal, o.deliveryCharge, o.total], [499, 50, 549]);
    o = await t([{ productId: P(73), quantity: 1 }]); assert.deepEqual([o.subtotal, o.deliveryCharge, o.total], [500, 0, 500]);
    o = await t([{ productId: P(60), quantity: 1 }]); assert.deepEqual([o.subtotal, o.deliveryCharge, o.total, o.items[0].weightKg], [400, 50, 450, undefined]);
    o = await t([{ productId: P(60), quantity: 1, weightKg: 1.5 }]); assert.deepEqual([o.subtotal, o.deliveryCharge, o.total, o.items[0].weightKg], [600, 0, 600, 1.5]);
    const r = await create({ ...valid({ items: [{ productId: P(70), quantity: 2, price: 1, name: "Cheap", slug: "x" }] }), subtotal: 1, deliveryCharge: 0, total: 1 });
    assert.equal(r.status, 201);
    assert.deepEqual([r.body.items[0].price, r.body.items[0].name, r.body.subtotal, r.body.deliveryCharge, r.body.total], [300, "Price 300", 600, 0, 600]);
  });

  it("B5 dates: past order date OK; future / >12 months refused; delivery before order date refused; any weekday stored in English", async () => {
    const past = new Date(Date.now() - 3 * 86400_000), pastDay = todayIn(TZ, past);
    let r = await create(valid({ orderedAt: past.toISOString(), deliveryDate: pastDay }));
    assert.equal(r.status, 201, JSON.stringify(r.body));
    assert.equal(new Date(r.body.orderedAt).getTime(), past.getTime());
    assert.equal(r.body.deliveryDate, pastDay); assert.equal(r.body.deliverySlot, DAY(pastDay));
    const cfgDay = CFG.days.find(d => d.label === DAY(pastDay));
    assert.equal(r.body.deliveryDay, cfgDay ? cfgDay.key : DAY(pastDay).toLowerCase());
    const mon = nextWeekday(addDays(today(), 1), 1);
    r = await create(valid({ deliveryDate: mon })); assert.equal(r.status, 201);
    assert.deepEqual([r.body.deliverySlot, r.body.deliveryDay, r.body.deliveryWindow], ["Monday", "monday", undefined]);
    const wed = nextWeekday(addDays(today(), 1), 3);
    r = await create(valid({ deliveryDate: wed })); assert.deepEqual([r.body.deliverySlot, r.body.deliveryDay], ["Wednesday", "wednesday"]);
    const refuse = async (over, field, re) => { const x = await create(valid(over)); assert.equal(x.status, 400, JSON.stringify(over)); assert.equal(x.body.field, field); assert.match(x.body.message, re); };
    await refuse({ orderedAt: new Date(Date.now() + 10 * 60_000).toISOString() }, "orderedAt", /future/);
    await refuse({ orderedAt: new Date(Date.now() - 400 * 86400_000).toISOString(), deliveryDate: today() }, "orderedAt", /12 months/);
    await refuse({ orderedAt: "not a date" }, "orderedAt", /order date/);
    await refuse({ orderedAt: past.toISOString(), deliveryDate: addDays(pastDay, -1) }, "deliveryDate", /before the order date/);
    await refuse({ deliveryDate: addDays(today(), 400) }, "deliveryDate", /1 year/);
    await refuse({ deliveryDate: "2026-02-30" }, "deliveryDate", /delivery date/);
    // a browser clock 1 minute ahead is still "now"
    r = await create(valid({ orderedAt: new Date(Date.now() + 60_000).toISOString() })); assert.equal(r.status, 201);
  });

  it("B6 validation: clear messages for empty order, qty 0, inactive product, bad mobile, missing fields, weights", async () => {
    const refuse = async (body, field, re) => { const x = await create(body); assert.equal(x.status, 400, JSON.stringify(body)); if (field) assert.equal(x.body.field, field); assert.match(x.body.message, re); };
    await refuse(valid({ items: [] }), "items", /at least one item/);
    await refuse(valid({ items: [{ productId: P(2), quantity: 0 }] }), "items.0.quantity", /whole number/);
    await refuse(valid({ items: [{ productId: P(2), quantity: 1.5 }] }), "items.0.quantity", /whole number/);
    await refuse(valid({ items: [{ productId: P(71), quantity: 1 }] }), null, /Hidden Product.*no longer available/);
    await refuse(valid({ items: [{ productId: "nope", quantity: 1 }] }), "items.0.productId", /choose a product/);
    await refuse(valid({ items: [{ productId: P(2), quantity: 1 }, { productId: P(2), quantity: 2 }] }), "items.1.productId", /twice/);
    await refuse(valid({ items: [{ productId: P(2), quantity: 1, weightKg: 1 }] }), "items.0.weightKg", /per kg/);
    await refuse(valid({ items: [{ productId: P(60), quantity: 1, weightKg: 0.01 }] }), "items.0.weightKg", /0.05 and 50/);
    await refuse(valid({ customer: { mobile: "12345" } }), "customer.mobile", /10-digit/);
    await refuse(valid({ customer: { name: "", mobile: "7000000001" } }), "customer.name", /full name/);
    await refuse(valid({ customer: { email: "not-an-email" } }), "customer.email", /valid email/);
    await refuse(valid({ customer: { address: "  " } }), "customer.address", /address/);
    await refuse(valid({ source: "website" }), "source", /WhatsApp or Phone/);
    await refuse(valid({ status: "cancelled" }), "status", /Confirmed, Pending or Delivered/);
    for (const status of ["pending", "delivered"]) assert.equal((await create(valid({ status }))).body.status, status);
    const x = await create(valid({ customer: { name: "<b>Bold</b> Name", address: "<script>x</script>5 Road" }, notes: "<i>ring</i>" }));
    assert.deepEqual([x.body.guestName, x.body.deliveryAddress, x.body.notes], ["Bold Name", "x5 Road", "ring"]);
  });

  it("B7 stock: out-of-stock product accepted for admin orders; no product's stock changes", async () => {
    const before = await db.collection("products").find({}, { projection: { stock: 1 } }).sort({ _id: 1 }).toArray();
    const oos = await db.collection("products").findOne({ stock: 0 });
    const r = await create(valid({ items: [{ productId: String(oos._id), quantity: 3 }, { productId: P(2), quantity: 50 }] }));
    assert.equal(r.status, 201, JSON.stringify(r.body));
    const afterS = await db.collection("products").find({}, { projection: { stock: 1 } }).sort({ _id: 1 }).toArray();
    assert.deepEqual(afterS, before);
    // the website still refuses it, exactly as before
    const s = upcomingSlots(CFG)[0];
    const w = await H.call(base, "POST", "/api/orders", { body: { items: [{ productId: String(oos._id), quantity: 1 }], deliveryAddress: "x", city: "Pune", guestName: "W", guestPhone: "9000000099", deliveryDay: s.key, deliveryDate: s.date } });
    assert.equal(w.status, 400); assert.match(w.body.message, /Out of stock/);
  });

  it("B8 numbering: 20 orders at the same moment (website + admin mixed) get 20 different consecutive numbers", async () => {
    const s = upcomingSlots(CFG)[0];
    const startSeq = (await db.collection("counters").findOne({ _id: "orderNumber" })).seq, mails = brevoAttempts();
    const jobs = Array.from({ length: 20 }, (_, i) => i % 2
      ? create(valid({ customer: { mobile: `7000000${String(100 + i)}` } }))
      : H.call(base, "POST", "/api/orders", { body: { items: [{ productId: P(2), quantity: 1 }], subtotal: 102, total: 152, deliveryAddress: "1 Web Road", city: "Pune", guestName: `Web ${i}`, guestPhone: "9000000088", deliveryDay: s.key, deliveryDate: s.date } }));
    const res = await Promise.all(jobs);
    assert.ok(res.every(r => r.status === 201), JSON.stringify(res.filter(r => r.status !== 201).map(r => r.body)));
    const nums = res.map(r => qfNum(r.body.orderNumber)).sort((a, b) => a - b);
    assert.deepEqual(nums, Array.from({ length: 20 }, (_, i) => startSeq + 1 + i));
    const web = res.filter((_, i) => i % 2 === 0).map(r => r.body.orderNumber);
    const stored = await db.collection("orders").find({ orderNumber: { $in: web } }).toArray();
    assert.ok(stored.every(o => o.source === "website" && !o.orderedAt && !o.createdBy), "website orders unchanged");
    await new Promise(r => setTimeout(r, 1000));
    assert.ok(brevoAttempts() >= mails + 10, "website orders still try to email (proves the B1 'no email' check can see emails)");
  });

  it("B9 counter: seeded at start when missing / behind, left alone when ahead; admin create recovers from a behind counter", async () => {
    const highest = async () => Math.max(...(await db.collection("orders").find({}, { projection: { orderNumber: 1 } }).toArray()).map(o => qfNum(o.orderNumber)));
    await api.stop();
    await db.collection("counters").deleteMany({});
    await start();
    assert.equal((await db.collection("counters").findOne({ _id: "orderNumber" })).seq, await highest(), "missing → highest");
    assert.match(api.log(), /Order counter set to \d+ \(was missing\)/);
    await api.stop();
    await db.collection("counters").updateOne({ _id: "orderNumber" }, { $set: { seq: 3 } });
    await start();
    assert.equal((await db.collection("counters").findOne({ _id: "orderNumber" })).seq, await highest(), "behind → highest");
    await api.stop();
    await db.collection("counters").updateOne({ _id: "orderNumber" }, { $set: { seq: 5000 } });
    await start();
    assert.equal((await db.collection("counters").findOne({ _id: "orderNumber" })).seq, 5000, "ahead → unchanged");
    assert.doesNotMatch(api.log(), /Order counter set/);
    // while running, the counter falls behind (e.g. restored data): the admin route re-seeds and retries once
    const top = await highest();
    await db.collection("counters").updateOne({ _id: "orderNumber" }, { $set: { seq: 2 } });
    const r = await create(valid());
    assert.equal(r.status, 201, JSON.stringify(r.body)); assert.equal(r.body.orderNumber, `QF-${top + 1}`);
    T = await H.tokens(base); ADMIN = T["admin (login token)"]; CUST = T["customer token"];
  });

  it("B10 delivery date change: any status incl. delivered; history entry; conflict check; rules", async () => {
    const created = (await create(valid({ orderedAt: new Date(Date.now() - 5 * 86400_000).toISOString(), deliveryDate: addDays(today(), -5), status: "delivered" }))).body;
    let o = await get(created._id);
    const newDate = addDays(today(), -2);
    let r = await setDate(o, newDate);
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.deepEqual([r.body.deliveryDate, r.body.deliverySlot, r.body.status], [newDate, DAY(newDate), "delivered"]);
    assert.equal(r.body.createdBy.email, "admin@qf.test", "list row keeps its tag");
    const stored = await get(created._id);
    const h = stored.editHistory.at(-1);
    assert.equal(h.kind, "delivery"); assert.equal(h.before.deliveryDate, addDays(today(), -5)); assert.equal(h.after.deliveryDate, newDate); assert.equal(h.editedBy, "admin@qf.test");
    // stale version → 409, nothing changes
    r = await setDate(o, addDays(today(), 1));
    assert.equal(r.status, 409); assert.equal(r.body.code, "CONFLICT");
    assert.equal((await get(created._id)).deliveryDate, newDate);
    // same date again → no new history entry
    o = await get(created._id);
    r = await setDate(o, newDate); assert.equal(r.status, 200);
    assert.equal((await get(created._id)).editHistory.length, stored.editHistory.length);
    // before the order date, > 1 year, unknown field, missing version
    o = await get(created._id);
    assert.match((await setDate(o, addDays(today(), -6))).body.message, /before the order date/);
    assert.match((await setDate(o, addDays(today(), 400))).body.message, /1 year/);
    assert.match((await setDate(o, newDate, { status: "pending" })).body.message, /Unknown field "status"/);
    assert.equal((await H.call(base, "PATCH", `/api/orders/${created._id}/delivery`, { token: ADMIN, body: { deliveryDate: newDate } })).status, 400);
    assert.equal((await H.call(base, "PATCH", `/api/orders/${oid(0xdead)}/delivery`, { token: ADMIN, body: { deliveryDate: newDate, expectedUpdatedAt: new Date().toISOString() } })).status, 404);
  });

  it("B11 delivery date on old orders: a website order without a date (translated day) and a cancelled order", async () => {
    const _id = oid(0x9a01), createdAt = new Date(Date.now() - 10 * 86400_000);
    await db.collection("orders").insertOne({ _id, orderNumber: "QF-OLD1", guestName: "Old", guestPhone: "9000000077", items: [{ productId: H.IDS.product(2), name: "Test Product 2", slug: "test-product-2", quantity: 1, price: 102 }],
      subtotal: 102, deliveryCharge: 50, total: 152, deliveryAddress: "x", city: "Pune", deliverySlot: "Mercredi", status: "delivered", source: "website", createdAt, updatedAt: createdAt });
    const wed = nextWeekday(todayIn(TZ, createdAt), 3);
    let r = await setDate(await get(_id), wed);
    assert.equal(r.status, 200, JSON.stringify(r.body));
    const s = await get(_id);
    assert.deepEqual([s.deliverySlot, s.deliveryDay, s.deliveryDate], ["Wednesday", "wednesday", wed]);
    assert.deepEqual(s.editHistory[0].before, { deliverySlot: "Mercredi" });
    assert.ok(!s.orderedAt && !s.createdBy, "website order gets no admin fields");
    // its order date is its creation date: a date before that is refused
    assert.match((await setDate(s, addDays(todayIn(TZ, createdAt), -1))).body.message, /before the order date/);
    await db.collection("orders").updateOne({ _id }, { $set: { status: "cancelled" } });
    r = await setDate(await get(_id), addDays(wed, 3)); assert.equal(r.status, 200);
  });

  it("B12 security: the three admin routes refuse every non-admin token (401/403) and work for admins", async () => {
    const EXPECT = { "no token": 401, "garbage token": 401, "wrong secret": 401, "expired admin token": 401,
      "customer token": 403, "User with role admin": 403, "deleted admin (legacy)": 403, "deleted admin (new)": 403, "admin, role but unknown id": 403 };
    const target = (await create(valid())).body;
    const before = await db.collection("orders").countDocuments();
    for (const [kind, tok] of Object.entries(T)) {
      const o = await get(target._id);
      const res = [await create(valid({ customer: { mobile: "7000000999" } }), tok), await lookup("9000000001", tok), await setDate(o, addDays(today(), 2), {}, tok)].map(x => x.status);
      if (kind in EXPECT) assert.deepEqual(res, [EXPECT[kind], EXPECT[kind], EXPECT[kind]], kind);
      else assert.deepEqual(res, [201, 200, 200], kind);
    }
    const admins = Object.keys(T).filter(k => !(k in EXPECT)).length;
    assert.equal(await db.collection("orders").countDocuments(), before + admins, "refused requests created nothing");
  });
});
