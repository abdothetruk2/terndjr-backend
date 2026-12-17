// Product text fixes of 2026-12-17, as proposed in scripts/data/product-text-fixes-2026-12-17.json:
//   descriptions  EN + DE for the products whose description was only in Arabic (and #159's
//                 Arabic separator line)
//   names         titles without emoji, lowercase or junk words (all store languages)
//   brand         removes the "Generic" / "G" brand (the "GENERIC" line on product pages)
//
//   node scripts/product-text-fixes-2026-12-17.js                         shows every change, writes nothing
//   node scripts/product-text-fixes-2026-12-17.js --apply                 writes all three parts
//   node scripts/product-text-fixes-2026-12-17.js --apply --only=descriptions   (or names, brand; comma-separated)
//
// A text is only replaced while it still is what the proposal was made from: one edited in the
// dashboard since then is left alone and reported. Before writing it saves id, name, description
// and brand of every product it changes to backups/product-text-fixes-2026-12-17/before-<time>.json,
// and afterwards clears the API cache.
const path = require("path");
const fs = require("fs");
require("dotenv").config({ path: path.join(__dirname, "..", ".env"), quiet: true });
const mongoose = require("mongoose");

const APPLY = process.argv.includes("--apply");
const onlyArg = process.argv.find((a) => a.startsWith("--only="));
const PARTS = onlyArg ? onlyArg.slice(7).split(",").map((s) => s.trim()) : ["descriptions", "names", "brand"];
for (const part of PARTS) if (!["descriptions", "names", "brand"].includes(part)) throw new Error(`Unknown part: ${part}`);

const data = JSON.parse(fs.readFileSync(path.join(__dirname, "data", "product-text-fixes-2026-12-17.json"), "utf8"));
const short = (text) => JSON.stringify(String(text ?? "").length > 90 ? `${String(text).slice(0, 87)}…` : String(text ?? ""));

(async () => {
  await mongoose.connect(process.env.MONGO_URI, { serverSelectionTimeoutMS: 15000 });
  const products = mongoose.connection.db.collection("products");
  const docs = new Map((await products.find({}, { projection: { id: 1, name: 1, description: 1, brand: 1 } }).toArray()).map((d) => [d.id, d]));

  const updates = new Map(); // id -> { $set, $unset }
  const add = (id, op, key, value) => {
    if (!updates.has(id)) updates.set(id, {});
    const u = updates.get(id);
    (u[op] ||= {})[key] = value;
  };
  const skipped = [];
  const say = (...a) => console.log(...a);

  if (PARTS.includes("descriptions")) {
    say(`\n== Descriptions (${Object.keys(data.descriptions).length} products) ==`);
    for (const [id, entry] of Object.entries(data.descriptions)) {
      const doc = docs.get(Number(id));
      if (!doc) { skipped.push(`#${id}: product not found`); continue; }
      for (const lang of ["en", "de"]) {
        const now = doc.description?.[lang] || "";
        const from = entry[`from_${lang}`] ?? "";
        if (now === entry[lang]) continue;
        if (now !== from) { skipped.push(`#${id} description.${lang}: changed since the proposal`); continue; }
        add(Number(id), "$set", `description.${lang}`, entry[lang]);
        say(`#${id} description.${lang}: ${short(from)} -> ${short(entry[lang])}`);
      }
    }
  }

  if (PARTS.includes("names")) {
    say(`\n== Names (${Object.keys(data.names).length} products) ==`);
    for (const [id, entry] of Object.entries(data.names)) {
      const doc = docs.get(Number(id));
      if (!doc) { skipped.push(`#${id}: product not found`); continue; }
      for (const lang of ["en", "de", "fr", "es", "ar"]) {
        const change = entry[lang];
        if (!change) continue;
        const now = doc.name?.[lang] || "";
        if (now === change.to) continue;
        if (now !== change.from) { skipped.push(`#${id} name.${lang}: changed since the proposal`); continue; }
        add(Number(id), "$set", `name.${lang}`, change.to);
        say(`#${id} name.${lang}: ${short(change.from)} -> ${short(change.to)}`);
      }
    }
  }

  if (PARTS.includes("brand")) {
    const values = new Set(data.clearBrands.values);
    const ids = [...docs.values()].filter((d) => values.has(String(d.brand || "").trim())).map((d) => d.id);
    say(`\n== Brand: removing ${[...values].map((v) => `"${v}"`).join(" / ")} from ${ids.length} products ==`);
    for (const id of ids) add(id, "$unset", "brand", "");
  }

  for (const line of skipped) say(`skipped: ${line}`);
  say(`\n${APPLY ? "" : "[dry run] "}${updates.size} products to change`);

  if (APPLY && updates.size) {
    const dir = path.join(__dirname, "..", "backups", "product-text-fixes-2026-12-17");
    fs.mkdirSync(dir, { recursive: true });
    const backupFile = path.join(dir, `before-${new Date().toISOString().replace(/[:.]/g, "-")}.json`);
    const before = [...updates.keys()].map((id) => {
      const { _id, ...rest } = docs.get(id);
      return rest;
    });
    fs.writeFileSync(backupFile, JSON.stringify(before, null, 2));
    say("backup:", backupFile);
    const ops = [...updates.entries()].map(([id, update]) => ({ updateOne: { filter: { id }, update: { ...update, $currentDate: { updated_at: true } } } }));
    const result = await products.bulkWrite(ops, { ordered: false });
    say(`saved: ${result.modifiedCount} products`);
    const cache = require("../utils/cache");
    await cache.connect();
    await cache.clear();
    say("API cache cleared");
  }
  await mongoose.disconnect();
  process.exit(0);
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
