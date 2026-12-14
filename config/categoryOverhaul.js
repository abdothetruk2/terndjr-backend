// Categories Overhaul configuration (Frontend + Node.js API / DB migration):
// - Delete: "ملابس حريمي" (women-s-clothing)
// - Rename "أحذية أطفال" -> "ألعاب أطفال" (kids-shoes)
// - Rename "تكنولوجيا وتقنية" -> "إلكترونيات" (electronics-technology)
// - Rename "جمال وعناية" -> "مستلزمات العناية بالبشرة" (beauty-fragrance)
// - Add / ensure category: "ساعات ونظارات AI" (ai-watches-glasses / watches-glasses)

const DELETED_SLUGS = new Set(["women-s-clothing", "womens-clothing"]);
const DELETED_AR_NAMES = new Set(["ملابس حريمي"]);

const RENAMES_BY_SLUG = {
  "kids-shoes": {
    name: {
      ar: "ألعاب أطفال",
      en: "Kids' Toys",
      de: "Kinderspielzeug",
      fr: "Jouets pour enfants",
      es: "Juguetes infantiles",
    },
    subtitleAr: "ألعاب تعليمية وممتعة للأطفال",
  },
  "electronics-technology": {
    name: {
      ar: "إلكترونيات",
      en: "Electronics",
      de: "Elektronik",
      fr: "Électronique",
      es: "Electrónica",
    },
  },
  "beauty-fragrance": {
    name: {
      ar: "مستلزمات العناية بالبشرة",
      en: "Skincare Essentials",
      de: "Hautpflege",
      fr: "Soins de la peau",
      es: "Cuidado de la piel",
    },
  },
  "watches-glasses": {
    name: {
      ar: "ساعات ونظارات AI",
      en: "AI Watches & Glasses",
      de: "KI-Uhren & Brillen",
      fr: "Montres & Lunettes IA",
      es: "Relojes y Gafas IA",
    },
  },
  "ai-watches-glasses": {
    name: {
      ar: "ساعات ونظارات AI",
      en: "AI Watches & Glasses",
      de: "KI-Uhren & Brillen",
      fr: "Montres & Lunettes IA",
      es: "Relojes y Gafas IA",
    },
  },
};

const RENAMES_BY_AR = {
  "أحذية أطفال": RENAMES_BY_SLUG["kids-shoes"].name,
  "تكنولوجيا وتقنية": RENAMES_BY_SLUG["electronics-technology"].name,
  "جمال وعناية": RENAMES_BY_SLUG["beauty-fragrance"].name,
  "ساعات ونظارات": RENAMES_BY_SLUG["ai-watches-glasses"].name,
};

const AI_WATCHES_CATEGORY = {
  slug: "ai-watches-glasses",
  name: { ...RENAMES_BY_SLUG["ai-watches-glasses"].name },
  sort_order: 55,
  isActive: true,
  is_active: true,
  parent_id: null,
  image: "",
};

function isDeletedCategory(cat) {
  if (!cat) return true;
  const slug = String(cat.slug || "").trim().toLowerCase();
  const ar = typeof cat.name === "object" ? String(cat.name?.ar || "").trim() : "";
  return DELETED_SLUGS.has(slug) || DELETED_AR_NAMES.has(ar);
}

function normalizeCategoryRecord(cat) {
  const plain = typeof cat?.toJSON === "function" ? cat.toJSON() : { ...cat };
  const slug = String(plain.slug || "").trim().toLowerCase();
  const ar = typeof plain.name === "object" ? String(plain.name?.ar || "").trim() : "";
  const rule = RENAMES_BY_SLUG[slug] || (RENAMES_BY_AR[ar] ? { name: RENAMES_BY_AR[ar] } : null);
  if (!rule) return plain;

  const baseName = plain.name && typeof plain.name === "object" ? plain.name : { en: String(plain.name || "") };
  const next = {
    ...plain,
    name: { ...baseName, ...rule.name },
  };
  if (rule.subtitleAr && next.subtitle && typeof next.subtitle === "object") {
    next.subtitle = { ...next.subtitle, ar: rule.subtitleAr };
  }
  return next;
}

function normalizePublicCategories(list = [], { includeCounts = false } = {}) {
  const normalized = [];
  let hasAiWatches = false;
  let maxId = 0;

  for (const raw of list) {
    if (isDeletedCategory(raw)) continue;
    const item = normalizeCategoryRecord(raw);
    if (Number.isFinite(Number(item.id))) maxId = Math.max(maxId, Number(item.id));
    if (
      item.slug === "ai-watches-glasses" ||
      item.slug === "watches-glasses" ||
      item.name?.ar === "ساعات ونظارات AI"
    ) {
      hasAiWatches = true;
    }
    normalized.push(item);
  }

  if (!hasAiWatches) {
    normalized.push({
      ...AI_WATCHES_CATEGORY,
      id: maxId + 1,
      ...(includeCounts ? { productCount: 0 } : {}),
    });
  }

  return normalized;
}

module.exports = {
  DELETED_SLUGS,
  DELETED_AR_NAMES,
  RENAMES_BY_SLUG,
  AI_WATCHES_CATEGORY,
  isDeletedCategory,
  normalizeCategoryRecord,
  normalizePublicCategories,
};
