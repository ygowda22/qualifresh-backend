// Delivery slots: config, upcoming dates (India time), validation, and the order routes.
// Calendar/validation tests always run; API tests need a LOCAL test MongoDB:
//   TEST_MONGO_URL=mongodb://127.0.0.1:27027 npm test
const { describe, it, before, after } = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const H = require("./helpers/apiHarness");
const D = require("../dist/config/delivery");

const cfg = D.DEFAULT_DELIVERY_CONFIG;
// an instant that is `hh:mm` India time on `iso` (IST = UTC+5:30)
const ist = (iso, hh = 10, mm = 0) => new Date(Date.parse(`${iso}T00:00:00Z`) + ((hh * 60 + mm) - 330) * 60000);
const up = now => D.upcomingSlots(cfg, now).map(s => `${s.key} ${s.date}`);

describe("delivery config", () => {
  it("Wednesday + Saturday, India time, no windows yet; read through getDeliveryConfig()", async () => {
    const c = await D.getDeliveryConfig();
    assert.equal(c.timeZone, "Asia/Kolkata");
    assert.deepEqual(c.days.map(d => [d.key, d.label, d.weekday, d.window]), [["wednesday", "Wednesday", 3, ""], ["saturday", "Saturday", 6, ""]]);
  });
});

describe("upcoming dates — never today, never past, sorted", () => {
  const W1 = ["wednesday 2026-12-02", "saturday 2026-12-05"], W2 = ["saturday 2026-12-05", "wednesday 2026-12-09"], W3 = ["wednesday 2026-12-09", "saturday 2026-12-12"];
  for (const [day, want] of [["2026-11-29", W1], ["2026-11-30", W1], ["2026-12-01", W1], ["2026-12-02", W2], ["2026-12-03", W2], ["2026-12-04", W2], ["2026-12-05", W3]])
    it(`ordering on ${day}`, () => { for (const [h, m] of [[0, 0], [10, 0], [23, 59]]) assert.deepEqual(up(ist(day, h, m)), want, `${day} ${h}:${m}`); });
  it("the day starts at midnight India time (not UTC): Tue 23:59 IST still offers Wed; Wed 00:00 IST rolls on", () => {
    assert.deepEqual(up(ist("2026-12-01", 23, 59)), W1);
    assert.deepEqual(up(ist("2026-12-02", 0, 0)), W2);   // = 2026-12-01T18:30Z — still Tuesday in UTC
  });
  it("month and year ends", () => {
    assert.deepEqual(up(ist("2026-12-30")), ["saturday 2027-01-02", "wednesday 2027-01-06"]); // Wed 30 Dec is not offered
    assert.deepEqual(up(ist("2026-12-31")), ["saturday 2027-01-02", "wednesday 2027-01-06"]);
    assert.deepEqual(up(ist("2027-01-01")), ["saturday 2027-01-02", "wednesday 2027-01-06"]);
    assert.deepEqual(up(ist("2027-01-02")), ["wednesday 2027-01-06", "saturday 2027-01-09"]);
    assert.deepEqual(up(ist("2026-11-28")), ["wednesday 2026-12-02", "saturday 2026-12-05"]);
    assert.deepEqual(up(ist("2028-02-28")), ["wednesday 2028-03-01", "saturday 2028-03-04"]); // Mon 28 Feb 2028 (leap) → Wed 1 Mar
  });
  it("English text", () => {
    assert.equal(D.slotText("Wednesday", "2026-12-02"), "Wednesday, 2 Dec 2026");
    assert.equal(D.slotText("Saturday", "2027-01-02", "9am–1pm"), "Saturday, 2 Jan 2027 (9am–1pm)");
    assert.equal(D.slotText("Wednesday"), "Wednesday");
  });
});

describe("stored / translated day names → day key", () => {
  it("every value found in the live database maps to English", () => {
    const m = { "Wednesday": "wednesday", "Saturday": "saturday", "수요일": "wednesday", "토요일": "saturday", "Mercredi": "wednesday",
      "Saturday  周六": "saturday", "Wednesday  周三": "wednesday", "Saturday  星期六": "saturday", "Samedi": "saturday", "水曜日": "wednesday" };
    for (const [text, key] of Object.entries(m)) assert.equal(D.dayKeyFromText(text, cfg), key, text);
  });
  it("Hindi and other languages; unknown or non-delivery days → null", () => {
    assert.equal(D.dayKeyFromText("बुधवार", cfg), "wednesday");
    assert.equal(D.dayKeyFromText("शनिवार", cfg), "saturday");
    assert.equal(D.dayKeyFromText("周六", cfg), "saturday");
    for (const t of ["Friday", "Vendredi", "", null, undefined, "tomorrow"]) assert.equal(D.dayKeyFromText(t, cfg), null, String(t));
  });
});

describe("server-side slot check (never trusts the client)", () => {
  const now = ist("2026-11-29", 21, 0); // Sun 29 Nov, 9 pm India time
  const chk = b => D.resolveDeliverySlot(b, now);
  it("accepts the next date of each delivery day; stores key, date and the English label", async () => {
    assert.deepEqual(await chk({ deliveryDay: "wednesday", deliveryDate: "2026-12-02" }), { ok: true, slot: { deliveryDay: "wednesday", deliveryDate: "2026-12-02", deliverySlot: "Wednesday" } });
    assert.deepEqual((await chk({ deliveryDay: "saturday", deliveryDate: "2026-12-05", deliverySlot: "Samedi" })).slot, { deliveryDay: "saturday", deliveryDate: "2026-12-05", deliverySlot: "Saturday" });
  });
  it("rejects today, past, wrong weekday, non-delivery day, invalid and far-future dates — with clear messages", async () => {
    const cases = [
      [{ deliveryDay: "wednesday", deliveryDate: "2026-11-25" }, "DELIVERY_DATE_PASSED", /has passed/],
      [{ deliveryDay: "saturday", deliveryDate: "2026-11-28" }, "DELIVERY_DATE_PASSED", /has passed/],
      [{ deliveryDay: "wednesday", deliveryDate: "2026-12-03" }, "DELIVERY_DATE_INVALID", /not a Wednesday/],
      [{ deliveryDay: "friday", deliveryDate: "2026-12-04" }, "DELIVERY_DAY_INVALID", /deliver on/],
      [{ deliveryDay: "Mercredi", deliveryDate: "2026-12-02" }, "DELIVERY_DAY_INVALID", /deliver on/],
      [{ deliveryDay: "wednesday", deliveryDate: "2026-02-30" }, "DELIVERY_DATE_INVALID", /choose a delivery date/],
      [{ deliveryDay: "wednesday", deliveryDate: "2.12.2026" }, "DELIVERY_DATE_INVALID", /choose a delivery date/],
      [{ deliveryDay: "wednesday" }, "DELIVERY_DATE_INVALID", /choose a delivery date/],
      [{ deliveryDay: "wednesday", deliveryDate: "2026-12-09" }, "DELIVERY_DATE_INVALID", /upcoming delivery dates/],
      [{ deliverySlot: "Friday" }, "DELIVERY_DAY_INVALID", /choose a delivery slot/],
    ];
    for (const [b, code, msg] of cases) { const r = await chk(b); assert.equal(r.ok, false, JSON.stringify(b)); assert.equal(r.status, 400); assert.equal(r.body.code, code, JSON.stringify(b)); assert.match(r.body.message, msg); }
    // a slot chosen on Tuesday night, submitted after midnight (Wednesday) → passed
    const r = await D.resolveDeliverySlot({ deliveryDay: "wednesday", deliveryDate: "2026-12-02" }, ist("2026-12-02", 0, 5));
    assert.equal(r.body.code, "DELIVERY_DATE_PASSED"); assert.equal(r.body.message, "This delivery date has passed — please choose another.");
  });
  it("old-format requests (day text only, incl. translations) get that day's next date", async () => {
    for (const [text, want] of [["Wednesday", ["wednesday", "2026-12-02", "Wednesday"]], ["Saturday", ["saturday", "2026-12-05", "Saturday"]], ["Mercredi", ["wednesday", "2026-12-02", "Wednesday"]], ["토요일", ["saturday", "2026-12-05", "Saturday"]]]) {
      const r = await chk({ deliverySlot: text });
      assert.deepEqual([r.slot.deliveryDay, r.slot.deliveryDate, r.slot.deliverySlot], want, text);
    }
  });
});

const MONGO = process.env.TEST_MONGO_URL;
describe("order routes + GET /api/delivery-slots (needs TEST_MONGO_URL)", { skip: !MONGO && "set TEST_MONGO_URL to a local test MongoDB" }, () => {
  let api, conn, db, base;
  const dbName = `qf_test_delivery_${process.pid}`;
  const item = { productId: String(H.IDS.product(2)), name: "Test Product 2", slug: "test-product-2", quantity: 1, price: 102 };
  const web = extra => ({ items: [item], subtotal: 102, deliveryCharge: 50, total: 152, deliveryAddress: "1 Test Street", city: "Pune", guestName: "G", guestPhone: "9876500000", ...extra });
  const wa = extra => ({ items: [item], subtotal: 102, deliveryCharge: 50, total: 152, address: "6 WA Road", city: "Pune", name: "WA", phone: "9876522222", ...extra });
  const next = key => D.upcomingSlots(cfg).find(s => s.key === key);
  const byNumber = n => db.collection("orders").findOne({ orderNumber: n });

  before(async () => {
    conn = await H.seed(MONGO, dbName); db = conn.db;
    api = await H.startApi({ distDir: path.join(__dirname, "..", "dist"), mongoUrl: MONGO, dbName, port: 4300 + (process.pid % 200) });
    base = api.base;
  });
  after(async () => { await api?.stop(); await db?.dropDatabase(); await conn?.close(); });

  it("GET /api/delivery-slots: public, read-only config", async () => {
    const r = await H.call(base, "GET", "/api/delivery-slots");
    assert.equal(r.status, 200);
    assert.deepEqual(r.body, { timeZone: "Asia/Kolkata", days: [{ key: "wednesday", label: "Wednesday", weekday: 3, window: "" }, { key: "saturday", label: "Saturday", weekday: 6, window: "" }] });
    assert.equal((await H.call(base, "POST", "/api/delivery-slots", { body: {} })).status, 404);
  });

  it("website order: key + date saved, deliverySlot is the English label, response unchanged", async () => {
    const s = next("saturday");
    const r = await H.call(base, "POST", "/api/orders", { body: web({ deliveryDay: "saturday", deliveryDate: s.date, deliverySlot: "Samedi" }) });
    // guest order: + reviewToken (customer reviews, 09-12-2026); everything else unchanged
    assert.equal(r.status, 201); assert.deepEqual(Object.keys(r.body).sort(), ["orderId", "orderNumber", "reviewToken", "success"]);
    const o = await byNumber(r.body.orderNumber);
    assert.deepEqual([o.deliveryDay, o.deliveryDate, o.deliverySlot, o.deliveryWindow], ["saturday", s.date, "Saturday", undefined]);
  });

  it("WhatsApp order: saved the same way; message has the English day + date", async () => {
    const s = next("wednesday");
    const r = await H.call(base, "POST", "/api/whatsapp-order", { body: wa({ deliveryDay: "wednesday", deliveryDate: s.date }) });
    assert.equal(r.status, 201);
    const o = await byNumber(r.body.orderNumber);
    assert.deepEqual([o.deliveryDay, o.deliveryDate, o.deliverySlot], ["wednesday", s.date, "Wednesday"]);
    assert.match(decodeURIComponent(r.body.whatsappMessageUrl.split("text=")[1]), new RegExp(`\\nDelivery Slot: ${D.slotText("Wednesday", s.date).replace(/[()]/g, "\\$&")}$`));
  });

  it("past / today / non-delivery day → 400 with a clear message, nothing saved (both routes)", async () => {
    const before = await db.collection("orders").countDocuments();
    const today = D.todayIn("Asia/Kolkata");
    for (const [route, mk] of [["/api/orders", web], ["/api/whatsapp-order", wa]]) {
      for (const [b, code] of [[{ deliveryDay: "wednesday", deliveryDate: "2026-11-25" }, "DELIVERY_DATE_PASSED"], [{ deliveryDay: D.weekdayOf(today) === 3 ? "wednesday" : "saturday", deliveryDate: today }, null], [{ deliveryDay: "friday", deliveryDate: "2026-12-04" }, "DELIVERY_DAY_INVALID"], [{ deliverySlot: "Friday" }, "DELIVERY_DAY_INVALID"]]) {
        const r = await H.call(base, "POST", route, { body: mk(b) });
        assert.equal(r.status, 400, `${route} ${JSON.stringify(b)}`);
        if (code) assert.equal(r.body.code, code);
        assert.ok(r.body.message && !/undefined/.test(r.body.message));
      }
      const r = await H.call(base, "POST", route, { body: mk({}) });
      assert.deepEqual([r.status, r.body.message], [400, "Missing required fields"]);
    }
    assert.equal(await db.collection("orders").countDocuments(), before);
  });

  it("old-format requests (tabs open across the release) still work and get the next date", async () => {
    for (const [route, mk] of [["/api/orders", web], ["/api/whatsapp-order", wa]]) {
      for (const [text, key, label] of [["Wednesday", "wednesday", "Wednesday"], ["수요일", "wednesday", "Wednesday"], ["Samedi", "saturday", "Saturday"]]) {
        const r = await H.call(base, "POST", route, { body: mk({ deliverySlot: text }) });
        assert.equal(r.status, 201, `${route} ${text}`);
        const o = await byNumber(r.body.orderNumber);
        assert.deepEqual([o.deliveryDay, o.deliveryDate, o.deliverySlot], [key, next(key).date, label]);
      }
    }
  });
});
