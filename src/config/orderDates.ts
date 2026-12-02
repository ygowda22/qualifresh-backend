// Order date and delivery date rules for admin-entered orders and admin delivery-date changes.
// All calendar dates are "YYYY-MM-DD" in the delivery config's time zone (India time).
import { getDeliveryConfig, todayIn, weekdayOf, isRealDate, type DeliveryConfig } from "./delivery";

export const ORDER_DATE_MAX_PAST_MONTHS = 12;   // order date: at most 12 months back
export const DELIVERY_DATE_MAX_FUTURE_YEARS = 1; // delivery date: typo guard
export const CLOCK_TOLERANCE_MS = 2 * 60 * 1000; // a browser clock a little ahead is not "the future"

const DAY_NAMES = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const shiftIso = (iso: string, { years = 0, months = 0 }) => {
  const d = new Date(`${iso}T00:00:00Z`), day = d.getUTCDate();
  d.setUTCDate(1); d.setUTCFullYear(d.getUTCFullYear() + years, d.getUTCMonth() + months);
  const last = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)).getUTCDate();
  d.setUTCDate(Math.min(day, last)); // 29 Feb + 1 year → 28 Feb
  return d.toISOString().slice(0, 10);
};
/** "02-12-2026" */
export const dmy = (iso: string) => `${iso.slice(8, 10)}-${iso.slice(5, 7)}-${iso.slice(0, 4)}`;

type Check<T> = { ok: true; value: T } | { ok: false; message: string };

/** The India-time calendar date an order was placed: its order date if set, else its creation time. */
export function orderDateOf(order: { orderedAt?: Date | null; createdAt?: Date | null }, cfg: DeliveryConfig): string {
  const d = order.orderedAt || order.createdAt;
  return d ? todayIn(cfg.timeZone, new Date(d)) : "";
}

/** Order date + time chosen by the admin: a real time, not in the future, at most 12 months back. */
export function checkOrderedAt(value: unknown, cfg: DeliveryConfig, now: Date = new Date()): Check<Date> {
  if (typeof value !== "string" || !value.trim() || isNaN(Date.parse(value))) return { ok: false, message: "Choose the order date and time." };
  const d = new Date(value);
  if (d.getTime() > now.getTime() + CLOCK_TOLERANCE_MS) return { ok: false, message: "The order date can't be in the future." };
  const earliest = shiftIso(todayIn(cfg.timeZone, now), { months: -ORDER_DATE_MAX_PAST_MONTHS });
  if (todayIn(cfg.timeZone, d) < earliest) return { ok: false, message: `The order date can be at most ${ORDER_DATE_MAX_PAST_MONTHS} months back.` };
  return { ok: true, value: d };
}

/** Delivery date: a real date, not before the order date, at most 1 year from today. Any weekday. */
export function checkDeliveryDate(value: unknown, orderDate: string, cfg: DeliveryConfig, now: Date = new Date()): Check<string> {
  const iso = typeof value === "string" ? value.trim() : "";
  if (!isRealDate(iso)) return { ok: false, message: "Choose a delivery date." };
  if (orderDate && iso < orderDate) return { ok: false, message: `The delivery date can't be before the order date (${dmy(orderDate)}).` };
  if (iso > shiftIso(todayIn(cfg.timeZone, now), { years: DELIVERY_DATE_MAX_FUTURE_YEARS })) return { ok: false, message: "The delivery date can be at most 1 year from today." };
  return { ok: true, value: iso };
}

/**
 * The delivery fields stored on an order for a date. A configured delivery day gets its config key,
 * label and time window (exactly like website orders); any other day gets its English name.
 */
export function deliveryFieldsFor(iso: string, cfg: DeliveryConfig): { deliverySlot: string; deliveryDay: string; deliveryDate: string; deliveryWindow?: string } {
  const day = cfg.days.find(d => d.weekday === weekdayOf(iso));
  if (day) return { deliverySlot: day.label, deliveryDay: day.key, deliveryDate: iso, ...(day.window ? { deliveryWindow: day.window } : {}) };
  const name = DAY_NAMES[weekdayOf(iso)];
  return { deliverySlot: name, deliveryDay: name.toLowerCase(), deliveryDate: iso };
}

export { getDeliveryConfig };
