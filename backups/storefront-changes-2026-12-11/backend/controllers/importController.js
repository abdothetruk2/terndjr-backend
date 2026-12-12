// Bulk product import (Admin > Import): Excel (.xlsx), CSV, Word (.docx) or PDF.
//
// POST /api/admin/import/parse?filename=&sheet=   raw file body (max 25 MB)
//   -> { format, columns, rows, mapping, fields, sheets, warnings }
//   Pictures inside Excel / Word rows are saved (optimized, in uploads/) and returned
//   in an extra "Pictures (in file)" column.
// POST /api/admin/import/commit   { rows: [{ field: value }], options }
//   rows use the field keys from `fields` (name.en, price, sku, ...), already mapped in the dashboard.
//   options: { mode: "create" | "upsert" | "update" | "delete", matchBy: "sku" | "slug" | "name",
//              createCategories, hidden, defaultCategory }
//   -> { created, updated, skipped, failed: [{ row, message }], results: [{ row, status, id }] }
// GET  /api/admin/import/template.xlsx   an example spreadsheet with every column
const Product = require("../modules/product");
const Category = require("../modules/category");
const baseHttpError = require("../utils/httpError");
const v = require("../utils/validate");
const events = require("../utils/events");
const { parseFile } = require("../utils/importParsers");
const { saveMedia } = require("../utils/mediaStorage");
const { cleanProductInput, uniqueSlug, isCategoryTag } = require("./productController");

const httpError = (status, message) => Object.assign(baseHttpError(status, message), { expose: true });
const LANGS = v.STORE_LANGUAGES;
const MAX_COMMIT_ROWS = 500;
const PICTURES_COLUMN = "Pictures (in file)";

// Product fields a column can be mapped to, with header names recognised automatically
const FIELDS = [
  { key: "name.en", type: "text", required: true, synonyms: ["name", "title", "product", "product name", "item", "item name", "name en", "name (en)", "bezeichnung", "produkt", "artikel", "nom", "nombre", "producto", "الاسم", "اسم المنتج", "المنتج"] },
  ...LANGS.filter((l) => l !== "en").map((lang) => ({ key: `name.${lang}`, type: "text", synonyms: [`name ${lang}`, `name (${lang})`, `name_${lang}`, `title ${lang}`] })),
  { key: "description.en", type: "longtext", synonyms: ["description", "details", "desc", "text", "description en", "beschreibung", "descripción", "descripcion", "الوصف"] },
  ...LANGS.filter((l) => l !== "en").map((lang) => ({ key: `description.${lang}`, type: "longtext", synonyms: [`description ${lang}`, `description (${lang})`, `description_${lang}`] })),
  { key: "price", type: "number", required: true, synonyms: ["price", "sale price", "selling price", "unit price", "preis", "prix", "precio", "السعر", "cost"] },
  { key: "old_price", type: "number", synonyms: ["old price", "compare at", "compare at price", "compare-at price", "regular price", "original price", "msrp", "rrp", "uvp", "list price", "السعر القديم"] },
  { key: "discount", type: "number", synonyms: ["discount", "discount %", "rabatt", "remise", "descuento", "الخصم"] },
  { key: "sku", type: "text", synonyms: ["sku", "code", "item code", "article number", "artikelnummer", "art nr", "ref", "reference", "référence", "referencia", "model", "رمز المنتج"] },
  { key: "brand", type: "text", synonyms: ["brand", "marke", "marque", "marca", "manufacturer", "العلامة التجارية"] },
  { key: "slug", type: "text", synonyms: ["slug", "url", "handle"] },
  { key: "stock", type: "number", synonyms: ["stock", "qty", "quantity", "inventory", "bestand", "menge", "quantité", "cantidad", "المخزون", "الكمية", "available"] },
  { key: "category", type: "text", synonyms: ["category", "categories", "kategorie", "catégorie", "categoría", "categoria", "الفئة", "القسم", "collection", "type"] },
  { key: "image", type: "image", synonyms: ["image", "image url", "main image", "photo", "picture", "img", "bild", "foto", "الصورة", "thumbnail"] },
  { key: "images", type: "images", synonyms: ["images", "gallery", "more images", "additional images", "extra images", "photos", "pictures", "bilder", "الصور"] },
  { key: "featured", type: "boolean", synonyms: ["featured", "highlight", "empfohlen", "مميز"] },
  { key: "best_seller", type: "boolean", synonyms: ["best seller", "best-seller", "bestseller", "الأكثر مبيعًا", "الأكثر مبيعا", "الأكثر مبيعاً"] },
  { key: "flash_sale", type: "boolean", synonyms: ["flash sale", "flash", "deal"] },
  { key: "is_active", type: "boolean", synonyms: ["active", "visible", "published", "status", "enabled", "aktiv", "مفعل"] },
  { key: "rating", type: "number", synonyms: ["rating", "stars", "bewertung", "التقييم"] },
  { key: "reviews_count", type: "number", synonyms: ["reviews", "reviews count", "review count"] },
  { key: "reward_points", type: "number", synonyms: ["reward points", "points", "punkte"] },
];
const FIELD_KEYS = new Set(FIELDS.map((f) => f.key));

const norm = (s) => String(s || "").toLowerCase().replace(/[_\-.:]+/g, " ").replace(/\s+/g, " ").trim();

function suggestMapping(columns) {
  const mapping = {};
  const used = new Set();
  for (const column of columns) {
    if (column === PICTURES_COLUMN) { mapping[column] = "images"; continue; }
    const name = norm(column);
    const field = FIELDS.find((f) => !used.has(f.key) && (f.synonyms.includes(name) || norm(f.key) === name));
    if (field) {
      mapping[column] = field.key;
      used.add(field.key);
    } else mapping[column] = "";
  }
  // If the pictures column took "images" but nothing is the main image, use it for both
  return mapping;
}

async function parse(req, res) {
  const body = req.body;
  if (!Buffer.isBuffer(body) || !body.length) throw httpError(400, "No file was received");
  const filename = String(req.query.filename || "").slice(0, 200);
  const sheet = req.query.sheet ? String(req.query.sheet).slice(0, 100) : undefined;
  const type = String(req.get("content-type") || "").split(";")[0].trim().toLowerCase();

  const result = await parseFile(body, { type, filename, sheet });
  const warnings = [];
  if (result.truncated) warnings.push(`Only the first ${result.rows.length} rows were read.`);
  if (!result.rows.length) {
    throw httpError(422, result.format === "pdf"
      ? "No product table was found in this PDF. It needs a header row (Name, Price, ...) and one product per line, or blocks of \"Name: ...\" lines."
      : "No products were found. The first row must hold the column names (Name, Price, ...) and each following row one product.");
  }

  // Save pictures found inside the file as product photos
  const columns = [...result.columns];
  const imageRows = Object.entries(result.images || {});
  if (imageRows.length) {
    let saved = 0;
    for (const [index, list] of imageRows) {
      const paths = [];
      for (const img of list.slice(0, 12)) {
        const ext = String(img.ext || "png").toLowerCase().replace("jpeg", "jpg");
        if (!["jpg", "png", "gif", "webp"].includes(ext)) continue;
        try {
          const stored = await saveMedia(Buffer.from(img.buffer), { ext, kind: "image", type: `image/${ext === "jpg" ? "jpeg" : ext}` });
          paths.push(stored.path);
          saved += 1;
        } catch (err) {
          warnings.push(`A picture in row ${Number(index) + 2} could not be saved: ${err.message}`);
        }
      }
      if (paths.length && result.rows[index]) result.rows[index][PICTURES_COLUMN] = paths.join("\n");
    }
    if (saved) {
      columns.push(PICTURES_COLUMN);
      for (const row of result.rows) if (!(PICTURES_COLUMN in row)) row[PICTURES_COLUMN] = "";
    }
  }

  res.json({
    format: result.format,
    sheets: result.sheets || [],
    sheet: result.sheet || null,
    columns,
    rows: result.rows,
    mapping: suggestMapping(columns),
    fields: FIELDS.map(({ key, type, required }) => ({ key, type, required: Boolean(required) })),
    warnings,
  });
}

// ---------- value conversion ----------

// "€ 1.299,90" -> 1299.9 ; "12,99" -> 12.99 ; "1,299.90" -> 1299.9
function toNumber(value) {
  if (typeof value === "number") return value;
  let s = String(value ?? "").trim();
  if (!s) return undefined;
  s = s.replace(/[^\d,.\-]/g, "");
  if (!s || s === "-") return NaN;
  const lastComma = s.lastIndexOf(",");
  const lastDot = s.lastIndexOf(".");
  if (lastComma > lastDot) {
    // comma is the decimal separator when followed by 1-2 digits, else thousands
    s = /,\d{1,2}$/.test(s) ? s.replace(/\./g, "").replace(",", ".") : s.replace(/,/g, "");
  } else {
    s = s.replace(/,/g, "");
  }
  return Number(s);
}

const TRUE_WORDS = new Set(["1", "true", "yes", "y", "x", "ja", "oui", "si", "sí", "نعم", "active", "visible", "published", "enabled", "on", "aktiv"]);
const FALSE_WORDS = new Set(["0", "false", "no", "n", "nein", "non", "لا", "inactive", "hidden", "draft", "disabled", "off", "inaktiv"]);
function toBoolean(value) {
  if (typeof value === "boolean") return value;
  const s = String(value ?? "").trim().toLowerCase();
  if (!s) return undefined;
  if (TRUE_WORDS.has(s)) return true;
  if (FALSE_WORDS.has(s)) return false;
  return NaN;
}

// "ring.jpg" -> "media/ring.jpg"; URLs and media/ uploads/ paths stay as they are
function toImagePath(value) {
  const s = String(value || "").trim();
  if (!s) return "";
  if (/^(https?:\/\/|\/?(media|uploads)\/)/i.test(s)) return s.replace(/^\/(?=(media|uploads)\/)/i, "");
  if (/^[\w\-. ]+\.(jpe?g|png|webp|gif|avif|mp4|webm|mov)$/i.test(s)) return `media/${s.replace(/\s+/g, "-")}`;
  return s;
}
function toImageList(value) {
  return String(value || "")
    .split(/\n|;|\||,\s*(?=(?:https?:\/\/|media\/|uploads\/))|\s+(?=https?:\/\/)/)
    .map(toImagePath)
    .filter(Boolean);
}

// ---------- categories ----------

async function categoryResolver({ createCategories }) {
  const cats = await Category.find({}, { id: 1, slug: 1, name: 1 }).lean();
  const bySlug = new Map(cats.map((c) => [c.slug, c.slug]));
  const byName = new Map();
  for (const c of cats) {
    const names = typeof c.name === "string" ? [c.name] : Object.values(c.name || {});
    for (const n of names) if (typeof n === "string" && n.trim()) byName.set(n.trim().toLowerCase(), c.slug);
  }
  let nextId = (cats.reduce((max, c) => Math.max(max, Number(c.id) || 0), 0)) + 1;
  return async (raw) => {
    // "Jewelry > Rings" -> the last part
    const name = String(raw || "").split(/>|\/|»/).map((p) => p.trim()).filter(Boolean).pop();
    if (!name) return null;
    const lower = name.toLowerCase();
    if (bySlug.has(lower)) return bySlug.get(lower);
    if (byName.has(lower)) return byName.get(lower);
    const slug = v.slugify(name);
    if (slug && bySlug.has(slug)) return slug;
    if (!createCategories) throw httpError(400, `Unknown category "${name}"`);
    if (!slug) throw httpError(400, `Invalid category "${name}"`);
    await Category.create({ id: nextId, slug, name: { en: name }, parent_id: null, isActive: true });
    nextId += 1;
    bySlug.set(slug, slug);
    byName.set(lower, slug);
    return slug;
  };
}

// One mapped row -> body for cleanProductInput
async function rowToBody(row, resolveCategory) {
  const body = {};
  const set = (path, value) => {
    const [head, tail] = path.split(".");
    if (tail) (body[head] ||= {})[tail] = value;
    else body[head] = value;
  };
  for (const [key, raw] of Object.entries(row || {})) {
    if (!FIELD_KEYS.has(key)) continue;
    const field = FIELDS.find((f) => f.key === key);
    const text = typeof raw === "string" ? raw.trim() : raw;
    if (text === "" || text === null || text === undefined) continue; // empty cells change nothing
    if (field.type === "number") {
      const n = toNumber(text);
      if (Number.isNaN(n)) throw httpError(400, `${key}: "${text}" is not a number`);
      set(key, key === "stock" || key === "reviews_count" || key === "reward_points" || key === "discount" ? Math.round(n) : n);
    } else if (field.type === "boolean") {
      const b = toBoolean(text);
      if (Number.isNaN(b)) throw httpError(400, `${key}: "${text}" should be yes or no`);
      set(key, b);
    } else if (field.type === "image") {
      set(key, toImagePath(String(text).split(/\n|;|\|/)[0]));
    } else if (field.type === "images") {
      set(key, toImageList(text));
    } else if (key === "category") {
      set(key, await resolveCategory(text));
    } else if (key === "slug") {
      set(key, v.slugify(String(text)));
    } else {
      set(key, String(text));
    }
  }
  // A pictures list without a main image: the first picture becomes the main image
  if (!body.image && Array.isArray(body.images) && body.images.length) {
    body.image = body.images[0];
    body.images = body.images.slice(1);
  }
  return body;
}

async function findExisting(body, matchBy) {
  if (matchBy === "slug" && body.slug) return Product.findOne({ slug: body.slug });
  if (matchBy === "name" && body.name?.en) {
    return Product.findOne({ "name.en": new RegExp(`^${v.escapeRegex(body.name.en.trim())}$`, "i") });
  }
  if (matchBy === "sku" && body.sku) return Product.findOne({ sku: body.sku });
  return null;
}

async function commit(req, res) {
  const body = req.body;
  if (!v.isPlainObject(body)) throw httpError(400, "Request body must be a JSON object");
  if (!Array.isArray(body.rows) || !body.rows.length) throw httpError(400, "rows must be a non-empty list");
  if (body.rows.length > MAX_COMMIT_ROWS) throw httpError(400, `Send at most ${MAX_COMMIT_ROWS} rows at a time`);
  const o = v.isPlainObject(body.options) ? body.options : {};
  const options = {
    mode: v.oneOf(o.mode ?? "upsert", "mode", ["create", "upsert", "update", "delete"]),
    matchBy: v.oneOf(o.matchBy ?? "sku", "matchBy", ["sku", "slug", "name"]),
    createCategories: o.createCategories === true,
    hidden: o.hidden === true,
    defaultCategory: o.defaultCategory ? v.slug(o.defaultCategory, "defaultCategory") : "",
    firstRow: Number.isInteger(o.firstRow) ? o.firstRow : 0, // row numbers in messages continue across batches
  };
  if (options.defaultCategory && !(await Category.exists({ slug: options.defaultCategory }))) {
    throw httpError(400, `Unknown category: ${options.defaultCategory}`);
  }

  const resolveCategory = await categoryResolver(options);
  const last = await Product.findOne().sort({ id: -1 }).select("id").lean();
  let nextId = (last?.id ?? 0) + 1;
  const summary = { created: 0, updated: 0, deleted: 0, skipped: 0, failed: [], results: [] };

  for (let i = 0; i < body.rows.length; i += 1) {
    const rowNumber = options.firstRow + i + 1;
    try {
      const input = await rowToBody(body.rows[i], resolveCategory);
      if (!input.category && options.defaultCategory) input.category = options.defaultCategory;
      const existing = await findExisting(input, options.matchBy);

      // Delete mode: the file lists products to remove (only the match column matters)
      if (options.mode === "delete") {
        if (!existing) {
          summary.skipped += 1;
          summary.results.push({ row: rowNumber, status: "skipped", message: "no matching product" });
          continue;
        }
        await Product.deleteOne({ _id: existing._id });
        summary.deleted += 1;
        summary.results.push({ row: rowNumber, status: "deleted", id: existing.id });
        events.emit("product:deleted", { product: existing.toJSON() });
        continue;
      }

      if (existing) {
        if (options.mode === "create") {
          summary.skipped += 1;
          summary.results.push({ row: rowNumber, status: "skipped", id: existing.id, message: "already exists" });
          continue;
        }
        const data = await cleanProductInput(input, { partial: true });
        await events.runHooks("product:beforeSave", { data, existing: existing.toObject(), source: "import" });
        for (const [key, value] of Object.entries(data)) {
          if (key === "name" || key === "description") existing[key] = { ...(existing.toObject()[key] || {}), ...value };
          else if (key === "seo") continue;
          else existing[key] = value;
        }
        if (data.category && Array.isArray(existing.tags) && existing.tags.some(isCategoryTag)) {
          existing.tags = existing.tags.filter((tag) => !isCategoryTag(tag));
          existing.markModified("tags");
        }
        existing.markModified("name");
        existing.markModified("description");
        await existing.save();
        summary.updated += 1;
        summary.results.push({ row: rowNumber, status: "updated", id: existing.id });
        events.emit("product:updated", { product: existing.toJSON(), source: "import" });
        continue;
      }

      if (options.mode === "update") {
        summary.skipped += 1;
        summary.results.push({ row: rowNumber, status: "skipped", message: "no matching product" });
        continue;
      }
      const data = await cleanProductInput(input, { partial: false });
      await events.runHooks("product:beforeSave", { data, existing: null, source: "import" });
      data.id = nextId;
      if (!data.slug) data.slug = await uniqueSlug(v.slugify(data.name.en), data.id);
      else data.slug = await uniqueSlug(data.slug, data.id);
      if (!data.sku) delete data.sku;
      else if (await Product.exists({ sku: data.sku })) throw httpError(409, `SKU ${data.sku} is already used`);
      if (data.category === null) delete data.category;
      if (options.hidden && data.is_active === undefined) data.is_active = false;
      if (data.discount === undefined && data.old_price && Number(data.old_price) > Number(data.price)) {
        data.discount = Math.round((1 - Number(data.price) / Number(data.old_price)) * 100);
      }
      const product = await Product.create(data);
      nextId += 1;
      summary.created += 1;
      summary.results.push({ row: rowNumber, status: "created", id: product.id });
      events.emit("product:created", { product: product.toJSON(), source: "import" });
    } catch (err) {
      const message = err.status && err.status < 500 ? err.message : err.code === 11000 ? "duplicate SKU or slug" : "could not be saved";
      if (!(err.status && err.status < 500) && err.code !== 11000) console.error("Import row failed:", err);
      summary.failed.push({ row: rowNumber, message });
      summary.results.push({ row: rowNumber, status: "failed", message });
    }
  }
  events.emit("import:finished", { created: summary.created, updated: summary.updated, deleted: summary.deleted, failed: summary.failed.length });
  res.json(summary);
}

// An example spreadsheet with every column (and one sample row)
async function template(req, res) {
  const ExcelJS = require("exceljs");
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet("Products");
  const columns = [
    ["Name", "Gold heart necklace"], ["Name DE", "Goldene Herzkette"], ["Name AR", "قلادة قلب ذهبية"],
    ["Description", "Elegant necklace for everyday wear.\nMaterial: Stainless steel\nLength: 45 cm"],
    ["Price", 12.99], ["Old price", 19.99], ["SKU", "NECK-001"], ["Brand", "trend gr"], ["Stock", 25],
    ["Category", "jewelry"], ["Image", "https://example.com/photos/necklace.jpg"],
    ["Images", "https://example.com/photos/necklace-2.jpg\nhttps://example.com/photos/necklace-3.jpg"],
    ["Featured", "no"], ["Active", "yes"],
  ];
  ws.columns = columns.map(([header]) => ({ header, key: header, width: Math.max(14, header.length + 4) }));
  ws.addRow(Object.fromEntries(columns));
  ws.getRow(1).font = { bold: true };
  ws.getRow(2).alignment = { wrapText: true, vertical: "top" };
  ws.getColumn("Description").width = 40;
  ws.getColumn("Image").width = 40;
  ws.getColumn("Images").width = 40;
  const buffer = await wb.xlsx.writeBuffer();
  res.set("Content-Type", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
  res.set("Content-Disposition", 'attachment; filename="trendjr-products-template.xlsx"');
  res.send(Buffer.from(buffer));
}

module.exports = { parse, commit, template, FIELDS, toNumber, toBoolean, toImageList, categoryResolver };
