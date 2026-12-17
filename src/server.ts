import "dotenv/config";
import express from "express";
import cors from "cors";
import path from "path";
import { connectDB } from "./config/db";
import { seedOrderCounter } from "./models/Order";
import productsRouter  from "./routes/products";
import authRouter      from "./routes/auth";
import userAuthRouter  from "./routes/userAuth";
import ordersRouter    from "./routes/orders";
import whatsappOrderRouter from "./routes/whatsappOrder";
import contactRouter   from "./routes/contact";
import uploadRouter    from "./routes/upload";
import adminUsersRouter from "./routes/adminUsers";
import farmsRouter      from "./routes/farms";
import categoriesRouter from "./routes/categories";
import testimonialsRouter from "./routes/testimonials";
import deliverySlotsRouter from "./routes/deliverySlots";
import storeSettingsRouter from "./routes/storeSettings";
import adminDashboardRouter from "./routes/adminDashboard";
import adminCustomerNamesRouter from "./routes/adminCustomerNames";
import reviewsRouter from "./routes/reviews";
import adminReviewsRouter from "./routes/adminReviews";
import { publicStoreInfoRouter, adminStoreInfoRouter } from "./routes/storeInfo";

const app = express();

const allowedOrigins = (process.env.ALLOWED_ORIGINS || "")
  .split(",")
  .map(o => o.trim())
  .filter(Boolean)
  .concat(["http://localhost:3000", "https://qualifresh2026.netlify.app", "https://qualifresh-frontend.vercel.app", "https://qualifresh.in", "https://www.qualifresh.in"]);

app.use(cors({
  origin: (origin, callback) => {
    if (!origin || allowedOrigins.includes(origin)) return callback(null, true);
    callback(new Error("Not allowed by CORS"));
  },
  credentials: true,
}));
app.use(express.json());

// Serve uploaded images statically
app.use("/uploads", express.static(path.join(__dirname, "../uploads")));

app.get("/", (_req, res) => res.send("QualiFresh API is running"));

app.use("/api/products",    productsRouter);
app.use("/api/auth",        authRouter);       // admin auth
app.use("/api/users",       userAuthRouter);   // customer auth
app.use("/api/orders",      ordersRouter);
app.use("/api/whatsapp-order", whatsappOrderRouter);
app.use("/api/contact",     contactRouter);
app.use("/api/upload",      uploadRouter);
app.use("/api/admin/users", adminUsersRouter);
app.use("/api/admin/customer-names", adminCustomerNamesRouter); // PUT: admin correction of a customer's English name
app.use("/api/farms",      farmsRouter);
app.use("/api/categories", categoriesRouter);
app.use("/api/testimonials", testimonialsRouter);
app.use("/api/delivery-slots", deliverySlotsRouter); // public, read-only
app.use("/api/store-settings", storeSettingsRouter); // GET public, PUT admin only
app.use("/api/reviews", reviewsRouter);             // customer reviews (device token or own account order)
app.use("/api/admin/reviews", adminReviewsRouter);   // admin only (each route)
app.use("/api/store-info", publicStoreInfoRouter);    // public, read-only: delivery rule + offer amounts
app.use("/api/admin/store-info", adminStoreInfoRouter); // admin only (each route)
app.use("/api/admin", adminDashboardRouter);         // /dashboard…, /sales-target — admin only (each route)

const PORT = process.env.PORT || 4000;

const start = async () => {
  await connectDB(process.env.MONGO_URI as string);
  // Order counter never behind the highest QF number (prints only when it had to be raised).
  try {
    const c = await seedOrderCounter();
    if (c.before === null || c.after > c.before) console.log(`Order counter set to ${c.after} (was ${c.before ?? "missing"})`);
  } catch (err) { console.error("Order counter check failed (orders still work)", err); }
  app.listen(PORT, () => console.log(`Server running on port ${PORT}`));
};

start();
