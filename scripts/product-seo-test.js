// Offline tests for the product SEO texts and bulk-fill planning
// (utils/productSeo.js): templates per language, length limits, missing-only generation.
// No database, no network:   npm run test:product-seo   (node --test scripts/product-seo-test.js)
const test = require("node:test");
const assert = require("node:assert/strict");
const { seoTitleFor, seoDescriptionFor, generateMissingSeo, planLocalize, TITLE_MAX, DESCRIPTION_MAX } = require("../utils/productSeo");

const lamp = {
  brand: "Lumi",
  price: "24.90",
  name: { en: "Moon Lamp", de: "Mondlampe", fr: "Lampe Lune" },
  description: {
    en: "A soft-glowing lamp for the bedroom. Three brightness levels and a warm timer.",
    de: "Eine sanft leuchtende Lampe für das Schlafzimmer. Drei Helligkeitsstufen.",
  },
  seo: { title: {}, description: {} },
};

test("seoTitleFor: name with brand, without brand repeats nothing, missing name is null", () => {
  assert.equal(seoTitleFor(lamp, "en"), "Moon Lamp – Lumi");
  assert.equal(seoTitleFor(lamp, "de"), "Mondlampe – Lumi");
  assert.equal(seoTitleFor({ name: { en: "Lumi Moon Lamp" }, brand: "Lumi" }, "en"), "Lumi Moon Lamp");
  assert.equal(seoTitleFor({ name: { en: "Moon Lamp" } }, "en"), "Moon Lamp");
  assert.equal(seoTitleFor(lamp, "es"), null);
  const long = seoTitleFor({ name: { en: "A".repeat(40) + " " + "word ".repeat(12) }, brand: "Brand" }, "en");
  assert.ok(long.length <= TITLE_MAX);
  assert.ok(!/[\s–—:·-]$/.test(long));
});

test("seoDescriptionFor: from the description, else a buying sentence with the price", () => {
  assert.equal(
    seoDescriptionFor(lamp, "en"),
    "Moon Lamp by Lumi: A soft-glowing lamp for the bedroom. Three brightness levels and a warm timer.",
  );
  assert.ok(seoDescriptionFor(lamp, "de").startsWith("Mondlampe von Lumi:"));
  assert.ok(seoDescriptionFor(lamp, "fr").startsWith("Achetez Lampe Lune de Lumi en ligne")); // no French description: buying sentence
  assert.equal(seoDescriptionFor(lamp, "es"), null); // no Spanish name
  const noDesc = seoDescriptionFor({ name: { en: "Moon Lamp" }, brand: "Lumi", price: "24.90" }, "en");
  assert.match(noDesc, /^Buy Moon Lamp by Lumi online for 24,90\s€\.$/);
  const long = seoDescriptionFor({ name: { en: "Lamp" }, description: { en: "word ".repeat(60) } }, "en");
  assert.ok(long.length <= DESCRIPTION_MAX);
});

test("generateMissingSeo: fills only empty texts, only where a name exists", () => {
  const product = { ...lamp, seo: { title: { en: "Custom title" }, description: {} } };
  const out = generateMissingSeo(product, ["en", "de", "ar", "fr", "es"]);
  assert.equal(out["seo.title.en"], undefined); // existing stays
  assert.equal(out["seo.title.de"], "Mondlampe – Lumi");
  assert.equal(out["seo.title.fr"], "Lampe Lune – Lumi");
  assert.equal(out["seo.title.ar"], undefined); // no Arabic name
  assert.ok(out["seo.description.en"].startsWith("Moon Lamp by Lumi:"));
  assert.ok(out["seo.description.de"].startsWith("Mondlampe von Lumi:"));
  assert.equal(out["seo.description.ar"], undefined);
});

test("planLocalize (translate): missing languages become jobs from the source text", () => {
  const product = {
    name: { en: "Moon Lamp", de: "Mondlampe" },
    description: { en: "Soft light." },
    seo: { title: { en: "Moon Lamp SEO" }, description: {} },
  };
  const { generated, jobs } = planLocalize(product, ["en", "de", "fr"], { seo: false });
  assert.deepEqual(generated, {});
  const at = (path) => jobs.find((j) => j.path === path);
  assert.equal(at("name.de"), undefined); // already there
  assert.deepEqual(at("name.fr"), { path: "name.fr", lang: "fr", from: "en", text: "Moon Lamp" });
  assert.equal(at("description.de").text, "Soft light.");
  assert.equal(at("seo.title.de").text, "Moon Lamp SEO");
  assert.equal(at("seo.description.en"), undefined); // no English SEO description to translate from
});

test("planLocalize (seo): generated texts count as filled, the rest becomes jobs", () => {
  const { generated, jobs } = planLocalize(lamp, ["en", "de", "fr", "ar"], { seo: true });
  assert.equal(generated["seo.title.de"], "Mondlampe – Lumi");
  assert.equal(generated["seo.title.ar"], undefined);
  // Arabic has no name: its SEO texts are jobs from the (generated) English ones
  assert.equal(jobs.find((j) => j.path === "seo.title.ar").from, "en");
  assert.equal(jobs.find((j) => j.path === "seo.title.ar").text, generated["seo.title.en"]);
  // Spanish/French name and description gaps are not this action's job
  assert.ok(jobs.every((j) => j.path.startsWith("seo.")));
});

test("planLocalize: without English, the first language with text is the source", () => {
  const product = { name: { de: "Mondlampe" }, description: {}, seo: { title: {}, description: {} } };
  const { jobs } = planLocalize(product, ["en", "de", "fr"], { seo: false });
  assert.equal(jobs.find((j) => j.path === "name.en").from, "de");
  assert.equal(jobs.find((j) => j.path === "name.fr").from, "de");
});
