import React, { useEffect, useMemo, useState } from 'react';
import { Loader2, RotateCcw, Search } from 'lucide-react';
import { Panel, Toggle } from './AdminUI';
import useLanguage from '../../i18n/useLanguage';
import { LANGUAGES } from '../../i18n/languages';
import { loadBuiltInTexts } from '../../i18n';
import { flattenTexts } from '../../i18n/overrides';

// Admin > Appearance > Texts: replace any store text, per language.
//   value:    settings.texts  { [lang]: { 'about.title': '…' } }
//   onChange: (patch) => …    patch = { [lang]: { … } }
// The built-in texts come from src/locales/<lang>/common.json; an empty box = built-in text.

const PAGE_SIZE = 40;
const PLACEHOLDER = /(\{\{\s*[\w.]+\s*\}\}|<\/?\w+\s*\/?>)/g;

export default function TextsEditor({ value, onChange, lang, onLangChange }) {
  const { t } = useLanguage('admin');
  const [builtIn, setBuiltIn] = useState(null);
  const [english, setEnglish] = useState(null);
  const [query, setQuery] = useState('');
  const [group, setGroup] = useState('');
  const [onlyChanged, setOnlyChanged] = useState(false);
  const [limit, setLimit] = useState(PAGE_SIZE);

  useEffect(() => {
    let alive = true;
    setBuiltIn(null);
    Promise.all([loadBuiltInTexts(lang), lang === 'en' ? null : loadBuiltInTexts('en')]).then(([texts, en]) => {
      if (!alive) return;
      setBuiltIn(flattenTexts(texts));
      setEnglish(en ? Object.fromEntries(flattenTexts(en)) : null);
    });
    return () => { alive = false; };
  }, [lang]);
  useEffect(() => setLimit(PAGE_SIZE), [query, group, onlyChanged, lang]);

  const overrides = value?.[lang] || {};
  const changedCount = Object.keys(overrides).length;
  const groups = useMemo(() => [...new Set((builtIn || []).map(([key]) => key.split('.')[0]))].sort(), [builtIn]);

  const rows = useMemo(() => {
    const q = query.trim().toLowerCase();
    return (builtIn || []).filter(([key, text]) => {
      if (group && !key.startsWith(`${group}.`)) return false;
      if (onlyChanged && !(key in overrides)) return false;
      if (!q) return true;
      return key.toLowerCase().includes(q) || text.toLowerCase().includes(q) || (overrides[key] || '').toLowerCase().includes(q);
    });
  }, [builtIn, query, group, onlyChanged, overrides]);

  function setText(key, text) {
    const next = { ...overrides };
    if (text) next[key] = text;
    else delete next[key];
    onChange({ [lang]: next });
  }

  const dir = LANGUAGES.find((l) => l.code === lang)?.dir || (lang === 'ar' ? 'rtl' : 'ltr');

  return (
    <div className="space-y-4">
      <Panel title={t('texts.title')} description={t('texts.intro')} bodyClassName="space-y-3 p-5">
        <div className="grid gap-2 sm:grid-cols-2">
          <label className="text-xs font-bold text-slate-600">
            {t('appearance.textLanguage')}
            <select value={lang} onChange={(e) => onLangChange(e.target.value)} className="input mt-1.5">
              {LANGUAGES.map((l) => (
                <option key={l.code} value={l.code}>
                  {l.name}{value?.[l.code] && Object.keys(value[l.code]).length ? ` (${Object.keys(value[l.code]).length})` : ''}
                </option>
              ))}
            </select>
          </label>
          <label className="text-xs font-bold text-slate-600">
            {t('texts.group')}
            <select value={group} onChange={(e) => setGroup(e.target.value)} className="input mt-1.5">
              <option value="">{t('texts.allGroups')}</option>
              {groups.map((g) => <option key={g} value={g}>{g}</option>)}
            </select>
          </label>
        </div>
        <label className="relative block">
          <Search className="pointer-events-none absolute start-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" aria-hidden="true" />
          <input type="search" value={query} onChange={(e) => setQuery(e.target.value)} placeholder={t('texts.search')} aria-label={t('texts.search')} className="input ps-9" />
        </label>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <Toggle checked={onlyChanged} onChange={setOnlyChanged} label={t('texts.onlyChanged', { count: changedCount })} />
          {changedCount > 0 && (
            <button type="button" onClick={() => onChange({ [lang]: {} })} className="btn-outline btn-sm text-rose-600">
              <RotateCcw className="h-4 w-4" aria-hidden="true" /> {t('texts.resetAll')}
            </button>
          )}
        </div>
        <p className="text-[11px] text-slate-400">{t('texts.placeholderHint')}</p>
      </Panel>

      <Panel title={t('texts.results', { count: rows.length })} bodyClassName="divide-y divide-slate-100">
        {!builtIn && <div className="grid place-items-center p-8"><Loader2 className="h-6 w-6 animate-spin text-primary-500" aria-hidden="true" /></div>}
        {builtIn && rows.length === 0 && <p className="p-5 text-sm text-slate-500">{t('texts.none')}</p>}
        {rows.slice(0, limit).map(([key, text]) => {
          const custom = overrides[key] || '';
          const long = text.length > 70 || custom.length > 70;
          const Tag = long ? 'textarea' : 'input';
          const tokens = text.match(PLACEHOLDER);
          const missing = custom && tokens ? tokens.filter((token) => !custom.includes(token)) : [];
          return (
            <div key={key} className={`space-y-1.5 p-4 ${custom ? 'bg-primary-50/40' : ''}`}>
              <div className="flex items-center gap-2">
                <code className="min-w-0 flex-1 truncate font-mono text-[11px] text-slate-500" dir="ltr" title={key}>{key}</code>
                {custom && (
                  <button type="button" onClick={() => setText(key, '')} className="inline-flex items-center gap-1 text-[11px] font-bold text-slate-500 hover:text-rose-600">
                    <RotateCcw className="h-3 w-3" aria-hidden="true" /> {t('texts.reset')}
                  </button>
                )}
              </div>
              {english && english[key] && <p className="text-[11px] text-slate-400" dir="ltr">EN: {english[key]}</p>}
              <Tag
                value={custom}
                onChange={(e) => setText(key, e.target.value)}
                placeholder={text}
                aria-label={key}
                rows={long ? 3 : undefined}
                maxLength={3000}
                dir={dir}
                className="input text-sm"
              />
              {missing.length > 0 && (
                <p className="text-[11px] font-semibold text-amber-700">{t('texts.keepTokens', { tokens: missing.join(' ') })}</p>
              )}
            </div>
          );
        })}
        {rows.length > limit && (
          <div className="p-4">
            <button type="button" onClick={() => setLimit((n) => n + PAGE_SIZE)} className="btn-outline btn-sm w-full">
              {t('texts.more', { count: rows.length - limit })}
            </button>
          </div>
        )}
      </Panel>
    </div>
  );
}
