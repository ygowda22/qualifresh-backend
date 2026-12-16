// Customer reviews, Phase 1: rules (pure) + routes against a LOCAL test MongoDB.
// Needs:  TEST_MONGO_URL=mongodb://127.0.0.1:27027 npm test
const { describe, it, before, after } = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const mongoose = require("mongoose");
const H = require("./helpers/apiHarness");
const R = require("../dist/services/reviews");
const { makeLimiter } = require("../dist/utils/rateLimit");

const MONGO = process.env.TEST_MONGO_URL;
const DIST = path.join(__dirname, "..", "dist");

const shift = (iso, n) => { const d = new Date(`${iso}T00:00:00Z`); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };

describe("Review rules (pure)", () => {
  it("U1 device token: 43 url-safe chars, only the hash is stored, expiry 30 days, constant-time match", () => {
    const now = new Date("2026-12-09T05:00:00Z");
    const { token, fields } = R.newReviewToken(now);
    assert.match(token, /^[A-Za-z0-9_-]{43}$/);
    assert.equal(fields.reviewTokenHash.length, 64);
    assert.notEqual(fields.reviewTokenHash, token);
    assert.equal(fields.reviewTokenExp.getTime() - now.getTime(), 30 * 86400_000);
    assert.equal(R.tokenMatches(token, fields.reviewTokenHash, fields.reviewTokenExp, now), true);
    assert.equal(R.tokenMatches(R.newReviewToken().token, fields.reviewTokenHash, fields.reviewTokenExp, now), false); // another token
    assert.equal(R.tokenMatches(token, fields.reviewTokenHash, fields.reviewTokenExp, new Date(fields.reviewTokenExp.getTime() + 1)), false); // expired
    assert.equal(R.tokenMatches(token, undefined, fields.reviewTokenExp, now), false); // order without a token (account/admin order)
    assert.equal(R.tokenMatches("short", fields.reviewTokenHash, fields.reviewTokenExp, now), false);
    assert.notEqual(R.newReviewToken().token, R.newReviewToken().token);
  });

  it("U2 5-day window (India days): Delivered + date ≤ 5 days ago; not 6; not cancelled/pending/no date", () => {
    const today = "2026-12-09";
    for (const d of [0, 1, 5]) assert.equal(R.inPromptWindow({ status: "delivered", deliveryDate: shift(today, -d) }, today), true, `${d} days`);
    assert.equal(R.inPromptWindow({ status: "delivered", deliveryDate: shift(today, -6) }, today), false);
    assert.equal(R.inPromptWindow({ status: "delivered", deliveryDate: shift(today, 2) }, today), true); // marked Delivered early
    for (const s of ["pending", "confirmed", "out_for_delivery", "cancelled"]) assert.equal(R.inPromptWindow({ status: s, deliveryDate: today }, today), false, s);
    assert.equal(R.inPromptWindow({ status: "delivered" }, today), false);
    assert.equal(R.windowStart(today), "2026-12-04");
    // India midnight = 18:30 UTC: 18:29 UTC is 23:59 IST on the 8th, 18:31 UTC is already the 9th
    assert.equal(R.indiaToday(new Date("2026-12-08T18:29:00Z")), "2026-12-08");
    assert.equal(R.indiaToday(new Date("2026-12-08T18:31:00Z")), "2026-12-09");
  });

  it("U3 latest only: latest delivery date, then the newest order", () => {
    const a = { n: "a", deliveryDate: "2026-12-05", createdAt: "2026-12-01T00:00:00Z" };
    const b = { n: "b", deliveryDate: "2026-12-09", createdAt: "2026-12-02T00:00:00Z" };
    const c = { n: "c", deliveryDate: "2026-12-09", createdAt: "2026-12-03T00:00:00Z" };
    assert.equal(R.pickLatest([a, b, c]).n, "c");
    assert.equal(R.pickLatest([a]).n, "a");
    assert.equal(R.pickLatest([]), null);
  });

  it("U4 text: plain text only, ≤ 500, links and HTML refused, ordinary text kept", () => {
    const ok = t => R.checkReviewText(t);
    assert.deepEqual(ok("  Very fresh bok choy!\r\nWill order again.  "), { ok: true, value: "Very fresh bok choy!\nWill order again." });
    assert.deepEqual(ok(undefined), { ok: true, value: "" });
    assert.equal(ok("x".repeat(500)).ok, true);
    assert.equal(ok("x".repeat(501)).ok, false);
    assert.equal(ok("가".repeat(500)).ok, true); // counted as characters, not bytes
    for (const bad of ["see http://x.y", "https://evil.example", "visit www.shop", "cheap at spam.com today", "go to bit.ly/x", "qualifresh.in rocks",
      "<b>hi</b>", "a < b", "<script>alert(1)</script>", "javascript://x"]) assert.equal(ok(bad).ok, false, bad);
    for (const good of ["It was good.In fact great", "Great quality.Comes fresh", "5/5, 100% fresh", "Loved it :) e.g. basil", "Tasty! Mr. Rao said so"])
      assert.equal(ok(good).ok, true, good);
    assert.equal(ok("hi\u0000​there").value, "hithere");
    assert.equal(ok(42).ok, false);
  });

  it("U5 display name: first name (Latin capitalised) + normalised city", () => {
    assert.equal(R.firstNameOf("priya sharma"), "Priya");
    assert.equal(R.firstNameOf("  émile  zola"), "Émile");
    assert.equal(R.firstNameOf("김유신"), "김유신");
    assert.equal(R.firstNameOf(""), "");
    assert.equal(R.cityDisplay("pune 411001"), "Pune");
    assert.equal(R.cityDisplay("Powai, Mumbai"), "Mumbai");
    assert.equal(R.cityDisplay("  nashik  "), "Nashik");
    assert.equal(R.cityDisplay("navi  mumbai"), "Mumbai");
    assert.equal(R.cityDisplay("NEW DELHI, 110001"), "New Delhi");
    assert.equal(R.cityDisplay(""), "");
  });

  it("U6 private feedback WhatsApp: the agreed text + signature, api.whatsapp.com/send, UTF-8 encoded", () => {
    const t = R.feedbackText("Priya", "2026-12-09", "Rohit");
    assert.equal(t, "Hi Priya, this is Rohit from QualiFresh. Thank you for rating your order of Wed, 9 Dec. We're sorry it wasn't perfect. Could you tell us what went wrong so we can make it right?");
    assert.equal(R.feedbackText("", undefined, " ").startsWith("Hi there, this is Rohit from QualiFresh. Thank you for rating your order. "), true);
    const u = R.whatsappUrl("9000000001", "Hi 김 👋");
    assert.ok(u.startsWith("https://api.whatsapp.com/send?phone=919000000001&text="));
    assert.ok(u.includes("%F0%9F%91%8B") && !u.includes("wa.me"));
    assert.equal(decodeURIComponent(u.split("text=")[1]), "Hi 김 👋");
  });

  it("U7 rate limiter: max per window, then refused; window slides", () => {
    const hit = makeLimiter(3, 1000);
    assert.deepEqual([hit("a", 0), hit("a", 1), hit("a", 2), hit("a", 3)], [true, true, true, false]);
    assert.equal(hit("b", 3), true);
    assert.equal(hit("a", 1001), true);
  });
});

describe("Review routes (needs TEST_MONGO_URL)", { skip: !MONGO && "set TEST_MONGO_URL to a local test MongoDB" }, () => {
  let api, conn, db, base, T, ADMIN, CUST, CUST2;
  const dbName = `qf_test_reviews_${process.pid}`;
  const port = 4700 + (process.pid % 200);
  let ipN = 0;
  const freshIp = () => `10.9.${Math.floor(++ipN / 250)}.${ipN % 250}`;
  // like H.call, plus an X-Forwarded-For per call (each test gets its own "visitor" for the rate limits)
  async function call(method, url, { token, body, ip = freshIp() } = {}) {
    const headers = { "X-Forwarded-For": ip };
    if (token) headers.Authorization = `Bearer ${token}`;
    if (body !== undefined) headers["Content-Type"] = "application/json";
    const r = await fetch(base + url, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
    const text = await r.text(); let json; try { json = JSON.parse(text); } catch { json = text; }
    return { status: r.status, body: json };
  }
  const today = () => R.indiaToday();
  let seq = 900;
  /** A fake order straight into the test DB. guest: { token } returned; account: user id. */
  async function addOrder({ status = "delivered", daysAgo = 1, user, noDate, tokenExp, items = 4, city = "pune 411001", name = "priya test" } = {}) {
    const n = ++seq, _id = new mongoose.Types.ObjectId();
    const t = R.newReviewToken();
    if (tokenExp) t.fields.reviewTokenExp = tokenExp;
    await db.collection("orders").insertOne({
      _id, orderNumber: `QF-${n}`, ...(user ? { user } : { guestName: name, guestPhone: `90000009${String(n).slice(-2)}`, ...t.fields }),
      items: Array.from({ length: items }, (_, k) => ({ productId: H.IDS.product(k), name: `Veg ${k}`, slug: `veg-${k}`, quantity: 1, price: 50 })),
      subtotal: 50 * items, deliveryCharge: 0, total: 50 * items, deliveryAddress: "1 Fake Lane", city, deliverySlot: "Wednesday",
      ...(noDate ? {} : { deliveryDate: shift(today(), -daysAgo) }), status, source: "website", createdAt: new Date(Date.now() - n * 1000), updatedAt: new Date(),
    });
    return { _id, orderNumber: `QF-${n}`, token: user ? undefined : t.token, ref: user ? { orderId: String(_id) } : { orderNumber: `QF-${n}`, token: t.token } };
  }
  const prompt = (orders, token) => call("POST", "/api/reviews/prompt", { token, body: { orders: orders.map(o => ({ orderNumber: o.orderNumber, token: o.token })) } });
  const setAsk = v => call("PUT", "/api/admin/reviews/settings", { token: ADMIN, body: { askForReviews: v } });
  const review = id => db.collection("reviews").findOne({ order: id });

  before(async () => {
    conn = await H.seed(MONGO, dbName); db = conn.db;
    api = await H.startApi({ distDir: DIST, mongoUrl: MONGO, dbName, port });
    base = api.base;
    T = await H.tokens(base); ADMIN = T["admin (login token)"]; CUST = T["customer token"];
    CUST2 = (await H.call(base, "POST", "/api/users/login", { body: { email: "cust2@qf.test", password: "Test-Pass-1" } })).body.token;
  });
  after(async () => { if (api) await api.stop(); if (conn) { await db.dropDatabase(); await conn.close(); } });

  it("R1 guest website + WhatsApp orders get a review token (hash stored, hidden); logged-in orders don't", async () => {
    const item = { productId: String(H.IDS.product(3)), name: "Test Product 3", slug: "test-product-3", quantity: 2, price: 103 };
    const g = await call("POST", "/api/orders", { body: { items: [item], subtotal: 206, deliveryCharge: 50, total: 256, deliveryAddress: "5 Guest Lane", city: "Pune", deliverySlot: "Wednesday", guestName: "Guest New", guestPhone: "9000000111" } });
    assert.equal(g.status, 201);
    assert.match(g.body.reviewToken, /^[A-Za-z0-9_-]{43}$/);
    assert.deepEqual(Object.keys(g.body).sort(), ["orderId", "orderNumber", "reviewToken", "success"]);
    const saved = await db.collection("orders").findOne({ orderNumber: g.body.orderNumber });
    assert.equal(saved.reviewTokenHash, R.hashToken(g.body.reviewToken));
    assert.ok(!JSON.stringify(saved).includes(g.body.reviewToken)); // the token itself is never stored
    const w = await call("POST", "/api/whatsapp-order", { body: { items: [item], subtotal: 206, deliveryCharge: 50, total: 256, city: "Pune", deliverySlot: "Wednesday", name: "WA Guest", phone: "9000000112" } });
    assert.equal(w.status, 201);
    assert.match(w.body.reviewToken, /^[A-Za-z0-9_-]{43}$/);
    const li = await call("POST", "/api/orders", { token: CUST, body: { items: [item], subtotal: 206, deliveryCharge: 50, total: 256, deliveryAddress: "1 Test Street", city: "Pune", deliverySlot: "Wednesday" } });
    assert.equal(li.status, 201);
    assert.equal("reviewToken" in li.body, false);
    assert.equal("reviewTokenHash" in await db.collection("orders").findOne({ orderNumber: li.body.orderNumber }), false);
    const liw = await call("POST", "/api/whatsapp-order", { token: CUST, body: { items: [item], subtotal: 206, deliveryCharge: 50, total: 256, city: "Pune", deliverySlot: "Wednesday", name: "x", phone: "9000000113" } });
    assert.equal("reviewToken" in liw.body, false);
    // hidden from every order response
    const adminList = await call("GET", "/api/orders", { token: ADMIN });
    assert.ok(!JSON.stringify(adminList.body).includes("reviewToken"));
    assert.ok(!JSON.stringify((await call("GET", "/api/orders/my", { token: CUST })).body).includes("reviewToken"));
  });

  it("R2 switch: missing = OFF → no sheet; admin turns it on; only admins may", async () => {
    const o = await addOrder();
    assert.deepEqual((await prompt([o])).body, { prompt: null });
    assert.equal(await review(o._id), null); // nothing marked while off
    assert.deepEqual((await call("GET", "/api/admin/reviews/settings", { token: ADMIN })).body, { askForReviews: false });
    for (const [tok, code] of [[null, 401], [CUST, 403], [T["User with role admin"], 403]]) {
      assert.equal((await call("PUT", "/api/admin/reviews/settings", { token: tok, body: { askForReviews: true } })).status, code);
    }
    assert.equal((await call("PUT", "/api/admin/reviews/settings", { token: ADMIN, body: { askForReviews: "yes" } })).status, 400);
    assert.deepEqual((await setAsk(true)).body, { askForReviews: true });
    const p = await prompt([o]);
    assert.equal(p.body.prompt.orderNumber, o.orderNumber);
    await setAsk(false);
    assert.deepEqual((await prompt([await addOrder()])).body, { prompt: null });
    await setAsk(true);
  });

  it("R3 device prompt: shows date + first 3 items (+N more), no personal data; asked once only", async () => {
    const o = await addOrder({ daysAgo: 2, items: 5 });
    const p = await prompt([o]);
    assert.deepEqual(Object.keys(p.body.prompt).sort(), ["dayText", "deliveryDate", "items", "more", "orderNumber", "via"]);
    assert.deepEqual(p.body.prompt.items, ["Veg 0", "Veg 1", "Veg 2"]);
    assert.equal(p.body.prompt.more, 2);
    assert.equal(p.body.prompt.via, "device");
    assert.equal(p.body.prompt.deliveryDate, shift(today(), -2));
    assert.ok(!/priya|9000000|Fake Lane/i.test(JSON.stringify(p.body)));
    assert.ok((await review(o._id)).promptedAt);
    assert.deepEqual((await prompt([o])).body, { prompt: null }); // asked once: never again (reload)
  });

  it("R4 not asked: not delivered, cancelled, 6+ days, no date, wrong or expired token, another device's order", async () => {
    const cases = [
      await addOrder({ status: "out_for_delivery" }), await addOrder({ status: "cancelled" }), await addOrder({ status: "pending" }),
      await addOrder({ daysAgo: 6 }), await addOrder({ noDate: true }), await addOrder({ tokenExp: new Date(Date.now() - 1000) }),
    ];
    for (const o of cases) assert.deepEqual((await prompt([o])).body, { prompt: null }, o.orderNumber);
    const o = await addOrder();
    assert.deepEqual((await prompt([{ orderNumber: o.orderNumber, token: R.newReviewToken().token }])).body, { prompt: null }); // guessed number, wrong token
    assert.deepEqual((await prompt([{ orderNumber: o.orderNumber, token: cases[0].token }])).body, { prompt: null });             // another order's token
    assert.equal(await review(o._id), null);
    // 5 days → still asked
    assert.ok((await prompt([await addOrder({ daysAgo: 5 })])).body.prompt);
    // the order that was out for delivery is asked once Delivered
    await db.collection("orders").updateOne({ _id: cases[0]._id }, { $set: { status: "delivered" } });
    assert.equal((await prompt([cases[0]])).body.prompt.orderNumber, cases[0].orderNumber);
  });

  it("R5 several qualify → only the latest is asked; the others are not marked", async () => {
    const old = await addOrder({ daysAgo: 4 }), mid = await addOrder({ daysAgo: 1 }), cancelled = await addOrder({ daysAgo: 0, status: "cancelled" });
    const p = await prompt([old, mid, cancelled]);
    assert.equal(p.body.prompt.orderNumber, mid.orderNumber);
    assert.equal(await review(old._id), null);
    // next visit: the older one is NEVER asked automatically (a newer order was already asked)
    assert.deepEqual((await prompt([old, mid, cancelled])).body, { prompt: null });
    assert.equal(await review(old._id), null);
    // a NEW delivery later is asked again (it is now the latest)
    const newer = await addOrder({ daysAgo: 0 });
    assert.equal((await prompt([old, mid, newer])).body.prompt.orderNumber, newer.orderNumber);
    // the older order can still be rated from My Orders / by its token
    assert.equal((await call("POST", "/api/reviews/rate", { body: { ref: old.ref, rating: 4 } })).status, 200);
  });

  it("R6 account: own delivered orders by login; never another account's; guest orders NOT matched by mobile", async () => {
    // cust1's phone (seed) is 9876543210; a guest order with that phone must not be offered to cust1
    const guestSamePhone = await addOrder();
    await db.collection("orders").updateOne({ _id: guestSamePhone._id }, { $set: { guestPhone: "9876543210" } });
    const mine = await addOrder({ user: H.IDS.cust1, daysAgo: 3 });
    const p = await prompt([], CUST);
    assert.equal(p.body.prompt.orderNumber, mine.orderNumber);
    assert.equal(p.body.prompt.via, "account");
    assert.equal(p.body.prompt.orderId, String(mine._id));
    assert.deepEqual((await prompt([], CUST)).body, { prompt: null });
    assert.deepEqual((await prompt([], CUST2)).body, { prompt: null });
    // cust2 cannot rate/skip/comment cust1's order, nor can a guest without login
    for (const tok of [CUST2, null, T["admin (login token)"]]) {
      assert.equal((await call("POST", "/api/reviews/rate", { token: tok, body: { ref: { orderId: String(mine._id) }, rating: 5 } })).status, 404);
      assert.equal((await call("POST", "/api/reviews/skip", { token: tok, body: { ref: { orderId: String(mine._id) } } })).status, 404);
    }
    assert.equal((await review(mine._id)).rating, undefined);
  });

  it("R7 skip → never asked again; rating later from My Orders still possible", async () => {
    const o = await addOrder({ user: H.IDS.cust2, daysAgo: 1 });
    assert.equal((await prompt([], CUST2)).body.prompt.orderNumber, o.orderNumber);
    assert.equal((await call("POST", "/api/reviews/skip", { token: CUST2, body: { ref: o.ref } })).status, 200);
    assert.ok((await review(o._id)).skippedAt);
    assert.deepEqual((await prompt([], CUST2)).body, { prompt: null });
    assert.equal((await call("POST", "/api/reviews/rate", { token: CUST2, body: { ref: o.ref, rating: 4, via: "my-orders" } })).status, 200);
    const my = await call("GET", "/api/reviews/my", { token: CUST2 });
    assert.ok(my.body.ratings.some(r => r.orderId === String(o._id) && r.rating === 4));
    assert.equal((await call("GET", "/api/reviews/my")).status, 401);
    // cust1 doesn't see cust2's ratings
    assert.ok(!(await call("GET", "/api/reviews/my", { token: CUST })).body.ratings.some(r => r.orderId === String(o._id)));
  });

  it("R8 star only: saved at once; changeable until Send/close (or 30 min), then final; bad ratings refused; only Delivered", async () => {
    const o = await addOrder();
    for (const bad of [0, 6, 2.5, "5", null]) assert.equal((await call("POST", "/api/reviews/rate", { body: { ref: o.ref, rating: bad } })).status, 400, String(bad));
    const r = await call("POST", "/api/reviews/rate", { body: { ref: o.ref, rating: 5 } });
    assert.deepEqual(r.body, { ok: true, rating: 5, kind: "public" });
    const rv = await review(o._id);
    assert.equal(rv.rating, 5); assert.equal(rv.displayName, "Priya"); assert.equal(rv.city, "Pune"); assert.equal(rv.status, undefined);
    // change before close: 5 → 2 (private, open for follow-up) → 3 → 4 (public again, no follow-up flag)
    assert.deepEqual((await call("POST", "/api/reviews/rate", { body: { ref: o.ref, rating: 2 } })).body, { ok: true, rating: 2, kind: "private", changed: true });
    let c = await review(o._id); assert.equal(c.kind, "private"); assert.equal(c.followedUp, false);
    assert.equal((await call("POST", "/api/reviews/rate", { body: { ref: o.ref, rating: 3 } })).status, 200);
    assert.equal((await call("POST", "/api/reviews/rate", { body: { ref: o.ref, rating: 4 } })).status, 200);
    c = await review(o._id); assert.equal(c.rating, 4); assert.equal(c.kind, "public"); assert.equal("followedUp" in c, false);
    assert.equal(await db.collection("reviews").countDocuments({ order: o._id }), 1);
    // closed (✕ / Escape / Close) → final
    assert.equal((await call("POST", "/api/reviews/done", { body: { ref: o.ref } })).status, 200);
    assert.ok((await review(o._id)).finalAt);
    assert.equal((await call("POST", "/api/reviews/rate", { body: { ref: o.ref, rating: 1 } })).status, 409);
    assert.equal((await review(o._id)).rating, 4);
    // Send → final
    const s = await addOrder();
    await call("POST", "/api/reviews/rate", { body: { ref: s.ref, rating: 2 } });
    assert.equal((await call("POST", "/api/reviews/comment", { body: { ref: s.ref, text: "late" } })).status, 200);
    assert.equal((await call("POST", "/api/reviews/rate", { body: { ref: s.ref, rating: 5 } })).status, 409);
    assert.equal((await review(s._id)).rating, 2);
    // more than 30 minutes after the first tap → final even without Send/close
    const t = await addOrder();
    await call("POST", "/api/reviews/rate", { body: { ref: t.ref, rating: 5 } });
    await db.collection("reviews").updateOne({ order: t._id }, { $set: { ratedAt: new Date(Date.now() - (R.RATING_CHANGE_MINUTES * 60_000 + 1000)) } });
    assert.equal((await call("POST", "/api/reviews/rate", { body: { ref: t.ref, rating: 1 } })).status, 409);
    // done before any rating changes nothing
    const n = await addOrder();
    assert.equal((await call("POST", "/api/reviews/done", { body: { ref: n.ref } })).status, 200);
    assert.equal(await review(n._id), null);
    const notYet = await addOrder({ status: "confirmed" });
    assert.equal((await call("POST", "/api/reviews/rate", { body: { ref: notYet.ref, rating: 5 } })).status, 409);
    const expired = await addOrder({ tokenExp: new Date(Date.now() - 1) });
    assert.equal((await call("POST", "/api/reviews/rate", { body: { ref: expired.ref, rating: 5 } })).status, 404);
    // final even where the unique index on `order` is missing (a DB that hasn't built it yet)
    await db.collection("reviews").dropIndex("order_1");
    try {
      const o2 = await addOrder();
      assert.equal((await call("POST", "/api/reviews/rate", { body: { ref: o2.ref, rating: 5 } })).status, 200);
      await call("POST", "/api/reviews/done", { body: { ref: o2.ref } });
      assert.equal((await call("POST", "/api/reviews/rate", { body: { ref: o2.ref, rating: 2 } })).status, 409);
      assert.equal(await db.collection("reviews").countDocuments({ order: o2._id }), 1);
      assert.equal((await review(o2._id)).rating, 5);
    } finally { await db.collection("reviews").createIndex({ order: 1 }, { unique: true }); }
  });

  it("R9 4–5★ text + consent → To approve (badge); links/HTML/long text refused; sent once", async () => {
    const before = (await call("GET", "/api/admin/reviews/count", { token: ADMIN })).body.badge;
    const o = await addOrder();
    assert.equal((await call("POST", "/api/reviews/comment", { body: { ref: o.ref, text: "nice" } })).status, 409); // stars first
    await call("POST", "/api/reviews/rate", { body: { ref: o.ref, rating: 4 } });
    for (const bad of ["buy at http://x.io", "<b>bold</b>", "y".repeat(501)])
      assert.equal((await call("POST", "/api/reviews/comment", { body: { ref: o.ref, text: bad, consent: true } })).status, 400);
    const ok = await call("POST", "/api/reviews/comment", { body: { ref: o.ref, text: "  So fresh! The basil lasted a week.  ", consent: true } });
    assert.deepEqual(ok.body, { ok: true });
    const rv = await review(o._id);
    assert.equal(rv.text, "So fresh! The basil lasted a week."); assert.equal(rv.consent, true); assert.equal(rv.status, "pending");
    assert.equal((await call("POST", "/api/reviews/comment", { body: { ref: o.ref, text: "again", consent: true } })).status, 409);
    assert.equal((await call("GET", "/api/admin/reviews/count", { token: ADMIN })).body.badge, before + 1);
    const list = (await call("GET", "/api/admin/reviews", { token: ADMIN })).body;
    const row = list.toApprove.find(x => x.orderNumber === o.orderNumber);
    assert.equal(row.displayName, "Priya"); assert.equal(row.city, "Pune"); assert.equal(row.rating, 4);
    assert.equal(row.deliveryDate, shift(today(), -1));
    assert.equal(row.nameEnglish, ""); // Latin name: nothing extra
    // Korean guest name → English first name for admin
    const k = await addOrder({ name: "김유신" });
    await db.collection("orders").updateOne({ _id: k._id }, { $set: { nameEnglish: "Kim Yu-sin" } });
    await call("POST", "/api/reviews/rate", { body: { ref: k.ref, rating: 5 } });
    await call("POST", "/api/reviews/comment", { body: { ref: k.ref, text: "맛있어요", consent: true } });
    const krow = (await call("GET", "/api/admin/reviews", { token: ADMIN })).body.toApprove.find(x => x.orderNumber === k.orderNumber);
    assert.equal(krow.displayName, "김유신"); assert.equal(krow.nameEnglish, "Kim");
  });

  it("R10 1–3★ → private only (never public, consent ignored); WhatsApp link; Mark followed up", async () => {
    const o = await addOrder({ name: "arjun k" });
    assert.deepEqual((await call("POST", "/api/reviews/rate", { body: { ref: o.ref, rating: 2 } })).body, { ok: true, rating: 2, kind: "private" });
    const before = (await call("GET", "/api/admin/reviews/count", { token: ADMIN })).body;
    await call("POST", "/api/reviews/comment", { body: { ref: o.ref, text: "Tomatoes were soft.", consent: true } });
    const rv = await review(o._id);
    assert.equal(rv.kind, "private"); assert.equal(rv.consent, false); assert.equal(rv.status, undefined);
    const list = (await call("GET", "/api/admin/reviews", { token: ADMIN })).body;
    assert.ok(!list.toApprove.some(x => x.orderNumber === o.orderNumber));
    const row = list.private.find(x => x.orderNumber === o.orderNumber);
    assert.equal(row.text, "Tomatoes were soft."); assert.equal(row.followedUp, false);
    assert.ok(row.whatsappUrl.startsWith(`https://api.whatsapp.com/send?phone=91${(await db.collection("orders").findOne({ _id: o._id })).guestPhone}&text=`));
    assert.ok(decodeURIComponent(row.whatsappUrl.split("text=")[1]).startsWith("Hi Arjun, this is Rohit from QualiFresh."));
    // approve refused for private ones
    assert.equal((await call("POST", `/api/admin/reviews/${row.id}/approve`, { token: ADMIN, body: { name: "x" } })).status, 409);
    assert.equal((await call("POST", `/api/admin/reviews/${row.id}/follow-up`, { token: CUST })).status, 403);
    assert.equal((await call("POST", `/api/admin/reviews/${row.id}/follow-up`, { token: ADMIN })).status, 200);
    assert.equal((await call("GET", "/api/admin/reviews/count", { token: ADMIN })).body.privateOpen, before.privateOpen - 1);
    // star-only 1–3 also lands in private feedback
    const s = await addOrder();
    await call("POST", "/api/reviews/rate", { body: { ref: s.ref, rating: 1 } });
    assert.ok((await call("GET", "/api/admin/reviews", { token: ADMIN })).body.private.some(x => x.orderNumber === s.orderNumber && x.text === ""));
  });

  it("R11 4–5★ text without consent → 'no consent' list, not in the badge, can't be approved", async () => {
    const before = (await call("GET", "/api/admin/reviews/count", { token: ADMIN })).body.badge;
    const o = await addOrder();
    await call("POST", "/api/reviews/rate", { body: { ref: o.ref, rating: 5 } });
    await call("POST", "/api/reviews/comment", { body: { ref: o.ref, text: "Lovely greens", consent: false } });
    const list = (await call("GET", "/api/admin/reviews", { token: ADMIN })).body;
    const row = list.noConsent.find(x => x.orderNumber === o.orderNumber);
    assert.ok(row); assert.ok(!list.toApprove.some(x => x.orderNumber === o.orderNumber));
    assert.equal((await call("GET", "/api/admin/reviews/count", { token: ADMIN })).body.badge, before);
    const a = await call("POST", `/api/admin/reviews/${row.id}/approve`, { token: ADMIN, body: { name: "Priya" } });
    assert.equal(a.status, 409); assert.equal(a.body.code, "NO_CONSENT");
    assert.equal(await db.collection("testimonials").countDocuments({ verified: true, message: "Lovely greens" }), 0);
  });

  it("R12 approve → verified testimonial with the customer's words + stars; public shows 'verified' only; hide → inactive", async () => {
    const o = await addOrder();
    await call("POST", "/api/reviews/rate", { body: { ref: o.ref, rating: 4 } });
    const long = "Really fresh produce. ".repeat(14).trim(); // > 220 characters
    await call("POST", "/api/reviews/comment", { body: { ref: o.ref, text: long, consent: true } });
    const row = (await call("GET", "/api/admin/reviews", { token: ADMIN })).body.toApprove.find(x => x.orderNumber === o.orderNumber);
    for (const [tok, code] of [[null, 401], [CUST, 403]]) assert.equal((await call("POST", `/api/admin/reviews/${row.id}/approve`, { token: tok, body: {} })).status, code);
    const a = await call("POST", `/api/admin/reviews/${row.id}/approve`, { token: ADMIN, body: {
      name: "Priya", location: "Pune", role: "Home cook", message: "EDITED BY ADMIN", rating: 1, sortOrder: 3, isActive: true,
      images: [{ url: "https://img.example.test/a.webp", alt: "salad" }] } });
    assert.equal(a.status, 201);
    assert.equal(a.body.message, long); assert.equal(a.body.rating, 4); assert.equal(a.body.verified, true);
    assert.equal(a.body.orderNumber, o.orderNumber); assert.equal(a.body.role, "Home cook"); assert.equal(a.body.images.length, 1);
    assert.equal((await call("POST", `/api/admin/reviews/${row.id}/approve`, { token: ADMIN, body: {} })).status, 409); // only once
    const pub = (await call("GET", "/api/testimonials")).body.find(t => t._id === a.body._id);
    assert.equal(pub.verified, true); assert.equal(pub.message, long);
    assert.equal("review" in pub, false); assert.equal("orderNumber" in pub, false);
    const all = (await call("GET", "/api/testimonials/all", { token: ADMIN })).body.find(t => t._id === a.body._id);
    assert.equal(all.orderNumber, o.orderNumber);
    // normal Edit keeps the customer's message and stars; Active off → review hidden
    const e = await call("PUT", `/api/testimonials/${a.body._id}`, { token: ADMIN, body: { name: "Priya S", message: "changed", rating: 2, location: "Pune", isActive: false } });
    assert.equal(e.body.message, long); assert.equal(e.body.rating, 4); assert.equal(e.body.name, "Priya S");
    assert.equal((await db.collection("reviews").findOne({ _id: new mongoose.Types.ObjectId(row.id) })).status, "hidden");
    await call("PUT", `/api/testimonials/${a.body._id}`, { token: ADMIN, body: { name: "Priya S", message: "x", location: "Pune", isActive: true } });
    assert.equal((await db.collection("reviews").findOne({ _id: new mongoose.Types.ObjectId(row.id) })).status, "approved");
    // Hide from Reviews → testimonial inactive → off the website
    assert.equal((await call("POST", `/api/admin/reviews/${row.id}/hide`, { token: ADMIN })).status, 200);
    assert.equal((await db.collection("testimonials").findOne({ _id: new mongoose.Types.ObjectId(a.body._id) })).isActive, false);
    assert.ok(!(await call("GET", "/api/testimonials")).body.some(t => t._id === a.body._id));
    // delete the testimonial → review stays hidden, unlinked
    await call("DELETE", `/api/testimonials/${a.body._id}`, { token: ADMIN });
    const rv = await db.collection("reviews").findOne({ _id: new mongoose.Types.ObjectId(row.id) });
    assert.equal(rv.status, "hidden"); assert.equal(rv.testimonial, undefined);
  });

  it("R13 Hide before approval → gone from To approve and the badge", async () => {
    const o = await addOrder();
    await call("POST", "/api/reviews/rate", { body: { ref: o.ref, rating: 5 } });
    await call("POST", "/api/reviews/comment", { body: { ref: o.ref, text: "Great", consent: true } });
    const before = (await call("GET", "/api/admin/reviews/count", { token: ADMIN })).body.badge;
    const row = (await call("GET", "/api/admin/reviews", { token: ADMIN })).body.toApprove.find(x => x.orderNumber === o.orderNumber);
    assert.equal((await call("POST", `/api/admin/reviews/${row.id}/hide`, { token: CUST })).status, 403);
    assert.equal((await call("POST", `/api/admin/reviews/${row.id}/hide`, { token: ADMIN })).status, 200);
    assert.equal((await call("GET", "/api/admin/reviews/count", { token: ADMIN })).body.badge, before - 1);
    assert.equal((await call("POST", `/api/admin/reviews/${row.id}/approve`, { token: ADMIN, body: {} })).status, 409);
  });

  it("R14 manual testimonials exactly as before (220 cut, no verified field, edit/delete)", async () => {
    const c = await call("POST", "/api/testimonials", { token: ADMIN, body: { name: "Manual", message: "m".repeat(300), rating: 3 } });
    assert.equal(c.status, 201); assert.equal(c.body.message.length, 220); assert.equal("verified" in c.body, false);
    const e = await call("PUT", `/api/testimonials/${c.body._id}`, { token: ADMIN, body: { name: "Manual 2", message: "new text", rating: 2 } });
    assert.equal(e.body.message, "new text"); assert.equal(e.body.rating, 2);
    const seeded = (await call("GET", "/api/testimonials")).body.find(t => t._id === String(H.IDS.testimonial(5)));
    assert.deepEqual(Object.keys(seeded).sort(), ["_id", "avatarUrl", "createdAt", "images", "isActive", "location", "message", "name", "rating", "role", "sortOrder", "updatedAt"]);
    assert.equal((await call("DELETE", `/api/testimonials/${c.body._id}`, { token: ADMIN })).status, 200);
  });

  it("R15 admin list: average + count; every admin route refuses non-admins", async () => {
    const l = (await call("GET", "/api/admin/reviews", { token: ADMIN })).body;
    const rated = await db.collection("reviews").find({ rating: { $exists: true } }).toArray();
    assert.equal(l.summary.rated, rated.length);
    assert.equal(l.summary.average, Math.round(rated.reduce((s, r) => s + r.rating, 0) / rated.length * 10) / 10);
    const id = String(new mongoose.Types.ObjectId());
    for (const [m, u] of [["GET", "/api/admin/reviews"], ["GET", "/api/admin/reviews/count"], ["GET", "/api/admin/reviews/settings"],
      ["POST", `/api/admin/reviews/${id}/approve`], ["POST", `/api/admin/reviews/${id}/hide`], ["POST", `/api/admin/reviews/${id}/follow-up`]]) {
      for (const [tok, code] of [[null, 401], ["not.a.jwt", 401], [CUST, 403], [T["deleted admin (new)"], 403], [T["User with role admin"], 403]])
        assert.equal((await call(m, u, { token: tok, body: m === "POST" ? {} : undefined })).status, code, `${m} ${u}`);
    }
  });

  it("R16 rate limits: per IP on the prompt, per order on writes", async () => {
    const ip = "10.99.99.99";
    const codes = [];
    for (let i = 0; i < 32; i++) codes.push((await call("POST", "/api/reviews/prompt", { ip, body: { orders: [] } })).status);
    assert.equal(codes.slice(0, 30).every(c => c === 200), true);
    assert.equal(codes[31], 429);
    const o = await addOrder();
    const w = [];
    for (let i = 0; i < 22; i++) w.push((await call("POST", "/api/reviews/skip", { body: { ref: o.ref } })).status); // new IP each time, same order
    assert.equal(w.slice(0, 20).every(c => c === 200), true);
    assert.equal(w[21], 429);
  });

  it("R17 junk input never crashes (400/404, not 500)", async () => {
    for (const body of [{}, { ref: null }, { ref: [] }, { ref: { orderId: "nope" } }, { ref: { orderNumber: "QF-1", token: "x" } }, { ref: { orderNumber: { $gt: "" }, token: "a".repeat(43) } }])
      assert.ok([400, 404].includes((await call("POST", "/api/reviews/skip", { body })).status), JSON.stringify(body));
    for (const body of [{ orders: "x" }, { orders: [null, 1, { orderNumber: { $ne: 1 } }] }, { orders: Array(50).fill({ orderNumber: "QF-1", token: "a".repeat(43) }) }])
      assert.equal((await call("POST", "/api/reviews/prompt", { body })).status, 200);
  });
});
