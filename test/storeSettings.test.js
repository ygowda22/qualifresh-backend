// Store ordering switch: GET/PUT /api/store-settings and the 503 on customer orders while paused.
// Needs a LOCAL test MongoDB:  TEST_MONGO_URL=mongodb://127.0.0.1:27027 npm test
const { describe, it, before, after } = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const H = require("./helpers/apiHarness");
const { upcomingSlots, DEFAULT_DELIVERY_CONFIG: CFG, todayIn } = require("../dist/config/delivery");

const MONGO = process.env.TEST_MONGO_URL;
const DIST = path.join(__dirname, "..", "dist");
const PAUSED = "Ordering is paused right now. Please check back soon.";

describe("store ordering switch (needs TEST_MONGO_URL)", { skip: !MONGO && "set TEST_MONGO_URL to a local test MongoDB" }, () => {
  let api, conn, db, base, T, ADMIN, CUST;
  const dbName = `qf_test_store_settings_${process.pid}`;
  const port = 4700 + (process.pid % 200);
  const slot = () => upcomingSlots(CFG, new Date())[0];
  const P = k => String(H.IDS.product(k));
  const webOrder = (token) => H.call(base, "POST", "/api/orders", { token, body: {
    items: [{ productId: P(1), quantity: 1 }], deliveryAddress: "1 Test Street", city: "Pune",
    deliveryDay: slot().key, deliveryDate: slot().date, guestName: "Web Guest", guestEmail: "webguest@qf.test", guestPhone: "9000000099",
  } });
  const waOrder = (token) => H.call(base, "POST", "/api/whatsapp-order", { token, body: {
    items: [{ productId: P(1), quantity: 1 }], city: "Pune", deliveryDay: slot().key, deliveryDate: slot().date,
    name: "WA Guest", phone: "9000000098",
  } });
  const adminOrder = () => H.call(base, "POST", "/api/orders/admin", { token: ADMIN, body: {
    customer: { name: "Phone Buyer", mobile: "91234 00001", address: "7 Phone Lane", city: "Pune" },
    orderedAt: new Date(Date.now() - 60_000).toISOString(), deliveryDate: todayIn("Asia/Kolkata"), items: [{ productId: P(2), quantity: 1 }],
  } });
  const get = () => H.call(base, "GET", "/api/store-settings");
  const put = (body, token = ADMIN) => H.call(base, "PUT", "/api/store-settings", { token, body });
  const counts = async () => [await db.collection("orders").countDocuments(), (await db.collection("counters").findOne({ _id: "orderNumber" })).seq];

  before(async () => {
    conn = await H.seed(MONGO, dbName); db = conn.db;
    api = await H.startApi({ distDir: DIST, mongoUrl: MONGO, dbName, port });
    base = api.base;
    T = await H.tokens(base); ADMIN = T["admin (login token)"]; CUST = T["customer token"];
  });
  after(async () => { if (api) await api.stop(); if (conn) { await db.dropDatabase(); await conn.close(); } });

  it("S1 no setting stored → ON; GET is public, no-store, only { orderingEnabled }", async () => {
    assert.equal(await db.collection("settings").countDocuments(), 0);
    const r = await fetch(base + "/api/store-settings");
    assert.equal(r.status, 200);
    assert.equal(r.headers.get("cache-control"), "no-store");
    assert.deepEqual(await r.json(), { orderingEnabled: true });
  });

  it("S2 PUT refused without a token, with a customer token and other non-admin tokens; nothing stored", async () => {
    assert.equal((await put({ orderingEnabled: false }, null)).status, 401);
    assert.equal((await put({ orderingEnabled: false }, "not.a.jwt")).status, 401);
    assert.equal((await put({ orderingEnabled: false }, CUST)).status, 403);
    assert.equal((await put({ orderingEnabled: false }, T["User with role admin"])).status, 403);
    assert.equal((await put({ orderingEnabled: false }, T["deleted admin (new)"])).status, 403);
    assert.equal(await db.collection("settings").countDocuments(), 0);
    assert.deepEqual((await get()).body, { orderingEnabled: true });
  });

  it("S3 PUT accepts only { orderingEnabled: boolean }", async () => {
    for (const body of [{}, { orderingEnabled: "false" }, { orderingEnabled: 0 }, { orderingEnabled: null }, { orderingEnabled: false, extra: 1 }, [false]])
      assert.equal((await put(body)).status, 400, JSON.stringify(body));
    assert.equal(await db.collection("settings").countDocuments(), 0);
  });

  it("S4 ON: website and WhatsApp orders work as before", async () => {
    const w = await webOrder(); assert.equal(w.status, 201, JSON.stringify(w.body));
    const a = await waOrder(); assert.equal(a.status, 201, JSON.stringify(a.body));
  });

  it("S5 admin turns OFF → stored with who/when; GET shows OFF", async () => {
    const r = await put({ orderingEnabled: false });
    assert.equal(r.status, 200); assert.deepEqual(r.body, { orderingEnabled: false });
    const doc = await db.collection("settings").findOne({ key: "store" });
    assert.equal(doc.orderingEnabled, false); assert.equal(doc.updatedBy, "admin@qf.test"); assert.ok(doc.updatedAt instanceof Date);
    assert.deepEqual((await get()).body, { orderingEnabled: false });
  });

  it("S6 OFF: website + WhatsApp orders → 503 with the friendly message; nothing saved, counter unchanged (guest and logged in)", async () => {
    const before = await counts();
    for (const tok of [undefined, CUST]) {
      for (const r of [await webOrder(tok), await waOrder(tok)]) {
        assert.equal(r.status, 503); assert.equal(r.body.message, PAUSED); assert.equal(r.body.code, "ORDERING_PAUSED");
      }
    }
    // even an invalid body gets the pause message (checked first)
    const bad = await H.call(base, "POST", "/api/orders", { body: {} });
    assert.equal(bad.status, 503);
    assert.deepEqual(await counts(), before);
  });

  it("S7 OFF: admin + Add Order still works; other routes unaffected", async () => {
    const r = await adminOrder(); assert.equal(r.status, 201, JSON.stringify(r.body));
    assert.equal((await H.call(base, "GET", "/api/products")).status, 200);
    assert.equal((await H.call(base, "GET", "/api/delivery-slots")).status, 200);
    assert.equal((await H.call(base, "GET", "/api/orders/my", { token: CUST })).status, 200);
  });

  it("S8 OFF: a customer's saved cart can still be saved and read (cart kept)", async () => {
    const w = await H.call(base, "PUT", "/api/users/cart", { token: CUST, body: { cart: { [P(3)]: 2 } } });
    assert.equal(w.status, 200, JSON.stringify(w.body));
    const r = await H.call(base, "GET", "/api/users/cart", { token: CUST });
    assert.deepEqual(r.body.cart, { [P(3)]: 2 });
  });

  it("S9 back ON → orders accepted again; one settings document only", async () => {
    assert.deepEqual((await put({ orderingEnabled: true })).body, { orderingEnabled: true });
    assert.equal((await webOrder()).status, 201);
    assert.equal((await waOrder(CUST)).status, 201);
    assert.equal(await db.collection("settings").countDocuments(), 1);
  });
});
