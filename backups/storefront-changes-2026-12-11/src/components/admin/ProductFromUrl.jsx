import React, { useId, useRef, useState } from 'react';
import { Check, ChevronDown, ClipboardPaste, ExternalLink, Globe, ImageOff, Loader2, Plus, Search, TriangleAlert } from 'lucide-react';
import api, { getErrorMessage } from '../../services/api';
import { useToast } from '../../context/ToastContext';
import { LANGUAGES } from '../../i18n/languages';
import useLanguage from '../../i18n/useLanguage';
import { formatPrice } from '../../utils/product';
import { copyFromUrl, isWebUrl } from './ImageField';
import { MAX_GALLERY_IMAGES } from './GalleryField';
import { AUTO_KEY, LANGS, useAiStatus } from './TranslationEditor';
import { GoogleLogo } from '../SocialButtonFace';
import { cleanWords, googleUrl, searchGoogle, searchWordsFor, useGoogleSearchStatus } from './googleSearch';

// "Fill from a product page" in the product form: paste a product's link on another shop
// (or AliExpress), the server reads the page (POST /api/admin/products/from-url) and the
// admin ticks what to use. Fields that already have text start unticked. Prices arrive in
// the page's currency and in the store's base currency (what the form uses). Photos are
// copied into the store one by one; the first becomes the main image when there is none.
// Text goes into the page's language; with auto-translate on, the other languages are
// drafted from it (English text is translated by the TranslationEditor itself).
// Ratings and reviews are never read.
// No link at hand: "Find the product on Google" searches the product's name (with a search
// service from Admin > Sign-in & services; else Google opens in a new tab), and "Use this
// page" reads the page that was picked.
// A shop that refuses the store's reader (bot check, error 400/403…): the admin pastes the
// page's code from their own browser (view source) and the server reads that instead
// (POST /api/admin/products/from-html); the link above, if any, gives the photos' addresses.
// "Shopify advanced" (collapsed under the link): a myshopify domain and/or Admin API token
// for this one import only — sent with the read request, never saved (the permanent pair
// lives in Admin > Sign-in & services > Shopify).
//
//   form             the product form values (to see what is filled in)
//   onApply(changes) { lang, name?, description?, brand?, sku?, price?, old_price? }
//   onPhoto(path)    one copied photo
//   onTranslations({ [lang]: { name?, description? } }) -> number of fields filled
//   onBusy(bool)     true while photos are copied (saving waits)

const FIELDS = ['name', 'description', 'brand', 'sku', 'price', 'oldPrice'];
const MAX_PASTED_CHARS = 32 * 1000 * 1000; // as the server (productFromUrlController.js)

const isEmpty = (value) => !String(value ?? '').trim();

// What the form already holds for a field (in the chosen text language)
function currentValue(form, field, lang) {
  if (field === 'name' || field === 'description') return form[field]?.[lang];
  if (field === 'price') return form.price;
  if (field === 'oldPrice') return form.old_price;
  return form[field];
}

// Which of the found fields can be used (a price needs its base-currency value)
function usable(found, field) {
  if (field === 'price' || field === 'oldPrice') return typeof found[field]?.base === 'number' && found[field].base > 0;
  return !isEmpty(found[field]);
}

// "Price, Brand and SKU" in the admin's language
function listText(items, locale) {
  try {
    return new Intl.ListFormat(locale, { type: 'conjunction' }).format(items);
  } catch {
    return items.join(', ');
  }
}

function moneyText(amount, currency, locale) {
  try {
    return new Intl.NumberFormat(locale, { style: 'currency', currency }).format(amount);
  } catch {
    return `${amount} ${currency || ''}`.trim();
  }
}

export default function ProductFromUrl({ form, defaultOpen = true, onApply, onPhoto, onTranslations, onBusy }) {
  const { t, locale, lang: uiLang } = useLanguage('admin');
  const toast = useToast();
  const ai = useAiStatus();
  const google = useGoogleSearchStatus();
  const baseId = useId();
  const resultRef = useRef(null);
  const [open, setOpen] = useState(defaultOpen);
  const [url, setUrl] = useState('');
  const [reading, setReading] = useState(false);
  const [error, setError] = useState('');
  const [errorFrom, setErrorFrom] = useState('url'); // 'url' | 'code': which reading failed
  const [pasteOpen, setPasteOpen] = useState(false);
  const pastedRef = useRef(''); // the pasted page code (kept out of the box: it can be megabytes)
  const pasteBoxRef = useRef(null);
  const [pastedSize, setPastedSize] = useState(0);
  const [found, setFound] = useState(null); // the server's answer
  const [picked, setPicked] = useState({}); // field -> ticked
  const [photos, setPhotos] = useState([]); // the ticked photo addresses, in page order
  const [broken, setBroken] = useState(() => new Set()); // previews that did not load
  const [textLang, setTextLang] = useState('en');
  const [progress, setProgress] = useState(null); // { done, total } while photos are copied
  const [query, setQuery] = useState(null); // Google search words; null: the product's name
  const [web, setWeb] = useState(null); // Google's answer: { q, page, more, results }
  const [webLoading, setWebLoading] = useState(false);
  const [webError, setWebError] = useState('');
  // Advanced Shopify scrape for this one import (never saved, never stored in the browser):
  // a myshopify domain and/or an Admin API token typed here wins over the saved settings
  const [shopAdvOpen, setShopAdvOpen] = useState(false);
  const [shopStore, setShopStore] = useState('');
  const [shopKey, setShopKey] = useState('');
  const shopifyBody = () => ({
    ...(shopStore.trim() ? { shopifyStore: shopStore.trim() } : {}),
    ...(shopKey.trim() ? { shopifyKey: shopKey.trim() } : {}),
  });
  const busy = reading || progress !== null;
  const suggested = searchWordsFor(form, uiLang);
  const words = cleanWords(query ?? suggested.q);

  // Room for photos in this product: the main image (if empty) and the gallery
  const room = (isEmpty(form.image) ? 1 : 0) + Math.max(0, MAX_GALLERY_IMAGES - form.images.length);

  function fail(message, from) {
    setError(message);
    setErrorFrom(from);
  }

  // Shows what the server found on a page (request: the from-url or from-html call)
  // -> true when something was found
  async function load(request, from) {
    setReading(true);
    setError('');
    setFound(null);
    try {
      const res = await request();
      const data = res.data || {};
      data.images = Array.isArray(data.images) ? data.images : [];
      const lang = LANGS.includes(data.language) ? data.language : 'en';
      setTextLang(lang);
      // Ticked: what was found, unless the form already has it
      setPicked(Object.fromEntries(FIELDS.map((field) => [field, usable(data, field) && isEmpty(currentValue(form, field, lang))])));
      setPhotos(data.images.slice(0, room));
      setBroken(new Set());
      setFound(data);
      setTimeout(() => resultRef.current?.focus(), 0);
      return true;
    } catch (err) {
      fail(getErrorMessage(err), from);
      return false;
    } finally {
      setReading(false);
    }
  }

  async function read(address = url.trim()) {
    if (busy) return;
    if (!isWebUrl(address)) {
      fail(t('fromPage.badUrl'), 'url');
      return;
    }
    await load(() => api.post('/api/admin/products/from-url', { url: address, ...shopifyBody() }, { timeout: 60000 }), 'url');
  }

  // The page's code the admin pasted (from their browser's "view source")
  async function readCode() {
    if (busy) return;
    const code = pastedRef.current || pasteBoxRef.current?.value || '';
    if (!code.trim()) {
      fail(t('fromPage.paste.empty'), 'code');
      return;
    }
    if (code.length > MAX_PASTED_CHARS) {
      fail(t('fromPage.paste.tooBig'), 'code');
      return;
    }
    const address = url.trim();
    const ok = await load(() => api.post(
      '/api/admin/products/from-html',
      { html: code, ...(isWebUrl(address) ? { url: address } : {}), ...shopifyBody() },
      { timeout: 180000 }, // uploading tens of MB of page code takes a while on slower lines
    ), 'code');
    if (ok) closePaste();
  }

  function openPaste() {
    setPasteOpen(true);
    setTimeout(() => pasteBoxRef.current?.focus(), 0);
  }

  function closePaste() {
    setPasteOpen(false);
    pastedRef.current = '';
    setPastedSize(0);
  }

  // Pasting keeps the code aside (a box showing megabytes of code is slow) and reads it at once
  function onPasteCode(e) {
    const text = e.clipboardData?.getData('text/plain') || '';
    if (!text) return; // the browser pastes it into the box: "Read" takes it from there
    e.preventDefault();
    pastedRef.current = text;
    setPastedSize(text.length);
    if (pasteBoxRef.current) pasteBoxRef.current.value = '';
    readCode();
  }

  const sizeText = (chars) => {
    try {
      return new Intl.NumberFormat(locale, { style: 'unit', unit: chars >= 1e6 ? 'megabyte' : 'kilobyte', maximumFractionDigits: 1 })
        .format(chars >= 1e6 ? chars / 1e6 : Math.max(1, Math.round(chars / 1e3)));
    } catch {
      return `${Math.round(chars / 1e3)} KB`;
    }
  };

  // Product pages on Google for the product's name (page > 1: more of the same search)
  async function searchWeb(page = 1, q = words) {
    if (webLoading || q.length < 2) return;
    setWebLoading(true);
    setWebError('');
    try {
      const data = await searchGoogle({ q, type: 'web', lang: suggested.lang, page });
      setWeb((prev) => {
        if (page > 1 && prev?.q === q) {
          const known = new Set(prev.results.map((r) => r.url));
          return { ...prev, page, more: data.more, results: [...prev.results, ...data.results.filter((r) => !known.has(r.url))] };
        }
        return { q, page, more: data.more, results: data.results };
      });
    } catch (err) {
      setWebError(err.message);
    } finally {
      setWebLoading(false);
    }
  }

  // "Use this page": read it like a pasted link
  function readResult(address) {
    setUrl(address);
    read(address);
  }

  function togglePhoto(address) {
    setPhotos((list) => {
      if (list.includes(address)) return list.filter((a) => a !== address);
      if (list.length >= room) return list;
      return found.images.filter((a) => a === address || list.includes(a)); // keep the page's order
    });
  }

  // The other languages, drafted from text that is not English, like auto-translate does
  // from English (English text: the TranslationEditor drafts them itself).
  // -> false when nothing drafts them (translation off or failed)
  async function translateFrom(lang, texts) {
    if (lang === 'en') return true;
    const autoOn = (() => { try { return localStorage.getItem(AUTO_KEY) !== 'off'; } catch { return true; } })();
    if (!ai?.enabled || !autoOn) return false;
    const keys = Object.keys(texts);
    const targets = LANGS.filter((l) => l !== lang && keys.some((key) => isEmpty(form[key]?.[l])));
    if (!targets.length) return true;
    try {
      const res = await api.post('/api/admin/translate', { from: lang, to: targets, fields: texts }, { timeout: 90000 });
      const translations = res.data?.translations || {};
      const result = {};
      for (const l of targets) {
        for (const key of keys) {
          const text = translations[l]?.[key];
          if (typeof text === 'string' && text.trim()) (result[l] ||= {})[key] = text.trim();
        }
      }
      const filled = onTranslations?.(result) || 0;
      if (filled) toast.success(t('translate.filled', { count: filled }));
      return true;
    } catch (err) {
      toast.error(t('translate.autoFailed', { message: getErrorMessage(err) }));
      return false;
    }
  }

  async function copyPhotos(list) {
    let copied = 0;
    let failed = 0;
    setProgress({ done: 0, total: list.length });
    for (const address of list) {
      try {
        const result = await copyFromUrl(address, { max: 1 });
        for (const upload of result.uploads) {
          onPhoto(upload.path);
          copied += 1;
        }
      } catch {
        failed += 1;
      }
      setProgress({ done: copied + failed, total: list.length });
    }
    setProgress(null);
    return { copied, failed };
  }

  async function apply() {
    if (!found || busy) return;
    const changes = { lang: textLang };
    if (picked.name) changes.name = found.name;
    if (picked.description) changes.description = found.description;
    if (picked.brand) changes.brand = found.brand;
    if (picked.sku) changes.sku = found.sku;
    if (picked.price) changes.price = found.price.base;
    if (picked.oldPrice) changes.old_price = found.oldPrice.base;
    const list = photos.slice(0, room);
    if (Object.keys(changes).length === 1 && list.length === 0) {
      toast.error(t('fromPage.nothingSelected'));
      return;
    }
    const site = found.site;
    onApply(changes);
    setFound(null);
    setUrl('');
    onBusy?.(true);
    try {
      const texts = {};
      if (changes.name) texts.name = changes.name;
      if (changes.description) texts.description = changes.description;
      const [photoResult, translated] = await Promise.all([
        list.length ? copyPhotos(list) : Promise.resolve({ copied: 0, failed: 0 }),
        Object.keys(texts).length ? translateFrom(textLang, texts) : Promise.resolve(true),
      ]);
      const done = t('fromPage.applied', { site });
      toast.success(photoResult.copied ? `${done} · ${t('gallery.copied', { count: photoResult.copied })}` : done);
      if (photoResult.failed) toast.error(t('fromPage.photosFailed', { count: photoResult.failed }));
      // The English name is required to save
      if (!translated && changes.name && isEmpty(form.name.en)) toast.info(t('fromPage.englishNeeded'));
    } finally {
      onBusy?.(false);
    }
  }

  function onKeyDown(e) {
    if (e.key === 'Enter') {
      e.preventDefault(); // the product form must not be sent
      read();
    }
  }

  const missing = found
    ? ['name', 'description', 'price', 'brand', 'sku'].filter((field) => !usable(found, field) && !(field === 'price' && found.price))
    : [];
  const fieldLabel = (field) => t(`fromPage.fields.${field}`);
  const panelId = `${baseId}-panel`;

  function priceText(price) {
    const original = moneyText(price.amount, price.currency, locale);
    if (typeof price.base !== 'number') {
      return price.currency
        ? t('fromPage.noRate', { price: original, currency: price.currency })
        : t('fromPage.noCurrency', { amount: price.amount });
    }
    if (price.currency === found.baseCurrency) return formatPrice(price.base);
    return t('fromPage.converted', { original, price: formatPrice(price.base) });
  }

  function row(field, value, { multiline = false } = {}) {
    const can = usable(found, field);
    const replaces = can && !isEmpty(currentValue(form, field, textLang));
    const id = `${baseId}-${field}`;
    return (
      <li key={field} className="flex items-start gap-3 py-2.5">
        <input
          id={id}
          type="checkbox"
          checked={Boolean(picked[field]) && can}
          disabled={!can}
          onChange={(e) => setPicked((p) => ({ ...p, [field]: e.target.checked }))}
          className="mt-0.5 h-4 w-4 shrink-0 rounded border-slate-300 text-primary-600 focus:ring-primary-500 disabled:opacity-40"
        />
        <label htmlFor={id} className="grid min-w-0 flex-1 gap-0.5 sm:grid-cols-[7.5rem_1fr] sm:gap-3">
          <span className="text-xs font-bold text-slate-600">{fieldLabel(field)}</span>
          <span className="min-w-0">
            <span dir={field === 'price' || field === 'oldPrice' || field === 'sku' ? undefined : 'auto'} className={`block break-words text-sm text-slate-800 ${multiline ? 'line-clamp-4 whitespace-pre-line' : ''}`}>
              {value}
            </span>
            {replaces && <span className="mt-0.5 block text-[11px] font-semibold text-amber-700">{t('fromPage.replaces')}</span>}
          </span>
        </label>
      </li>
    );
  }

  return (
    <section className="card overflow-hidden">
      <h2 className="m-0">
        <button
          type="button"
          onClick={() => setOpen((o) => !o)}
          aria-expanded={open}
          aria-controls={panelId}
          className="flex w-full items-center gap-3 px-5 py-4 text-start hover:bg-slate-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-primary-400"
        >
          <span className="grid h-9 w-9 shrink-0 place-items-center rounded-xl bg-primary-50 text-primary-600">
            <Globe className="h-4.5 w-4.5" aria-hidden="true" />
          </span>
          <span className="min-w-0 flex-1">
            <span className="block font-extrabold text-secondary">{t('fromPage.title')}</span>
            <span className="mt-0.5 block text-xs font-normal text-slate-500">{t('fromPage.subtitle')}</span>
          </span>
          <ChevronDown className={`h-5 w-5 shrink-0 text-slate-400 transition-transform ${open ? 'rotate-180' : ''}`} aria-hidden="true" />
        </button>
      </h2>

      <div id={panelId} hidden={!open} className="space-y-4 border-t border-slate-100 p-5">
        <p className="text-xs text-slate-500">{t('fromPage.intro')}</p>
        <div>
          <label htmlFor={`${baseId}-url`} className="mb-1.5 block text-xs font-bold text-slate-600">{t('fromPage.urlLabel')}</label>
          <div className="flex flex-col gap-2 sm:flex-row">
            <input
              id={`${baseId}-url`}
              type="url"
              inputMode="url"
              dir="ltr"
              value={url}
              onChange={(e) => { setUrl(e.target.value); if (error) setError(''); }}
              onKeyDown={onKeyDown}
              placeholder="https://"
              className="input min-w-0 flex-1"
              aria-invalid={error ? true : undefined}
              aria-describedby={error ? `${baseId}-error` : `${baseId}-hint`}
              disabled={busy}
            />
            <button type="button" onClick={() => read()} disabled={busy || !url.trim()} className="btn-primary shrink-0">
              {reading ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> : <Globe className="h-4 w-4" aria-hidden="true" />}
              {reading ? t('fromPage.reading') : t('fromPage.read')}
            </button>
          </div>
          <button type="button" onClick={() => setShopAdvOpen((o) => !o)} aria-expanded={shopAdvOpen} className="link-primary mt-1 inline-flex items-center gap-1 text-xs">
            <ChevronDown className={`h-3.5 w-3.5 transition-transform ${shopAdvOpen ? 'rotate-180' : ''}`} aria-hidden="true" />
            {t('fromPage.shopifyAdv.title')}
          </button>
          {shopAdvOpen && (
            <div className="mt-2 grid gap-3 rounded-2xl border border-slate-200 bg-slate-50/60 p-4 sm:grid-cols-2">
              <div>
                <label htmlFor={`${baseId}-shop-store`} className="mb-1.5 block text-xs font-bold text-slate-600">{t('fromPage.shopifyAdv.store')}</label>
                <input
                  id={`${baseId}-shop-store`}
                  dir="ltr"
                  value={shopStore}
                  onChange={(e) => setShopStore(e.target.value)}
                  placeholder="your-shop.myshopify.com"
                  className="input bg-white font-mono text-xs"
                  disabled={busy}
                  autoComplete="off"
                />
              </div>
              <div>
                <label htmlFor={`${baseId}-shop-key`} className="mb-1.5 block text-xs font-bold text-slate-600">{t('fromPage.shopifyAdv.key')}</label>
                <input
                  id={`${baseId}-shop-key`}
                  type="password"
                  dir="ltr"
                  value={shopKey}
                  onChange={(e) => setShopKey(e.target.value)}
                  placeholder="shpat_…"
                  className="input bg-white font-mono text-xs"
                  disabled={busy}
                  autoComplete="off"
                />
              </div>
              <p className="text-xs text-slate-400 sm:col-span-2">{t('fromPage.shopifyAdv.hint')}</p>
            </div>
          )}
          {error ? (
            <div id={`${baseId}-error`} role="alert" className="mt-2 rounded-xl bg-rose-50 px-3 py-2 text-xs text-rose-700">
              <p className="font-semibold">{error}</p>
              {errorFrom === 'url' && (
                <>
                  <p className="mt-1 text-rose-600">{t('fromPage.blockedHint')}</p>
                  {!pasteOpen && (
                    <button type="button" onClick={openPaste} className="btn-outline btn-sm mt-2 bg-white">
                      <ClipboardPaste className="h-4 w-4" aria-hidden="true" /> {t('fromPage.paste.open')}
                    </button>
                  )}
                </>
              )}
            </div>
          ) : (
            <p id={`${baseId}-hint`} className="mt-1.5 text-xs text-slate-400">
              {t('fromPage.hint')}
              {!pasteOpen && (
                <>
                  {' '}
                  <button type="button" onClick={openPaste} className="link-primary">{t('fromPage.paste.link')}</button>
                </>
              )}
            </p>
          )}

          {pasteOpen && (
            <div className="mt-3 space-y-2 rounded-2xl border border-primary-100 bg-primary-50/40 p-4">
              <p className="flex items-center gap-2 text-xs font-bold text-slate-700">
                <ClipboardPaste className="h-4 w-4 shrink-0 text-primary-600" aria-hidden="true" /> {t('fromPage.paste.title')}
              </p>
              <ol className="list-decimal space-y-0.5 ps-5 text-xs text-slate-600">
                <li>{t('fromPage.paste.step1')}</li>
                <li>{t('fromPage.paste.step2')}</li>
                <li>{t('fromPage.paste.step3')}</li>
              </ol>
              <label htmlFor={`${baseId}-code`} className="sr-only">{t('fromPage.paste.label')}</label>
              <textarea
                id={`${baseId}-code`}
                ref={pasteBoxRef}
                rows={3}
                dir="ltr"
                spellCheck={false}
                autoComplete="off"
                onPaste={onPasteCode}
                onChange={() => { if (pastedRef.current) { pastedRef.current = ''; setPastedSize(0); } }}
                placeholder={t('fromPage.paste.placeholder')}
                className="input w-full resize-y bg-white font-mono text-xs"
                disabled={busy}
              />
              <div className="flex flex-wrap items-center gap-2">
                <button type="button" onClick={readCode} disabled={busy} className="btn-primary btn-sm">
                  {reading ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> : <ClipboardPaste className="h-4 w-4" aria-hidden="true" />}
                  {reading ? t('fromPage.reading') : t('fromPage.paste.read')}
                </button>
                <button type="button" onClick={closePaste} className="btn-outline btn-sm bg-white">{t('common.cancel')}</button>
                {pastedSize > 0 && (
                  <span className="text-xs font-semibold text-slate-500" role="status">{t('fromPage.paste.pasted', { size: sizeText(pastedSize) })}</span>
                )}
              </div>
            </div>
          )}
        </div>

        <div className="rounded-2xl border border-slate-200 bg-slate-50/60 p-4">
          <label htmlFor={`${baseId}-google`} className="mb-1.5 flex items-center gap-2 text-xs font-bold text-slate-600">
            <GoogleLogo className="h-4 w-4" /> {t('fromPage.google.title')}
          </label>
          <div className="flex flex-col gap-2 sm:flex-row">
            <input
              id={`${baseId}-google`}
              type="search"
              value={query ?? suggested.q}
              onChange={(e) => { setQuery(e.target.value); if (webError) setWebError(''); }}
              onKeyDown={(e) => {
                if (e.key !== 'Enter') return;
                e.preventDefault(); // the product form must not be sent
                if (google?.enabled) searchWeb(1);
                else if (words.length >= 2) window.open(googleUrl(words), '_blank', 'noopener,noreferrer');
              }}
              placeholder={t('fromPage.google.placeholder')}
              maxLength={200}
              dir="auto"
              className="input min-w-0 flex-1 bg-white"
              aria-describedby={`${baseId}-google-hint`}
            />
            {google?.enabled ? (
              <button type="button" onClick={() => searchWeb(1)} disabled={webLoading || words.length < 2} className="btn-outline shrink-0 bg-white">
                {webLoading ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> : <Search className="h-4 w-4" aria-hidden="true" />}
                {webLoading ? t('googlePhotos.searching') : t('fromPage.google.search')}
              </button>
            ) : (
              <a
                href={googleUrl(words)}
                target="_blank"
                rel="noopener noreferrer"
                aria-disabled={!google ? true : undefined}
                tabIndex={!google ? -1 : undefined}
                className={`btn-outline shrink-0 bg-white ${!google ? 'pointer-events-none opacity-50' : ''}`}
              >
                <ExternalLink className="h-4 w-4" aria-hidden="true" /> {t('fromPage.google.search')}
              </a>
            )}
          </div>
          <p id={`${baseId}-google-hint`} className="mt-1.5 text-xs text-slate-400">
            {google && !google.enabled ? t('fromPage.google.notSetUp') : t('fromPage.google.hint')}
          </p>

          {webError && (
            <p role="alert" className="mt-2 rounded-xl bg-rose-50 px-3 py-2 text-xs font-semibold text-rose-700">{webError}</p>
          )}

          {web && (
            web.results.length === 0 ? (
              <p className="mt-3 text-xs font-semibold text-slate-500" role="status">{t('fromPage.google.noResults')}</p>
            ) : (
              <ul className="mt-3 divide-y divide-slate-100 overflow-hidden rounded-xl border border-slate-200 bg-white" aria-label={t('fromPage.google.results', { q: web.q })}>
                {web.results.map((result) => (
                  <li key={result.url} className="flex flex-col gap-2 px-3 py-2.5 sm:flex-row sm:items-start sm:gap-3">
                    <div className="min-w-0 flex-1">
                      <p className="truncate text-sm font-bold text-secondary" dir="auto" title={result.title}>{result.title || result.site}</p>
                      <p className="truncate text-[11px] font-semibold text-emerald-700" dir="ltr">{result.site}</p>
                      {result.snippet && <p className="mt-0.5 line-clamp-2 text-xs text-slate-500" dir="auto">{result.snippet}</p>}
                    </div>
                    <div className="flex shrink-0 items-center gap-2">
                      <a
                        href={result.url}
                        target="_blank"
                        rel="noopener noreferrer nofollow"
                        className="grid h-8 w-8 place-items-center rounded-lg text-slate-400 hover:bg-slate-100 hover:text-slate-700"
                        aria-label={t('googlePhotos.openSite', { site: result.site })}
                        title={t('googlePhotos.openSite', { site: result.site })}
                      >
                        <ExternalLink className="h-4 w-4" aria-hidden="true" />
                      </a>
                      <button type="button" onClick={() => readResult(result.url)} disabled={busy} className="btn-primary btn-sm">
                        {reading && url === result.url ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> : <Globe className="h-4 w-4" aria-hidden="true" />}
                        {t('fromPage.google.use')}
                      </button>
                    </div>
                  </li>
                ))}
              </ul>
            )
          )}
          {web?.more && web.results.length > 0 && (
            <button type="button" onClick={() => searchWeb(web.page + 1, web.q)} disabled={webLoading} className="link-primary mt-2 inline-flex items-center gap-1 text-xs">
              {webLoading ? <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" /> : <Plus className="h-3.5 w-3.5" aria-hidden="true" />} {t('fromPage.google.more')}
            </button>
          )}
          {web && <p className="mt-2 text-[11px] leading-4 text-slate-400">{t('fromPage.google.rights')}</p>}
        </div>

        {progress && (
          <p className="flex items-center gap-2 rounded-xl bg-slate-50 px-3 py-2 text-sm font-semibold text-slate-600" role="status" aria-live="polite">
            <Loader2 className="h-4 w-4 animate-spin text-primary-500" aria-hidden="true" />
            {t('fromPage.copyingPhotos', { done: progress.done, total: progress.total })}
          </p>
        )}

        {found && (
          <div className="rounded-2xl border border-slate-200">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 px-4 py-3">
              <p ref={resultRef} tabIndex={-1} className="text-sm font-extrabold text-secondary focus:outline-none">
                {t('fromPage.foundOn', { site: found.site })}
              </p>
              <a href={found.source} target="_blank" rel="noreferrer noopener" className="link-primary inline-flex items-center gap-1 text-xs">
                <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" /> {t('fromPage.openSource')}
              </a>
            </div>

            <div className="space-y-3 px-4 py-3">
              {!found.productData && (
                <p className="flex items-start gap-2 rounded-xl bg-amber-50 px-3 py-2 text-xs font-semibold text-amber-800">
                  <TriangleAlert className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" /> {t('fromPage.notProduct')}
                </p>
              )}
              {found.via && <p className="text-xs font-semibold text-emerald-700">{t(`fromPage.via.${found.via}`, { defaultValue: '' })}</p>}
              <p className="text-xs text-slate-500">{t('fromPage.chooseHint')}</p>

              <ul className="divide-y divide-slate-100">
                {found.name && row('name', found.name)}
                {found.description && row('description', found.description, { multiline: true })}
                {found.brand && row('brand', found.brand)}
                {found.sku && row('sku', <span dir="ltr">{found.sku}</span>)}
                {found.price && row('price', priceText(found.price))}
                {found.oldPrice && row('oldPrice', priceText(found.oldPrice))}
              </ul>

              {(found.name || found.description) && (
                <div>
                  <label htmlFor={`${baseId}-lang`} className="mb-1.5 block text-xs font-bold text-slate-600">{t('fromPage.textLanguage')}</label>
                  <select id={`${baseId}-lang`} value={textLang} onChange={(e) => setTextLang(e.target.value)} className="input sm:max-w-xs" aria-describedby={`${baseId}-lang-hint`}>
                    {LANGUAGES.map((l) => <option key={l.code} value={l.code}>{l.name}</option>)}
                  </select>
                  <p id={`${baseId}-lang-hint`} className="mt-1.5 text-xs text-slate-400">
                    {found.pageLanguage && !found.language
                      ? t('fromPage.otherLanguage', { code: found.pageLanguage.toUpperCase() })
                      : t('fromPage.textLanguageHint')}
                  </p>
                </div>
              )}

              {found.images.length > 0 && (
                <fieldset>
                  <legend className="mb-1.5 text-xs font-bold text-slate-600">
                    {fieldLabel('photos')} · <span className="font-semibold text-slate-500">{t('fromPage.photosSelected', { count: photos.length, total: found.images.length })}</span>
                  </legend>
                  <div className="flex flex-wrap gap-2">
                    {found.images.map((address, index) => {
                      const on = photos.includes(address);
                      const full = !on && photos.length >= room;
                      return (
                        <button
                          key={address}
                          type="button"
                          onClick={() => togglePhoto(address)}
                          aria-pressed={on}
                          aria-label={t('fromPage.photoN', { n: index + 1 })}
                          disabled={full}
                          className={`relative h-16 w-16 overflow-hidden rounded-xl border-2 bg-slate-50 transition ${on ? 'border-primary-500' : 'border-transparent opacity-60'} disabled:cursor-not-allowed disabled:opacity-30 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-400`}
                        >
                          {broken.has(address)
                            ? <ImageOff className="m-auto h-5 w-5 text-slate-300" aria-hidden="true" />
                            : (
                              <img
                                src={address}
                                alt=""
                                loading="lazy"
                                referrerPolicy="no-referrer"
                                className="h-full w-full object-cover"
                                onError={() => setBroken((set) => new Set(set).add(address))}
                              />
                            )}
                          {on && (
                            <span className="absolute end-1 top-1 grid h-4 w-4 place-items-center rounded-full bg-primary-500 text-white" aria-hidden="true">
                              <Check className="h-3 w-3" />
                            </span>
                          )}
                        </button>
                      );
                    })}
                  </div>
                  <p className="mt-1.5 text-xs text-slate-400">
                    {room === 0
                      ? t('fromPage.noRoom', { max: MAX_GALLERY_IMAGES })
                      : `${isEmpty(form.image) ? `${t('fromPage.firstIsMain')} ` : ''}${t('fromPage.room', { count: room })}`}
                  </p>
                  <div className="mt-1 flex gap-3 text-xs">
                    <button type="button" className="link-primary" onClick={() => setPhotos(found.images.slice(0, room))}>{t('fromPage.selectAll')}</button>
                    <button type="button" className="link-primary" onClick={() => setPhotos([])}>{t('fromPage.selectNone')}</button>
                  </div>
                </fieldset>
              )}

              {missing.length > 0 && (
                <p className="text-xs text-slate-500">{t('fromPage.notFound', { fields: listText(missing.map(fieldLabel), locale) })}</p>
              )}
            </div>

            <div className="flex flex-wrap items-center gap-2 border-t border-slate-100 px-4 py-3">
              <button type="button" onClick={apply} disabled={busy} className="btn-primary">
                <Check className="h-4 w-4" aria-hidden="true" /> {t('fromPage.apply')}
              </button>
              <button type="button" onClick={() => setFound(null)} className="btn-outline">{t('common.cancel')}</button>
            </div>
          </div>
        )}
      </div>
    </section>
  );
}
