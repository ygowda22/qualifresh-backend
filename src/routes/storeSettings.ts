import { Router } from "express";
import { adminOnly, AuthRequest } from "../middleware/auth";
import { isOrderingEnabled, setOrderingEnabled } from "../config/store";

const router = Router();

// GET /api/store-settings — public, read-only: is customer ordering on?
router.get("/", async (_req, res) => {
  try {
    const orderingEnabled = await isOrderingEnabled();
    res.set("Cache-Control", "no-store");
    res.json({ orderingEnabled });
  } catch (err) {
    console.error(err);
    res.status(500).json({ message: "Failed to load store settings" });
  }
});

// PUT /api/store-settings — admin only; accepts exactly { orderingEnabled: boolean }.
router.put("/", adminOnly, async (req: AuthRequest, res) => {
  const body = req.body;
  if (!body || typeof body !== "object" || Array.isArray(body)
      || Object.keys(body).length !== 1 || typeof body.orderingEnabled !== "boolean")
    return res.status(400).json({ message: "Send only { orderingEnabled: true | false }" });
  try {
    const orderingEnabled = await setOrderingEnabled(body.orderingEnabled, req.user?.email || req.user?.id || "admin");
    res.set("Cache-Control", "no-store");
    res.json({ orderingEnabled });
  } catch (err) {
    console.error(err);
    res.status(500).json({ message: "Failed to save store settings" });
  }
});

export default router;
