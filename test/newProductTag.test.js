// NEW tag on products: newUntil set only by the server (admin routes), end of the India day 14 days on.
// Needs a LOCAL test MongoDB:  TEST_MONGO_URL=mongodb://127.0.0.1:27027 npm test
const { describe, it, before, after } = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const H = require("./helpers/apiHarness");
const { newUntilFrom, newTagActive, newUntilForSave, NEW_TAG_DAYS } = require("../dist/config/newTag");

const MONGO = process.env.TEST_MONGO_URL;
const DIST = path.join(__dirname, "..", "dist");

describe("NEW tag rule (pure)", () => {
  it("T1 end of the India day, 14 days on (all of that day counts)", () => {
    assert.equal(NEW_TAG_DAYS, 14);
    // Wed 09-12-2026 10:00 IST → until Wed 23-12-2026 23:59:59.999 IST
    assert.equal(newUntilFrom(new Date("2026-12-09T04:30:00Z")).toISOString(), "2026-12-23T18:29:59.999Z");
    // 00:10 IST on Thu 10-12 (still the 9th in UTC) → India day is the 10th → until Thu 24-12
    assert.equal(newUntilFrom(new Date("2026-12-09T18:40:00Z")).toISOString(), "2026-12-24T18:29:59.999Z");
    // 23:59 IST on Wed 09-12 → still the 9th
    assert.equal(newUntilFrom(new Date("2026-12-09T18:29:00Z")).toISOString(), "2026-12-23T18:29:59.999Z");
    // month / year change
    assert.equal(newUntilFrom(new Date("2026-12-25T06:00:00Z")).toISOString(), "2027-01-08T18:29:59.999Z");
  });
  it("T2 active until (and including) the last millisecond, then off; empty/bad → off", () => {
    const u = new Date("2026-12-23T18:29:59.999Z");
    assert.equal(newTagActive(u, new Date("2026-12-23T18:29:59.998Z")), true);
    assert.equal(newTagActive(u, u), true);
    assert.equal(newTagActive(u, new Date("2026-12-23T18:30:00.000Z")), false);
    assert.equal(newTagActive(null), false);
    assert.equal(newTagActive(undefined), false);
    assert.equal(newTagActive("not a date"), false);
  });
  it("T3 tickbox → value to save", () => {
    const now = new Date("2026-12-09T04:30:00Z"), on = newUntilFrom(now);
    const future = new Date("2026-12-15T18:29:59.999Z"), past = new Date("2026-12-01T18:29:59.999Z");
    assert.deepEqual(newUntilForSave(undefined, null, true, now), on); // create: default on
    assert.deepEqual(newUntilForSave(true, null, true, now), on);
    assert.equal(newUntilForSave(false, null, true, now), null);
    assert.equal(newUntilForSave(undefined, future, false, now), undefined); // update, not sent → unchanged
    assert.equal(newUntilForSave(true, future, false, now), undefined); // still on → keep its date
    assert.deepEqual(newUntilForSave(true, past, false, now), on); // expired → re-promote
    assert.deepEqual(newUntilForSave(true, null, false, now), on);
    assert.equal(newUntilForSave(false, future, false, now), null);
  });
});

describe("NEW tag routes (needs TEST_MONGO_URL)", { skip: !MONGO && "set TEST_MONGO_URL to a local test MongoDB" }, () => {
  let api, conn, db, base, T, ADMIN, CUST;
  const dbName = `qf_test_new_tag_${process.pid}`;
  const port = 4500 + (process.pid % 200);
  const P = k => String(H.IDS.product(k));
  const prod = k => db.collection("products").findOne({ _id: H.IDS.product(k) });
  const put = (k, body, token = ADMIN) => H.call(base, "PUT", `/api/products/${P(k)}`, { token, body });
  const create = (extra) => H.call(base, "POST", "/api/products", { token: ADMIN, body: {
    name: "Brand New", slug: `brand-new-${Date.now()}-${Math.random()}`, category: "vegetables", quantityLabel: "250g", unit: "gm", price: 80, stock: 5, ...extra } });
  // the server computes the date from its own clock: accept either side of an India midnight during the test
  const expectFresh = (got, t0, t1) => assert.ok([newUntilFrom(t0).getTime(), newUntilFrom(t1).getTime()].includes(new Date(got).getTime()), `newUntil ${got}`);

  before(async () => {
    conn = await H.seed(MONGO, dbName); db = conn.db;
    api = await H.startApi({ distDir: DIST, mongoUrl: MONGO, dbName, port });
    base = api.base;
    T = await H.tokens(base); ADMIN = T["admin (login token)"]; CUST = T["customer token"];
  });
  after(async () => { if (api) await api.stop(); if (conn) { await db.dropDatabase(); await conn.close(); } });

  it("R1 add product: NEW on by default (14 days, end of India day); stored as a date", async () => {
    const t0 = new Date(); const r = await create(); const t1 = new Date();
    assert.equal(r.status, 201);
    expectFresh(r.body.newUntil, t0, t1);
    const saved = await db.collection("products").findOne({ slug: r.body.slug });
    assert.ok(saved.newUntil instanceof Date);
  });

  it("R2 add product unticked → no newUntil; a newUntil sent by the browser is ignored", async () => {
    const r = await create({ showNewTag: false, newUntil: "2099-01-01T00:00:00Z" });
    assert.equal(r.status, 201);
    assert.equal("newUntil" in r.body, false);
    assert.equal("showNewTag" in r.body, false);
    const saved = await db.collection("products").findOne({ slug: r.body.slug });
    assert.equal("newUntil" in saved, false);
    assert.equal("showNewTag" in saved, false);
    const r2 = await create({ newUntil: "2099-01-01T00:00:00Z" });
    assert.notEqual(new Date(r2.body.newUntil).getUTCFullYear(), 2099);
  });

  it("R3 existing product: tick → 14 days from now; save again while on → same date; other edits keep it", async () => {
    assert.equal("newUntil" in await prod(0), false); // existing products start with no tag
    const t0 = new Date(); const r = await put(0, { showNewTag: true }); const t1 = new Date();
    assert.equal(r.status, 200);
    expectFresh(r.body.newUntil, t0, t1);
    // set a known date that is still on, then save ticked again → unchanged (no restart of the 14 days)
    const known = new Date(Date.now() + 3 * 86400_000);
    await db.collection("products").updateOne({ _id: H.IDS.product(0) }, { $set: { newUntil: known } });
    assert.equal((await put(0, { showNewTag: true, price: 150 })).status, 200);
    assert.equal((await prod(0)).newUntil.getTime(), known.getTime());
    // not sent (price edit, image-upload save) → unchanged; a browser newUntil is ignored
    await put(0, { price: 151, newUntil: "2099-01-01T00:00:00Z" });
    const p = await prod(0);
    assert.equal(p.newUntil.getTime(), known.getTime());
    assert.equal(p.price, 151);
  });

  it("R4 expired tag + tick → re-promoted from now", async () => {
    await db.collection("products").updateOne({ _id: H.IDS.product(1) }, { $set: { newUntil: new Date(Date.now() - 1000) } });
    const t0 = new Date(); const r = await put(1, { showNewTag: true }); const t1 = new Date();
    expectFresh(r.body.newUntil, t0, t1);
  });

  it("R5 untick → field removed at once", async () => {
    const r = await put(0, { showNewTag: false });
    assert.equal(r.status, 200);
    assert.equal(r.body.newUntil, undefined);
    assert.equal("newUntil" in await prod(0), false);
  });

  it("R6 non-admin cannot change newUntil (401/403), nothing changes", async () => {
    await put(2, { showNewTag: true });
    const beforeVal = (await prod(2)).newUntil.getTime();
    for (const [tok, code] of [[null, 401], ["not.a.jwt", 401], [CUST, 403], [T["User with role admin"], 403], [T["deleted admin (new)"], 403]]) {
      assert.equal((await put(2, { showNewTag: false }, tok)).status, code);
      assert.equal((await put(2, { newUntil: "2099-01-01T00:00:00Z" }, tok)).status, code);
      assert.equal((await H.call(base, "POST", "/api/products", { token: tok, body: { name: "x", slug: "x", category: "v", quantityLabel: "1", unit: "gm", price: 1, showNewTag: true } })).status, code);
    }
    assert.equal((await prod(2)).newUntil.getTime(), beforeVal);
    assert.equal(await db.collection("products").countDocuments({ slug: "x" }), 0);
  });

  it("R7 public list / by slug / wishlist return newUntil; untagged products have no such field", async () => {
    const list = (await H.call(base, "GET", "/api/products")).body;
    const tagged = list.find(p => p._id === P(2)), plain = list.find(p => p._id === P(3));
    assert.ok(tagged.newUntil);
    assert.equal("newUntil" in plain, false);
    assert.ok((await H.call(base, "GET", "/api/products/test-product-2")).body.newUntil);
    assert.equal((await H.call(base, "POST", `/api/users/wishlist/${P(2)}`, { token: CUST })).status < 300, true);
    await H.call(base, "POST", `/api/users/wishlist/${P(3)}`, { token: CUST });
    const wl = (await H.call(base, "GET", "/api/users/wishlist", { token: CUST })).body.wishlist;
    assert.equal(new Date(wl.find(p => p._id === P(2)).newUntil).getTime(), (await prod(2)).newUntil.getTime());
    assert.equal("newUntil" in wl.find(p => p._id === P(3)), false);
  });
});
