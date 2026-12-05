// Fill empty product photos with matching files from uploads/ (2026-12-05).
//   node backups/image-fill-2026-12-05/fill-images.js                 dry run, every row
//   node backups/image-fill-2026-12-05/fill-images.js --only=10,45    dry run, chosen rows
//   node backups/image-fill-2026-12-05/fill-images.js --only=10 --apply
// --apply first exports the whole products collection (EJSON) next to this file, then
// updates each chosen product only if its `image` still has the value seen today.
const path = require("path");
const fs = require("fs");
const B = path.resolve(__dirname, "../..");
require(B + "/node_modules/dotenv").config({ path: B + "/.env", quiet: true });
const mongoose = require(B + "/node_modules/mongoose");
const { EJSON } = mongoose.mongo.BSON;

const u = (h) => `uploads/${h}.jpg`;
// expect: the `image` value the product has today (the update is skipped if it changed)
const PLAN = {
  10: { expect: "", image: u("1d3edfb8b9d12b9095313051c3f6a63e"), images: [u("24a629f9e7db923bf058457b0be277df")] },
  45: { expect: "", image: u("8ff6499837d184e48bcad3aa45f99daf"), images: [u("c811c88e4eba687bfc256a6d95a1be8b")] },
  29: { expect: "", image: u("1b2375f706a5b5a6aa5c95c3992147a5") },
  39: { expect: "", image: u("76c75ea9bc8bdc6bb26b78555a1e65cf") },
  16: { expect: "", image: u("042649ce8e44fb32d5c25e8214155973") },
  27: { expect: "", image: u("0517911ce3b71d8f20cd4ad9a21896af") },
  52: { expect: u("1d3edfb8b9d12b9095313051c3f6a63e"), image: u("d6f8f462d888bcf454347d0cdd219ccb"), images: null },
};

const args = process.argv.slice(2);
const apply = args.includes("--apply");
const onlyArg = args.find((a) => a.startsWith("--only="));
const ids = onlyArg ? onlyArg.slice(7).split(",").map(Number) : Object.keys(PLAN).map(Number);

(async () => {
  for (const id of ids) if (!PLAN[id]) throw new Error(`No plan for product ${id}`);
  for (const id of ids) for (const f of [PLAN[id].image, ...(PLAN[id].images || [])])
    if (!fs.existsSync(path.join(B, f))) throw new Error(`Missing file ${f} (product ${id})`);

  await mongoose.connect(process.env.MONGO_URI);
  const col = mongoose.connection.db.collection("products");

  if (apply) {
    const all = await col.find({}).toArray();
    const out = path.join(__dirname, `products-before-apply-${new Date().toISOString().replace(/[:.]/g, "-")}.json`);
    fs.writeFileSync(out, EJSON.stringify(all, null, 1, { relaxed: false }));
    console.log(`Backup: ${all.length} products -> ${out}`);
  }

  for (const id of ids) {
    const p = PLAN[id];
    const doc = await col.findOne({ id });
    const set = { image: p.image };
    const update = p.images === null ? { $set: set, $unset: { images: "" } }
      : p.images ? { $set: { ...set, images: p.images } } : { $set: set };
    const state = (doc.image || "") === p.expect ? "ok" : `CHANGED (now ${JSON.stringify(doc.image)})`;
    console.log(`#${id} ${doc.name?.en || ""}\n   now:  ${JSON.stringify(doc.image)} ${JSON.stringify(doc.images)}\n   new:  ${JSON.stringify(p.image)} ${JSON.stringify(p.images === null ? undefined : p.images ?? doc.images)}\n   state: ${state}`);
    if (apply) {
      if (state !== "ok") { console.log("   skipped"); continue; }
      const r = await col.updateOne({ id, image: doc.image }, update);
      console.log(`   matched ${r.matchedCount}, modified ${r.modifiedCount}`);
    }
  }
  if (!apply) console.log("\nDry run: nothing written.");
  await mongoose.disconnect();
})().catch((e) => { console.error(e.message); process.exit(1); });
