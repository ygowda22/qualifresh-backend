import { Router } from "express";
import { Product } from "../models/Product";
import { adminOnly } from "../middleware/auth";
import { cleanupImagesLater, imageUrlsOf } from "../services/imageCleanup";
import { newUntilForSave } from "../config/newTag";

const router = Router();

// Public: GET /api/products  (only active products — for users)
router.get("/", async (req, res) => {
  try {
    const products = await Product.find({ isActive: true }).sort({ name: 1 });
    res.json(products);
  } catch (err) {
    console.error(err);
    res.status(500).json({ message: "Failed to fetch products" });
  }
});

// Admin: GET /api/products/admin/all  (ALL products including inactive — for admin panel)
router.get("/admin/all", adminOnly, async (req, res) => {
  try {
    const products = await Product.find({}).sort({ name: 1 });
    res.json(products);
  } catch (err) {
    console.error(err);
    res.status(500).json({ message: "Failed to fetch products" });
  }
});

// Public: GET /api/products/:slug  (only active — for users)
router.get("/:slug", async (req, res) => {
  try {
    const product = await Product.findOne({
      slug: req.params.slug,
      isActive: true
    });
    if (!product) return res.status(404).json({ message: "Not found" });
    res.json(product);
  } catch (err) {
    console.error(err);
    res.status(500).json({ message: "Failed to fetch product" });
  }
});

// Admin: POST /api/products
router.post("/", adminOnly, async (req, res) => {
  try {
    if (!req.body.quantityLabel || req.body.quantityLabel.trim() === "") {
      return res.status(400).json({ error: "quantityLabel is required" });
    }
    const { newUntil: _ignored, showNewTag, ...fields } = req.body; // NEW tag: the server sets the date
    const newUntil = newUntilForSave(showNewTag, null, true);
    const product = await Product.create(newUntil ? { ...fields, newUntil } : fields);
    res.status(201).json(product);
  } catch (err) {
    console.error(err);
    res.status(400).json({ message: "Failed to create product" });
  }
});

// Admin: PUT /api/products/:id
router.put("/:id", adminOnly, async (req, res) => {
  try {
    const before = await Product.findById(req.params.id).lean();
    if (!before) return res.status(404).json({ message: "Not found" });
    const { newUntil: _ignored, showNewTag, ...fields } = req.body; // NEW tag: the server sets the date
    const newUntil = newUntilForSave(showNewTag, (before as { newUntil?: Date | null }).newUntil, false);
    const update = newUntil === undefined ? fields
      : newUntil === null ? { ...fields, $unset: { newUntil: 1 } }
      : { ...fields, newUntil };
    const updated = await Product.findByIdAndUpdate(req.params.id, update, { new: true });
    if (!updated) return res.status(404).json({ message: "Not found" });
    res.json(updated);
    // After the save: remove replaced/removed images (imageUrl + images[]) unless still used anywhere.
    cleanupImagesLater(imageUrlsOf(before), `product ${updated._id} update`);
  } catch (err) {
    console.error(err);
    res.status(400).json({ message: "Failed to update product" });
  }
});

// Admin: DELETE /api/products/:id
router.delete("/:id", adminOnly, async (req, res) => {
  try {
    const product = await Product.findByIdAndDelete(req.params.id);
    if (!product) return res.status(404).json({ message: "Not found" });
    res.json({ message: "Deleted" });
    cleanupImagesLater(imageUrlsOf(product), `product ${product._id} delete`);
  } catch (err) {
    console.error(err);
    res.status(400).json({ message: "Failed to delete product" });
  }
});

export default router;