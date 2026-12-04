import { useId } from 'react';
import { Gift } from 'lucide-react';
import useLanguage from '../i18n/useLanguage';
import { GIFT_MESSAGE_MAX } from '../utils/gift';

// "Order as a gift" switch. When it is on, gift wrapping and a personal message (both
// optional) slide open. Used on the product page and to change a cart line.
// value / onChange: { isGift, giftWrap, giftMessage }
export default function GiftOptions({ value, onChange, className = '' }) {
  const { t } = useLanguage();
  const id = useId();
  const { isGift, giftWrap, giftMessage } = value;
  const set = (patch) => onChange({ ...value, ...patch });
  const used = giftMessage.length;

  return (
    <div className={`rounded-2xl border transition-colors ${isGift ? 'border-primary-300 bg-primary-50/60' : 'border-slate-200 bg-white hover:border-primary-200'} ${className}`}>
      <label className="flex cursor-pointer items-center gap-3 p-3.5">
        <span className={`grid h-10 w-10 shrink-0 place-items-center rounded-xl transition-colors ${isGift ? 'bg-primary-500 text-white' : 'bg-primary-50 text-primary-600'}`}>
          <Gift size={19} aria-hidden="true" />
        </span>
        <span className="min-w-0 flex-1">
          <span id={`${id}-title`} className="block text-sm font-extrabold text-secondary">{t('gift.toggle')}</span>
          <span id={`${id}-hint`} className="block text-xs text-slate-500">{t('gift.toggleHint')}</span>
        </span>
        <input
          type="checkbox"
          role="switch"
          checked={isGift}
          onChange={(e) => set({ isGift: e.target.checked })}
          aria-labelledby={`${id}-title`}
          aria-describedby={`${id}-hint`}
          aria-controls={`${id}-panel`}
          className="peer sr-only"
        />
        <span
          aria-hidden="true"
          className={`relative h-6 w-11 shrink-0 rounded-full transition-colors peer-focus-visible:outline-2 peer-focus-visible:outline-offset-2 peer-focus-visible:outline-primary-500 ${isGift ? 'bg-primary-500' : 'bg-slate-300'}`}
        >
          <span className={`absolute start-0.5 top-0.5 h-5 w-5 rounded-full bg-white shadow transition-transform duration-200 motion-reduce:transition-none ${isGift ? 'translate-x-5 rtl:-translate-x-5' : ''}`} />
        </span>
      </label>

      {/* Height animates from 0 to its content; closed, it can't be reached by keyboard */}
      <div
        id={`${id}-panel`}
        inert={isGift ? undefined : ''}
        className={`grid transition-[grid-template-rows] duration-300 ease-out motion-reduce:transition-none ${isGift ? 'grid-rows-[1fr]' : 'grid-rows-[0fr]'}`}
      >
        <div className="min-h-0 overflow-hidden">
          <div className="space-y-3 border-t border-primary-100 px-3.5 pb-3.5 pt-3">
            <label className="flex cursor-pointer items-center gap-2.5 text-sm font-semibold text-slate-700">
              <input type="checkbox" checked={giftWrap} onChange={(e) => set({ giftWrap: e.target.checked })} className="h-4 w-4 shrink-0 accent-primary" />
              {t('gift.wrap')}
            </label>
            <div>
              <label htmlFor={`${id}-message`} className="mb-1.5 block text-xs font-bold text-slate-600">{t('gift.messageLabel')}</label>
              <textarea
                id={`${id}-message`}
                value={giftMessage}
                onChange={(e) => set({ giftMessage: e.target.value.slice(0, GIFT_MESSAGE_MAX) })}
                maxLength={GIFT_MESSAGE_MAX}
                rows={3}
                placeholder={t('gift.messagePlaceholder')}
                aria-describedby={`${id}-count`}
                dir="auto"
                className="input min-h-20 resize-y text-base sm:text-sm"
              />
              <p id={`${id}-count`} className={`mt-1 text-end text-[11px] font-semibold tabular-nums ${used >= GIFT_MESSAGE_MAX ? 'text-amber-600' : 'text-slate-400'}`}>
                <span className="sr-only">{t('gift.counter', { count: used, max: GIFT_MESSAGE_MAX })}</span>
                <span aria-hidden="true" dir="ltr">{used}/{GIFT_MESSAGE_MAX}</span>
              </p>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
