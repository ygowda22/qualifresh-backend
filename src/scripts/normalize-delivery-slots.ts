/**
 * ONE-TIME, STANDALONE SCRIPT: rewrite stored delivery slots that a customer's browser
 * translated (e.g. "Mercredi", "수요일", "Saturday  周六") to the English day label
 * ("Wednesday" / "Saturday") from src/config/delivery.ts.
 *
 * DRY-RUN BY DEFAULT: prints counts only (stored value → English label), changes nothing.
 * Writes only with --apply. Touches ONLY orders.deliverySlot — no dates are invented, no other
 * field changes, and no customer data (names, phones, addresses) is read or printed.
 * Values it can't map are listed and left alone. The app already shows these in English
 * without this script; it only tidies the stored values.
 *
 * Usage (from the backend folder, with MONGO_URI in .env):
 *   npx ts-node-dev --transpile-only src/scripts/normalize-delivery-slots.ts            # dry run
 *   npx ts-node-dev --transpile-only src/scripts/normalize-delivery-slots.ts --apply    # write
 */
import "dotenv/config";
import mongoose from "mongoose";
import { getDeliveryConfig, dayKeyFromText } from "../config/delivery";

async function main() {
  const apply = process.argv.includes("--apply");
  const uri = process.env.MONGO_URI;
  if (!uri) throw new Error("MONGO_URI is not set");
  const cfg = await getDeliveryConfig();
  const labelOf = (key: string) => cfg.days.find(d => d.key === key)!.label;

  await mongoose.connect(uri);
  const orders = mongoose.connection.db!.collection("orders");
  const groups = await orders.aggregate<{ _id: unknown; n: number }>([{ $group: { _id: "$deliverySlot", n: { $sum: 1 } } }, { $sort: { n: -1 } }]).toArray();

  console.log(apply ? "MODE: --apply (writing)" : "MODE: dry run (no changes)");
  let toChange = 0, changed = 0;
  for (const g of groups) {
    const value = g._id;
    const key = typeof value === "string" ? dayKeyFromText(value, cfg) : null;
    const english = key ? labelOf(key) : null;
    if (english && value === english) { console.log(`  ${JSON.stringify(value)}: ${g.n} — already English`); continue; }
    if (!english) { console.log(`  ${JSON.stringify(value)}: ${g.n} — UNKNOWN, left unchanged`); continue; }
    toChange += g.n;
    if (apply) {
      const r = await orders.updateMany({ deliverySlot: value }, { $set: { deliverySlot: english } });
      changed += r.modifiedCount;
      console.log(`  ${JSON.stringify(value)}: ${g.n} → "${english}" (updated ${r.modifiedCount})`);
    } else {
      console.log(`  ${JSON.stringify(value)}: ${g.n} → "${english}" (would update)`);
    }
  }
  console.log(apply ? `Updated ${changed} of ${toChange} orders.` : `${toChange} orders would be updated. Run with --apply to write.`);
  await mongoose.disconnect();
}

main().catch(err => { console.error(err); process.exit(1); });
