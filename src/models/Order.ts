import mongoose, { Schema, Document } from "mongoose";

export interface IOrderItem {
  productId: mongoose.Types.ObjectId;
  name: string;
  slug: string;
  quantity: number;
  price: number;
  weightKg?: number; // actual weight for per-kg items (set by admin at packing); billed as price × weightKg
}

export interface IOrder extends Document {
  orderNumber: string;
  user?: mongoose.Types.ObjectId;
  guestName?: string;
  guestEmail?: string;
  guestPhone?: string;
  nameEnglish?: string;  // English (Latin) form of the customer's name at order time — admin screens only
  items: IOrderItem[];
  subtotal: number;
  deliveryCharge: number;
  total: number;
  deliveryAddress: string;
  city: string;
  deliverySlot: string;   // English day label, e.g. "Wednesday" (older orders: whatever was sent)
  deliveryDay?: string;   // fixed key from the delivery config, e.g. "wednesday" (orders from Dec 2026 on)
  deliveryDate?: string;  // "YYYY-MM-DD" in India time
  deliveryWindow?: string;// time window of that day, only when the config has one
  notes?: string;
  status: "pending" | "confirmed" | "out_for_delivery" | "delivered" | "cancelled";
  source: "website" | "whatsapp" | "phone"; // "phone": entered by an admin for a phone order
  createdAt: Date;                 // when the record was created (for admin-entered orders: the real entry time)
  orderedAt?: Date;                // admin-entered orders only: when the customer ordered (may be earlier)
  createdBy?: { adminId: mongoose.Types.ObjectId; email: string; at: Date }; // admin-entered orders only
  editHistory?: IOrderEdit[];
  reviewTokenHash?: string; // guest website/WhatsApp orders only: sha256 of the device's review token
  reviewTokenExp?: Date;    // the review token stops working after this (30 days after the order)
  deliveryWaived?: boolean; // admin waived the delivery charge (Edit Order); admin screens only
  ruleFreeDeliveryFrom?: number; // delivery rule in force when the order was placed (see the schema); admin only
  ruleDeliveryCharge?: number;
}

// Backend-only audit of admin item edits. select:false keeps it out of every query result,
// so no API response (admin list, My Orders, …) ever contains it. Older orders simply have none.
// kind: none = item edit (all older entries); "created" = order entered by an admin (after only);
// "delivery" = delivery date changed (before/after hold the delivery fields).
export interface IOrderEdit {
  kind?: "created" | "delivery";
  editedAt: Date;
  editedBy: string;
  before?: any;
  after: any;
}

const OrderItemSchema = new Schema<IOrderItem>({
  productId: { type: Schema.Types.ObjectId, ref: "Product" },
  name:      { type: String, required: true },
  slug:      { type: String, required: true },
  quantity:  { type: Number, required: true, min: 1 },
  price:     { type: Number, required: true },
  weightKg:  { type: Number, min: 0.05, max: 50 },
});

const OrderSchema = new Schema<IOrder>(
  {
    orderNumber:    { type: String, unique: true },
    user:           { type: Schema.Types.ObjectId, ref: "User" },
    guestName:      { type: String },
    guestEmail:     { type: String },
    guestPhone:     { type: String },
    // Hidden like editHistory, so customers' order responses (My Orders) never contain it; the admin
    // routes ask for it. Set when the order is created (utils/nameEnglish.ts); older orders have none.
    nameEnglish:    { type: String, select: false },
    items:          [OrderItemSchema],
    subtotal:       { type: Number, required: true },
    deliveryCharge: { type: Number, required: true, default: 0 },
    total:          { type: Number, required: true },
    deliveryAddress:{ type: String, required: true },
    city:           { type: String, required: true },
    deliverySlot:   { type: String, required: true },
    deliveryDay:    { type: String },
    deliveryDate:   { type: String },
    deliveryWindow: { type: String },
    notes:          { type: String },
    status:         { type: String, enum: ["pending","confirmed","out_for_delivery","delivered","cancelled"], default: "pending" },
    source:         { type: String, enum: ["website","whatsapp","phone"], default: "website" },
    orderedAt:      { type: Date },
    // Hidden like editHistory: only the admin order list asks for it (never sent to customers).
    createdBy:      { type: { _id: false, adminId: Schema.Types.ObjectId, email: String, at: Date }, select: false, default: undefined },
    editHistory:    { type: [{ _id: false, kind: String, editedAt: Date, editedBy: String, before: Schema.Types.Mixed, after: Schema.Types.Mixed }], select: false, default: undefined },
    // Customer reviews: hidden like editHistory, so no order response (admin list, My Orders) contains them.
    // Only the hash is stored; the token itself lives only on the device that placed the order.
    reviewTokenHash: { type: String, select: false },
    reviewTokenExp:  { type: Date, select: false },
    // Admin Edit Order → "Waive delivery charge": true = delivery ₹0 on purpose. Absent on every other
    // order. Hidden so customers' responses (My Orders) never show it; the admin routes ask for it.
    deliveryWaived:  { type: Boolean, select: false },
    // The delivery rule (Store Info) in force when the order was placed: free-delivery amount + charge (₹).
    // Set on every new order (website, WhatsApp popup, admin Add Order); Edit Order always uses it, never
    // the current Store Info. Absent on older orders (they use 600 / 50, config/pricing.ts). Admin routes only.
    ruleFreeDeliveryFrom: { type: Number, select: false },
    ruleDeliveryCharge:   { type: Number, select: false },
  },
  { timestamps: true }
);

async function getNextOrderNumber(): Promise<string> {
  const db = mongoose.connection.db!;
  const counter = await db.collection<{ _id: string; seq: number }>("counters").findOneAndUpdate(
    { _id: "orderNumber" },
    { $inc: { seq: 1 } },
    { returnDocument: "after", upsert: true }
  );
  return `QF-${counter!.seq}`;
}

/**
 * Make sure the shared counter is at least the highest QF-<n> in the whole database (never lowers
 * it). Run at server start, and by the admin order route after a duplicate order number. Without
 * this, a missing counter would restart at QF-1. Returns the counter before and after.
 */
export async function seedOrderCounter(): Promise<{ before: number | null; after: number }> {
  const db = mongoose.connection.db!;
  const [top] = await db.collection("orders").aggregate<{ n: number }>([
    { $match: { orderNumber: { $regex: /^QF-\d+$/ } } },
    { $project: { n: { $toLong: { $substrCP: ["$orderNumber", 3, 20] } } } },
    { $sort: { n: -1 } }, { $limit: 1 },
  ]).toArray();
  const highest = Number(top?.n ?? 0);
  const counters = db.collection<{ _id: string; seq: number }>("counters");
  const before = await counters.findOneAndUpdate({ _id: "orderNumber" }, { $max: { seq: highest } }, { upsert: true, returnDocument: "before" });
  return { before: before ? before.seq : null, after: Math.max(before?.seq ?? 0, highest) };
}

OrderSchema.pre("save", async function (next) {
  if (!this.orderNumber) {
    this.orderNumber = await getNextOrderNumber();
  }
  next();
});

export const Order =
  mongoose.models.Order || mongoose.model<IOrder>("Order", OrderSchema);
