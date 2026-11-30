import { Router } from "express";
import { getDeliveryConfig } from "../config/delivery";

const router = Router();

// GET /api/delivery-slots — public, read-only: the delivery days (and optional time window).
// The frontend computes the upcoming dates from this; the order routes re-check every slot.
router.get("/", async (_req, res) => {
  try {
    const cfg = await getDeliveryConfig();
    res.set("Cache-Control", "no-store");
    res.json({ timeZone: cfg.timeZone, days: cfg.days.map(d => ({ key: d.key, label: d.label, weekday: d.weekday, window: d.window || "" })) });
  } catch (err) {
    console.error(err);
    res.status(500).json({ message: "Failed to load delivery slots" });
  }
});

export default router;
