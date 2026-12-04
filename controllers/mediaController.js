// Media manager (Admin > Media): uploaded files, which products/categories use which
// image, and repairing broken image paths everywhere at once.
//
// GET    /api/admin/media                 uploaded files + how often and where each is used
// GET    /api/admin/media/references      every image path used by products and categories
// POST   /api/admin/media/replace         { from, to } swap a path everywhere ("" removes it)
// DELETE /api/admin/media?path=…&force=1  delete an uploaded file (refused while in use unless force)
// POST   /api/admin/media/delete          { paths, force } delete many files
//
// "Used" counts products, categories and the store's own images (logo, favicon, sharing
// image, banner slides), so a file the store still shows is never listed as unused.
const fs = require("fs/promises");
const path = require("path");
const Product = require("../modules/product");
const Category = require("../modules/category");
const baseHttpError = require("../utils/httpError");
const v = require("../utils/validate");
const { UPLOAD_DIR, deleteLocal, isSafeName } = require("../utils/mediaStorage");
const settings = require("./settingsController");

const httpError = (status, message) => Object.assign(baseHttpError(status, message), { expose: true });
const IMAGE_PATTERN = /^(https?:\/\/\S+|\/?(media|uploads)\/[\w\-./]+)$/i;
const VIDEO_PATTERN = /\.(mp4|webm|mov|m4v)([?#]|$)/i;
const nameOf = (value) => (typeof value === "string" ? value : value?.en || Object.values(value || {}).find(Boolean) || "");
const normalize = (p) => String(p || "").trim().replace(/^\/(?=(media|uploads)\/)/i, "");

// A product's or category's name in every language that has one ({ en, ar, … }), or
// undefined for plain-text names. The media library searches all of them, so an admin
// can type the Arabic name even while the dashboard is in English.
function namesOf(value) {
  if (!value || typeof value !== "object") return undefined;
  const names = {};
  for (const [lang, text] of Object.entries(value)) if (typeof text === "string" && text.trim()) names[lang] = text;
  return Object.keys(names).length ? names : undefined;
}

// Every image reference: [{ kind, id, name, field, index, path }]
// withNames: also { names } (see namesOf), for the media library; off for /references
async function collectReferences({ withNames = false } = {}) {
  const [products, categories] = await Promise.all([
    Product.find({}, { id: 1, name: 1, slug: 1, image: 1, images: 1, is_active: 1 }).lean(),
    Category.find({}, { id: 1, name: 1, slug: 1, image: 1 }).lean(),
  ]);
  const extra = (doc) => {
    const names = withNames ? namesOf(doc.name) : undefined;
    return names ? { names } : {};
  };
  const refs = [];
  for (const p of products) {
    const base = { kind: "product", id: p.id, name: nameOf(p.name), ...extra(p), slug: p.slug, active: p.is_active !== false };
    refs.push({ ...base, field: "image", index: 0, path: p.image || "" });
    (Array.isArray(p.images) ? p.images : []).forEach((img, index) => refs.push({ ...base, field: "images", index, path: img }));
  }
  for (const c of categories) {
    if (c.image) refs.push({ kind: "category", id: c.id, name: nameOf(c.name), ...extra(c), slug: c.slug, field: "image", index: 0, path: c.image });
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
async function collectAllReferences(options) {
  const [refs, current] = await Promise.all([collectReferences(options), settings.readSettings()]);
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

// Short names for the store's own images in "used in" lists; the dashboard translates them
const SETTING_NAMES = {
  "branding.logo": "logo",
  "branding.favicon": "favicon",
  "seo.ogImage": "ogImage",
  "banner.image": "banner",
  "banner.mobileImage": "bannerMobile",
};

// Where each file is used, for the media library's "used by …" caption and search:
// path -> up to `limit` distinct places [{ kind: "product"|"category"|"setting", id, name, names? }].
// Capped because a few names are enough to recognise a file, and the full list is
// one click away in Admin > Media.
function usagePlaces(refs, limit = 5) {
  const places = new Map();
  for (const ref of refs) {
    if (!ref.path) continue;
    const key = normalize(ref.path);
    const list = places.get(key) || [];
    if (list.length >= limit) continue;
    let place;
    if (ref.kind === "setting") {
      const id = ref.index == null ? `${ref.section}.${ref.field}` : `${ref.section}.${ref.field}.${ref.index}`;
      place = { kind: "setting", id, name: SETTING_NAMES[`${ref.section}.${ref.field}`] || ref.field };
    } else {
      place = { kind: ref.kind, id: ref.id, name: ref.name };
      // Other languages only when they add something (keeps the list small)
      if (ref.names && Object.values(ref.names).some((n) => n !== ref.name)) place.names = ref.names;
    }
    // A product that shows the same file twice (main image and gallery) is listed once
    if (list.some((p) => p.kind === place.kind && p.id === place.id)) continue;
    list.push(place);
    places.set(key, list);
  }
  return places;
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

async function listMedia(req, res) {
  const [local, refs] = await Promise.all([listLocal(), collectAllReferences({ withNames: true })]);
  const counts = usageCounts(refs);
  const places = usagePlaces(refs);
  const list = local
    .map((file) => {
      const key = normalize(file.path);
      return { ...file, usedBy: counts.get(key) || 0, usedIn: places.get(key) || [] };
    })
    .sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt));
  res.json({ storage: "local", files: list });
}

// Deletes one uploaded file (uploads/…). counts: path -> times used
async function deleteOne(target, { force, counts }) {
  const used = counts.get(target) || 0;
  if (used && !force) throw httpError(409, `This file is still used ${used} time(s). Replace it first, or delete anyway.`);

  if (/^uploads\//.test(target)) {
    const name = target.slice("uploads/".length);
    if (!isSafeName(name)) throw httpError(400, "Invalid file name");
    await deleteLocal(name); // and its WebP copies
  } else {
    throw httpError(400, "Only uploaded files (uploads/…) can be deleted");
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

module.exports = { listMedia, getReferences, deleteMedia, deleteMany, replaceMedia, collectReferences, replaceEverywhere };
