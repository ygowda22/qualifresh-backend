// Customer review routes (Phase 1). Every call names ONE order in one of two ways:
//   device:  { orderNumber, token }  — the token the browser got when it placed that guest order
//   account: { orderId } + the customer's login token — only orders linked to that account
// Nothing here ever returns a customer's name, phone or address.
//
//   POST /api/reviews/prompt   { orders: [{ orderNumber, token }] } (+ login) → { prompt: {...} | null }
//   POST /api/reviews/skip     { ref }
//   POST /api/reviews/rate     { ref, rating, via? }   first tap saves; a later tap CHANGES it until final
//   POST /api/reviews/done     { ref }                 form closed after a rating → final
//   POST /api/reviews/comment  { ref, text, consent }  Send → rating + text final
//   GET  /api/reviews/my       (login) → { ratings: [{ orderId, rating }] }
import { Router, Request, Response } from "express";
import mongoose from "mongoose";
import { Order } from "../models/Order";
import { Review } from "../models/Review";
import { Setting } from "../models/Setting";
import { customerIdFromToken } from "../middleware/auth";
import { makeLimiter, clientIp } from "../utils/rateLimit";
import {
  tokenMatches, ORDER_NUMBER_RE, TOKEN_RE, MAX_DEVICE_ORDERS, indiaToday, windowStart, inPromptWindow, pickLatest,
  itemSummary, dayDateText, checkReviewText, firstNameOf, cityDisplay, RATING_CHANGE_MINUTES,
} from "../services/reviews";

const router = Router();
const TEN_MIN = 10 * 60_000;
const promptByIp = makeLimiter(30, TEN_MIN);   // page loads
const writeByIp  = makeLimiter(30, TEN_MIN);   // skip / rate / comment
const writeByRef = makeLimiter(20, TEN_MIN);   // per order (device token or account order); star changes included

/** Is the "Ask customers for reviews" switch on? Missing = OFF. */
export async function askForReviewsOn(): Promise<boolean> {
  const doc: any = await Setting.findOne({ key: "reviews" }).select("askForReviews").lean();
  return doc?.askForReviews === true;
}

const tooMany = (res: Response) => res.status(429).json({ code: "RATE_LIMITED", message: "Too many tries. Please wait a few minutes." });
const notFound = (res: Response) => res.status(404).json({ code: "NOT_FOUND", message: "We couldn't find this order." });

type Resolved = { order: any; refKey: string } | null;
/** The order a request names, only if this caller may use it. */
async function resolveRef(req: Request, ref: any): Promise<Resolved> {
  if (!ref || typeof ref !== "object" || Array.isArray(ref)) return null;
  const select = "orderNumber user guestName city status deliveryDate items createdAt";
  if (typeof ref.orderId === "string") {
    if (!mongoose.isValidObjectId(ref.orderId)) return null;
    const uid = await customerIdFromToken(req);
    if (!uid) return null;
    const order = await Order.findOne({ _id: ref.orderId, user: uid }).select(select).populate("user", "name").lean();
    return order ? { order, refKey: `a:${ref.orderId}` } : null;
  }
  if (typeof ref.orderNumber === "string" && typeof ref.token === "string" && ORDER_NUMBER_RE.test(ref.orderNumber) && TOKEN_RE.test(ref.token)) {
    const order: any = await Order.findOne({ orderNumber: ref.orderNumber }).select(`${select} +reviewTokenHash +reviewTokenExp`).lean();
    if (!order || !tokenMatches(ref.token, order.reviewTokenHash, order.reviewTokenExp)) return null;
    delete order.reviewTokenHash; delete order.reviewTokenExp;
    return { order, refKey: `d:${ref.orderNumber}` };
  }
  return null;
}

// POST /api/reviews/prompt — the one order to ask about now, or null. Marks it as asked (once only).
router.post("/prompt", async (req, res) => {
  try {
    res.set("Cache-Control", "no-store");
    if (!promptByIp(clientIp(req))) return tooMany(res);
    if (!(await askForReviewsOn())) return res.json({ prompt: null });
    const today = indiaToday(), from = windowStart(today);
    const candidates: { order: any; via: "device" | "account" }[] = [];

    // account: delivered orders linked to the logged-in customer
    const uid = await customerIdFromToken(req);
    if (uid) {
      const mine = await Order.find({ user: uid, status: "delivered", deliveryDate: { $gte: from } }).select("orderNumber status deliveryDate items createdAt").lean();
      for (const o of mine) candidates.push({ order: o, via: "account" });
    }
    // device: guest orders this browser placed (order number + its token)
    const list = Array.isArray(req.body?.orders) ? req.body.orders.slice(0, MAX_DEVICE_ORDERS) : [];
    const refs = list.filter((r: any) => r && typeof r.orderNumber === "string" && ORDER_NUMBER_RE.test(r.orderNumber) && typeof r.token === "string" && TOKEN_RE.test(r.token));
    if (refs.length) {
      const found: any[] = await Order.find({ orderNumber: { $in: refs.map((r: any) => r.orderNumber) }, status: "delivered", deliveryDate: { $gte: from } })
        .select("orderNumber status deliveryDate items createdAt +reviewTokenHash +reviewTokenExp").lean();
      for (const o of found) {
        const r = refs.find((x: any) => x.orderNumber === o.orderNumber);
        if (r && tokenMatches(r.token, o.reviewTokenHash, o.reviewTokenExp)) candidates.push({ order: o, via: "device" });
      }
    }
    const eligible = candidates.filter(c => inPromptWindow(c.order, today));
    if (!eligible.length) return res.json({ prompt: null });
    // only the LATEST qualifying order is ever asked: once it has been asked (or skipped / rated), older
    // orders are never asked automatically (My Orders → "Rate this order" still works for them)
    const pick = pickLatest(eligible.map(c => c.order));
    if (!pick) return res.json({ prompt: null });
    if (await Review.exists({ order: pick._id })) return res.json({ prompt: null }); // asked already
    const via = eligible.find(c => c.order === pick)!.via;

    // claim it: only the first call creates the document (two tabs at once → one sheet)
    const r = await Review.updateOne(
      { order: pick._id },
      { $setOnInsert: { order: pick._id, orderNumber: pick.orderNumber, promptedAt: new Date(), ...(via === "account" ? { user: uid } : {}) } },
      { upsert: true },
    );
    if (!r.upsertedCount) return res.json({ prompt: null });
    res.json({ prompt: {
      via, orderNumber: pick.orderNumber, ...(via === "account" ? { orderId: String(pick._id) } : {}),
      deliveryDate: pick.deliveryDate, dayText: dayDateText(pick.deliveryDate), ...itemSummary(pick.items),
    } });
  } catch (err) {
    console.error(err);
    res.status(500).json({ message: "Failed to load the review prompt" });
  }
});

/** Shared start of skip / rate / comment: limits + the order (must be delivered). */
async function start(req: Request, res: Response): Promise<Resolved | undefined> {
  if (!writeByIp(clientIp(req))) { tooMany(res); return undefined; }
  const r = await resolveRef(req, req.body?.ref);
  if (!r) { notFound(res); return undefined; }
  if (!writeByRef(r.refKey)) { tooMany(res); return undefined; }
  if (r.order.status !== "delivered") { res.status(409).json({ code: "NOT_DELIVERED", message: "You can rate an order once it has been delivered." }); return undefined; }
  return r;
}

// POST /api/reviews/skip — Skip / ✕ / Escape: never asked again (a rating from My Orders stays possible).
router.post("/skip", async (req, res) => {
  try {
    const r = await start(req, res); if (!r) return;
    const o = r.order;
    await Review.updateOne({ order: o._id }, { $set: { skippedAt: new Date() }, $setOnInsert: { order: o._id, orderNumber: o.orderNumber } }, { upsert: true });
    res.json({ ok: true });
  } catch (err) {
    console.error(err);
    res.status(500).json({ message: "Failed to save" });
  }
});

// POST /api/reviews/rate — saved the moment a star is tapped. One rating per order: the customer may
// change the stars until Send / closing the form (and at most RATING_CHANGE_MINUTES); then it is final.
router.post("/rate", async (req, res) => {
  try {
    const rating = req.body?.rating;
    if (typeof rating !== "number" || !Number.isInteger(rating) || rating < 1 || rating > 5)
      return res.status(400).json({ message: "Choose 1 to 5 stars." });
    const r = await start(req, res); if (!r) return;
    const o = r.order;
    const kind = rating >= 4 ? "public" : "private";
    const alreadyRated = () => res.status(409).json({ code: "ALREADY_RATED", message: "This order has already been rated. Thank you!" });
    const existing: any = await Review.findOne({ order: o._id, rating: { $exists: true } }).select("rating kind textAt finalAt ratedAt").lean();
    if (existing) {
      // a change of stars: only while not final (no Send, not closed, within the time limit)
      const cutoff = new Date(Date.now() - RATING_CHANGE_MINUTES * 60_000);
      if (existing.textAt || existing.finalAt || !existing.ratedAt || existing.ratedAt < cutoff) return alreadyRated();
      const update: any = { $set: { rating, kind } };
      if (kind !== existing.kind) {
        if (kind === "private") update.$set.followedUp = false;
        else update.$unset = { followedUp: 1 };
      }
      const u = await Review.updateOne({ _id: existing._id, textAt: { $exists: false }, finalAt: { $exists: false }, ratedAt: { $gte: cutoff } }, update);
      if (!u.matchedCount) return alreadyRated();
      return res.json({ ok: true, rating, kind, changed: true });
    }
    const name = o.user && typeof o.user === "object" ? o.user.name : o.guestName;
    const set: any = {
      rating, ratedAt: new Date(), ratedVia: req.body?.via === "my-orders" ? "my-orders" : "sheet", kind,
      displayName: firstNameOf(name), city: cityDisplay(o.city),
      ...(kind === "private" ? { followedUp: false } : {}),
    };
    try {
      await Review.updateOne(
        { order: o._id, rating: { $exists: false } },
        { $set: set, $setOnInsert: { order: o._id, orderNumber: o.orderNumber, ...(o.user ? { user: o.user._id || o.user } : {}) } },
        { upsert: true },
      );
    } catch (e: any) {
      if (e?.code === 11000) return res.status(409).json({ code: "ALREADY_RATED", message: "This order has already been rated. Thank you!" });
      throw e;
    }
    res.json({ ok: true, rating, kind });
  } catch (err) {
    console.error(err);
    res.status(500).json({ message: "Failed to save your rating" });
  }
});

// POST /api/reviews/done — the form was closed after a rating (✕ / Escape / Close): the stars are final.
router.post("/done", async (req, res) => {
  try {
    const r = await start(req, res); if (!r) return;
    await Review.updateOne({ order: r.order._id, rating: { $exists: true }, finalAt: { $exists: false } }, { $set: { finalAt: new Date() } });
    res.json({ ok: true });
  } catch (err) {
    console.error(err);
    res.status(500).json({ message: "Failed to save" });
  }
});

// POST /api/reviews/comment — once, after the rating. 4–5★: text + "OK to show" (→ admin approval);
// 1–3★: private text for the admin only (consent is ignored).
router.post("/comment", async (req, res) => {
  try {
    const t = checkReviewText(req.body?.text);
    if (!t.ok) return res.status(400).json({ code: "BAD_TEXT", message: t.message });
    const r = await start(req, res); if (!r) return;
    const review: any = await Review.findOne({ order: r.order._id }).select("rating kind textAt").lean();
    if (!review?.rating) return res.status(409).json({ code: "NOT_RATED", message: "Please choose your stars first." });
    if (review.textAt) return res.status(409).json({ code: "ALREADY_SENT", message: "Your review has already been sent. Thank you!" });
    const isPublic = review.kind === "public";
    const consent = isPublic && req.body?.consent === true;
    const now = new Date();
    const set: any = { textAt: now, finalAt: now, consent, ...(t.value ? { text: t.value } : {}) };
    if (isPublic && t.value && consent) set.status = "pending"; // → admin "To approve"
    const u = await Review.updateOne({ _id: review._id, textAt: { $exists: false } }, { $set: set });
    if (!u.modifiedCount) return res.status(409).json({ code: "ALREADY_SENT", message: "Your review has already been sent. Thank you!" });
    res.json({ ok: true });
  } catch (err) {
    console.error(err);
    res.status(500).json({ message: "Failed to send your review" });
  }
});

// GET /api/reviews/my — the logged-in customer's ratings, for My Orders (its order list is unchanged).
router.get("/my", async (req, res) => {
  try {
    res.set("Cache-Control", "no-store");
    const uid = await customerIdFromToken(req);
    if (!uid) return res.status(401).json({ message: "Please log in" });
    const ids = (await Order.find({ user: uid }).select("_id").lean()).map((o: any) => o._id);
    const reviews: any[] = ids.length ? await Review.find({ order: { $in: ids }, rating: { $exists: true } }).select("order rating").lean() : [];
    res.json({ ratings: reviews.map(r => ({ orderId: String(r.order), rating: r.rating })) });
  } catch (err) {
    console.error(err);
    res.status(500).json({ message: "Failed to load ratings" });
  }
});

export default router;
