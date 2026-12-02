// Media manager (Admin > Media): uploaded files, which products/categories use which
// image, and repairing broken image paths everywhere at once.
//
// GET    /api/admin/media                 uploaded files + how often each is used
// GET    /api/admin/media/references      every image path used by products and categories
// POST   /api/admin/media/replace         { from, to } swap a path everywhere ("" removes it)
// DELETE /api/admin/media?path=…&force=1  delete an uploaded file (refused while in use unless force)
// POST   /api/admin/media/delete          { paths, force } delete many files
// POST   /api/admin/media/import-cloudinary  { limit?, skip? } move images still on Cloudinary to this server
//
// "Used" counts products, categories and the store's own images (logo, favicon, sharing
// image, banner slides), so a file the store still shows is never listed as unused.
const fs = require("fs/promises");
const path = require("path");
const crypto = require("crypto");
const Product = require("../modules/product");
const Category = require("../modules/category");
const baseHttpError = require("../utils/httpError");
const v = require("../utils/validate");
const { UPLOAD_DIR, cloudinaryConfig, deleteLocal, saveMedia, isSafeName } = require("../utils/mediaStorage");
const settings = require("./settingsController");
const { sniff } = require("./uploadController");

const httpError = (status, message) => Object.assign(baseHttpError(status, message), { expose: true });
const IMAGE_PATTERN = /^(https?:\/\/\S+|\/?(media|uploads)\/[\w\-./]+)$/i;
const VIDEO_PATTERN = /(\.(mp4|webm|mov|m4v)([?#]|$)|\/video\/upload\/)/i;
const nameOf = (value) => (typeof value === "string" ? value : value?.en || Object.values(value || {}).find(Boolean) || "");
const normalize = (p) => String(p || "").trim().replace(/^\/(?=(media|uploads)\/)/i, "");

// Every image reference: [{ kind, id, name, field, index, path }]
async function collectReferences() {
  const [products, categories] = await Promise.all([
    Product.find({}, { id: 1, name: 1, slug: 1, image: 1, images: 1, is_active: 1 }).lean(),
    Category.find({}, { id: 1, name: 1, slug: 1, image: 1 }).lean(),
  ]);
  const refs = [];
  for (const p of products) {
    const base = { kind: "product", id: p.id, name: nameOf(p.name), slug: p.slug, active: p.is_active !== false };
    refs.push({ ...base, field: "image", index: 0, path: p.image || "" });
    (Array.isArray(p.images) ? p.images : []).forEach((img, index) => refs.push({ ...base, field: "images", index, path: img }));
  }
  for (const c of categories) {
    if (c.image) refs.push({ kind: "category", id: c.id, name: nameOf(c.name), slug: c.slug, field: "image", index: 0, path: c.image });
  }
  return refs;
}

async function getReferences(req, res) {
  res.json(await collectReferences());
}

// Images the store settings use: [{ section, field, index?, path }]
function settingsImages(current) {
  const refs = [];
  const add = (section, field, value, index) => {
    if (typeof value === "string" && value) refs.push({ section, field, index, path: value });
  };
  add("branding", "logo", current.branding?.logo);
  add("branding", "favicon", current.branding?.favicon);
  add("seo", "ogImage", current.seo?.ogImage);
  (current.banner?.slides || []).forEach((slide, index) => {
    add("banner", "image", slide?.image, index);
    add("banner", "mobileImage", slide?.mobileImage, index);
  });
  return refs;
}

// Product and category references plus the store settings' images (for usage counts)
async function collectAllReferences() {
  const [refs, current] = await Promise.all([collectReferences(), settings.readSettings()]);
  return [...refs, ...settingsImages(current).map((ref) => ({ kind: "setting", ...ref }))];
}

function usageCounts(refs) {
  const counts = new Map();
  for (const ref of refs) {
    if (!ref.path) continue;
    const key = normalize(ref.path);
    counts.set(key, (counts.get(key) || 0) + 1);
  }
  return counts;
}

async function listLocal() {
  let names = [];
  try {
    names = await fs.readdir(UPLOAD_DIR);
  } catch {
    return [];
  }
  const files = await Promise.all(names.filter((n) => !n.startsWith(".") && !n.endsWith(".tmp")).map(async (name) => {
    const stat = await fs.stat(path.join(UPLOAD_DIR, name)).catch(() => null);
    if (!stat?.isFile()) return null;
    return {
      path: `uploads/${name}`,
      name,
      size: stat.size,
      createdAt: stat.mtime,
      kind: VIDEO_PATTERN.test(name) ? "video" : "image",
      storage: "local",
    };
  }));
  return files.filter(Boolean);
}

async function cloudinaryRequest(config, url, init = {}) {
  const auth = Buffer.from(`${config.apiKey}:${config.apiSecret}`).toString("base64");
  const res = await fetch(url, { ...init, headers: { Authorization: `Basic ${auth}`, ...(init.headers || {}) }, signal: AbortSignal.timeout(20000) });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw httpError(502, `Cloudinary: ${data?.error?.message || res.status}`);
  return data;
}

async function listCloudinary(config) {
  const folder = (process.env.CLOUDINARY_FOLDER || "trendjr").replace(/[^\w\-/]/g, "") || "trendjr";
  const out = [];
  for (const type of ["image", "video"]) {
    let cursor = "";
    for (let page = 0; page < 10; page += 1) {
      const params = new URLSearchParams({ type: "upload", prefix: `${folder}/`, max_results: "500" });
      if (cursor) params.set("next_cursor", cursor);
      const data = await cloudinaryRequest(config, `https://api.cloudinary.com/v1_1/${encodeURIComponent(config.cloudName)}/resources/${type}?${params}`);
      for (const r of data.resources || []) {
        out.push({
          path: r.secure_url,
          name: r.public_id.split("/").pop() + (r.format ? `.${r.format}` : ""),
          size: r.bytes,
          createdAt: r.created_at,
          kind: type,
          storage: "cloudinary",
          publicId: r.public_id,
        });
      }
      cursor = data.next_cursor;
      if (!cursor) break;
    }
  }
  return out;
}

async function listMedia(req, res) {
  // Files left on Cloudinary (from before uploads were stored here) stay listed while its
  // settings are in .env, so they can still be cleaned up
  const config = cloudinaryConfig();
  const [local, cloud, refs] = await Promise.all([
    listLocal(),
    config ? listCloudinary(config).catch((err) => {
      console.warn("Cloudinary files could not be listed:", err.message);
      return [];
    }) : [],
    collectAllReferences(),
  ]);
  const counts = usageCounts(refs);
  const list = [...local, ...cloud]
    .map((file) => ({ ...file, usedBy: counts.get(normalize(file.path)) || 0 }))
    .sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt));
  res.json({ storage: "local", files: list, cloudinaryImages: cloudinaryUrls(refs).length });
}

// Public id of a Cloudinary URL: ".../upload/v123/trendjr/abc.jpg" -> "trendjr/abc"
function cloudinaryPublicId(url) {
  const match = /\/(image|video)\/upload\/(?:[^/]*,[^/]*\/)*(?:v\d+\/)?(.+?)(\.\w+)?$/.exec(url);
  return match ? { type: match[1], publicId: match[2] } : null;
}

// Deletes one uploaded file (local or Cloudinary). counts: path -> times used
async function deleteOne(target, { force, counts }) {
  const used = counts.get(target) || 0;
  if (used && !force) throw httpError(409, `This file is still used ${used} time(s). Replace it first, or delete anyway.`);

  if (/^uploads\//.test(target)) {
    const name = target.slice("uploads/".length);
    if (!isSafeName(name)) throw httpError(400, "Invalid file name");
    await deleteLocal(name); // and its WebP copies
  } else if (/^https:\/\/res\.cloudinary\.com\//.test(target)) {
    const config = cloudinaryConfig();
    const info = cloudinaryPublicId(target);
    if (!config || !info) throw httpError(400, "This Cloudinary file can't be deleted from here");
    const timestamp = Math.floor(Date.now() / 1000);
    const signature = crypto.createHash("sha1").update(`public_id=${info.publicId}&timestamp=${timestamp}${config.apiSecret}`).digest("hex");
    const form = new URLSearchParams({ public_id: info.publicId, timestamp: String(timestamp), api_key: config.apiKey, signature });
    const r = await fetch(`https://api.cloudinary.com/v1_1/${encodeURIComponent(config.cloudName)}/${info.type}/destroy`, { method: "POST", body: form, signal: AbortSignal.timeout(20000) });
    const data = await r.json().catch(() => ({}));
    if (!r.ok || (data.result !== "ok" && data.result !== "not found")) throw httpError(502, "Cloudinary could not delete the file");
  } else {
    throw httpError(400, "Only uploaded files (uploads/… or Cloudinary) can be deleted");
  }
  return used;
}

async function deleteMedia(req, res) {
  const target = normalize(v.text(req.query.path, "path", { required: true, max: 1000 }));
  const counts = usageCounts(await collectAllReferences());
  const used = await deleteOne(target, { force: req.query.force === "1", counts });
  res.json({ deleted: target, wasUsed: used });
}

// POST /api/admin/media/delete { paths: [...], force } -> { deleted: [...], failed: [{ path, message }] }
async function deleteMany(req, res) {
  const body = req.body || {};
  if (!Array.isArray(body.paths) || !body.paths.length) throw httpError(400, "paths must be a non-empty list");
  if (body.paths.length > 1000) throw httpError(400, "At most 1000 files at a time");
  const counts = usageCounts(await collectAllReferences());
  const deleted = [];
  const failed = [];
  for (const raw of body.paths) {
    const target = normalize(String(raw || ""));
    try {
      await deleteOne(target, { force: body.force === true, counts });
      deleted.push(target);
    } catch (err) {
      failed.push({ path: target, message: err.expose || err.status < 500 ? err.message : "could not be deleted" });
    }
  }
  res.json({ deleted, failed });
}

// Replaces (or removes, with to = "") one image path in every product and category, and
// in the store settings unless `only` limits it to some products / categories.
// -> { products, categories, settings } (how many were changed)
async function replaceEverywhere(from, to, { only = null } = {}) {
  const toIsVideo = Boolean(to) && VIDEO_PATTERN.test(to);
  const variants = [from, `/${from}`];
  let products = 0;
  let categories = 0;

  const docs = await Product.find({ $or: [{ image: { $in: variants } }, { images: { $in: variants } }] });
  for (const doc of docs) {
    if (only && !only.has(`product:${doc.id}`)) continue;
    let changed = false;
    if (variants.includes(doc.image)) {
      if (toIsVideo) {
        // A video can't be the main image: put it in the gallery instead
        doc.image = "";
        doc.images = [...(doc.images || []), to];
      } else {
        doc.image = to;
      }
      changed = true;
    }
    if (Array.isArray(doc.images) && doc.images.some((img) => variants.includes(img))) {
      const next = [];
      for (const img of doc.images) {
        const value = variants.includes(img) ? to : img;
        if (value && !next.includes(value)) next.push(value);
      }
      doc.images = next.length ? next : undefined;
      changed = true;
    }
    // Promote the first gallery photo when the main image was removed
    if (!doc.image && Array.isArray(doc.images) && doc.images.length) {
      const photo = doc.images.find((img) => !VIDEO_PATTERN.test(img));
      if (photo) {
        doc.image = photo;
        doc.images = doc.images.filter((img) => img !== photo);
        if (!doc.images.length) doc.images = undefined;
      }
    }
    if (changed) {
      doc.markModified("images");
      await doc.save();
      products += 1;
    }
  }

  if (!toIsVideo) {
    const cats = await Category.find({ image: { $in: variants } });
    for (const cat of cats) {
      if (only && !only.has(`category:${cat.id}`)) continue;
      cat.image = to;
      await cat.save();
      categories += 1;
    }
  }

  // Logo, favicon, sharing image, banner slides (images only)
  let settingsChanged = 0;
  if (!only && !toIsVideo) {
    const current = await settings.readSettings();
    const refs = settingsImages(current).filter((ref) => variants.includes(ref.path));
    if (refs.length) {
      const swap = (value) => (variants.includes(value) ? to : value);
      const patch = {};
      if (refs.some((ref) => ref.section === "branding")) {
        patch.branding = { ...current.branding, logo: swap(current.branding.logo), favicon: swap(current.branding.favicon) };
      }
      if (refs.some((ref) => ref.section === "seo")) patch.seo = { ...current.seo, ogImage: swap(current.seo.ogImage) };
      if (refs.some((ref) => ref.section === "banner")) {
        patch.banner = {
          ...current.banner,
          slides: current.banner.slides.map((slide) => ({ ...slide, image: swap(slide.image), mobileImage: swap(slide.mobileImage) })),
        };
      }
      await settings.saveSettings(patch);
      settingsChanged = refs.length;
    }
  }
  return { products, categories, settings: settingsChanged };
}

// POST /api/admin/media/replace { from, to, only? }
async function replaceMedia(req, res) {
  const body = req.body || {};
  const from = normalize(v.text(body.from, "from", { required: true, max: 1000 }));
  const toRaw = v.text(body.to ?? "", "to", { max: 1000, allowEmpty: true }) ?? "";
  const to = toRaw ? normalize(toRaw) : "";
  if (to && !IMAGE_PATTERN.test(to)) throw httpError(400, "The new image must be an http(s) URL or a media/ or uploads/ path");
  // Only some products, e.g. [{ id, field }] from the broken-image list; all when omitted
  const only = Array.isArray(body.only) ? new Set(body.only.map((x) => `${x.kind || "product"}:${x.id}`)) : null;
  const counts = await replaceEverywhere(from, to, { only });
  res.json({ from, to, ...counts });
}

// ---------------------------------------------------------------------------
// Moving images that are still on Cloudinary to this server
// ---------------------------------------------------------------------------

const CLOUDINARY_FILE = /^https:\/\/res\.cloudinary\.com\/[^/\s]+\/(image|video)\/upload\/\S+$/i;
const MAX_IMPORT_BYTES = { image: 25 * 1024 * 1024, video: 100 * 1024 * 1024 };

// Every Cloudinary file the store still uses (unique, sorted)
const cloudinaryUrls = (refs) => [...new Set(refs.map((ref) => ref.path).filter((p) => typeof p === "string" && CLOUDINARY_FILE.test(p)))].sort();

async function download(url, maxBytes) {
  let res;
  try {
    res = await fetch(url, { redirect: "error", signal: AbortSignal.timeout(90000) });
  } catch {
    throw httpError(502, "Cloudinary could not be reached");
  }
  if (!res.ok) throw httpError(502, res.status === 404 ? "The file no longer exists on Cloudinary" : `Cloudinary answered with error ${res.status}`);
  if (Number(res.headers.get("content-length")) > maxBytes) throw httpError(413, "The file is too large");
  const chunks = [];
  let total = 0;
  for await (const chunk of res.body) {
    total += chunk.length;
    if (total > maxBytes) throw httpError(413, "The file is too large");
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

// POST /api/admin/media/import-cloudinary { limit?: 1-20 (default 5), skip?: [url, …] }
// Downloads up to `limit` Cloudinary files the store uses, stores them here like a new
// upload (photos optimized) and swaps every reference to the new path. The dashboard calls
// it again until `remaining` is 0, sending the URLs that failed as `skip`.
// -> { moved: [{ from, to, size, originalSize }], failed: [{ from, message }], remaining }
// The files on Cloudinary are left as they are.
async function importCloudinary(req, res) {
  const body = req.body || {};
  const limit = body.limit === undefined ? 5 : v.number(body.limit, "limit", { min: 1, max: 20, integer: true });
  const skip = new Set(Array.isArray(body.skip) ? body.skip.filter((url) => typeof url === "string").slice(0, 5000) : []);
  const todo = cloudinaryUrls(await collectAllReferences()).filter((url) => !skip.has(url));

  const moved = [];
  const failed = [];
  for (const url of todo.slice(0, limit)) {
    try {
      const kind = CLOUDINARY_FILE.exec(url)[1] === "video" ? "video" : "image";
      const data = await download(url, MAX_IMPORT_BYTES[kind]);
      const ext = sniff(data);
      const real = ["jpg", "png", "webp", "gif"].includes(ext) ? "image" : ["mp4", "webm", "mov"].includes(ext) ? "video" : null;
      if (!real) throw httpError(415, "The file is not a JPEG, PNG, WebP or GIF image, or an MP4, WebM or MOV video");
      const saved = await saveMedia(data, { ext, kind: real });
      await replaceEverywhere(url, saved.path);
      moved.push({ from: url, to: saved.path, size: saved.size, originalSize: data.length });
    } catch (err) {
      if (!err.expose) console.error("Moving a Cloudinary file failed:", url, err.message);
      failed.push({ from: url, message: err.expose ? err.message : "could not be moved" });
    }
  }
  res.json({ moved, failed, remaining: Math.max(0, todo.length - moved.length - failed.length) });
}

module.exports = { listMedia, getReferences, deleteMedia, deleteMany, replaceMedia, importCloudinary, collectReferences, replaceEverywhere };
