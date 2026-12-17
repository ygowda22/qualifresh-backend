import { Setting } from "../models/Setting";

// Store Info (admin → Store Info → "Delivery & offers"): the ONE place the delivery rule and the
// offer amounts come from. Stored in the settings collection as { key: "storeInfo", … }.
// A missing document or field = the default, so a fresh database works without any admin save.
// Whole rupees, 0 or more. freeMicrogreensFrom is display text only (nothing applies it).
export interface StoreInfo {
  freeDeliveryFrom: number;    // ₹ — subtotal at or above this → free delivery
  deliveryCharge: number;      // ₹ — charged below freeDeliveryFrom (nothing for an empty order)
  freeMicrogreensFrom: number; // ₹ — shown on the website only
}

export const DEFAULT_STORE_INFO: Readonly<StoreInfo> = Object.freeze({ freeDeliveryFrom: 500, deliveryCharge: 50, freeMicrogreensFrom: 1500 });
export const STORE_INFO_FIELDS = ["freeDeliveryFrom", "deliveryCharge", "freeMicrogreensFrom"] as const;
export const MAX_STORE_AMOUNT = 100000; // ₹ — upper bound for any Store Info amount

const LABELS: Record<(typeof STORE_INFO_FIELDS)[number], string> = {
  freeDeliveryFrom: "Free delivery from",
  deliveryCharge: "Delivery charge",
  freeMicrogreensFrom: "Free microgreens from",
};

const isAmount = (v: unknown): v is number => typeof v === "number" && Number.isInteger(v) && v >= 0 && v <= MAX_STORE_AMOUNT;

/** Stored values with defaults for anything missing or invalid. A read error → defaults (logged). */
export async function getStoreInfo(): Promise<StoreInfo> {
  let doc: any = null;
  try {
    doc = await Setting.findOne({ key: "storeInfo" }).select(STORE_INFO_FIELDS.join(" ")).lean();
  } catch (err: any) {
    console.warn(`[storeInfo] read failed, using defaults: ${err?.message || err}`);
  }
  const out = { ...DEFAULT_STORE_INFO };
  for (const k of STORE_INFO_FIELDS) if (isAmount(doc?.[k])) out[k] = doc[k];
  return out;
}

type Checked = { ok: true; value: StoreInfo } | { ok: false; message: string; field?: string };

/** PUT body: exactly the three fields, each a whole number of rupees from 0 to MAX_STORE_AMOUNT. */
export function checkStoreInfo(body: unknown): Checked {
  if (!body || typeof body !== "object" || Array.isArray(body)) return { ok: false, message: "Invalid request body" };
  const b = body as Record<string, unknown>;
  for (const k of Object.keys(b)) if (!(STORE_INFO_FIELDS as readonly string[]).includes(k)) return { ok: false, message: `Unknown field "${k}"`, field: k };
  const value = {} as StoreInfo;
  for (const k of STORE_INFO_FIELDS) {
    if (!isAmount(b[k])) return { ok: false, message: `${LABELS[k]}: enter whole rupees from 0 to ${MAX_STORE_AMOUNT}.`, field: k };
    value[k] = b[k] as number;
  }
  return { ok: true, value };
}

export async function saveStoreInfo(value: StoreInfo, updatedBy: string): Promise<StoreInfo> {
  await Setting.updateOne({ key: "storeInfo" }, { $set: { ...value, updatedAt: new Date(), updatedBy } }, { upsert: true });
  return getStoreInfo();
}
