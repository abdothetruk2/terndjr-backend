import { useEffect, useRef, useState } from 'react';
import { Gift, MessageSquareText, PackageCheck, Pencil } from 'lucide-react';
import useLanguage from '../i18n/useLanguage';
import { useCart } from '../context/CartContext';
import { cleanGift, lineKey } from '../utils/gift';
import GiftOptions from './GiftOptions';

// The gift options of a cart or order line: a "Gift" badge, the wrapping and the message.

export function GiftBadge({ className = '' }) {
  const { t } = useLanguage();
  return (
    <span className={`inline-flex items-center gap-1 rounded-full bg-primary-500 px-2 py-0.5 text-[11px] font-extrabold text-white ${className}`}>
      <Gift className="h-3 w-3" aria-hidden="true" /> {t('gift.badge')}
    </span>
  );
}

// Nothing for a plain line (also lines from before gift options existed).
// compact: the message on at most two lines. children: e.g. an edit button.
export function GiftSummary({ item, compact = false, className = 'mt-2', children }) {
  const { t } = useLanguage();
  const gift = cleanGift(item);
  if (!gift.isGift) return null;
  return (
    <div className={`rounded-xl border border-primary-100 bg-primary-50/60 px-3 py-2 text-xs text-slate-700 ${className}`}>
      <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1">
        <GiftBadge />
        {/* A long word ("Geschenkverpackung", a link in a message) may break inside, so a
            narrow box never makes the page wider than the screen */}
        {gift.giftWrap && (
          <span className="inline-flex min-w-0 items-center gap-1 font-semibold">
            <PackageCheck className="h-3.5 w-3.5 shrink-0 text-primary-600" aria-hidden="true" />
            <span className="min-w-0 hyphens-auto wrap-anywhere">{t('gift.wrapped')}</span>
          </span>
        )}
        {children}
      </div>
      {gift.giftMessage ? (
        <p className="mt-1.5 flex items-start gap-1.5 text-slate-600">
          <MessageSquareText className="mt-0.5 h-3.5 w-3.5 shrink-0 text-primary-500" aria-hidden="true" />
          <span className="sr-only">{t('gift.messageLabel')}:</span>
          <span dir="auto" className={`min-w-0 whitespace-pre-line wrap-anywhere italic ${compact ? 'line-clamp-2' : ''}`}>{gift.giftMessage}</span>
        </p>
      ) : (
        <p className="mt-1 text-slate-400">{t('gift.noMessage')}</p>
      )}
    </div>
  );
}

// After saving, a line can have a new key (it is drawn anew, or merged into another
// line): the gift button of the line with this key takes the focus. { key, until }
let focusAfterSave = null;

// A cart line's gift options, shown and changed in place (cart page and checkout).
// name: the product name (for screen readers). canAdd: offer to make a plain line a gift.
// className: the outer spacing.
export function CartGiftOptions({ item, name, compact = false, canAdd = true, className = 'mt-2' }) {
  const { t } = useLanguage();
  const { updateGift } = useCart();
  const [draft, setDraft] = useState(null); // the options being changed
  const gift = cleanGift(item);
  const editing = draft !== null;
  const editorRef = useRef(null);
  const triggerRef = useRef(null); // the edit / "send as a gift" button
  const returnFocus = useRef(false);

  // Opened: in view, focus on its switch. Cancelled: focus back on the button.
  useEffect(() => {
    if (editing) {
      editorRef.current?.scrollIntoView?.({ block: 'nearest' });
      editorRef.current?.querySelector('input')?.focus({ preventScroll: true });
    } else if (returnFocus.current) {
      returnFocus.current = false;
      triggerRef.current?.focus();
    }
  }, [editing]);

  useEffect(() => {
    if (!editing && focusAfterSave?.key === item.key) {
      const recent = Date.now() < focusAfterSave.until;
      focusAfterSave = null;
      if (recent) triggerRef.current?.focus();
    }
  });

  function save() {
    focusAfterSave = { key: lineKey(item.id, draft), until: Date.now() + 1000 };
    returnFocus.current = true; // when the key stays the same
    updateGift(item.key, draft);
    setDraft(null);
  }

  function cancel() {
    returnFocus.current = true;
    setDraft(null);
  }

  if (editing) {
    return (
      <div ref={editorRef} className={className} role="group" aria-label={t('gift.options')}>
        <GiftOptions value={draft} onChange={setDraft} />
        <div className="mt-2 flex justify-end gap-2">
          <button type="button" onClick={cancel} className="btn-outline btn-sm">{t('common.cancel')}</button>
          <button type="button" onClick={save} className="btn-primary btn-sm">{t('common.save')}</button>
        </div>
      </div>
    );
  }
  if (gift.isGift) {
    return (
      <GiftSummary item={gift} compact={compact} className={className}>
        <button
          ref={triggerRef}
          type="button"
          onClick={() => setDraft(gift)}
          className="ms-auto inline-flex items-center gap-1 font-bold text-primary-600 hover:underline"
          aria-label={t('gift.editNamed', { name })}
        >
          <Pencil className="h-3 w-3" aria-hidden="true" /> {t('gift.edit')}
        </button>
      </GiftSummary>
    );
  }
  if (!canAdd) return null;
  return (
    <button
      ref={triggerRef}
      type="button"
      onClick={() => setDraft({ ...gift, isGift: true })}
      className={`inline-flex items-center gap-1.5 self-start text-start text-xs font-bold text-primary-600 hover:underline ${className}`}
      aria-label={t('gift.makeGiftNamed', { name })}
    >
      <Gift className="h-3.5 w-3.5" aria-hidden="true" /> {t('gift.makeGift')}
    </button>
  );
}
