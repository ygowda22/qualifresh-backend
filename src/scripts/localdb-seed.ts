// npm run localdb:seed — rebuild the LOCAL test database from scratch.
//   • Settings from local-test.env only (the live .env is never read); refuses any non-local database.
//   • Products and categories: from the snapshot (npm run localdb:snapshot), unchanged.
//   • Everything else is FAKE: a local admin, 3 test customer accounts, guest buyers, ~40 orders.
// Safe to run any number of times: it drops and recreates only the local database in local-test.env.
import fs from "fs";
import path from "path";
import mongoose from "mongoose";
import bcrypt from "bcryptjs";
import { loadLocalTestEnv, REPO_ROOT } from "./localdb/env";
import { describeMongoUri } from "../config/db";
import { DEFAULT_DELIVERY_CONFIG, todayIn, upcomingSlots } from "../config/delivery";
import { computeTotals } from "../config/pricing";
import { Order } from "../models/Order";
import { Product } from "../models/Product";
import { Category } from "../models/Category";
import { User } from "../models/User";
import { AdminUser } from "../models/AdminUser";
import { Address } from "../models/Address";

const SNAPSHOT_DIR = path.resolve(process.env.LOCALDB_SNAPSHOT_DIR || path.join(REPO_ROOT, "../patches/local-test/snapshot"));
const ORDER_COUNT = 40;
const TZ = DEFAULT_DELIVERY_CONFIG.timeZone;
const DAY_NAMES = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

const addDays = (iso: string, n: number) => { const d = new Date(`${iso}T00:00:00Z`); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
const weekday = (iso: string) => new Date(`${iso}T00:00:00Z`).getUTCDay();
const indiaTime = (iso: string, hh: number, mm: number) => new Date(`${iso}T${String(hh).padStart(2, "0")}:${String(mm).padStart(2, "0")}:00+05:30`);

/** relaxed: plain JS numbers (for building the fake orders); strict: exact BSON types (inserted as-is). */
function readSnapshot(name: string, relaxed: boolean): any[] {
  const file = path.join(SNAPSHOT_DIR, `${name}.json`);
  if (!fs.existsSync(file)) {
    console.error(`No snapshot at ${file}. Run npm run localdb:snapshot first.`);
    process.exit(1);
  }
  return mongoose.mongo.BSON.EJSON.parse(fs.readFileSync(file, "utf8"), { relaxed }) as any[];
}

async function main() {
  const { mongoUri } = loadLocalTestEnv(); // exits unless the database is on this computer
  const target = describeMongoUri(mongoUri);
  const products = readSnapshot("products", true), categories = readSnapshot("categories", false);
  const productsExact = readSnapshot("products", false);

  await mongoose.connect(mongoUri);
  const db = mongoose.connection.db!;
  // Belt and braces: check the connection we actually got, not just the URI text.
  const { host, port, name } = mongoose.connection;
  if (!describeMongoUri(`mongodb://${host}:${port}/${name}`).local) throw new Error(`Refusing: connected to ${host}`);
  console.log(`Seeding LOCAL TEST DB ${target.hosts.join(",")} / ${target.db}`);
  await db.dropDatabase();

  // ── from the snapshot ──
  if (productsExact.length) await db.collection("products").insertMany(productsExact);
  if (categories.length) await db.collection("categories").insertMany(categories);

  // ── fake people ──
  const now = new Date();
  const hash = await bcrypt.hash(process.env.ADMIN_PASSWORD || "Test-Pass-1", 10);
  await db.collection("adminusers").insertOne({ email: (process.env.ADMIN_EMAIL || "admin@qf.test").toLowerCase(), password: hash, createdAt: now, updatedAt: now });
  const customers = [1, 2, 3].map(n => ({
    _id: new mongoose.Types.ObjectId(), name: `Test Customer ${n}`, email: `customer${n}@qf.test`, phone: `900000000${n}`,
    password: hash, address: `${n} Test Lane`, city: "Pune", role: "user", isActive: true, wishlist: [], cart: {}, createdAt: now, updatedAt: now,
  }));
  await db.collection("users").insertMany(customers);
  await db.collection("addresses").insertMany(customers.map(c => ({ userId: c._id, label: "Home", line1: c.address, city: c.city, pincode: "411001", createdAt: now, updatedAt: now })));
  const guests = [1, 2, 3, 4, 5, 6].map(n => ({ name: `Guest Buyer ${n}`, phone: `90000001${String(n).padStart(2, "0")}`, email: n % 2 ? `guest${n}@qf.test` : "", address: `${n} Sample Road`, city: "Pune" }));

  // ── fake orders: QF-1 … QF-40, oldest first, over the last 30 days (more of them in the last few days) ──
  const sellable = products.filter(p => p.isActive !== false && typeof p.price === "number" && p.price > 0)
    .sort((a, b) => String(a.name).localeCompare(String(b.name)));
  if (!sellable.length) throw new Error("The snapshot has no active products with a price");
  const today = todayIn(TZ, now);
  const deliveryDayKeys = new Set(DEFAULT_DELIVERY_CONFIG.days.map(d => d.weekday));
  let onDeliveryDay = addDays(today, -10); // a past delivery day, for the "placed on its delivery day" order
  while (!deliveryDayKeys.has(weekday(onDeliveryDay))) onDeliveryDay = addDays(onDeliveryDay, -1);

  const orders: any[] = [];
  for (let k = 0; k < ORDER_COUNT; k++) {
    let day = addDays(today, -Math.round(30 * Math.pow((ORDER_COUNT - 1 - k) / (ORDER_COUNT - 1), 2)));
    if (k === 14) day = onDeliveryDay;
    const createdAt = indiaTime(day, 7 + ((k * 5) % 15), (k * 17) % 60);
    if (createdAt > now) createdAt.setTime(now.getTime() - (ORDER_COUNT - k) * 60_000);

    // items: 1–3 lines; per-kg items get a packed weight once the order is delivered
    const lines = Array.from({ length: 1 + (k % 3) }, (_, j) => {
      const p = sellable[(k * 7 + j * 3) % sellable.length];
      return { productId: p._id, name: p.name, slug: p.slug, quantity: 1 + ((k + j) % 3), price: p.price, perKg: p.priceUnit === "per_kg" };
    });

    // delivery: the next delivery day after the order, as the website does
    const slot = upcomingSlots(DEFAULT_DELIVERY_CONFIG, createdAt).sort((a, b) => a.date.localeCompare(b.date))[0];
    let delivery: Record<string, string> = { deliverySlot: slot.label, deliveryDay: slot.key, deliveryDate: slot.date };
    if (k === 5) delivery = { deliverySlot: "Wednesday" };   // old order: day name only, no date
    if (k === 8) delivery = { deliverySlot: "Mercredi" };    // old order: translated day name
    if (k === 11) delivery = { deliverySlot: "土曜日" };      // old order: translated day name
    if (k === 14) delivery = { deliverySlot: DAY_NAMES[weekday(onDeliveryDay)] }; // placed on its delivery day (like QF-642)

    const dDate = delivery.deliveryDate || addDays(day, 3);
    const status = dDate < today ? (k % 7 === 3 ? "cancelled" : "delivered") : dDate === today ? "out_for_delivery" : ["pending", "confirmed", "pending", "out_for_delivery"][k % 4];
    const items = lines.map(({ perKg, ...l }) => (perKg && status === "delivered" ? { ...l, weightKg: Math.round((0.4 + (k % 5) * 0.3) * 1000) / 1000 } : l));

    const buyer = k % 4 === 0 ? { account: customers[(k / 4) % 3] } : { guest: guests[k % guests.length] };
    orders.push({
      orderNumber: `QF-${k + 1}`,
      ...(buyer.account
        ? { user: buyer.account._id, deliveryAddress: buyer.account.address, city: buyer.account.city }
        : { guestName: buyer.guest!.name, guestPhone: buyer.guest!.phone, ...(buyer.guest!.email ? { guestEmail: buyer.guest!.email } : {}), deliveryAddress: buyer.guest!.address, city: buyer.guest!.city }),
      items, ...computeTotals(items), ...delivery,
      ...(k % 6 === 2 ? { notes: "Test note: ring the bell" } : {}),
      status, source: k % 9 === 0 ? "whatsapp" : "website",
      createdAt, updatedAt: createdAt,
    });
  }
  await db.collection("orders").insertMany(orders);
  await db.collection("counters").insertOne({ _id: "orderNumber", seq: ORDER_COUNT } as any);

  // the same indexes the app has (unique order numbers, unique emails, …)
  for (const m of [Order, Product, Category, User, AdminUser, Address]) await (m as mongoose.Model<any>).syncIndexes();

  const count = (s: string) => orders.filter(o => o.status === s).length;
  console.log(`  products ${products.length}, categories ${categories.length} (from the snapshot)`);
  console.log(`  admin ${process.env.ADMIN_EMAIL} / password in local-test.env`);
  console.log(`  customers 3 (customer1-3@qf.test, same password), guest buyers ${guests.length}`);
  console.log(`  orders QF-1…QF-${ORDER_COUNT}: ${["pending", "confirmed", "out_for_delivery", "delivered", "cancelled"].map(s => `${s} ${count(s)}`).join(", ")}`);
  console.log(`  old orders without a date: QF-6, QF-9, QF-12; placed on its delivery day: QF-15; order counter ${ORDER_COUNT}`);
  await mongoose.disconnect();
}

main().catch(async err => { console.error(err); await mongoose.disconnect().catch(() => {}); process.exit(1); });
