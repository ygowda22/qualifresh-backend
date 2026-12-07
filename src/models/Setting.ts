import mongoose, { Schema, Document } from "mongoose";

// Site-wide settings, one document per key:
//   { key: "store", orderingEnabled, updatedAt, updatedBy }  — a missing document (or field) means ordering is ON
//   { key: "sales", monthlyRevenueTarget, updatedAt, updatedBy } — admin dashboard target (₹); missing = no target
export interface ISetting extends Document {
  key:             string;
  orderingEnabled?: boolean;
  monthlyRevenueTarget?: number | null;
  updatedAt?:      Date;
  updatedBy?:      string;
}

const SettingSchema = new Schema<ISetting>(
  {
    key:             { type: String, required: true, unique: true },
    orderingEnabled: { type: Boolean },
    monthlyRevenueTarget: { type: Number },
    updatedAt:       { type: Date },
    updatedBy:       { type: String },
  },
  { collection: "settings" }
);

export const Setting =
  mongoose.models.Setting ||
  mongoose.model<ISetting>("Setting", SettingSchema);
