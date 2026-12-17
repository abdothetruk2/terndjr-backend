// The product flag for the "1+1 free" offer was renamed from `bogo` to `isBogo` (2026-12-17).
// This moves the saved values: isBogo = true where bogo was true, then removes `bogo`.
//
//   node scripts/bogo-to-isbogo-2026-12-17.js           lists the marked products, writes nothing
//   node scripts/bogo-to-isbogo-2026-12-17.js --apply   moves the values
//
// Run it right before restarting the API with the new code: the old API reads `bogo`, the new
// one reads `isBogo`. Before writing it saves { id, bogo, isBogo } of every product that has
// the old field to backups/bogo-to-isbogo-2026-12-17/before-<time>.json, and afterwards clears
// the API cache. Running it again changes nothing.
const path = require("path");
const fs = require("fs");
require("dotenv").config({ path: path.join(__dirname, "..", ".env"), quiet: true });
const mongoose = require("mongoose");

const APPLY = process.argv.includes("--apply");

const nameOf = (p) => p.name?.en || p.name?.de || p.name?.ar || p.slug || "";
const line = (p) => `  #${p.id}  ${nameOf(p)}${p.is_active === false ? "  (hidden)" : ""}`;

(async () => {
  await mongoose.connect(process.env.MONGO_URI, { serverSelectionTimeoutMS: 15000 });
  const products = mongoose.connection.db.collection("products");
  const fields = { id: 1, slug: 1, name: 1, is_active: 1, bogo: 1, isBogo: 1 };

  const legacy = await products.find({ bogo: { $exists: true } }, { projection: fields }).sort({ id: 1 }).toArray();
  const marked = await products.find({ $or: [{ bogo: true }, { isBogo: true }] }, { projection: fields }).sort({ id: 1 }).toArray();

  console.log(`${APPLY ? "" : "[dry run] "}products with the old "bogo" field: ${legacy.length}`);
  console.log(`products in the 1+1 offer after the move (isBogo = true): ${marked.length}`);
  for (const p of marked) console.log(line(p));
  if (!marked.length) console.log("  (none: /shop?offer=1plus1 would be empty)");

  if (APPLY && legacy.length) {
    const dir = path.join(__dirname, "..", "backups", "bogo-to-isbogo-2026-12-17");
    fs.mkdirSync(dir, { recursive: true });
    const backupFile = path.join(dir, `before-${new Date().toISOString().replace(/[:.]/g, "-")}.json`);
    fs.writeFileSync(backupFile, JSON.stringify(legacy.map(({ id, bogo, isBogo }) => ({ id, bogo, isBogo })), null, 2));
    console.log("backup:", backupFile);

    // isBogo stays true where it already is (set by the new admin), else takes the old value
    const result = await products.updateMany({ bogo: { $exists: true } }, [
      { $set: { isBogo: { $or: [{ $eq: ["$isBogo", true] }, { $eq: ["$bogo", true] }] } } },
      { $unset: "bogo" },
    ]);
    console.log(`moved: ${result.modifiedCount} products`);

    const cache = require("../utils/cache");
    await cache.connect();
    await cache.clear();
    console.log("API cache cleared");
  }
  await mongoose.disconnect();
  process.exit(0);
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
