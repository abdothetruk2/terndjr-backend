import React, { useState } from 'react';
import { Check, Copy } from 'lucide-react';
import useLanguage from '../../i18n/useLanguage';

// Pieces of the service pages (Admin > Sign-in & services, Admin > Payments)

export const isMask = (v) => /^•+$/.test(v || '');

// on | off | setup | test | live
export function ServiceStatus({ state, label }) {
  const { t } = useLanguage('admin');
  const styles = {
    on: 'bg-emerald-50 text-emerald-700',
    live: 'bg-emerald-50 text-emerald-700',
    off: 'bg-slate-100 text-slate-500',
    setup: 'bg-amber-50 text-amber-800',
    test: 'bg-sky-50 text-sky-800',
  };
  return <span className={`rounded-full px-2.5 py-1 text-[11px] font-extrabold ${styles[state] || styles.off}`}>{label || t(`integrations.status.${state}`)}</span>;
}

export function CopyValue({ value }) {
  const { t } = useLanguage('admin');
  const [copied, setCopied] = useState(false);
  return (
    <span className="mt-1 flex items-center gap-2">
      <code className="min-w-0 flex-1 truncate rounded-lg bg-slate-100 px-2.5 py-1.5 font-mono text-xs text-slate-700" dir="ltr" title={value}>{value}</code>
      <button
        type="button"
        onClick={() => navigator.clipboard?.writeText(value).then(() => { setCopied(true); setTimeout(() => setCopied(false), 1500); })}
        className="btn-outline btn-sm shrink-0 px-2.5"
        title={t('integrations.copy')}
      >
        {copied ? <Check className="h-4 w-4 text-emerald-600" aria-hidden="true" /> : <Copy className="h-4 w-4" aria-hidden="true" />}
        <span className="sr-only">{t('integrations.copy')}</span>
      </button>
    </span>
  );
}

export function Steps({ items }) {
  return (
    <ol className="list-decimal space-y-1.5 ps-5 text-xs leading-5 text-slate-600 marker:font-bold marker:text-slate-400">
      {items.filter(Boolean).map((item, i) => <li key={i}>{item}</li>)}
    </ol>
  );
}

export function SecretInput({ value, onChange, placeholder, id }) {
  return (
    <input
      id={id}
      type="password"
      value={value || ''}
      onFocus={(e) => { if (isMask(e.target.value)) e.target.select(); }}
      onChange={(e) => onChange(e.target.value.trim())}
      autoComplete="new-password"
      spellCheck={false}
      maxLength={200}
      dir="ltr"
      placeholder={placeholder}
      className="input font-mono"
    />
  );
}

export function ExternalLinkText({ href, children }) {
  return <a href={href} target="_blank" rel="noopener noreferrer" className="font-bold text-primary-600 hover:underline">{children}</a>;
}
