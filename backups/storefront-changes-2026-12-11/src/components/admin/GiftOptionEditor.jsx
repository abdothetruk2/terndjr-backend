import React, { useEffect, useState } from 'react';
import { Gift, RotateCcw } from 'lucide-react';
import { Panel, Toggle, Field } from './AdminUI';
import GiftToggle from '../GiftToggle';
import { TranslateAllButton } from './TranslateAll';
import useLanguage from '../../i18n/useLanguage';
import { LANGUAGES, languageInfo } from '../../i18n/languages';
import { loadBuiltInTexts } from '../../i18n';

// Admin > Appearance > Products: the "This is a gift" switch (product page; cart and checkout
// lines). It and its hint line can be turned off (settings.product.giftOption / giftShowHint).
// Its two texts are store texts, saved as text overrides like Appearance > Texts does
// (settings.texts.<lang>["gift.toggle"] / ["gift.toggleHint"]): an empty box = the built-in text.
//   product, onProduct(patch): the product section; texts, onTexts({ [lang]: {…} }): the texts section

const KEYS = { title: 'gift.toggle', hint: 'gift.toggleHint' };
const builtInCache = new Map(); // lang -> { title, hint }

function useBuiltInGiftTexts(lang) {
  const [texts, setTexts] = useState(() => builtInCache.get(lang) || null);
  useEffect(() => {
    if (builtInCache.has(lang)) {
      setTexts(builtInCache.get(lang));
      return undefined;
    }
    let alive = true;
    setTexts(null);
    loadBuiltInTexts(lang).then((tree) => {
      const value = { title: tree?.gift?.toggle || '', hint: tree?.gift?.toggleHint || '' };
      builtInCache.set(lang, value);
      if (alive) setTexts(value);
    });
    return () => { alive = false; };
  }, [lang]);
  return texts;
}

export default function GiftOptionEditor({ product, onProduct, texts, onTexts }) {
  const { t } = useLanguage('admin');
  const [lang, setLang] = useState('en');
  const [previewOn, setPreviewOn] = useState(true);
  const builtIn = useBuiltInGiftTexts(lang);
  const offered = product?.giftOption !== false;
  const showHint = product?.giftShowHint !== false;
  const info = languageInfo(lang);

  const custom = (field, code = lang) => texts?.[code]?.[KEYS[field]] || '';
  function setCustom(field, value) {
    const next = { ...(texts?.[lang] || {}) };
    if (value.trim()) next[KEYS[field]] = value;
    else delete next[KEYS[field]]; // empty = the built-in text again
    onTexts({ [lang]: next });
  }
  // From the translate button: { de: { title, hint }, … } -> the overrides of those languages
  function applyTranslations(result) {
    const patch = {};
    for (const [code, values] of Object.entries(result)) {
      const next = { ...(texts?.[code] || {}) };
      for (const [field, value] of Object.entries(values)) next[KEYS[field]] = value;
      patch[code] = next;
    }
    onTexts(patch);
  }
  // Every language back to the built-in texts
  const changedLanguages = LANGUAGES.filter((l) => custom('title', l.code) || custom('hint', l.code)).map((l) => l.code);
  function resetTexts() {
    onTexts(Object.fromEntries(changedLanguages.map((code) => {
      const next = { ...(texts?.[code] || {}) };
      delete next[KEYS.title];
      delete next[KEYS.hint];
      return [code, next];
    })));
  }

  return (
    <Panel
      title={<span className="flex items-center gap-2"><Gift className="h-4 w-4 text-primary-600" aria-hidden="true" /> {t('appearance.gift.title')}</span>}
      description={t('appearance.gift.text')}
      bodyClassName="space-y-4 p-5"
    >
      <Toggle checked={offered} onChange={(giftOption) => onProduct({ giftOption })} label={t('appearance.gift.offer')} description={t('appearance.gift.offerHint')} />
      {offered && (
        <>
          <Toggle checked={showHint} onChange={(giftShowHint) => onProduct({ giftShowHint })} label={t('appearance.gift.showHint')} description={t('appearance.gift.showHintHint')} />

          <div className="space-y-3 rounded-xl border border-slate-200 p-3">
            <div className="flex flex-wrap gap-1" role="group" aria-label={t('appearance.textLanguage')}>
              {LANGUAGES.map((l) => (
                <button
                  key={l.code}
                  type="button"
                  onClick={() => setLang(l.code)}
                  aria-pressed={lang === l.code}
                  title={l.name}
                  className={`rounded-lg px-2 py-1 text-[11px] font-bold ${lang === l.code ? 'bg-primary-50 text-primary-700' : 'text-slate-500 hover:bg-slate-100'}`}
                >
                  {l.short}{changedLanguages.includes(l.code) ? ' •' : ''}
                </button>
              ))}
            </div>
            <Field label={`${t('appearance.gift.titleLabel')} (${info.short})`}>
              <input
                value={custom('title')}
                onChange={(e) => setCustom('title', e.target.value)}
                placeholder={builtIn?.title || ''}
                maxLength={80}
                lang={lang}
                dir={info.dir}
                className="input"
              />
            </Field>
            {showHint && (
              <Field label={`${t('appearance.gift.hintLabel')} (${info.short})`}>
                <textarea
                  value={custom('hint')}
                  onChange={(e) => setCustom('hint', e.target.value)}
                  placeholder={builtIn?.hint || ''}
                  maxLength={200}
                  rows={2}
                  lang={lang}
                  dir={info.dir}
                  className="input"
                />
              </Field>
            )}
            <p className="text-[11px] text-slate-400">{t('appearance.gift.emptyHint')}</p>
            <TranslateAllButton
              from={lang}
              texts={{ title: custom('title'), hint: showHint ? custom('hint') : '' }}
              onDone={applyTranslations}
            />
          </div>

          <div>
            <p className="mb-1.5 text-xs font-bold text-slate-600">{t('appearance.gift.preview', { language: info.name })}</p>
            <div lang={lang} dir={info.dir} className="rounded-xl bg-slate-50 p-3">
              <GiftToggle
                checked={previewOn}
                onChange={setPreviewOn}
                title={custom('title') || builtIn?.title}
                hint={custom('hint') || builtIn?.hint}
                showHint={showHint}
              />
            </div>
          </div>

          {changedLanguages.length > 0 && (
            <button type="button" onClick={resetTexts} className="inline-flex items-center gap-1 text-xs font-bold text-slate-500 hover:text-rose-600">
              <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" /> {t('appearance.gift.reset')}
            </button>
          )}
        </>
      )}
    </Panel>
  );
}
