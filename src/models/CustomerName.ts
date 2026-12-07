import mongoose, { Schema, Document } from "mongoose";

// An admin's correction of a customer's English name, for every order of that mobile number
// (past and future). Orders themselves are never rewritten. Admin screens only.
export interface ICustomerName extends Document {
  mobile: string;            // 10-digit mobile (same normalising as the dashboard's customer grouping)
  nameEnglish: string;       // "" = no correction (automatic name)
  updatedBy: string;         // admin email
  updatedAt: Date;
  history: { nameEnglish: string; by: string; at: Date }[]; // every change, oldest first ("" = back to automatic)
}

const CustomerNameSchema = new Schema<ICustomerName>({
  mobile:      { type: String, required: true, unique: true },
  nameEnglish: { type: String, default: "" }, // "" = correction removed: the automatic name is used again
  updatedBy:   { type: String, required: true },
  updatedAt:   { type: Date, required: true },
  history:     { type: [{ _id: false, nameEnglish: String, by: String, at: Date }], default: [] },
}, { collection: "customer_names" });

export const CustomerName =
  mongoose.models.CustomerName || mongoose.model<ICustomerName>("CustomerName", CustomerNameSchema);
