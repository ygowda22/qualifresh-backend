// Settings for local testing: ONLY local-test.env is read (the live .env is never loaded).
// local-test.env is git-ignored (*.env); it is created from local-test.env.example on first use.
import fs from "fs";
import path from "path";
import dotenv from "dotenv";
import { describeMongoUri } from "../../config/db";

export const REPO_ROOT = path.resolve(__dirname, "../../..");
export const LOCAL_ENV = path.join(REPO_ROOT, "local-test.env");
const EXAMPLE = path.join(REPO_ROOT, "local-test.env.example");

// Keys that reach real outside services (emails, image storage). Removed from the process even if
// they were set in the shell, so a local run can never email customers or delete stored images.
const OUTSIDE_SERVICE_KEYS = [
  "BREVO_API_KEY", "EMAIL_HOST", "EMAIL_PORT", "EMAIL_USER", "EMAIL_PASS",
  "CLOUDINARY_CLOUD_NAME", "CLOUDINARY_API_KEY", "CLOUDINARY_API_SECRET",
  "GCS_BUCKET", "GCP_SA_KEY_B64", "STORAGE_PROVIDER", "SUPABASE_URL", "SUPABASE_SERVICE_ROLE_KEY",
];

/**
 * Load local-test.env into process.env (overriding anything already set), drop every outside-service
 * key, mark the process as a local test run and point dotenv/config at the same file, so a later
 * `import "dotenv/config"` (server.ts) reads local-test.env instead of .env.
 * Exits if MONGO_URI is not a database on this computer.
 */
export function loadLocalTestEnv(): { mongoUri: string } {
  if (!fs.existsSync(LOCAL_ENV)) {
    fs.copyFileSync(EXAMPLE, LOCAL_ENV);
    console.log("Created local-test.env from local-test.env.example");
  }
  for (const k of OUTSIDE_SERVICE_KEYS) delete process.env[k];
  delete process.env.MONGO_URI;
  const parsed = dotenv.parse(fs.readFileSync(LOCAL_ENV));
  for (const k of OUTSIDE_SERVICE_KEYS) if (parsed[k]) console.warn(`Ignoring ${k} in local-test.env (outside services are off in local tests)`);
  for (const [k, v] of Object.entries(parsed)) if (!OUTSIDE_SERVICE_KEYS.includes(k)) process.env[k] = v;
  process.env.DOTENV_CONFIG_PATH = LOCAL_ENV;
  process.env.QF_LOCAL_TEST = "1";

  const mongoUri = process.env.MONGO_URI || "";
  const t = describeMongoUri(mongoUri);
  if (!t.local) {
    console.error(`Refusing: local-test.env MONGO_URI must be a local database (127.0.0.1/localhost), got ${t.hosts.join(",") || "(nothing)"}.`);
    process.exit(1);
  }
  return { mongoUri };
}
