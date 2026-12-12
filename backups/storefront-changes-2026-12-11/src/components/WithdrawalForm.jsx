import React, { useEffect, useId, useState } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { Loader2, Printer, FileCheck2, RotateCcw } from 'lucide-react';
import api, { getErrorMessage } from '../services/api';
import useLanguage from '../i18n/useLanguage';
import { useAuth } from '../context/AuthContext';

// The withdrawal function (§ 356a BGB): reachable from every page ("Withdraw from contract"
// in the footer), works without signing in, asks for the name, the order (or which part of
// it) and the email address for the receipt, and is sent with "Confirm withdrawal".
// The answer is an acknowledgement of receipt with date and time: it does not say whether
// the withdrawal is valid (the shop checks that afterwards).
// POST /api/orders/withdrawal { orderNumber, name, email?, message? }
const EMPTY = { orderNumber: '', name: '', email: '', message: '' };

export default function WithdrawalForm() {
  const { t, locale } = useLanguage();
  const { user } = useAuth();
  const { search } = useLocation();
  const id = useId();
  const [form, setForm] = useState(() => ({
    ...EMPTY,
    orderNumber: (new URLSearchParams(search).get('order') || '').trim().toUpperCase().slice(0, 40),
  }));
  const [errors, setErrors] = useState({});
  const [state, setState] = useState({ status: 'idle', error: '', receipt: null }); // idle | sending | done
  const [orders, setOrders] = useState([]);

  // Signed in: the account's email and own order numbers are offered
  useEffect(() => {
    if (user?.email) setForm((f) => (f.email ? f : { ...f, email: user.email }));
  }, [user?.email]);
  useEffect(() => {
    if (!user) { setOrders([]); return undefined; }
    let alive = true;
    api.get('/api/orders/my-orders')
      .then((res) => { if (alive) setOrders((Array.isArray(res.data) ? res.data : []).filter((o) => o.status !== 'cancelled')); })
      .catch(() => {});
    return () => { alive = false; };
  }, [user]);
  // An own order picked: its delivery name, if no name was typed yet
  useEffect(() => {
    const order = orders.find((o) => o.orderNumber === form.orderNumber);
    const fullName = order?.shippingAddress?.fullName;
    if (fullName) setForm((f) => (f.name ? f : { ...f, name: fullName }));
  }, [form.orderNumber, orders]);

  const set = (key) => (e) => {
    const value = key === 'orderNumber' ? e.target.value.toUpperCase() : e.target.value;
    setForm((f) => ({ ...f, [key]: value }));
    if (errors[key]) setErrors((x) => ({ ...x, [key]: '' }));
  };

  async function handleSubmit(e) {
    e.preventDefault();
    const next = {};
    if (!form.orderNumber.trim()) next.orderNumber = t('withdrawal.errors.orderNumber');
    if (!form.name.trim()) next.name = t('withdrawal.errors.name');
    const email = form.email.trim();
    if ((!user || email) && !/^\S+@\S+\.\S+$/.test(email)) next.email = t('validation.email');
    setErrors(next);
    if (Object.keys(next).length) {
      document.getElementById(`${id}-${Object.keys(next)[0]}`)?.focus();
      return;
    }
    setState({ status: 'sending', error: '', receipt: null });
    try {
      const res = await api.post('/api/orders/withdrawal', {
        orderNumber: form.orderNumber.trim(),
        name: form.name.trim(),
        email,
        message: form.message.trim(),
      });
      setState({ status: 'done', error: '', receipt: res.data });
    } catch (err) {
      setState({ status: 'idle', error: getErrorMessage(err), receipt: null });
    }
  }

  function startOver() {
    setForm({ ...EMPTY, email: user?.email || '' });
    setErrors({});
    setState({ status: 'idle', error: '', receipt: null });
  }

  if (state.status === 'done' && state.receipt) {
    const r = state.receipt;
    const at = new Date(r.requestedAt);
    const date = new Intl.DateTimeFormat(locale, { dateStyle: 'long' }).format(at);
    const time = new Intl.DateTimeFormat(locale, { hour: '2-digit', minute: '2-digit', second: '2-digit', timeZoneName: 'short' }).format(at);
    return (
      <div role="status" aria-live="polite" className="rounded-2xl border border-emerald-200 bg-emerald-50/70 p-5 print:border-slate-300 print:bg-white">
        <h3 className="flex items-center gap-2 text-base font-black text-secondary">
          <FileCheck2 className="h-5 w-5 text-emerald-600" aria-hidden="true" /> {t('withdrawal.receiptTitle')}
        </h3>
        <p className="mt-2 text-sm text-slate-700">{t('withdrawal.receiptText', { date, time })}</p>
        <dl className="mt-4 grid gap-x-6 gap-y-2 text-sm sm:grid-cols-[auto_1fr]">
          <dt className="font-semibold text-slate-500">{t('withdrawal.name')}</dt>
          <dd className="text-slate-800">{r.name}</dd>
          <dt className="font-semibold text-slate-500">{t('withdrawal.orderNumber')}</dt>
          <dd className="font-mono text-slate-800" dir="ltr">{r.orderNumber}</dd>
          <dt className="font-semibold text-slate-500">{t('withdrawal.items')}</dt>
          <dd className="whitespace-pre-line text-slate-800">{r.message || t('withdrawal.wholeOrder')}</dd>
          <dt className="font-semibold text-slate-500">{t('withdrawal.email')}</dt>
          <dd className="text-slate-800" dir="ltr">{r.email}</dd>
          <dt className="font-semibold text-slate-500">{t('withdrawal.received')}</dt>
          <dd className="text-slate-800">{date}, {time}</dd>
        </dl>
        <p className="mt-4 text-sm text-slate-600">
          {r.emailed ? t('withdrawal.receiptEmailed', { email: r.email }) : t('withdrawal.receiptSave')}
        </p>
        <div className="mt-4 flex flex-wrap gap-2 print:hidden">
          <button type="button" onClick={() => window.print()} className="btn-outline btn-sm">
            <Printer className="h-4 w-4" aria-hidden="true" /> {t('withdrawal.print')}
          </button>
          <button type="button" onClick={startOver} className="btn-light btn-sm">
            <RotateCcw className="h-4 w-4" aria-hidden="true" /> {t('withdrawal.another')}
          </button>
        </div>
      </div>
    );
  }

  const sending = state.status === 'sending';
  const field = (key, label, input, hint) => (
    <div>
      <label htmlFor={`${id}-${key}`} className="mb-1.5 block text-sm font-bold text-secondary">{label}</label>
      {input}
      {errors[key]
        ? <p id={`${id}-${key}-error`} className="mt-1 text-xs font-semibold text-rose-600">{errors[key]}</p>
        : hint && <p id={`${id}-${key}-hint`} className="mt-1 text-xs text-slate-500">{hint}</p>}
    </div>
  );
  const describedBy = (key, hint) => (errors[key] ? `${id}-${key}-error` : hint ? `${id}-${key}-hint` : undefined);

  return (
    <form onSubmit={handleSubmit} noValidate className="space-y-4 rounded-2xl border border-slate-200 bg-white p-5 print:hidden">
      <p className="text-sm leading-6 text-slate-600">{t('withdrawal.intro')}</p>
      <div className="grid gap-4 sm:grid-cols-2">
        {field('orderNumber', t('withdrawal.orderNumber'), (
          <>
            <input
              id={`${id}-orderNumber`}
              value={form.orderNumber}
              onChange={set('orderNumber')}
              list={orders.length ? `${id}-orders` : undefined}
              maxLength={40}
              autoComplete="off"
              dir="ltr"
              className="input font-mono"
              aria-invalid={Boolean(errors.orderNumber)}
              aria-describedby={describedBy('orderNumber', true)}
            />
            {orders.length > 0 && (
              <datalist id={`${id}-orders`}>
                {orders.map((o) => <option key={o._id} value={o.orderNumber} />)}
              </datalist>
            )}
          </>
        ), user ? t('withdrawal.orderHintSignedIn') : t('withdrawal.orderHint'))}
        {field('name', t('withdrawal.name'), (
          <input
            id={`${id}-name`}
            value={form.name}
            onChange={set('name')}
            maxLength={100}
            autoComplete="name"
            className="input"
            aria-invalid={Boolean(errors.name)}
            aria-describedby={describedBy('name', false)}
          />
        ))}
      </div>
      {field('email', t('withdrawal.email'), (
        <input
          id={`${id}-email`}
          type="email"
          value={form.email}
          onChange={set('email')}
          maxLength={254}
          autoComplete="email"
          dir="ltr"
          className="input"
          aria-invalid={Boolean(errors.email)}
          aria-describedby={describedBy('email', true)}
        />
      ), user ? t('withdrawal.emailHintSignedIn') : t('withdrawal.emailHint'))}
      {field('message', t('withdrawal.itemsOptional'), (
        <textarea
          id={`${id}-message`}
          value={form.message}
          onChange={set('message')}
          rows={3}
          maxLength={1000}
          className="input"
          aria-describedby={describedBy('message', true)}
        />
      ), t('withdrawal.itemsHint'))}

      {state.error && <p role="alert" className="rounded-xl bg-rose-50 px-3 py-2 text-sm font-semibold text-rose-700">{state.error}</p>}

      <div className="flex flex-wrap items-center gap-3">
        <button type="submit" className="btn-primary" disabled={sending}>
          {sending && <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />}
          {t('withdrawal.submit')}
        </button>
        {!user && <Link to="/login" state={{ from: '/withdrawal' }} className="text-xs font-semibold text-primary-600 hover:underline">{t('withdrawal.signInOptional')}</Link>}
      </div>
      <p className="text-xs leading-5 text-slate-500">{t('withdrawal.alternative')}</p>
    </form>
  );
}
