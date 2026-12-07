// Test-only preload (node -r): makes every English-name conversion throw, to prove an order is still
// saved when transliteration fails. Never loaded by the real server.
const path = require("node:path");
const m = require(path.join(process.env.QF_TEST_DIST, "utils", "nameEnglish.js"));
m.englishName.convert = () => { throw new Error("forced transliteration failure (test)"); };
