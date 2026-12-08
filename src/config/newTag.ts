// ═══════════════════════════════════════════════════════════
//  NEW tag on products — one rule, set only by the server (admin routes).
//  Product.newUntil = the LAST moment the tag shows: 23:59:59.999 India time on the 14th day
//  after the tag was switched on (creation or re-promote). "NEW until Wednesday, 23-12-2026"
//  is therefore true all of that Wednesday. Empty → no tag. No scheduled job: the shop simply
//  compares now with newUntil (and hides the tag while the product is out of stock).
// ═══════════════════════════════════════════════════════════
import { todayIn, DEFAULT_DELIVERY_CONFIG } from "./delivery";

export const NEW_TAG_DAYS = 14;
const IST_OFFSET_MIN = 330; // Asia/Kolkata is UTC+5:30 all year (no daylight saving)

/** newUntil for a tag switched on at `now`: end of the India day NEW_TAG_DAYS later. */
export function newUntilFrom(now: Date = new Date()): Date {
  const [y, m, d] = todayIn(DEFAULT_DELIVERY_CONFIG.timeZone, now).split("-").map(Number);
  // start of the India day (day + NEW_TAG_DAYS + 1), minus 1 ms
  return new Date(Date.UTC(y, m - 1, d + NEW_TAG_DAYS + 1) - IST_OFFSET_MIN * 60_000 - 1);
}

/** The tag counts as switched on (ignores stock: stock only hides it on the shop). */
export function newTagActive(newUntil: Date | string | null | undefined, now: Date = new Date()): boolean {
  if (!newUntil) return false;
  const t = new Date(newUntil).getTime();
  return Number.isFinite(t) && now.getTime() <= t;
}

/**
 * The admin's tickbox → the newUntil to save. The browser never sends a date: any `newUntil` in the
 * request is ignored. Returns `undefined` = leave newUntil unchanged.
 *   create: ticked (or not sent) → now + 14 days; unticked → empty.
 *   update: ticked → keep the current date if the tag is on, else now + 14 days (re-promote);
 *           unticked → empty; not sent (e.g. the image-upload save) → unchanged.
 */
export function newUntilForSave(
  showNewTag: unknown, current: Date | null | undefined, isCreate: boolean, now: Date = new Date(),
): Date | null | undefined {
  const asked = showNewTag === undefined ? (isCreate ? true : undefined) : showNewTag === true || showNewTag === "true";
  if (asked === undefined) return undefined;
  if (!asked) return null;
  if (!isCreate && newTagActive(current, now)) return undefined;
  return newUntilFrom(now);
}
