const mongoose = require("mongoose");

// One text per store language. Other keys already in the database (e.g. he, tr
// from the import) are left untouched.
const localizedText = {
  de: String,
  en: String,
  ar: String,
  fr: String,
  es: String,
};

const localizedWithMax = (maxlength) =>
  Object.fromEntries(
    Object.keys(localizedText).map((lang) => [lang, { type: String, maxlength, trim: true }])
  );

// Keywords per store language for what the main photo shows ("magnet", "wood", "led"),
// lowercase, written by scripts/generate-image-tags.js. The store search matches them
// with the name and description. Unset on products that have not been tagged.
const localizedTags = Object.fromEntries(
  Object.keys(localizedText).map((lang) => [lang, { type: [{ type: String, lowercase: true, trim: true }], default: undefined }])
);

const productSchema = new mongoose.Schema(
  {
    // Public numeric id used by the frontend (/api/products/:id)
    id: { type: Number, required: true, unique: true, index: true },

    slug: { type: String, required: true, unique: true, trim: true },

    sku: { type: String, unique: true, sparse: true, trim: true },

    brand: String,

    name: localizedText,

    description: localizedText,

    // Optional search-engine texts per language (the name / description are used when empty)
    // Enforces seo.description <= 300 characters across DE, EN, AR, FR, ES
    seo: {
      title: localizedWithMax(120),
      description: localizedWithMax(300),
    },

    // Stored as strings to match the imported data (e.g. "4.99")
    price: { type: String, required: true },

    old_price: { type: String, default: null },

    discount: Number,

    rating: String,

    reviews_count: { type: Number, default: 0 },

    stock: { type: Number, default: 0, min: 0 },

    // true: orders are limited by `stock` and reduce it; false: sold without a
    // stock limit. Unset: tracked only when stock > 0 (see utils/inventory.js).
    track_inventory: { type: Boolean },

    // Units sold in orders that were not cancelled (kept up to date by the order code)
    sold_count: { type: Number, default: 0, min: 0 },

    image: String,

    // Extra gallery photos shown after `image` on the product page (same path
    // formats as `image`). Left unset on products that have only one photo.
    images: { type: [String], default: undefined },

    // { en: ["magnet", "wooden base"], de: ["magnet", "holzsockel"], … } (see localizedTags).
    // Only for search: left out of the store API's product JSON (toJSON below).
    imageTags: localizedTags,

    // Category slug set from the admin dashboard. Imported products are linked
    // through "category-request:<slug>" entries in `tags` instead; the product
    // list filter matches either.
    category: { type: String, index: true },

    // Imported data uses two shapes: an array of strings (with the
    // "category-request:<slug>" entries) or an object with import details
    // ({ source_type, import_batch, stock_status, ... }). Mixed keeps both
    // (a fixed object type silently dropped the arrays on save).
    tags: { type: mongoose.Schema.Types.Mixed },

    featured: { type: Boolean, default: false },

    // Marked by the admin as a best seller: shown with a badge and first under
    // the "best-seller" sort / GET /api/products/best-sellers.
    best_seller: { type: Boolean, default: false },

    flash_sale: { type: Boolean, default: false },

    // In the "1+1 free" (buy one, get one) offer: "1+1" badge on its cards, listed in the home
    // page's 1+1 row and on /shop?offer=1plus1. Only a flag: the checkout does not price the
    // offer yet. Was called `bogo` until 2026-12-17 (scripts/bogo-to-isbogo-2026-12-17.js
    // moves the old values).
    isBogo: { type: Boolean, default: false },

    reward_points: { type: Number, default: 0 },

    is_active: { type: Boolean, default: true },
  },
  {
    // Keep the snake_case field names used by the imported data
    timestamps: { createdAt: "created_at", updatedAt: "updated_at" },
  }
);

// The image keywords are only for search, so product JSON leaves them out (the admin
// API adds them back in toAdminJSON).
productSchema.set("toJSON", {
  transform(doc, ret) {
    delete ret.imageTags;
    return ret;
  },
});

module.exports = mongoose.model("Product", productSchema);
