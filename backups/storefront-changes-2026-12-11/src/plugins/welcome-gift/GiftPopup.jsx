import React, { useCallback, useEffect, useId, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Link } from 'react-router-dom';
import { Check, ChevronLeft, ChevronRight, Clock, Gift, X } from 'lucide-react';
import useLanguage from '../../i18n/useLanguage';
import useBodyScrollLock from '../../hooks/useBodyScrollLock';
import useFocusTrap from '../../hooks/useFocusTrap';
import { useToast } from '../../context/ToastContext';
import ProductImage from '../../components/ProductImage';
import { formatPrice, getImageUrl, getProductView } from '../../utils/product';
import { convertPrice } from '../../currency';
import { DEFAULTS, giftText } from './texts';

// The welcome gift dialog (opened by index.jsx): a gift-wrapped header, coupon tickets the
// visitor collects (copied to the clipboard and saved for the checkout), the countdown, a
// row of deals and a button to the offers. A bottom sheet on phones, more compact on small
// phones; on screens with little height (phones held sideways) without the picture.
// Colors come from --wg-accent / --wg-on-accent (the plugin's accent or the store's color).

// Own animations, only for visitors who don't ask for less motion
const STYLES = `
@keyframes wg-fade { from { opacity: 0 } to { opacity: 1 } }
@keyframes wg-pop { 0% { opacity: 0; transform: translateY(40px) scale(.94) } 65% { opacity: 1; transform: translateY(-4px) scale(1.01) } 100% { opacity: 1; transform: none } }
@keyframes wg-rise { from { opacity: 0; transform: translateY(10px) } to { opacity: 1; transform: none } }
@keyframes wg-wiggle { 0%, 100% { transform: rotate(0) } 20% { transform: rotate(-12deg) } 40% { transform: rotate(10deg) } 60% { transform: rotate(-6deg) } 80% { transform: rotate(3deg) } }
@media (prefers-reduced-motion: no-preference) {
  .wg-fade { animation: wg-fade .2s ease-out both }
  .wg-panel { animation: wg-pop .5s cubic-bezier(.2, .8, .3, 1) both }
  .wg-rise { animation: wg-rise .4s ease-out both }
  .wg-wiggle { animation: wg-wiggle .9s ease-in-out .45s 2 }
}`;

// Light tint of the accent: the tickets' background (the perforation notches use it too)
const TINT = 'bg-[color-mix(in_srgb,var(--wg-accent)_8%,white)]';
const ACCENT_BUTTON = 'bg-(--wg-accent) text-(--wg-on-accent) hover:brightness-110';

// Copies a code. The fallback textarea goes inside the dialog, so focus stays trapped there.
async function copyText(text, container) {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch { /* not allowed or not available: try the old way */ }
  try {
    const area = document.createElement('textarea');
    area.value = text;
    area.setAttribute('readonly', '');
    area.className = 'fixed opacity-0';
    (container || document.body).appendChild(area);
    area.select();
    const ok = document.execCommand('copy');
    area.remove();
    return ok;
  } catch {
    return false;
  }
}

function Countdown({ endsAt, now }) {
  const left = Math.max(0, endsAt - now);
  const parts = [Math.floor(left / 3600000), Math.floor(left / 60000) % 60, Math.floor(left / 1000) % 60]
    .map((n) => String(n).padStart(2, '0'));
  return (
    <p className="mt-3 inline-flex items-center gap-2 text-xs font-bold sm:mt-4 short:mt-2" role="timer">
      <Clock className="h-4 w-4" aria-hidden="true" />
      {giftText('endsIn')}
      <span className="sr-only">{parts.join(':')}</span>
      <span dir="ltr" className="inline-flex items-center gap-1 tabular-nums" aria-hidden="true">
        {parts.map((part, i) => (
          <React.Fragment key={i}>
            {i > 0 && <span className="opacity-70">:</span>}
            <span className="min-w-8 rounded-lg bg-black/20 px-1.5 py-1 text-center text-sm font-black">{part}</span>
          </React.Fragment>
        ))}
      </span>
    </p>
  );
}

function Ticket({ coupon, collected, onCollect, locale, delay }) {
  // A round amount without cents ("10 €", not "10,00 €"): shorter on the stub
  const amount = coupon.type === 'percent'
    ? new Intl.NumberFormat(locale, { style: 'percent', maximumFractionDigits: 2 }).format(coupon.value / 100)
    : formatPrice(coupon.value, { whole: Number.isInteger(convertPrice(coupon.value)) });
  // Long amounts ("100,00 €", "CHF 10.50", "550.00 ج.م.") get a smaller size, so the value
  // fits on one line (the stub grows with it rather than cut it off)
  const amountSize = amount.length > 8 ? 'text-lg' : amount.length > 5 ? 'text-xl' : 'text-2xl';
  const details = [
    coupon.minOrderAmount > 0 ? giftText('minOrder', { amount: formatPrice(coupon.minOrderAmount) }) : giftText('noMinimum'),
    coupon.maxDiscount ? giftText('maxOff', { amount: formatPrice(coupon.maxDiscount) }) : '',
    coupon.expiresAt
      ? giftText('validUntil', { date: new Intl.DateTimeFormat(locale, { day: 'numeric', month: 'short', year: 'numeric' }).format(new Date(coupon.expiresAt)) })
      : '',
  ].filter(Boolean);

  return (
    // (a container: on a narrow ticket, as on phones, the button goes under the conditions)
    <li className="wg-rise @container flex overflow-hidden rounded-2xl bg-white shadow-sm ring-1 ring-black/5" style={{ animationDelay: `${delay}ms` }}>
      {/* Stub: the value */}
      <div className="flex min-w-20 shrink-0 flex-col items-center justify-center bg-(--wg-accent) px-2.5 py-4 text-center text-(--wg-on-accent) @[22rem]:min-w-24 @[22rem]:px-3">
        <span className={`whitespace-nowrap font-black leading-none ${amountSize}`}>{amount}</span>
        <span className="mt-1 text-[11px] font-extrabold uppercase tracking-wide opacity-90">{giftText('off')}</span>
      </div>
      {/* Perforation: a dashed line with a notch at each end */}
      <div className="relative w-4 shrink-0" aria-hidden="true">
        <span className="absolute inset-x-0 inset-y-3 mx-auto w-0 border-s-2 border-dashed border-slate-200" />
        <span className={`absolute inset-x-0 -top-2 mx-auto h-4 w-4 rounded-full ${TINT}`} />
        <span className={`absolute inset-x-0 -bottom-2 mx-auto h-4 w-4 rounded-full ${TINT}`} />
      </div>
      {/* Conditions and the button */}
      <div className="flex min-w-0 flex-1 flex-col items-start gap-2 py-3 pe-3 @[22rem]:flex-row @[22rem]:items-center @[22rem]:gap-3">
        <div className="w-full min-w-0 flex-1 space-y-0.5 text-xs text-slate-500">
          <p className="text-sm font-bold text-secondary">{details[0]}</p>
          {details.slice(1).map((line) => <p key={line}>{line}</p>)}
          {collected && (
            <p className="pt-1 text-[11px] font-semibold text-slate-600">
              {giftText('code')}: <span className="rounded-md border border-dashed border-slate-300 px-1.5 py-0.5 font-mono font-bold text-secondary" dir="ltr">{coupon.code}</span>
            </p>
          )}
        </div>
        <button
          type="button"
          onClick={(e) => onCollect([coupon], e.currentTarget)}
          aria-label={collected ? `${giftText('collected')}: ${coupon.code}` : giftText('collectCode', { code: coupon.code })}
          className={`inline-flex shrink-0 items-center gap-1 rounded-full px-3.5 py-2 text-xs font-extrabold transition ${collected ? 'bg-emerald-50 text-emerald-700 ring-1 ring-emerald-200' : ACCENT_BUTTON}`}
        >
          {collected && <Check className="h-3.5 w-3.5" aria-hidden="true" />}
          {giftText(collected ? 'collected' : 'collect')}
        </button>
      </div>
    </li>
  );
}

function DealCard({ product, onClose, wasLabel }) {
  const view = getProductView(product);
  return (
    <li className="w-28 shrink-0 snap-start">
      <Link to={view.url} onClick={onClose} className="group block rounded-xl focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-(--wg-accent)">
        <div className="relative">
          <ProductImage src={view.image} fallbackSrc={view.imageFallback} alt="" className="aspect-square rounded-xl" imgClassName="transition-transform duration-300 group-hover:scale-105" sizes="112px" />
          {view.discount > 0 && (
            <span className="absolute start-1.5 top-1.5 rounded-md bg-sale px-1.5 py-0.5 text-[10px] font-black text-white" dir="ltr">-{view.discount}%</span>
          )}
        </div>
        <p className="mt-1.5 line-clamp-1 text-xs font-semibold text-slate-700"><bdi>{view.title}</bdi></p>
        <p className="text-sm font-black text-secondary">{formatPrice(view.price)}</p>
        {view.oldPrice > 0 && (
          <p className="text-[11px] font-medium text-slate-500 line-through"><span className="sr-only">{wasLabel} </span>{formatPrice(view.oldPrice)}</p>
        )}
      </Link>
    </li>
  );
}

// The deals scroll sideways: with a finger, or with the arrows for a mouse (its wheel scrolls
// the popup, not the row). The arrows are left out of the Tab order: with the keyboard, each
// card scrolls into view when it gets focus. Right-to-left languages run the row the other way.
// (top-16: the middle of the pictures, below the row's top margin)
const ARROW = 'absolute top-16 z-10 hidden h-8 w-8 -translate-y-1/2 place-items-center rounded-full bg-white text-slate-600 shadow-md ring-1 ring-slate-200 transition-colors hover:text-secondary pointer-fine:grid sm:grid';

function DealRow({ products, onClose, wasLabel, isRtl }) {
  const scroller = useRef(null);
  const [edges, setEdges] = useState({ start: false, end: false });

  // Which ends of the row still have cards out of view
  const updateEdges = useCallback(() => {
    const el = scroller.current;
    if (!el) return;
    const pos = Math.abs(el.scrollLeft); // negative in right-to-left rows
    setEdges({ start: pos > 4, end: pos + el.clientWidth < el.scrollWidth - 4 });
  }, []);

  useEffect(() => {
    const el = scroller.current;
    if (!el) return undefined;
    updateEdges();
    const observer = new ResizeObserver(updateEdges);
    observer.observe(el);
    return () => observer.disconnect();
  }, [updateEdges, products.length]);

  // direction: -1 = towards the start of the row, 1 = towards the end
  const scrollBy = (direction) => {
    const el = scroller.current;
    if (!el) return;
    const smooth = !window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    el.scrollBy({ left: (isRtl ? -direction : direction) * el.clientWidth * 0.7, behavior: smooth ? 'smooth' : 'auto' });
  };

  return (
    <div className="relative">
      {edges.start && (
        <button type="button" tabIndex={-1} onClick={() => scrollBy(-1)} className={`${ARROW} start-2`} aria-label={giftText('scrollBack')}>
          <ChevronLeft className="h-4 w-4" aria-hidden="true" />
        </button>
      )}
      <ul ref={scroller} onScroll={updateEdges} className="no-scrollbar mt-2 flex snap-x scroll-px-5 gap-3 overflow-x-auto px-5 pb-2">
        {products.map((product) => (
          <DealCard key={product.id} product={product} onClose={onClose} wasLabel={wasLabel} />
        ))}
      </ul>
      {edges.end && (
        <button type="button" tabIndex={-1} onClick={() => scrollBy(1)} className={`${ARROW} end-2`} aria-label={giftText('scrollMore')}>
          <ChevronRight className="h-4 w-4" aria-hidden="true" />
        </button>
      )}
    </div>
  );
}

// onNavigate: a link in the popup was followed (counted as a click); onClose when not given
export default function GiftPopup({ config, offer, collected, onCollect, onClose, onNavigate, endsAt, now, accent, onAccent }) {
  const { t, text, locale, isRtl } = useLanguage();
  const toast = useToast();
  const panelRef = useRef(null);
  const ctaRef = useRef(null);
  const titleId = useId();
  const descriptionId = useId();
  useBodyScrollLock(true);
  useFocusTrap(panelRef, true, onClose);

  const { coupons, products } = offer;
  const open = coupons.filter((c) => !collected.includes(c.code));
  const allCollected = coupons.length > 0 && open.length === 0;
  const title = text(config.title) || text(DEFAULTS.title);
  const subtitle = text(config.subtitle) || text(DEFAULTS.subtitle);
  const buttonText = text(config.buttonText) || text(DEFAULTS.buttonText) || giftText('shopNow');
  const link = String(config.buttonLink || '').trim();
  const external = /^https?:\/\//i.test(link);
  const to = external || link.startsWith('/') ? link : '/offers';
  const image = getImageUrl(config.image);
  const follow = onNavigate || onClose;

  // Saves the codes for the checkout and copies the first one
  async function collect(list, button) {
    if (!list.length) return;
    onCollect(list);
    const { code } = list[0];
    const copied = await copyText(code, panelRef.current);
    // Back to the button; "Collect all" is gone by now, so then to the main button
    const target = button && document.contains(button) ? button : ctaRef.current;
    target?.focus({ preventScroll: true });
    if (copied) toast.success(giftText('copied', { code }));
    else toast.info(giftText('yourCode', { code }));
  }

  // Side by side when both fit (at least 10.5rem each), else one under the other
  const ctaClass = `btn grow basis-[10.5rem] whitespace-nowrap ${allCollected || coupons.length === 0 ? ACCENT_BUTTON : 'border border-slate-200 bg-white text-slate-700 hover:bg-slate-50'}`;

  return createPortal(
    <div className="fixed inset-0 z-70 flex items-end justify-center sm:items-center sm:p-4" style={{ '--wg-accent': accent, '--wg-on-accent': onAccent }}>
      <style>{STYLES}</style>
      <div className="wg-fade absolute inset-0 bg-secondary/60 backdrop-blur-sm" aria-hidden="true" onClick={onClose} />
      <div
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        aria-describedby={subtitle ? descriptionId : undefined}
        tabIndex={-1}
        data-print-hide
        className="wg-panel relative flex max-h-[92dvh] w-full max-w-md flex-col overflow-hidden rounded-t-3xl bg-white shadow-2xl outline-none sm:rounded-3xl"
      >
        <button
          type="button"
          onClick={onClose}
          aria-label={giftText('close')}
          className="absolute end-3 top-3 z-10 grid h-9 w-9 place-items-center rounded-full bg-black/25 text-white backdrop-blur-sm transition hover:bg-black/40"
        >
          <X className="h-5 w-5" aria-hidden="true" />
        </button>

        <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain">
          {image && <img src={image} alt="" className="aspect-[3/1] w-full object-cover sm:aspect-[5/2] short:hidden" />}

          {/* The gift: accent color, a light dot pattern and a scalloped edge */}
          <div className="relative overflow-hidden bg-(--wg-accent) px-5 pb-8 pt-5 text-center text-(--wg-on-accent) sm:px-6 sm:pb-9 sm:pt-7 short:pb-7 short:pt-4">
            <span
              className="pointer-events-none absolute inset-0 opacity-[0.12]"
              style={{ backgroundImage: 'radial-gradient(currentColor 1.5px, transparent 1.5px)', backgroundSize: '18px 18px' }}
              aria-hidden="true"
            />
            {!image && <span className="mx-auto mb-3 block h-1.5 w-10 rounded-full bg-current opacity-30 sm:hidden short:hidden" aria-hidden="true" />}
            <div className="relative short:flex short:items-center short:justify-center short:gap-3 short:pe-8 short:text-start">
              <span className="wg-wiggle relative mx-auto grid h-12 w-12 shrink-0 place-items-center rounded-2xl bg-white text-secondary shadow-lg sm:h-14 sm:w-14 short:mx-0 short:h-11 short:w-11" aria-hidden="true">
                <Gift className="h-6 w-6 sm:h-7 sm:w-7 short:h-5 short:w-5" />
              </span>
              <div className="min-w-0">
                <h2 id={titleId} className="mt-3 text-balance text-xl font-black leading-tight sm:text-2xl short:mt-0 short:text-xl">{title}</h2>
                {subtitle && <p id={descriptionId} className="mt-1 text-sm font-medium opacity-90 short:mt-0.5">{subtitle}</p>}
              </div>
            </div>
            {endsAt && <div className="relative"><Countdown endsAt={endsAt} now={now} /></div>}
            <span
              className="absolute inset-x-0 -bottom-2 h-4"
              style={{ backgroundImage: 'radial-gradient(circle at 8px 8px, #fff 7px, transparent 7.5px)', backgroundSize: '16px 16px' }}
              aria-hidden="true"
            />
          </div>

          {coupons.length > 0 && (
            <div className={`mx-4 mt-3 rounded-3xl p-3 ${TINT}`}>
              <ul className="space-y-3">
                {coupons.map((coupon, i) => (
                  <Ticket key={coupon.code} coupon={coupon} collected={collected.includes(coupon.code)} onCollect={collect} locale={locale} delay={250 + i * 90} />
                ))}
              </ul>
              <p className="mt-3 px-1 text-center text-[11px] text-slate-500">{giftText('savedHint')}</p>
            </div>
          )}

          {products.length > 0 && (
            <section className="mt-5 pb-2" aria-labelledby={`${titleId}-deals`}>
              <h3 id={`${titleId}-deals`} className="px-5 text-sm font-extrabold text-secondary">{giftText('deals')}</h3>
              <DealRow products={products.slice(0, 6)} onClose={follow} wasLabel={t('product.was')} isRtl={isRtl} />
            </section>
          )}
        </div>

        <div className="flex shrink-0 flex-wrap gap-2 border-t border-slate-100 bg-white px-4 py-3 pb-[max(0.75rem,env(safe-area-inset-bottom))]">
          {external ? (
            <a ref={ctaRef} href={to} target="_blank" rel="noopener noreferrer" onClick={follow} className={ctaClass}>{buttonText}</a>
          ) : (
            <Link ref={ctaRef} to={to} onClick={follow} className={ctaClass}>{buttonText}</Link>
          )}
          {open.length > 0 && (
            <button type="button" onClick={(e) => collect(open, e.currentTarget)} className={`btn grow basis-[10.5rem] whitespace-nowrap ${ACCENT_BUTTON}`}>
              <Gift className="h-4 w-4" aria-hidden="true" />
              {giftText(coupons.length > 1 ? 'collectAll' : 'collect')}
            </button>
          )}
        </div>
      </div>
    </div>,
    document.body,
  );
}
