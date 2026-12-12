import React, { useMemo, useRef, useState } from "react";
import { Link } from "react-router-dom";
import {
  AlertTriangle, CheckCircle2, Download, FileSpreadsheet, FileText, FileType2, Loader2, RotateCcw, UploadCloud, XCircle,
} from "lucide-react";
import api, { getErrorMessage } from "../../src/services/api";
import { PageHeader, Panel, Toggle, Field } from "../../src/components/admin/AdminUI";
import { useToast } from "../../src/context/ToastContext";
import { useConfirm } from "../../src/components/admin/ConfirmDialog";
import useCategories from "../../src/hooks/useCategories";
import useLanguage from "../../src/i18n/useLanguage";
import { getText } from "../../src/utils/product";

const MAX_MB = 25;
const BATCH = 100;
const PREVIEW_ROWS = 25;

export default function AdminImportPage() {
  const { t } = useLanguage("admin");
  const toast = useToast();
  const confirm = useConfirm();
  const inputRef = useRef(null);
  const [file, setFile] = useState(null);
  const [parsing, setParsing] = useState(false);
  const [parsed, setParsed] = useState(null);
  const [mapping, setMapping] = useState({});
  const [options, setOptions] = useState({ mode: "upsert", matchBy: "sku", createCategories: false, hidden: true, defaultCategory: "" });
  const [progress, setProgress] = useState(null); // { done, total }
  const [result, setResult] = useState(null);
  const [dragging, setDragging] = useState(false);
  const categories = useCategories();

  async function parse(nextFile, sheet) {
    if (!nextFile) return;
    if (nextFile.size > MAX_MB * 1024 * 1024) {
      toast.error(t("importPage.tooLarge", { max: MAX_MB }));
      return;
    }
    setFile(nextFile);
    setParsing(true);
    setResult(null);
    try {
      const params = new URLSearchParams({ filename: nextFile.name });
      if (sheet) params.set("sheet", sheet);
      const res = await api.post(`/api/admin/import/parse?${params}`, nextFile, {
        headers: { "Content-Type": nextFile.type || "application/octet-stream" },
        timeout: 180000,
      });
      setParsed(res.data);
      setMapping(res.data.mapping || {});
      for (const warning of res.data.warnings || []) toast.info(warning);
    } catch (err) {
      setParsed(null);
      toast.error(getErrorMessage(err));
    } finally {
      setParsing(false);
      if (inputRef.current) inputRef.current.value = "";
    }
  }

  async function downloadTemplate() {
    try {
      const res = await api.get("/api/admin/import/template.xlsx", { responseType: "blob" });
      const url = URL.createObjectURL(res.data);
      const a = document.createElement("a");
      a.href = url;
      a.download = "trendjr-products-template.xlsx";
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch (err) {
      toast.error(getErrorMessage(err));
    }
  }

  const fields = parsed?.fields || [];
  const mapped = useMemo(() => new Set(Object.values(mapping).filter(Boolean)), [mapping]);
  const missing = options.mode === "update" || options.mode === "delete"
    ? (mapped.has(options.matchBy === "name" ? "name.en" : options.matchBy) ? [] : [options.matchBy === "name" ? "name.en" : options.matchBy])
    : fields.filter((f) => f.required && !mapped.has(f.key)).map((f) => f.key);
  const duplicates = Object.values(mapping).filter((v, i, all) => v && all.indexOf(v) !== i);

  // Rows with the product field keys the API expects
  const mappedRows = useMemo(() => (parsed?.rows || []).map((row) => {
    const out = {};
    for (const [column, field] of Object.entries(mapping)) {
      if (!field) continue;
      const value = row[column];
      if (field === "images" && out.images) out.images = `${out.images}\n${value || ""}`.trim();
      else if (value !== undefined && value !== null && value !== "") out[field] = value;
    }
    return out;
  }), [parsed, mapping]);

  async function runImport() {
    const total = mappedRows.length;
    setProgress({ done: 0, total });
    if (options.mode === "delete") {
      const ok = await confirm({ title: t("importPage.deleteTitle"), message: t("importPage.deleteText", { count: total }), confirmLabel: t("importPage.deleteConfirm"), tone: "danger" });
      if (!ok) { setProgress(null); return; }
    }
    const summary = { created: 0, updated: 0, deleted: 0, skipped: 0, failed: [], results: [] };
    try {
      for (let start = 0; start < total; start += BATCH) {
        const res = await api.post("/api/admin/import/commit", {
          rows: mappedRows.slice(start, start + BATCH),
          options: { ...options, firstRow: start },
        }, { timeout: 300000 });
        summary.created += res.data.created;
        summary.updated += res.data.updated;
        summary.deleted += res.data.deleted || 0;
        summary.skipped += res.data.skipped;
        summary.failed.push(...res.data.failed);
        summary.results.push(...res.data.results);
        setProgress({ done: Math.min(total, start + BATCH), total });
      }
      setResult(summary);
      toast.success(options.mode === "delete" ? t("importPage.deletedDone", { count: summary.deleted }) : t("importPage.done", { created: summary.created, updated: summary.updated }));
    } catch (err) {
      setResult({ ...summary, error: getErrorMessage(err) });
      toast.error(getErrorMessage(err));
    } finally {
      setProgress(null);
    }
  }

  function startOver() {
    setFile(null);
    setParsed(null);
    setResult(null);
    setMapping({});
  }

  const fieldLabel = (key) => {
    const [base, lang] = key.split(".");
    const label = t(`importPage.fields.${base}`, { defaultValue: base });
    return lang ? `${label} (${lang.toUpperCase()})` : label;
  };

  return (
    <div className="max-w-6xl">
      <PageHeader
        title={t("layout.nav.import")}
        description={t("importPage.intro")}
        actions={(
          <div className="flex flex-wrap gap-2">
            <Link to="/admin/import-urls" className="btn-outline btn-sm">{t("bulkUrl.fromLinks")}</Link>
            <button type="button" onClick={downloadTemplate} className="btn-outline btn-sm">
              <Download className="h-4 w-4" aria-hidden="true" /> {t("importPage.template")}
            </button>
          </div>
        )}
      />

      {/* Step 1: the file */}
      {!parsed && (
        <Panel bodyClassName="p-6">
          <div
            onDragOver={(e) => { e.preventDefault(); setDragging(true); }}
            onDragLeave={() => setDragging(false)}
            onDrop={(e) => { e.preventDefault(); setDragging(false); parse(e.dataTransfer.files?.[0]); }}
            className={`flex flex-col items-center gap-3 rounded-2xl border-2 border-dashed px-6 py-12 text-center transition-colors ${dragging ? "border-primary-400 bg-primary-50" : "border-slate-200"}`}
          >
            {parsing ? <Loader2 className="h-10 w-10 animate-spin text-primary-500" aria-hidden="true" /> : <UploadCloud className="h-10 w-10 text-slate-400" aria-hidden="true" />}
            <p className="text-base font-extrabold text-secondary">{parsing ? t("importPage.reading", { name: file?.name }) : t("importPage.drop")}</p>
            <div className="flex flex-wrap justify-center gap-2 text-xs font-bold text-slate-500">
              <span className="inline-flex items-center gap-1 rounded-full bg-emerald-50 px-2.5 py-1 text-emerald-700"><FileSpreadsheet className="h-3.5 w-3.5" aria-hidden="true" /> Excel .xlsx · CSV</span>
              <span className="inline-flex items-center gap-1 rounded-full bg-sky-50 px-2.5 py-1 text-sky-700"><FileText className="h-3.5 w-3.5" aria-hidden="true" /> Word .docx</span>
              <span className="inline-flex items-center gap-1 rounded-full bg-rose-50 px-2.5 py-1 text-rose-700"><FileType2 className="h-3.5 w-3.5" aria-hidden="true" /> PDF</span>
            </div>
            <button type="button" onClick={() => inputRef.current?.click()} disabled={parsing} className="btn-primary mt-2">
              {t("importPage.choose")}
            </button>
            <input
              ref={inputRef}
              type="file"
              accept=".xlsx,.csv,.txt,.docx,.pdf,application/pdf,text/csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet,application/vnd.openxmlformats-officedocument.wordprocessingml.document"
              className="sr-only"
              tabIndex={-1}
              aria-hidden="true"
              onChange={(e) => parse(e.target.files?.[0])}
            />
          </div>
          <ul className="mt-5 grid gap-2 text-xs text-slate-500 sm:grid-cols-3">
            <li className="rounded-xl bg-slate-50 p-3"><b className="text-slate-700">{t("importPage.tipExcelTitle")}</b><br />{t("importPage.tipExcel")}</li>
            <li className="rounded-xl bg-slate-50 p-3"><b className="text-slate-700">{t("importPage.tipWordTitle")}</b><br />{t("importPage.tipWord")}</li>
            <li className="rounded-xl bg-slate-50 p-3"><b className="text-slate-700">{t("importPage.tipPdfTitle")}</b><br />{t("importPage.tipPdf")}</li>
          </ul>
        </Panel>
      )}

      {/* Step 2: columns, options, preview */}
      {parsed && !result && (
        <div className="space-y-6">
          <Panel
            title={t("importPage.fileRead", { name: file?.name, count: parsed.rows.length })}
            description={t("importPage.mapText")}
            actions={(
              <div className="flex flex-wrap items-center gap-2">
                {parsed.sheets?.length > 1 && (
                  <select value={parsed.sheet || ""} onChange={(e) => parse(file, e.target.value)} className="input h-9 w-auto py-1 text-xs" aria-label={t("importPage.sheet")}>
                    {parsed.sheets.map((s) => <option key={s} value={s}>{s}</option>)}
                  </select>
                )}
                <button type="button" onClick={startOver} className="btn-outline btn-sm"><RotateCcw className="h-4 w-4" aria-hidden="true" /> {t("importPage.otherFile")}</button>
              </div>
            )}
            bodyClassName="p-5"
          >
            <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
              {parsed.columns.map((column) => (
                <div key={column} className={`rounded-xl border p-3 ${mapping[column] ? "border-primary-200 bg-primary-50/40" : "border-slate-200"}`}>
                  <p className="truncate text-xs font-extrabold text-slate-700" title={column}>{column}</p>
                  <p className="mb-2 truncate text-[11px] text-slate-400">{String(parsed.rows.find((r) => r[column] !== "" && r[column] != null)?.[column] ?? "—").slice(0, 60)}</p>
                  <select
                    value={mapping[column] || ""}
                    onChange={(e) => setMapping((m) => ({ ...m, [column]: e.target.value }))}
                    className="input h-9 py-1 text-xs"
                    aria-label={t("importPage.columnFor", { column })}
                  >
                    <option value="">{t("importPage.skipColumn")}</option>
                    {fields.map((f) => <option key={f.key} value={f.key}>{fieldLabel(f.key)}{f.required ? " *" : ""}</option>)}
                  </select>
                </div>
              ))}
            </div>
            {(missing.length > 0 || duplicates.length > 0) && (
              <p className="mt-4 flex items-start gap-2 rounded-xl bg-amber-50 px-3 py-2 text-xs font-semibold text-amber-900">
                <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
                {missing.length > 0 && t("importPage.missing", { fields: missing.map(fieldLabel).join(", ") })}
                {duplicates.length > 0 && ` ${t("importPage.duplicates", { fields: [...new Set(duplicates)].map(fieldLabel).join(", ") })}`}
              </p>
            )}
          </Panel>

          <Panel title={t("importPage.options")} bodyClassName="grid gap-5 p-5 md:grid-cols-2">
            <Field label={t("importPage.mode")}>
              <select value={options.mode} onChange={(e) => setOptions((o) => ({ ...o, mode: e.target.value }))} className="input">
                {["upsert", "create", "update", "delete"].map((m) => <option key={m} value={m}>{t(`importPage.modes.${m}`)}</option>)}
              </select>
            </Field>
            <Field label={t("importPage.matchBy")} hint={t("importPage.matchByHint")}>
              <select value={options.matchBy} onChange={(e) => setOptions((o) => ({ ...o, matchBy: e.target.value }))} className="input">
                {["sku", "slug", "name"].map((m) => <option key={m} value={m}>{t(`importPage.match.${m}`)}</option>)}
              </select>
            </Field>
            <Field label={t("importPage.defaultCategory")} hint={t("importPage.defaultCategoryHint")}>
              <select value={options.defaultCategory} onChange={(e) => setOptions((o) => ({ ...o, defaultCategory: e.target.value }))} className="input">
                <option value="">{t("importPage.noDefault")}</option>
                {(categories.data || []).map((c) => <option key={c.slug} value={c.slug}>{getText(c.name)}</option>)}
              </select>
            </Field>
            <div className="space-y-4">
              <Toggle checked={options.createCategories} onChange={(v) => setOptions((o) => ({ ...o, createCategories: v }))} label={t("importPage.createCategories")} description={t("importPage.createCategoriesText")} />
              <Toggle checked={options.hidden} onChange={(v) => setOptions((o) => ({ ...o, hidden: v }))} label={t("importPage.hidden")} description={t("importPage.hiddenText")} />
            </div>
          </Panel>

          <Panel title={t("importPage.preview", { count: Math.min(PREVIEW_ROWS, mappedRows.length), total: mappedRows.length })} bodyClassName="overflow-x-auto">
            <table className="w-full min-w-[40rem] text-start text-xs">
              <thead className="bg-slate-50 text-slate-500">
                <tr>
                  <th className="px-3 py-2 text-start font-bold">#</th>
                  {[...mapped].map((key) => <th key={key} className="px-3 py-2 text-start font-bold">{fieldLabel(key)}</th>)}
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {mappedRows.slice(0, PREVIEW_ROWS).map((row, i) => (
                  <tr key={i}>
                    <td className="px-3 py-2 text-slate-400">{i + 1}</td>
                    {[...mapped].map((key) => (
                      <td key={key} className="max-w-[16rem] truncate px-3 py-2 text-slate-700" title={String(row[key] ?? "")}>
                        {key === "image" || key === "images"
                          ? String(row[key] ?? "").split("\n").filter(Boolean).length > 0 && <span className="rounded bg-slate-100 px-1.5 py-0.5 font-semibold">{t("importPage.pictures", { count: String(row[key] ?? "").split("\n").filter(Boolean).length })}</span>
                          : String(row[key] ?? "")}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </Panel>

          <div className="sticky bottom-0 z-10 flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-slate-200 bg-white/95 p-4 shadow-lg backdrop-blur">
            <p className="text-sm text-slate-600">
              {progress
                ? t("importPage.progress", { done: progress.done, total: progress.total })
                : t("importPage.ready", { count: mappedRows.length })}
            </p>
            {progress && (
              <div className="h-2 min-w-40 flex-1 overflow-hidden rounded-full bg-slate-100" role="progressbar" aria-valuemin={0} aria-valuemax={progress.total} aria-valuenow={progress.done}>
                <div className="h-full bg-primary-500 transition-all" style={{ width: `${(progress.done / Math.max(1, progress.total)) * 100}%` }} />
              </div>
            )}
            <button type="button" onClick={runImport} disabled={Boolean(progress) || missing.length > 0 || duplicates.length > 0 || !mappedRows.length} className="btn-primary">
              {progress ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> : <UploadCloud className="h-4 w-4" aria-hidden="true" />}
              {t("importPage.import", { count: mappedRows.length })}
            </button>
          </div>
        </div>
      )}

      {/* Step 3: results */}
      {result && (
        <Panel
          title={t("importPage.resultTitle")}
          actions={(
            <div className="flex gap-2">
              <Link to="/admin/products?sort=id-desc" className="btn-outline btn-sm">{t("importPage.viewProducts")}</Link>
              <button type="button" onClick={startOver} className="btn-primary btn-sm">{t("importPage.another")}</button>
            </div>
          )}
          bodyClassName="p-5"
        >
          <div className="grid gap-3 sm:grid-cols-4">
            {[
              ...(options.mode === "delete" ? [["deleted", "text-rose-700 bg-rose-50"]] : [["created", "text-emerald-700 bg-emerald-50"], ["updated", "text-sky-700 bg-sky-50"]]),
              ["skipped", "text-slate-700 bg-slate-100"],
              ["failed", "text-rose-700 bg-rose-50"],
            ].map(([key, tone]) => (
              <div key={key} className={`rounded-2xl p-4 ${tone}`}>
                <p className="text-2xl font-black">{key === "failed" ? result.failed.length : result[key]}</p>
                <p className="text-xs font-bold">{t(`importPage.results.${key}`)}</p>
              </div>
            ))}
          </div>
          {result.error && <p className="mt-4 rounded-xl bg-rose-50 px-3 py-2 text-sm font-semibold text-rose-700">{result.error}</p>}
          {options.hidden && result.created > 0 && <p className="mt-4 text-sm text-slate-600">{t("importPage.hiddenNote")}</p>}
          {result.failed.length > 0 && (
            <ul className="mt-4 max-h-80 divide-y divide-slate-100 overflow-auto rounded-xl border border-slate-200 text-sm">
              {result.failed.map((f) => (
                <li key={f.row} className="flex items-start gap-2 px-3 py-2">
                  <XCircle className="mt-0.5 h-4 w-4 shrink-0 text-rose-500" aria-hidden="true" />
                  <span><b>{t("importPage.row", { n: f.row })}</b> · {f.message}</span>
                </li>
              ))}
            </ul>
          )}
          {result.failed.length === 0 && !result.error && (
            <p className="mt-4 flex items-center gap-2 text-sm font-semibold text-emerald-700"><CheckCircle2 className="h-4 w-4" aria-hidden="true" /> {t("importPage.allGood")}</p>
          )}
        </Panel>
      )}
    </div>
  );
}
