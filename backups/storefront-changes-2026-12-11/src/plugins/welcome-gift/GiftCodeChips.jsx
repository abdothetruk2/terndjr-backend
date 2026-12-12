import React, { useState } from 'react';
import { Gift } from 'lucide-react';
import { useLanguage, usePluginEnabled } from '../sdk';
import { giftText } from './texts';
import { readGiftCodes } from './storage';

// Checkout (pages/CheckoutPage.jsx): "Use your gift code WELCOME10" for the codes collected in
// the welcome gift popup on this device. onUse(code) applies it like a typed code (the
// server still checks it). Shown only while the plugin is on.
export default function GiftCodeChips({ onUse, disabled = false }) {
  useLanguage(); // re-render when the language changes
  const enabled = usePluginEnabled('welcome-gift');
  const [codes] = useState(() => readGiftCodes().slice(-3).reverse()); // the latest first
  if (!enabled || codes.length === 0) return null;
  return (
    <div className="mt-2 flex flex-wrap gap-2">
      {codes.map((code) => {
        // The code stands out inside the sentence, wherever the language puts it
        const [before, after = ''] = giftText('useCode', { code: '\u0000' }).split('\u0000');
        return (
          <button
            key={code}
            type="button"
            onClick={() => onUse(code)}
            disabled={disabled}
            className="inline-flex items-center gap-1.5 rounded-full border border-dashed border-primary-300 bg-primary-50 px-3 py-1.5 text-xs font-bold text-primary-700 transition-colors hover:bg-primary-100 disabled:opacity-50"
          >
            <Gift className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
            <span>{before}<span className="font-mono" dir="ltr">{code}</span>{after}</span>
          </button>
        );
      })}
    </div>
  );
}
