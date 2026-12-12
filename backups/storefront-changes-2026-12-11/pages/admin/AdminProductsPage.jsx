import { useEffect, useMemo, useState } from "react";
import { Link, useLocation } from "react-router-dom";
import { Plus, Pencil, Trash2, PackageSearch, ExternalLink, Zap, Star, TrendingUp, Download, Loader2, X, CheckSquare } from "lucide-react";
import useApi from "../../src/hooks/useApi";
import useUrlParams from "../../src/hooks/useUrlParams";
import api, { getErrorMessage } from "../../src/services/api";
import { useToast } from "../../src/context/ToastContext";
import { useConfirm } from "../../src/components/admin/ConfirmDialog";
import ProductImage from "../../src/components/ProductImage";
import {
  PageHeader, Panel, Toolbar, SearchBox, FilterSelect, StatusBadge, EmptyState, ErrorState, TableSkeleton, ListFooter,
} from "../../src/components/admin/AdminUI";
import { formatPrice, getCategoryLabel, getProductView, isStockTracked, productPath, toNumber, LOW_STOCK } from "../../src/utils/product";
import { categoryOptions } from "../../src/utils/categories";
import { formatNumber } from "../../src/utils/format";
import useLanguage from "../../src/i18n/useLanguage";
import { TranslationStatus } from "../../src/components/admin/TranslationEditor";

const PAGE_SIZE = 20;

const SORT_OPTIONS = ["id-desc", "id-asc", "updated", "name-asc", "price-asc", "price-desc", "stock-asc", "stock-desc", "sold-desc"];

export default function AdminProductsPage() {
  const toast = useToast();
  const confirm = useConfirm();
  const location = useLocation();
  const { t, lang } = useLanguage("admin");
  const { get, update } = useUrlParams({ page: "1", sort: "id-desc" });
  const [busy, setBusy] = useState(null);

  const page = Math.max(1, parseInt(get("page"), 10) || 1);
  const filters = {
    search: get("search"), category: get("category"), status: get("status"),
    stock: get("stock"), flag: get("flag"), translation: get("translation"), sort: get("sort"),
  };

  const query = new URLSearchParams({ page: String(page), limit: String(PAGE_SIZE) });
  Object.entries(filters).forEach(([key, value]) => { if (value) query.set(key, value); });
  const { data, total, loading, error, retry } = useApi(`/api/admin/products?${query}`);
  const categories = useApi("/api/admin/categories");

  const products = Array.isArray(data) ? data : [];
  const catOptions = useMemo(() => categoryOptions(categories.data), [categories.data, lang]); // eslint-disable-line react-hooks/exhaustive-deps
  const catLabel = useMemo(() => {
    const map = new Map();
    (categories.data || []).forEach((c) => map.set(c.slug, getCategoryLabel(c)));
    return map;
  }, [categories.data, lang]); // eslint-disable-line react-hooks/exhaustive-deps
  const filtered = Object.entries(filters).some(([key, value]) => value && key !== "sort");

  // Selection for bulk actions: ids on this page, or every product matching the filters
  const [selected, setSelected] = useState(() => new Set());
  const [allMatching, setAllMatching] = useState(false);
  const listKey = query.toString();
  useEffect(() => { setSelected(new Set()); setAllMatching(false); }, [listKey]);
  const pageIds = products.map((p) => p.id);
  const allOnPage = pageIds.length > 0 && pageIds.every((id) => selected.has(id));
  const toggleOne = (id) => setSelected((prev) => {
    const next = new Set(prev);
    if (next.has(id)) next.delete(id); else next.add(id);
    setAllMatching(false);
    return next;
  });
  const togglePage = () => {
    setAllMatching(false);
    setSelected(allOnPage ? new Set() : new Set(pageIds));
  };
  const filterQuery = Object.fromEntries(Object.entries(filters).filter(([key, value]) => value && key !== "sort"));
  const selectionCount = allMatching ? (total ?? 0) : selected.size;

  async function exportList(format) {
    try {
      const params = new URLSearchParams({ format, ...filterQuery });
      const res = await api.get(`/api/admin/products/export?${params}`, { responseType: "blob", timeout: 120000 });
      const url = URL.createObjectURL(res.data);
      const a = document.createElement("a");
      a.href = url;
      a.download = `trendjr-products.${format}`;
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch (err) {
      toast.error(getErrorMessage(err));
    }
  }

  const setFilter = (key) => (value) => update({ [key]: value, page: null });

  async function toggleVisibility(product) {
    const visible = product.is_active !== false;
    setBusy(product.id);
    try {
      await api.patch(`/api/products/${product.id}`, { is_active: !visible });
      toast.success(visible ? t("products.hidden") : t("products.shown"));
      retry();
    } catch (err) {
      toast.error(getErrorMessage(err));
    } finally {
      setBusy(null);
    }
  }

  async function remove(product) {
    const { title } = getProductView(product);
    const ok = await confirm({
      title: t("productForm.deleteTitle"),
      message: t("products.deleteText", { name: title }),
      confirmLabel: t("productForm.delete"),
      tone: "danger",
    });
    if (!ok) return;
    setBusy(product.id);
    try {
      await api.delete(`/api/products/${product.id}`);
      toast.success(t("productForm.deleted"));
      if (products.length === 1 && page > 1) update({ page: page - 1 });
      else retry();
    } catch (err) {
      toast.error(getErrorMessage(err));
    } finally {
      setBusy(null);
    }
  }

  return (
    <div>
      <PageHeader
        title={t("layout.nav.products")}
        description={total != null ? t(filtered ? "products.countFiltered" : "products.count", { count: total, formatted: formatNumber(total) }) : t("products.intro")}
        actions={(
          <div className="flex flex-wrap gap-2">
            <button type="button" onClick={() => exportList("xlsx")} className="btn-outline" title={t("bulk.exportHint")}><Download className="h-4 w-4" aria-hidden="true" /> {t("bulk.exportExcel")}</button>
            <button type="button" onClick={() => exportList("csv")} className="btn-outline">CSV</button>
            <Link to="/admin/import" className="btn-outline">{t("layout.nav.import")}</Link>
            <Link to="/admin/import-urls" className="btn-outline">{t("bulkUrl.addButton")}</Link>
            <Link to="/admin/products/new" className="btn-primary"><Plus className="h-4 w-4" aria-hidden="true" /> {t("productForm.add")}</Link>
          </div>
        )}
      />

      <Toolbar>
        <SearchBox value={filters.search} onSearch={setFilter("search")} placeholder={t("products.searchPlaceholder")} label={t("products.search")} />
        <FilterSelect label={t("productPage.category")} value={filters.category} onChange={setFilter("category")}
          options={[{ value: "none", label: t("productForm.noCategory") }, ...catOptions]} />
        <FilterSelect label={t("ui.status")} value={filters.status} onChange={setFilter("status")}
          options={[{ value: "active", label: t("status.visibility.active") }, { value: "inactive", label: t("status.visibility.hidden") }]} />
        <FilterSelect label={t("products.stock")} value={filters.stock} onChange={setFilter("stock")}
          options={[{ value: "in", label: t("status.stock.in") }, { value: "low", label: t("products.lowRange", { max: LOW_STOCK }) }, { value: "out", label: t("status.stock.out") }, { value: "untracked", label: t("status.stock.untracked") }]} />
        <FilterSelect label={t("products.show")} value={filters.flag} onChange={setFilter("flag")}
          options={[{ value: "featured", label: t("productPage.featured") }, { value: "best_seller", label: t("productPage.bestSeller") }, { value: "flash", label: t("productForm.flash") }, { value: "discounted", label: t("products.discounted") }]} />
        <FilterSelect label={t("categories.translations")} value={filters.translation} onChange={setFilter("translation")}
          options={[{ value: "missing", label: t("products.missingAny") }, { value: "missing-de", label: t("products.missingDe") }, { value: "missing-ar", label: t("products.missingAr") }, { value: "missing-fr", label: t("products.missingFr") }, { value: "missing-es", label: t("products.missingEs") }, { value: "complete", label: t("products.translationsComplete") }]} />
        <FilterSelect label={t("products.sort")} value={filters.sort} onChange={(v) => update({ sort: v, page: null })} options={SORT_OPTIONS.map((value) => ({ value, label: t(`products.sorts.${value}`) }))} allLabel={null} />
      </Toolbar>

      <Panel>
        {loading && !data ? (
          <TableSkeleton rows={8} cols={5} />
        ) : error && !data ? (
          <ErrorState message={error} onRetry={retry} />
        ) : products.length === 0 ? (
          <EmptyState
            icon={PackageSearch}
            title={filtered ? t("products.noMatch") : t("products.none")}
            message={filtered ? t("ui.tryAnother") : t("products.noneText")}
            action={filtered
              ? <Link to="/admin/products" className="btn-outline btn-sm">{t("ui.clearFilters")}</Link>
              : <Link to="/admin/products/new" className="btn-primary btn-sm"><Plus className="h-4 w-4" aria-hidden="true" /> {t("productForm.add")}</Link>}
          />
        ) : (
          <>
            <div className={`relative overflow-x-auto transition-opacity ${loading ? "opacity-60" : ""}`}>
              <table className="w-full min-w-[760px] text-sm">
                <caption className="sr-only">{t("layout.nav.products")}</caption>
                <thead className="bg-slate-50 text-start text-xs uppercase tracking-wide text-slate-500">
                  <tr>
                    <th scope="col" className="w-10 ps-4 py-3">
                      <input type="checkbox" checked={allOnPage} onChange={togglePage} aria-label={t("bulk.selectPage")} className="h-4 w-4 cursor-pointer accent-[var(--color-primary-500)]" />
                    </th>
                    <th scope="col" className="min-w-72 px-4 py-3 font-bold">{t("orderDetail.product")}</th>
                    <th scope="col" className="px-4 py-3 font-bold">{t("categories.translations")}</th>
                    <th scope="col" className="px-4 py-3 font-bold">{t("productPage.category")}</th>
                    <th scope="col" className="px-4 py-3 text-end font-bold">{t("products.price")}</th>
                    <th scope="col" className="px-4 py-3 text-end font-bold">{t("products.stock")}</th>
                    <th scope="col" className="px-4 py-3 font-bold">{t("ui.status")}</th>
                    <th scope="col" className="px-4 py-3 text-end font-bold"><span className="sr-only">{t("ui.actions")}</span></th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {products.map((product) => {
                    const view = getProductView(product);
                    const visible = product.is_active !== false;
                    const slug = product.category_slug;
                    return (
                      <tr key={product.id} className={`align-middle hover:bg-slate-50/60 ${allMatching || selected.has(product.id) ? "bg-primary-50/50" : ""}`}>
                        <td className="w-10 ps-4 py-3">
                          <input type="checkbox" checked={allMatching || selected.has(product.id)} onChange={() => toggleOne(product.id)} aria-label={t("bulk.selectOne", { name: view.title })} className="h-4 w-4 cursor-pointer accent-[var(--color-primary-500)]" />
                        </td>
                        <td className="px-4 py-3">
                          <div className="flex items-center gap-3">
                            <ProductImage src={view.image} fallbackSrc={view.imageFallback} alt="" className="h-12 w-12 shrink-0 rounded-xl" />
                            <div className="min-w-0">
                              <Link
                                to={`/admin/products/${product.id}/edit`}
                                state={{ from: location.search }}
                                className="line-clamp-1 font-bold text-secondary hover:text-primary-600"
                              >
                                {view.title}
                              </Link>
                              <p className="mt-0.5 flex flex-wrap items-center gap-x-2 text-xs text-slate-400">
                                <span>#{product.id}</span>
                                {product.sku && <span dir="ltr">{t("productPage.sku")} {product.sku}</span>}
                                {product.featured && <span className="inline-flex items-center gap-0.5 font-semibold text-amber-600"><Star className="h-3 w-3 fill-current" aria-hidden="true" />{t("productPage.featured")}</span>}
                                {product.best_seller && <span className="inline-flex items-center gap-0.5 font-semibold text-orange-600"><TrendingUp className="h-3 w-3" aria-hidden="true" />{t("productPage.bestSeller")}</span>}
                                {product.flash_sale && <span className="inline-flex items-center gap-0.5 font-semibold text-amber-600"><Zap className="h-3 w-3 fill-current" aria-hidden="true" />{t("product.flash")}</span>}
                              </p>
                            </div>
                          </div>
                        </td>
                        <td className="px-4 py-3"><TranslationStatus value={product.name} /></td>
                        <td className="px-4 py-3 text-slate-600">
                          {slug ? (catLabel.get(slug) || slug) : <span className="text-slate-400">—</span>}
                        </td>
                        <td className="px-4 py-3 text-end tabular-nums">
                          <span className="font-bold text-secondary">{formatPrice(view.price)}</span>
                          {view.oldPrice > 0 && <span className="block text-xs text-slate-400 line-through">{formatPrice(view.oldPrice)}</span>}
                        </td>
                        <td className="px-4 py-3 text-end tabular-nums">
                          {isStockTracked(product) ? (
                            <span className={toNumber(product.stock) <= 0 ? "font-bold text-rose-600" : toNumber(product.stock) <= LOW_STOCK ? "font-bold text-amber-600" : "text-slate-700"}>
                              {formatNumber(Math.max(0, toNumber(product.stock)))}
                            </span>
                          ) : (
                            <span className="text-xs text-slate-400" title={t("products.untrackedHint")}>{t("status.stock.untracked")}</span>
                          )}
                        </td>
                        <td className="px-4 py-3">
                          <StatusBadge kind="visibility" status={visible ? "active" : "hidden"} />
                        </td>
                        <td className="px-4 py-3">
                          <div className="flex items-center justify-end gap-1">
                            {visible && (
                              <a href={productPath(product)} target="_blank" rel="noreferrer" className="grid h-9 w-9 place-items-center rounded-lg text-slate-400 hover:bg-slate-100 hover:text-slate-700" title={t("productForm.viewInStore")} aria-label={t("products.viewNamed", { name: view.title })}>
                                <ExternalLink className="h-4 w-4" aria-hidden="true" />
                              </a>
                            )}
                            <button
                              type="button"
                              onClick={() => toggleVisibility(product)}
                              disabled={busy === product.id}
                              className="btn-outline btn-sm px-3"
                            >
                              {visible ? t("ui.hide") : t("ui.show")}
                            </button>
                            <Link
                              to={`/admin/products/${product.id}/edit`}
                              state={{ from: location.search }}
                              className="grid h-9 w-9 place-items-center rounded-lg text-slate-500 hover:bg-primary-50 hover:text-primary-600"
                              aria-label={t("ui.editNamed", { name: view.title })}
                              title={t("ui.edit")}
                            >
                              <Pencil className="h-4 w-4" aria-hidden="true" />
                            </Link>
                            <button
                              type="button"
                              onClick={() => remove(product)}
                              disabled={busy === product.id}
                              className="grid h-9 w-9 place-items-center rounded-lg text-slate-400 hover:bg-rose-50 hover:text-rose-600 disabled:opacity-40"
                              aria-label={t("ui.deleteNamed", { name: view.title })}
                              title={t("ui.delete")}
                            >
                              <Trash2 className="h-4 w-4" aria-hidden="true" />
                            </button>
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
            {allOnPage && !allMatching && (total ?? 0) > pageIds.length && (
              <div className="border-t border-slate-100 bg-primary-50/60 px-4 py-2 text-center text-xs text-slate-600">
                {t("bulk.pageSelected", { count: pageIds.length })}{" "}
                <button type="button" onClick={() => setAllMatching(true)} className="font-bold text-primary-600 hover:underline">{t("bulk.selectAll", { count: total, formatted: formatNumber(total) })}</button>
              </div>
            )}
            <ListFooter page={page} pageSize={PAGE_SIZE} total={total ?? 0} shown={products.length} onPage={(p) => update({ page: p }, { push: true })} />
          </>
        )}
      </Panel>

      {selectionCount > 0 && (
        <BulkBar
          count={selectionCount}
          ids={allMatching ? null : [...selected]}
          query={allMatching ? filterQuery : null}
          categories={catOptions}
          onClear={() => { setSelected(new Set()); setAllMatching(false); }}
          onDone={() => { setSelected(new Set()); setAllMatching(false); retry(); }}
        />
      )}
    </div>
  );
}

const ACTIONS = ["activate", "deactivate", "feature", "unfeature", "bestSellerOn", "bestSellerOff", "flashOn", "flashOff", "setCategory", "setStock", "priceChange", "saleStart", "saleEnd", "translateMissing", "seoFill", "delete"];
const NEEDS_NUMBER = { setStock: { min: 0, max: 1000000, step: 1, def: 10 }, priceChange: { min: -90, max: 500, step: 1, def: 10 }, saleStart: { min: 1, max: 90, step: 1, def: 20 } };

// Sticky bar with the bulk actions for the selected products
function BulkBar({ count, ids, query, categories, onClear, onDone }) {
  const { t } = useLanguage("admin");
  const toast = useToast();
  const confirm = useConfirm();
  const [action, setAction] = useState("");
  const [value, setValue] = useState("");
  const [busy, setBusy] = useState(false);
  const number = NEEDS_NUMBER[action];

  function choose(next) {
    setAction(next);
    setValue(NEEDS_NUMBER[next] ? String(NEEDS_NUMBER[next].def) : "");
  }

  async function apply() {
    if (!action) return;
    const risky = ["delete", "priceChange", "saleStart", "saleEnd", "setCategory", "setStock", "translateMissing", "seoFill"].includes(action);
    if (risky) {
      const ok = await confirm({
        title: t(`bulk.actions.${action}`),
        message: t(`bulk.confirm.${action}`, { count, value }),
        confirmLabel: t("bulk.apply"),
        tone: action === "delete" ? "danger" : undefined,
      });
      if (!ok) return;
    }
    setBusy(true);
    try {
      const body = { action, ...(ids ? { ids } : { query }) };
      if (number) body.value = Number(value);
      if (action === "setCategory") body.value = value;
      // Translating many products can take minutes; other actions are one database write
      const long = action === "translateMissing" || action === "seoFill";
      const res = await api.post("/api/admin/products/bulk", body, { timeout: long ? 600000 : 120000 });
      if (long && typeof res.data.filled === "number") {
        toast.success(t("bulk.localizeDone", { count: res.data.modified, products: res.data.modified, fields: res.data.filled }));
      } else {
        toast.success(t("bulk.done", { count: res.data.modified }));
      }
      setAction("");
      onDone();
    } catch (err) {
      toast.error(getErrorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="sticky bottom-3 z-30 mt-4 flex flex-wrap items-center gap-3 rounded-2xl border border-slate-200 bg-white/95 p-3 shadow-xl backdrop-blur">
      <span className="inline-flex items-center gap-2 rounded-xl bg-primary-50 px-3 py-2 text-sm font-extrabold text-primary-700">
        <CheckSquare className="h-4 w-4" aria-hidden="true" /> {t("bulk.selected", { count, formatted: formatNumber(count) })}
      </span>
      <select value={action} onChange={(e) => choose(e.target.value)} className="input h-10 w-auto min-w-48 py-1.5 text-sm" aria-label={t("bulk.action")}>
        <option value="">{t("bulk.chooseAction")}</option>
        {ACTIONS.map((a) => <option key={a} value={a}>{t(`bulk.actions.${a}`)}</option>)}
      </select>
      {number && (
        <label className="flex items-center gap-2 text-sm text-slate-600">
          <input type="number" value={value} onChange={(e) => setValue(e.target.value)} min={number.min} max={number.max} step={number.step} className="input h-10 w-28 py-1.5" aria-label={t(`bulk.valueLabel.${action}`)} />
          {action !== "setStock" && "%"}
        </label>
      )}
      {action === "setCategory" && (
        <select value={value} onChange={(e) => setValue(e.target.value)} className="input h-10 w-auto max-w-64 py-1.5 text-sm" aria-label={t("productPage.category")}>
          <option value="">{t("productForm.noCategory")}</option>
          {categories.map((c) => <option key={c.value} value={c.value}>{c.label}</option>)}
        </select>
      )}
      <button type="button" onClick={apply} disabled={!action || busy || (number && value === "")} className={action === "delete" ? "btn-primary bg-rose-600 hover:bg-rose-700" : "btn-primary"}>
        {busy && <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />} {t("bulk.apply")}
      </button>
      <button type="button" onClick={onClear} className="ms-auto grid h-9 w-9 place-items-center rounded-lg text-slate-500 hover:bg-slate-100" aria-label={t("bulk.clear")} title={t("bulk.clear")}>
        <X className="h-4 w-4" aria-hidden="true" />
      </button>
    </div>
  );
}
