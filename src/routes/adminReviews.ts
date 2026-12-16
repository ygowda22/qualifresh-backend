// Admin → Reviews (all routes admin only).
//   GET  /api/admin/reviews            → summary, counts, To approve, no-consent list, private feedback
//   GET  /api/admin/reviews/count      → { badge }  (to approve + private feedback not followed up)
//   GET  /api/admin/reviews/settings   → { askForReviews }
//   PUT  /api/admin/reviews/settings   { askForReviews: boolean }
//   POST /api/admin/reviews/:id/approve  testimonial extras (name, location, role, photos, sort, active);
//        message + rating always come from the review (the customer's own words)
//   POST /api/admin/reviews/:id/hide     review hidden + its testimonial (if any) made inactive
//   POST /api/admin/reviews/:id/follow-up  private feedback marked as followed up
import { Router } from "express";
import mongoose from "mongoose";
import { adminOnly, AuthRequest } from "../middleware/auth";
import { Review } from "../models/Review";
import { Order } from "../models/Order";
import { Setting } from "../models/Setting";
import { Testimonial } from "../models/Testimonial";
import { withEnglishNames, orderMobile, orderOriginalName } from "../services/englishNames";
import { feedbackText, whatsappUrl, firstNameOf, DEFAULT_SIGNATURE } from "../services/reviews";
import { askForReviewsOn } from "./reviews";
import { buildBody } from "./testimonials";

const router = Router();
const byOf = (req: AuthRequest) => req.user?.email || String(req.user?.id || "admin");

// what the lists and the badge count
const TO_APPROVE = { kind: "public", status: "pending", consent: true, text: { $exists: true, $ne: "" } };
const NO_CONSENT = { kind: "public", consent: false, text: { $exists: true, $ne: "" } };
const PRIVATE_OPEN = { kind: "private", rating: { $exists: true }, followedUp: { $ne: true } };

async function badgeCount() {
  const [a, b] = await Promise.all([Review.countDocuments(TO_APPROVE), Review.countDocuments(PRIVATE_OPEN)]);
  return { toApprove: a, privateOpen: b, badge: a + b };
}
async function signature(): Promise<string> {
  const doc: any = await Setting.findOne({ key: "sales" }).select("nudgeSignature").lean();
  return typeof doc?.nudgeSignature === "string" && doc.nudgeSignature.trim() ? doc.nudgeSignature.trim() : DEFAULT_SIGNATURE;
}

router.get("/count", adminOnly, async (_req, res) => {
  try { res.set("Cache-Control", "no-store"); res.json(await badgeCount()); }
  catch (err) { console.error(err); res.status(500).json({ message: "Failed to count reviews" }); }
});

router.get("/settings", adminOnly, async (_req, res) => {
  try { res.set("Cache-Control", "no-store"); res.json({ askForReviews: await askForReviewsOn() }); }
  catch (err) { console.error(err); res.status(500).json({ message: "Failed to load review settings" }); }
});

router.put("/settings", adminOnly, async (req: AuthRequest, res) => {
  const body = req.body;
  if (!body || typeof body !== "object" || Array.isArray(body) || Object.keys(body).length !== 1 || typeof body.askForReviews !== "boolean")
    return res.status(400).json({ message: "Send only { askForReviews: true | false }" });
  try {
    await Setting.updateOne({ key: "reviews" }, { $set: { askForReviews: body.askForReviews, updatedAt: new Date(), updatedBy: byOf(req) } }, { upsert: true });
    res.json({ askForReviews: body.askForReviews });
  } catch (err) { console.error(err); res.status(500).json({ message: "Failed to save review settings" }); }
});

router.get("/", adminOnly, async (_req, res) => {
  try {
    res.set("Cache-Control", "no-store");
    const pick = "orderNumber rating text consent displayName city status kind followedUp followedUpAt followedUpBy ratedAt textAt order";
    const [summary, counts, toApprove, noConsent, priv, sig] = await Promise.all([
      Review.aggregate([{ $match: { rating: { $exists: true } } }, { $group: { _id: null, avg: { $avg: "$rating" }, n: { $sum: 1 } } }]),
      badgeCount(),
      Review.find(TO_APPROVE).sort({ textAt: -1 }).limit(500).select(pick).lean(),
      Review.find(NO_CONSENT).sort({ textAt: -1 }).limit(200).select(pick).lean(),
      // open ones first, then the newest
      Review.find({ kind: "private", rating: { $exists: true } }).sort({ followedUp: 1, ratedAt: -1 }).limit(500).select(pick).lean(),
      signature(),
    ]);
    const all = [...toApprove, ...noConsent, ...priv] as any[];
    const orders = await Order.find({ _id: { $in: all.map(r => r.order) } })
      .select("orderNumber guestName guestPhone deliveryDate createdAt orderedAt +nameEnglish").populate("user", "name phone").lean();
    const named = new Map((await withEnglishNames(orders)).map((o: any) => [String(o._id), o]));
    const row = (r: any, withWhatsApp = false) => {
      const o: any = named.get(String(r.order)) || {};
      const mobile = orderMobile(o);
      const original = orderOriginalName(o);
      return {
        id: String(r._id), orderId: String(r.order), orderNumber: r.orderNumber, rating: r.rating, text: r.text || "",
        consent: !!r.consent, displayName: r.displayName || "", city: r.city || "",
        // English form of the display (first) name, as elsewhere in admin; "" when it is the same
        nameEnglish: (() => { const en = firstNameOf(o.nameEnglish); return en && en.toLowerCase() !== String(r.displayName || "").toLowerCase() ? en : ""; })(),
        deliveryDate: o.deliveryDate || "", ratedAt: r.ratedAt, textAt: r.textAt || null,
        ...(withWhatsApp ? {
          followedUp: !!r.followedUp, followedUpAt: r.followedUpAt || null, followedUpBy: r.followedUpBy || "",
          whatsappUrl: mobile ? whatsappUrl(mobile, feedbackText(firstNameOf(original) || r.displayName, o.deliveryDate, sig)) : null,
        } : {}),
      };
    };
    res.json({
      summary: { average: summary[0] ? Math.round(summary[0].avg * 10) / 10 : null, rated: summary[0]?.n || 0 },
      counts,
      toApprove: toApprove.map(r => row(r)),
      noConsent: noConsent.map(r => row(r)),
      private: priv.map(r => row(r, true)),
    });
  } catch (err) {
    console.error(err);
    res.status(500).json({ message: "Failed to load reviews" });
  }
});

const badId = (id: string) => !mongoose.isValidObjectId(id);

router.post("/:id/approve", adminOnly, async (req: AuthRequest, res) => {
  try {
    if (badId(req.params.id)) return res.status(404).json({ message: "Review not found" });
    const review: any = await Review.findById(req.params.id).lean();
    if (!review) return res.status(404).json({ message: "Review not found" });
    if (review.kind !== "public" || !review.text || review.consent !== true)
      return res.status(409).json({ code: "NO_CONSENT", message: "Only 4–5 star reviews with text that the customer allowed us to show can be approved." });
    if (review.status !== "pending") return res.status(409).json({ code: "NOT_PENDING", message: "This review has already been handled." });

    // claim first, so two admins can't make two testimonials
    const claimed = await Review.updateOne({ _id: review._id, status: "pending" }, { $set: { status: "approved", approvedAt: new Date(), approvedBy: byOf(req) } });
    if (!claimed.modifiedCount) return res.status(409).json({ code: "NOT_PENDING", message: "This review has already been handled." });
    try {
      const extras = buildBody(req); // the usual testimonial fields, cleaned the usual way
      const t = await Testimonial.create({
        ...extras,
        name: extras.name || review.displayName || "Customer",
        location: extras.location,
        message: review.text, rating: review.rating,            // the customer's own words and stars
        verified: true, review: review._id, orderNumber: review.orderNumber,
      });
      await Review.updateOne({ _id: review._id }, { $set: { testimonial: t._id } });
      const saved = await Testimonial.findById(t._id).select("+review +orderNumber");
      res.status(201).json(saved);
    } catch (e) {
      await Review.updateOne({ _id: review._id }, { $set: { status: "pending" }, $unset: { approvedAt: 1, approvedBy: 1 } });
      throw e;
    }
  } catch (err) {
    console.error(err);
    res.status(500).json({ message: "Failed to approve the review" });
  }
});

router.post("/:id/hide", adminOnly, async (req: AuthRequest, res) => {
  try {
    if (badId(req.params.id)) return res.status(404).json({ message: "Review not found" });
    const review: any = await Review.findById(req.params.id).lean();
    if (!review || review.kind !== "public") return res.status(404).json({ message: "Review not found" });
    await Review.updateOne({ _id: review._id }, { $set: { status: "hidden", hiddenAt: new Date(), hiddenBy: byOf(req) } });
    if (review.testimonial) await Testimonial.updateOne({ _id: review.testimonial }, { $set: { isActive: false } });
    res.json({ ok: true });
  } catch (err) {
    console.error(err);
    res.status(500).json({ message: "Failed to hide the review" });
  }
});

router.post("/:id/follow-up", adminOnly, async (req: AuthRequest, res) => {
  try {
    if (badId(req.params.id)) return res.status(404).json({ message: "Review not found" });
    const u = await Review.updateOne({ _id: req.params.id, kind: "private" }, { $set: { followedUp: true, followedUpAt: new Date(), followedUpBy: byOf(req) } });
    if (!u.matchedCount) return res.status(404).json({ message: "Review not found" });
    res.json({ ok: true });
  } catch (err) {
    console.error(err);
    res.status(500).json({ message: "Failed to save" });
  }
});

export default router;
