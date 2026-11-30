import mongoose from "mongoose";

const LOCAL_HOSTS = new Set(["127.0.0.1", "localhost", "::1", "[::1]"]);

/** Hosts (with ports) and database name of a MongoDB URI — never the user name or password. */
export function describeMongoUri(uri: string): { hosts: string[]; db: string; local: boolean } {
  const m = /^mongodb(?:\+srv)?:\/\/(?:[^@/]*@)?([^/?]+)(?:\/([^?]*))?/.exec(uri || "");
  const hosts = m ? m[1].split(",") : [];
  const db = (m && decodeURIComponent(m[2] || "")) || "test";
  const local = hosts.length > 0 && hosts.every(h => LOCAL_HOSTS.has(h.replace(/:\d+$/, "").toLowerCase()));
  return { hosts, db, local };
}

// Running from the TypeScript source (npm run dev / dev:local / ts-node-dev scripts) = local run.
// The production build (npm start → dist/*.js) is never a local run, so its output stays as before.
const isLocalRun = () => __filename.endsWith(".ts");

export const connectDB = async (mongoUri: string) => {
  const target = describeMongoUri(mongoUri);
  // npm run dev:local must only ever reach a database on this computer.
  if (process.env.QF_LOCAL_TEST === "1" && !target.local) {
    console.error(`Refusing to start: dev:local must use a local database, but MONGO_URI points to ${target.hosts.join(",") || "(nothing)"}.`);
    process.exit(1);
  }
  try {
    await mongoose.connect(mongoUri);
    if (!isLocalRun()) console.log("MongoDB connected");
    else if (target.local) console.log(`MongoDB connected: ${target.hosts.join(",")} / ${target.db} (LOCAL TEST DB)`);
    else console.warn(`\n⚠ CONNECTED TO LIVE DATABASE (${target.hosts.join(",")} / ${target.db}) — test orders here are REAL\n`);
  } catch (err) {
    console.error("MongoDB connection error", err);
    process.exit(1);
  }
};
