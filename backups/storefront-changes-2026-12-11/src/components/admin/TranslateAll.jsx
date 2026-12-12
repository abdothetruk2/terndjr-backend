import React, { useState } from 'react';
import { Languages, Loader2 } from 'lucide-react';
import api, { getErrorMessage } from '../../services/api';
import { useToast } from '../../context/ToastContext';
import { useSiteSettings } from '../../settings/SiteSettingsContext';
import { LANGUAGE_CODES, languageInfo, storeLanguages } from '../../i18n/languages';
import useLanguage from '../../i18n/useLanguage';
import { useAiStatus } from './TranslationEditor';

// "Translate into all languages" for short store texts written in one language (plugin texts
// such as the announcement bar, the gift switch texts). Unlike the product form, it REPLACES
// the other languages' texts: it is the admin's explicit choice, and nothing is saved until
// they save the form.

// Texts through the store's translation service (Admin > Sign-in & services: DeepL, Claude or
// the free one). POST /api/admin/translate takes at most 10 texts a call, so more go in chunks.
//   texts: { key: text } written in `from`; to: target languages
//   -> { [lang]: { key: translation } } (a text the service returned nothing for is left out)
export async function translateTexts(texts, from, to) {
  const keys = Object.keys(texts).filter((key) => typeof texts[key] === 'string' && texts[key].trim());
  const targets = [...new Set(to)].filter((lang) => lang !== from);
  const out = Object.fromEntries(targets.map((lang) => [lang, {}]));
  for (let at = 0; at < keys.length && targets.length; at += 10) {
    const chunk = keys.slice(at, at + 10);
    // The API wants plain field names: f0, f1, …
    const fields = Object.fromEntries(chunk.map((key, i) => [`f${i}`, texts[key].trim()]));
    const res = await api.post('/api/admin/translate', { from, to: targets, fields }, { timeout: 90000 });
    for (const lang of targets) {
      chunk.forEach((key, i) => {
        const value = res.data?.translations?.[lang]?.[`f${i}`];
        if (typeof value === 'string' && value.trim()) out[lang][key] = value.trim();
      });
    }
  }
  return out;
}

// A language's name in the dashboard's language ("Englisch" on a German dashboard)
export function languageName(code, inLanguage) {
  try {
    return new Intl.DisplayNames([inLanguage], { type: 'language' }).of(code) || languageInfo(code).name;
  } catch {
    return languageInfo(code).name;
  }
}

// The languages shoppers can pick (Admin > Currency & language), other than `from`
export function useTargetLanguages(from) {
  const { settings } = useSiteSettings();
  return storeLanguages(settings.localization).languages.filter((lang) => lang !== from && LANGUAGE_CODES.includes(lang));
}

// The button, with a line saying what it does. texts: { key: text } in `from`;
// onDone({ [lang]: { key: translation } }) gets only languages with at least one text.
export function TranslateAllButton({ from, texts, onDone, className = '' }) {
  const { t, lang } = useLanguage('admin');
  const toast = useToast();
  const ai = useAiStatus();
  const targets = useTargetLanguages(from);
  const [busy, setBusy] = useState(false);
  const empty = !Object.values(texts).some((text) => typeof text === 'string' && text.trim());
  const off = Boolean(ai && !ai.enabled);
  const language = languageName(from, lang);

  async function run() {
    setBusy(true);
    try {
      const result = await translateTexts(texts, from, targets);
      const done = Object.fromEntries(Object.entries(result).filter(([, values]) => Object.keys(values).length));
      const count = Object.keys(done).length;
      if (!count) {
        toast.error(t('translate.noResult'));
        return;
      }
      onDone(done);
      toast.success(t('translateAll.done', { count }));
    } catch (err) {
      toast.error(getErrorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className={className}>
      <button type="button" onClick={run} disabled={busy || empty || off || !targets.length} className="btn-outline btn-sm">
        {busy ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> : <Languages className="h-4 w-4 text-primary-500" aria-hidden="true" />}
        {busy ? t('translate.working') : t('translateAll.button')}
      </button>
      <p className="mt-1.5 text-[11px] leading-snug text-slate-400">
        {off ? t('translate.notConfigured') : empty ? t('translateAll.empty', { language }) : t('translateAll.hint', { language })}
      </p>
    </div>
  );
}
