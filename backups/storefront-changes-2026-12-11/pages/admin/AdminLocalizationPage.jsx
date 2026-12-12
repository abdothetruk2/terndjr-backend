import React, { useEffect, useMemo, useState } from "react";
import { Check, Coins, ExternalLink, Globe2, Languages, Loader2, Lock, RefreshCw, Save, Undo2 } from "lucide-react";
import api, { getErrorMessage } from "../../src/services/api";
import { PageHeader, Panel, Toggle, ErrorState } from "../../src/components/admin/AdminUI";
import { useToast } from "../../src/context/ToastContext";
import useLanguage from "../../src/i18n/useLanguage";
import { languageInfo } from "../../src/i18n/languages";
import { BASE_CURRENCY, convertPrice, updateRates } from "../../src/currency";
import useStoreLocalization, { currencySymbol, displayNames, withMain } from "../../src/components/admin/useStoreLocalization";
import { formatDateTime } from "../../src/utils/format";

// Admin > Currency & language: the store's main language and currency (what new visitors
// see first) and the ones shoppers can switch to. Saved in settings.localization
// (PUT /api/admin/settings). Prices stay stored in the base currency (EUR).

const SAMPLE_PRICE = 49.99;
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

// One choice in a radio group, drawn as a card
function ChoiceCard({ name, value, checked, onChange, title, subtitle, badge, extra, warning }) {
  return (
    <label className={`relative flex cursor-pointer items-start gap-3 rounded-xl border p-3 transition-colors focus-within:outline-2 focus-within:outline-offset-2 focus-within:outline-primary-500 ${
      checked ? "border-primary-400 bg-primary-50/60 ring-1 ring-primary-200" : "border-slate-200 bg-white hover:border-slate-300"
    }`}>
      <input type="radio" name={name} value={value} checked={checked} onChange={() => onChange(value)} className="sr-only" />
      <span className={`grid h-9 min-w-9 shrink-0 place-items-center rounded-lg px-1.5 text-xs font-black ${checked ? "bg-primary-500 text-white" : "bg-slate-100 text-slate-600"}`} dir="ltr">{badge}</span>
      <span className="min-w-0 flex-1">
        <span className="block truncate text-sm font-bold text-secondary">{title}</span>
        {subtitle && <span className="block truncate text-xs text-slate-500">{subtitle}</span>}
        {extra && <span className={`mt-0.5 block truncate text-[11px] ${warning ? "font-semibold text-amber-700" : "text-slate-400"}`} dir={warning ? undefined : "ltr"}>{extra}</span>}
      </span>
      {checked && <Check className="h-4 w-4 shrink-0 text-primary-600" aria-hidden="true" />}
    </label>
  );
}

// An on/off chip for the "shoppers can pick" lists; the main one can't be turned off
function OfferChip({ label, title, checked, locked, lockedLabel, onChange }) {
  return (
    <label
      title={locked ? lockedLabel : title}
      className={`inline-flex items-center gap-1.5 rounded-full border px-3 py-1.5 text-xs font-bold transition-colors focus-within:outline-2 focus-within:outline-offset-2 focus-within:outline-primary-500 ${
        checked ? "border-primary-300 bg-primary-50 text-primary-700" : "border-slate-200 bg-white text-slate-500 hover:border-slate-300"
      } ${locked ? "cursor-not-allowed" : "cursor-pointer"}`}
    >
      <input type="checkbox" checked={checked} disabled={locked} onChange={(e) => onChange(e.target.checked)} className="sr-only" aria-label={title} />
      {locked ? <Lock className="h-3 w-3" aria-hidden="true" /> : checked ? <Check className="h-3 w-3" aria-hidden="true" /> : <span className="h-3 w-3 rounded-full border border-slate-300" aria-hidden="true" />}
      <span dir="ltr">{label}</span>
      {locked && <span className="sr-only">{lockedLabel}</span>}
    </label>
  );
}

export default function AdminLocalizationPage() {
  const { t, locale, currency } = useLanguage("admin");
  const toast = useToast();
  const { saved, options, error, saving, load, save } = useStoreLocalization();
  const [draft, setDraft] = useState(null);
  const [refreshing, setRefreshing] = useState(false);

  useEffect(() => { if (saved) setDraft(saved); }, [saved]);

  const languageName = useMemo(() => displayNames(locale, "language"), [locale]);
  const currencyName = useMemo(() => displayNames(locale, "currency"), [locale]);
  // A short symbol for each currency's badge; its code when the symbol is shared ($: USD, CAD, AUD)
  const badges = useMemo(() => {
    const symbols = Object.fromEntries(options.currencies.map((code) => [code, currencySymbol(code, locale)]));
    const shared = (symbol) => Object.values(symbols).filter((s) => s === symbol).length > 1;
    return Object.fromEntries(Object.entries(symbols).map(([code, symbol]) => [code, symbol !== code && symbol.length <= 3 && !shared(symbol) ? symbol : code]));
  }, [options.currencies, locale]);
  const rates = currency.rates || {};

  if (error && !draft) return <div className="card"><ErrorState message={error} onRetry={load} /></div>;
  if (!draft) return <div className="grid min-h-[50vh] place-items-center"><Loader2 className="h-8 w-8 animate-spin text-primary-500" aria-label={t("localization.loading")} /></div>;

  const dirty = !same(withMain(saved), withMain(draft));
  const update = (patch) => setDraft((d) => withMain({ ...d, ...patch }));
  const toggle = (key, code, on) => setDraft((d) => {
    const list = on ? [...new Set([...d[key], code])] : d[key].filter((c) => c !== code);
    const order = key === "languages" ? options.languages : options.currencies;
    return { ...d, [key]: order.filter((c) => list.includes(c)) };
  });

  async function submit() {
    try {
      await save(draft);
      toast.success(t("localization.saved"));
    } catch (err) {
      toast.error(err.message);
    }
  }

  async function refreshRates() {
    setRefreshing(true);
    try {
      const res = await api.post("/api/admin/currency/refresh");
      updateRates(res.data);
      toast.success(t("localization.ratesRefreshed"));
    } catch (err) {
      toast.error(getErrorMessage(err));
    } finally {
      setRefreshing(false);
    }
  }

  const rateText = (code) => {
    if (code === BASE_CURRENCY) return t("localization.baseCurrency");
    if (!rates[code]) return t("localization.noRate");
    const value = new Intl.NumberFormat(locale, { maximumFractionDigits: rates[code] >= 100 ? 2 : 4 }).format(rates[code]);
    return t("localization.rate", { base: BASE_CURRENCY, value: `${value} ${code}` });
  };

  // The preview: in the main language's number format and the main currency
  const mainInfo = languageInfo(draft.defaultLanguage);
  const previewCurrency = rates[draft.defaultCurrency] ? draft.defaultCurrency : BASE_CURRENCY;
  let samplePrice = "";
  try {
    samplePrice = new Intl.NumberFormat(mainInfo.locale, { style: "currency", currency: previewCurrency }).format(convertPrice(SAMPLE_PRICE, previewCurrency));
  } catch {
    samplePrice = `${convertPrice(SAMPLE_PRICE, previewCurrency)} ${previewCurrency}`;
  }
  const offeredCurrencies = draft.currencies.filter((code) => rates[code]);

  return (
    <div className="max-w-6xl">
      <PageHeader
        title={t("layout.nav.localization")}
        description={t("localization.intro")}
        actions={(
          <div className="flex flex-wrap items-center gap-2">
            {dirty && <span className="rounded-full bg-amber-100 px-2.5 py-1 text-xs font-bold text-amber-800">{t("appearance.unsaved")}</span>}
            <a href="/" target="_blank" rel="noopener noreferrer" className="btn-outline btn-sm"><ExternalLink className="h-4 w-4" aria-hidden="true" /> {t("localization.openStore")}</a>
            <button type="button" onClick={() => setDraft(saved)} disabled={!dirty || saving} className="btn-outline btn-sm"><Undo2 className="h-4 w-4" aria-hidden="true" /> {t("appearance.discard")}</button>
            <button type="button" onClick={submit} disabled={!dirty || saving} className="btn-primary btn-sm">
              {saving ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> : <Save className="h-4 w-4" aria-hidden="true" />} {t("appearance.save")}
            </button>
          </div>
        )}
      />

      <div className="grid items-start gap-4 xl:grid-cols-3">
        <div className="space-y-4 xl:col-span-2">
          {/* Language */}
          <Panel
            title={<span className="flex items-center gap-2.5"><Languages className="h-5 w-5 text-primary-600" aria-hidden="true" /> {t("localization.languageTitle")}</span>}
            description={t("localization.languageText")}
            bodyClassName="space-y-5 p-5"
          >
            <fieldset>
              <legend className="mb-1 text-xs font-bold text-slate-600">{t("localization.mainLanguage")}</legend>
              <p className="mb-2.5 text-xs text-slate-400">{t("localization.mainLanguageHint")}</p>
              <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
                {options.languages.map((code) => {
                  const info = languageInfo(code);
                  const translated = languageName(code);
                  return (
                    <ChoiceCard
                      key={code}
                      name="main-language"
                      value={code}
                      checked={draft.defaultLanguage === code}
                      onChange={(defaultLanguage) => update({ defaultLanguage })}
                      badge={info.short}
                      title={info.name}
                      subtitle={translated !== info.name ? translated : ""}
                    />
                  );
                })}
              </div>
            </fieldset>

            <fieldset>
              <legend className="mb-1 text-xs font-bold text-slate-600">{t("localization.languages")}</legend>
              <p className="mb-2.5 text-xs text-slate-400">{t("localization.languagesHint")}</p>
              <div className="flex flex-wrap gap-2">
                {options.languages.map((code) => (
                  <OfferChip
                    key={code}
                    label={`${languageInfo(code).short} · ${languageInfo(code).name}`}
                    title={languageName(code)}
                    checked={draft.languages.includes(code)}
                    locked={draft.defaultLanguage === code}
                    lockedLabel={t("localization.alwaysOnLanguage")}
                    onChange={(on) => toggle("languages", code, on)}
                  />
                ))}
              </div>
            </fieldset>

            <div className="rounded-xl bg-slate-50 p-4">
              <Toggle
                checked={draft.detectLanguage}
                onChange={(detectLanguage) => update({ detectLanguage })}
                label={t("localization.detect")}
                description={t("localization.detectHint")}
              />
            </div>
          </Panel>

          {/* Currency */}
          <Panel
            title={<span className="flex items-center gap-2.5"><Coins className="h-5 w-5 text-primary-600" aria-hidden="true" /> {t("localization.currencyTitle")}</span>}
            description={t("localization.currencyText", { base: BASE_CURRENCY })}
            actions={(
              <button type="button" onClick={refreshRates} disabled={refreshing} className="btn-outline btn-sm">
                <RefreshCw className={`h-4 w-4 ${refreshing ? "animate-spin" : ""}`} aria-hidden="true" /> {t("localization.refreshRates")}
              </button>
            )}
            bodyClassName="space-y-5 p-5"
          >
            <fieldset>
              <legend className="mb-1 text-xs font-bold text-slate-600">{t("localization.mainCurrency")}</legend>
              <p className="mb-2.5 text-xs text-slate-400">{t("localization.mainCurrencyHint")}</p>
              <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
                {options.currencies.map((code) => {
                  return (
                    <ChoiceCard
                      key={code}
                      name="main-currency"
                      value={code}
                      checked={draft.defaultCurrency === code}
                      onChange={(defaultCurrency) => update({ defaultCurrency })}
                      badge={badges[code]}
                      title={`${code} · ${currencyName(code)}`}
                      extra={rateText(code)}
                      warning={!rates[code]}
                    />
                  );
                })}
              </div>
            </fieldset>

            <fieldset>
              <div className="mb-1 flex items-center justify-between gap-3">
                <legend className="text-xs font-bold text-slate-600">{t("localization.currencies")}</legend>
                <span className="flex gap-1.5">
                  <button type="button" onClick={() => update({ currencies: [...options.currencies] })} className="text-xs font-bold text-primary-600 hover:underline">{t("localization.all")}</button>
                  <span className="text-xs text-slate-300" aria-hidden="true">·</span>
                  <button type="button" onClick={() => update({ currencies: [draft.defaultCurrency] })} className="text-xs font-bold text-primary-600 hover:underline">{t("localization.onlyMain")}</button>
                </span>
              </div>
              <p className="mb-2.5 text-xs text-slate-400">{t("localization.currenciesHint")}</p>
              <div className="flex flex-wrap gap-2">
                {options.currencies.map((code) => (
                  <OfferChip
                    key={code}
                    label={code}
                    title={currencyName(code)}
                    checked={draft.currencies.includes(code)}
                    locked={draft.defaultCurrency === code}
                    lockedLabel={t("localization.alwaysOnCurrency")}
                    onChange={(on) => toggle("currencies", code, on)}
                  />
                ))}
              </div>
            </fieldset>

            <p className="text-xs text-slate-400">
              {currency.updatedAt ? t("localization.ratesUpdated", { time: formatDateTime(currency.updatedAt) }) : t("localization.ratesUnknown")}
            </p>
          </Panel>
        </div>

        {/* What new visitors see */}
        <Panel
          className="xl:sticky xl:top-4"
          title={<span className="flex items-center gap-2.5"><Globe2 className="h-5 w-5 text-primary-600" aria-hidden="true" /> {t("localization.preview")}</span>}
          description={t("localization.previewText")}
          bodyClassName="space-y-4 p-5"
        >
          <div className="overflow-hidden rounded-2xl border border-slate-200" dir={mainInfo.dir}>
            <div className="flex items-center justify-between gap-2 border-b border-slate-100 bg-white px-3 py-2.5">
              <span className="h-2.5 w-16 rounded-full bg-slate-200" aria-hidden="true" />
              <span className="flex items-center gap-1.5">
                <span className="inline-flex items-center gap-1 rounded-lg bg-slate-100 px-2 py-1 text-[11px] font-bold text-slate-700" dir="ltr"><Globe2 className="h-3 w-3" aria-hidden="true" /> {mainInfo.short}</span>
                <span className="inline-flex items-center gap-1 rounded-lg bg-slate-100 px-2 py-1 text-[11px] font-bold text-slate-700" dir="ltr">{currencySymbol(previewCurrency, locale) !== previewCurrency && <span className="text-slate-400">{currencySymbol(previewCurrency, locale)}</span>} {previewCurrency}</span>
              </span>
            </div>
            <div className="flex items-center gap-3 bg-slate-50 p-3">
              <span className="h-14 w-14 shrink-0 rounded-xl bg-gradient-to-br from-primary-100 to-primary-200" aria-hidden="true" />
              <span className="min-w-0 flex-1">
                <span className="block h-2.5 w-24 rounded-full bg-slate-200" aria-hidden="true" />
                <span className="mt-2 block text-lg font-black text-secondary" dir="ltr">{samplePrice}</span>
              </span>
            </div>
          </div>
          {previewCurrency !== draft.defaultCurrency && (
            <p className="rounded-xl bg-amber-50 px-3 py-2 text-xs font-semibold text-amber-800">{t("localization.noRateMain", { code: draft.defaultCurrency, base: BASE_CURRENCY })}</p>
          )}
          <p className="text-xs text-slate-500">{t("localization.samplePrice", { price: `${SAMPLE_PRICE} ${BASE_CURRENCY}` })}</p>

          <dl className="space-y-3 text-xs">
            <div>
              <dt className="mb-1.5 font-bold text-slate-600">{t("localization.languageMenu", { count: draft.languages.length })}</dt>
              <dd className="flex flex-wrap gap-1.5">
                {draft.languages.length < 2
                  ? <span className="text-slate-400">{t("localization.menuHidden")}</span>
                  : draft.languages.map((code) => <span key={code} className={`rounded-md px-2 py-0.5 font-bold ${code === draft.defaultLanguage ? "bg-secondary text-white" : "bg-slate-100 text-slate-600"}`}>{languageInfo(code).short}</span>)}
              </dd>
            </div>
            <div>
              <dt className="mb-1.5 font-bold text-slate-600">{t("localization.currencyMenu", { count: offeredCurrencies.length })}</dt>
              <dd className="flex flex-wrap gap-1.5" dir="ltr">
                {offeredCurrencies.length < 2
                  ? <span className="text-slate-400">{t("localization.menuHidden")}</span>
                  : offeredCurrencies.map((code) => <span key={code} className={`rounded-md px-2 py-0.5 font-bold ${code === draft.defaultCurrency ? "bg-secondary text-white" : "bg-slate-100 text-slate-600"}`}>{code}</span>)}
              </dd>
            </div>
          </dl>
          <p className="border-t border-slate-100 pt-3 text-xs text-slate-400">{t("localization.visitorChoice")}</p>
        </Panel>
      </div>
    </div>
  );
}
