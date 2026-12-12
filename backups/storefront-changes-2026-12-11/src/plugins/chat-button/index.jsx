import React from 'react';
import { useLocation } from 'react-router-dom';
import { MessageCircle } from 'lucide-react';
import useLanguage from '../../i18n/useLanguage';
import { useStoreInfo } from '../../settings/SiteSettingsContext';
import { WhatsAppIcon, whatsappLink } from '../../components/BrandIcons';

// Floating "chat with us" button: opens a WhatsApp chat with the store (click to chat,
// wa.me). The number is the plugin's own, else the store's WhatsApp number (Admin >
// Appearance > Store info). Without a number it can open any chat link (Messenger,
// Telegram…); with neither it doesn't show.
const DEFAULT_MESSAGE = 'Hello! I have a question about…';
const DEFAULT_LABEL = 'Chat with us';

function ChatButton({ config }) {
  const { t } = useLanguage();
  const store = useStoreInfo();
  const { pathname } = useLocation();
  if (/^\/(checkout|withdrawal)(\/|$)/.test(pathname)) return null; // keeps those forms clear

  const custom = config.message && config.message !== DEFAULT_MESSAGE ? config.message : '';
  // On a product page the message names the product's address, so the store knows which one
  const onProduct = pathname.startsWith('/product/');
  const message = [custom || t('chat.message'), onProduct ? window.location.href : ''].filter(Boolean).join(' ');
  const whatsapp = whatsappLink(config.whatsapp || store.whatsapp, message);
  const href = whatsapp || (/^https?:\/\//i.test(config.link || '') ? config.link : '');
  if (!href) return null;

  const label = config.label && config.label !== DEFAULT_LABEL ? config.label : whatsapp ? t('chat.whatsapp') : t('chat.label');
  // The side chosen in the settings, in every language (not mirrored in Arabic): the gift
  // button has the other corner
  const side = config.position === 'left' ? 'left-4' : 'right-4';
  return (
    <a
      href={href}
      target="_blank"
      rel="noopener noreferrer"
      aria-label={label}
      title={label}
      data-print-hide
      style={{ background: config.color || '#25d366' }}
      className={`fixed bottom-20 z-[45] grid h-14 w-14 place-items-center rounded-full text-white shadow-xl transition-transform hover:scale-105 sm:bottom-6 ${side}`}
    >
      {whatsapp ? <WhatsAppIcon size={28} /> : <MessageCircle className="h-7 w-7" aria-hidden="true" />}
    </a>
  );
}

export default {
  name: 'chat-button',
  title: 'Chat button',
  description: 'A floating button that opens a WhatsApp chat with the store (or any chat link).',
  version: '1.1.0',
  author: 'trend gr',
  // On by default: it shows as soon as a WhatsApp number is entered (Store info or here)
  enabledByDefault: true,
  settings: [
    { key: 'whatsapp', label: 'WhatsApp number', type: 'text', default: '', help: 'With country code, e.g. 4915123456789. Empty: the number from Appearance > Store info' },
    { key: 'message', label: 'First message (optional)', type: 'text', default: DEFAULT_MESSAGE, help: 'Leave as is for a greeting in the visitor\'s language' },
    { key: 'link', label: 'Or any chat link', type: 'url', default: '', help: 'Used when no WhatsApp number is set (Messenger, Telegram…)' },
    { key: 'label', label: 'Button label (for screen readers)', type: 'text', default: DEFAULT_LABEL },
    { key: 'color', label: 'Color', type: 'color', default: '#25d366' },
    { key: 'position', label: 'Position', type: 'select', default: 'right', options: ['right', 'left'] },
  ],
  slots: { 'store.overlay': ChatButton },
};
