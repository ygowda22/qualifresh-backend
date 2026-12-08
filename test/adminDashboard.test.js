// Admin sales dashboard: the maths (services/salesReport, pure — no DB) and the routes
// (GET /api/admin/dashboard…, GET/PUT /api/admin/sales-target).
// Route tests need a LOCAL test MongoDB:  TEST_MONGO_URL=mongodb://127.0.0.1:27027 npm test
const { describe, it, before, after } = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const H = require("./helpers/apiHarness");
const R = require("../dist/services/salesReport");
const { DEFAULT_DELIVERY_CONFIG: CFG, todayIn } = require("../dist/config/delivery");

// ── fixtures for the maths ─────────────────────────────────────────────────
// "Now" = Saturday 5 Dec 2026, 11:30 India time (a delivery day). last30 = 06-11 … 05-12, previous = 07-10 … 05-11.
const NOW = new Date("2026-12-05T06:00:00Z");
const PID = { tomato: "0000000000000000000000a1", pumpkin: "0000000000000000000000a2", basil: "0000000000000000000000a3", milk: "0000000000000000000000a4" };
const PRODUCTS = [
  { _id: PID.tomato, name: "Tomato", unit: "gm", priceUnit: "per_unit", category: "other" },
  { _id: PID.pumpkin, name: "Pumpkin", unit: "kg", priceUnit: "per_kg", category: "other" },
  { _id: PID.basil, name: "Basil", unit: "pt", priceUnit: "per_unit", category: "herb" },
  { _id: PID.milk, name: "Milk", unit: "ml", priceUnit: "per_unit", category: "grain" },
];
const CATEGORIES = [{ key: "other", label: "Vegetables" }, { key: "herb", label: " Fresh Herbs " }, { key: "grain", label: "Grains & Ghee" }, { key: "fruit", label: "Fruits" }];
const PRICE = { tomato: 50, pumpkin: 80, basil: 40, milk: 30 };
const USER_A = "0000000000000000000000b1";
const USERS = [{ _id: USER_A, name: "Asha Account", phone: "+91 90000 00001", city: "Pune" }];
let seq = 0;
const ord = (no, date, o = {}) => {
  const items = (o.items || [["tomato", 1]]).map(([k, q, w]) => ({ productId: PID[k], name: k[0].toUpperCase() + k.slice(1), quantity: q, price: PRICE[k], ...(w ? { weightKg: w } : {}) }));
  const subtotal = items.reduce((s, l) => s + (l.weightKg ? l.price * l.weightKg : l.price * l.quantity), 0);
  return {
    _id: `0000000000000000000${String(++seq).padStart(5, "0")}`, orderNumber: no, items, subtotal, deliveryCharge: subtotal < 600 ? 50 : 0,
    city: o.city ?? "Pune", status: o.status ?? "delivered", createdAt: o.createdAt || new Date(`${date}T10:00:00+05:30`),
    ...(o.orderedAt ? { orderedAt: o.orderedAt } : {}), ...(o.user ? { user: o.user } : {}),
    ...(o.guestPhone !== undefined ? { guestPhone: o.guestPhone } : {}), ...(o.guestName ? { guestName: o.guestName } : {}),
    deliveryDay: o.deliveryDay || "", deliveryDate: o.deliveryDate || "", deliverySlot: o.deliverySlot || "",
  };
};
const W = { guestPhone: "9000000009", guestName: "Wasim Khan" };
const Q = { guestPhone: "9000000008", guestName: "Quinn" };
const ORDERS = [
  ord("QF-1", "2026-10-10", { guestPhone: "9000000001", guestName: "Asha Guest", items: [["tomato", 2]] }),                 // A as a guest (previous period)
  ord("QF-2", "2026-11-10", { user: USER_A, items: [["tomato", 3], ["pumpkin", 1, 2.5]] }),                                 // A's account, weighed line: 150 + 200
  ord("QF-3", "2026-11-20", { guestPhone: "9000000002", guestName: "Bala", city: "mumbai ", items: [["basil", 1]] }),
  ord("QF-4", "2026-11-25", { guestPhone: "9000000002", guestName: "Bala", city: "Mumbai", status: "cancelled", items: [["tomato", 10]] }),
  ord("QF-5", "2026-12-01", { guestName: "Chitra", city: "Chennai", status: "pending", items: [["milk", 2]], createdAt: new Date("2026-11-30T19:00:00Z") }), // 1 Dec 00:30 India; no phone
  ord("QF-6", "2026-12-05", { guestPhone: "919000000001", guestName: "Asha G", status: "confirmed", items: [["tomato", 1]],
    createdAt: new Date("2026-12-05T05:00:00Z"), orderedAt: new Date("2026-12-03T20:00:00Z"), deliveryDay: "saturday", deliveryDate: "2026-12-05" }), // ordered 4 Dec 01:30 India
  ord("QF-7", "2026-12-02", { guestPhone: "9000000004", guestName: "Deepa", items: [["basil", 2]], deliveryDate: "2026-12-05" }), // delivered → not packed
  ord("QF-8", "2026-12-03", { guestPhone: "9000000005", guestName: "Esha", city: "Mumbai", status: "pending", items: [["pumpkin", 2]], deliveryDay: "saturday", deliveryDate: "2026-12-05" }),
  ord("QF-9", "2026-09-01", { ...W, items: [["tomato", 1], ["basil", 1]] }),
  ord("QF-10", "2026-09-15", { ...W, items: [["tomato", 1], ["basil", 1]] }),
  ord("QF-11", "2026-10-20", { ...W, items: [["tomato", 1], ["milk", 1]] }),
  ord("QF-12", "2026-11-01", { ...Q }), ord("QF-13", "2026-11-15", { ...Q }), ord("QF-14", "2026-11-28", { ...Q }),
];
const prep = () => R.prepare(ORDERS, USERS, PRODUCTS, CFG, undefined, CATEGORIES);
const filt = (q = {}) => { const p = R.parseFilters(q, "2026-12-05"); assert.ok(p.ok, p.message); return p.filters; };
const report = (q, target = null) => R.buildReport(prep(), filt(q), { cfg: CFG, now: NOW, monthlyTarget: target });

describe("sales report maths (pure)", () => {
  it("M1 preset periods and their previous periods (weeks start Monday; same number of days)", () => {
    const T = "2026-12-05"; // Saturday
    const r = p => { const x = R.presetRange(p, T); return [x.period.from, x.period.to, x.previous.from, x.previous.to]; };
    assert.deepEqual(r("thisWeek"), ["2026-11-30", "2026-12-05", "2026-11-23", "2026-11-28"]);
    assert.deepEqual(r("lastWeek"), ["2026-11-23", "2026-11-29", "2026-11-16", "2026-11-22"]);
    assert.deepEqual(r("thisMonth"), ["2026-12-01", "2026-12-05", "2026-11-01", "2026-11-05"]);
    assert.deepEqual(r("last30"), ["2026-11-06", "2026-12-05", "2026-10-07", "2026-11-05"]);
    assert.deepEqual(r("last90"), ["2026-09-07", "2026-12-05", "2026-06-09", "2026-09-06"]);
    // this week on a Monday = just today; on a Sunday = Mon…Sun
    assert.deepEqual(R.presetRange("thisWeek", "2026-11-30").period, { from: "2026-11-30", to: "2026-11-30", days: 1 });
    assert.deepEqual(R.presetRange("thisWeek", "2026-12-06").period, { from: "2026-11-30", to: "2026-12-06", days: 7 });
    // this month clipped to the previous month's end; January → December of the year before
    const m = R.presetRange("thisMonth", "2027-03-31");
    assert.deepEqual([m.previous.from, m.previous.to], ["2027-02-01", "2027-02-28"]);
    const j = R.presetRange("thisMonth", "2027-01-15");
    assert.deepEqual([j.previous.from, j.previous.to], ["2026-12-01", "2026-12-15"]);
    // custom → the equal-length period just before
    assert.deepEqual(R.customRange("2026-11-01", "2026-11-10").previous, { from: "2026-10-22", to: "2026-10-31", days: 10 });
  });

  it("M2 filter parsing: defaults, custom dates, and bad values refused", () => {
    const d = filt();
    assert.equal(d.preset, "last30"); assert.equal(d.city, "all"); assert.equal(d.product, null);
    const c = filt({ from: "2026-11-01", to: "2026-11-30", city: "other", product: PID.tomato.toUpperCase() });
    assert.equal(c.preset, "custom"); assert.equal(c.city, "other"); assert.equal(c.product, PID.tomato);
    for (const q of [{ preset: "yesterday" }, { city: "Pune" }, { city: "delhi" }, { product: "abc" }, { from: "2026-11-01" },
      { from: "2026-11-31", to: "2026-12-01" }, { from: "2026-12-02", to: "2026-12-01" }, { from: "2019-12-01", to: "2020-01-01" },
      { from: "2020-01-01", to: "2026-12-01" }, { preset: "last30", from: "2026-11-01", to: "2026-11-02" }])
      assert.equal(R.parseFilters(q, "2026-12-05").ok, false, JSON.stringify(q));
  });

  it("M3 phones, cities and units", () => {
    assert.equal(R.normPhone("+91 98765 43210"), "9876543210");
    assert.equal(R.normPhone("919876543210"), "9876543210");
    assert.equal(R.normPhone("98765-43210"), "9876543210");
    assert.equal(R.normPhone("98765"), ""); assert.equal(R.normPhone(undefined), "");
    // one config list (config/cities.ts), case-insensitive "contains" on aliases; spellings seen in live data
    for (const c of [" PUNE ", "Pnue", "PUEN", "Poona", "Pune city", "pune 411001", "Pune - 411030", "Haveli Pune CT", "Gahunje Pune", "Gahunje"]) assert.equal(R.cityBucket(c), "pune", c);
    for (const c of ["mumbai ", "Mumabi", "Bombay", "South Mumbal", "Lower Parel", "Navi Mumbai", "Powai", "Powai,Mumbai"]) assert.equal(R.cityBucket(c), "mumbai", c);
    for (const c of ["Chennai", "Thane", "Nashik", ""]) assert.equal(R.cityBucket(c), "other", c);
    assert.deepEqual(R.cityOptions(), [{ key: "pune", label: "Pune" }, { key: "mumbai", label: "Mumbai" }, { key: "other", label: "Other" }]);
    // adding a city is one entry: the same rule with an extra city
    const { cityKeyOf } = require("../dist/config/cities");
    assert.equal(cityKeyOf("Thane West", [{ key: "thane", label: "Thane", aliases: ["thane"] }]), "thane");
    assert.equal(R.countUnit({ unit: "gm" }), "pkt"); assert.equal(R.countUnit({ unit: "ml" }), "pkt");
    assert.equal(R.countUnit({ unit: "pt", name: "Basil" }), "punnet"); assert.equal(R.countUnit({ unit: "pt", name: "Herb Pot" }), "pc");
    assert.equal(R.countUnit({ unit: "kg", priceUnit: "per_kg" }), "kg"); assert.equal(R.countUnit({ unit: "pc", priceUnit: "per_kg" }), "pc");
    assert.equal(R.countUnit({ unit: "bunch" }), "bunch");
    assert.equal(R.qtyText(3, "kg", 2.5), "3 kg · 2.50 kg weighed"); assert.equal(R.qtyText(12, "pkt", 0), "12 pkt");
  });

  it("M4 KPIs: revenue = subtotals of non-cancelled orders (no delivery fee); orders, AOV, customers, new, repeat rate, deltas", () => {
    const r = report();
    assert.equal(r.kpis.revenue.value, 840);       // 350 + 40 + 60 + 50 + 50 + 50 + 80 + 160 (QF-4 cancelled excluded)
    assert.equal(r.kpis.orders.value, 8);
    assert.equal(r.kpis.aov.value, 105);
    assert.equal(r.kpis.customers.value, 6);       // A (guest + account, same phone), B, Chitra (one-off), Q, D, E
    assert.equal(r.kpis.customers.new, 4);         // B, Chitra, D, E
    assert.equal(r.kpis.repeatRate.value, 33.33);  // A and Q ordered before the period
    assert.equal(r.kpis.revenue.previous, 230);    // QF-1 100 + QF-11 80 + QF-12 50
    assert.equal(r.kpis.revenue.changePct, 265.22);
    assert.equal(r.kpis.customers.previousNew, 2); // A (first order 10-10) and Q (11-01)
    assert.equal(r.fewOrders, true);
    assert.deepEqual(r.period, { from: "2026-11-06", to: "2026-12-05", days: 30 });
  });

  it("M5 order date = orderedAt else createdAt, in India time", () => {
    const r = report();
    assert.deepEqual(r.recentOrders.map(o => [o.orderNumber, o.date]).slice(0, 4),
      [["QF-6", "2026-12-04"], ["QF-8", "2026-12-03"], ["QF-7", "2026-12-02"], ["QF-5", "2026-12-01"]]);
    assert.equal(r.recentOrders.length, 9); // every order in the period (up to 50)
    assert.ok(r.recentOrders.some(o => o.status === "cancelled"), "recent orders show any status");
    // the cached date formatter agrees with todayIn() every 37 minutes across a year (incl. the midnight edges)
    const many = [];
    for (let t = Date.parse("2026-01-01T00:00:00Z"); t < Date.parse("2027-01-01T00:00:00Z"); t += 37 * 60000) many.push(ord(`X${t}`, "", { createdAt: new Date(t) }));
    const dates = R.prepare(many, [], PRODUCTS, CFG).orders;
    for (const o of dates) assert.equal(o.date, todayIn("Asia/Kolkata", new Date(Number(o.no.slice(1)))), o.no);
  });

  it("M6 statuses count every status; city filter incl. Other (typos) and trimmed/case-ignored names", () => {
    const st = Object.fromEntries(report().statuses.map(s => [s.status, s.count]));
    assert.deepEqual(st, { pending: 2, confirmed: 1, out_for_delivery: 0, delivered: 5, cancelled: 1 });
    const mum = report({ city: "mumbai" });
    assert.equal(mum.kpis.orders.value, 2); assert.equal(mum.kpis.revenue.value, 200);
    assert.equal(mum.statuses.find(s => s.status === "cancelled").count, 1);
    const oth = report({ city: "other" });
    assert.equal(oth.kpis.orders.value, 1); assert.equal(oth.recentOrders[0].orderNumber, "QF-5");
  });

  it("M7 products: quantity with units, weighed kg, revenue by line (price × weightKg when weighed)", () => {
    const r = report();
    const pumpkin = r.products.byRevenue.find(p => p.name === "Pumpkin");
    assert.equal(pumpkin.quantity, 3); assert.equal(pumpkin.weighedKg, 2.5); assert.equal(pumpkin.revenue, 360);
    assert.equal(pumpkin.qtyText, "3 kg · 2.50 kg weighed");
    const tomato = r.products.byQuantity.find(p => p.name === "Tomato");
    assert.equal(tomato.quantity, 6); assert.equal(tomato.unit, "pkt"); assert.equal(tomato.revenue, 300);
    assert.equal(r.products.byQuantity[0].name, "Tomato");
    assert.equal(r.products.byRevenue[0].name, "Pumpkin");
    assert.equal(r.products.byRevenue[0].sharePct, 42.86);
  });

  it("M8 product filter: only orders with the product; revenue counts only its lines; product insights skipped", () => {
    const r = report({ product: PID.tomato });
    assert.equal(r.kpis.orders.value, 4);    // QF-2, QF-6, QF-13, QF-14
    assert.equal(r.kpis.revenue.value, 300); // QF-2's pumpkin line not counted
    // the product lists ignore the product filter (every product stays, the picked one is highlighted)
    assert.deepEqual(r.products.byQuantity.map(p => p.name), ["Tomato", "Pumpkin", "Basil", "Milk"]);
    assert.deepEqual(r.filters.product, { id: PID.tomato, name: "Tomato" });
    assert.ok(!r.insights.some(i => ["topProduct", "drop", "rise"].includes(i.kind)));
    assert.equal(r.recentOrders.find(o => o.orderNumber === "QF-2").amount, 150);
  });

  it("M9 win-back: 3+ orders, none in the last 21 days; nudge text (owner's wording, days since last order, signature); City filter only", () => {
    const r = report();
    assert.equal(r.winBack.length, 1);
    const w = r.winBack[0];
    assert.equal(w.name, "Wasim Khan"); assert.equal(w.orders, 3); assert.equal(w.lastOrder, "2026-10-20"); assert.equal(w.daysSince, 46);
    assert.deepEqual(w.usual, ["Tomato", "Basil"]);
    const text = "Hi Wasim! 👋\n\nWe've missed you at QualiFresh!\n\nIt's been 46 days since your last order, so we just wanted to check in and see if everything is okay, or if you have any feedback about our produce.\n\nLooking forward to serving you again.\nOrder anytime: https://qualifresh.in\n\nRohit\nQualiFresh";
    assert.equal(w.nudgeText, text);
    assert.equal(w.nudgeUrl, `https://api.whatsapp.com/send?phone=919000000009&text=${encodeURIComponent(text)}`);
    assert.ok(!w.nudgeUrl.includes("wa.me"), "wa.me's redirect breaks 4-byte emoji");
    // the link carries the emoji as UTF-8 and the line breaks as %0A; it decodes back to the exact text
    assert.ok(w.nudgeUrl.includes("Hi%20Wasim!%20%F0%9F%91%8B%0A%0AWe've%20missed"), w.nudgeUrl);
    assert.ok(w.nudgeUrl.includes("https%3A%2F%2Fqualifresh.in%0A%0ARohit%0AQualiFresh"));
    assert.equal(new URL(w.nudgeUrl).searchParams.get("text"), text);
    // signature from Settings
    const r2 = R.buildReport(prep(), filt(), { cfg: CFG, now: NOW, monthlyTarget: null, nudgeSignature: "Priya" });
    assert.ok(r2.winBack[0].nudgeText.endsWith("\n\nPriya\nQualiFresh"));
    assert.ok(!r.winBack.some(x => x.name === "Quinn"), "ordered within 21 days");
    assert.equal(report({ city: "mumbai" }).winBack.length, 0);
    assert.equal(report({ preset: "thisWeek" }).winBack.length, 1, "not tied to the period");
    assert.ok(r.insights.some(i => i.kind === "winBack" && i.text.includes("tap Nudge")));
    // first name as typed; "1 day" singular; empty signature → default
    assert.ok(R.nudgeText("  Ravi Kumar ", 1, "Rohit").startsWith("Hi Ravi! 👋\n\nWe've missed you at QualiFresh!\n\nIt's been 1 day since your last order,"));
    assert.ok(R.nudgeText("ravi", 0, "Rohit").includes("It's been 0 days since"));
    assert.ok(R.nudgeText("Ravi", 22, "  ").endsWith("\n\nRohit\nQualiFresh"));
    // first letter capitalised for Latin letters only; other scripts as typed
    const hi = n => R.nudgeText(n, 5, "Rohit").split("\n")[0];
    assert.equal(hi("arjun test"), "Hi Arjun! 👋");
    assert.equal(hi("émile"), "Hi Émile! 👋");
    assert.equal(hi("mcDonald"), "Hi McDonald! 👋", "only the first letter changes");
    assert.equal(hi("이민호"), "Hi 이민호! 👋");
    assert.equal(hi("राज कुमार"), "Hi राज! 👋");
    assert.equal(hi("ßara"), "Hi ßara! 👋", "no letter whose capital is two letters");
    assert.equal(hi("9 lives"), "Hi 9! 👋");
  });

  it("M9c 👋 survives for Korean, Hindi and English names: bytes F0 9F 91 8B in the text and in the link, decoded back intact", () => {
    const hex = s => Buffer.from(s, "utf8").toString("hex").toUpperCase();
    assert.equal(hex(R.WAVE), "F09F918B");
    for (const [name, first] of [["천승용", "천승용"], ["राज कुमार", "राज"], ["arjun test", "Arjun"], ["Émile", "Émile"]]) {
      const text = R.nudgeText(name, 30, "Rohit");
      const line = text.split("\n")[0];
      assert.equal(line, `Hi ${first}! \u{1F44B}`, name);
      assert.ok(hex(line).endsWith("2120F09F918B"), `${name}: "! 👋" bytes`); // "! " + F0 9F 91 8B
      assert.ok(!text.includes("�") && !/\p{Surrogate}/u.test(text), `${name}: no � / lone surrogate`);
      const url = R.nudgeUrl("9000000001", text);
      assert.ok(url.startsWith("https://api.whatsapp.com/send?phone=919000000001&text="), url);
      assert.ok(url.includes("!%20%F0%9F%91%8B%0A%0A"), `${name}: emoji encoded as UTF-8 in the link`);
      const back = new URL(url).searchParams.get("text");
      assert.equal(back, text, `${name}: decodes back exactly`);
      assert.ok(hex(back.split("\n")[0]).endsWith("F09F918B"));
    }
  });

  it("M9b no Nudge when the last (non-cancelled) order is today: card and win-back row", () => {
    const G = { guestPhone: "9000000077", guestName: "Gita" };
    const extra = [
      ord("QF-71", "2026-09-01", { ...G, city: "Mumbai" }), ord("QF-72", "2026-09-10", { ...G, city: "Mumbai" }), ord("QF-73", "2026-10-01", { ...G, city: "Mumbai" }),
      ord("QF-74", "2026-12-05", { ...G, city: "Pune" }), // today, another city
    ];
    const P3 = R.prepare([...ORDERS, ...extra], USERS, PRODUCTS, CFG, undefined, CATEGORIES);
    const row = R.buildReport(P3, filt({ city: "mumbai" }), { cfg: CFG, now: NOW, monthlyTarget: null }).winBack.find(w => w.name === "Gita");
    assert.ok(row, "still a Mumbai win-back row");
    assert.equal(row.nudgeUrl, null); assert.equal(row.nudgeText, null); assert.equal(row.orderedToday, true);
    const card = R.customerCard(P3, filt(), row.key, { cfg: CFG, now: NOW });
    assert.equal(card.nudgeUrl, null);
    // a cancelled order today does not count: the Nudge stays, counted from the last real order
    const P4 = R.prepare([...ORDERS, ...extra.slice(0, 3), ord("QF-75", "2026-12-05", { ...G, status: "cancelled" })], USERS, PRODUCTS, CFG, undefined, CATEGORIES);
    const r4 = R.buildReport(P4, filt(), { cfg: CFG, now: NOW, monthlyTarget: null }).winBack.find(w => w.name === "Gita");
    assert.equal(r4.orderedToday, false);
    assert.ok(r4.nudgeText.includes("It's been 65 days since"));
    // Wasim's row (last order 46 days ago) is not flagged
    assert.equal(report().winBack[0].orderedToday, false);
  });

  it("M10 packing list: today on a delivery day, else the next; pending/confirmed/out-for-delivery only; City filter only", () => {
    const r = report({ preset: "lastWeek" }); // period must not matter
    assert.equal(r.packing.date, "2026-12-05"); assert.equal(r.packing.isToday, true);
    assert.equal(r.packing.orders, 2); // QF-6 confirmed + QF-8 pending; QF-7 delivered excluded
    assert.deepEqual(r.packing.rows.map(x => [x.name, x.quantity, x.qtyText, x.orders]), [["Pumpkin", 2, "2 kg", 1], ["Tomato", 1, "1 pkt", 1]]);
    assert.equal(report({ city: "pune" }).packing.orders, 1);
    assert.equal(R.packingDate(CFG, new Date("2026-12-06T06:00:00Z")), "2026-12-09"); // Sunday → Wednesday
    assert.equal(R.packingDate(CFG, new Date("2026-12-09T06:00:00Z")), "2026-12-09"); // Wednesday → today
    // product names with stray spaces (as in the live catalogue) are trimmed and sorted A–Z, case ignored
    const P2 = R.prepare([ord("QF-90", "2026-12-04", { status: "pending", items: [["tomato", 1], ["milk", 1]], deliveryDate: "2026-12-05" })], [],
      [{ ...PRODUCTS[0], name: " tomato " }, { ...PRODUCTS[3], name: "Milk " }], CFG);
    assert.deepEqual(R.buildReport(P2, filt(), { cfg: CFG, now: NOW, monthlyTarget: null }).packing.rows.map(x => x.name), ["Milk", "tomato"]);
  });

  it("M11 series: daily up to 31 days, weekly (Monday starts) beyond; buckets add up to revenue", () => {
    const d = report();
    assert.equal(d.series.granularity, "day"); assert.equal(d.series.points.length, 30);
    assert.equal(d.series.points.find(p => p.from === "2026-11-10").revenue, 350);
    const w = report({ preset: "last90" });
    assert.equal(w.series.granularity, "week");
    assert.equal(w.series.points[0].from, "2026-09-07");
    for (const p of w.series.points.slice(1)) assert.equal(new Date(p.from + "T00:00:00Z").getUTCDay(), 1, p.from);
    assert.equal(w.series.points.at(-1).to, "2026-12-05");
    assert.equal(Math.round(w.series.points.reduce((s, p) => s + p.revenue, 0) * 100) / 100, w.kpis.revenue.value);
    const wd = Object.fromEntries(d.weekdays.map(x => [x.day, x.orders]));
    assert.equal(d.weekdays[0].day, "Monday");
    assert.equal(Object.values(wd).reduce((a, b) => a + b, 0), 8);
  });

  it("M12 insights: busiest day, top product share, drop/rise with a meaningful base", () => {
    const r = report();
    const k = Object.fromEntries(r.insights.map(i => [i.kind, i.text]));
    assert.match(k.topProduct, /^Pumpkin is the top product: 43% of revenue\.$/);
    assert.match(k.busiestDay, /busiest order day/);
    assert.match(k.rise, /^Basil rose to 3 punnet from 0 in the previous period\.$/); // +3 beats Tomato 4 → 6 (+2)
    assert.equal(k.drop, undefined); // nothing fell from a base of 3+
  });

  it("M13 customer list behind tiles, customer card, opaque keys", () => {
    const P = prep(), f = filt();
    assert.equal(R.kpiRows(P, f, "orders").rows.length, 8);
    assert.equal(R.kpiRows(P, f, "customers").rows.length, 6);
    assert.equal(R.kpiRows(P, f, "new").rows.length, 4);
    assert.deepEqual(R.kpiRows(P, f, "repeat").rows.map(x => x.name).sort(), ["Asha Account", "Quinn"]);
    const top = R.buildReport(P, f, { cfg: CFG, now: NOW, monthlyTarget: null }).customers;
    assert.equal(top[0].name, "Asha Account"); assert.equal(top[0].revenue, 400);
    for (const c of top) assert.match(c.key, /^[0-9a-f]{16}$/);
    assert.ok(!JSON.stringify(top).match(/9000000\d{3}/), "no phone in the customer rows");
    const card = R.customerCard(P, f, top[0].key, { cfg: CFG, now: NOW });
    assert.equal(card.customerSince, "2026-10-10"); assert.equal(card.avgDaysBetweenOrders, 27.5);
    assert.deepEqual(card.period, { from: "2026-11-06", to: "2026-12-05", orders: 2, spent: 400, avg: 200 });
    assert.deepEqual(card.items.map(i => [i.name, i.quantity, i.amount, i.times]), [["Tomato", 4, 200, 2], ["Pumpkin", 1, 200, 1]]);
    assert.equal(card.city, "Pune"); assert.equal(card.ordersEver, 3);
    // city shows the list name, not the typed text: QF-5 typed "Chennai" → "Other"; QF-3 typed "mumbai " → "Mumbai"
    const rows = R.buildReport(P, f, { cfg: CFG, now: NOW, monthlyTarget: null });
    assert.equal(rows.recentOrders.find(o => o.orderNumber === "QF-5").city, "Other");
    assert.equal(rows.recentOrders.find(o => o.orderNumber === "QF-3").city, "Mumbai");
    assert.equal(rows.customers.find(c => c.name === "Chitra").city, "Other");
    for (const c of rows.customers) assert.ok(["Pune", "Mumbai", "Other"].includes(c.city), c.city);
    // card nudge: last non-cancelled order QF-6 (ordered 4 Dec India) → "1 day" on 5 Dec
    assert.match(card.nudgeUrl, /^https:\/\/api\.whatsapp\.com\/send\?phone=919000000001&text=Hi%20Asha!%20%F0%9F%91%8B%0A/);
    assert.ok(decodeURIComponent(card.nudgeUrl).includes("It's been 1 day since your last order,"));
    assert.ok(decodeURIComponent(R.customerCard(P, f, top[0].key, { cfg: CFG, now: NOW, nudgeSignature: "Priya" }).nudgeUrl).endsWith("\n\nPriya\nQualiFresh"));
    assert.equal(R.customerCard(P, f, "0".repeat(16), { cfg: CFG, now: NOW }), null);
    const oneOff = R.kpiRows(P, f, "customers").rows.find(x => x.name === "Chitra");
    assert.equal(oneOff.oneOff, true);
    assert.equal(R.customerCard(P, f, oneOff.key, { cfg: CFG, now: NOW }).nudgeUrl, null);
  });

  it("M14 monthly target: current India month, all cities, days left incl. today, ₹/day needed", () => {
    const t = report({ city: "mumbai", product: PID.basil }, 10000).target;
    assert.deepEqual(t, { month: "2026-12", monthLabel: "Dec 2026", target: 10000, revenue: 350, pct: 3.5, daysLeft: 27, needPerDay: 357.41 });
    assert.equal(report({}, null).target.pct, null);
  });

  it("M15 fast at thousands of orders", () => {
    const many = [];
    for (let i = 0; i < 6000; i++) many.push(ord(`QF-${1000 + i}`, R.addDays("2026-12-05", -(i % 400)), { guestPhone: `98${String(i % 900).padStart(8, "0")}`, guestName: `G${i}`, items: [["tomato", 1 + (i % 3)], ["pumpkin", 1, 1.25]], city: ["Pune", "Mumbai", "pune ", "Thane"][i % 4] }));
    const t0 = Date.now();
    const P = R.prepare(many, [], PRODUCTS, CFG);
    for (const preset of R.PRESETS) R.buildReport(P, filt({ preset }), { cfg: CFG, now: NOW, monthlyTarget: 5000 });
    const ms = Date.now() - t0;
    assert.ok(ms < 3000, `took ${ms} ms`);
  });
  it("M16 click filters: category, day/week, status, customer — combine; each chart keeps its own bars", () => {
    const P = prep(), rep = q => R.buildReport(P, filt(q), { cfg: CFG, now: NOW, monthlyTarget: null });
    const base = rep();
    // categories: labels trimmed, only those with products, in the given order, revenue per category
    assert.deepEqual(base.categories.map(c => [c.key, c.label, c.revenue]), [["other", "Vegetables", 660], ["herb", "Fresh Herbs", 120], ["grain", "Grains & Ghee", 60]]);
    assert.equal(base.products.byRevenue.find(p => p.name === "Basil").category, "herb");
    // category: only orders with a herb line; only herb lines count; product lists narrowed; key unchanged
    const herb = rep({ category: "herb" });
    assert.deepEqual([herb.kpis.orders.value, herb.kpis.revenue.value], [2, 120]);
    assert.deepEqual(herb.products.byQuantity.map(p => p.name), ["Basil"]);
    assert.deepEqual(herb.categories, base.categories);
    assert.deepEqual(herb.filters.category, { key: "herb", label: "Fresh Herbs" });
    assert.equal(R.parseFilters({ category: "herb", product: PID.basil }, "2026-12-05").ok, false);
    // day: one day; the revenue chart still has every day (the picked one highlighted by the page)
    const day = rep({ day: "2026-12-02" });
    assert.deepEqual([day.kpis.orders.value, day.kpis.revenue.value], [1, 80]);
    assert.deepEqual(day.series, base.series);
    assert.deepEqual(day.recentOrders.map(o => o.orderNumber), ["QF-7"]);
    assert.ok(!day.insights.some(i => ["busiestDay", "drop", "rise"].includes(i.kind)));
    const week = rep({ day: "2026-11-30", dayTo: "2026-12-05" });
    assert.equal(week.kpis.orders.value, 4); // QF-5 (pending), QF-6, QF-7, QF-8 (pending)
    // status: KPIs follow it; the donut keeps every status
    const pend = rep({ status: "pending" });
    assert.deepEqual([pend.kpis.orders.value, pend.kpis.revenue.value], [2, 220]);
    assert.deepEqual(pend.statuses, base.statuses);
    const canc = rep({ status: "cancelled" });
    assert.deepEqual([canc.kpis.orders.value, canc.kpis.revenue.value], [0, 0]);
    assert.deepEqual(canc.recentOrders.map(o => o.orderNumber), ["QF-4"]);
    // customer: everything for that customer; the customer list keeps everyone
    const asha = base.customers.find(c => c.name === "Asha Account");
    const one = rep({ customer: asha.key });
    assert.deepEqual([one.kpis.orders.value, one.kpis.revenue.value, one.kpis.customers.value], [2, 400, 1]);
    assert.deepEqual(one.customers.map(c => c.key), base.customers.map(c => c.key));
    assert.deepEqual(one.filters.customer, { key: asha.key, name: "Asha Account", nameEnglish: "" }); // no name options in this pure test
    assert.equal(R.customerCard(P, filt({ customer: asha.key, status: "confirmed" }), asha.key, { cfg: CFG, now: NOW }).period.orders, 1);
    // combined: Mumbai + pending → QF-8 only; + a product it lacks → nothing
    const mp = rep({ city: "mumbai", status: "pending" });
    assert.deepEqual(mp.recentOrders.map(o => o.orderNumber), ["QF-8"]);
    assert.equal(rep({ city: "mumbai", status: "pending", product: PID.tomato }).kpis.orders.value, 0);
    // all customers and all products are returned (no top-N cut)
    assert.equal(base.customers.length, 6);
    assert.equal(base.products.byQuantity.length, 4);
    // KPI lists follow every filter
    assert.equal(R.kpiRows(P, filt({ status: "pending" }), "orders").rows.length, 2);
  });
});


// ── routes ───────────────────────────────────────────────────────────────────
const MONGO = process.env.TEST_MONGO_URL;
const DIST = path.join(__dirname, "..", "dist");

describe("admin dashboard routes (needs TEST_MONGO_URL)", { skip: !MONGO && "set TEST_MONGO_URL to a local test MongoDB" }, () => {
  let api, conn, db, base, T, ADMIN;
  const dbName = `qf_test_admin_dashboard_${process.pid}`;
  const port = 4900 + (process.pid % 90);
  const get = (url, token = ADMIN) => H.call(base, "GET", url, { token });
  const putTarget = (body, token = ADMIN) => H.call(base, "PUT", "/api/admin/sales-target", { token, body });
  const putSig = (body, token = ADMIN) => H.call(base, "PUT", "/api/admin/nudge-signature", { token, body });
  const today = () => todayIn("Asia/Kolkata");

  before(async () => {
    conn = await H.seed(MONGO, dbName); db = conn.db;
    // a few orders around today (India) on top of the harness's 12 orders of 20 Nov 2026
    const t = today(), mk = (n, daysAgo, extra) => ({
      orderNumber: `QF-${n}`, items: [{ productId: H.IDS.product(2), name: "Test Product 2", slug: "test-product-2", quantity: 2, price: 102 }],
      subtotal: 204, deliveryCharge: 50, total: 254, deliveryAddress: "9 Secret Road", city: "Pune", deliverySlot: "Wednesday", status: "delivered",
      source: "website", createdAt: new Date(new Date(`${R.addDays(t, -daysAgo)}T12:00:00+05:30`)), updatedAt: new Date(), ...extra,
    });
    await db.collection("orders").insertMany([
      mk(101, 0, { guestName: "Route Guest", guestPhone: "9123400001" }),
      mk(102, 1, { guestName: "Route Guest", guestPhone: "+91 91234 00001", city: "Nashik" }),
      mk(103, 2, { user: H.IDS.cust1, status: "cancelled" }),
    ]);
    api = await H.startApi({ distDir: DIST, mongoUrl: MONGO, dbName, port });
    base = api.base;
    T = await H.tokens(base); ADMIN = T["admin (login token)"];
  });
  after(async () => { if (api) await api.stop(); if (conn) { await db.dropDatabase(); await conn.close(); } });

  const ROUTES = ["/api/admin/dashboard", "/api/admin/dashboard/orders?kpi=orders", "/api/admin/dashboard/customer/0123456789abcdef", "/api/admin/sales-target", "/api/admin/nudge-signature"];

  it("D1 only admins: no/garbage token 401; customer, User-with-role-admin, deleted and unknown admins 403", async () => {
    for (const url of ROUTES) {
      for (const [kind, want] of [["no token", 401], ["garbage token", 401], ["wrong secret", 401], ["expired admin token", 401], ["customer token", 403],
        ["User with role admin", 403], ["deleted admin (legacy)", 403], ["deleted admin (new)", 403], ["admin, role but unknown id", 403]])
        assert.equal((await get(url, T[kind])).status, want, `${kind} ${url}`);
      assert.notEqual((await get(url, T["admin (legacy no-role token)"])).status, 403, url);
    }
    for (const kind of ["no token", "customer token", "User with role admin", "deleted admin (new)"])
      assert.ok([401, 403].includes((await putTarget({ monthlyRevenueTarget: 5 }, T[kind])).status), kind);
    for (const kind of ["no token", "customer token", "User with role admin", "deleted admin (new)"])
      assert.ok([401, 403].includes((await putSig({ nudgeSignature: "X" }, T[kind])).status), kind);
    assert.equal(await db.collection("settings").countDocuments(), 0);
  });

  it("D2 admin gets the dashboard; no-store; period = the preset for today's India date", async () => {
    const r = await fetch(base + "/api/admin/dashboard?preset=thisWeek", { headers: { Authorization: `Bearer ${ADMIN}` } });
    assert.equal(r.status, 200); assert.equal(r.headers.get("cache-control"), "no-store");
    const b = await r.json();
    const want = R.presetRange("thisWeek", today());
    assert.deepEqual([b.period, b.previous], [want.period, want.previous]);
    assert.deepEqual(b.cities.map(c => c.key), ["pune", "mumbai", "other"]);
    for (const k of ["kpis", "insights", "series", "weekdays", "statuses", "products", "categories", "customers", "newVsReturning", "winBack", "packing", "recentOrders", "target", "generatedAt", "fewOrders"])
      assert.ok(k in b, k);
  });

  it("D3 bad filters → 400; unknown customer → 404", async () => {
    for (const q of ["preset=year", "city=Pune", "from=2026-01-01", "from=2026-02-30&to=2026-03-01", "product=xyz", "status=lost", "day=2026-13-01", "from=2026-13-01&to=2026-12-01",
      "day=2026-12-01&dayTo=2026-12-20", "customer=XYZ", "category=a%20b", `product=${H.IDS.product(0)}&category=herb`])
      assert.equal((await get(`/api/admin/dashboard?${q}`)).status, 400, q);
    assert.equal((await get("/api/admin/dashboard/orders")).status, 400);
    assert.equal((await get("/api/admin/dashboard/orders?kpi=profit")).status, 400);
    assert.equal((await get("/api/admin/dashboard/customer/not-a-key")).status, 404);
    assert.equal((await get("/api/admin/dashboard/customer/0123456789abcdef0123")).status, 404);
  });

  it("D4 real orders: same phone with/without +91 = one customer; Nashik counts as Other; cancelled excluded", async () => {
    const W3 = `from=${R.addDays(today(), -2)}&to=${today()}`; // just the 3 new orders (the harness orders are older)
    const b = (await get(`/api/admin/dashboard?${W3}`)).body;
    const guest = b.customers.find(c => c.name === "Route Guest");
    assert.equal(guest.orders, 2); assert.equal(guest.revenue, 408);
    const other = (await get(`/api/admin/dashboard?${W3}&city=other`)).body;
    assert.equal(other.kpis.orders.value, 1);
    const st = Object.fromEntries(b.statuses.map(s => [s.status, s.count]));
    assert.equal(st.cancelled, 1);
    assert.equal(b.kpis.orders.value, 2);
    // key is opaque (HMAC, 20 hex) and the card works with it; the response never carries addresses
    assert.match(guest.key, /^[0-9a-f]{20}$/);
    const card = await get(`/api/admin/dashboard/customer/${guest.key}?${W3}`);
    assert.equal(card.status, 200); assert.equal(card.body.period.orders, 2);
    assert.equal(card.body.nudgeUrl, null, "Route Guest's last order is today → no Nudge");
    for (const body of [b, card.body]) assert.ok(!JSON.stringify(body).includes("Secret Road"));
    const rows = await get(`/api/admin/dashboard/orders?${W3}&kpi=revenue`);
    assert.equal(rows.body.kind, "orders"); assert.equal(rows.body.rows.length, 2);
    const cust = await get(`/api/admin/dashboard/orders?${W3}&kpi=customers`);
    assert.equal(cust.body.kind, "customers"); assert.equal(cust.body.rows.length, 1);
  });

  it("D5 sales target: GET null → PUT validates → saved with who/when → shows on the dashboard → null clears", async () => {
    assert.deepEqual((await get("/api/admin/sales-target")).body, { monthlyRevenueTarget: null });
    for (const body of [{}, { monthlyRevenueTarget: "5000" }, { monthlyRevenueTarget: 0 }, { monthlyRevenueTarget: -5 }, { monthlyRevenueTarget: 10.5 },
      { monthlyRevenueTarget: 100000001 }, { monthlyRevenueTarget: 5000, x: 1 }, [5000]])
      assert.equal((await putTarget(body)).status, 400, JSON.stringify(body));
    assert.equal(await db.collection("settings").countDocuments(), 0);
    const r = await putTarget({ monthlyRevenueTarget: 50000 });
    assert.equal(r.status, 200); assert.deepEqual(r.body, { monthlyRevenueTarget: 50000 });
    const doc = await db.collection("settings").findOne({ key: "sales" });
    assert.equal(doc.monthlyRevenueTarget, 50000); assert.equal(doc.updatedBy, "admin@qf.test");
    assert.equal((await get("/api/admin/dashboard")).body.target.target, 50000);
    assert.equal((await putTarget({ monthlyRevenueTarget: null })).status, 200);
    assert.equal((await get("/api/admin/dashboard")).body.target.target, null);
    // the store switch document is untouched
    assert.equal(await db.collection("settings").countDocuments({ key: "store" }), 0);
  });

  it("D5b nudge signature: default Rohit → PUT validates/trims → used in the nudge → target kept → null resets", async () => {
    assert.deepEqual((await get("/api/admin/nudge-signature")).body, { nudgeSignature: "Rohit", default: "Rohit" });
    await putTarget({ monthlyRevenueTarget: 70000 });
    for (const body of [{}, { nudgeSignature: "" }, { nudgeSignature: "   " }, { nudgeSignature: 5 }, { nudgeSignature: "A\nB" },
      { nudgeSignature: "x".repeat(41) }, { nudgeSignature: "Priya", x: 1 }, ["Priya"]])
      assert.equal((await putSig(body)).status, 400, JSON.stringify(body));
    const r = await putSig({ nudgeSignature: "  Priya S  " });
    assert.equal(r.status, 200); assert.deepEqual(r.body, { nudgeSignature: "Priya S", default: "Rohit" });
    const doc = await db.collection("settings").findOne({ key: "sales" });
    assert.equal(doc.nudgeSignature, "Priya S"); assert.equal(doc.monthlyRevenueTarget, 70000, "target untouched"); assert.equal(doc.updatedBy, "admin@qf.test");
    // a guest whose last order was 3 days ago (typed in lower case)
    await db.collection("orders").insertOne({ orderNumber: "QF-150", guestName: "sita route", guestPhone: "9123400009", items: [{ productId: H.IDS.product(2), name: "Test Product 2", slug: "test-product-2", quantity: 1, price: 102 }],
      subtotal: 102, deliveryCharge: 50, total: 152, deliveryAddress: "x", city: "Pune", deliverySlot: "Wednesday", status: "delivered", source: "website",
      createdAt: new Date(`${R.addDays(today(), -3)}T12:00:00+05:30`), updatedAt: new Date() });
    const W4 = `from=${R.addDays(today(), -3)}&to=${today()}`;
    const guest = (await get(`/api/admin/dashboard?${W4}`)).body.customers.find(c => c.name === "sita route");
    const url = (await get(`/api/admin/dashboard/customer/${guest.key}?${W4}`)).body.nudgeUrl;
    const txt = new URL(url).searchParams.get("text");
    assert.ok(txt.endsWith("\n\nPriya S\nQualiFresh"));
    assert.ok(txt.startsWith("Hi Sita! 👋\n\n")); assert.ok(txt.includes("It's been 3 days since"));
    await db.collection("orders").deleteOne({ orderNumber: "QF-150" });
    assert.equal((await putSig({ nudgeSignature: null })).body.nudgeSignature, "Rohit");
    assert.equal((await db.collection("settings").findOne({ key: "sales" })).nudgeSignature, undefined);
    assert.equal((await get("/api/admin/nudge-signature")).body.nudgeSignature, "Rohit");
    await putTarget({ monthlyRevenueTarget: null });
  });

  it("D6 old routes still answer as before", async () => {
    assert.equal((await get("/api/orders/analytics")).status, 200);
    assert.equal((await get("/api/admin/users/stats")).status, 200);
    assert.equal((await get("/api/admin/users")).status, 200);
  });

  it("D7 5,000 orders: the dashboard answers in under 3 s", async () => {
    const t = today(), docs = [];
    for (let i = 0; i < 5000; i++) docs.push({
      orderNumber: `QF-${2000 + i}`, guestName: `Bulk ${i % 700}`, guestPhone: `97${String(i % 700).padStart(8, "0")}`,
      items: [{ productId: H.IDS.product(i % 10), name: `Test Product ${i % 10}`, slug: `test-product-${i % 10}`, quantity: 1 + (i % 4), price: 100 + (i % 10) }],
      subtotal: 100, deliveryCharge: 50, total: 150, deliveryAddress: "x", city: ["Pune", "Mumbai", "Thane"][i % 3], deliverySlot: "Saturday",
      status: i % 17 ? "delivered" : "cancelled", source: "website", createdAt: new Date(`${R.addDays(t, -(i % 120))}T09:00:00+05:30`),
    });
    await db.collection("orders").insertMany(docs);
    const t0 = Date.now();
    const r = await get("/api/admin/dashboard?preset=last90");
    const ms = Date.now() - t0;
    assert.equal(r.status, 200); assert.ok(ms < 3000, `took ${ms} ms`);
    assert.ok(r.body.kpis.orders.value > 3000);
  });
});
