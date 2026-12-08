// ═══════════════════════════════════════════════════════════
//  Admin sales dashboard — the maths. Pure functions (no database), so they can be unit-tested.
//  The route (routes/adminDashboard.ts) reads orders, users and products once and calls buildReport.
//
//  Rules (agreed with the owner, 05-12-2026):
//   • Order date = orderedAt (admin-entered) else createdAt, as an India calendar date.
//   • Revenue = subtotal of non-cancelled orders (no delivery fees). With a product filter, only that
//     product's line amounts (price × weightKg when weighed, else price × quantity).
//   • Orders / AOV / customers exclude cancelled orders; the status counts include every status.
//   • One customer = one 10-digit phone (account orders → the account's phone; guests → guestPhone);
//     no usable phone → the account, else a one-off customer for that order (no Nudge).
//   • "New" = the customer's first ever non-cancelled order falls in the period (any city);
//     repeat rate = period customers who ordered before the period ÷ period customers.
//   • Previous period = the same number of days just before (weeks shift 7 days; "this month" →
//     the same days of last month, clipped to its end).
//   • City: config/cities.ts — case-insensitive "contains" match on each city's aliases; no match → "other".
//     Rows show that list's name ("Pune", "Mumbai", "Other"), never the typed text (e.g. "pune 411001" → "Pune").
//   • Click filters (06-12-2026): day (one chart bar: a day, or a week via dayTo), status, category,
//     product, customer. Category works like product (only its lines count; never both). Each chart
//     ignores its OWN click filter (it keeps showing every bar/slice/row, the picked one highlighted);
//     everything else applies every filter.
// ═══════════════════════════════════════════════════════════
import { createHash } from "crypto";
import { todayIn, upcomingSlots, isRealDate, type DeliveryConfig } from "../config/delivery";
import { linePaise } from "../config/pricing";
import { CITY_CONFIG, OTHER_CITY, cityKeyOf, cityLabel } from "../config/cities";

// ── calendar helpers ("YYYY-MM-DD", India dates) ───────────────────────────
const DAY_NAMES = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const utc = (iso: string) => new Date(`${iso}T00:00:00Z`);
export const addDays = (iso: string, n: number) => { const d = utc(iso); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
export const daysBetween = (a: string, b: string) => Math.round((utc(b).getTime() - utc(a).getTime()) / 864e5);
const weekday = (iso: string) => utc(iso).getUTCDay();
const mondayOf = (iso: string) => addDays(iso, -((weekday(iso) + 6) % 7));
const lastDayOfMonth = (y: number, m0: number) => new Date(Date.UTC(y, m0 + 1, 0)).getUTCDate();
/** "Wednesday 9 Dec" */
export const dayDateText = (iso: string) => { const d = utc(iso); return `${DAY_NAMES[d.getUTCDay()]} ${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]}`; };

// ── inputs ─────────────────────────────────────────────────────────────────
export type Status = "pending" | "confirmed" | "out_for_delivery" | "delivered" | "cancelled";
export const STATUSES: Status[] = ["pending", "confirmed", "out_for_delivery", "delivered", "cancelled"];
export interface RawLine { productId?: unknown; name?: string; quantity?: number; price?: number; weightKg?: number | null }
export interface RawOrder {
  _id: unknown; orderNumber?: string; user?: unknown; guestName?: string; guestPhone?: string; nameEnglish?: string;
  items?: RawLine[]; subtotal?: number; city?: string; status?: string;
  deliveryDay?: string; deliveryDate?: string; deliverySlot?: string;
  createdAt?: Date | string; orderedAt?: Date | string | null;
}
export interface RawUser { _id: unknown; name?: string; phone?: string; city?: string }
export interface RawProduct { _id: unknown; name?: string; unit?: string; priceUnit?: string; category?: string }
export interface RawCategory { key?: string; label?: string }

export const PRESETS = ["thisWeek", "lastWeek", "last30", "thisMonth", "last90"] as const;
export type Preset = typeof PRESETS[number];
/** City filter values: "all", each configured city key, "other". */
export const cityFilterKeys = () => ["all", ...CITY_CONFIG.map(c => c.key), OTHER_CITY.key];
export type CityFilter = string;
/** City filter options for the dashboard (built from the config list + Other). */
export const cityOptions = () => [...CITY_CONFIG.map(c => ({ key: c.key, label: c.label })), { key: OTHER_CITY.key, label: OTHER_CITY.label }];
export const KPI_LISTS = ["revenue", "orders", "aov", "customers", "new", "repeat"] as const;
export type KpiList = typeof KPI_LISTS[number];

export interface Range { from: string; to: string; days: number }
export interface Filters {
  period: Range; previous: Range; preset: Preset | "custom"; city: CityFilter; product: string | null;
  day: { from: string; to: string } | null; status: Status | null; category: string | null; customer: string | null;
}
/** The click filters; a chart passes its own one in `skip` so it keeps showing all its bars. */
export type Dim = "day" | "status" | "product" | "category" | "customer";

// Tunables (agreed defaults)
export const FEW_ORDERS = 10;            // under this many orders in the period → "% may swing"
export const WIN_BACK_MIN_ORDERS = 3;    // regulars: 3+ non-cancelled orders ever …
export const WIN_BACK_QUIET_DAYS = 21;   // … and none in the last 21 days
export const MOVER_MIN_UNITS = 3;        // drop/rise insight only with ≥3 units in either period
export const RECENT_ORDERS = 50;
export const LIST_LIMIT = 50;            // win-back / repeat-customer rows
export const MAX_CUSTOM_DAYS = 731;
export const PACKING_STATUSES: Status[] = ["pending", "confirmed", "out_for_delivery"];

// ── period ──────────────────────────────────────────────────────────────────
const range = (from: string, to: string): Range => ({ from, to, days: daysBetween(from, to) + 1 });

/** Period and previous period for a preset, relative to `today` (India date). */
export function presetRange(preset: Preset, today: string): { period: Range; previous: Range } {
  const mon = mondayOf(today);
  switch (preset) {
    case "thisWeek": return { period: range(mon, today), previous: range(addDays(mon, -7), addDays(today, -7)) };
    case "lastWeek": return { period: range(addDays(mon, -7), addDays(mon, -1)), previous: range(addDays(mon, -14), addDays(mon, -8)) };
    case "last30": return { period: range(addDays(today, -29), today), previous: range(addDays(today, -59), addDays(today, -30)) };
    case "last90": return { period: range(addDays(today, -89), today), previous: range(addDays(today, -179), addDays(today, -90)) };
    case "thisMonth": {
      const y = +today.slice(0, 4), m0 = +today.slice(5, 7) - 1, day = +today.slice(8, 10);
      const py = m0 === 0 ? y - 1 : y, pm0 = m0 === 0 ? 11 : m0 - 1;
      const pFrom = `${py}-${String(pm0 + 1).padStart(2, "0")}-01`;
      const pTo = `${pFrom.slice(0, 8)}${String(Math.min(day, lastDayOfMonth(py, pm0))).padStart(2, "0")}`;
      return { period: range(today.slice(0, 8) + "01", today), previous: range(pFrom, pTo) };
    }
  }
}

/** A custom From/To: the equal-length period just before it. */
export function customRange(from: string, to: string): { period: Range; previous: Range } {
  const p = range(from, to);
  return { period: p, previous: range(addDays(from, -p.days), addDays(from, -1)) };
}

type Parsed = { ok: true; filters: Filters } | { ok: false; message: string };
const one = (v: unknown) => (Array.isArray(v) ? v[0] : v);
/** isRealDate, but false (not a throw) for impossible months like 2026-13-01. */
const realDate = (v: string) => { try { return isRealDate(v); } catch { return false; } };

/** Reads ?preset= | ?from=&to=, ?city=, ?product=, ?category=, ?day=[&dayTo=], ?status=, ?customer=
 *  (defaults: last 30 days, all cities, no click filters). */
export function parseFilters(q: Record<string, unknown>, today: string): Parsed {
  const preset = one(q.preset), from = one(q.from), to = one(q.to), city = one(q.city) ?? "all", product = one(q.product);
  const category = one(q.category), day = one(q.day), dayTo = one(q.dayTo), status = one(q.status), customer = one(q.customer);
  const set = (v: unknown) => v !== undefined && v !== "";
  if (typeof city !== "string" || !cityFilterKeys().includes(city)) return { ok: false, message: `city must be one of ${cityFilterKeys().join(", ")}` };
  if (set(product) && !(typeof product === "string" && /^[0-9a-f]{24}$/i.test(product)))
    return { ok: false, message: "product must be a product id" };
  if (set(category) && !(typeof category === "string" && /^[a-z0-9_-]{1,60}$/i.test(category))) return { ok: false, message: "category must be a category key" };
  if (set(product) && set(category)) return { ok: false, message: "Send either product or category, not both" };
  if (set(status) && !(STATUSES as unknown[]).includes(status)) return { ok: false, message: `status must be one of ${STATUSES.join(", ")}` };
  if (set(customer) && !(typeof customer === "string" && /^[0-9a-f]{16,40}$/.test(customer))) return { ok: false, message: "customer must be a customer key" };
  let dayF: Filters["day"] = null;
  if (set(day) || set(dayTo)) {
    const a = day, b = set(dayTo) ? dayTo : day;
    if (typeof a !== "string" || typeof b !== "string" || !realDate(a) || !realDate(b) || a > b || daysBetween(a, b) > 6)
      return { ok: false, message: "day (and dayTo) must be dates (YYYY-MM-DD), at most 7 days" };
    dayF = { from: a, to: b };
  }
  let r: { period: Range; previous: Range }, p: Preset | "custom";
  if (from !== undefined || to !== undefined) {
    if (preset !== undefined) return { ok: false, message: "Send either preset or from/to, not both" };
    if (typeof from !== "string" || typeof to !== "string" || !realDate(from) || !realDate(to)) return { ok: false, message: "from and to must be dates (YYYY-MM-DD)" };
    if (from > to) return { ok: false, message: "from must be on or before to" };
    if (from < "2020-01-01") return { ok: false, message: "from is too early" };
    if (daysBetween(from, to) + 1 > MAX_CUSTOM_DAYS) return { ok: false, message: `A custom period can be at most ${MAX_CUSTOM_DAYS} days` };
    r = customRange(from, to); p = "custom";
  } else {
    const pr = preset ?? "last30";
    if (!(PRESETS as readonly unknown[]).includes(pr)) return { ok: false, message: `preset must be one of ${PRESETS.join(", ")}` };
    p = pr as Preset; r = presetRange(p, today);
  }
  return { ok: true, filters: {
    ...r, preset: p, city: city as CityFilter, product: set(product) ? String(product).toLowerCase() : null,
    day: dayF, status: set(status) ? (status as Status) : null, category: set(category) ? String(category) : null, customer: set(customer) ? String(customer) : null,
  } };
}

// ── normalising ─────────────────────────────────────────────────────────────
/** 10-digit Indian mobile: digits only, a leading 91 removed from 12 digits; "" if not usable. */
export function normPhone(p: unknown): string {
  let d = String(p ?? "").replace(/\D/g, "");
  if (d.length === 12 && d.startsWith("91")) d = d.slice(2);
  return d.length === 10 ? d : "";
}
/** City key of an order's free-text city (config/cities.ts), or "other". */
export function cityBucket(city: unknown): string {
  return cityKeyOf(city);
}
/** The unit a quantity is counted in — same rule as the admin Orders list (frontend orderItemText.countUnit). */
const PACK_SIZE_UNITS = new Set(["g", "gm", "gms", "gram", "grams", "ml", "l", "ltr", "litre", "liter"]);
export function countUnit(p?: RawProduct | null): string {
  if (!p) return "";
  const u = String(p.unit || "").trim().toLowerCase();
  if (p.priceUnit === "per_kg") return u === "kg" ? "kg" : "pc";
  if (!u) return "pc";
  if (PACK_SIZE_UNITS.has(u)) return "pkt";
  if (u === "pt" || u === "punnet") return /\bpots?\b/i.test(p.name || "") ? "pc" : "punnet";
  return u;
}
const round2 = (n: number) => Math.round(n * 100) / 100;
const kgText = (n: number) => (Math.round(n * 100) / 100).toFixed(2);
/** "12 pkt" · "3 pc · 4.25 kg weighed" */
export function qtyText(quantity: number, unit: string, weighedKg: number): string {
  return `${quantity}${unit ? " " + unit : ""}${weighedKg > 0 ? ` · ${kgText(weighedKg)} kg weighed` : ""}`;
}
const firstName = (name: string) => (name.trim().split(/\s+/)[0] || "there");

// ── prepared data ───────────────────────────────────────────────────────────
interface Line { pid: string; name: string; qty: number; amount: number; weightKg: number; cat: string }
export interface Ord {
  id: string; no: string; date: string; city: string; bucket: string; status: Status; // city = list name of bucket
  subtotal: number; lines: Line[]; cust: string; deliveryDay: string; deliveryDate: string; deliverySlot: string;
}
export interface Cust {
  raw: string; key: string; phone: string; name: string; account: boolean;
  nameEnglish: string;    // admin display only ("" = show the name once); `name` (as typed) is used for the nudge
  nameCorrection: { by: string; at: Date } | null;
  nameEnStored: string;   // guests: English name stored on the order whose name is used
  first: string | null;   // first non-cancelled order date, any city
  ords: Ord[];            // every order (all statuses), oldest first
}
export interface Prepared { orders: Ord[]; customers: Map<string, Cust>; byKey: Map<string, Cust>; products: Map<string, RawProduct>; categories: { key: string; label: string }[] }

/** Opaque URL key for a customer (the route passes an HMAC with the server secret). */
export type Keyer = (raw: string) => string;
export const defaultKeyer: Keyer = raw => createHash("sha256").update(raw).digest("hex").slice(0, 16);

// Same result as todayIn(), with one cached formatter (building one per order is slow at thousands).
const fmtCache = new Map<string, Intl.DateTimeFormat>();
function indiaDate(tz: string, d: Date): string {
  let f = fmtCache.get(tz);
  if (!f) { f = new Intl.DateTimeFormat("en-GB", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit" }); fmtCache.set(tz, f); }
  let y = "", m = "", day = "";
  for (const p of f.formatToParts(d)) { if (p.type === "year") y = p.value; else if (p.type === "month") m = p.value; else if (p.type === "day") day = p.value; }
  return `${y}-${m}-${day}`;
}
const dateOf = (o: RawOrder, tz: string) => { const d = o.orderedAt || o.createdAt; return d && !isNaN(new Date(d).getTime()) ? indiaDate(tz, new Date(d)) : ""; };

/** English names for the admin display: converter + admin corrections by 10-digit mobile. Without it, nameEnglish = "". */
export interface NameOptions {
  english: (name: string) => string;
  corrections: Map<string, { nameEnglish: string; by: string; at: Date }>;
}

export function prepare(rawOrders: RawOrder[], users: RawUser[], products: RawProduct[], cfg: DeliveryConfig, keyer: Keyer = defaultKeyer, categories: RawCategory[] = [], names?: NameOptions): Prepared {
  const userById = new Map(users.map(u => [String(u._id), u]));
  const prodById = new Map(products.map(p => [String(p._id), p]));
  const orders: Ord[] = [];
  const customers = new Map<string, Cust>();
  const guestNameDate = new Map<string, string>();
  for (const o of rawOrders) {
    const date = dateOf(o, cfg.timeZone);
    if (!date) continue;
    const status = (STATUSES as string[]).includes(String(o.status)) ? (o.status as Status) : "pending";
    const id = String(o._id);
    const uid = o.user ? String(o.user) : "";
    const u = uid ? userById.get(uid) : undefined;
    const phone = normPhone(u?.phone) || normPhone(o.guestPhone);
    const raw = phone ? `p:${phone}` : uid ? `u:${uid}` : `o:${id}`;
    const lines: Line[] = (o.items || []).map(l => {
      const pid = l.productId ? String(l.productId) : `name:${String(l.name || "").trim().toLowerCase()}`;
      const qty = Number(l.quantity) || 0;
      const w = typeof l.weightKg === "number" ? l.weightKg : 0;
      const cat = String(prodById.get(pid)?.category || "");
      return { pid, name: String(l.name || ""), qty, amount: linePaise({ price: Number(l.price) || 0, quantity: qty, weightKg: typeof l.weightKg === "number" ? l.weightKg : undefined }) / 100, weightKg: w, cat };
    });
    const bucket = cityBucket(o.city);
    const ord: Ord = {
      id, no: String(o.orderNumber || ""), date, city: cityLabel(bucket), bucket, status,
      subtotal: Number(o.subtotal) || 0, lines, cust: raw,
      deliveryDay: String(o.deliveryDay || ""), deliveryDate: String(o.deliveryDate || ""), deliverySlot: String(o.deliverySlot || ""),
    };
    orders.push(ord);
    let c = customers.get(raw);
    if (!c) { c = { raw, key: keyer(raw), phone, name: "", account: false, nameEnglish: "", nameCorrection: null, nameEnStored: "", first: null, ords: [] }; customers.set(raw, c); }
    c.ords.push(ord);
    // Name: an account's name wins; otherwise the guest name on the latest order.
    if (u?.name) { c.name = String(u.name).trim(); c.account = true; }
    else if (!c.account && o.guestName && String(o.guestName).trim() && date >= (guestNameDate.get(raw) ?? "")) {
      c.name = String(o.guestName).trim(); guestNameDate.set(raw, date);
      c.nameEnStored = typeof o.nameEnglish === "string" ? o.nameEnglish.trim() : "";
    }
  }
  orders.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : a.no.localeCompare(b.no, "en", { numeric: true })));
  const byKey = new Map<string, Cust>();
  for (const c of customers.values()) {
    c.ords.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : a.no.localeCompare(b.no, "en", { numeric: true })));
    c.first = c.ords.find(x => x.status !== "cancelled")?.date ?? null;
    if (!c.name) c.name = "Customer";
    // English name: the admin's correction for the mobile → (guests) the stored one → converted now
    const fix = c.phone ? names?.corrections.get(c.phone) : undefined;
    if (fix?.nameEnglish) { c.nameEnglish = fix.nameEnglish; c.nameCorrection = { by: fix.by, at: fix.at }; }
    else if (names) c.nameEnglish = (!c.account && c.nameEnStored) || names.english(c.name);
    byKey.set(c.key, c);
  }
  // Categories that have products (labels trimmed), in the Category collection's order.
  const used = new Set(products.map(p => String(p.category || "")).filter(Boolean));
  const cats = categories.filter(c => c.key && used.has(String(c.key))).map(c => ({ key: String(c.key), label: String(c.label || c.key).trim() }));
  for (const k of used) if (!cats.some(c => c.key === k)) cats.push({ key: k, label: k });
  return { orders, customers, byKey, products: prodById, categories: cats };
}

// ── helpers over a filtered set ─────────────────────────────────────────────
const live = (o: Ord) => o.status !== "cancelled";
const inRange = (o: Ord, r: Range) => o.date >= r.from && o.date <= r.to;
const cityOk = (o: Ord, city: CityFilter) => city === "all" || o.bucket === city;
/** Which order lines count: only the product's / category's lines when one is picked (null = every line). */
type LinePred = ((l: Line) => boolean) | null;
function linePred(f: Filters, skip: Dim[] = []): LinePred {
  if (f.product && !skip.includes("product")) { const pid = f.product; return l => l.pid === pid; }
  if (f.category && !skip.includes("category")) { const cat = f.category; return l => l.cat === cat; }
  return null;
}
/** Revenue an order counts for: subtotal, or only the counted lines. */
const amountOf = (o: Ord, lp: LinePred) => (lp ? round2(o.lines.filter(lp).reduce((s, l) => s + l.amount, 0)) : o.subtotal);
const pct = (now: number, before: number) => (before > 0 ? round2(((now - before) / before) * 100) : null);

/** Orders in range `r` matching City + every click filter except those in `skip` (all statuses). */
function selectOrders(P: Prepared, f: Filters, r: Range, skip: Dim[] = []) {
  const lp = linePred(f, skip);
  const day = skip.includes("day") ? null : f.day, status = skip.includes("status") ? null : f.status;
  const cust = !skip.includes("customer") && f.customer ? P.byKey.get(f.customer)?.raw ?? "\u0000none" : null;
  return P.orders.filter(o => inRange(o, r) && cityOk(o, f.city) && (!lp || o.lines.some(lp))
    && (!day || (o.date >= day.from && o.date <= day.to)) && (!status || o.status === status) && (!cust || o.cust === cust));
}

function kpiBlock(P: Prepared, f: Filters, r: Range, skip: Dim[] = []) {
  const all = selectOrders(P, f, r, skip);
  const lp = linePred(f, skip);
  const orders = all.filter(live);
  const revenue = round2(orders.reduce((s, o) => s + amountOf(o, lp), 0));
  const custs = new Set(orders.map(o => o.cust));
  let fresh = 0;
  for (const k of custs) { const c = P.customers.get(k)!; if (c.first && c.first >= r.from && c.first <= r.to) fresh++; }
  const returning = custs.size - fresh;
  return { all, orders, lp, revenue, count: orders.length, aov: orders.length ? round2(revenue / orders.length) : 0, customers: custs, fresh, returning };
}

interface ProdAgg { id: string; name: string; quantity: number; weighedKg: number; revenue: number; orders: number }
function productAgg(P: Prepared, orders: Ord[], lp: LinePred): Map<string, ProdAgg> {
  const m = new Map<string, ProdAgg>();
  for (const o of orders) {
    const seen = new Set<string>();
    for (const l of o.lines) {
      if (lp && !lp(l)) continue;
      let a = m.get(l.pid);
      if (!a) { a = { id: l.pid, name: String(P.products.get(l.pid)?.name || l.name || "").trim() || "Unknown product", quantity: 0, weighedKg: 0, revenue: 0, orders: 0 }; m.set(l.pid, a); }
      a.quantity += l.qty; a.weighedKg = round2(a.weighedKg + l.weightKg); a.revenue = round2(a.revenue + l.amount);
      if (!seen.has(l.pid)) { a.orders++; seen.add(l.pid); }
    }
  }
  return m;
}
function productRow(P: Prepared, a: ProdAgg, total: number) {
  const unit = countUnit(P.products.get(a.id));
  return { ...a, category: String(P.products.get(a.id)?.category || ""), isProduct: /^[0-9a-f]{24}$/i.test(a.id), unit, qtyText: qtyText(a.quantity, unit, a.weighedKg), sharePct: total > 0 ? round2((a.revenue / total) * 100) : 0 };
}

/** The usual items: top 2 products by number of orders, among products ordered in at least 2 orders. */
function usualItems(P: Prepared, c: Cust): string[] {
  const times = new Map<string, number>();
  for (const o of c.ords) if (live(o)) for (const pid of new Set(o.lines.map(l => l.pid))) times.set(pid, (times.get(pid) || 0) + 1);
  const name = (pid: string) => P.products.get(pid)?.name || c.ords.flatMap(o => o.lines).find(l => l.pid === pid)?.name || "";
  return [...times.entries()].filter(([, n]) => n >= 2).sort((a, b) => b[1] - a[1] || name(a[0]).localeCompare(name(b[0])))
    .slice(0, 2).map(([pid]) => name(pid).trim()).filter(Boolean);
}

/** 👋 written as an escape, so the source file's encoding can never change it (UTF-8 bytes F0 9F 91 8B). */
export const WAVE = "\u{1F44B}";
export const DEFAULT_NUDGE_SIGNATURE = "Rohit";
export const MAX_NUDGE_SIGNATURE = 40;

/** WhatsApp nudge text (the owner's exact wording). daysSince = whole days since the last non-cancelled order (India dates). */
export function nudgeText(name: string, daysSince: number, signature: string): string {
  const days = `${daysSince} day${daysSince === 1 ? "" : "s"}`;
  return [
    `Hi ${capitalLatin(firstName(name))}! ${WAVE}`,
    "",
    "We've missed you at QualiFresh!",
    "",
    `It's been ${days} since your last order, so we just wanted to check in and see if everything is okay, or if you have any feedback about our produce.`,
    "",
    "Looking forward to serving you again.",
    "Order anytime: https://qualifresh.in",
    "",
    signature.trim() || DEFAULT_NUDGE_SIGNATURE,
    "QualiFresh",
  ].join("\n");
}
/** First letter upper-case when it is a Latin letter ("arjun" → "Arjun", "émile" → "Émile"); other scripts as typed. */
function capitalLatin(word: string): string {
  const [first = "", ...rest] = Array.from(word);
  const up = first.toUpperCase();
  return /^\p{Script=Latin}$/u.test(first) && Array.from(up).length === 1 ? up + rest.join("") : word;
}
/** Days since the customer's last non-cancelled order (all cities), or null when there is none. */
function daysSinceLastLive(c: Cust, today: string): number | null {
  const last = [...c.ords].reverse().find(live)?.date;
  return last ? daysBetween(last, today) : null;
}
/** Nudge text, or null (no Nudge button) when there is no non-cancelled order or the last one is today. */
function nudgeFor(c: Cust, today: string, signature: string | undefined): string | null {
  const days = daysSinceLastLive(c, today);
  return days === null || days <= 0 ? null : nudgeText(c.name, days, signature ?? DEFAULT_NUDGE_SIGNATURE);
}
/** WhatsApp click-to-chat link: the WHOLE message through encodeURIComponent (UTF-8, so 👋 = %F0%9F%91%8B, line breaks = %0A).
 *  Not wa.me: its redirect to api.whatsapp.com turns 4-byte characters such as 👋 into "�" (%EF%BF%BD) — checked 08-12-2026.
 *  api.whatsapp.com/send directly keeps them and hands on to WhatsApp Web / the app. */
export const nudgeUrl = (phone: string, text: string) => `https://api.whatsapp.com/send?phone=91${phone}&text=${encodeURIComponent(text)}`;

/** Packing date: today if today is a delivery day, else the next delivery day. */
export function packingDate(cfg: DeliveryConfig, now: Date): string {
  const today = todayIn(cfg.timeZone, now);
  if (cfg.days.some(d => d.weekday === weekday(today))) return today;
  return upcomingSlots(cfg, now)[0]?.date ?? today;
}

function custSummary(c: Cust) {
  const lastOrder = [...c.ords].reverse().find(o => o.status !== "cancelled") || c.ords[c.ords.length - 1];
  return { key: c.key, name: c.name, nameEnglish: c.nameEnglish, city: lastOrder?.city || "", oneOff: c.raw.startsWith("o:") };
}

function orderRow(P: Prepared, o: Ord, lp: LinePred) {
  const c = P.customers.get(o.cust)!;
  return {
    id: o.id, orderNumber: o.no, date: o.date, customer: c.name, customerEnglish: c.nameEnglish, customerKey: c.key, city: o.city, status: o.status,
    amount: amountOf(o, lp), items: o.lines.reduce((s, l) => s + l.qty, 0),
    deliveryDay: o.deliveryDay, deliveryDate: o.deliveryDate, deliverySlot: o.deliverySlot,
  };
}

// ── the report ─────────────────────────────────────────────────────────────
export interface ReportOptions { cfg: DeliveryConfig; now: Date; monthlyTarget: number | null; nudgeSignature?: string }

export function buildReport(P: Prepared, f: Filters, opts: ReportOptions) {
  const { cfg, now } = opts;
  const today = todayIn(cfg.timeZone, now);
  const cur = kpiBlock(P, f, f.period), prev = kpiBlock(P, f, f.previous, ["day"]);
  const lp = cur.lp;
  const repeatRate = (b: typeof cur) => (b.customers.size ? round2((b.returning / b.customers.size) * 100) : null);
  const rr = repeatRate(cur), prr = repeatRate(prev);

  const kpis = {
    revenue: { value: cur.revenue, previous: prev.revenue, changePct: pct(cur.revenue, prev.revenue) },
    orders: { value: cur.count, previous: prev.count, changePct: pct(cur.count, prev.count) },
    aov: { value: cur.aov, previous: prev.aov, changePct: pct(cur.aov, prev.aov) },
    customers: { value: cur.customers.size, previous: prev.customers.size, changePct: pct(cur.customers.size, prev.customers.size), new: cur.fresh, previousNew: prev.fresh },
    repeatRate: { value: rr, previous: prr, changePts: rr !== null && prr !== null ? round2(rr - prr) : null, returning: cur.returning },
  };

  // Revenue over time (ignores the day filter: every bar stays, the picked one is highlighted).
  // Daily up to 31 days, else weekly (weeks start Monday; edges clipped to the period).
  const noDay = f.day ? kpiBlock(P, f, f.period, ["day"]) : cur;
  const daily = f.period.days <= 31;
  const buckets = new Map<string, { from: string; to: string; revenue: number; orders: number }>();
  for (let d = f.period.from; d <= f.period.to; d = addDays(d, daily ? 1 : 7 - ((weekday(d) + 6) % 7))) {
    const to = daily ? d : (addDays(mondayOf(d), 6) < f.period.to ? addDays(mondayOf(d), 6) : f.period.to);
    buckets.set(daily ? d : mondayOf(d), { from: d, to, revenue: 0, orders: 0 });
  }
  for (const o of noDay.orders) {
    const b = buckets.get(daily ? o.date : mondayOf(o.date));
    if (b) { b.revenue = round2(b.revenue + amountOf(o, lp)); b.orders++; }
  }

  // Orders by day of week (Monday first) — for the busiest-day insight
  const wk = [1, 2, 3, 4, 5, 6, 0].map(n => ({ day: DAY_NAMES[n], orders: 0, revenue: 0 }));
  for (const o of cur.orders) { const w = wk[(weekday(o.date) + 6) % 7]; w.orders++; w.revenue = round2(w.revenue + amountOf(o, lp)); }
  const busiest = cur.orders.length ? [...wk].sort((a, b) => b.orders - a.orders || b.revenue - a.revenue)[0] : null;

  // Status counts (every status, including cancelled; ignores the status filter)
  const statuses = STATUSES.map(s => ({ status: s, count: 0 }));
  for (const o of selectOrders(P, f, f.period, ["status"])) statuses[STATUSES.indexOf(o.status)].count++;

  // Products: ALL products, ignoring the product filter (the picked one is highlighted); a category
  // filter narrows them to that category.
  const prodBase = f.product ? kpiBlock(P, f, f.period, ["product"]) : cur;
  const pa = productAgg(P, prodBase.orders, prodBase.lp);
  const rows = [...pa.values()].map(a => productRow(P, a, prodBase.revenue));
  const byQuantity = [...rows].sort((a, b) => b.quantity - a.quantity || b.revenue - a.revenue || a.name.localeCompare(b.name));
  const byRevenue = [...rows].sort((a, b) => b.revenue - a.revenue || b.quantity - a.quantity || a.name.localeCompare(b.name));

  // Categories (the colour key): revenue per category, ignoring the product and category filters
  const catBase = f.product || f.category ? kpiBlock(P, f, f.period, ["product", "category"]) : cur;
  const catRev = new Map<string, number>();
  for (const o of catBase.orders) for (const l of o.lines) catRev.set(l.cat, round2((catRev.get(l.cat) || 0) + l.amount));
  const categories = P.categories.map(c => ({ ...c, revenue: catRev.get(c.key) || 0 }));

  // Customers: ALL customers in the period, ignoring the customer filter (the picked one is highlighted)
  const custBase = f.customer ? kpiBlock(P, f, f.period, ["customer"]) : cur;
  const perCust = new Map<string, { orders: number; revenue: number }>();
  for (const o of custBase.orders) { const v = perCust.get(o.cust) || { orders: 0, revenue: 0 }; v.orders++; v.revenue = round2(v.revenue + amountOf(o, lp)); perCust.set(o.cust, v); }
  const custRow = (raw: string) => {
    const c = P.customers.get(raw)!, v = perCust.get(raw)!;
    return { ...custSummary(c), orders: v.orders, revenue: v.revenue, isNew: !!c.first && c.first >= f.period.from, firstOrder: c.first, ordersEver: c.ords.filter(live).length,
      lastOrder: [...c.ords].reverse().find(live)?.date ?? null };
  };
  const customers = [...perCust.keys()].map(custRow).sort((a, b) => b.revenue - a.revenue || b.orders - a.orders || a.name.localeCompare(b.name));
  // First-time vs repeat: every filter applies
  const nvr = { new: { customers: 0, orders: 0, revenue: 0 }, returning: { customers: 0, orders: 0, revenue: 0 } };
  const perCur = new Map<string, { orders: number; revenue: number }>();
  for (const o of cur.orders) { const v = perCur.get(o.cust) || { orders: 0, revenue: 0 }; v.orders++; v.revenue = round2(v.revenue + amountOf(o, lp)); perCur.set(o.cust, v); }
  for (const [raw, v] of perCur) {
    const c = P.customers.get(raw)!, side = c.first && c.first >= f.period.from ? nvr.new : nvr.returning;
    side.customers++; side.orders += v.orders; side.revenue = round2(side.revenue + v.revenue);
  }

  // Win-back (City filter only; as of today)
  const quietBefore = addDays(today, -WIN_BACK_QUIET_DAYS); // last order on or before this date
  const winBack = [] as any[];
  for (const c of P.customers.values()) {
    const ords = c.ords.filter(o => live(o) && cityOk(o, f.city));
    if (ords.length < WIN_BACK_MIN_ORDERS || c.raw.startsWith("o:")) continue;
    const last = ords[ords.length - 1].date;
    if (last > quietBefore) continue;
    const usual = usualItems(P, c);
    const text = c.phone ? nudgeFor(c, today, opts.nudgeSignature) : null; // null if they ordered today (in another city)
    winBack.push({ ...custSummary(c), orders: ords.length, lastOrder: last, daysSince: daysBetween(last, today),
      spent: round2(ords.reduce((s, o) => s + o.subtotal, 0)), usual, nudgeText: text, nudgeUrl: c.phone && text ? nudgeUrl(c.phone, text) : null,
      orderedToday: daysSinceLastLive(c, today) === 0 });
  }
  winBack.sort((a, b) => b.orders - a.orders || a.daysSince - b.daysSince);

  // Packing list (City filter only; not the period or the click filters)
  const pDate = packingDate(cfg, now);
  const packOrders = P.orders.filter(o => o.deliveryDate === pDate && PACKING_STATUSES.includes(o.status) && cityOk(o, f.city));
  const packing = {
    date: pDate, label: dayDateText(pDate), isToday: pDate === today, orders: packOrders.length,
    rows: [...productAgg(P, packOrders, null).values()].map(a => productRow(P, a, 0)).map(({ sharePct, revenue, ...r }) => r)
      .sort((a, b) => a.name.localeCompare(b.name, "en", { sensitivity: "base" })),
  };

  // Recent orders: latest in the filtered period (every filter), any status
  const recentOrders = [...cur.all].reverse().slice(0, RECENT_ORDERS).map(o => orderRow(P, o, lp));

  // Monthly target: current calendar month in India time, all cities, no filters
  const monthFrom = today.slice(0, 8) + "01";
  const y = +today.slice(0, 4), m0 = +today.slice(5, 7) - 1, dim = lastDayOfMonth(y, m0);
  const monthRevenue = round2(P.orders.filter(o => live(o) && o.date >= monthFrom && o.date <= today).reduce((s, o) => s + o.subtotal, 0));
  const t = opts.monthlyTarget;
  const daysLeft = dim - +today.slice(8, 10) + 1; // including today
  const target = {
    month: today.slice(0, 7), monthLabel: `${MONTHS[m0]} ${y}`, target: t, revenue: monthRevenue,
    pct: t ? round2((monthRevenue / t) * 100) : null, daysLeft,
    needPerDay: t ? round2(Math.max(0, t - monthRevenue) / daysLeft) : null,
  };

  // Insights
  const insights: { kind: string; text: string; productId?: string; productName?: string }[] = [];
  const oneProduct = !!f.product, narrow = !!(f.day || f.customer || f.status);
  if (busiest && busiest.orders > 0 && !f.day)
    insights.push({ kind: "busiestDay", text: `${busiest.day} is the busiest order day: ${busiest.orders} of ${cur.count} orders (${Math.round((busiest.orders / cur.count) * 100)}%).` });
  const topRev = [...productAgg(P, cur.orders, lp).values()].sort((a, b) => b.revenue - a.revenue || b.quantity - a.quantity)[0];
  if (!oneProduct && topRev && cur.revenue > 0)
    insights.push({ kind: "topProduct", productId: topRev.id, productName: topRev.name, text: `${topRev.name} is the top product: ${Math.round((topRev.revenue / cur.revenue) * 100)}% of revenue.` });
  if (!oneProduct && !narrow) {
    const ca = productAgg(P, cur.orders, lp), ppa = productAgg(P, prev.orders, prev.lp);
    const movers = [...new Set([...ca.keys(), ...ppa.keys()])].map(id => {
      const a = ca.get(id)?.quantity || 0, b = ppa.get(id)?.quantity || 0;
      return { id, name: ca.get(id)?.name || ppa.get(id)?.name || "", now: a, before: b, delta: a - b };
    }).filter(m => Math.max(m.now, m.before) >= MOVER_MIN_UNITS && m.delta !== 0);
    const unit = (id: string) => countUnit(P.products.get(id));
    const drop = movers.filter(m => m.delta < 0).sort((a, b) => a.delta - b.delta || a.name.localeCompare(b.name))[0];
    const rise = movers.filter(m => m.delta > 0).sort((a, b) => b.delta - a.delta || a.name.localeCompare(b.name))[0];
    if (drop) insights.push({ kind: "drop", productId: drop.id, productName: drop.name, text: `${drop.name} fell to ${drop.now}${unit(drop.id) ? " " + unit(drop.id) : ""} from ${drop.before} in the previous period — check stock or price.` });
    if (rise) insights.push({ kind: "rise", productId: rise.id, productName: rise.name, text: `${rise.name} rose to ${rise.now}${unit(rise.id) ? " " + unit(rise.id) : ""} from ${rise.before} in the previous period.` });
  }
  if (winBack.length)
    insights.push({ kind: "winBack", text: `${winBack.length} regular${winBack.length === 1 ? "" : "s"} (${WIN_BACK_MIN_ORDERS}+ orders) ${winBack.length === 1 ? "hasn't" : "haven't"} ordered in ${WIN_BACK_QUIET_DAYS}+ days — tap Nudge.` });

  const pid = f.product;
  const productName = pid ? (P.products.get(pid)?.name?.trim() || pa.get(pid)?.name || "Unknown product") : null;
  const custPicked = f.customer ? P.byKey.get(f.customer) : undefined;
  return {
    generatedAt: now.toISOString(), today,
    period: f.period, previous: f.previous,
    filters: {
      preset: f.preset, city: f.city, product: pid ? { id: pid, name: productName } : null,
      category: f.category ? { key: f.category, label: P.categories.find(c => c.key === f.category)?.label || f.category } : null,
      day: f.day, status: f.status, customer: f.customer ? { key: f.customer, name: custPicked?.name || "Unknown customer", nameEnglish: custPicked?.nameEnglish || "" } : null,
    },
    cities: cityOptions(), categories,
    fewOrders: cur.count < FEW_ORDERS,
    kpis, insights,
    series: { granularity: daily ? "day" : "week", points: [...buckets.values()] },
    weekdays: wk, busiestWeekday: busiest?.day ?? null,
    statuses,
    products: { byQuantity, byRevenue },
    customers, newVsReturning: nvr,
    winBack: winBack.slice(0, LIST_LIMIT), winBackTotal: winBack.length,
    packing, recentOrders, target,
  };
}

/** Rows behind a KPI tile: orders (revenue / orders / aov) or customers (customers / new / repeat). Every filter applies. */
export function kpiRows(P: Prepared, f: Filters, kpi: KpiList) {
  const cur = kpiBlock(P, f, f.period);
  if (kpi === "revenue" || kpi === "orders" || kpi === "aov")
    return { kind: "orders" as const, rows: [...cur.orders].reverse().map(o => orderRow(P, o, cur.lp)) };
  const per = new Map<string, { orders: number; revenue: number }>();
  for (const o of cur.orders) { const v = per.get(o.cust) || { orders: 0, revenue: 0 }; v.orders++; v.revenue = round2(v.revenue + amountOf(o, cur.lp)); per.set(o.cust, v); }
  const rows = [...per.entries()].map(([raw, v]) => {
    const c = P.customers.get(raw)!;
    return { ...custSummary(c), orders: v.orders, revenue: v.revenue, isNew: !!c.first && c.first >= f.period.from, firstOrder: c.first, ordersEver: c.ords.filter(live).length };
  }).filter(r => (kpi === "new" ? r.isNew : kpi === "repeat" ? !r.isNew : true))
    .sort((a, b) => b.revenue - a.revenue || b.orders - a.orders);
  return { kind: "customers" as const, rows };
}

/** Customer card: all-time facts + what they bought in the filtered period. null when the key is unknown. */
export function customerCard(P: Prepared, f: Filters, key: string, opts: { cfg: DeliveryConfig; now: Date; nudgeSignature?: string }) {
  const c = P.byKey.get(key);
  if (!c) return null;
  const liveOrds = c.ords.filter(live);
  const dates = [...new Set(liveOrds.map(o => o.date))];
  const avgGap = dates.length >= 2 ? round2(daysBetween(dates[0], dates[dates.length - 1]) / (dates.length - 1)) : null;
  const sel = new Set(selectOrders(P, f, f.period, ["customer"]).filter(o => o.cust === c.raw));
  const inPeriod = liveOrds.filter(o => sel.has(o));
  const lp = linePred(f);
  const spent = round2(inPeriod.reduce((s, o) => s + amountOf(o, lp), 0));
  const items = [...productAgg(P, inPeriod, lp).values()].map(a => {
    const unit = countUnit(P.products.get(a.id));
    return { id: a.id, name: a.name, quantity: a.quantity, unit, qtyText: qtyText(a.quantity, unit, a.weighedKg), amount: a.revenue, times: a.orders };
  }).sort((a, b) => b.times - a.times || b.amount - a.amount);
  const today = todayIn(opts.cfg.timeZone, opts.now);
  const text = nudgeFor(c, today, opts.nudgeSignature);
  return {
    ...custSummary(c), customerSince: c.first, avgDaysBetweenOrders: avgGap,
    ordersEver: liveOrds.length, spentEver: round2(liveOrds.reduce((s, o) => s + o.subtotal, 0)),
    lastOrder: liveOrds[liveOrds.length - 1]?.date ?? null,
    period: { from: f.period.from, to: f.period.to, orders: inPeriod.length, spent, avg: inPeriod.length ? round2(spent / inPeriod.length) : 0 },
    items, orders: [...inPeriod].reverse().slice(0, 20).map(o => orderRow(P, o, lp)),
    nudgeUrl: c.phone && text ? nudgeUrl(c.phone, text) : null,
    // "Name in English" on the card: saved for the mobile through this order (the latest); none without a mobile
    nameCorrection: c.nameCorrection, nameOrderId: c.phone ? c.ords[c.ords.length - 1]?.id ?? null : null,
  };
}
