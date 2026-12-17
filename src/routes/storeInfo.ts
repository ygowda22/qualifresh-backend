import { Router } from "express";
import { adminOnly, AuthRequest } from "../middleware/auth";
import { getStoreInfo, checkStoreInfo, saveStoreInfo } from "../config/storeInfo";

// GET /api/store-info — public, read-only: the delivery rule + offer amounts every page shows.
export const publicStoreInfoRouter = Router();
publicStoreInfoRouter.get("/", async (_req, res) => {
  try {
    res.set("Cache-Control", "no-store");
    res.json(await getStoreInfo()); // only the three numbers
  } catch (err) {
    console.error(err);
    res.status(500).json({ message: "Failed to load store info" });
  }
});

// GET/PUT /api/admin/store-info — admin only. PUT accepts exactly the three whole-rupee amounts.
export const adminStoreInfoRouter = Router();
adminStoreInfoRouter.get("/", adminOnly, async (_req, res) => {
  try {
    res.set("Cache-Control", "no-store");
    res.json(await getStoreInfo());
  } catch (err) {
    console.error(err);
    res.status(500).json({ message: "Failed to load store info" });
  }
});
adminStoreInfoRouter.put("/", adminOnly, async (req: AuthRequest, res) => {
  const checked = checkStoreInfo(req.body);
  if (!checked.ok) return res.status(400).json({ message: checked.message, ...(checked.field ? { field: checked.field } : {}) });
  try {
    const saved = await saveStoreInfo(checked.value, req.user?.email || String(req.user?.id || "admin"));
    res.set("Cache-Control", "no-store");
    res.json(saved);
  } catch (err) {
    console.error(err);
    res.status(500).json({ message: "Failed to save store info" });
  }
});
