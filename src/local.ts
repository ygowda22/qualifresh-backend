// npm run dev:local — the normal server, with settings from local-test.env only (the live .env is
// never read), a local test database, and no email or image-storage keys.
import { loadLocalTestEnv } from "./scripts/localdb/env";

loadLocalTestEnv();
require("./server"); // after the settings are in place (server.ts loads dotenv/config at import)
