/**
 * ONE-TIME, STANDALONE SCRIPT: give old orders (placed before delivery dates were stored) a
 * deliveryDate — the first date STRICTLY AFTER the day the order was placed (India time) that
 * falls on the order's saved delivery day. Same helpers as live orders (src/config/delivery.ts).
 *
 *  - Only orders with NO deliveryDate (missing, null or "") are read or updated; orders that
 *    already have one are excluded in the database query itself (and again in each update).
 *  - Writes ONLY deliveryDate (and deliveryDay, the English day key, when it is missing), with a
 *    direct $set — not through the order model or API, so updatedAt (the admin Edit version
 *    check) and every other field stay exactly as they are.
 *  - Skipped and listed (never changed): order placed ON its delivery day (ambiguous); saved day
 *    missing or not one of the delivery days; no valid creation date.
 *  - Every change is logged (before/after) in the "delivery_date_backfill" collection, so
 *    --rollback puts each order back exactly as it was.
 *  - Prints counts, order numbers and dates only — no names, phones or addresses.
 *
 * Usage (from the backend folder, with MONGO_URI in .env):
 *   npm run backfill:delivery-dates                       # dry run (default): what would change
 *   npm run backfill:delivery-dates -- --apply --limit 2  # write the first 2 (oldest first)
 *   npm run backfill:delivery-dates -- --apply            # write all
 *   npm run backfill:delivery-dates -- --verify           # read-only check of everything written
 *   npm run backfill:delivery-dates -- --rollback         # undo every change not yet rolled back
 */
import "dotenv/config";
import mongoose from "mongoose";
import { getDeliveryConfig, dayKeyFromText, todayIn, weekdayOf, isRealDate, upcomingSlots, type DeliveryConfig } from "../config/delivery";

const LOG = "delivery_date_backfill";
/** No deliveryDate: missing, null or empty. Used in EVERY read and write of orders. */
const NO_DATE = { $or: [{ deliveryDate: { $exists: false } }, { deliveryDate: null }, { deliveryDate: "" }] };

type Field = { exists: boolean; value?: unknown };
interface OrderRow { _id: mongoose.Types.ObjectId; orderNumber?: string; createdAt?: unknown; deliverySlot?: unknown; deliveryDay?: unknown; deliveryDate?: unknown; updatedAt?: unknown }
interface Plan { row: OrderRow; key: string; date: string; setDay: boolean }
interface Skip { orderNumber: string; reason: string }

const num = (r: OrderRow) => r.orderNumber || String(r._id);
const field = (r: OrderRow, k: keyof OrderRow): Field => (Object.prototype.hasOwnProperty.call(r, k) ? { exists: true, value: r[k] } : { exists: false });
const dayLabel = (cfg: DeliveryConfig, key: string) => cfg.days.find(d => d.key === key)?.label ?? key;

/** What an order would get, or why it is skipped. Pure: uses only the live helpers. */
export function planFor(r: OrderRow, cfg: DeliveryConfig): { plan?: Plan; skip?: string } {
  const created = r.createdAt instanceof Date ? r.createdAt : r.createdAt ? new Date(String(r.createdAt)) : null;
  if (!created || isNaN(created.getTime())) return { skip: "no valid creation date" };
  // the saved day: the English key if it is already there, else the (possibly translated) slot text
  const hasDay = typeof r.deliveryDay === "string" && r.deliveryDay !== "";
  const storedKey = hasDay && cfg.days.some(d => d.key === r.deliveryDay) ? (r.deliveryDay as string) : null;
  if (hasDay && !storedKey) return { skip: `saved deliveryDay not a delivery day: ${JSON.stringify(String(r.deliveryDay).slice(0, 30))}` };
  const key = storedKey ?? dayKeyFromText(r.deliverySlot, cfg);
  if (!key) return { skip: r.deliverySlot == null || String(r.deliverySlot).trim() === "" ? "no saved delivery day" : `saved day not a delivery day: ${JSON.stringify(String(r.deliverySlot).slice(0, 30))}` };
  const day = cfg.days.find(d => d.key === key)!;
  const placed = todayIn(cfg.timeZone, created);
  if (weekdayOf(placed) === day.weekday) return { skip: `placed on its delivery day (${day.label} ${placed}) — ambiguous` };
  const slot = upcomingSlots(cfg, created).find(s => s.key === key);
  if (!slot || !isRealDate(slot.date)) return { skip: "could not work out a date" };
  return { plan: { row: r, key, date: slot.date, setDay: !hasDay } }; // deliveryDay only when missing
}

async function collect(db: mongoose.mongo.Db, cfg: DeliveryConfig) {
  const rows = await db.collection<OrderRow>("orders")
    .find(NO_DATE, { projection: { orderNumber: 1, createdAt: 1, updatedAt: 1, deliverySlot: 1, deliveryDay: 1, deliveryDate: 1 } })
    .sort({ createdAt: 1, _id: 1 }).toArray();
  const plans: Plan[] = [], skips: Skip[] = [];
  for (const r of rows) {
    try { const p = planFor(r, cfg); if (p.plan) plans.push(p.plan); else skips.push({ orderNumber: num(r), reason: p.skip! }); }
    catch (e) { skips.push({ orderNumber: num(r), reason: `error: ${(e as Error).message}` }); }
  }
  return { rows, plans, skips };
}

function printPlan(cfg: DeliveryConfig, plans: Plan[], skips: Skip[], verb: string) {
  for (const p of plans) console.log(`  ${num(p.row).padEnd(8)} ${verb} ${p.date} (${dayLabel(cfg, p.key)})${p.setDay ? ` + deliveryDay "${p.key}"` : ""}`);
  if (skips.length) { console.log(`Skipped — left unchanged (${skips.length}):`); for (const s of skips) console.log(`  ${s.orderNumber.padEnd(8)} ${s.reason}`); }
}

async function run(db: mongoose.mongo.Db, cfg: DeliveryConfig, apply: boolean, limit: number) {
  const { rows, plans, skips } = await collect(db, cfg);
  const todo = Number.isFinite(limit) ? plans.slice(0, limit) : plans;
  console.log(apply ? `MODE: --apply${Number.isFinite(limit) ? ` --limit ${limit}` : ""} (writing)` : "MODE: dry run (no changes)");
  console.log(`Orders without a delivery date: ${rows.length} — would get a date: ${plans.length}, skipped: ${skips.length}${Number.isFinite(limit) ? `; this run: ${todo.length} (oldest first)` : ""}`);
  if (!apply) { printPlan(cfg, todo, skips, "→"); console.log(`${todo.length} orders would be updated. Run with --apply to write.`); return; }

  const orders = db.collection("orders"), log = db.collection(LOG), runId = new Date().toISOString();
  let done = 0; const failed: Skip[] = [];
  for (const p of todo) {
    try {
      const after: Record<string, string> = { deliveryDate: p.date, ...(p.setDay ? { deliveryDay: p.key } : {}) };
      const entry = await log.insertOne({ orderId: p.row._id, orderNumber: num(p.row), runId, at: new Date(),
        before: { deliveryDate: field(p.row, "deliveryDate"), deliveryDay: field(p.row, "deliveryDay"), updatedAt: field(p.row, "updatedAt") }, after });
      // the NO_DATE filter again: an order that got a date in the meantime is never overwritten
      let res;
      try { res = await orders.updateOne({ _id: p.row._id, ...NO_DATE }, { $set: after }); }
      catch (e) { await log.deleteOne({ _id: entry.insertedId }); throw e; } // nothing written → no log entry
      if (res.modifiedCount === 1) { done++; console.log(`  ${num(p.row).padEnd(8)} ✓ ${p.date} (${dayLabel(cfg, p.key)})`); }
      else { await log.deleteOne({ _id: entry.insertedId }); failed.push({ orderNumber: num(p.row), reason: "already has a date now — not changed" }); }
    } catch (e) { failed.push({ orderNumber: num(p.row), reason: `error: ${(e as Error).message}` }); }
  }
  console.log(`Updated ${done} of ${todo.length}.${failed.length ? ` Not updated: ${failed.length}` : ""}`);
  for (const f of failed) console.log(`  ${f.orderNumber.padEnd(8)} ${f.reason}`);
  if (skips.length) console.log(`Skipped (unchanged): ${skips.length} — see the dry run for the list.`);
}

async function rollback(db: mongoose.mongo.Db) {
  const orders = db.collection("orders"), log = db.collection(LOG);
  const entries = await log.find({ rolledBackAt: { $exists: false } }).sort({ at: -1, _id: -1 }).toArray();
  console.log(`MODE: --rollback — ${entries.length} change(s) to undo`);
  let done = 0;
  for (const e of entries) {
    try {
      const set: Record<string, unknown> = {}, unset: Record<string, ""> = {};
      for (const k of ["deliveryDate", "deliveryDay"] as const) {
        if (!(k in e.after)) continue;                       // only fields this script wrote
        const b = e.before[k] as Field;
        if (b.exists) set[k] = b.value; else unset[k] = "";
      }
      // only if the order still holds exactly what the backfill wrote (never undo a later change)
      const still = Object.fromEntries(Object.entries(e.after));
      const res = await orders.updateOne({ _id: e.orderId, ...still }, { ...(Object.keys(set).length ? { $set: set } : {}), ...(Object.keys(unset).length ? { $unset: unset } : {}) });
      if (res.matchedCount === 1) { await log.updateOne({ _id: e._id }, { $set: { rolledBackAt: new Date() } }); done++; console.log(`  ${String(e.orderNumber).padEnd(8)} restored`); }
      else console.log(`  ${String(e.orderNumber).padEnd(8)} NOT restored — the order changed after the backfill`);
    } catch (err) { console.log(`  ${String(e.orderNumber).padEnd(8)} error: ${(err as Error).message}`); }
  }
  console.log(`Rolled back ${done} of ${entries.length}.`);
}

/** Read-only: every backfilled order (not rolled back) has a valid date on its delivery day, after
 *  the day it was placed, equal to what was logged; before the backfill it had no date; updatedAt unchanged. */
async function verify(db: mongoose.mongo.Db, cfg: DeliveryConfig) {
  const entries = await db.collection(LOG).find({ rolledBackAt: { $exists: false } }).toArray();
  const docs = new Map((await db.collection<OrderRow>("orders").find({ _id: { $in: entries.map(e => e.orderId) } },
    { projection: { orderNumber: 1, createdAt: 1, updatedAt: 1, deliveryDay: 1, deliveryDate: 1 } }).toArray()).map(d => [String(d._id), d]));
  const problems: string[] = [];
  for (const e of entries) {
    const d = docs.get(String(e.orderId)), n = String(e.orderNumber);
    if (!d) { problems.push(`${n}: order not found`); continue; }
    const date = d.deliveryDate as string, day = cfg.days.find(x => x.key === d.deliveryDay);
    const created = d.createdAt ? new Date(d.createdAt as string | Date) : null;
    const placed = created && !isNaN(created.getTime()) ? todayIn(cfg.timeZone, created) : "";
    const hadNoDate = !e.before.deliveryDate.exists || e.before.deliveryDate.value == null || e.before.deliveryDate.value === "";
    const sameUpdatedAt = JSON.stringify(e.before.updatedAt.exists ? e.before.updatedAt.value : null) === JSON.stringify(Object.prototype.hasOwnProperty.call(d, "updatedAt") ? d.updatedAt : null);
    if (typeof date !== "string" || !isRealDate(date)) problems.push(`${n}: deliveryDate is not a valid YYYY-MM-DD date`);
    else if (!day) problems.push(`${n}: deliveryDay is not a delivery day`);
    else if (weekdayOf(date) !== day.weekday) problems.push(`${n}: ${date} is not a ${day.label}`);
    else if (!(date > placed)) problems.push(`${n}: ${date} is not after the order date ${placed}`);
    if (date !== e.after.deliveryDate) problems.push(`${n}: date differs from what the backfill wrote`);
    if (!hadNoDate) problems.push(`${n}: had a date before the backfill`);
    if (!sameUpdatedAt) problems.push(`${n}: updatedAt changed`);
  }
  const stillWithout = await db.collection("orders").countDocuments(NO_DATE);
  console.log(`MODE: --verify (read-only) — backfilled orders checked: ${entries.length}; problems: ${problems.length}; orders still without a date: ${stillWithout}`);
  for (const p of problems) console.log(`  ✗ ${p}`);
  return problems.length;
}

async function main() {
  const args = process.argv.slice(2);
  const known = new Set(["--apply", "--rollback", "--verify", "--limit"]);
  for (let i = 0; i < args.length; i++) { if (args[i] === "--limit") { i++; continue; } if (!known.has(args[i])) throw new Error(`Unknown option ${args[i]}`); }
  const li = args.indexOf("--limit"), limit = li >= 0 ? Number(args[li + 1]) : Infinity;
  if (li >= 0 && !(Number.isInteger(limit) && limit > 0)) throw new Error("--limit needs a whole number above 0");
  const modes = ["--apply", "--rollback", "--verify"].filter(m => args.includes(m));
  if (modes.length > 1) throw new Error(`Use only one of ${modes.join(", ")}`);
  if (li >= 0 && !args.includes("--apply")) throw new Error("--limit is only used with --apply");

  const uri = process.env.MONGO_URI;
  if (!uri) throw new Error("MONGO_URI is not set");
  const cfg = await getDeliveryConfig();
  await mongoose.connect(uri);
  const db = mongoose.connection.db!;
  let code = 0;
  try {
    if (args.includes("--rollback")) await rollback(db);
    else if (args.includes("--verify")) code = (await verify(db, cfg)) ? 1 : 0;
    else await run(db, cfg, args.includes("--apply"), limit);
  } finally { await mongoose.disconnect(); }
  process.exit(code);
}

if (require.main === module) main().catch(err => { console.error(err.message || err); process.exit(1); });
