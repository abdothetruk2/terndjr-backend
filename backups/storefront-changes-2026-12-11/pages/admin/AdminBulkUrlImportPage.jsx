import React, { useMemo, useRef, useState } from "react";
import { Link } from "react-router-dom";
import {
  AlertTriangle, CheckCircle2, ClipboardPaste, ExternalLink, FileUp, Link2, Loader2,
  RotateCcw, Sparkles, Trash2, X, XCircle,
} from "lucide-react";
import api, { getErrorMessage } from "../../src/services/api";
import { PageHeader, Panel, Toggle, Field } from "../../src/components/admin/AdminUI";
import ProductImage from "../../src/components/ProductImage";
import { useToast } from "../../src/context/ToastContext";
import useCategories from "../../src/hooks/useCategories";
import useLanguage from "../../src/i18n/useLanguage";
import { formatPrice, getText } from "../../src/utils/product";

// Bulk add from links (Admin > Add from URLs): paste many product links — any shop, a
// Facebook post or Marketplace listing, or a category/listing page — the server reads
// each page (POST /api/admin/products/bulk-from-url/preview) and this page shows an
// editable preview. Nothing is saved until "Add products" (…/commit), which copies the
// ticked photos into uploads/ and remembers each source page, so reading the same links
// again updates the same products instead of duplicating them.
// A page the reader cannot open (Facebook login wall, a shop that refuses readers) is
// read from the page code the admin pastes from their own browser, like the product
// form's "Fill from a product page" (…/preview with items: [{ url, html }]).

const READ_BATCH = 10;
const COMMIT_BATCH = 50;
const MAX_PASTED_CHARS = 32 * 1000 * 1000; // as the server

// Every http(s) address in a text (one per line, a CSV column, a copied list…)
function extractUrls(text) {
  const found = String(text || "").match(/https?:\/\/[^\s"'<>]+/gi) || [];
  return found.map((u) => u.replace(/[.),;]+$/, ""));
}

// The same page shared twice (different tracking parameters) counts once
function urlKey(raw) {
  try {
    const url = new URL(raw);
    for (const key of [...url.searchParams.keys()]) {
      if (key.startsWith("utm_") || ["fbclid", "gclid", "dclid", "msclkid"].includes(key.toLowerCase())) url.searchParams.delete(key);
    }
    url.hash = "";
    if (url.pathname.length > 1) url.pathname = url.pathname.replace(/\/+$/, "");
    return url.href.toLowerCase();
  } catch {
    return String(raw || "").trim().toLowerCase();
  }
}

const slugOf = (text) => String(text || "").normalize("NFKD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 100);

// A preview row -> an editable row (the scraped category becomes a store category when found)
function toEditable(row, key, categories) {
  const suggestion = row.category || "";
  const wanted = slugOf(suggestion);
  const match = (categories || []).find((c) => c.slug === wanted
    || Object.values(c.name || {}).some((n) => String(n).trim().toLowerCase() === suggestion.trim().toLowerCase()));
  return {
    ...row,
    key,
    name: row.name || "",
    description: row.description || "",
    brand: row.brand || "",
    sku: row.sku || "",
    price: row.price?.base != null ? row.price.base : "",
    oldPrice: row.oldPrice?.base != null ? row.oldPrice.base : "",
    originalPrice: row.price || null,
    category: match ? match.slug : suggestion,
    imagesPicked: [...(row.images || [])],
    expanded: false,
  };
}

const importable = (row) => row.status === "ok" && String(row.name || "").trim().length > 0 && Number(row.price) > 0;

export default function AdminBulkUrlImportPage() {
  const { t } = useLanguage("admin");
  const toast = useToast();
  const categories = useCategories();
  const [urlsText, setUrlsText] = useState("");
  const [rows, setRows] = useState([]);
  const [reading, setReading] = useState(false);
  const [progress, setProgress] = useState(null); // { done, total }
  const cancelRef = useRef(false);
  const keyRef = useRef(0);
  const fileRef = useRef(null);
  const [expandListings, setExpandListings] = useState(true);
  const [perListing, setPerListing] = useState(50);
  const [pasteOpen, setPasteOpen] = useState(false);
  const [pasteUrl, setPasteUrl] = useState("");
  const [pastedSize, setPastedSize] = useState(0);
  const pastedRef = useRef("");
  const pasteBoxRef = useRef(null);
  const [options, setOptions] = useState({
    mode: "upsert", matchBy: "source", hidden: true, copyImages: true,
    createCategories: false, defaultCategory: "", priceAdjustPercent: 0, defaultStock: 0,
  });
  const [importing, setImporting] = useState(false);
  const [importProgress, setImportProgress] = useState(null);
  const [result, setResult] = useState(null);

  const listedUrls = useMemo(() => [...new Set(extractUrls(urlsText).map((u) => u.trim()).filter(Boolean))], [urlsText]);
  const readyRows = useMemo(() => rows.filter((r) => r.status === "ok"), [rows]);
  const failedRows = useMemo(() => rows.filter((r) => r.status === "failed"), [rows]);
  const listingRows = useMemo(() => rows.filter((r) => r.status === "listing"), [rows]);
  const selected = useMemo(() => rows.filter((r) => r.included && importable(r)), [rows]);
  const busy = reading || importing;

  function appendRows(newRows) {
    if (!newRows.length) return;
    setRows((prev) => {
      const known = new Set(prev.map((r) => urlKey(r.url)));
      const fresh = [];
      for (const row of newRows) {
        const key = urlKey(row.url || row.sourceUrl || "");
        if (key && known.has(key)) continue;
        known.add(key);
        fresh.push(toEditable(row, ++keyRef.current, categories.data));
      }
      return [...prev, ...fresh.map((r) => ({ ...r, included: r.status === "ok" }))];
    });
  }

  function updateRow(key, patch) {
    setRows((prev) => prev.map((r) => (r.key === key ? { ...r, ...patch } : r)));
  }

  // Read addresses in small batches, so a long reading can be stopped and each batch
  // answers on its own (one bad page never blocks the others)
  async function readUrls(list) {
    const unique = [...new Set(list.map((u) => u.trim()).filter(Boolean))];
    if (!unique.length || busy) return;
    cancelRef.current = false;
    setReading(true);
    setResult(null);
    setProgress({ done: 0, total: unique.length });
    let done = 0;
    try {
      for (let start = 0; start < unique.length; start += READ_BATCH) {
        if (cancelRef.current) break;
        const batch = unique.slice(start, start + READ_BATCH);
        const res = await api.post("/api/admin/products/bulk-from-url/preview", {
          urls: batch, expandListings, maxPerListing: perListing,
        }, { timeout: 300000 });
        appendRows(res.data.results || []);
        for (const note of res.data.expanded || []) {
          toast.info(t("bulkUrl.expandedNote", { source: prettyHost(note.source), found: note.found, used: note.used }));
        }
        done += batch.length;
        setProgress({ done, total: unique.length });
      }
    } catch (err) {
      toast.error(getErrorMessage(err));
    } finally {
      setReading(false);
      setProgress(null);
    }
  }

  // One pasted page (its code from the admin's browser) -> one preview row
  async function readPasted(html, address) {
    if (busy) return;
    if (!html?.trim()) { toast.error(t("bulkUrl.paste.empty")); return; }
    if (html.length > MAX_PASTED_CHARS) { toast.error(t("bulkUrl.paste.tooBig")); return; }
    setReading(true);
    setResult(null);
    try {
      const res = await api.post("/api/admin/products/bulk-from-url/preview", {
        items: [{ html, ...(address?.trim() ? { url: address.trim() } : {}) }],
        expandListings, maxPerListing: perListing,
      }, { timeout: 180000 }); // uploading tens of MB of page code takes a while on slower lines
      appendRows(res.data.results || []);
      const row = (res.data.results || [])[0];
      if (row?.status === "failed") toast.error(row.error || t("bulkUrl.readFailed"));
      setPasteOpen(false);
      pastedRef.current = "";
      setPastedSize(0);
      if (pasteBoxRef.current) pasteBoxRef.current.value = "";
    } catch (err) {
      toast.error(getErrorMessage(err));
    } finally {
      setReading(false);
    }
  }

  function onPasteCode(e) {
    const text = e.clipboardData?.getData("text/plain") || "";
    if (!text) return; // the browser pastes it into the box itself
    e.preventDefault();
    pastedRef.current = text;
    setPastedSize(text.length);
    readPasted(text, pasteUrl);
  }

  async function readUrlFile(file) {
    if (!file) return;
    try {
      const text = await file.text();
      const urls = extractUrls(text);
      if (!urls.length) { toast.error(t("bulkUrl.fileEmpty")); return; }
      setUrlsText((prev) => `${prev.trim() ? `${prev.trim()}\n` : ""}${urls.join("\n")}`);
      toast.success(t("bulkUrl.fileFound", { count: urls.length }));
    } catch {
      toast.error(t("bulkUrl.fileEmpty"));
    }
  }

  function retryRow(row) {
    setRows((prev) => prev.filter((r) => r.key !== row.key));
    if (row.status === "listing" && row.links?.length) readUrls(row.links);
    else if (row.url) readUrls([row.url]);
  }

  function setAllIncluded(value) {
    setRows((prev) => prev.map((r) => ({ ...r, included: value ? importable(r) : false })));
  }

  async function runImport() {
    const todo = rows.filter((r) => r.included && importable(r));
    if (!todo.length || busy) return;
    setImporting(true);
    setResult(null);
    setImportProgress({ done: 0, total: todo.length });
    const summary = { created: 0, updated: 0, skipped: 0, failed: [], results: [] };
    const byUrl = new Map();
    try {
      for (let start = 0; start < todo.length; start += COMMIT_BATCH) {
        const batch = todo.slice(start, start + COMMIT_BATCH);
        const res = await api.post("/api/admin/products/bulk-from-url/commit", {
          rows: batch.map((r) => ({
            url: r.url, sourceUrl: r.sourceUrl, name: r.name, description: r.description,
            brand: r.brand, sku: r.sku, price: Number(r.price),
            old_price: r.oldPrice === "" || r.oldPrice == null ? null : Number(r.oldPrice),
            category: r.category || "", language: r.language, images: r.imagesPicked,
          })),
          options,
        }, { timeout: 600000 });
        summary.created += res.data.created;
        summary.updated += res.data.updated;
        summary.skipped += res.data.skipped;
        summary.failed.push(...res.data.failed);
        summary.results.push(...res.data.results);
        for (const item of res.data.results) byUrl.set(urlKey(item.url), item);
        setImportProgress({ done: Math.min(todo.length, start + COMMIT_BATCH), total: todo.length });
      }
      setResult(summary);
      toast.success(t("bulkUrl.done", { created: summary.created, updated: summary.updated }));
      // Done rows leave the preview; what failed stays, with its reason, to fix and re-run
      setRows((prev) => prev.flatMap((r) => {
        const item = byUrl.get(urlKey(r.url));
        if (!item) return [r];
        if (item.status === "created" || item.status === "updated") return [];
        return [{ ...r, error: item.message || r.error, included: false }];
      }));
    } catch (err) {
      setResult({ ...summary, error: getErrorMessage(err) });
      toast.error(getErrorMessage(err));
    } finally {
      setImporting(false);
      setImportProgress(null);
    }
  }

  function startOver() {
    setUrlsText("");
    setRows([]);
    setResult(null);
  }

  const adjusted = (row) => {
    const price = Number(row.price);
    if (!price || !options.priceAdjustPercent) return null;
    return Math.round(price * (1 + options.priceAdjustPercent / 100) * 100) / 100;
  };

  return (
    <div className="max-w-7xl">
      <PageHeader
        title={t("bulkUrl.title")}
        description={t("bulkUrl.intro")}
        actions={(
          <div className="flex flex-wrap gap-2">
            <Link to="/admin/import" className="btn-outline btn-sm">{t("bulkUrl.fromFile")}</Link>
            {rows.length > 0 && (
              <button type="button" onClick={startOver} disabled={busy} className="btn-outline btn-sm">
                <RotateCcw className="h-4 w-4" aria-hidden="true" /> {t("bulkUrl.startOver")}
              </button>
            )}
          </div>
        )}
      />

      {/* Step 1: the links */}
      <Panel title={t("bulkUrl.linksTitle")} description={t("bulkUrl.linksText")} bodyClassName="space-y-4 p-5">
        <div>
          <label htmlFor="bulk-urls" className="mb-1.5 block text-xs font-bold text-slate-600">
            {t("bulkUrl.urlsLabel", { count: listedUrls.length })}
          </label>
          <textarea
            id="bulk-urls"
            rows={6}
            dir="ltr"
            spellCheck={false}
            value={urlsText}
            disabled={busy}
            onChange={(e) => setUrlsText(e.target.value)}
            placeholder={t("bulkUrl.urlsPlaceholder")}
            className="input w-full resize-y font-mono text-xs"
          />
          <div className="mt-2 flex flex-wrap items-center gap-2">
            <button type="button" onClick={() => readUrls(listedUrls)} disabled={busy || !listedUrls.length} className="btn-primary">
              {reading ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> : <Link2 className="h-4 w-4" aria-hidden="true" />}
              {reading ? t("bulkUrl.reading") : t("bulkUrl.readAll", { count: listedUrls.length })}
            </button>
            {reading && (
              <button type="button" onClick={() => { cancelRef.current = true; }} className="btn-outline btn-sm">
                <X className="h-4 w-4" aria-hidden="true" /> {t("bulkUrl.stop")}
              </button>
            )}
            <button type="button" onClick={() => fileRef.current?.click()} disabled={busy} className="btn-outline btn-sm">
              <FileUp className="h-4 w-4" aria-hidden="true" /> {t("bulkUrl.fromListFile")}
            </button>
            <input
              ref={fileRef}
              type="file"
              accept=".txt,.csv,text/plain,text/csv"
              className="sr-only"
              tabIndex={-1}
              aria-hidden="true"
              onChange={(e) => { readUrlFile(e.target.files?.[0]); e.target.value = ""; }}
            />
            <button type="button" onClick={() => setPasteOpen((o) => !o)} disabled={busy} className="btn-outline btn-sm">
              <ClipboardPaste className="h-4 w-4" aria-hidden="true" /> {t("bulkUrl.paste.open")}
            </button>
            {progress && <span className="text-xs font-semibold text-slate-500" role="status">{t("bulkUrl.progress", { done: progress.done, total: progress.total })}</span>}
          </div>
          {progress && (
            <div className="mt-2 h-2 overflow-hidden rounded-full bg-slate-100" role="progressbar" aria-valuemin={0} aria-valuemax={progress.total} aria-valuenow={progress.done}>
              <div className="h-full bg-primary-500 transition-all" style={{ width: `${(progress.done / Math.max(1, progress.total)) * 100}%` }} />
            </div>
          )}
        </div>

        <div className="grid gap-4 sm:grid-cols-2">
          <Toggle
            checked={expandListings}
            onChange={setExpandListings}
            label={t("bulkUrl.expand")}
            description={t("bulkUrl.expandText")}
            disabled={busy}
          />
          <Field label={t("bulkUrl.perListing")}>
            <select value={perListing} disabled={busy || !expandListings} onChange={(e) => setPerListing(Number(e.target.value))} className="input">
              {[10, 25, 50, 100].map((n) => <option key={n} value={n}>{n}</option>)}
            </select>
          </Field>
        </div>

        {pasteOpen && (
          <div className="space-y-2 rounded-2xl border border-primary-100 bg-primary-50/40 p-4">
            <p className="flex items-center gap-2 text-xs font-bold text-slate-700">
              <ClipboardPaste className="h-4 w-4 shrink-0 text-primary-600" aria-hidden="true" /> {t("bulkUrl.paste.title")}
            </p>
            <ol className="list-decimal space-y-0.5 ps-5 text-xs text-slate-600">
              <li>{t("bulkUrl.paste.step1")}</li>
              <li>{t("bulkUrl.paste.step2")}</li>
              <li>{t("bulkUrl.paste.step3")}</li>
            </ol>
            <div className="flex flex-col gap-2 sm:flex-row">
              <input
                type="url"
                dir="ltr"
                value={pasteUrl}
                disabled={busy}
                onChange={(e) => setPasteUrl(e.target.value)}
                placeholder={t("bulkUrl.paste.urlPlaceholder")}
                className="input min-w-0 flex-1 bg-white"
                aria-label={t("bulkUrl.paste.urlLabel")}
              />
            </div>
            <textarea
              ref={pasteBoxRef}
              rows={3}
              dir="ltr"
              spellCheck={false}
              autoComplete="off"
              disabled={busy}
              onPaste={onPasteCode}
              onChange={() => { if (pastedRef.current) { pastedRef.current = ""; setPastedSize(0); } }}
              placeholder={t("bulkUrl.paste.placeholder")}
              className="input w-full resize-y bg-white font-mono text-xs"
              aria-label={t("bulkUrl.paste.label")}
            />
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                disabled={busy}
                onClick={() => readPasted(pastedRef.current || pasteBoxRef.current?.value || "", pasteUrl)}
                className="btn-primary btn-sm"
              >
                {reading ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> : <ClipboardPaste className="h-4 w-4" aria-hidden="true" />}
                {t("bulkUrl.paste.read")}
              </button>
              <button type="button" onClick={() => setPasteOpen(false)} className="btn-outline btn-sm bg-white">{t("bulkUrl.cancel")}</button>
              {pastedSize > 0 && <span className="text-xs font-semibold text-slate-500" role="status">{t("bulkUrl.paste.pasted", { size: `${Math.round(pastedSize / 1024)} KB` })}</span>}
            </div>
            <p className="text-[11px] text-slate-500">{t("bulkUrl.paste.hint")}</p>
          </div>
        )}

        <ul className="grid gap-2 text-xs text-slate-500 sm:grid-cols-3">
          <li className="rounded-xl bg-slate-50 p-3"><b className="text-slate-700">{t("bulkUrl.tipShopTitle")}</b><br />{t("bulkUrl.tipShop")}</li>
          <li className="rounded-xl bg-slate-50 p-3"><b className="text-slate-700">{t("bulkUrl.tipFacebookTitle")}</b><br />{t("bulkUrl.tipFacebook")}</li>
          <li className="rounded-xl bg-slate-50 p-3"><b className="text-slate-700">{t("bulkUrl.tipListingTitle")}</b><br />{t("bulkUrl.tipListing")}</li>
        </ul>
      </Panel>

      {/* Step 2: the preview */}
      {rows.length > 0 && (
        <Panel
          title={t("bulkUrl.previewTitle", { count: readyRows.length, failed: failedRows.length })}
          description={t("bulkUrl.previewText")}
          className="mt-6"
          actions={(
            <div className="flex flex-wrap gap-2">
              <button type="button" onClick={() => setAllIncluded(true)} disabled={busy} className="btn-outline btn-sm">{t("bulkUrl.selectAll")}</button>
              <button type="button" onClick={() => setAllIncluded(false)} disabled={busy} className="btn-outline btn-sm">{t("bulkUrl.selectNone")}</button>
            </div>
          )}
          bodyClassName="p-0"
        >
          <div className="overflow-x-auto">
            <table className="w-full min-w-[56rem] text-start text-xs">
              <thead className="bg-slate-50 text-slate-500">
                <tr>
                  <th className="w-10 px-3 py-2"><span className="sr-only">{t("bulkUrl.include")}</span></th>
                  <th className="px-3 py-2 text-start font-bold">{t("bulkUrl.colPhotos")}</th>
                  <th className="min-w-56 px-3 py-2 text-start font-bold">{t("bulkUrl.colName")}</th>
                  <th className="px-3 py-2 text-start font-bold">{t("bulkUrl.colPrice")}</th>
                  <th className="px-3 py-2 text-start font-bold">{t("bulkUrl.colBrandSku")}</th>
                  <th className="px-3 py-2 text-start font-bold">{t("bulkUrl.colCategory")}</th>
                  <th className="w-20 px-3 py-2"><span className="sr-only">{t("bulkUrl.colActions")}</span></th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {rows.map((row) => renderRow(row))}
              </tbody>
            </table>
          </div>
        </Panel>
      )}

      {/* Step 3: how to add them */}
      {rows.length > 0 && (
        <Panel title={t("bulkUrl.options")} className="mt-6" bodyClassName="grid gap-5 p-5 md:grid-cols-2">
          <Field label={t("bulkUrl.mode")}>
            <select value={options.mode} disabled={busy} onChange={(e) => setOptions((o) => ({ ...o, mode: e.target.value }))} className="input">
              {["upsert", "create", "update"].map((m) => <option key={m} value={m}>{t(`bulkUrl.modes.${m}`)}</option>)}
            </select>
          </Field>
          <Field label={t("bulkUrl.matchBy")} hint={t("bulkUrl.matchByHint")}>
            <select value={options.matchBy} disabled={busy} onChange={(e) => setOptions((o) => ({ ...o, matchBy: e.target.value }))} className="input">
              {["source", "sku", "slug", "name"].map((m) => <option key={m} value={m}>{t(`bulkUrl.match.${m}`)}</option>)}
            </select>
          </Field>
          <Field label={t("bulkUrl.defaultCategory")} hint={t("bulkUrl.defaultCategoryHint")}>
            <select value={options.defaultCategory} disabled={busy} onChange={(e) => setOptions((o) => ({ ...o, defaultCategory: e.target.value }))} className="input">
              <option value="">{t("bulkUrl.noDefault")}</option>
              {(categories.data || []).map((c) => <option key={c.slug} value={c.slug}>{getText(c.name)}</option>)}
            </select>
          </Field>
          <div className="grid grid-cols-2 gap-3">
            <Field label={t("bulkUrl.priceAdjust")} hint={t("bulkUrl.priceAdjustHint")}>
              <input type="number" min={-90} max={500} step={1} value={options.priceAdjustPercent} disabled={busy}
                onChange={(e) => setOptions((o) => ({ ...o, priceAdjustPercent: Number(e.target.value) || 0 }))} className="input" dir="ltr" />
            </Field>
            <Field label={t("bulkUrl.defaultStock")} hint={t("bulkUrl.defaultStockHint")}>
              <input type="number" min={0} max={1000000} step={1} value={options.defaultStock} disabled={busy}
                onChange={(e) => setOptions((o) => ({ ...o, defaultStock: Math.max(0, Math.floor(Number(e.target.value) || 0)) }))} className="input" dir="ltr" />
            </Field>
          </div>
          <div className="space-y-4 md:col-span-2">
            <Toggle checked={options.hidden} onChange={(v) => setOptions((o) => ({ ...o, hidden: v }))} label={t("bulkUrl.hidden")} description={t("bulkUrl.hiddenText")} disabled={busy} />
            <Toggle checked={options.copyImages} onChange={(v) => setOptions((o) => ({ ...o, copyImages: v }))} label={t("bulkUrl.copyImages")} description={t("bulkUrl.copyImagesText")} disabled={busy} />
            <Toggle checked={options.createCategories} onChange={(v) => setOptions((o) => ({ ...o, createCategories: v }))} label={t("bulkUrl.createCategories")} description={t("bulkUrl.createCategoriesText")} disabled={busy} />
          </div>
        </Panel>
      )}

      {rows.length > 0 && (
        <div className="sticky bottom-0 z-10 mt-4 flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-slate-200 bg-white/95 p-4 shadow-lg backdrop-blur">
          <p className="text-sm text-slate-600">
            {importProgress
              ? t("bulkUrl.importProgress", { done: importProgress.done, total: importProgress.total })
              : t("bulkUrl.ready", { count: selected.length, found: readyRows.length })}
            {listingRows.length > 0 && <span className="text-slate-400"> · {t("bulkUrl.listingsPending", { count: listingRows.length })}</span>}
          </p>
          <button type="button" onClick={runImport} disabled={busy || !selected.length} className="btn-primary">
            {importing ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> : <Sparkles className="h-4 w-4" aria-hidden="true" />}
            {t("bulkUrl.addNow", { count: selected.length })}
          </button>
        </div>
      )}

      {result && (
        <Panel
          title={t("bulkUrl.resultTitle")}
          className="mt-6"
          actions={(
            <div className="flex gap-2">
              <Link to="/admin/products?sort=id-desc" className="btn-outline btn-sm">{t("bulkUrl.viewProducts")}</Link>
              <button type="button" onClick={() => setResult(null)} className="btn-primary btn-sm">{t("bulkUrl.keepWorking")}</button>
            </div>
          )}
          bodyClassName="p-5"
        >
          <div className="grid gap-3 sm:grid-cols-4">
            {[
              ["created", "text-emerald-700 bg-emerald-50"],
              ["updated", "text-sky-700 bg-sky-50"],
              ["skipped", "text-slate-700 bg-slate-100"],
              ["failed", "text-rose-700 bg-rose-50"],
            ].map(([key, tone]) => (
              <div key={key} className={`rounded-2xl p-4 ${tone}`}>
                <p className="text-2xl font-black">{key === "failed" ? result.failed.length : result[key]}</p>
                <p className="text-xs font-bold">{t(`bulkUrl.results.${key}`)}</p>
              </div>
            ))}
          </div>
          {result.error && <p className="mt-4 rounded-xl bg-rose-50 px-3 py-2 text-sm font-semibold text-rose-700">{result.error}</p>}
          {options.hidden && result.created > 0 && <p className="mt-4 text-sm text-slate-600">{t("bulkUrl.hiddenNote")}</p>}
          {result.failed.length > 0 && (
            <ul className="mt-4 max-h-80 divide-y divide-slate-100 overflow-auto rounded-xl border border-slate-200 text-sm">
              {result.failed.map((f) => (
                <li key={f.row} className="flex items-start gap-2 px-3 py-2">
                  <XCircle className="mt-0.5 h-4 w-4 shrink-0 text-rose-500" aria-hidden="true" />
                  <span className="min-w-0"><b>{t("bulkUrl.row", { n: f.row })}</b> · {f.message}{f.url && <span dir="ltr" className="block truncate text-xs text-slate-400">{f.url}</span>}</span>
                </li>
              ))}
            </ul>
          )}
          {result.failed.length === 0 && !result.error && (
            <p className="mt-4 flex items-center gap-2 text-sm font-semibold text-emerald-700"><CheckCircle2 className="h-4 w-4" aria-hidden="true" /> {t("bulkUrl.allGood")}</p>
          )}
        </Panel>
      )}
    </div>
  );

  function renderRow(row) {
    const canImport = importable(row);
    const missing = row.status === "ok" && !canImport
      ? (!String(row.name || "").trim() ? t("bulkUrl.missingName") : t("bulkUrl.missingPrice"))
      : "";
    const effPrice = adjusted(row);
    return (
      <tr key={row.key} className={row.included && canImport ? "bg-primary-50/40 align-top" : "align-top"}>
        <td className="px-3 py-2.5">
          <input
            type="checkbox"
            checked={Boolean(row.included) && canImport}
            disabled={!canImport || busy}
            onChange={(e) => updateRow(row.key, { included: e.target.checked })}
            className="h-4 w-4 rounded border-slate-300 text-primary-600 focus:ring-primary-500 disabled:opacity-40"
            aria-label={t("bulkUrl.include")}
          />
        </td>
        <td className="px-3 py-2.5">
          {row.images?.length ? (
            <div className="space-y-1.5">
              <div className="flex flex-wrap gap-1">
                {row.images.slice(0, 6).map((src) => {
                  const picked = row.imagesPicked.includes(src);
                  return (
                    <button
                      key={src}
                      type="button"
                      disabled={busy}
                      onClick={() => updateRow(row.key, {
                        imagesPicked: picked ? row.imagesPicked.filter((p) => p !== src) : [...row.imagesPicked, src],
                      })}
                      title={picked ? t("bulkUrl.photoOff") : t("bulkUrl.photoOn")}
                      className={`relative h-11 w-11 overflow-hidden rounded-lg ${picked ? "ring-2 ring-primary-500" : "opacity-35 hover:opacity-70"}`}
                    >
                      <ProductImage src={src} alt="" className="h-full w-full object-cover" />
                    </button>
                  );
                })}
              </div>
              <p className="text-[11px] font-semibold text-slate-500">{t("bulkUrl.photosPicked", { picked: row.imagesPicked.length, total: row.images.length })}</p>
            </div>
          ) : (
            <span className="text-slate-400">{t("bulkUrl.noPhotos")}</span>
          )}
        </td>
        <td className="px-3 py-2.5">
          {row.status === "failed" ? (
            <p className="flex items-start gap-1.5 font-semibold text-rose-700">
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
              <span className="min-w-0">{row.error || t("bulkUrl.readFailed")}
                {row.url && <span dir="ltr" className="block truncate font-normal text-slate-400">{row.url}</span>}
              </span>
            </p>
          ) : row.status === "listing" ? (
            <p className="font-semibold text-slate-700">
              {t("bulkUrl.listingFound", { count: row.links?.length || 0 })}
              <span dir="ltr" className="block truncate font-normal text-slate-400">{row.url}</span>
            </p>
          ) : (
            <div className="space-y-1.5">
              <input
                type="text"
                value={row.name}
                disabled={busy}
                maxLength={200}
                onChange={(e) => updateRow(row.key, { name: e.target.value })}
                className="input h-9 py-1 text-xs font-semibold"
                aria-label={t("bulkUrl.colName")}
              />
              <div className="flex flex-wrap gap-1">
                {row.existing && <span className="rounded-full bg-sky-50 px-2 py-0.5 text-[10px] font-bold text-sky-700">{t("bulkUrl.alreadyInStore", { id: row.existing.id })}</span>}
                {row.inStock === false && <span className="rounded-full bg-amber-50 px-2 py-0.5 text-[10px] font-bold text-amber-700">{t("bulkUrl.outOfStock")}</span>}
                {!row.productData && <span className="rounded-full bg-amber-50 px-2 py-0.5 text-[10px] font-bold text-amber-700">{t("bulkUrl.notProduct")}</span>}
                {row.viaListing && <span className="rounded-full bg-slate-100 px-2 py-0.5 text-[10px] font-bold text-slate-600">{t("bulkUrl.viaListing")}</span>}
                {row.language && row.language !== "en" && <span className="rounded-full bg-slate-100 px-2 py-0.5 text-[10px] font-bold text-slate-600">{t("bulkUrl.textLang", { lang: row.language.toUpperCase() })}</span>}
                {missing && <span className="rounded-full bg-rose-50 px-2 py-0.5 text-[10px] font-bold text-rose-700">{missing}</span>}
              </div>
              {row.description ? (
                row.expanded ? (
                  <textarea
                    rows={4}
                    value={row.description}
                    disabled={busy}
                    maxLength={5000}
                    onChange={(e) => updateRow(row.key, { description: e.target.value })}
                    className="input w-full resize-y py-1 text-xs"
                    aria-label={t("bulkUrl.description")}
                  />
                ) : (
                  <button type="button" disabled={busy} onClick={() => updateRow(row.key, { expanded: true })} className="block max-w-full truncate text-start text-slate-500 hover:text-primary-600" title={t("bulkUrl.showDescription")}>
                    {row.description}
                  </button>
                )
              ) : null}
              {row.url && (
                <a href={row.url} target="_blank" rel="noreferrer" dir="ltr" className="inline-flex max-w-full items-center gap-1 truncate text-[11px] text-slate-400 hover:text-primary-600">
                  <ExternalLink className="h-3 w-3 shrink-0" aria-hidden="true" /><span className="truncate">{row.url}</span>
                </a>
              )}
            </div>
          )}
        </td>
        <td className="px-3 py-2.5">
          {row.status === "ok" ? (
            <div className="space-y-1">
              <input
                type="number" min={0} step="0.01" dir="ltr"
                value={row.price}
                disabled={busy}
                onChange={(e) => updateRow(row.key, { price: e.target.value })}
                className="input h-9 w-24 py-1 text-xs"
                aria-label={t("bulkUrl.colPrice")}
              />
              <input
                type="number" min={0} step="0.01" dir="ltr"
                value={row.oldPrice}
                disabled={busy}
                onChange={(e) => updateRow(row.key, { oldPrice: e.target.value })}
                placeholder={t("bulkUrl.oldPrice")}
                className="input h-9 w-24 py-1 text-xs"
                aria-label={t("bulkUrl.oldPrice")}
              />
              {effPrice != null && effPrice !== Number(row.price) && (
                <p className="text-[11px] font-semibold text-slate-500">→ {formatPrice(effPrice)}</p>
              )}
              {row.originalPrice && row.originalPrice.base == null && (
                <p className="max-w-28 text-[11px] font-semibold text-rose-600">
                  {t("bulkUrl.noRate", { price: `${row.originalPrice.amount} ${row.originalPrice.currency || ""}`.trim() })}
                </p>
              )}
              {row.originalPrice?.currency && row.originalPrice.base != null && row.originalPrice.currency !== "EUR" && (
                <p className="text-[11px] text-slate-400" dir="ltr">{row.originalPrice.amount} {row.originalPrice.currency}</p>
              )}
            </div>
          ) : <span className="text-slate-300">—</span>}
        </td>
        <td className="px-3 py-2.5">
          {row.status === "ok" ? (
            <div className="space-y-1">
              <input type="text" value={row.brand} disabled={busy} maxLength={100} placeholder={t("bulkUrl.brand")}
                onChange={(e) => updateRow(row.key, { brand: e.target.value })} className="input h-9 w-28 py-1 text-xs" aria-label={t("bulkUrl.brand")} />
              <input type="text" value={row.sku} disabled={busy} maxLength={64} dir="ltr" placeholder="SKU"
                onChange={(e) => updateRow(row.key, { sku: e.target.value })} className="input h-9 w-28 py-1 text-xs" aria-label="SKU" />
            </div>
          ) : <span className="text-slate-300">—</span>}
        </td>
        <td className="px-3 py-2.5">
          {row.status === "ok" ? (
            <>
              <input
                type="text"
                value={row.category}
                disabled={busy}
                list={`bulk-url-cats-${row.key}`}
                onChange={(e) => updateRow(row.key, { category: e.target.value })}
                placeholder={t("bulkUrl.categoryPlaceholder")}
                className="input h-9 w-36 py-1 text-xs"
                aria-label={t("bulkUrl.colCategory")}
              />
              <datalist id={`bulk-url-cats-${row.key}`}>
                {(categories.data || []).map((c) => <option key={c.slug} value={c.slug}>{getText(c.name)}</option>)}
              </datalist>
            </>
          ) : <span className="text-slate-300">—</span>}
        </td>
        <td className="px-3 py-2.5">
          <div className="flex gap-1">
            {(row.status === "failed" || row.status === "listing") && (
              <button type="button" onClick={() => retryRow(row)} disabled={busy} className="btn-outline btn-sm" title={t("bulkUrl.retry")}>
                <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" /> {row.status === "listing" ? t("bulkUrl.readThese") : t("bulkUrl.retry")}
              </button>
            )}
            <button
              type="button"
              disabled={busy}
              onClick={() => setRows((prev) => prev.filter((r) => r.key !== row.key))}
              className="grid h-8 w-8 place-items-center rounded-lg text-slate-400 hover:bg-rose-50 hover:text-rose-600"
              aria-label={t("bulkUrl.removeRow")}
              title={t("bulkUrl.removeRow")}
            >
              <Trash2 className="h-4 w-4" aria-hidden="true" />
            </button>
          </div>
        </td>
      </tr>
    );
  }
}

function prettyHost(url) {
  try { return new URL(url).hostname.replace(/^www\./, ""); } catch { return url; }
}
