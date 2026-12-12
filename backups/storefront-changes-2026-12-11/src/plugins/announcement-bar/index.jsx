import React, { useState } from 'react';
import { Link } from 'react-router-dom';
import { Pencil, X } from 'lucide-react';
import { contrastText } from '../../settings/theme';
import useLanguage from '../../i18n/useLanguage';
import { getText } from '../../utils/product';
import { useAuth } from '../../context/AuthContext';
import { isPreviewFrame } from '../../settings/SiteSettingsContext';

// The message until the admin writes their own, in every language. The homepage outline in
// index.html has the same texts (it sizes its bar with them): keep both in step.
const DEFAULT_TEXT = {
  en: 'Free shipping on every order this week!',
  de: 'Diese Woche versandkostenfrei bestellen!',
  ar: 'شحن مجاني لكل الطلبات هذا الأسبوع!',
  fr: 'Livraison offerte sur chaque commande cette semaine\u00a0!',
  es: '¡Envío gratis en cada pedido esta semana!',
};

// A colored message strip above the header (sales, shipping news, opening hours).
// The message is per language (older settings: one text for every language).
// Signed-in admins also see a pencil that opens its settings (Admin > Plugins), except in the
// dashboard's live preview.
function AnnouncementBar({ config }) {
  const { t, lang } = useLanguage();
  const { user } = useAuth();
  const canEdit = user?.role === 'admin' && !isPreviewFrame();
  const text = getText(config.text, lang).trim();
  const key = `trendjr_announcement_closed:${text}`;
  const [closedKey, setClosedKey] = useState(() => (sessionStorage.getItem(key) === '1' ? key : null));
  if (!text || closedKey === key) return null;
  const background = config.background || '#4e0d6c';
  const color = contrastText(background);
  // <bdi>: a message in another script keeps its own order (the "!" of an English text on
  // an Arabic page stays at its end)
  const content = <bdi className="font-semibold">{text}</bdi>;
  return (
    <div style={{ background, color }} className="relative px-10 py-2 text-center text-xs sm:text-sm">
      {config.link ? (
        /^https?:\/\//i.test(config.link)
          ? <a href={config.link} className="underline-offset-2 hover:underline" target="_blank" rel="noopener noreferrer">{content}</a>
          : <Link to={config.link} className="underline-offset-2 hover:underline">{content}</Link>
      ) : content}
      {canEdit && (
        <Link
          to="/admin/plugins?edit=announcement-bar"
          className="absolute start-2 top-1/2 grid h-7 w-7 -translate-y-1/2 place-items-center rounded-full opacity-80 hover:opacity-100"
          aria-label={t('announcement.edit')}
          title={t('announcement.edit')}
        >
          <Pencil className="h-3.5 w-3.5" aria-hidden="true" />
        </Link>
      )}
      {config.closable && (
        <button
          type="button"
          onClick={() => { sessionStorage.setItem(key, '1'); setClosedKey(key); }}
          className="absolute end-2 top-1/2 grid h-7 w-7 -translate-y-1/2 place-items-center rounded-full opacity-80 hover:opacity-100"
          aria-label={t('common.close')}
        >
          <X className="h-4 w-4" aria-hidden="true" />
        </button>
      )}
    </div>
  );
}

export default {
  name: 'announcement-bar',
  title: 'Announcement bar',
  description: 'A colored message strip above the store header, with an optional link.',
  version: '1.0.0',
  author: 'trend gr',
  enabledByDefault: false,
  settings: [
    { key: 'text', label: 'Message', type: 'localized', default: DEFAULT_TEXT, help: 'One per language; an empty language shows the English one.' },
    { key: 'link', label: 'Link (optional)', type: 'text', default: '/offers', help: '/offers, /category/… or https://…' },
    { key: 'background', label: 'Background color', type: 'color', default: '#4e0d6c' },
    { key: 'closable', label: 'Visitors can close it', type: 'boolean', default: true },
  ],
  slots: { 'store.top': AnnouncementBar },
};
