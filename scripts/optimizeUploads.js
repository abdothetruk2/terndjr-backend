// Optimizes the photos already in the uploads folder (new uploads are optimized as they
// arrive). Safe to run any time; nothing in the database changes.
//
//   npm run media:optimize                     make the missing WebP copies (uploads/w320 … w960),
//                                              and again the ones too big for their size
//                                              (made before imageOptimizer's copyBudget)
//   npm run media:optimize -- --originals      also shrink big photos in place: upright, at most
//                                              IMAGE_MAX_SIZE px, no camera data, same name and format
//   npm run media:optimize -- --force          remake every copy
//   npm run media:optimize -- --dry-run        only show what would be done
//
// The store makes a missing copy by itself the first time it is shown, so this only saves
// the first visitors that wait.
const path = require("path");
require("dotenv").config({ path: path.join(__dirname, "..", ".env"), quiet: true });
const fs = require("fs/promises");
const { UPLOAD_DIR, COPY_FOLDERS, copyNameOf, writeCopies } = require("../utils/mediaStorage");
const { isAvailable, copyBudget, MAX_SIZE, QUALITY } = require("../utils/imageOptimizer");

const args = new Set(process.argv.slice(2));
const DRY = args.has("--dry-run");
const FORCE = args.has("--force");
const ORIGINALS = args.has("--originals");
const PHOTO = /\.(jpe?g|png|webp|gif)$/i;

const kb = (bytes) => `${Math.round(bytes / 1024).toLocaleString("en")} KB`;
const mtime = (file) => fs.stat(file).then((s) => s.mtimeMs, () => 0);

// Same format, smaller: upright, resized, re-compressed (GIFs and animations are left alone)
async function shrink(file) {
  const sharp = require("sharp");
  const input = await fs.readFile(file);
  const meta = await sharp(input, { failOn: "none" }).metadata();
  if ((meta.pages || 1) > 1 || !["jpeg", "png", "webp"].includes(meta.format)) return null;
  let pipeline = sharp(input, { failOn: "none" })
    .rotate()
    .resize({ width: MAX_SIZE, height: MAX_SIZE, fit: "inside", withoutEnlargement: true });
  if (meta.format === "jpeg") pipeline = pipeline.jpeg({ quality: QUALITY, mozjpeg: true });
  else if (meta.format === "png") pipeline = pipeline.png({ compressionLevel: 9 });
  else pipeline = pipeline.webp({ quality: QUALITY, effort: 5 });
  const output = await pipeline.toBuffer();
  const rotated = Boolean(meta.orientation && meta.orientation !== 1);
  // Worth it: at least 10% smaller, or the photo had to be turned upright
  if (!rotated && output.length > input.length * 0.9) return null;
  return { input, output };
}

// A copy too big for its size (made before copyBudget existed). One that stays over it
// even at the lowest quality is made again on every run (into the same file: harmless).
async function tooBig(file) {
  try {
    const [{ size }, meta] = await Promise.all([fs.stat(file), require("sharp")(file).metadata()]);
    return (meta.pages || 1) === 1 && size > copyBudget(meta.width, meta.height);
  } catch {
    return false; // missing: made anyway (see main)
  }
}

async function main() {
  if (!isAvailable()) {
    console.error('The "sharp" image library is not available here: run npm install first.');
    process.exit(1);
  }
  console.log(`Uploads folder: ${UPLOAD_DIR}${DRY ? "  (dry run: nothing is written)" : ""}`);
  let names;
  try {
    names = (await fs.readdir(UPLOAD_DIR)).filter((name) => PHOTO.test(name) && !name.startsWith("."));
  } catch {
    console.log("No uploads folder yet: nothing to do.");
    return;
  }

  const stats = { photos: names.length, copies: 0, shrunk: 0, saved: 0, failed: 0 };
  for (const name of names) {
    const file = path.join(UPLOAD_DIR, name);
    try {
      if (ORIGINALS) {
        const result = await shrink(file);
        if (result) {
          stats.shrunk += 1;
          stats.saved += result.input.length - result.output.length;
          console.log(`  shrink  ${name}: ${kb(result.input.length)} -> ${kb(result.output.length)}`);
          if (!DRY) {
            const temp = `${file}.${process.pid}.tmp`;
            await fs.writeFile(temp, result.output);
            await fs.rename(temp, file);
          }
        }
      }
      // Copies missing, older than the photo, too big, or --force
      const photoTime = await mtime(file);
      const copies = COPY_FOLDERS.map((folder) => path.join(UPLOAD_DIR, folder, copyNameOf(name)));
      const copyTimes = await Promise.all(copies.map(mtime));
      if (FORCE || copyTimes.some((time) => time < photoTime) || (await Promise.all(copies.map(tooBig))).some(Boolean)) {
        stats.copies += 1;
        if (!DRY) await writeCopies(name, await fs.readFile(file));
      }
    } catch (err) {
      stats.failed += 1;
      console.log(`  skipped ${name}: ${err.message}`);
    }
  }

  console.log(`\n${stats.photos} photos: copies ${DRY ? "to make" : "made"} for ${stats.copies}` +
    (ORIGINALS ? `, ${stats.shrunk} shrunk (${kb(stats.saved)} saved)` : "") +
    (stats.failed ? `, ${stats.failed} skipped` : "") + ".");
}

main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
