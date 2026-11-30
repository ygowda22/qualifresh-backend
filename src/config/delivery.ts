// ═══════════════════════════════════════════════════════════
//  QualiFresh — delivery slots (single source of truth)
//  Delivery days and an optional time window per day. Everything that needs the slots
//  reads them through getDeliveryConfig() — later this can read from the database
//  (admin "Delivery settings"), without changing any caller.
//  All date maths is in India time (Asia/Kolkata), whatever the server's own time zone.
// ═══════════════════════════════════════════════════════════

export interface DeliveryDay {
  key: string;      // fixed English key stored on orders, e.g. "wednesday"
  label: string;    // English display name, e.g. "Wednesday"
  weekday: number;  // 0 = Sunday … 6 = Saturday
  window: string;   // optional time window, e.g. "9am–1pm" ("" = none)
}
export interface DeliveryConfig { timeZone: string; days: DeliveryDay[] }

export const DEFAULT_DELIVERY_CONFIG: DeliveryConfig = {
  timeZone: "Asia/Kolkata",
  days: [
    { key: "wednesday", label: "Wednesday", weekday: 3, window: "" },
    { key: "saturday",  label: "Saturday",  weekday: 6, window: "" },
  ],
};

/** The ONE place the delivery config is read from. */
export async function getDeliveryConfig(): Promise<DeliveryConfig> {
  return DEFAULT_DELIVERY_CONFIG;
}

// ── calendar helpers (dates as "YYYY-MM-DD" strings in the config time zone) ─
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const ISO_DATE = /^(\d{4})-(\d{2})-(\d{2})$/;

/** Today's date in the given time zone. */
export function todayIn(timeZone: string, now: Date = new Date()): string {
  const p = Object.fromEntries(new Intl.DateTimeFormat("en-GB", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" })
    .formatToParts(now).map(x => [x.type, x.value]));
  return `${p.year}-${p.month}-${p.day}`;
}
function toUtc(iso: string): Date { return new Date(`${iso}T00:00:00Z`); }
function addDays(iso: string, n: number): string { const d = toUtc(iso); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); }
export function weekdayOf(iso: string): number { return toUtc(iso).getUTCDay(); }
export function isRealDate(iso: string): boolean {
  const m = ISO_DATE.exec(iso); if (!m) return false;
  return toUtc(iso).toISOString().slice(0, 10) === iso;
}

export interface UpcomingSlot { key: string; label: string; window: string; date: string }

/** The next date of EACH delivery day, strictly after today (never today or a past date), sorted by date. */
export function upcomingSlots(cfg: DeliveryConfig, now: Date = new Date()): UpcomingSlot[] {
  const today = todayIn(cfg.timeZone, now), wd = weekdayOf(today);
  return cfg.days
    .map(d => ({ key: d.key, label: d.label, window: d.window || "", date: addDays(today, ((d.weekday - wd + 7) % 7) || 7) }))
    .sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
}

/** "Wednesday, 2 Dec 2026" (+ " (9am–1pm)" when the day has a window). */
export function slotText(label: string, date?: string, window?: string): string {
  let s = label;
  if (date && isRealDate(date)) { const d = toUtc(date); s += `, ${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]} ${d.getUTCFullYear()}`; }
  if (window) s += ` (${window})`;
  return s;
}

// Day names that customers' browsers have translated the slot into (seen in stored orders, plus
// common languages). Used to read old-format requests and to show old orders in English.
const TRANSLATED_DAY_NAMES: Record<string, string> = {
  "수요일": "wednesday", "토요일": "saturday",                       // Korean
  "mercredi": "wednesday", "samedi": "saturday",                   // French
  "水曜日": "wednesday", "土曜日": "saturday",                       // Japanese
  "周三": "wednesday", "星期三": "wednesday", "週三": "wednesday",   // Chinese
  "周六": "saturday", "星期六": "saturday", "週六": "saturday",
  "बुधवार": "wednesday", "शनिवार": "saturday",                     // Hindi / Marathi
  "mittwoch": "wednesday", "samstag": "saturday",                  // German
  "miércoles": "wednesday", "miercoles": "wednesday", "sábado": "saturday", "sabado": "saturday", // Spanish / Portuguese
  "mercoledì": "wednesday", "mercoledi": "wednesday", "sabato": "saturday", // Italian
  "quarta-feira": "wednesday", "woensdag": "wednesday", "zaterdag": "saturday",
  "среда": "wednesday", "суббота": "saturday",                     // Russian
};

/** Key of the delivery day a stored/sent slot text means ("Wednesday", "Mercredi", "Saturday  周六" …), or null. */
export function dayKeyFromText(text: unknown, cfg: DeliveryConfig): string | null {
  const t = String(text ?? "").trim().toLowerCase();
  if (!t) return null;
  for (const d of cfg.days) if (t === d.key || t.includes(d.label.toLowerCase())) return d.key;
  const known = (k?: string) => (k && cfg.days.some(d => d.key === k) ? k : null);
  if (known(TRANSLATED_DAY_NAMES[t])) return TRANSLATED_DAY_NAMES[t];
  for (const tok of t.split(/[\s,.;:()/|·-]+/u)) if (known(TRANSLATED_DAY_NAMES[tok])) return TRANSLATED_DAY_NAMES[tok];
  return null;
}

export type SlotResult =
  | { ok: true; slot: { deliveryDay: string; deliveryDate: string; deliveryWindow?: string; deliverySlot: string } }
  | { ok: false; status: 400; body: { message: string; code: string } };

const fail = (message: string, code: string): SlotResult => ({ ok: false, status: 400, body: { message, code } });

/**
 * Validates the delivery slot sent with an order (the server never trusts the client):
 *  - new format: deliveryDay (key) + deliveryDate ("YYYY-MM-DD") must be the next upcoming date of that day;
 *  - old format (tabs opened before this release): deliverySlot text only → that day's next upcoming date.
 * Returns the fields to store; deliverySlot is always the English label.
 */
export async function resolveDeliverySlot(body: { deliveryDay?: unknown; deliveryDate?: unknown; deliverySlot?: unknown }, now: Date = new Date()): Promise<SlotResult> {
  const cfg = await getDeliveryConfig();
  const upcoming = upcomingSlots(cfg, now);
  const out = (key: string, date: string): SlotResult => {
    const d = cfg.days.find(x => x.key === key)!;
    return { ok: true, slot: { deliveryDay: d.key, deliveryDate: date, ...(d.window ? { deliveryWindow: d.window } : {}), deliverySlot: d.label } };
  };
  if (body.deliveryDay !== undefined || body.deliveryDate !== undefined) {
    const day = cfg.days.find(d => d.key === String(body.deliveryDay ?? "").trim().toLowerCase());
    if (!day) return fail("Please choose a delivery day we deliver on.", "DELIVERY_DAY_INVALID");
    const date = String(body.deliveryDate ?? "").trim();
    if (!isRealDate(date)) return fail("Please choose a delivery date.", "DELIVERY_DATE_INVALID");
    if (weekdayOf(date) !== day.weekday) return fail(`That date is not a ${day.label}. Please choose another delivery date.`, "DELIVERY_DATE_INVALID");
    if (date <= todayIn(cfg.timeZone, now)) return fail("This delivery date has passed — please choose another.", "DELIVERY_DATE_PASSED");
    if (upcoming.find(u => u.key === day.key)?.date !== date) return fail("Please choose one of the upcoming delivery dates.", "DELIVERY_DATE_INVALID");
    return out(day.key, date);
  }
  const key = dayKeyFromText(body.deliverySlot, cfg);
  if (!key) return fail("Please choose a delivery slot.", "DELIVERY_DAY_INVALID");
  return out(key, upcoming.find(u => u.key === key)!.date);
}
