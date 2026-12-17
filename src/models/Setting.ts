import mongoose, { Schema, Document } from "mongoose";

// Site-wide settings, one document per key:
//   { key: "store", orderingEnabled, updatedAt, updatedBy }  — a missing document (or field) means ordering is ON
//   { key: "sales", monthlyRevenueTarget, nudgeSignature, updatedAt, updatedBy } — admin dashboard target (₹);
//     missing target = no target; missing nudgeSignature = "Rohit" (DEFAULT_NUDGE_SIGNATURE)
//   { key: "reviews", askForReviews, updatedAt, updatedBy } — missing = OFF (no review sheet)
//   { key: "storeInfo", freeDeliveryFrom, deliveryCharge, freeMicrogreensFrom, updatedAt, updatedBy } — whole ₹;
//     missing = defaults in config/storeInfo.ts (500 / 50 / 1500)
export interface ISetting extends Document {
  key:             string;
  orderingEnabled?: boolean;
  monthlyRevenueTarget?: number | null;
  nudgeSignature?: string;
  askForReviews?:  boolean;
  freeDeliveryFrom?:    number;
  deliveryCharge?:      number;
  freeMicrogreensFrom?: number;
  updatedAt?:      Date;
  updatedBy?:      string;
}

const SettingSchema = new Schema<ISetting>(
  {
    key:             { type: String, required: true, unique: true },
    orderingEnabled: { type: Boolean },
    monthlyRevenueTarget: { type: Number },
    nudgeSignature:  { type: String },
    askForReviews:   { type: Boolean },
    freeDeliveryFrom:    { type: Number },
    deliveryCharge:      { type: Number },
    freeMicrogreensFrom: { type: Number },
    updatedAt:      { type: Date },
    updatedBy:       { type: String },
  },
  { collection: "settings" }
);

export const Setting =
  mongoose.models.Setting ||
  mongoose.model<ISetting>("Setting", SettingSchema);
