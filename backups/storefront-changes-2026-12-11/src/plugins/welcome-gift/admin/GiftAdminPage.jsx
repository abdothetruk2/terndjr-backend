import React, { lazy, Suspense, useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  AlertTriangle, ArrowDown, ArrowUp, CheckCircle2, Eye, Gift, Loader2, MousePointerClick, Plus, RotateCcw, Save,
  ShoppingBag, TicketPercent, Trash2, X,
} from 'lucide-react';
import api, { getErrorMessage } from '../../../services/api';
import { PageHeader, Panel, Field, Toggle, ErrorState, StatusBadge } from '../../../components/admin/AdminUI';
import ImageField from '../../../components/admin/ImageField';
import { statusLabel } from '../../../components/StatusBadge';
import { useToast } from '../../../context/ToastContext';
import { useSiteSettings } from '../../../settings/SiteSettingsContext';
import { contrastText } from '../../../settings/theme';
import useLanguage from '../../../i18n/useLanguage';
import { LANGUAGES } from '../../../i18n/languages';
import { formatPrice, getImageUrl, getText, isStockTracked, isVideoPath } from '../../../utils/product';
import { formatDateTime, formatNumber } from '../../../utils/format';
import { adminText } from '../adminTexts';
import { DEFAULTS } from '../texts';
import {
  AUDIENCES, DEVICES, FREQUENCIES, MAX_DEALS, PAGE_TYPES, TRIGGERS, normalizeConfig, scheduleState,
} from '../rules';

// Admin > Gift card: the welcome popup's switch, results, coupons, deals, rules and texts.
// Saved as the plugin's settings (PUT /api/admin/plugins/welcome-gift); the popup reads them
// through rules.js (normalizeConfig), like this page, so what is set here is what the store does.
const GiftPopup = lazy(() => import('../GiftPopup'));

const PLUGIN = 'welcome-gift';
const ADMIN_API = `/api/admin/plugins/${PLUGIN}/api`;
const MAX_COUPONS = 10; // as the backend half (plugins/welcome-gift)
const HEX = /^#[0-9a-f]{6}$/i;
const STAT_DAYS = [7, 30, 90];
const DAY_MS = 24 * 60 * 60 * 1000;
const LOCALIZED = ['title', 'subtitle', 'buttonText'];

const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

// The form -> the settings to save: every rule with a valid value. Texts left as the
// defaults are saved empty, so they keep following the plugin's own defaults.
function toConfig(form) {
  const c = normalizeConfig(form);
  for (const key of LOCALIZED) if (same(c[key], DEFAULTS[key])) c[key] = '';
  return {
    ...c,
    pages: PAGE_TYPES.filter((page) => form.pages.includes(page)),
    languages: LANGUAGES.map((l) => l.code).filter((code) => c.languages.includes(code)),
  };
}

// <input type="datetime-local"> works in local time; the settings keep ISO times
function toLocalInput(iso) {
  const date = iso ? new Date(iso) : null;
  if (!date || Number.isNaN(date.getTime())) return '';
  const pad = (n) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}
function fromLocalInput(value) {
  const date = value ? new Date(value) : null;
  return date && !Number.isNaN(date.getTime()) ? date.toISOString() : '';
}

const photoOf = (product) => {
  const list = [product?.image, ...(Array.isArray(product?.images) ? product.images : [])];
  return getImageUrl(list.find((path) => typeof path === 'string' && path && !isVideoPath(path)) || '');
};
const isSoldOut = (product) => isStockTracked(product) && Number(product.stock) <= 0;

export default function GiftAdminPage() {
  const { t, lang } = useLanguage('admin');
  const tx = useCallback((key, values) => adminText(key, values, lang), [lang]);
  const toast = useToast();
  const site = useSiteSettings();

  const [plugin, setPlugin] = useState(null); // { enabled, error }
  const [loadError, setLoadError] = useState('');
  const [saved, setSaved] = useState(null); // the form as last saved
  const [form, setForm] = useState(null);
  const [dealMode, setDealMode] = useState('auto');
  const [chosenBackup, setChosenBackup] = useState([]);
  const [busy, setBusy] = useState(false);
  const [toggling, setToggling] = useState(false);
  const [showErrors, setShowErrors] = useState(false);
  const [previewOpen, setPreviewOpen] = useState(false);
  const [liveOffer, setLiveOffer] = useState(null); // what the saved settings show

  const load = useCallback(async () => {
    setLoadError('');
    try {
      const res = await api.get('/api/admin/plugins');
      const backend = (res.data.backend || []).find((p) => p.name === PLUGIN);
      const stored = res.data.saved?.[PLUGIN];
      const config = { ...(stored?.config || {}), ...(backend?.config || {}) };
      const next = normalizeConfig(config);
      setPlugin({ enabled: backend ? backend.enabled === true : stored?.enabled === true, error: backend?.error || (backend ? '' : 'the server part is not loaded') });
      setSaved(next);
      setForm(next);
      setDealMode(next.products.length ? 'chosen' : 'auto');
      setChosenBackup(next.products);
    } catch (err) {
      setLoadError(getErrorMessage(err));
    }
  }, []);
  useEffect(() => { load(); }, [load]);

  const savedConfig = useMemo(() => (saved ? toConfig(saved) : null), [saved]);
  const draftConfig = useMemo(() => (form ? toConfig(form) : null), [form]);
  const dirty = Boolean(savedConfig && draftConfig && !same(savedConfig, draftConfig));

  // What the saved coupons and deals give right now (for the status)
  useEffect(() => {
    if (!savedConfig || !plugin || plugin.error) return;
    api.post(`${ADMIN_API}/preview`, { coupons: savedConfig.coupons, products: savedConfig.products })
      .then((res) => setLiveOffer(res.data))
      .catch(() => setLiveOffer(null));
  }, [savedConfig, plugin]);

  // Leaving the page (or the browser tab) with unsaved changes
  useEffect(() => {
    if (!dirty) return undefined;
    const warn = (e) => { e.preventDefault(); e.returnValue = ''; };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [dirty]);

  const update = useCallback((patch) => setForm((f) => ({ ...f, ...patch })), []);

  const errors = useMemo(() => {
    if (!form) return {};
    const out = {};
    if (!form.pages.length) out.pages = tx('pagesNone');
    if (form.startsAt && form.endsAt && Date.parse(form.endsAt) <= Date.parse(form.startsAt)) out.endsAt = tx('endBeforeStart');
    if (!String(form.buttonLink || '').trim()) out.buttonLink = tx('linkNeeded');
    return out;
  }, [form, tx]);
  const hasErrors = Object.keys(errors).length > 0;

  async function save() {
    if (hasErrors) {
      setShowErrors(true);
      toast.error(tx('fixErrors'));
      return;
    }
    setBusy(true);
    try {
      await api.put(`/api/admin/plugins/${PLUGIN}`, { config: draftConfig });
      await site.refresh(); // the store's copy of the settings (and so the popup) follows at once
      const next = normalizeConfig(draftConfig);
      setSaved(next);
      setForm(next);
      setShowErrors(false);
      toast.success(tx('saved'));
    } catch (err) {
      toast.error(getErrorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  function discard() {
    setForm(saved);
    setDealMode(saved.products.length ? 'chosen' : 'auto');
    setChosenBackup(saved.products);
    setShowErrors(false);
  }

  async function toggle(value) {
    setToggling(true);
    setPlugin((p) => ({ ...p, enabled: value }));
    try {
      await api.put(`/api/admin/plugins/${PLUGIN}`, { enabled: value });
      await site.refresh();
      toast.success(tx(value ? 'turnedOn' : 'turnedOff'));
    } catch (err) {
      setPlugin((p) => ({ ...p, enabled: !value }));
      toast.error(getErrorMessage(err));
    } finally {
      setToggling(false);
    }
  }

  function setMode(mode) {
    if (mode === dealMode) return;
    if (mode === 'auto') {
      setChosenBackup(form.products);
      update({ products: [] });
    } else {
      update({ products: chosenBackup });
    }
    setDealMode(mode);
  }

  if (loadError) return <div className="card"><ErrorState message={`${tx('loadError')} ${loadError}`} onRetry={load} /></div>;
  if (!form) return <div className="grid min-h-60 place-items-center"><Loader2 className="h-7 w-7 animate-spin text-primary-500" aria-hidden="true" /></div>;

  const fieldError = (key) => (showErrors ? errors[key] : undefined);

  return (
    <div className="space-y-5">
      <PageHeader
        title={tx('title')}
        description={tx('intro')}
        actions={(
          <>
            <button type="button" onClick={() => setPreviewOpen(true)} className="btn-outline btn-sm"><Eye className="h-4 w-4" aria-hidden="true" /> {tx('preview')}</button>
            <button type="button" onClick={save} disabled={!dirty || busy} className="btn-primary btn-sm">
              {busy ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> : <Save className="h-4 w-4" aria-hidden="true" />} {tx('save')}
            </button>
          </>
        )}
      />

      <StatusCard
        tx={tx}
        plugin={plugin}
        saved={saved}
        liveOffer={liveOffer}
        dirty={dirty}
        toggling={toggling}
        onToggle={toggle}
        draft={form}
      />

      <StatsPanel tx={tx} />

      <CouponsPanel tx={tx} t={t} codes={form.coupons} onChange={(coupons) => update({ coupons })} />

      <DealsPanel
        tx={tx}
        mode={dealMode}
        onMode={setMode}
        ids={form.products}
        onChange={(products) => update({ products })}
        coupons={form.coupons}
      />

      <RulesPanel tx={tx} form={form} update={update} fieldError={fieldError} />

      <LookPanel tx={tx} form={form} update={update} fieldError={fieldError} />

      {dirty && (
        <div className="sticky bottom-4 z-20 flex flex-wrap items-center justify-between gap-3 rounded-2xl bg-secondary px-5 py-3 text-white shadow-2xl" role="region" aria-label={tx('unsaved')}>
          <p className="text-sm font-bold">{tx('unsaved')}</p>
          <div className="flex items-center gap-2">
            <button type="button" onClick={discard} disabled={busy} className="inline-flex items-center gap-1.5 rounded-xl px-3 py-2 text-sm font-bold text-white/80 hover:bg-white/10 hover:text-white">
              <RotateCcw className="h-4 w-4" aria-hidden="true" /> {tx('discard')}
            </button>
            <button type="button" onClick={save} disabled={busy} className="btn-primary btn-sm">
              {busy ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> : <Save className="h-4 w-4" aria-hidden="true" />} {tx('save')}
            </button>
          </div>
        </div>
      )}

      {previewOpen && <Preview tx={tx} form={form} onClose={() => setPreviewOpen(false)} />}
    </div>
  );
}

// ---------------------------------------------------------------- status and switch

function StatusCard({ tx, plugin, saved, liveOffer, dirty, toggling, onToggle, draft }) {
  const schedule = scheduleState(saved);
  let status;
  if (!plugin.enabled) status = { cls: 'bg-slate-100 text-slate-600 ring-slate-200', text: tx('statusOff') };
  else if (schedule === 'before') status = { cls: 'bg-sky-50 text-sky-700 ring-sky-200', text: tx('statusBefore', { date: formatDateTime(saved.startsAt) }) };
  else if (schedule === 'after') status = { cls: 'bg-rose-50 text-rose-700 ring-rose-200', text: tx('statusAfter', { date: formatDateTime(saved.endsAt) }) };
  else if (liveOffer && !liveOffer.coupons?.length && !liveOffer.products?.length) {
    status = { cls: 'bg-amber-50 text-amber-800 ring-amber-200', text: tx('statusEmpty'), hint: tx('statusEmptyHint') };
  } else status = { cls: 'bg-emerald-50 text-emerald-700 ring-emerald-200', text: tx('statusLive'), live: true };

  return (
    <section className="card p-5">
      <div className="flex flex-wrap items-start gap-4">
        <span className="grid h-11 w-11 shrink-0 place-items-center rounded-xl bg-primary-50 text-primary-600"><Gift className="h-5 w-5" aria-hidden="true" /></span>
        <div className="min-w-0 flex-1">
          <Toggle
            checked={plugin.enabled}
            disabled={toggling || Boolean(plugin.error)}
            onChange={onToggle}
            label={tx('toggle')}
            description={tx('toggleHint')}
          />
          <div className="mt-3 flex flex-wrap items-center gap-2" aria-live="polite">
            <span className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-xs font-bold ring-1 ${status.cls}`}>
              {status.live ? <CheckCircle2 className="h-3.5 w-3.5" aria-hidden="true" /> : <span className="h-1.5 w-1.5 rounded-full bg-current" aria-hidden="true" />}
              {status.text}
            </span>
            {toggling && <Loader2 className="h-4 w-4 animate-spin text-slate-400" aria-hidden="true" />}
            {status.hint && <span className="text-xs text-amber-800">{status.hint}</span>}
          </div>
          {plugin.error && (
            <p className="mt-2 flex items-start gap-1.5 rounded-lg bg-rose-50 px-2.5 py-1.5 text-xs font-semibold text-rose-700">
              <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" /> {tx('pluginError', { message: plugin.error })}
            </p>
          )}
          {dirty && plugin.enabled && <p className="mt-2 text-xs font-semibold text-amber-700">{tx('unsavedLive')}</p>}
        </div>
      </div>
      <RuleSummary tx={tx} form={draft} />
    </section>
  );
}

// "Who: new visitors · Where: home page, product pages · When: 2 s after… · How often: once a day"
function RuleSummary({ tx, form }) {
  const pages = form.pages.length === PAGE_TYPES.length
    ? tx('allPages')
    : form.pages.length <= 3 ? form.pages.map((p) => tx(`page_${p}`)).join(', ') : tx('pagesCount', { count: form.pages.length });
  const who = [tx(`audience_${form.audience}`)];
  if (form.devices !== 'all') who.push(tx(`device_${form.devices}`));
  if (form.languages.length) who.push(form.languages.map((code) => code.toUpperCase()).join(', '));
  const when = form.trigger === 'button' ? tx('buttonShort')
    : form.trigger === 'scroll' ? tx('scrollShort', { percent: form.scrollPercent })
      : form.trigger === 'exit' ? tx('exitShort', { seconds: form.delaySeconds }) : tx('delayShort', { seconds: form.delaySeconds });
  const items = [
    tx('summaryWho', { value: who.join(' · ') }),
    tx('summaryWhere', { value: pages }),
    tx('summaryWhen', { value: when }),
    tx('summaryHowOften', { value: tx(`frequency_${form.frequency}`) }),
  ];
  return (
    <div className="mt-4 border-t border-slate-100 pt-3">
      <p className="sr-only">{tx('summary')}</p>
      <ul className="flex flex-wrap gap-1.5">
        {items.map((item) => <li key={item} className="rounded-lg bg-slate-50 px-2.5 py-1 text-xs font-semibold text-slate-600 ring-1 ring-slate-100">{item}</li>)}
      </ul>
    </div>
  );
}

// ---------------------------------------------------------------- results

function StatsPanel({ tx }) {
  const [days, setDays] = useState(30);
  const [stats, setStats] = useState(null);
  const [error, setError] = useState('');

  useEffect(() => {
    let alive = true;
    setError('');
    api.get(`${ADMIN_API}/stats`, { params: { days } })
      .then((res) => { if (alive) setStats(res.data); })
      .catch((err) => { if (alive) setError(getErrorMessage(err)); });
    return () => { alive = false; };
  }, [days]);

  // Every day of the period, also the ones without numbers
  const series = useMemo(() => {
    if (!stats) return [];
    const byDay = new Map(stats.daily.map((row) => [row.day, row]));
    const start = Date.parse(stats.since);
    return Array.from({ length: stats.days }, (_, i) => {
      const day = new Date(start + i * DAY_MS).toISOString().slice(0, 10);
      return byDay.get(day) || { day, view: 0, collect: 0, click: 0 };
    });
  }, [stats]);

  const rate = (n) => (stats?.totals.view ? Math.round((n / stats.totals.view) * 1000) / 10 : null);
  const max = Math.max(1, ...series.map((d) => d.view));

  return (
    <Panel
      title={tx('statsTitle')}
      description={tx('statsHint')}
      actions={(
        <select value={days} onChange={(e) => setDays(Number(e.target.value))} className="input w-auto py-1.5 text-sm" aria-label={tx('statsTitle')}>
          {STAT_DAYS.map((n) => <option key={n} value={n}>{tx('days', { count: n })}</option>)}
        </select>
      )}
      bodyClassName="p-5"
    >
      {error && <ErrorState message={error} />}
      {!error && !stats && <div className="grid h-24 place-items-center"><Loader2 className="h-5 w-5 animate-spin text-slate-400" aria-hidden="true" /></div>}
      {stats && (
        <>
          <dl className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-6">
            <Stat icon={Eye} label={tx('views')} value={formatNumber(stats.totals.view)} />
            <Stat icon={TicketPercent} label={tx('collects')} value={formatNumber(stats.totals.collect)} note={rate(stats.totals.collect) !== null ? tx('ofViews', { rate: rate(stats.totals.collect) }) : ''} />
            <Stat icon={MousePointerClick} label={tx('clicks')} value={formatNumber(stats.totals.click)} note={rate(stats.totals.click) !== null ? tx('ofViews', { rate: rate(stats.totals.click) }) : ''} />
            <Stat icon={ShoppingBag} label={tx('orders')} value={formatNumber(stats.orders.count)} />
            <Stat label={tx('discount')} value={formatPrice(stats.orders.discount)} />
            <Stat label={tx('revenue')} value={formatPrice(stats.orders.revenue)} />
          </dl>
          {stats.totals.view === 0 ? (
            <p className="mt-4 text-sm text-slate-500">{tx('noStats')}</p>
          ) : (
            <div className="mt-5">
              <p className="mb-2 text-xs font-bold text-slate-500">{tx('perDay')}</p>
              <ol className="flex h-20 items-end gap-px" aria-label={tx('perDay')}>
                {series.map((d) => {
                  const tip = tx('dayTip', { day: d.day, view: d.view, collect: d.collect, click: d.click });
                  return (
                    <li key={d.day} className="flex h-full flex-1 items-end" title={tip}>
                      <span className="sr-only">{tip}</span>
                      <span className="block w-full rounded-t bg-primary-400" style={{ height: `${d.view ? Math.max(4, (d.view / max) * 100) : 0}%` }} aria-hidden="true" />
                    </li>
                  );
                })}
              </ol>
            </div>
          )}
        </>
      )}
    </Panel>
  );
}

function Stat({ icon: Icon, label, value, note }) {
  return (
    <div className="rounded-xl bg-slate-50 p-3 ring-1 ring-slate-100">
      <dt className="flex items-center gap-1.5 text-xs font-bold text-slate-500">{Icon && <Icon className="h-3.5 w-3.5" aria-hidden="true" />}{label}</dt>
      <dd className="mt-1 text-xl font-black text-secondary">{value}</dd>
      {note && <dd className="text-[11px] text-slate-500">{note}</dd>}
    </div>
  );
}

// ---------------------------------------------------------------- coupons

function CouponsPanel({ tx, t, codes, onChange }) {
  const [all, setAll] = useState(null);
  const [error, setError] = useState('');
  const selectId = useId();

  const load = useCallback(() => {
    setError('');
    api.get('/api/coupons', { params: { limit: 100 } })
      .then((res) => setAll(Array.isArray(res.data) ? res.data : []))
      .catch((err) => setError(getErrorMessage(err)));
  }, []);
  useEffect(() => { load(); }, [load]);

  const byCode = useMemo(() => new Map((all || []).map((c) => [c.code, c])), [all]);
  const order = { active: 0, scheduled: 1, 'used-up': 2, expired: 3, inactive: 4 };
  const available = (all || [])
    .filter((c) => !codes.includes(c.code))
    .sort((a, b) => (order[a.status] ?? 9) - (order[b.status] ?? 9) || a.code.localeCompare(b.code));
  const discountOf = (c) => (c.type === 'percent' ? t('coupons.percentOff', { value: c.value }) : t('coupons.amountOff', { amount: formatPrice(c.value) }));
  const move = (from, to) => {
    const next = [...codes];
    const [code] = next.splice(from, 1);
    next.splice(to, 0, code);
    onChange(next);
  };

  return (
    <Panel
      title={tx('couponsTitle')}
      description={tx('couponsHint')}
      actions={<Link to="/admin/coupons" className="text-sm font-bold text-primary-600 hover:underline">{tx('manageCoupons')}</Link>}
      bodyClassName="p-5"
    >
      {error && <ErrorState message={error} onRetry={load} />}
      {codes.length === 0 ? (
        <p className="rounded-xl border border-dashed border-slate-200 p-4 text-sm text-slate-500">{tx('noCoupons')}</p>
      ) : (
        <ol className="space-y-2">
          {codes.map((code, i) => {
            const coupon = byCode.get(code);
            const problem = all && (!coupon ? tx('missingCoupon') : coupon.status !== 'active' ? tx('notShown') : '');
            return (
              <li key={code} className={`flex flex-wrap items-center gap-3 rounded-xl p-3 ring-1 ${problem ? 'bg-amber-50/60 ring-amber-200' : 'bg-white ring-slate-200'}`}>
                <span className="grid h-9 w-9 shrink-0 place-items-center rounded-lg bg-primary-50 text-primary-600"><TicketPercent className="h-4 w-4" aria-hidden="true" /></span>
                <div className="min-w-0 flex-1">
                  <p className="flex flex-wrap items-center gap-2">
                    <span className="font-mono text-sm font-extrabold text-secondary" dir="ltr">{code}</span>
                    {coupon && <span className="text-sm font-bold text-slate-700">{discountOf(coupon)}</span>}
                    {coupon && <StatusBadge kind="coupon" status={coupon.status} />}
                  </p>
                  {coupon && (
                    <p className="mt-0.5 text-xs text-slate-500">
                      {coupon.minOrderAmount > 0 ? t('coupons.ordersFrom', { amount: formatPrice(coupon.minOrderAmount) }) : t('coupons.noMinimum')}
                      {coupon.type === 'percent' && coupon.maxDiscount ? ` · ${t('coupons.max', { amount: formatPrice(coupon.maxDiscount) })}` : ''}
                      {coupon.expiresAt ? ` · ${formatDateTime(coupon.expiresAt)}` : ''}
                    </p>
                  )}
                  {problem && <p className="mt-1 flex items-center gap-1 text-xs font-semibold text-amber-800"><AlertTriangle className="h-3.5 w-3.5" aria-hidden="true" /> {problem}</p>}
                </div>
                <RowButtons
                  name={code}
                  tx={tx}
                  first={i === 0}
                  last={i === codes.length - 1}
                  onUp={() => move(i, i - 1)}
                  onDown={() => move(i, i + 1)}
                  onRemove={() => onChange(codes.filter((c) => c !== code))}
                />
              </li>
            );
          })}
        </ol>
      )}

      <div className="mt-4 flex flex-wrap items-end gap-3">
        {all && all.length === 0 ? (
          <p className="text-sm text-slate-500">
            {tx('noCouponsAtAll')} <Link to="/admin/coupons" className="font-bold text-primary-600 hover:underline">{tx('createCoupon')}</Link>
          </p>
        ) : (
          <div className="w-full sm:w-96">
            <label htmlFor={selectId} className="mb-1.5 block text-xs font-bold text-slate-600">{tx('addCoupon')}</label>
            <select
              id={selectId}
              value=""
              disabled={!all || codes.length >= MAX_COUPONS || available.length === 0}
              onChange={(e) => { if (e.target.value) onChange([...codes, e.target.value]); }}
              className="input"
            >
              <option value="">{tx('chooseCoupon')}</option>
              {available.map((c) => (
                <option key={c.code} value={c.code}>{`${c.code} · ${discountOf(c)} · ${statusLabel('coupon', c.status)}`}</option>
              ))}
            </select>
          </div>
        )}
        <p className="text-xs text-slate-500">{tx('maxCoupons', { max: MAX_COUPONS })} {codes.length > 0 && tx('couponsPublic')}</p>
      </div>
    </Panel>
  );
}

function RowButtons({ name, tx, first, last, onUp, onDown, onRemove }) {
  const cls = 'grid h-8 w-8 place-items-center rounded-lg text-slate-500 hover:bg-slate-100 hover:text-secondary disabled:opacity-30 disabled:hover:bg-transparent';
  return (
    <span className="flex items-center gap-0.5">
      <button type="button" onClick={onUp} disabled={first} className={cls} aria-label={tx('moveUp', { name })} title={tx('moveUp', { name })}><ArrowUp className="h-4 w-4" aria-hidden="true" /></button>
      <button type="button" onClick={onDown} disabled={last} className={cls} aria-label={tx('moveDown', { name })} title={tx('moveDown', { name })}><ArrowDown className="h-4 w-4" aria-hidden="true" /></button>
      <button type="button" onClick={onRemove} className={`${cls} hover:!bg-rose-50 hover:!text-rose-600`} aria-label={tx('remove', { name })} title={tx('remove', { name })}><Trash2 className="h-4 w-4" aria-hidden="true" /></button>
    </span>
  );
}

// ---------------------------------------------------------------- deals

function DealsPanel({ tx, mode, onMode, ids, onChange, coupons }) {
  const [info, setInfo] = useState({}); // id -> product, or null when it doesn't exist
  const [term, setTerm] = useState('');
  const [results, setResults] = useState(null);
  const [searching, setSearching] = useState(false);
  const [offer, setOffer] = useState(null); // what the popup would show with this form
  const searchId = useId();
  const name = useId();

  // Details of chosen products not seen yet (also hidden ones: the admin API has them all)
  const idsKey = ids.join(',');
  useEffect(() => {
    const missing = ids.filter((id) => !(id in info));
    if (!missing.length) return;
    Promise.all(missing.map((id) => api.get(`/api/admin/products/${id}`).then((res) => [id, res.data]).catch(() => [id, null])))
      .then((pairs) => setInfo((cur) => ({ ...cur, ...Object.fromEntries(pairs) })));
  }, [idsKey]); // eslint-disable-line react-hooks/exhaustive-deps

  // Search, a moment after typing stops
  useEffect(() => {
    const q = term.trim();
    if (!q) { setResults(null); return undefined; }
    setSearching(true);
    const timer = setTimeout(() => {
      api.get('/api/admin/products', { params: { search: q, limit: 8 } })
        .then((res) => {
          const list = Array.isArray(res.data) ? res.data : [];
          setResults(list);
          setInfo((cur) => ({ ...cur, ...Object.fromEntries(list.map((p) => [String(p.id), p])) }));
        })
        .catch(() => setResults([]))
        .finally(() => setSearching(false));
    }, 300);
    return () => clearTimeout(timer);
  }, [term]);

  // The deals (and coupons) the popup would show with these settings
  const offerKey = JSON.stringify([coupons, ids]);
  useEffect(() => {
    let alive = true;
    const timer = setTimeout(() => {
      api.post(`${ADMIN_API}/preview`, { coupons, products: ids })
        .then((res) => { if (alive) setOffer(res.data); })
        .catch(() => { if (alive) setOffer(null); });
    }, 400);
    return () => { alive = false; clearTimeout(timer); };
  }, [offerKey]); // eslint-disable-line react-hooks/exhaustive-deps

  const full = ids.length >= MAX_DEALS;
  const add = (id) => { if (!ids.includes(id) && !full) onChange([...ids, id]); };
  const move = (from, to) => {
    const next = [...ids];
    const [id] = next.splice(from, 1);
    next.splice(to, 0, id);
    onChange(next);
  };

  const modes = [
    { value: 'auto', label: tx('dealsAuto'), hint: tx('dealsAutoHint') },
    { value: 'chosen', label: tx('dealsChosen'), hint: tx('dealsChosenHint', { max: MAX_DEALS }) },
  ];

  return (
    <Panel title={tx('dealsTitle')} description={tx('dealsHint')} bodyClassName="space-y-4 p-5">
      <fieldset className="grid gap-2 sm:grid-cols-2">
        <legend className="sr-only">{tx('dealsTitle')}</legend>
        {modes.map((m) => (
          <label key={m.value} className={`flex cursor-pointer gap-3 rounded-xl p-3 ring-1 ${mode === m.value ? 'bg-primary-50/60 ring-primary-300' : 'ring-slate-200 hover:bg-slate-50'}`}>
            <input type="radio" name={name} value={m.value} checked={mode === m.value} onChange={() => onMode(m.value)} className="mt-1 accent-primary-600" />
            <span>
              <span className="block text-sm font-bold text-slate-800">{m.label}</span>
              <span className="mt-0.5 block text-xs text-slate-500">{m.hint}</span>
            </span>
          </label>
        ))}
      </fieldset>

      {mode === 'chosen' && (
        <div className="space-y-3">
          {ids.length === 0 ? (
            <p className="rounded-xl border border-dashed border-slate-200 p-4 text-sm text-slate-500">{tx('dealsEmpty')}</p>
          ) : (
            <ol className="space-y-2">
              {ids.map((id, i) => {
                const p = info[id];
                const label = p ? getText(p.name) || `#${id}` : `#${id}`;
                return (
                  <li key={id} className={`flex items-center gap-3 rounded-xl p-2.5 ring-1 ${p === null ? 'bg-amber-50/60 ring-amber-200' : 'ring-slate-200'}`}>
                    <ProductThumb product={p} />
                    <div className="min-w-0 flex-1">
                      {p === null ? (
                        <p className="text-sm font-semibold text-amber-800">{tx('deleted', { id })}</p>
                      ) : (
                        <>
                          <p className="truncate text-sm font-bold text-slate-800">{label}</p>
                          {p && <ProductMeta tx={tx} product={p} />}
                        </>
                      )}
                    </div>
                    <RowButtons
                      name={label}
                      tx={tx}
                      first={i === 0}
                      last={i === ids.length - 1}
                      onUp={() => move(i, i - 1)}
                      onDown={() => move(i, i + 1)}
                      onRemove={() => onChange(ids.filter((x) => x !== id))}
                    />
                  </li>
                );
              })}
            </ol>
          )}

          <div>
            <label htmlFor={searchId} className="mb-1.5 block text-xs font-bold text-slate-600">{tx('searchProducts')}</label>
            <div className="relative">
              <input id={searchId} type="search" value={term} onChange={(e) => setTerm(e.target.value)} disabled={full} className="input" autoComplete="off" />
              {searching && <Loader2 className="absolute end-3 top-1/2 h-4 w-4 -translate-y-1/2 animate-spin text-slate-400" aria-hidden="true" />}
            </div>
            {results && (
              <ul className="mt-2 divide-y divide-slate-100 rounded-xl ring-1 ring-slate-200" aria-live="polite">
                {results.length === 0 && <li className="p-3 text-sm text-slate-500">{tx('noResults')}</li>}
                {results.map((p) => {
                  const id = String(p.id);
                  const added = ids.includes(id);
                  return (
                    <li key={id} className="flex items-center gap-3 p-2.5">
                      <ProductThumb product={p} />
                      <div className="min-w-0 flex-1">
                        <p className="truncate text-sm font-bold text-slate-800">{getText(p.name) || `#${id}`}</p>
                        <ProductMeta tx={tx} product={p} />
                      </div>
                      <button type="button" onClick={() => add(id)} disabled={added || full} className="btn-outline btn-sm">
                        {added ? <CheckCircle2 className="h-4 w-4" aria-hidden="true" /> : <Plus className="h-4 w-4" aria-hidden="true" />} {added ? tx('added') : tx('add')}
                      </button>
                    </li>
                  );
                })}
              </ul>
            )}
          </div>
        </div>
      )}

      {offer && (
        <div className="rounded-xl bg-slate-50 p-3 ring-1 ring-slate-100">
          <p className="mb-2 text-xs font-bold text-slate-500">{tx('nowShowing')}</p>
          {offer.products.length === 0 && offer.coupons.length === 0 && (
            <p className="flex items-center gap-1.5 text-sm font-semibold text-amber-800"><AlertTriangle className="h-4 w-4" aria-hidden="true" /> {tx('nothingToShow')}</p>
          )}
          {offer.products.length > 0 && (
            <ul className="flex gap-2 overflow-x-auto pb-1">
              {offer.products.map((p) => (
                <li key={p.id} className="w-24 shrink-0">
                  <ProductThumb product={p} size="h-24 w-24" />
                  <p className="mt-1 truncate text-[11px] font-semibold text-slate-700">{getText(p.name)}</p>
                  <p className="text-[11px] font-bold text-secondary">{formatPrice(p.price)}</p>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </Panel>
  );
}

function ProductThumb({ product, size = 'h-11 w-11' }) {
  const src = product ? photoOf(product) : '';
  return (
    <span className={`${size} block shrink-0 overflow-hidden rounded-lg bg-slate-100 ring-1 ring-slate-200`}>
      {src && <img src={src} alt="" loading="lazy" className="h-full w-full object-cover" />}
    </span>
  );
}

function ProductMeta({ tx, product }) {
  return (
    <p className="flex flex-wrap items-center gap-1.5 text-xs text-slate-500">
      <span dir="ltr">#{product.id}</span>
      <span>· {formatPrice(product.price)}</span>
      {product.is_active === false && <span className="rounded-full bg-slate-100 px-1.5 py-0.5 text-[10px] font-bold text-slate-600">{tx('hidden')}</span>}
      {isSoldOut(product) && <span className="rounded-full bg-rose-50 px-1.5 py-0.5 text-[10px] font-bold text-rose-700">{tx('soldOut')}</span>}
    </p>
  );
}

// ---------------------------------------------------------------- rules

function RulesPanel({ tx, form, update, fieldError }) {
  const toggleIn = (list, value) => (list.includes(value) ? list.filter((x) => x !== value) : [...list, value]);
  return (
    <Panel title={tx('rulesTitle')} description={tx('rulesHint')} bodyClassName="grid gap-6 p-5 lg:grid-cols-2">
      <Choice
        legend={tx('audience')}
        value={form.audience}
        onChange={(audience) => update({ audience })}
        options={AUDIENCES.map((a) => ({ value: a, label: tx(`audience_${a}`), hint: a === 'new' ? tx('audience_new_hint') : '' }))}
      />

      <fieldset>
        <legend className="mb-2 text-xs font-bold text-slate-600">{tx('pages')}</legend>
        <div className="grid gap-1.5 sm:grid-cols-2">
          {PAGE_TYPES.map((page) => (
            <Check key={page} checked={form.pages.includes(page)} onChange={() => update({ pages: toggleIn(form.pages, page) })} label={tx(`page_${page}`)} />
          ))}
        </div>
        <p className="mt-2 text-[11px] text-slate-500">{tx('pagesHint')}</p>
        {fieldError('pages') && <p className="mt-1 text-xs font-semibold text-rose-600" role="alert">{fieldError('pages')}</p>}
      </fieldset>

      <Choice
        legend={tx('devices')}
        value={form.devices}
        onChange={(devices) => update({ devices })}
        options={DEVICES.map((d) => ({ value: d, label: tx(`device_${d}`) }))}
      />

      <fieldset>
        <legend className="mb-2 text-xs font-bold text-slate-600">{tx('languages')}</legend>
        <div className="flex flex-wrap gap-1.5">
          {LANGUAGES.map((l) => (
            <Check key={l.code} checked={form.languages.includes(l.code)} onChange={() => update({ languages: toggleIn(form.languages, l.code) })} label={l.name} compact />
          ))}
        </div>
        <p className="mt-2 text-[11px] text-slate-500">{form.languages.length ? tx('languagesHint') : tx('allLanguages')}</p>
      </fieldset>

      <div className="space-y-3">
        <Choice
          legend={tx('trigger')}
          value={form.trigger}
          onChange={(trigger) => update({ trigger })}
          options={TRIGGERS.map((tr) => ({ value: tr, label: tx(`trigger_${tr}`), hint: tr === 'exit' || tr === 'button' ? tx(`trigger_${tr}_hint`) : '' }))}
        />
        {/* (no seconds or scrolling to set when only the gift button opens it) */}
        <div className={`grid gap-3 sm:grid-cols-2 ${form.trigger === 'button' ? 'hidden' : ''}`}>
          {form.trigger === 'scroll' ? (
            <Field label={tx('scrollPercent')}>
              <input type="number" min={5} max={100} step={5} value={form.scrollPercent} onChange={(e) => update({ scrollPercent: e.target.value === '' ? '' : Number(e.target.value) })} className="input" />
            </Field>
          ) : (
            <Field label={tx('delaySeconds')}>
              <input type="number" min={0} max={120} value={form.delaySeconds} onChange={(e) => update({ delaySeconds: e.target.value === '' ? '' : Number(e.target.value) })} className="input" />
            </Field>
          )}
        </div>
      </div>

      <div className="space-y-3">
        <Choice
          legend={tx('frequency')}
          value={form.frequency}
          onChange={(frequency) => update({ frequency })}
          options={FREQUENCIES.map((f) => ({ value: f, label: tx(`frequency_${f}`) }))}
        />
      </div>

      <Field label={tx('countdownHours')} hint={tx('countdownHint')}>
        <input type="number" min={0} max={720} value={form.countdownHours} onChange={(e) => update({ countdownHours: e.target.value === '' ? '' : Number(e.target.value) })} className="input" />
      </Field>

      <div>
        <div className="grid gap-3 sm:grid-cols-2">
          <DateField label={tx('startsAt')} clear={tx('clear')} value={form.startsAt} onChange={(startsAt) => update({ startsAt })} />
          <DateField label={tx('endsAt')} clear={tx('clear')} value={form.endsAt} onChange={(endsAt) => update({ endsAt })} error={fieldError('endsAt')} />
        </div>
        <p className="mt-2 text-[11px] text-slate-500">{tx('datesHint')}</p>
      </div>

      <div className="lg:col-span-2">
        <Toggle
          checked={form.hideWhenCollected}
          onChange={(hideWhenCollected) => update({ hideWhenCollected })}
          label={tx('hideWhenCollected')}
          description={tx('hideWhenCollectedHint')}
        />
      </div>
    </Panel>
  );
}

function Choice({ legend, value, onChange, options }) {
  const name = useId();
  return (
    <fieldset>
      <legend className="mb-2 text-xs font-bold text-slate-600">{legend}</legend>
      <div className="space-y-1.5">
        {options.map((o) => (
          <label key={o.value} className={`flex cursor-pointer gap-2.5 rounded-lg px-3 py-2 ring-1 ${value === o.value ? 'bg-primary-50/60 ring-primary-300' : 'ring-slate-200 hover:bg-slate-50'}`}>
            <input type="radio" name={name} value={o.value} checked={value === o.value} onChange={() => onChange(o.value)} className="mt-0.5 accent-primary-600" />
            <span className="min-w-0">
              <span className="block text-sm font-semibold text-slate-800">{o.label}</span>
              {o.hint && <span className="block text-[11px] text-slate-500">{o.hint}</span>}
            </span>
          </label>
        ))}
      </div>
    </fieldset>
  );
}

function Check({ checked, onChange, label, compact = false }) {
  return (
    <label className={`flex cursor-pointer items-center gap-2 rounded-lg ring-1 ${compact ? 'px-2.5 py-1.5' : 'px-3 py-2'} ${checked ? 'bg-primary-50/60 ring-primary-300' : 'ring-slate-200 hover:bg-slate-50'}`}>
      <input type="checkbox" checked={checked} onChange={onChange} className="accent-primary-600" />
      <span className="text-sm font-semibold text-slate-800">{label}</span>
    </label>
  );
}

function DateField({ label, clear, value, onChange, error }) {
  const id = useId();
  return (
    <div>
      <label htmlFor={id} className="mb-1.5 block text-xs font-bold text-slate-600">{label}</label>
      <span className="flex items-center gap-1.5">
        <input
          id={id}
          type="datetime-local"
          value={toLocalInput(value)}
          onChange={(e) => onChange(fromLocalInput(e.target.value))}
          className="input"
          dir="ltr"
          aria-invalid={error ? true : undefined}
          aria-describedby={error ? `${id}-error` : undefined}
        />
        {value && (
          <button type="button" onClick={() => onChange('')} className="grid h-10 w-10 shrink-0 place-items-center rounded-lg text-slate-500 hover:bg-slate-100" aria-label={`${clear}: ${label}`} title={clear}>
            <X className="h-4 w-4" aria-hidden="true" />
          </button>
        )}
      </span>
      {error && <p id={`${id}-error`} className="mt-1 text-xs font-semibold text-rose-600" role="alert">{error}</p>}
    </div>
  );
}

// ---------------------------------------------------------------- texts and look

function LookPanel({ tx, form, update, fieldError }) {
  const { settings } = useSiteSettings();
  const storeColor = settings.theme?.primary || '#000000';
  return (
    <Panel title={tx('lookTitle')} bodyClassName="grid gap-5 p-5 sm:grid-cols-2">
      <LocalizedField tx={tx} label={tx('titleField')} name="title" value={form.title} onChange={(title) => update({ title })} />
      <LocalizedField tx={tx} label={tx('subtitleField')} name="subtitle" value={form.subtitle} onChange={(subtitle) => update({ subtitle })} />
      <LocalizedField tx={tx} label={tx('buttonTextField')} name="buttonText" value={form.buttonText} onChange={(buttonText) => update({ buttonText })} />
      <Field label={tx('buttonLink')} hint={tx('buttonLinkHint')} error={fieldError('buttonLink')}>
        <input value={form.buttonLink} onChange={(e) => update({ buttonLink: e.target.value })} className="input" dir="ltr" autoComplete="off" />
      </Field>
      <div>
        <ImageField label={tx('image')} value={form.image || ''} onChange={(image) => update({ image: image || '' })} />
      </div>
      <Field label={tx('accentColor')} hint={tx('accentHint')}>
        <span className="flex flex-wrap items-center gap-2">
          <input
            type="color"
            value={HEX.test(form.accentColor) ? form.accentColor : storeColor}
            onChange={(e) => update({ accentColor: e.target.value })}
            className="h-10 w-12 cursor-pointer rounded-lg border border-slate-200 bg-white p-1"
            aria-label={tx('accentColor')}
          />
          <input value={form.accentColor} onChange={(e) => update({ accentColor: e.target.value.trim() })} className="input w-32 font-mono text-xs" dir="ltr" placeholder={storeColor} />
          {form.accentColor && <button type="button" onClick={() => update({ accentColor: '' })} className="text-xs font-bold text-primary-600 hover:underline">{tx('storeColor')}</button>}
        </span>
      </Field>
    </Panel>
  );
}

// Text per language ({ en, de, … }), with the plugin's default text as the placeholder
function LocalizedField({ tx, label, name, value, onChange }) {
  const [lang, setLang] = useState('en');
  const current = value && typeof value === 'object' ? value : { en: typeof value === 'string' ? value : '' };
  const id = useId();
  return (
    <div>
      <label htmlFor={id} className="mb-1.5 block text-xs font-bold text-slate-600">{label}</label>
      <div className="mb-1.5 flex flex-wrap gap-1" role="group" aria-label={label}>
        {LANGUAGES.map((l) => (
          <button
            key={l.code}
            type="button"
            onClick={() => setLang(l.code)}
            aria-pressed={lang === l.code}
            title={current[l.code] ? l.name : `${l.name}: ${tx('missingLanguage')}`}
            className={`rounded-lg px-2 py-1 text-[11px] font-bold ${lang === l.code ? 'bg-primary-50 text-primary-700' : 'text-slate-500 hover:bg-slate-100'}`}
          >
            {l.short}{current[l.code] ? '' : ' ·'}
          </button>
        ))}
      </div>
      <input
        id={id}
        value={current[lang] || ''}
        onChange={(e) => onChange({ ...current, [lang]: e.target.value })}
        dir={lang === 'ar' ? 'rtl' : 'ltr'}
        lang={lang}
        placeholder={DEFAULTS[name]?.[lang] || ''}
        className="input"
      />
    </div>
  );
}

// ---------------------------------------------------------------- preview

// The real popup, with the unsaved settings and the offer they would give. Its links don't
// leave this page.
function Preview({ tx, form, onClose }) {
  const { settings } = useSiteSettings();
  const config = useMemo(() => normalizeConfig(toConfig(form)), [form]);
  const [offer, setOffer] = useState(null);
  const [error, setError] = useState('');
  const [collected, setCollected] = useState([]);
  const [now, setNow] = useState(() => Date.now());
  const [start] = useState(() => Date.now());

  useEffect(() => {
    api.post(`${ADMIN_API}/preview`, { coupons: config.coupons, products: config.products })
      .then((res) => setOffer({ coupons: res.data?.coupons || [], products: res.data?.products || [] }))
      .catch((err) => setError(getErrorMessage(err)));
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);

  useEffect(() => {
    if (!error) return undefined;
    const onKey = (e) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [error, onClose]);

  const custom = HEX.test(config.accentColor) ? config.accentColor : '';
  const accent = custom || 'var(--color-primary-500)';
  const onAccent = contrastText(custom || settings.theme?.primary);
  const coupons = offer?.coupons || [];
  let endsAt = null;
  if (config.countdownHours > 0 && coupons.length) {
    const lastExpiry = coupons.every((c) => c.expiresAt) ? Math.max(...coupons.map((c) => Date.parse(c.expiresAt))) : Infinity;
    const campaignEnd = config.endsAt ? Date.parse(config.endsAt) : Infinity;
    endsAt = Math.min(start + config.countdownHours * 3600 * 1000, lastExpiry, campaignEnd);
  }
  const stay = (e) => e?.preventDefault?.();

  if (error || (offer && !offer.coupons.length && !offer.products.length)) {
    return (
      <div className="fixed inset-0 z-[60] grid place-items-center bg-black/50 p-4" role="dialog" aria-modal="true" aria-label={tx('preview')} onClick={onClose}>
        <div className="card max-w-sm p-5 text-center" onClick={(e) => e.stopPropagation()}>
          <AlertTriangle className="mx-auto h-6 w-6 text-amber-500" aria-hidden="true" />
          <p className="mt-2 text-sm font-semibold text-slate-700">{error || tx('nothingToShow')}</p>
          <button type="button" onClick={onClose} className="btn-outline btn-sm mt-4" autoFocus>OK</button>
        </div>
      </div>
    );
  }
  if (!offer) {
    return <div className="fixed inset-0 z-[60] grid place-items-center bg-black/30"><Loader2 className="h-7 w-7 animate-spin text-white" aria-label={tx('preview')} /></div>;
  }
  return (
    <Suspense fallback={null}>
      <div className="pointer-events-none fixed inset-x-0 top-3 z-[80] flex justify-center px-4">
        <p className="rounded-full bg-secondary px-3 py-1.5 text-xs font-bold text-white shadow-lg">{tx('previewNote')}</p>
      </div>
      <GiftPopup
        config={config}
        offer={offer}
        collected={collected}
        onCollect={(list) => setCollected((cur) => [...new Set([...cur, ...list.map((c) => c.code)])])}
        onClose={onClose}
        onNavigate={stay}
        endsAt={endsAt}
        now={now}
        accent={accent}
        onAccent={onAccent}
      />
    </Suspense>
  );
}
