// npm run dev — the normal server from the TypeScript source, with settings from .env.
// .env holds the LIVE database, so this refuses to start against any database that is not on this
// computer unless the live run is asked for explicitly:
//   npm run dev -- --allow-live        (or set ALLOW_LIVE=1)
// For testing use `npm run dev:local` (local test database only). Production (`npm start`) does not use this file.
import "dotenv/config";
import { describeMongoUri } from "./config/db";

const target = describeMongoUri(process.env.MONGO_URI || "");

if (!target.local) {
  const allowed = process.env.ALLOW_LIVE === "1" || process.argv.includes("--allow-live");
  const where = `${target.hosts.join(",") || "(no MONGO_URI)"} / ${target.db}`;
  const bar = "⚠".repeat(60);
  console.error([
    "", bar,
    "⚠  LIVE DATABASE: npm run dev uses .env → " + where,
    "⚠  Orders, sign-ups and changes made through this server are REAL.",
    allowed
      ? "⚠  Starting anyway (--allow-live / ALLOW_LIVE=1)."
      : "⚠  Refusing to start. For testing use:  npm run dev:local\n⚠  To really run against live:  npm run dev -- --allow-live   (or ALLOW_LIVE=1)",
    bar, "",
  ].join("\n"));
  if (!allowed) process.exit(1);
}

require("./server"); // only after the check (server.ts connects to the database on load)
