import { useEffect, useRef } from 'react';
import { Gift } from 'lucide-react';
import useLanguage from '../i18n/useLanguage';
import { useCart } from '../context/CartContext';
import { useSiteSettings } from '../settings/SiteSettingsContext';
import { isGiftLine, lineKey } from '../utils/gift';
import GiftToggle from './GiftToggle';

// The gift flag of a cart or order line: a "Gift" badge, and the switch of a cart line.

// large: for the packing team (admin order details)
export function GiftBadge({ large = false, className = '' }) {
  const { t } = useLanguage();
  return (
    <span className={`inline-flex shrink-0 items-center gap-1 rounded-full bg-primary-500 font-extrabold text-white ${large ? 'px-3 py-1 text-xs uppercase tracking-wide' : 'px-2 py-0.5 text-[11px]'} ${className}`}>
      <Gift className={large ? 'h-3.5 w-3.5' : 'h-3 w-3'} aria-hidden="true" /> {t('gift.badge')}
    </span>
  );
}

// Nothing for a plain line (also lines from before the gift flag existed)
export function LineGiftBadge({ item, className = '' }) {
  return isGiftLine(item) ? <GiftBadge className={className} /> : null;
}

// Turning the switch gives the line a new key: it is drawn anew (or merged into the
// other line of the same product), so the switch of the line with that key takes the focus.
let focusAfterToggle = null; // { key, until }

// Admin > Appearance > Products: is the "This is a gift" switch offered (product.giftOption)?
export function useGiftOption() {
  return useSiteSettings().settings.product?.giftOption !== false;
}

// A cart line's "This is a gift" switch (cart and checkout). name: the product name (for
// screen readers). disabled: while the order is being placed. With the gift option turned off
// only a line that already is a gift keeps its switch (so it can be turned off); others get none.
export function CartGiftToggle({ item, name, disabled = false, className = '' }) {
  const { updateGift } = useCart();
  const offered = useGiftOption();
  const switchRef = useRef(null);

  // After every render: a merged line keeps its key, so it can't wait for a key change
  useEffect(() => {
    if (focusAfterToggle?.key !== item.key) return;
    const recent = Date.now() < focusAfterToggle.until;
    focusAfterToggle = null;
    if (recent) switchRef.current?.focus();
  });

  function toggle(isGift) {
    focusAfterToggle = { key: lineKey(item.id, { isGift }), until: Date.now() + 1000 };
    updateGift(item.key, isGift);
  }

  if (!offered && !isGiftLine(item)) return null;
  return <GiftToggle ref={switchRef} checked={isGiftLine(item)} onChange={toggle} name={name} compact disabled={disabled} className={className} />;
}
