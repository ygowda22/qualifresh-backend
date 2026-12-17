// Admin correction of a customer's English name. Mounted at /api/admin/customer-names (admin only).
//   PUT { orderId, nameEnglish }  → saved for the order's mobile number, so it applies to every order
//                                   of that customer (past and future). "" removes the correction.
// The mobile is taken from the order on the server (never sent by the browser). Who and when is recorded.
import { Router } from "express";
import mongoose from "mongoose";
import { adminOnly, AuthRequest } from "../middleware/auth";
import { Order } from "../models/Order";
import { CustomerName } from "../models/CustomerName";
import { sanitizeText } from "../utils/sanitize";
import { safeEnglishName } from "../utils/nameEnglish";
import { orderMobile, orderOriginalName } from "../services/englishNames";

const router = Router();
export const MAX_ENGLISH_NAME = 100;
// English letters (accents allowed), digits 0–9, spaces and . ' ’ - / # ( ); starts with a letter or digit.
// Other scripts (Korean, Chinese, Hindi, …) and emoji are refused. Same rule as admin/EnglishNameField.tsx.
const ENGLISH_NAME = /^[\p{Script=Latin}\p{M}0-9][\p{Script=Latin}\p{M}0-9 .'’\-/#()]*$/u;
export const ENGLISH_NAME_MESSAGE = "Use English letters and numbers only (spaces and . ' - / # are fine).";

router.put("/", adminOnly, async (req: AuthRequest, res) => {
  const bad = (message: string, code?: string) => res.status(400).json({ message, ...(code ? { code } : {}) });
  try {
    const body = req.body;
    if (!body || typeof body !== "object" || Array.isArray(body)) return bad("Invalid request body");
    for (const k of Object.keys(body)) if (k !== "orderId" && k !== "nameEnglish") return bad(`Unknown field "${k}"`);
    const { orderId } = body;
    if (typeof orderId !== "string" || !mongoose.isValidObjectId(orderId)) return bad("orderId is required");
    if (typeof body.nameEnglish !== "string") return bad("nameEnglish must be text (empty to use the automatic name)");
    const value = sanitizeText(body.nameEnglish, 500).replace(/\s+/g, " ").trim();
    if (value.length > MAX_ENGLISH_NAME) return bad(`At most ${MAX_ENGLISH_NAME} characters.`);
    if (value && !ENGLISH_NAME.test(value)) return bad(ENGLISH_NAME_MESSAGE);

    const order: any = await Order.findById(orderId).select("guestName guestPhone user").populate("user", "name phone").lean();
    if (!order) return res.status(404).json({ message: "Order not found" });
    const mobile = orderMobile(order);
    if (!mobile) return bad("This customer has no mobile number, so the name can't be saved for them.", "NO_MOBILE");

    const by = req.user?.email || String(req.user?.id || "admin"), at = new Date();
    await CustomerName.updateOne(
      { mobile },
      { $set: { nameEnglish: value, updatedBy: by, updatedAt: at }, $push: { history: { nameEnglish: value, by, at } } },
      { upsert: true },
    );
    const auto = safeEnglishName(orderOriginalName(order));
    res.json({ nameEnglish: value || auto, nameCorrection: value ? { by, at } : null, nameEnglishAuto: auto });
  } catch (err) {
    console.error(err);
    res.status(500).json({ message: "Failed to save the English name" });
  }
});

export default router;
