import { Router } from "express";
import { Order } from "../models/Order";
import { customerIdFromToken } from "../middleware/auth";
import { priceOrderItems, orderRuleFields } from "../config/pricing";
import { resolveDeliverySlot, slotText } from "../config/delivery";
import { refuseIfPaused } from "../config/store";
import { User } from "../models/User";
import { englishForNewOrder, storeEnglishForAccountOrder } from "../services/englishNames";
import { newReviewToken } from "../services/reviews";

const router = Router();

const WHATSAPP_NUMBER = "917276369948";

// POST /api/whatsapp-order — logs a WhatsApp order (guest or logged-in), then returns the
// WhatsApp message URL to redirect to. The frontend must not open WhatsApp until this responds.
router.post("/", async (req, res) => {
  try {
    if (await refuseIfPaused(res)) return; // admin Settings → ordering paused: nothing is saved
    const {
      items, subtotal, deliveryCharge, total,
      address, city, notes,
      name, phone, email,
    } = req.body; // any userId in the body is ignored — the account comes only from the login token

    if (!items?.length || !(req.body.deliverySlot || req.body.deliveryDay || req.body.deliveryDate) || !name || !phone || !city)
      return res.status(400).json({ message: "Missing required fields" });

    // Delivery day + date: only an upcoming slot from the delivery config (re-checked here, in India time)
    const slot = await resolveDeliverySlot(req.body);
    if (!slot.ok) return res.status(slot.status).json(slot.body);

    // Items, prices and totals come from the database; a stale cart gets 409 PRICES_CHANGED.
    const priced = await priceOrderItems(items, { subtotal, total });
    if (!priced.ok) return res.status(priced.status).json(priced.body);
    const { subtotal: srvSubtotal, deliveryCharge: srvDelivery, total: srvTotal } = priced.totals;
    const userId = await customerIdFromToken(req);
    const review = userId ? null : newReviewToken(); // guests only: lets this browser rate the order later

    const order = await Order.create({
      user:        userId || undefined,
      guestName:   userId ? undefined : name,
      guestEmail:  userId ? undefined : email,
      guestPhone:  userId ? undefined : phone,
      nameEnglish: userId ? undefined : englishForNewOrder(name), // admin screens only; never fails the order
      items: priced.items, subtotal: srvSubtotal, deliveryCharge: srvDelivery, total: srvTotal,
      ...orderRuleFields(priced.rule), // Store Info rule now; Edit Order keeps using it (admin only)
      // deliveryAddress is required at the schema level (shared with email orders) —
      // WhatsApp orders may omit it, so fall back to a placeholder rather than failing.
      deliveryAddress: address && String(address).trim() ? address : "Not provided",
      city, ...slot.slot, notes,
      source: "whatsapp",
      ...(review ? review.fields : {}),
    });

    const waMessage = "Hi QualiFresh! I'd like to order:\n" +
      priced.items.map(i => `• ${i.name} ×${i.quantity} — ₹${i.price * i.quantity}`).join("\n") +
      `\n\nTotal: ₹${srvTotal}` +
      `\n\nOrder: ${order.orderNumber}\nName: ${name}\nPhone: ${phone}` +
      (address && String(address).trim() ? `\nAddress: ${address}, ${city}` : `\nCity: ${city}`) +
      `\nDelivery Slot: ${slotText(slot.slot.deliverySlot, slot.slot.deliveryDate, slot.slot.deliveryWindow)}`;
    const whatsappMessageUrl = `https://wa.me/${WHATSAPP_NUMBER}?text=${encodeURIComponent(waMessage)}`;

    // Logged-in customer: the account's name in English, stored in the background (never delays or fails the order)
    if (userId) User.findById(userId).select("name").lean()
      .then((a: any) => { if (a?.name) storeEnglishForAccountOrder(order._id, a.name); })
      .catch((err: any) => console.warn(`[nameEnglish] account not read: ${err?.message || err}`));

    res.status(201).json({ orderId: order._id, orderNumber: order.orderNumber, whatsappMessageUrl, ...(review ? { reviewToken: review.token } : {}) });
  } catch (err) {
    console.error(err);
    res.status(500).json({ message: "Failed to place WhatsApp order" });
  }
});

export default router;
