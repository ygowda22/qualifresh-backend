// Admin sales dashboard API (admin only). Mounted at /api/admin.
//   GET /api/admin/dashboard?preset=…|from=&to=, city=, product=|category=, day=[&dayTo=], status=, customer=
//                                                                     → the whole dashboard
//   GET /api/admin/dashboard/orders?…&kpi=revenue|orders|aov|customers|new|repeat → rows behind a KPI tile
//   GET /api/admin/dashboard/customer/:key?…                         → one customer card
//   GET/PUT /api/admin/sales-target  { monthlyRevenueTarget: number | null }
// The maths lives in services/salesReport.ts. Every call reads orders, the users they reference and
// all products once (lean, projected) and computes in memory — fine for thousands of orders.
// Customers are addressed by an opaque key (HMAC of the phone/account), never a raw phone in a URL.
import { Router } from "express";
import { createHmac } from "crypto";
import { adminOnly, AuthRequest } from "../middleware/auth";
import { Order } from "../models/Order";
import { User } from "../models/User";
import { Product } from "../models/Product";
import { Setting } from "../models/Setting";
import { Category } from "../models/Category";
import { getDeliveryConfig, todayIn } from "../config/delivery";
import { correctionsOrNone } from "../services/englishNames";
import { safeEnglishName } from "../utils/nameEnglish";
import { prepare, parseFilters, buildReport, kpiRows, customerCard, KPI_LISTS, type KpiList, type Keyer } from "../services/salesReport";

const router = Router();

export const MAX_MONTHLY_TARGET = 100_000_000; // ₹10 crore — typo guard

const keyer: Keyer = raw => createHmac("sha256", process.env.JWT_SECRET || "qf-dashboard").update(raw).digest("hex").slice(0, 20);

async function loadPrepared() {
  const cfg = await getDeliveryConfig();
  const [orders, products, categories] = await Promise.all([
    Order.find({}, "orderNumber user guestName guestPhone nameEnglish items.productId items.name items.quantity items.price items.weightKg subtotal city status deliveryDay deliveryDate deliverySlot createdAt orderedAt").lean(),
    Product.find({}, "name unit priceUnit category").lean(),
    Category.find({}, "key label order").sort({ order: 1, _id: 1 }).lean(),
  ]);
  const userIds = [...new Set((orders as any[]).filter(o => o.user).map(o => String(o.user)))];
  const [users, corrections] = await Promise.all([
    userIds.length ? User.find({ _id: { $in: userIds } }, "name phone city").lean() : Promise.resolve([]),
    correctionsOrNone(), // admin corrections of English names (small collection), by mobile
  ]);
  return { cfg, P: prepare(orders as any[], users as any[], products as any[], cfg, keyer, categories as any[], { english: safeEnglishName, corrections }) };
}

async function getTarget(): Promise<number | null> {
  const doc: any = await Setting.findOne({ key: "sales" }).lean();
  return typeof doc?.monthlyRevenueTarget === "number" && doc.monthlyRevenueTarget > 0 ? doc.monthlyRevenueTarget : null;
}

function filtersOr400(req: AuthRequest, res: any, now: Date, tz: string) {
  const parsed = parseFilters(req.query as Record<string, unknown>, todayIn(tz, now));
  if (!parsed.ok) { res.status(400).json({ message: parsed.message }); return null; }
  return parsed.filters;
}

router.get("/dashboard", adminOnly, async (req: AuthRequest, res) => {
  try {
    const now = new Date();
    const cfg = await getDeliveryConfig();
    const f = filtersOr400(req, res, now, cfg.timeZone);
    if (!f) return;
    const [{ P }, monthlyTarget] = await Promise.all([loadPrepared(), getTarget()]);
    res.set("Cache-Control", "no-store");
    res.json(buildReport(P, f, { cfg, now, monthlyTarget }));
  } catch (err) {
    console.error(err);
    res.status(500).json({ message: "Failed to load the dashboard" });
  }
});

router.get("/dashboard/orders", adminOnly, async (req: AuthRequest, res) => {
  try {
    const now = new Date();
    const cfg = await getDeliveryConfig();
    const kpi = Array.isArray(req.query.kpi) ? req.query.kpi[0] : req.query.kpi;
    if (!(KPI_LISTS as readonly unknown[]).includes(kpi)) return res.status(400).json({ message: `kpi must be one of ${KPI_LISTS.join(", ")}` });
    const f = filtersOr400(req, res, now, cfg.timeZone);
    if (!f) return;
    const { P } = await loadPrepared();
    res.set("Cache-Control", "no-store");
    res.json({ kpi, period: f.period, ...kpiRows(P, f, kpi as KpiList) });
  } catch (err) {
    console.error(err);
    res.status(500).json({ message: "Failed to load the list" });
  }
});

router.get("/dashboard/customer/:key", adminOnly, async (req: AuthRequest, res) => {
  try {
    if (!/^[0-9a-f]{16,40}$/.test(req.params.key)) return res.status(404).json({ message: "Customer not found" });
    const now = new Date();
    const cfg = await getDeliveryConfig();
    const f = filtersOr400(req, res, now, cfg.timeZone);
    if (!f) return;
    const { P } = await loadPrepared();
    const card = customerCard(P, f, req.params.key, { cfg, now });
    if (!card) return res.status(404).json({ message: "Customer not found" });
    res.set("Cache-Control", "no-store");
    res.json(card);
  } catch (err) {
    console.error(err);
    res.status(500).json({ message: "Failed to load the customer" });
  }
});

router.get("/sales-target", adminOnly, async (_req: AuthRequest, res) => {
  try {
    res.set("Cache-Control", "no-store");
    res.json({ monthlyRevenueTarget: await getTarget() });
  } catch (err) {
    console.error(err);
    res.status(500).json({ message: "Failed to load the sales target" });
  }
});

// PUT accepts exactly { monthlyRevenueTarget: whole rupees 1…10 crore | null (no target) }.
router.put("/sales-target", adminOnly, async (req: AuthRequest, res) => {
  const body = req.body;
  const v = body?.monthlyRevenueTarget;
  if (!body || typeof body !== "object" || Array.isArray(body) || Object.keys(body).length !== 1 || !("monthlyRevenueTarget" in body)
      || !(v === null || (typeof v === "number" && Number.isInteger(v) && v >= 1 && v <= MAX_MONTHLY_TARGET)))
    return res.status(400).json({ message: `Send only { monthlyRevenueTarget: a whole number of rupees from 1 to ${MAX_MONTHLY_TARGET}, or null }` });
  try {
    await Setting.updateOne(
      { key: "sales" },
      { $set: { monthlyRevenueTarget: v, updatedAt: new Date(), updatedBy: req.user?.email || req.user?.id || "admin" } },
      { upsert: true },
    );
    res.set("Cache-Control", "no-store");
    res.json({ monthlyRevenueTarget: v });
  } catch (err) {
    console.error(err);
    res.status(500).json({ message: "Failed to save the sales target" });
  }
});

export default router;
