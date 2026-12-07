// Which English name the admin screens show for a customer, and the admin's correction.
//   1. the admin's correction for that mobile number (customer_names), for all their orders;
//   2. guest orders: the English name stored on the order when it was placed;
//      account orders: the account's current name, converted now (the account name can change);
//   3. otherwise converted now, for display only (older orders; nothing is written);
//   4. "" when the name can't be converted (the screens then show the original only).
// Customers never get any of this: only admin routes call it.
import { CustomerName } from "../models/CustomerName";
import { Order } from "../models/Order";
import { normPhone } from "./salesReport";
import { safeEnglishName } from "../utils/nameEnglish";

export interface Correction { nameEnglish: string; by: string; at: Date }

/** Active corrections (non-empty) for these 10-digit mobiles (all when `mobiles` is omitted). Throws on DB errors. */
export async function loadCorrections(mobiles?: string[]): Promise<Map<string, Correction>> {
  const list = mobiles ? [...new Set(mobiles.filter(Boolean))] : null;
  if (list && !list.length) return new Map();
  const docs: any[] = await CustomerName.find({ ...(list ? { mobile: { $in: list } } : {}), nameEnglish: { $nin: ["", null] } }, "mobile nameEnglish updatedBy updatedAt").lean();
  return new Map(docs.map(d => [String(d.mobile), { nameEnglish: String(d.nameEnglish), by: String(d.updatedBy || ""), at: d.updatedAt }]));
}

/** The name an order shows today (guest name, else the linked account's name). */
export const orderOriginalName = (o: any) => String(o?.guestName || o?.user?.name || "").trim();
/** The order's 10-digit mobile, the same way the dashboard groups customers (account phone first). */
export const orderMobile = (o: any) => normPhone(o?.user?.phone) || normPhone(o?.guestPhone);

/** English name for a customer name (+ the stored one for guest orders) and the correction, if any. */
export function resolveEnglish(original: string, stored: unknown, correction?: Correction) {
  if (correction?.nameEnglish) return { nameEnglish: correction.nameEnglish, correction };
  const s = typeof stored === "string" ? stored.trim() : "";
  return { nameEnglish: s || safeEnglishName(original), correction: undefined };
}

const plain = (d: any) => (d && typeof d.toJSON === "function" ? d.toJSON() : { ...d });
const correctionInfo = (c?: Correction) => (c ? { by: c.by, at: c.at } : null);
/** Corrections for display: a failed lookup must never fail the response (e.g. right after an order was saved). */
async function correctionsOrNone(mobiles?: string[]): Promise<Map<string, Correction>> {
  try { return await loadCorrections(mobiles); }
  catch (err) { console.warn(`[nameEnglish] corrections not loaded: ${(err as Error)?.message || err}`); return new Map(); }
}

/**
 * Admin order responses: each order gets `nameEnglish` (the name to show) and `nameCorrection`
 * ({ by, at } of the admin's correction, or null). Orders must have `user` populated with its phone
 * and may carry the stored nameEnglish (select "+nameEnglish").
 */
export async function withEnglishNames(orders: any[]): Promise<any[]> {
  const out = orders.map(plain);
  const corr = await correctionsOrNone(out.map(orderMobile));
  for (const o of out) {
    const isAccount = !!(o.user && typeof o.user === "object" && o.user.name);
    const r = resolveEnglish(orderOriginalName(o), isAccount ? "" : o.nameEnglish, corr.get(orderMobile(o)));
    o.nameEnglish = r.nameEnglish;
    o.nameCorrection = correctionInfo(r.correction);
  }
  return out;
}
export { correctionsOrNone };
export async function withEnglishName(order: any): Promise<any> {
  return order ? (await withEnglishNames([order]))[0] : order;
}

/** Admin Users list: each account gets `nameEnglish` and `nameCorrection` (matched by its phone). */
export async function usersWithEnglishNames(users: any[]): Promise<any[]> {
  const out = users.map(plain);
  const corr = await correctionsOrNone(out.map(u => normPhone(u.phone)));
  for (const u of out) {
    const r = resolveEnglish(String(u.name || "").trim(), "", corr.get(normPhone(u.phone)));
    u.nameEnglish = r.nameEnglish;
    u.nameCorrection = correctionInfo(r.correction);
  }
  return out;
}

/** Stored at order creation; never throws (undefined on any problem — the order is saved regardless). */
export function englishForNewOrder(name: unknown): string | undefined {
  try { return safeEnglishName(name) || undefined; }
  catch (err) { console.warn(`[nameEnglish] skipped for a new order: ${(err as Error)?.message || err}`); return undefined; }
}

/**
 * Website / WhatsApp orders from a logged-in customer: the name is the account's, so it is stored just
 * after the order is saved. Not awaited and never throws; doesn't touch updatedAt (the admin Edit
 * panel uses it as the order's version).
 */
export function storeEnglishForAccountOrder(orderId: unknown, accountName: unknown): void {
  try {
    const v = englishForNewOrder(accountName);
    if (!v) return;
    Order.updateOne({ _id: orderId }, { $set: { nameEnglish: v } }, { timestamps: false })
      .catch((err: any) => console.warn(`[nameEnglish] not stored for an order: ${err?.message || err}`));
  } catch (err) { console.warn(`[nameEnglish] not stored for an order: ${(err as Error)?.message || err}`); }
}
