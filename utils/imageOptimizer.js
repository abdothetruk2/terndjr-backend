// Image optimization on this server.
//
// Every uploaded photo is
//   - turned upright (camera orientation) and stripped of its metadata (camera data,
//     GPS location),
//   - made at most IMAGE_MAX_SIZE pixels on its longest side (default 2000),
//   - saved as a progressive JPEG (photos), WebP (photos with transparency) or lossless
//     PNG (logos, icons and other graphics, when that is about as small).
//     Animated GIF / WebP files, and files that are already smaller, are kept as they are.
// The store pages show WebP copies in four widths (makeCopy): uploads/w320, w480, w640 and
// w960/<name>.webp (at a lower quality for busy pictures that would stay big: copyBudget).
// The browser picks the smallest one that is sharp on the visitor's screen
// (phones in a two-column grid need about 320 px, or 640 px on 3x screens).
//
//   IMAGE_MAX_SIZE  longest side in pixels, 640–6000 (default 2000)
//   IMAGE_QUALITY   JPEG / WebP quality, 50–95 (default 82)
//
// sharp is loaded on first use. If it can't load on a host, uploads are stored unchanged
// (as before) and the store shows the original files.

const int = (value, min, max, fallback) => {
  const n = Math.round(Number(value));
  return Number.isFinite(n) && n >= min && n <= max ? n : fallback;
};

const MAX_SIZE = int(process.env.IMAGE_MAX_SIZE, 640, 6000, 2000);
const QUALITY = int(process.env.IMAGE_QUALITY, 50, 95, 82);
const COPY_QUALITY = 78; // same as the frontend's scripts/optimize-images.py
const COPY_WIDTHS = Object.freeze({ w320: 320, w480: 480, w640: 640, w960: 960 });
// Busy pictures (lots of small text, for example) stay big at COPY_QUALITY. PageSpeed
// Insights ("Improve image delivery") calls a WebP file under-compressed when it is over
// 4 KB bigger than 1/6 byte per pixel; such a copy is made again at a lower quality, the
// first of these that fits (the lowest one when none does). Most copies fit at once.
const COPY_RETRY_QUALITIES = [70, 62, 55];
const copyBudget = (width, height) => Math.round((width * height) / 6) + 3584;

const MIME = { jpg: "image/jpeg", png: "image/png", webp: "image/webp", gif: "image/gif" };

let sharpModule; // undefined: not loaded yet, null: not available
function getSharp() {
  if (sharpModule === undefined) {
    try {
      sharpModule = require("sharp");
    } catch (err) {
      sharpModule = null;
      console.warn(`Image optimization is off (the "sharp" module could not load: ${err.message}). Uploads are stored unchanged.`);
    }
  }
  return sharpModule;
}

const isAvailable = () => Boolean(getSharp());

// failOn "none": photos with small flaws (e.g. a cut-off end) still open, as in browsers
const open = (input, options = {}) => getSharp()(input, { failOn: "none", ...options });

// { width, height, format, animated, hasAlpha } of an image buffer (null for non-images)
async function inspect(input) {
  if (!isAvailable()) return null;
  try {
    const meta = await open(input).metadata();
    if (!meta.width || !meta.height) return null;
    return { width: meta.width, height: meta.height, format: meta.format, animated: (meta.pages || 1) > 1, hasAlpha: Boolean(meta.hasAlpha) };
  } catch {
    return null;
  }
}

// An alpha channel that is really used (many PNGs have one that is fully opaque).
// Checked on a small copy: fast, and big enough to see any transparent area.
async function isTransparent(input) {
  const { data, info } = await open(input)
    .resize({ width: 512, height: 512, fit: "inside", withoutEnlargement: true })
    .ensureAlpha()
    .raw({ depth: "uchar" })
    .toBuffer({ resolveWithObject: true });
  for (let i = info.channels - 1; i < data.length; i += info.channels) {
    if (data[i] < 255) return true;
  }
  return false;
}

const encode = async (pipeline, ext) => {
  const { data, info } = await pipeline.toBuffer({ resolveWithObject: true });
  return { data, ext, type: MIME[ext], width: info.width, height: info.height };
};

// The optimized version of an uploaded photo:
//   -> { data, ext: "jpg" | "png" | "webp", type, width, height }
//   -> null when the file is best kept as it is: animated, already smaller than any
//      re-encoding (not for JPEGs: their camera data must go), or optimization unavailable
// Throws when the file can't be read as an image.
async function optimizeImage(input) {
  if (!isAvailable()) return null;
  const meta = await open(input).metadata();
  if (!meta.width || !meta.height) throw new Error("not an image");
  if ((meta.pages || 1) > 1) return null; // animated: resizing would need re-timing every frame

  const transparent = meta.hasAlpha ? await isTransparent(input) : false;
  const resized = Math.max(meta.width, meta.height) > MAX_SIZE;
  const rotated = Boolean(meta.orientation && meta.orientation !== 1);
  const base = () => {
    const pipeline = open(input)
      .rotate() // camera orientation; the output keeps no metadata
      .resize({ width: MAX_SIZE, height: MAX_SIZE, fit: "inside", withoutEnlargement: true });
    return transparent || !meta.hasAlpha ? pipeline : pipeline.flatten({ background: "#ffffff" });
  };

  // Photos: JPEG (or WebP when transparent). Graphics (logos, icons, flat banners) stay
  // sharp as lossless PNG when that is about as small: tried for transparent images and
  // for files that already were lossless (PNG, GIF).
  let best = transparent
    ? await encode(base().webp({ quality: QUALITY, alphaQuality: 100, effort: 5 }), "webp")
    : await encode(base().jpeg({ quality: QUALITY, mozjpeg: true }), "jpg");
  if (transparent || meta.format === "png" || meta.format === "gif") {
    const png = await encode(base().png({ compressionLevel: 9 }), "png");
    if (png.data.length <= best.data.length * 1.25 + 4096) best = png;
  }

  // Already smaller than the result and nothing to fix: keep it
  if (meta.format !== "jpeg" && !resized && !rotated && input.length <= best.data.length) return null;
  return best;
}

// WebP copy `width` pixels wide (never enlarged) for the store pages; animated images
// stay animated. null when optimization is unavailable.
async function makeCopy(input, width) {
  if (!isAvailable()) return null;
  const meta = await open(input).metadata();
  const animated = (meta.pages || 1) > 1;
  const encode = (quality, effort) => {
    let pipeline = open(input, animated ? { animated: true } : {});
    if (!animated) pipeline = pipeline.rotate();
    return pipeline
      .resize({ width, withoutEnlargement: true })
      .webp({ quality, effort })
      .toBuffer({ resolveWithObject: true });
  };
  let copy = await encode(COPY_QUALITY, 4);
  for (const quality of COPY_RETRY_QUALITIES) {
    if (animated || copy.data.length <= copyBudget(copy.info.width, copy.info.height)) break;
    copy = await encode(quality, 6);
  }
  return copy.data;
}

module.exports = { optimizeImage, makeCopy, copyBudget, inspect, isAvailable, COPY_WIDTHS, MAX_SIZE, QUALITY, MIME };
