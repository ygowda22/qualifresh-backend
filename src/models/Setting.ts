import mongoose, { Schema, Document } from "mongoose";

// Site-wide settings, one document per key. Today only key "store":
//   { key: "store", orderingEnabled, updatedAt, updatedBy }
// A missing document (or field) means ordering is ON.
export interface ISetting extends Document {
  key:             string;
  orderingEnabled?: boolean;
  updatedAt?:      Date;
  updatedBy?:      string;
}

const SettingSchema = new Schema<ISetting>(
  {
    key:             { type: String, required: true, unique: true },
    orderingEnabled: { type: Boolean },
    updatedAt:       { type: Date },
    updatedBy:       { type: String },
  },
  { collection: "settings" }
);

export const Setting =
  mongoose.models.Setting ||
  mongoose.model<ISetting>("Setting", SettingSchema);
