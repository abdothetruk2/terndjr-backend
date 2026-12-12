import { useCallback, useEffect, useState } from 'react';
import api, { getErrorMessage } from '../../services/api';
import { useSiteSettings } from '../../settings/SiteSettingsContext';
import { CURRENCIES, SCHEMA } from '../../settings/schema';
import { LANGUAGE_CODES } from '../../i18n/languages';

// The store's languages and currencies (settings.localization) for the dashboard: the
// Currency & language page and the card on the dashboard home.
// GET /api/admin/settings, saved with PUT /api/admin/settings { localization }.
const DEFAULTS = Object.fromEntries(Object.entries(SCHEMA.localization).map(([key, spec]) => [key, spec.default]));

// A main language / currency is always offered (the server insists too)
export function withMain(value) {
  const languages = value.languages.includes(value.defaultLanguage) ? value.languages : [...value.languages, value.defaultLanguage];
  const currencies = value.currencies.includes(value.defaultCurrency) ? value.currencies : [...value.currencies, value.defaultCurrency];
  return { ...value, languages, currencies };
}

export default function useStoreLocalization() {
  const { refresh } = useSiteSettings();
  const [saved, setSaved] = useState(null);
  // What this server offers (its SUPPORTED_CURRENCIES can differ from the built-in list)
  const [options, setOptions] = useState({ languages: LANGUAGE_CODES, currencies: CURRENCIES });
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);

  const load = useCallback(async () => {
    setError('');
    try {
      const res = await api.get('/api/admin/settings');
      const schema = res.data.schema?.localization;
      setOptions({
        languages: LANGUAGE_CODES.filter((code) => !schema?.languages?.options || schema.languages.options.includes(code)),
        currencies: schema?.currencies?.options?.length ? schema.currencies.options : CURRENCIES,
      });
      setSaved({ ...DEFAULTS, ...(res.data.localization || {}) });
    } catch (err) {
      setError(getErrorMessage(err));
    }
  }, []);
  useEffect(() => { load(); }, [load]);

  // Saves the whole section; the store (and this tab) follow at once. Throws on failure.
  const save = useCallback(async (value) => {
    setSaving(true);
    try {
      const res = await api.put('/api/admin/settings', { localization: withMain(value) });
      const next = { ...DEFAULTS, ...(res.data.localization || {}) };
      setSaved(next);
      await refresh();
      return next;
    } catch (err) {
      throw new Error(getErrorMessage(err));
    } finally {
      setSaving(false);
    }
  }, [refresh]);

  return { saved, options, error, saving, load, save };
}

// "Deutsch" / "Euro" in the dashboard's language
export function displayNames(locale, type) {
  try {
    const names = new Intl.DisplayNames([locale], { type });
    return (code) => names.of(code) || code;
  } catch {
    return (code) => code;
  }
}

// "€" / "EGP" / "$"
export function currencySymbol(code, locale) {
  try {
    return new Intl.NumberFormat(locale, { style: 'currency', currency: code, currencyDisplay: 'narrowSymbol' })
      .formatToParts(0).find((part) => part.type === 'currency')?.value || code;
  } catch {
    return code;
  }
}
