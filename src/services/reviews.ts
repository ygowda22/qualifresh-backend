// ═══════════════════════════════════════════════════════════
//  Customer reviews (Phase 1) — the rules, in one place.
//  • A guest website / WhatsApp-popup order gets a random review token. Only its sha256 is stored on
//    the order (hidden); the token itself goes back once, to the browser that placed the order.
//  • The sheet asks about an order only when: the "Ask customers for reviews" switch is ON, the order
//    is Delivered, it has a delivery date and today (India time) is at most 5 days after it, and it was
//    never asked/skipped/rated before. Of several, only the latest delivery is asked.
//  • Text: plain text only (no links, no HTML), at most 500 characters.
// ═══════════════════════════════════════════════════════════
import crypto from "crypto";
import { todayIn, DEFAULT_DELIVERY_CONFIG } from "../config/delivery";
import { CITY_CONFIG, cityKeyOf, OTHER_CITY } from "../config/cities";

export const REVIEW_TOKEN_DAYS = 30;
export const PROMPT_WINDOW_DAYS = 5;
export const MAX_REVIEW_TEXT = 500;
export const MAX_DEVICE_ORDERS = 10;
/** The stars can be changed until Send / closing the form, and at most this long after the first tap. */
export const RATING_CHANGE_MINUTES = 30;
const TZ = DEFAULT_DELIVERY_CONFIG.timeZone;

// ── device tokens ─────────────────────────────────────────
export const hashToken = (token: string) => crypto.createHash("sha256").update(token, "utf8").digest("hex");

/** A new token for a guest order: the token (for the browser) + what is stored on the order. */
export function newReviewToken(now: Date = new Date()) {
  const token = crypto.randomBytes(32).toString("base64url"); // 256 bits, 43 characters
  return { token, fields: { reviewTokenHash: hashToken(token), reviewTokenExp: new Date(now.getTime() + REVIEW_TOKEN_DAYS * 86400_000) } };
}

export const TOKEN_RE = /^[A-Za-z0-9_-]{43}$/;
export const ORDER_NUMBER_RE = /^QF-\d{1,9}$/;

/** Does this token belong to this order (stored hash + expiry)? Constant-time compare. */
export function tokenMatches(token: unknown, storedHash: unknown, exp: unknown, now: Date = new Date()): boolean {
  if (typeof token !== "string" || !TOKEN_RE.test(token) || typeof storedHash !== "string" || storedHash.length !== 64) return false;
  if (!(exp instanceof Date) || isNaN(exp.getTime()) || exp.getTime() <= now.getTime()) return false;
  const a = Buffer.from(hashToken(token), "hex"), b = Buffer.from(storedHash, "hex");
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

// ── dates (India time) ────────────────────────────────────
const ISO = /^\d{4}-\d{2}-\d{2}$/;
export const indiaToday = (now: Date = new Date()) => todayIn(TZ, now);
/** Whole days from a to b ("YYYY-MM-DD"); NaN for bad input. */
export function daysBetween(a: string, b: string): number {
  if (!ISO.test(a) || !ISO.test(b)) return NaN;
  return Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86400_000);
}
/** Earliest delivery date still inside the window today, e.g. today 09-12 → "2026-12-04". */
export function windowStart(today: string): string {
  const d = new Date(`${today}T00:00:00Z`); d.setUTCDate(d.getUTCDate() - PROMPT_WINDOW_DAYS);
  return d.toISOString().slice(0, 10);
}
/** Can the sheet ask about this order today? (Delivered, has a date, at most 5 India days after it.) */
export function inPromptWindow(o: { status?: string; deliveryDate?: string }, today: string): boolean {
  if (o?.status !== "delivered" || typeof o.deliveryDate !== "string" || !ISO.test(o.deliveryDate)) return false;
  const d = daysBetween(o.deliveryDate, today);
  return Number.isFinite(d) && d <= PROMPT_WINDOW_DAYS; // marked Delivered early (before the date) also counts
}
/** The order to ask about: latest delivery date, then the newest order. */
export function pickLatest<T extends { deliveryDate?: string; createdAt?: Date | string }>(orders: T[]): T | null {
  const t = (x: T) => new Date(x.createdAt as any || 0).getTime();
  return [...orders].sort((a, b) => (String(b.deliveryDate).localeCompare(String(a.deliveryDate))) || t(b) - t(a))[0] ?? null;
}
const DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
/** "Wed, 9 Dec" (English, from a "YYYY-MM-DD" date); "" for bad input. */
export function dayDateText(iso: unknown): string {
  if (typeof iso !== "string" || !ISO.test(iso)) return "";
  const d = new Date(`${iso}T00:00:00Z`);
  return `${DAYS[d.getUTCDay()]}, ${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]}`;
}

// ── names shown with a review ─────────────────────────────
/** First letter upper-case when it is a Latin letter (same rule as the Nudge message). */
function capitalLatin(word: string): string {
  const [first = "", ...rest] = Array.from(word);
  const up = first.toUpperCase();
  return /^\p{Script=Latin}$/u.test(first) && Array.from(up).length === 1 ? up + rest.join("") : word;
}
/** First word of a name, first letter capitalised (Latin only); "" when there is none. */
export function firstNameOf(name: unknown): string {
  const w = String(name ?? "").replace(/[<>]/g, "").trim().split(/\s+/)[0] || "";
  return capitalLatin(Array.from(w).slice(0, 40).join(""));
}
/** City for display: a city from config/cities.ts by its label ("pune 411001" → "Pune"); else the typed
 *  city's first part, without numbers, Latin words title-cased ("navi  mumbai" is Mumbai; "nashik" → "Nashik"). */
export function cityDisplay(city: unknown): string {
  const key = cityKeyOf(city);
  if (key !== OTHER_CITY.key) return CITY_CONFIG.find(c => c.key === key)!.label;
  const part = String(city ?? "").split(/[,\n]/)[0].replace(/[<>\d]/g, " ").replace(/[-–.]+$/g, "").replace(/\s+/g, " ").trim();
  return Array.from(part.split(" ").map(w => capitalLatin(w.toLowerCase())).join(" ")).slice(0, 40).join("");
}

// ── review text ───────────────────────────────────────────
// Links: a scheme ("http://"), "www.", or a lower-case domain-looking word (name.com, name.in, bit.ly…).
// The domain test is case-sensitive, so a missing space after a full stop ("good.In fact") is not a link.
const LINK_RE = /(?:\b[a-z][a-z0-9+.-]*:\/\/|\bwww\.)/i;
const DOMAIN_RE = /\b[a-z0-9-]+\.(?:com|in|net|org|io|ly|xyz|info|biz|app|link|site|online|shop|store|live|club|top|ru|cn|tk|uk)(?![a-z0-9])/;
const HTML_RE = /<[^>]*>|[<>]/;
const CONTROL_RE = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F​-‏‪-‮⁦-⁩]/g;
export type TextCheck = { ok: true; value: string } | { ok: false; message: string };
/** Plain text, max 500 characters; "" is allowed (text is optional). */
export function checkReviewText(input: unknown): TextCheck {
  if (input === undefined || input === null) return { ok: true, value: "" };
  if (typeof input !== "string") return { ok: false, message: "Please write your review as plain text." };
  const value = input.replace(/\r\n?/g, "\n").replace(CONTROL_RE, "").replace(/\n{3,}/g, "\n\n").trim();
  if (Array.from(value).length > MAX_REVIEW_TEXT) return { ok: false, message: `Please keep it to ${MAX_REVIEW_TEXT} characters.` };
  if (HTML_RE.test(value)) return { ok: false, message: "Please remove the < and > signs." };
  if (LINK_RE.test(value) || DOMAIN_RE.test(value)) return { ok: false, message: "Please remove links or website addresses." };
  return { ok: true, value };
}

/** "Tomato, Basil, Bok Choy" + more count, from the order's lines. */
export function itemSummary(items: { name?: string }[] | undefined) {
  const names = (items || []).map(i => String(i?.name || "").trim()).filter(Boolean);
  return { items: names.slice(0, 3), more: Math.max(0, names.length - 3) };
}

// ── private feedback: WhatsApp link (same style as the Nudge) ──
export const DEFAULT_SIGNATURE = "Rohit"; // same default as the Nudge signature
export function feedbackText(firstName: string, deliveryDate: unknown, signature: string): string {
  const day = dayDateText(deliveryDate);
  return `Hi ${firstName || "there"}, this is ${signature.trim() || DEFAULT_SIGNATURE} from QualiFresh. ` +
    `Thank you for rating your order${day ? ` of ${day}` : ""}. We're sorry it wasn't perfect. ` +
    `Could you tell us what went wrong so we can make it right?`;
}
/** api.whatsapp.com/send, never wa.me (its redirect breaks emoji — see the Nudge hotfix). */
export const whatsappUrl = (mobile10: string, text: string) => `https://api.whatsapp.com/send?phone=91${mobile10}&text=${encodeURIComponent(text)}`;
