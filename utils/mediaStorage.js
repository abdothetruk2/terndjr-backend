// Where uploaded images and videos are stored: the uploads folder on this server,
// served at /uploads/<file> (server.js). Photos are optimized on the way in
// (utils/imageOptimizer.js) and get two smaller WebP copies for the store pages:
//
//   uploads/<name>.jpg           the photo (upright, no metadata, at most 2000 px)
//   uploads/w480/<name>.webp     product cards, thumbnails
//   uploads/w960/<name>.webp     product page, quick view
//
// Copies of photos that are older than this (or were copied into the folder by hand)
// are made the first time the store asks for them (ensureCopy), or all at once with
// `npm run media:optimize`.
//
//   UPLOADS_DIR  folder for the files (default: uploads/ next to server.js). Use a folder
//                outside the app on hosts that replace the app folder on every deploy.
//
// Uploads used to go to Cloudinary. Its settings (CLOUDINARY_URL, or CLOUDINARY_CLOUD_NAME /
// CLOUDINARY_API_KEY / CLOUDINARY_API_SECRET, and CLOUDINARY_FOLDER) are still read so the
// media manager can list and delete files that are left there; nothing new is sent to it.
const fs = require("fs/promises");
const path = require("path");
const crypto = require("crypto");
const { optimizeImage, makeCopy, COPY_WIDTHS, MIME } = require("./imageOptimizer");

const ROOT = path.join(__dirname, "..");
const UPLOAD_DIR = path.resolve(ROOT, process.env.UPLOADS_DIR || "uploads");
const COPY_FOLDERS = Object.keys(COPY_WIDTHS); // ["w480", "w960"]
const PHOTO_EXTENSIONS = ["jpg", "jpeg", "png", "webp", "gif"];
const VIDEO_MIME = { mp4: "video/mp4", webm: "video/webm", mov: "video/quicktime" };

function cloudinaryConfig() {
  const url = process.env.CLOUDINARY_URL;
  if (url) {
    const match = /^cloudinary:\/\/([^:]+):([^@]+)@([^/?#]+)/.exec(url.trim());
    if (match) return { apiKey: match[1], apiSecret: match[2], cloudName: match[3] };
  }
  const { CLOUDINARY_CLOUD_NAME: cloudName, CLOUDINARY_API_KEY: apiKey, CLOUDINARY_API_SECRET: apiSecret } = process.env;
  if (cloudName && apiKey && apiSecret) return { cloudName, apiKey, apiSecret };
  return null;
}

const storageName = () => "local";

// A file name that stays inside its folder (no path parts, not hidden)
const isSafeName = (name) => typeof name === "string" && name.length > 0 && name.length <= 255
  && !/[/\\\0]/.test(name) && !name.startsWith(".");

// "photo.v2.jpg" -> "photo.v2.webp": the name of a photo's WebP copies
const copyNameOf = (name) => `${name.replace(/\.[^.]+$/, "")}.webp`;

// Writes through a temporary file, so the file is never seen half-written
async function writeAtomic(file, data) {
  const temp = `${file}.${crypto.randomBytes(6).toString("hex")}.tmp`;
  await fs.writeFile(temp, data, { flag: "wx" });
  try {
    await fs.rename(temp, file);
  } catch (err) {
    await fs.unlink(temp).catch(() => {});
    throw err;
  }
}

// Both WebP copies of the photo `name` (made from `input`, the photo's best version)
async function writeCopies(name, input) {
  await Promise.all(COPY_FOLDERS.map(async (folder) => {
    const data = await makeCopy(input, COPY_WIDTHS[folder]);
    if (!data) return;
    await fs.mkdir(path.join(UPLOAD_DIR, folder), { recursive: true });
    await writeAtomic(path.join(UPLOAD_DIR, folder, copyNameOf(name)), data);
  }));
}

// buffer: the file; ext: "jpg" | "png" | "mp4" …; kind: "image" | "video"
// -> { path: "uploads/<file>", storage: "local", size, originalSize, type, width, height, optimized }
// Photos are optimized (their extension can change, e.g. a PNG photo becomes a JPEG);
// a photo that can't be optimized and videos are stored unchanged.
async function saveMedia(buffer, { ext, kind }) {
  await fs.mkdir(UPLOAD_DIR, { recursive: true });
  const id = crypto.randomBytes(16).toString("hex");

  let optimized = null;
  if (kind === "image") {
    try {
      optimized = await optimizeImage(buffer);
    } catch (err) {
      console.warn(`An uploaded image could not be optimized, so it is stored unchanged: ${err.message}`);
    }
  }
  const data = optimized ? optimized.data : buffer;
  const name = `${id}.${optimized ? optimized.ext : ext}`;
  await fs.writeFile(path.join(UPLOAD_DIR, name), data, { flag: "wx" });

  if (kind === "image") {
    // From the original upload: the best quality for the copies. If this fails, the
    // store asks for them later and they are made then (ensureCopy).
    await writeCopies(name, buffer).catch((err) => console.warn(`WebP copies of ${name} could not be made: ${err.message}`));
  }
  return {
    path: `uploads/${name}`,
    storage: "local",
    size: data.length,
    originalSize: buffer.length,
    type: optimized ? optimized.type : (MIME[ext] || VIDEO_MIME[ext] || "application/octet-stream"),
    width: optimized?.width ?? null,
    height: optimized?.height ?? null,
    optimized: Boolean(optimized),
  };
}

// The photo a copy name belongs to: "<stem>.webp" -> uploads/<stem>.jpg (or .png, …)
async function findPhoto(copyName) {
  const stem = copyName.replace(/\.webp$/i, "");
  for (const ext of PHOTO_EXTENSIONS) {
    for (const candidate of [`${stem}.${ext}`, `${stem}.${ext.toUpperCase()}`]) {
      const file = path.join(UPLOAD_DIR, candidate);
      if (await fs.stat(file).then((s) => s.isFile(), () => false)) return file;
    }
  }
  return null;
}

// Makes a missing WebP copy (GET /uploads/w480/<name>.webp of an older upload).
// -> the copy's file path, or null when there is no such photo
const making = new Map(); // "w480/name.webp" -> Promise (one job per copy at a time)
function ensureCopy(folder, name) {
  if (!COPY_WIDTHS[folder] || !isSafeName(name) || !/\.webp$/i.test(name)) return Promise.resolve(null);
  const key = `${folder}/${name}`;
  if (!making.has(key)) {
    const job = (async () => {
      const target = path.join(UPLOAD_DIR, folder, name);
      if (await fs.stat(target).then((s) => s.isFile(), () => false)) return target;
      const source = await findPhoto(name);
      if (!source) return null;
      const data = await makeCopy(await fs.readFile(source), COPY_WIDTHS[folder]);
      if (!data) return null;
      await fs.mkdir(path.dirname(target), { recursive: true });
      await writeAtomic(target, data);
      return target;
    })().finally(() => making.delete(key));
    making.set(key, job);
  }
  return making.get(key);
}

// Deletes an uploaded file and its WebP copies (name: the file in the uploads folder)
async function deleteLocal(name) {
  if (!isSafeName(name)) throw Object.assign(new Error("Invalid file name"), { status: 400, expose: true });
  const ignoreMissing = (err) => { if (err.code !== "ENOENT") throw err; };
  await fs.unlink(path.join(UPLOAD_DIR, name)).catch(ignoreMissing);
  await Promise.all(COPY_FOLDERS.map((folder) => fs.unlink(path.join(UPLOAD_DIR, folder, copyNameOf(name))).catch(ignoreMissing)));
}

module.exports = {
  saveMedia,
  ensureCopy,
  deleteLocal,
  writeCopies,
  findPhoto,
  copyNameOf,
  isSafeName,
  storageName,
  cloudinaryConfig,
  UPLOAD_DIR,
  COPY_FOLDERS,
  PHOTO_EXTENSIONS,
};
