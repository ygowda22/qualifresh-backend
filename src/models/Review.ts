import mongoose, { Schema, Document } from "mongoose";

// Customer reviews (Phase 1): ONE document per order (unique `order`), created the first time the
// review sheet is shown for that order, or when the customer rates it from My Orders.
//   promptedAt — the sheet was shown (each order is asked automatically once only)
//   skippedAt  — the customer pressed Skip / ✕ / Escape (never asked again)
//   rating     — 1–5, saved when a star is tapped; can be changed until finalAt (Send / form closed,
//                at most 30 minutes after the first tap)
//   finalAt    — the rating (and text) can no longer change
//   text/consent — sent once after the rating (4–5★: optional text + "OK to show"; 1–3★: private)
//   kind       — "public" (4–5★) or "private" (1–3★, admin only, never on the website)
//   status     — public reviews: pending → approved (testimonial made) / hidden
//   followedUp — private feedback: the admin has contacted the customer
export interface IReview extends Document {
  order:        mongoose.Types.ObjectId;
  orderNumber:  string;
  user?:        mongoose.Types.ObjectId;
  promptedAt?:  Date;
  skippedAt?:   Date;
  rating?:      number;
  ratedAt?:     Date;
  ratedVia?:    "sheet" | "my-orders";
  kind?:        "public" | "private";
  text?:        string;
  consent?:     boolean;
  textAt?:      Date;
  finalAt?:     Date;
  displayName?: string;
  city?:        string;
  status?:      "pending" | "approved" | "hidden";
  testimonial?: mongoose.Types.ObjectId;
  approvedAt?:  Date;
  approvedBy?:  string;
  hiddenAt?:    Date;
  hiddenBy?:    string;
  followedUp?:  boolean;
  followedUpAt?: Date;
  followedUpBy?: string;
}

const ReviewSchema = new Schema<IReview>(
  {
    order:        { type: Schema.Types.ObjectId, ref: "Order", required: true, unique: true },
    orderNumber:  { type: String, required: true },
    user:         { type: Schema.Types.ObjectId, ref: "User" },
    promptedAt:   { type: Date },
    skippedAt:    { type: Date },
    rating:       { type: Number, min: 1, max: 5 },
    ratedAt:      { type: Date },
    ratedVia:     { type: String, enum: ["sheet", "my-orders"] },
    kind:         { type: String, enum: ["public", "private"] },
    text:         { type: String, maxlength: 500 },
    consent:      { type: Boolean },
    textAt:       { type: Date },
    finalAt:      { type: Date },
    displayName:  { type: String },
    city:         { type: String },
    status:       { type: String, enum: ["pending", "approved", "hidden"] },
    testimonial:  { type: Schema.Types.ObjectId, ref: "Testimonial" },
    approvedAt:   { type: Date },
    approvedBy:   { type: String },
    hiddenAt:     { type: Date },
    hiddenBy:     { type: String },
    followedUp:   { type: Boolean },
    followedUpAt: { type: Date },
    followedUpBy: { type: String },
  },
  { timestamps: true, collection: "reviews" }
);
ReviewSchema.index({ user: 1 });
ReviewSchema.index({ rating: 1, kind: 1, status: 1 });

export const Review =
  mongoose.models.Review || mongoose.model<IReview>("Review", ReviewSchema);
