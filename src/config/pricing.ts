import mongoose from "mongoose";
import { Product } from "../models/Product";
import { DEFAULT_STORE_INFO, getStoreInfo, type StoreInfo } from "./storeInfo";

// ── Delivery pricing ────────────────────────────────────────────────────────
// The rule comes from admin → Store Info (config/storeInfo.ts), read on every new order and edit.
// These are only the DEFAULTS (no Store Info saved yet). They MUST match the website's fallback:
// qualifresh-frontend/src/config/site.ts → delivery.freeDeliveryAbove / delivery.deliveryCharge. Pinned by a test.
export const FREE_DELIVERY_ABOVE = DEFAULT_STORE_INFO.freeDeliveryFrom; // ₹ — subtotal at or above this → free delivery
export const DELIVERY_CHARGE = DEFAULT_STORE_INFO.deliveryCharge;       // ₹ — charged below it (nothing for an empty order)
export const PRICE_TOLERANCE = 1;       // ₹ — the browser's subtotal/total may differ from the server's by at most this
export const MAX_QUANTITY = 999;
export const DELIVERY_CHANGED_MESSAGE = "The delivery charge has changed. Please check your total.";

export interface DeliveryRule { freeDeliveryFrom: number; deliveryCharge: number; }
export const DEFAULT_DELIVERY_RULE: Readonly<DeliveryRule> = Object.freeze({ freeDeliveryFrom: FREE_DELIVERY_ABOVE, deliveryCharge: DELIVERY_CHARGE });

export interface PricedLine { productId: mongoose.Types.ObjectId; name: string; slug: string; quantity: number; price: number; }
export interface Totals { subtotal: number; deliveryCharge: number; total: number; }

/** Line amount in paise: price × weightKg for weighed per-kg lines, otherwise price × quantity. */
export function linePaise(l: { price: number; quantity: number; weightKg?: number | null }): number {
  if (typeof l.weightKg === "number") return Math.round(l.price * 100 * l.weightKg); // rounded to the nearest paisa
  return Math.round(l.price * 100) * l.quantity;
}

/** Subtotal, delivery charge and total, calculated in paise so decimals never drift.
 *  rule: the current Store Info rule (callers pass it); the default is only for tests/tools.
 *  opts.waived: admin "Waive delivery charge" → delivery ₹0 whatever the subtotal. */
export function computeTotals(lines: { price: number; quantity: number; weightKg?: number | null }[], rule: DeliveryRule = DEFAULT_DELIVERY_RULE, opts: { waived?: boolean } = {}): Totals {
  const sub = lines.reduce((s, l) => s + linePaise(l), 0);
  const delivery = opts.waived || sub === 0 || sub >= rule.freeDeliveryFrom * 100 ? 0 : rule.deliveryCharge * 100;
  return { subtotal: sub / 100, deliveryCharge: delivery / 100, total: (sub + delivery) / 100 };
}

/** The delivery rule for a new order: Store Info (defaults when nothing is saved). */
export async function currentDeliveryRule(): Promise<StoreInfo> {
  return getStoreInfo();
}

/** The rule of orders placed before each order stored its own rule (before Store Info): free from ₹600, else ₹50. */
export const LEGACY_DELIVERY_RULE: Readonly<DeliveryRule> = Object.freeze({ freeDeliveryFrom: 600, deliveryCharge: 50 });

/** Order fields that store the rule in force when the order was placed (admin-only, select:false). */
export function orderRuleFields(rule: DeliveryRule) {
  return { ruleFreeDeliveryFrom: rule.freeDeliveryFrom, ruleDeliveryCharge: rule.deliveryCharge };
}

/** Edit Order rule: ALWAYS the order's own stored rule, never the current Store Info.
 *  subtotal ≥ its free-delivery amount → ₹0; below → its own charge; waived → ₹0 (computeTotals opts).
 *  Orders without a stored rule (placed before this change) → LEGACY_DELIVERY_RULE (600 / 50).
 *  Same rule as the admin edit preview (frontend orderPanelKit editRuleOf). */
export function orderDeliveryRule(o: { ruleFreeDeliveryFrom?: number | null; ruleDeliveryCharge?: number | null }): DeliveryRule {
  const ok = (v: unknown) => typeof v === "number" && Number.isFinite(v) && v >= 0;
  if (ok(o.ruleFreeDeliveryFrom) && ok(o.ruleDeliveryCharge)) return { freeDeliveryFrom: o.ruleFreeDeliveryFrom!, deliveryCharge: o.ruleDeliveryCharge! };
  return { ...LEGACY_DELIVERY_RULE };
}

type PriceResult =
  | { ok: true; items: PricedLine[]; totals: Totals; rule: StoreInfo }
  | { ok: false; status: number; body: Record<string, unknown> };

/**
 * Builds the order lines from the DATABASE (name, slug, price) for the products the browser sent,
 * and the totals on the server. The browser's prices/totals are only used to detect a stale cart:
 * if its subtotal or total is more than ₹1 off, nothing is stored and PRICES_CHANGED is returned.
 */
/** opts.allowOutOfStock: admin-entered orders may include products with stock 0 (the website never does). */
export async function priceOrderItems(rawItems: unknown, client: { subtotal?: unknown; total?: unknown }, opts: { allowOutOfStock?: boolean } = {}): Promise<PriceResult> {
  if (!Array.isArray(rawItems) || rawItems.length === 0) return { ok: false, status: 400, body: { message: "Missing required fields" } };
  const label = (i: any) => (i && typeof i.name === "string" && i.name.trim() ? `"${i.name.trim()}"` : "An item");

  for (const i of rawItems as any[]) {
    const q = i?.quantity;
    if (typeof q !== "number" || !Number.isInteger(q) || q < 1 || q > MAX_QUANTITY)
      return { ok: false, status: 400, body: { message: `Invalid quantity for ${label(i)}. Use a whole number from 1 to ${MAX_QUANTITY}.` } };
  }
  const ids = (rawItems as any[]).map(i => i?.productId);
  const docs = await Product.find({ _id: { $in: ids.filter(id => typeof id === "string" && mongoose.isValidObjectId(id)) } })
    .select("name slug price stock isActive").lean();
  const byId = new Map(docs.map((p: any) => [String(p._id), p]));

  for (const i of rawItems as any[]) {
    const p = typeof i?.productId === "string" ? byId.get(i.productId) : undefined;
    if (!p || p.isActive === false)
      return { ok: false, status: 400, body: { message: `${p ? `"${p.name}"` : label(i)} is no longer available. Remove it to proceed.` } };
  }
  // Out of stock: same check and message as before this change.
  const outOfStock = opts.allowOutOfStock ? [] : docs.filter((p: any) => p.stock === 0);
  if (outOfStock.length)
    return { ok: false, status: 400, body: { message: `Out of stock: ${outOfStock.map((p: any) => p.name).join(", ")}. Remove to proceed.` } };

  const items: PricedLine[] = (rawItems as any[]).map(i => {
    const p: any = byId.get(i.productId);
    return { productId: p._id, name: p.name, slug: p.slug, quantity: i.quantity, price: p.price };
  });
  const rule = await currentDeliveryRule();
  const totals = computeTotals(items, rule);

  const given = (v: unknown) => v !== undefined && v !== null;
  const off = (v: unknown, server: number) => given(v) && !(Math.abs(Number(v) - server) <= PRICE_TOLERANCE);
  const pricesChanged = { ok: false as const, status: 409, body: {
    code: "PRICES_CHANGED", message: "Some prices have changed. Please review your cart.",
    items: items.map(l => ({ productId: String(l.productId), name: l.name, price: l.price })),
  } };
  if (off(client.subtotal, totals.subtotal)) return pricesChanged;
  if (off(client.total, totals.total)) {
    // The items match; only the total differs, i.e. the browser used another delivery rule (Store Info
    // just saved, or a deploy in progress). Server total lower or equal → the customer pays no more than
    // shown: accept with the server's totals. Higher → DELIVERY_CHANGED with the current rule, so the
    // website can show the new total before the customer confirms again.
    const clientSub = given(client.subtotal) ? Number(client.subtotal) : totals.subtotal;
    const clientDelivery = Number(client.total) - clientSub;
    if (!Number.isFinite(clientDelivery) || clientDelivery < -PRICE_TOLERANCE) return pricesChanged; // total below the items: not a delivery difference
    if (totals.total > Number(client.total) + PRICE_TOLERANCE)
      return { ok: false, status: 409, body: {
        code: "DELIVERY_CHANGED", message: DELIVERY_CHANGED_MESSAGE,
        storeInfo: rule, subtotal: totals.subtotal, deliveryCharge: totals.deliveryCharge, total: totals.total,
      } };
  }
  return { ok: true, items, totals, rule };
}
