import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowDown, ArrowUp, Code2, ExternalLink, Image as ImageIcon, Laptop, Loader2, Monitor, Palette, Plus,
  RotateCcw, RotateCw, Save, Smartphone, Tablet, Trash2, Type, Undo2, LayoutTemplate, ShoppingBag, PanelBottom,
  Store, SlidersHorizontal, Languages,
} from "lucide-react";
import TextsEditor from "../../src/components/admin/TextsEditor";
import GiftOptionEditor from "../../src/components/admin/GiftOptionEditor";
import { HERO_TEXT_KEYS } from "../../src/components/HeroBanner";
import { useAiStatus } from "../../src/components/admin/TranslationEditor";
import i18n from "../../src/i18n/index";
import { ColorField, RangeField, Segmented, SettingsGroup } from "../../src/components/admin/SettingsForm";
import { EDITABLE_SECTIONS, FORM, SCHEMA } from "../../src/settings/schema";
import api, { getErrorMessage } from "../../src/services/api";
import { PageHeader, Panel, Toggle, Field, ErrorState } from "../../src/components/admin/AdminUI";
import ImageField from "../../src/components/admin/ImageField";
import { useToast } from "../../src/context/ToastContext";
import { useConfirm } from "../../src/components/admin/ConfirmDialog";
import useLanguage from "../../src/i18n/useLanguage";
import { LANGUAGES } from "../../src/i18n/languages";
import { DEFAULT_SETTINGS, FONT_CHOICES, mergeSettings } from "../../src/settings/theme";
import { getImageUrl } from "../../src/utils/product";
import { PREVIEW_READY, postPreviewSettings, useSiteSettings } from "../../src/settings/SiteSettingsContext";

const SECTIONS = EDITABLE_SECTIONS;
const ICONS = {
  theme: Palette, branding: Type, banner: ImageIcon, layout: LayoutTemplate, products: ShoppingBag,
  footer: PanelBottom, info: Store, advanced: SlidersHorizontal, customCode: Code2, texts: Languages,
};
const TABS = FORM.map((tab) => ({ ...tab, icon: ICONS[tab.key] || Palette }));
// Which saved sections a tab changes (for "Reset to default")
const sectionsOfTab = (tab) => [...new Set([...(tab.custom ? [tab.key] : []), ...(tab.groups || []).map((g) => g.section)])];
const DEVICES = [
  { key: "desktop", icon: Monitor, width: 1280 },
  { key: "laptop", icon: Laptop, width: 1024 },
  { key: "tablet", icon: Tablet, width: 768 },
  { key: "phone", icon: Smartphone, width: 390 },
];
const PAGES = ["/", "/shop", "/offers", "/cart", "/about", "/faq", "/contact", "/login", "/register"];
const PRESETS = [
  { name: "trend gr", primary: "#4e0d6c", secondary: "#111a2e", accent: "#8ac926", background: "#f6f7fb" },
  { name: "Ocean", primary: "#0e6ba8", secondary: "#0a2540", accent: "#22d3ee", background: "#f3f8fc" },
  { name: "Forest", primary: "#1f7a4d", secondary: "#12261b", accent: "#f4b400", background: "#f4f8f5" },
  { name: "Sunset", primary: "#e4572e", secondary: "#2b1d16", accent: "#ffc145", background: "#fff8f3" },
  { name: "Rose", primary: "#c2185b", secondary: "#2a1220", accent: "#ff8fab", background: "#fff5f8" },
  { name: "Midnight", primary: "#3b3dbf", secondary: "#0f1023", accent: "#a3e635", background: "#f4f5fb" },
  { name: "Gold", primary: "#9a6b00", secondary: "#1f1a10", accent: "#2e7d32", background: "#fbf8f1" },
];

const pick = (settings) => Object.fromEntries(SECTIONS.map((s) => [s, settings[s]]));
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

export default function AdminAppearancePage() {
  const { t } = useLanguage("admin");
  const toast = useToast();
  const confirm = useConfirm();
  const site = useSiteSettings();
  const [saved, setSaved] = useState(null);
  const [draft, setDraft] = useState(null);
  const [defaults, setDefaults] = useState(pick(DEFAULT_SETTINGS));
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  // ?tab=info opens a tab directly (links from the legal pages and Sign-in & services)
  const [tab, setTab] = useState(() => {
    const wanted = new URLSearchParams(window.location.search).get("tab");
    return TABS.some((x) => x.key === wanted) ? wanted : "theme";
  });
  const [lang, setLang] = useState("en"); // language of the texts being edited

  const load = useCallback(async () => {
    setError("");
    try {
      const res = await api.get("/api/admin/settings");
      const merged = pick(mergeSettings(res.data));
      setSaved(merged);
      setDraft(merged);
      if (res.data.defaults) setDefaults(pick(mergeSettings(res.data.defaults)));
    } catch (err) {
      setError(getErrorMessage(err));
    }
  }, []);
  useEffect(() => { load(); }, [load]);

  const dirty = saved && draft && !same(saved, draft);
  useEffect(() => {
    if (!dirty) return undefined;
    const warn = (e) => { e.preventDefault(); e.returnValue = ""; };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [dirty]);

  const update = (section, patch) => setDraft((d) => ({ ...d, [section]: { ...d[section], ...patch } }));

  async function save() {
    setSaving(true);
    try {
      const res = await api.put("/api/admin/settings", draft);
      const merged = pick(mergeSettings(res.data));
      setSaved(merged);
      setDraft(merged);
      await site.refresh(); // this window too
      toast.success(t("appearance.saved"));
    } catch (err) {
      toast.error(getErrorMessage(err));
    } finally {
      setSaving(false);
    }
  }

  async function resetSection() {
    const ok = await confirm({ title: t("appearance.resetTitle"), message: t("appearance.resetText", { section: t(`appearance.tabs.${tab}`) }), confirmLabel: t("appearance.reset"), tone: "danger" });
    if (ok) {
      const current = TABS.find((x) => x.key === tab);
      setDraft((d) => ({ ...d, ...Object.fromEntries(sectionsOfTab(current).map((section) => [section, defaults[section]])) }));
    }
  }

  if (error && !draft) return <div className="card"><ErrorState message={error} onRetry={load} /></div>;
  if (!draft) {
    return <div className="grid min-h-[50vh] place-items-center"><Loader2 className="h-8 w-8 animate-spin text-primary-500" aria-label={t("appearance.loading")} /></div>;
  }

  return (
    <div>
      <PageHeader
        title={t("layout.nav.appearance")}
        description={t("appearance.intro")}
        actions={(
          <div className="flex flex-wrap items-center gap-2">
            {dirty && <span className="rounded-full bg-amber-100 px-2.5 py-1 text-xs font-bold text-amber-800">{t("appearance.unsaved")}</span>}
            <button type="button" onClick={() => setDraft(saved)} disabled={!dirty || saving} className="btn-outline btn-sm">
              <Undo2 className="h-4 w-4" aria-hidden="true" /> {t("appearance.discard")}
            </button>
            <button type="button" onClick={save} disabled={!dirty || saving} className="btn-primary btn-sm">
              {saving ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> : <Save className="h-4 w-4" aria-hidden="true" />}
              {saving ? t("appearance.saving") : t("appearance.save")}
            </button>
          </div>
        )}
      />

      <div className="grid items-start gap-6 xl:grid-cols-[minmax(0,26rem)_minmax(0,1fr)]">
        <div className="space-y-4">
          <div role="tablist" aria-label={t("layout.nav.appearance")} className="grid grid-cols-3 gap-1 rounded-2xl border border-slate-200 bg-white p-1 sm:grid-cols-5 xl:grid-cols-3 2xl:grid-cols-5">
            {TABS.map(({ key, icon: Icon }) => (
              <button
                key={key}
                type="button"
                role="tab"
                aria-selected={tab === key}
                onClick={() => setTab(key)}
                className={`flex flex-col items-center gap-1 rounded-xl px-2 py-2 text-[11px] font-bold transition-colors ${tab === key ? "bg-primary-50 text-primary-700" : "text-slate-500 hover:bg-slate-50"}`}
              >
                <Icon className="h-4 w-4" aria-hidden="true" />
                {t(`appearance.tabs.${key}`)}
              </button>
            ))}
          </div>

          <div role="tabpanel" className="space-y-4">
            {tab === "theme" && <ThemeEditor value={draft.theme} onChange={(patch) => update("theme", patch)} />}
            {tab === "branding" && <BrandingEditor value={draft.branding} onChange={(patch) => update("branding", patch)} />}
            {tab === "banner" && <BannerEditor value={draft.banner} onChange={(patch) => update("banner", patch)} textsValue={draft.texts} onTextsChange={(patch) => update("texts", patch)} />}
            {tab === "customCode" && <CodeEditor value={draft.customCode} onChange={(patch) => update("customCode", patch)} />}
            {tab === "texts" && <TextsEditor value={draft.texts} onChange={(patch) => update("texts", patch)} lang={lang} onLangChange={setLang} />}
            {(() => {
              const current = TABS.find((x) => x.key === tab);
              const groups = current?.groups || [];
              if (!groups.length) return null;
              const hasText = groups.some((g) => g.fields.some((name) => ["localized", "links"].includes(SCHEMA[g.section][name].type)));
              return (
                <>
                  {hasText && (
                    <label className="flex items-center justify-between gap-3 rounded-2xl border border-slate-200 bg-white px-4 py-2.5 text-xs font-bold text-slate-600">
                      {t("appearance.textLanguage")}
                      <select value={lang} onChange={(e) => setLang(e.target.value)} className="input h-9 w-auto py-1 text-xs">
                        {LANGUAGES.map((l) => <option key={l.code} value={l.code}>{l.name}</option>)}
                      </select>
                    </label>
                  )}
                  {groups.map((group) => (
                    <SettingsGroup key={group.key} group={group} lang={lang} value={draft[group.section]} onChange={(patch) => update(group.section, patch)} />
                  ))}
                </>
              );
            })()}
            {/* "This is a gift": on/off, hint line, texts per language (saved in product + texts) */}
            {tab === "products" && (
              <GiftOptionEditor product={draft.product} onProduct={(patch) => update("product", patch)} texts={draft.texts} onTexts={(patch) => update("texts", patch)} />
            )}
          </div>

          <button type="button" onClick={resetSection} className="btn-outline btn-sm w-full text-slate-600">
            <RotateCcw className="h-4 w-4" aria-hidden="true" /> {t("appearance.resetSection", { section: t(`appearance.tabs.${tab}`) })}
          </button>
        </div>

        <LivePreview draft={draft} plugins={site.settings.plugins} />
      </div>
    </div>
  );
}

// ---------- live preview ----------

function LivePreview({ draft, plugins }) {
  const { t } = useLanguage("admin");
  const frameRef = useRef(null);
  const boxRef = useRef(null);
  const [device, setDevice] = useState("desktop");
  const [page, setPage] = useState("/");
  const [boxWidth, setBoxWidth] = useState(800);
  const [reloadKey, setReloadKey] = useState(0);
  const width = DEVICES.find((d) => d.key === device).width;
  const scale = Math.min(1, boxWidth / width);
  const height = 760;
  const message = useMemo(() => ({ ...draft, plugins }), [draft, plugins]);

  useEffect(() => {
    const box = boxRef.current;
    if (!box || typeof ResizeObserver === "undefined") return undefined;
    const observer = new ResizeObserver(([entry]) => setBoxWidth(entry.contentRect.width));
    observer.observe(box);
    return () => observer.disconnect();
  }, []);

  // Send every change to the preview (it also asks when it (re)loads)
  useEffect(() => {
    const timer = setTimeout(() => postPreviewSettings(frameRef.current, message), 120);
    return () => clearTimeout(timer);
  }, [message]);
  useEffect(() => {
    function onMessage(event) {
      if (event.origin === window.location.origin && event.data?.type === PREVIEW_READY) postPreviewSettings(frameRef.current, message);
    }
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, [message]);

  const src = `${page}${page.includes("?") ? "&" : "?"}preview=1`;

  return (
    <Panel
      className="xl:sticky xl:top-20"
      title={t("appearance.preview")}
      description={t("appearance.previewText")}
      actions={(
        <div className="flex flex-wrap items-center gap-2">
          <select value={page} onChange={(e) => setPage(e.target.value)} className="input h-9 w-auto py-1 text-xs" aria-label={t("appearance.previewPage")}>
            {PAGES.map((p) => <option key={p} value={p}>{t(`appearance.pages.${p === "/" ? "home" : p.slice(1)}`)}</option>)}
          </select>
          <div className="inline-flex rounded-xl border border-slate-200 bg-white p-0.5" role="group" aria-label={t("appearance.device")}>
            {DEVICES.map(({ key, icon: Icon }) => (
              <button
                key={key}
                type="button"
                onClick={() => setDevice(key)}
                aria-pressed={device === key}
                title={t(`appearance.devices.${key}`)}
                className={`grid h-8 w-8 place-items-center rounded-lg ${device === key ? "bg-secondary text-white" : "text-slate-500 hover:bg-slate-100"}`}
              >
                <Icon className="h-4 w-4" aria-hidden="true" />
                <span className="sr-only">{t(`appearance.devices.${key}`)}</span>
              </button>
            ))}
          </div>
          <button type="button" onClick={() => setReloadKey((k) => k + 1)} className="btn-outline h-9 px-2.5" title={t("appearance.reload")}>
            <RotateCw className="h-4 w-4" aria-hidden="true" /><span className="sr-only">{t("appearance.reload")}</span>
          </button>
          <a href={page} target="_blank" rel="noopener noreferrer" className="btn-outline h-9 px-2.5" title={t("appearance.openStore")}>
            <ExternalLink className="h-4 w-4" aria-hidden="true" /><span className="sr-only">{t("appearance.openStore")}</span>
          </a>
        </div>
      )}
      bodyClassName="bg-slate-100 p-3"
    >
      {/* ltr: the scaled frame is anchored top-left, also in right-to-left languages */}
      <div ref={boxRef} dir="ltr" className="w-full overflow-hidden">
        <div className="mx-auto overflow-hidden rounded-xl bg-white shadow-lg ring-1 ring-slate-200" style={{ width: width * scale, height: height * scale }}>
          <iframe
            key={`${src}-${reloadKey}`}
            ref={frameRef}
            src={src}
            title={t("appearance.preview")}
            style={{ width, height, transform: `scale(${scale})`, transformOrigin: "0 0", border: 0 }}
          />
        </div>
      </div>
    </Panel>
  );
}

// ---------- editors ----------




function ThemeEditor({ value, onChange }) {
  const { t } = useLanguage("admin");
  return (
    <div className="space-y-4">
      <Panel title={t("appearance.colors")} bodyClassName="space-y-4 p-5">
        <div>
          <p className="mb-2 text-xs font-bold text-slate-600">{t("appearance.presets")}</p>
          <div className="flex flex-wrap gap-2">
            {PRESETS.map((preset) => {
              const active = preset.primary === value.primary && preset.secondary === value.secondary;
              return (
                <button
                  key={preset.name}
                  type="button"
                  onClick={() => onChange({ primary: preset.primary, secondary: preset.secondary, accent: preset.accent, background: preset.background })}
                  className={`flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs font-bold ${active ? "border-primary-400 bg-primary-50 text-primary-700" : "border-slate-200 bg-white text-slate-600 hover:border-slate-300"}`}
                  aria-pressed={active}
                >
                  <span className="flex -space-x-1" aria-hidden="true">
                    {[preset.primary, preset.secondary, preset.accent].map((c) => <span key={c} className="h-3.5 w-3.5 rounded-full ring-2 ring-white" style={{ background: c }} />)}
                  </span>
                  {preset.name}
                </button>
              );
            })}
          </div>
        </div>
        <div className="grid gap-4 sm:grid-cols-2">
          <ColorField label={t("appearance.primary")} hint={t("appearance.primaryHint")} value={value.primary} onChange={(primary) => onChange({ primary })} />
          <ColorField label={t("appearance.secondary")} hint={t("appearance.secondaryHint")} value={value.secondary} onChange={(secondary) => onChange({ secondary })} />
          <ColorField label={t("appearance.accent")} hint={t("appearance.accentHint")} value={value.accent} onChange={(accent) => onChange({ accent })} />
          <ColorField label={t("appearance.background")} value={value.background} onChange={(background) => onChange({ background })} />
        </div>
      </Panel>

      <Panel title={t("appearance.fonts")} bodyClassName="space-y-4 p-5">
        <Field label={t("appearance.font")} hint={t("appearance.fontHint")}>
          <input list="trendjr-fonts" value={value.font} onChange={(e) => onChange({ font: e.target.value.replace(/[^A-Za-z0-9 ]/g, "") })} className="input" />
        </Field>
        <Field label={t("appearance.headingFont")} hint={t("appearance.headingFontHint")}>
          <input list="trendjr-fonts" value={value.headingFont} onChange={(e) => onChange({ headingFont: e.target.value.replace(/[^A-Za-z0-9 ]/g, "") })} className="input" placeholder={t("appearance.sameAsText")} />
        </Field>
        <datalist id="trendjr-fonts">{FONT_CHOICES.map((f) => <option key={f} value={f} />)}</datalist>
        <p className="rounded-xl bg-slate-50 px-3 py-2 text-sm" style={{ fontFamily: `"${value.headingFont || value.font}", system-ui` }}>
          <span className="font-extrabold">Aa</span> · {t("appearance.fontSample")}
        </p>
        <RangeField label={t("appearance.textSize")} value={value.fontScale} min={80} max={130} unit="%" onChange={(fontScale) => onChange({ fontScale })} />
        <Segmented
          label={t("appearance.roundness")}
          value={value.roundness}
          onChange={(roundness) => onChange({ roundness })}
          options={["sharp", "default", "round"].map((r) => ({ value: r, label: t(`appearance.round.${r}`) }))}
        />
      </Panel>
    </div>
  );
}

function BrandingEditor({ value, onChange }) {
  const { t } = useLanguage("admin");
  return (
    <div className="space-y-4">
      <Panel title={t("appearance.logo")} description={t("appearance.logoText")} bodyClassName="space-y-4 p-5">
        <ImageField label={t("appearance.logoImage")} value={value.logo} onChange={(logo) => onChange({ logo })} />
        <RangeField label={t("appearance.logoHeight")} value={value.logoHeight} min={20} max={120} unit="px" onChange={(logoHeight) => onChange({ logoHeight })} />
        <Toggle checked={value.showName} onChange={(showName) => onChange({ showName })} label={t("appearance.showName")} description={t("appearance.showNameText")} />
        <Field label={t("appearance.siteName")} hint={t("appearance.siteNameHint")}>
          <input value={value.siteName} maxLength={60} onChange={(e) => onChange({ siteName: e.target.value })} className="input" placeholder="trend gr" />
        </Field>
      </Panel>
      <Panel title={t("appearance.favicon")} description={t("appearance.faviconText")} bodyClassName="p-5">
        <ImageField label={t("appearance.faviconImage")} value={value.favicon} onChange={(favicon) => onChange({ favicon })} />
      </Panel>
    </div>
  );
}

const emptySlide = () => ({ image: "", mobileImage: "", alt: {}, title: {}, subtitle: {}, buttonText: {}, buttonLink: "/shop", align: "start", textColor: "light", overlay: 35 });

function BannerEditor({ value, onChange, textsValue, onTextsChange }) {
  const { t } = useLanguage("admin");
  const toast = useToast();
  const ai = useAiStatus();
  const { settings: siteSettings } = useSiteSettings();
  const [lang, setLang] = useState("en");
  const [open, setOpen] = useState(0);
  const [bulkRunning, setBulkRunning] = useState(false);
  const slides = value.slides || [];
  const setSlides = (next) => onChange({ slides: next });
  const updateSlide = (i, patch) => setSlides(slides.map((s, j) => (j === i ? { ...s, ...patch } : s)));
  const move = (i, step) => {
    const next = [...slides];
    const [item] = next.splice(i, 1);
    next.splice(i + step, 0, item);
    setSlides(next);
    setOpen(i + step);
  };

  // Fill empty languages of every slide text (alt, title, subtitle, button) and of the
  // built-in banner texts (hero.*) from English, through the store's translate service
  // (Admin > Sign-in & services). Existing translations are never overwritten, like the
  // product form's auto-translate. The API takes at most 10 fields per call, so jobs are
  // grouped by English text and sent in chunks.
  async function bulkTranslate() {
    const codes = LANGUAGES.map((l) => l.code);
    const targets = (siteSettings.localization?.languages || codes).filter((l) => l !== "en" && codes.includes(l));
    const jobs = [];
    for (const [i, slide] of slides.entries()) {
      for (const field of ["alt", "title", "subtitle", "buttonText"]) {
        const source = (slide[field]?.en || "").trim();
        if (!source) continue;
        for (const lang of targets) if (!(slide[field]?.[lang] || "").trim()) jobs.push({ kind: "slide", index: i, field, lang, text: source });
      }
    }
    for (const key of HERO_TEXT_KEYS) {
      const builtIn = i18n.t(key, { ns: "common", lng: "en" });
      const source = (textsValue?.en?.[key] || "").trim() || (typeof builtIn === "string" ? builtIn.trim() : "");
      if (!source) continue;
      for (const lang of targets) if (!(textsValue?.[lang]?.[key] || "").trim()) jobs.push({ kind: "hero", key, lang, text: source });
    }
    if (!jobs.length) { toast.info(t("appearance.bulkNothing")); return; }
    setBulkRunning(true);
    try {
      const byText = new Map();
      for (const job of jobs) {
        if (!byText.has(job.text)) byText.set(job.text, new Set());
        byText.get(job.text).add(job.lang);
      }
      const texts = [...byText.keys()];
      const done = new Map(); // English text -> { lang: translation }
      for (let at = 0; at < texts.length; at += 10) {
        const chunk = texts.slice(at, at + 10);
        const to = [...new Set(chunk.flatMap((text) => [...byText.get(text)]))];
        const res = await api.post("/api/admin/translate", { from: "en", to, fields: Object.fromEntries(chunk.map((text, i) => [`f${i}`, text])) });
        chunk.forEach((text, i) => {
          const per = {};
          for (const lang of to) { const v = res.data.translations?.[lang]?.[`f${i}`]; if (v) per[lang] = v; }
          done.set(text, per);
        });
      }
      const nextSlides = slides.map((s) => ({ ...s, alt: { ...s.alt }, title: { ...s.title }, subtitle: { ...s.subtitle }, buttonText: { ...s.buttonText } }));
      const nextTexts = Object.fromEntries(Object.entries(textsValue || {}).map(([l, entries]) => [l, { ...entries }]));
      let count = 0;
      for (const job of jobs) {
        const v = done.get(job.text)?.[job.lang];
        if (!v) continue;
        if (job.kind === "slide") nextSlides[job.index][job.field][job.lang] = v;
        else { if (!nextTexts[job.lang]) nextTexts[job.lang] = {}; nextTexts[job.lang][job.key] = v; }
        count += 1;
      }
      if (!count) { toast.info(t("appearance.bulkNothing")); return; }
      setSlides(nextSlides);
      if (jobs.some((j) => j.kind === "hero")) onTextsChange(nextTexts);
      toast.success(t("appearance.bulkDone", { count }));
    } catch (err) {
      toast.error(getErrorMessage(err));
    } finally {
      setBulkRunning(false);
    }
  }

  return (
    <div className="space-y-4">
      <Panel title={t("appearance.bannerStyle")} bodyClassName="space-y-4 p-5">
        <Segmented
          label={t("appearance.bannerMode")}
          value={value.mode}
          onChange={(mode) => onChange({ mode, slides: mode === "custom" && !slides.length ? [emptySlide()] : slides })}
          options={["default", "custom", "hidden"].map((m) => ({ value: m, label: t(`appearance.modes.${m}`) }))}
        />
        {value.mode !== "hidden" && (
          <>
            {/* Size per device: phone, tablet, laptop, computer (heights px, widths %) */}
            <div className="grid gap-4 sm:grid-cols-2">
              <RangeField label={t("appearance.heightMobile")} hint={t("appearance.heightMobileHint")} value={value.heightMobile ?? 340} min={220} max={900} step={10} unit="px" onChange={(heightMobile) => onChange({ heightMobile })} />
              <RangeField label={t("appearance.widthMobile")} value={value.widthMobile ?? 100} min={50} max={100} unit="%" onChange={(widthMobile) => onChange({ widthMobile })} />
              <RangeField label={t("appearance.heightTablet")} value={value.heightTablet ?? 215} min={160} max={900} step={10} unit="px" onChange={(heightTablet) => onChange({ heightTablet })} />
              <RangeField label={t("appearance.widthTablet")} value={value.widthTablet ?? 100} min={50} max={100} unit="%" onChange={(widthTablet) => onChange({ widthTablet })} />
              <RangeField label={t("appearance.heightLaptop")} value={value.heightLaptop ?? 275} min={160} max={900} step={10} unit="px" onChange={(heightLaptop) => onChange({ heightLaptop })} />
              <RangeField label={t("appearance.widthLaptop")} value={value.widthLaptop ?? 100} min={50} max={100} unit="%" onChange={(widthLaptop) => onChange({ widthLaptop })} />
              <RangeField label={t("appearance.heightDesktop")} value={value.heightDesktop ?? 300} min={160} max={900} step={10} unit="px" onChange={(heightDesktop) => onChange({ heightDesktop })} />
              <RangeField label={t("appearance.widthDesktop")} value={value.widthDesktop ?? 100} min={50} max={100} unit="%" onChange={(widthDesktop) => onChange({ widthDesktop })} />
            </div>
            <div>
              <button type="button" onClick={bulkTranslate} disabled={bulkRunning || Boolean(ai && !ai.enabled)} className="btn-outline btn-sm w-full">
                {bulkRunning ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> : <Languages className="h-4 w-4" aria-hidden="true" />}
                {bulkRunning ? t("appearance.bulkTranslating") : t("appearance.bulkTranslate")}
              </button>
              <p className="mt-1.5 text-[11px] leading-snug text-slate-400">{ai && !ai.enabled ? t("appearance.bulkNoService") : t("appearance.bulkTranslateText")}</p>
            </div>
          </>
        )}
        {value.mode === "custom" && (
          <>
            <Toggle checked={value.autoplay} onChange={(autoplay) => onChange({ autoplay })} label={t("appearance.autoplay")} description={t("appearance.autoplayText")} />
            {value.autoplay && <RangeField label={t("appearance.interval")} value={value.interval} min={2} max={30} unit="s" onChange={(interval) => onChange({ interval })} />}
          </>
        )}
      </Panel>

      {value.mode === "custom" && (
        <Panel
          title={t("appearance.slides", { count: slides.length })}
          actions={(
            <select value={lang} onChange={(e) => setLang(e.target.value)} className="input h-9 w-auto py-1 text-xs" aria-label={t("appearance.textLanguage")}>
              {LANGUAGES.map((l) => <option key={l.code} value={l.code}>{l.name}</option>)}
            </select>
          )}
          bodyClassName="divide-y divide-slate-100"
        >
          {slides.map((slide, i) => (
            <div key={i} className="p-4">
              <div className="flex items-center gap-2">
                <button type="button" onClick={() => setOpen(open === i ? -1 : i)} className="flex min-w-0 flex-1 items-center gap-3 text-start" aria-expanded={open === i}>
                  <span className="grid h-10 w-16 shrink-0 place-items-center overflow-hidden rounded-lg bg-slate-100">
                    {slide.image ? <img src={getImageUrl(slide.image)} alt="" className="h-full w-full object-cover" onError={(e) => { e.currentTarget.style.display = "none"; }} /> : <ImageIcon className="h-4 w-4 text-slate-300" aria-hidden="true" />}
                  </span>
                  <span className="min-w-0">
                    <span className="block truncate text-sm font-bold text-slate-800">{slide.title?.[lang] || slide.title?.en || t("appearance.slideN", { n: i + 1 })}</span>
                    {!slide.image && <span className="text-[11px] font-semibold text-amber-700">{t("appearance.slideNeedsImage")}</span>}
                  </span>
                </button>
                <button type="button" onClick={() => move(i, -1)} disabled={i === 0} className="grid h-8 w-8 place-items-center rounded-lg text-slate-500 hover:bg-slate-100 disabled:opacity-30" aria-label={t("appearance.moveUp")}><ArrowUp className="h-4 w-4" aria-hidden="true" /></button>
                <button type="button" onClick={() => move(i, 1)} disabled={i === slides.length - 1} className="grid h-8 w-8 place-items-center rounded-lg text-slate-500 hover:bg-slate-100 disabled:opacity-30" aria-label={t("appearance.moveDown")}><ArrowDown className="h-4 w-4" aria-hidden="true" /></button>
                <button type="button" onClick={() => setSlides(slides.filter((_, j) => j !== i))} className="grid h-8 w-8 place-items-center rounded-lg text-slate-500 hover:bg-rose-50 hover:text-rose-600" aria-label={t("appearance.removeSlide")}><Trash2 className="h-4 w-4" aria-hidden="true" /></button>
              </div>

              {open === i && (
                <div className="mt-4 space-y-4">
                  <ImageField label={t("appearance.slideImage")} value={slide.image} onChange={(image) => updateSlide(i, { image })} />
                  <ImageField label={t("appearance.slideMobileImage")} value={slide.mobileImage} onChange={(mobileImage) => updateSlide(i, { mobileImage })} />
                  <Field label={`${t("appearance.slideAlt")} (${lang.toUpperCase()})`} hint={t("appearance.slideAltHint")}>
                    <input value={slide.alt?.[lang] || ""} maxLength={150} dir={lang === "ar" ? "rtl" : "ltr"} onChange={(e) => updateSlide(i, { alt: { ...slide.alt, [lang]: e.target.value } })} className="input" placeholder={slide.title?.[lang] || slide.title?.en || ""} />
                  </Field>
                  <Field label={`${t("appearance.slideTitle")} (${lang.toUpperCase()})`}>
                    <input value={slide.title?.[lang] || ""} maxLength={120} dir={lang === "ar" ? "rtl" : "ltr"} onChange={(e) => updateSlide(i, { title: { ...slide.title, [lang]: e.target.value } })} className="input" />
                  </Field>
                  <Field label={`${t("appearance.slideSubtitle")} (${lang.toUpperCase()})`}>
                    <textarea value={slide.subtitle?.[lang] || ""} maxLength={240} rows={2} dir={lang === "ar" ? "rtl" : "ltr"} onChange={(e) => updateSlide(i, { subtitle: { ...slide.subtitle, [lang]: e.target.value } })} className="input" />
                  </Field>
                  <div className="grid gap-3 sm:grid-cols-2">
                    <Field label={`${t("appearance.buttonText")} (${lang.toUpperCase()})`}>
                      <input value={slide.buttonText?.[lang] || ""} maxLength={40} dir={lang === "ar" ? "rtl" : "ltr"} onChange={(e) => updateSlide(i, { buttonText: { ...slide.buttonText, [lang]: e.target.value } })} className="input" />
                    </Field>
                    <Field label={t("appearance.buttonLink")} hint={t("appearance.buttonLinkHint")}>
                      <input value={slide.buttonLink} maxLength={500} dir="ltr" onChange={(e) => updateSlide(i, { buttonLink: e.target.value })} className="input" placeholder="/shop" />
                    </Field>
                  </div>
                  <Segmented
                    label={t("appearance.textPosition")}
                    value={slide.align}
                    onChange={(align) => updateSlide(i, { align })}
                    options={["start", "center", "end"].map((a) => ({ value: a, label: t(`appearance.align.${a}`) }))}
                  />
                  <Segmented
                    label={t("appearance.textColor")}
                    value={slide.textColor}
                    onChange={(textColor) => updateSlide(i, { textColor })}
                    options={["light", "dark"].map((c) => ({ value: c, label: t(`appearance.textColors.${c}`) }))}
                  />
                  <RangeField label={t("appearance.overlay")} value={Number(slide.overlay) || 0} min={0} max={80} unit="%" onChange={(overlay) => updateSlide(i, { overlay })} />
                </div>
              )}
            </div>
          ))}
          <div className="p-4">
            <button type="button" onClick={() => { setSlides([...slides, emptySlide()]); setOpen(slides.length); }} disabled={slides.length >= 8} className="btn-outline btn-sm w-full">
              <Plus className="h-4 w-4" aria-hidden="true" /> {t("appearance.addSlide")}
            </button>
          </div>
        </Panel>
      )}
    </div>
  );
}

function CodeEditor({ value, onChange }) {
  const { t } = useLanguage("admin");
  const area = (key, rows, placeholder) => (
    <textarea
      value={value[key]}
      onChange={(e) => onChange({ [key]: e.target.value })}
      rows={rows}
      spellCheck={false}
      dir="ltr"
      placeholder={placeholder}
      className="input min-h-24 font-mono text-xs leading-relaxed"
    />
  );
  return (
    <Panel title={t("appearance.customCode")} description={t("appearance.customCodeText")} bodyClassName="space-y-4 p-5">
      <Toggle checked={value.enabled} onChange={(enabled) => onChange({ enabled })} label={t("appearance.codeEnabled")} description={t("appearance.codeEnabledText")} />
      <Field label={t("appearance.css")} hint={t("appearance.cssHint")}>
        {area("css", 8, ".product-card { border-radius: 0; }\n:root { --color-surface: #fff; }")}
      </Field>
      <Field label={t("appearance.headCode")} hint={t("appearance.headCodeHint")}>
        {area("head", 6, "<!-- e.g. Google Analytics, Meta Pixel, verification tags -->")}
      </Field>
      <Field label={t("appearance.bodyCode")} hint={t("appearance.bodyCodeHint")}>
        {area("body", 6, "<!-- e.g. a chat widget -->")}
      </Field>
      <p className="rounded-xl bg-amber-50 px-3 py-2 text-xs text-amber-900">{t("appearance.codeWarning")}</p>
    </Panel>
  );
}
