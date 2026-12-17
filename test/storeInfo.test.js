// Store Info (admin → Store Info → "Delivery & offers"): public GET, admin PUT with validation,
// the delivery rule on every new order (website, WhatsApp, admin Add Order), DELIVERY_CHANGED,
// old orders unchanged, and Edit Order "Waive delivery charge".
// Unit tests always run; API tests need a LOCAL test MongoDB:  TEST_MONGO_URL=mongodb://127.0.0.1:27027 npm test
const { describe, it, before, after } = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const mongoose = require("mongoose");
const H = require("./helpers/apiHarness");
const pricing = require("../dist/config/pricing");
const { checkStoreInfo, DEFAULT_STORE_INFO } = require("../dist/config/storeInfo");
const { todayIn } = require("../dist/config/delivery");

describe("store info: rule + validation (unit)", () => {
  it("U1 defaults 500 / 50 / 1500; computeTotals follows a given rule; waived → ₹0", () => {
    assert.deepEqual({ ...DEFAULT_STORE_INFO }, { freeDeliveryFrom: 500, deliveryCharge: 50, freeMicrogreensFrom: 1500 });
    const rule = { freeDeliveryFrom: 700, deliveryCharge: 80 };
    assert.deepEqual(pricing.computeTotals([{ price: 699, quantity: 1 }], rule), { subtotal: 699, deliveryCharge: 80, total: 779 });
    assert.deepEqual(pricing.computeTotals([{ price: 700, quantity: 1 }], rule), { subtotal: 700, deliveryCharge: 0, total: 700 });
    assert.deepEqual(pricing.computeTotals([{ price: 100, quantity: 1 }], rule, { waived: true }), { subtotal: 100, deliveryCharge: 0, total: 100 });
    assert.deepEqual(pricing.computeTotals([], rule), { subtotal: 0, deliveryCharge: 0, total: 0 });
    // free from ₹0 = always free; charge ₹0 = never charged
    assert.equal(pricing.computeTotals([{ price: 1, quantity: 1 }], { freeDeliveryFrom: 0, deliveryCharge: 50 }).deliveryCharge, 0);
    assert.equal(pricing.computeTotals([{ price: 1, quantity: 1 }], { freeDeliveryFrom: 500, deliveryCharge: 0 }).deliveryCharge, 0);
  });
  it("U2 validation: exactly three whole-rupee amounts from 0 to 100000", () => {
    const ok = { freeDeliveryFrom: 500, deliveryCharge: 50, freeMicrogreensFrom: 1500 };
    assert.equal(checkStoreInfo(ok).ok, true);
    assert.equal(checkStoreInfo({ freeDeliveryFrom: 0, deliveryCharge: 0, freeMicrogreensFrom: 0 }).ok, true);
    assert.equal(checkStoreInfo({ ...ok, freeDeliveryFrom: 100000 }).ok, true);
    for (const bad of [null, [], "x", {}, { ...ok, deliveryCharge: -1 }, { ...ok, deliveryCharge: 49.5 }, { ...ok, deliveryCharge: "50" },
      { ...ok, freeDeliveryFrom: 100001 }, { ...ok, freeMicrogreensFrom: null }, { ...ok, extra: 1 }, { freeDeliveryFrom: 500, deliveryCharge: 50 },
      { ...ok, deliveryCharge: NaN }, { ...ok, deliveryCharge: Infinity }, { ...ok, deliveryCharge: true }])
      assert.equal(checkStoreInfo(bad).ok, false, JSON.stringify(bad));
    const r = checkStoreInfo({ ...ok, deliveryCharge: 1.5 });
    assert.equal(r.field, "deliveryCharge"); assert.match(r.message, /Delivery charge: enter whole rupees/);
  });
});

const MONGO = process.env.TEST_MONGO_URL;
describe("store info API (needs TEST_MONGO_URL)", { skip: !MONGO && "set TEST_MONGO_URL to a local test MongoDB" }, () => {
  let api, conn, db, base, ADMIN, CUST, T;
  const dbName = `qf_test_store_info_${process.pid}`;
  const P = k => String(H.IDS.product(k));
  const oid = n => new mongoose.Types.ObjectId(n.toString(16).padStart(24, "0"));
  const get = id => db.collection("orders").findOne({ _id: new mongoose.Types.ObjectId(String(id)) });
  const info = () => H.call(base, "GET", "/api/store-info");
  const put = (body, token = ADMIN) => H.call(base, "PUT", "/api/admin/store-info", { token, body });
  const ruleOf = s => ({ freeDeliveryFrom: s.freeDeliveryFrom, deliveryCharge: s.deliveryCharge });
  const item = (k, price) => ({ productId: P(k), name: `Priced ${price}`, slug: "x", quantity: 1, price });
  // what a browser with `rule` sends
  const site = (items, rule, extra = {}) => { const t = pricing.computeTotals(items, rule); return { items, subtotal: t.subtotal, deliveryCharge: t.deliveryCharge, total: t.total, deliveryAddress: "1 Test Street", city: "Pune", deliverySlot: "Wednesday", guestName: "Guest S", guestEmail: "", guestPhone: "9876500011", ...extra }; };
  const wa = (items, rule, extra = {}) => { const t = pricing.computeTotals(items, rule); return { items, subtotal: t.subtotal, deliveryCharge: t.deliveryCharge, total: t.total, address: "6 WA Road", city: "Pune", deliverySlot: "Saturday", name: "WA S", phone: "9876500012", email: "", ...extra }; };
  const admin = items => H.call(base, "POST", "/api/orders/admin", { token: ADMIN, body: {
    customer: { name: "Phone S", mobile: "91234 00099", address: "7 Phone Lane", city: "Pune" },
    orderedAt: new Date(Date.now() - 60_000).toISOString(), deliveryDate: todayIn("Asia/Kolkata"), items: items.map(i => ({ productId: i.productId, quantity: 1 })) } });
  const edit = (o, items, extra = {}, token = ADMIN) =>
    H.call(base, "PATCH", `/api/orders/${o._id}/items`, { token, body: { items, expectedUpdatedAt: new Date(o.updatedAt).toISOString(), ...extra } });
  let seq = 0x9100;
  async function makeOrder(price, over = {}) {
    const items = [{ productId: H.IDS.product(70), name: "Price 300", slug: "price-300", quantity: 1, price }];
    const doc = { _id: oid(++seq), orderNumber: `QF-${seq}`, guestName: "Guest W", guestPhone: "9876500013", items, subtotal: price, deliveryCharge: 50, total: price + 50,
      deliveryAddress: "1 Test Street", city: "Pune", deliverySlot: "Wednesday", status: "pending", source: "website", createdAt: new Date(), updatedAt: new Date("2026-11-21T10:00:00Z"), ...over };
    for (const k of Object.keys(doc)) if (doc[k] === undefined) delete doc[k];
    await db.collection("orders").insertOne(doc);
    return doc;
  }

  before(async () => {
    conn = await H.seed(MONGO, dbName); db = conn.db;
    await db.collection("products").insertMany([[80, 499], [81, 500], [82, 501], [83, 699], [84, 700], [85, 600], [70, 300]].map(([k, price]) => ({
      _id: H.IDS.product(k), name: `Priced ${price}`, slug: `priced-${price}-${k}`, category: "vegetables", quantityLabel: "1", unit: "pc", price, isActive: true, stock: 5 })));
    api = await H.startApi({ distDir: path.join(__dirname, "..", "dist"), mongoUrl: MONGO, dbName, port: 5100 + (process.pid % 200) });
    base = api.base;
    T = await H.tokens(base);
    ADMIN = T["admin (login token)"]; CUST = T["customer token"];
    assert.ok(ADMIN && CUST);
  });
  after(async () => { if (api) await api.stop(); if (conn) { await db.dropDatabase(); await conn.close(); } });

  it("S1 nothing saved → public GET gives the defaults, only the three numbers, no-store", async () => {
    const r = await info();
    assert.equal(r.status, 200);
    assert.deepEqual(r.body, { freeDeliveryFrom: 500, deliveryCharge: 50, freeMicrogreensFrom: 1500 });
    const raw = await fetch(base + "/api/store-info");
    assert.equal(raw.headers.get("cache-control"), "no-store");
  });

  it("S2 PUT/GET admin route: admin only (every non-admin token refused, nothing saved)", async () => {
    for (const [kind, token] of Object.entries(T)) {
      if (kind.startsWith("admin (")) continue;
      const r = await put({ freeDeliveryFrom: 1, deliveryCharge: 1, freeMicrogreensFrom: 1 }, token);
      assert.ok([401, 403].includes(r.status), `${kind} → ${r.status}`);
      const g = await H.call(base, "GET", "/api/admin/store-info", { token });
      assert.ok([401, 403].includes(g.status), `GET ${kind} → ${g.status}`);
    }
    assert.equal(await db.collection("settings").countDocuments({ key: "storeInfo" }), 0);
    assert.deepEqual((await info()).body, { ...DEFAULT_STORE_INFO });
  });

  it("S3 PUT validation on the server: bad values → 400 naming the field, nothing saved", async () => {
    const ok = { freeDeliveryFrom: 500, deliveryCharge: 50, freeMicrogreensFrom: 1500 };
    for (const [body, field] of [[{ ...ok, deliveryCharge: -5 }, "deliveryCharge"], [{ ...ok, freeDeliveryFrom: 499.5 }, "freeDeliveryFrom"],
      [{ ...ok, freeMicrogreensFrom: "2000" }, "freeMicrogreensFrom"], [{ ...ok, hack: 1 }, "hack"], [{ freeDeliveryFrom: 500 }, "deliveryCharge"]]) {
      const r = await put(body);
      assert.equal(r.status, 400, JSON.stringify(body)); assert.equal(r.body.field, field);
    }
    assert.equal((await put([1, 2, 3])).status, 400);
    assert.equal(await db.collection("settings").countDocuments({ key: "storeInfo" }), 0);
  });

  it("S4 default rule: ₹499 → ₹50, ₹500 / ₹501 → free — website, WhatsApp popup, admin Add Order", async () => {
    const rule = pricing.DEFAULT_DELIVERY_RULE;
    for (const [k, price, del] of [[80, 499, 50], [81, 500, 0], [82, 501, 0]]) {
      const it_ = item(k, price);
      for (const [url, body] of [["/api/orders", site([it_], rule)], ["/api/whatsapp-order", wa([it_], rule)]]) {
        const r = await H.call(base, "POST", url, { body });
        assert.equal(r.status, 201, `${url} ${price} ${JSON.stringify(r.body)}`);
        const o = await get(r.body.orderId);
        assert.deepEqual([o.subtotal, o.deliveryCharge, o.total, o.deliveryWaived], [price, del, price + del, undefined]);
      }
      const a = await admin([it_]);
      assert.equal(a.status, 201, JSON.stringify(a.body));
      assert.deepEqual([a.body.subtotal, a.body.deliveryCharge, a.body.total], [price, del, price + del]);
    }
  });

  let oldOrder;
  it("S5 save 700 / ₹80 / 2000 → GET shows it at once; new orders use it; old orders unchanged", async () => {
    oldOrder = await makeOrder(300);
    const before = await db.collection("orders").find({}, { projection: { subtotal: 1, deliveryCharge: 1, total: 1 } }).toArray();
    const r = await put({ freeDeliveryFrom: 700, deliveryCharge: 80, freeMicrogreensFrom: 2000 });
    assert.equal(r.status, 200);
    assert.deepEqual(r.body, { freeDeliveryFrom: 700, deliveryCharge: 80, freeMicrogreensFrom: 2000 });
    assert.deepEqual((await info()).body, r.body);
    const s = await db.collection("settings").findOne({ key: "storeInfo" });
    assert.equal(s.updatedBy, "admin@qf.test"); assert.ok(s.updatedAt);
    const after = await db.collection("orders").find({}, { projection: { subtotal: 1, deliveryCharge: 1, total: 1 } }).toArray();
    assert.deepEqual(after, before, "no stored order recalculated");
    const rule = ruleOf(r.body);
    for (const [k, price, del] of [[83, 699, 80], [84, 700, 0]]) {
      const it_ = item(k, price);
      for (const [url, body] of [["/api/orders", site([it_], rule)], ["/api/whatsapp-order", wa([it_], rule)]]) {
        const o = await H.call(base, "POST", url, { body });
        assert.equal(o.status, 201, `${url} ${price}`);
        const s_ = await get(o.body.orderId);
        assert.deepEqual([s_.subtotal, s_.deliveryCharge, s_.total], [price, del, price + del]);
      }
      const a = await admin([it_]);
      assert.deepEqual([a.body.subtotal, a.body.deliveryCharge, a.body.total], [price, del, price + del]);
    }
  });

  it("S6 browser on the OLD rule, server total HIGHER → 409 DELIVERY_CHANGED with the current rule; nothing stored; resend OK", async () => {
    // browser still on 500/50: ₹600 looks free, server (700/80) charges ₹80
    for (const url of ["/api/orders", "/api/whatsapp-order"]) {
      const n = await db.collection("orders").countDocuments();
      const stale = url === "/api/orders" ? site([item(85, 600)], pricing.DEFAULT_DELIVERY_RULE) : wa([item(85, 600)], pricing.DEFAULT_DELIVERY_RULE);
      const r = await H.call(base, "POST", url, { body: stale });
      assert.equal(r.status, 409, url);
      assert.equal(r.body.code, "DELIVERY_CHANGED");
      assert.equal(r.body.message, "The delivery charge has changed. Please check your total.");
      assert.deepEqual(r.body.storeInfo, { freeDeliveryFrom: 700, deliveryCharge: 80, freeMicrogreensFrom: 2000 });
      assert.deepEqual([r.body.subtotal, r.body.deliveryCharge, r.body.total], [600, 80, 680]);
      assert.equal(await db.collection("orders").countDocuments(), n, "nothing stored");
      const fresh = url === "/api/orders" ? site([item(85, 600)], ruleOf(r.body.storeInfo)) : wa([item(85, 600)], ruleOf(r.body.storeInfo));
      const ok = await H.call(base, "POST", url, { body: fresh });
      assert.equal(ok.status, 201);
      assert.equal((await get(ok.body.orderId)).total, 680);
    }
  });

  it("S7 browser on another rule, server total LOWER or equal → accepted with the server's totals", async () => {
    await put({ freeDeliveryFrom: 500, deliveryCharge: 50, freeMicrogreensFrom: 1500 });
    // browser still on the old live rule 600/50 (deploy gap): ₹550 + ₹50 = ₹600 shown; server: free → ₹550
    const old = { freeDeliveryFrom: 600, deliveryCharge: 50 };
    for (const url of ["/api/orders", "/api/whatsapp-order"]) {
      const items = [{ productId: P(70), name: "Priced 300", slug: "x", quantity: 1, price: 300 }, { productId: P(2), name: "Test Product 2", slug: "x", quantity: 1, price: 102 }, { productId: P(3), name: "Test Product 3", slug: "x", quantity: 1, price: 103 }];
      const body = url === "/api/orders" ? site(items, old) : wa(items, old);
      assert.equal(body.total, 555); // 505 + 50 on the old rule
      const r = await H.call(base, "POST", url, { body });
      assert.equal(r.status, 201, JSON.stringify(r.body));
      const o = await get(r.body.orderId);
      assert.deepEqual([o.subtotal, o.deliveryCharge, o.total], [505, 0, 505]);
    }
    // a changed item price is still PRICES_CHANGED, never accepted
    const r = await H.call(base, "POST", "/api/orders", { body: site([item(70, 250)], old) });
    assert.equal(r.status, 409); assert.equal(r.body.code, "PRICES_CHANGED");
  });

  it("S8 waive: ticked → ₹0 and total = subtotal; kept when omitted; unticked → the order's own charge; audit; admin-only flag", async () => {
    const o = await makeOrder(300); // ₹300 + ₹50
    const items = [{ productId: P(70), quantity: 1, price: 300 }];
    let r = await edit(o, items, { deliveryWaived: true });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.deepEqual([r.body.subtotal, r.body.deliveryCharge, r.body.total, r.body.deliveryWaived], [300, 0, 300, true]);
    let s = await get(o._id);
    assert.equal(s.deliveryWaived, true);
    assert.deepEqual(s.editHistory.at(-1).before.deliveryWaived, undefined);
    assert.equal(s.editHistory.at(-1).after.deliveryWaived, true);
    // edit items without the field → stays waived
    r = await edit(s, [{ productId: P(70), quantity: 1, price: 310 }]);
    assert.deepEqual([r.body.subtotal, r.body.deliveryCharge, r.body.total, r.body.deliveryWaived], [310, 0, 310, true]);
    // admin list carries the flag; the customer's own responses never do
    const list = await H.call(base, "GET", "/api/orders", { token: ADMIN });
    assert.equal(list.body.find(x => x.orderNumber === o.orderNumber).deliveryWaived, true);
    assert.ok(list.body.filter(x => x.orderNumber !== o.orderNumber).every(x => x.deliveryWaived === undefined));
    // unwaive → the order's OWN rule (an older order with no stored rule: 600 / 50) → ₹50, though Store Info says ₹60
    await put({ freeDeliveryFrom: 500, deliveryCharge: 60, freeMicrogreensFrom: 1500 });
    s = await get(o._id);
    assert.deepEqual([s.ruleFreeDeliveryFrom, s.ruleDeliveryCharge], [undefined, undefined], "an edit never stores a rule");
    r = await edit(s, [{ productId: P(70), quantity: 1, price: 310 }], { deliveryWaived: false });
    assert.deepEqual([r.body.subtotal, r.body.deliveryCharge, r.body.total, r.body.deliveryWaived], [310, 50, 360, undefined]);
    s = await get(o._id);
    assert.ok(!("deliveryWaived" in s), "field removed, not stored as false");
    await put({ freeDeliveryFrom: 500, deliveryCharge: 50, freeMicrogreensFrom: 1500 });
  });

  it("S8b a delivery-date change keeps the waive and returns the flag (the admin panel must not lose it)", async () => {
    const o = await makeOrder(300);
    await edit(o, [{ productId: P(70), quantity: 1, price: 300 }], { deliveryWaived: true });
    const s = await get(o._id);
    const r = await H.call(base, "PATCH", `/api/orders/${o._id}/delivery`, { token: ADMIN, body: { deliveryDate: todayIn("Asia/Kolkata"), expectedUpdatedAt: new Date(s.updatedAt).toISOString() } });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.deepEqual([r.body.deliveryWaived, r.body.deliveryCharge, r.body.total], [true, 0, 300]);
    assert.equal((await get(o._id)).deliveryWaived, true);
  });

  it("S9 waive: bad value → 400; Delivered / Cancelled → 409; non-admin → refused; nothing changed", async () => {
    const o = await makeOrder(300);
    const items = [{ productId: P(70), quantity: 1, price: 300 }];
    for (const v of ["yes", 1, null]) assert.equal((await edit(o, items, { deliveryWaived: v })).status, 400, JSON.stringify(v));
    for (const status of ["delivered", "cancelled"]) {
      const d = await makeOrder(300, { status });
      const r = await edit(d, items, { deliveryWaived: true });
      assert.equal(r.status, 409); assert.equal(r.body.code, "NOT_EDITABLE");
      assert.equal((await get(d._id)).deliveryCharge, 50);
    }
    assert.ok([401, 403].includes((await edit(o, items, { deliveryWaived: true }, CUST)).status));
    const s = await get(o._id);
    assert.deepEqual([s.deliveryCharge, s.deliveryWaived, s.editHistory], [50, undefined, undefined]);
  });

  it("S10 waived order on a customer's My Orders: charge ₹0 shown, no waived flag", async () => {
    const o = await makeOrder(200, { user: H.IDS.cust1, guestName: undefined, guestPhone: undefined });
    await edit(o, [{ productId: P(70), quantity: 1, price: 200 }], { deliveryWaived: true });
    const my = await H.call(base, "GET", "/api/orders/my", { token: CUST });
    const mine = my.body.find(x => x.orderNumber === o.orderNumber);
    assert.ok(mine);
    assert.deepEqual([mine.deliveryCharge, mine.total, mine.deliveryWaived], [0, 200, undefined]);
  });

  it("S12 Edit Order uses the order's OWN stored rule: placed at 500/50, Store Info → 600/60: ₹550 free, ₹450 → ₹50 (not 60), waive/unwaive", async () => {
    const line = price => [{ productId: P(70), quantity: 1, price }];
    const totalsOf = b => [b.subtotal, b.deliveryCharge, b.total, b.deliveryWaived];
    await put({ freeDeliveryFrom: 500, deliveryCharge: 50, freeMicrogreensFrom: 1500 });
    const items = [item(70, 300), { productId: P(2), name: "Test Product 2", slug: "x", quantity: 1, price: 102 }, { productId: P(3), name: "Test Product 3", slug: "x", quantity: 1, price: 103 }];
    const placed = await H.call(base, "POST", "/api/orders", { body: site(items, { freeDeliveryFrom: 500, deliveryCharge: 50 }) });
    assert.equal(placed.status, 201, JSON.stringify(placed.body));
    assert.ok(!("ruleFreeDeliveryFrom" in placed.body) && !("ruleDeliveryCharge" in placed.body), "placement response has no rule");
    let o = await get(placed.body.orderId);
    assert.deepEqual([o.subtotal, o.deliveryCharge, o.ruleFreeDeliveryFrom, o.ruleDeliveryCharge], [505, 0, 500, 50]);
    await put({ freeDeliveryFrom: 600, deliveryCharge: 60, freeMicrogreensFrom: 1500 });
    // ₹550: free under its own 500 (the current 600 doesn't matter)
    let r = await edit(o, line(550));
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.deepEqual(totalsOf(r.body), [550, 0, 550, undefined]);
    // ₹450: below its own 500 → its own ₹50 (not the current ₹60)
    r = await edit(await get(o._id), line(450));
    assert.deepEqual(totalsOf(r.body), [450, 50, 500, undefined]);
    // waive → ₹0; unwaive → ₹50
    r = await edit(await get(o._id), line(450), { deliveryWaived: true });
    assert.deepEqual(totalsOf(r.body), [450, 0, 450, true]);
    r = await edit(await get(o._id), line(450), { deliveryWaived: false });
    assert.deepEqual(totalsOf(r.body), [450, 50, 500, undefined]);
    // the stored rule is never changed by edits
    o = await get(o._id);
    assert.deepEqual([o.ruleFreeDeliveryFrom, o.ruleDeliveryCharge], [500, 50]);
    // admin list carries the rule (for the edit preview); customers never see it
    const list = await H.call(base, "GET", "/api/orders", { token: ADMIN });
    const row = list.body.find(x => x.orderNumber === o.orderNumber);
    assert.deepEqual([row.ruleFreeDeliveryFrom, row.ruleDeliveryCharge], [500, 50]);
    await put({ freeDeliveryFrom: 500, deliveryCharge: 50, freeMicrogreensFrom: 1500 });
  });

  it("S13 orders placed before this change (no stored rule) use 600 / 50, whatever Store Info says", async () => {
    const line = price => [{ productId: P(70), quantity: 1, price }];
    const totalsOf = b => [b.subtotal, b.deliveryCharge, b.total, b.deliveryWaived];
    await put({ freeDeliveryFrom: 500, deliveryCharge: 70, freeMicrogreensFrom: 1500 });
    const o = await makeOrder(350); // ₹350 + ₹50, no stored rule
    let r = await edit(o, line(550));
    assert.deepEqual(totalsOf(r.body), [550, 50, 600, undefined], "₹550 < 600 → ₹50 (not free at the current 500, not ₹70)");
    r = await edit(await get(o._id), line(600));
    assert.deepEqual(totalsOf(r.body), [600, 0, 600, undefined]);
    r = await edit(await get(o._id), line(400));
    assert.deepEqual(totalsOf(r.body), [400, 50, 450, undefined]);
    const f = await makeOrder(650, { deliveryCharge: 0, total: 650 }); // was free, no stored rule
    r = await edit(f, line(300));
    assert.deepEqual(totalsOf(r.body), [300, 50, 350, undefined]);
    // pure rule (same as the admin preview)
    assert.deepEqual(pricing.orderDeliveryRule({}), { freeDeliveryFrom: 600, deliveryCharge: 50 });
    assert.deepEqual(pricing.orderDeliveryRule({ ruleFreeDeliveryFrom: 500, ruleDeliveryCharge: 50 }), { freeDeliveryFrom: 500, deliveryCharge: 50 });
    assert.deepEqual(pricing.orderDeliveryRule({ ruleFreeDeliveryFrom: 0, ruleDeliveryCharge: 0 }), { freeDeliveryFrom: 0, deliveryCharge: 0 });
    assert.deepEqual(pricing.orderDeliveryRule({ ruleFreeDeliveryFrom: 500 }), { freeDeliveryFrom: 600, deliveryCharge: 50 }, "half a rule → legacy");
    await put({ freeDeliveryFrom: 500, deliveryCharge: 50, freeMicrogreensFrom: 1500 });
  });

  it("S14 every new order stores the CURRENT rule (website, WhatsApp popup, admin Add Order, logged-in); edit uses it; never sent to customers", async () => {
    const line = price => [{ productId: P(70), quantity: 1, price }];
    const totalsOf = b => [b.subtotal, b.deliveryCharge, b.total];
    await put({ freeDeliveryFrom: 600, deliveryCharge: 60, freeMicrogreensFrom: 1500 });
    const rule = { freeDeliveryFrom: 600, deliveryCharge: 60 };
    const ids = [];
    for (const [url, body, token] of [["/api/orders", site([item(70, 300)], rule)], ["/api/whatsapp-order", wa([item(70, 300)], rule)], ["/api/orders", site([item(70, 300)], rule), CUST]]) {
      const r = await H.call(base, "POST", url, { body, token });
      assert.equal(r.status, 201, `${url} ${JSON.stringify(r.body)}`);
      ids.push(r.body.orderId);
    }
    const a = await admin([item(70, 300)]);
    assert.equal(a.status, 201, JSON.stringify(a.body));
    assert.deepEqual([a.body.ruleFreeDeliveryFrom, a.body.ruleDeliveryCharge], [600, 60], "admin response carries the rule");
    ids.push(a.body._id);
    await put({ freeDeliveryFrom: 500, deliveryCharge: 40, freeMicrogreensFrom: 1500 }); // changes after placing don't matter
    for (const id of ids) {
      const o = await get(id);
      assert.deepEqual([o.deliveryCharge, o.ruleFreeDeliveryFrom, o.ruleDeliveryCharge], [60, 600, 60], String(o.orderNumber));
      let r = await edit(o, line(550));
      assert.deepEqual(totalsOf(r.body), [550, 60, 610], `${o.orderNumber} ₹550 < own 600 → own ₹60`);
      r = await edit(await get(id), line(600));
      assert.deepEqual(totalsOf(r.body), [600, 0, 600]);
    }
    const mine = await H.call(base, "GET", "/api/orders/my", { token: CUST });
    assert.ok(mine.body.some(x => String(x._id) === String(ids[2])), "the logged-in order is on My Orders");
    assert.ok(mine.body.every(x => !("ruleFreeDeliveryFrom" in x) && !("ruleDeliveryCharge" in x)), "My Orders never has the rule");
    await put({ freeDeliveryFrom: 500, deliveryCharge: 50, freeMicrogreensFrom: 1500 });
  });

  it("S11 dashboard revenue / avg order value unchanged by a waive (revenue = subtotal)", async () => {
    const dash = async () => (await H.call(base, "GET", "/api/admin/dashboard?preset=last30", { token: ADMIN })).body.kpis;
    const o = await makeOrder(400, { createdAt: new Date() });
    const before = await dash();
    await edit(o, [{ productId: P(70), quantity: 1, price: 400 }], { deliveryWaived: true });
    const after = await dash();
    assert.equal(after.revenue.value, before.revenue.value);
    assert.equal(after.aov.value, before.aov.value);
    assert.equal(after.orders.value, before.orders.value);
  });
});
