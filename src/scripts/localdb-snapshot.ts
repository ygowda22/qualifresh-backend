// npm run localdb:snapshot — READ-ONLY copy of products and categories from the database in .env
// (normally LIVE) into JSON files, for npm run localdb:seed. Only find() is used: nothing is
// written to the source database. Prints counts only.
//   Output folder: LOCALDB_SNAPSHOT_DIR, default ../patches/local-test/snapshot (outside the repo).
import "dotenv/config";
import fs from "fs";
import path from "path";
import mongoose from "mongoose";
import { describeMongoUri } from "../config/db";
import { REPO_ROOT } from "./localdb/env";

export const SNAPSHOT_DIR = path.resolve(process.env.LOCALDB_SNAPSHOT_DIR || path.join(REPO_ROOT, "../patches/local-test/snapshot"));
const COLLECTIONS = ["products", "categories"]; // nothing with customer data

async function main() {
  const uri = process.env.MONGO_URI || "";
  const src = describeMongoUri(uri);
  if (!src.hosts.length) throw new Error("MONGO_URI is not set in .env");
  console.log(`Reading (read-only) from ${src.hosts.join(",")} / ${src.db}${src.local ? "" : " (LIVE)"}`);
  const client = new mongoose.mongo.MongoClient(uri, { readPreference: "secondaryPreferred" });
  await client.connect();
  try {
    const db = client.db(src.db);
    fs.mkdirSync(SNAPSHOT_DIR, { recursive: true });
    const counts: Record<string, number> = {};
    for (const name of COLLECTIONS) {
      const docs = await db.collection(name).find({}).toArray();
      fs.writeFileSync(path.join(SNAPSHOT_DIR, `${name}.json`), mongoose.mongo.BSON.EJSON.stringify(docs, { relaxed: false }));
      counts[name] = docs.length;
      console.log(`  ${name}: ${docs.length}`);
    }
    fs.writeFileSync(path.join(SNAPSHOT_DIR, "meta.json"), JSON.stringify({ takenAt: new Date().toISOString(), source: `${src.hosts.join(",")}/${src.db}`, counts }, null, 2));
    console.log(`Snapshot saved in ${SNAPSHOT_DIR}`);
  } finally {
    await client.close();
  }
}

main().catch(err => { console.error(err); process.exit(1); });
