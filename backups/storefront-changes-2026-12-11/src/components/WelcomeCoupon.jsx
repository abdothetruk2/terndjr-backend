import React, { useCallback, useEffect, useId, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useLocation } from 'react-router-dom';
import { Loader2, X } from 'lucide-react';
import useBodyScrollLock from '../hooks/useBodyScrollLock';
import useFocusTrap from '../hooks/useFocusTrap';
import useLanguage from '../i18n/useLanguage';
import { useAuth } from '../context/AuthContext';
import { useSiteSettings } from '../settings/SiteSettingsContext';
import { contrastText } from '../settings/theme';
import { getErrorMessage } from '../services/api';
import { formatPrice, getImageUrl } from '../utils/product';
import {
  POPUP_NAME, afterFirstInteraction, claimWelcomeOffer, fetchWelcomeOffer, hasClaimed, holdPopup, markShown, otherPopup,
  popupShownThisVisit, releasePopup, saveWelcomeClaim, shownRecently, takePopup,
} from '../utils/welcomeCoupon';

// The welcome coupon popup: one coupon (the one marked "Welcome coupon" in Admin > Coupons),
// offered to new visitors 6 seconds after they start using the page (first scroll, tap or key
// press) or once they scrolled a quarter of the page, whichever comes first. Never on the cart, checkout, order and account pages; at most
// once every 14 days on a device, never again once claimed, never twice in a visit and never
// in the same visit as the gift card plugin's popup. Signed-in customers who already used a
// welcome coupon get no offer (the server says so). "Get my coupon" saves it for this visitor
// on the server; the cart and checkout then apply it by themselves (utils/welcomeCoupon.js).
// What it says comes from the coupon itself: no countdown, and it closes when the coupon
// expires.

const QUIET_PAGES = /^\/(admin|checkout|cart|orders|login|register|profile|privacy|terms|imprint|withdrawal)(\/|$)/;
const DELAY_MS = 6000;
const SCROLL_SHARE = 0.25;

// Another dialog, an open drawer or the cookie consent message:
// wait until it is gone instead of covering it
const OTHER_LAYERS = '[aria-modal="true"]:not([inert]), .fc-consent-root';
function somethingOnTop() {
  if (document.body.style.overflow === 'hidden') return true;
  return [...document.querySelectorAll(OTHER_LAYERS)].some((el) => el.getClientRects().length > 0);
}

const isExpired = (offer, now = Date.now()) => Boolean(offer?.expiresAt) && Date.parse(offer.expiresAt) <= now;

export default function WelcomeCoupon() {
  const { pathname } = useLocation();
  const { user, checking } = useAuth();
  const [offer, setOffer] = useState(null);
  const [open, setOpen] = useState(false);
  const [state, setState] = useState('offer'); // offer | claiming | claimed
  const [error, setError] = useState('');
  const shown = useRef(false); // opened in this page load
  const askedFor = useRef(null); // the account (or visitor) the offer was asked for

  const placeOk = !QUIET_PAGES.test(pathname);
  // This device may get the offer (the server decides whether there is one, and for whom)
  const candidate = !checking && !hasClaimed() && !shownRecently() && !popupShownThisVisit();
  const who = user?._id || user?.id || 'visitor';

  // Ask the server once per page load (again if someone signs in meanwhile), on a page where
  // the popup may open
  useEffect(() => {
    if (!candidate || !placeOk || shown.current || askedFor.current === who) return;
    askedFor.current = who;
    holdPopup(POPUP_NAME); // the gift card popup waits: new visitors get this one first
    fetchWelcomeOffer()
      .then((data) => {
        if (data && !isExpired(data)) setOffer(data);
        else {
          setOffer(null);
          releasePopup(POPUP_NAME);
        }
      })
      .catch(() => releasePopup(POPUP_NAME));
  }, [candidate, placeOk, who]);

  // 6 seconds or a quarter of the page, whichever comes first (on a page where it belongs)
  const due = Boolean(offer) && placeOk && !shown.current;
  useEffect(() => {
    if (!due) return undefined;
    let retry = null;
    let finished = false;
    const fire = () => {
      if (finished) return;
      if (otherPopup(POPUP_NAME) === 'shown' || isExpired(offer)) {
        finished = true;
        stop();
        releasePopup(POPUP_NAME);
        return;
      }
      if (somethingOnTop()) {
        clearTimeout(retry);
        retry = setTimeout(fire, 1500);
        return;
      }
      finished = true;
      stop();
      shown.current = true;
      markShown();
      takePopup(POPUP_NAME);
      setOpen(true);
    };
    const onScroll = () => {
      const room = document.documentElement.scrollHeight - window.innerHeight;
      if (room > 0 && window.scrollY / room >= SCROLL_SHARE) fire();
    };
    // The seconds count from the visitor's first scroll, tap or key press (afterFirstInteraction)
    let timer = null;
    const cancelWait = afterFirstInteraction(() => { timer = setTimeout(fire, DELAY_MS); });
    window.addEventListener('scroll', onScroll, { passive: true });
    function stop() {
      cancelWait();
      clearTimeout(timer);
      clearTimeout(retry);
      window.removeEventListener('scroll', onScroll);
    }
    return stop;
  }, [due, offer]);

  const close = useCallback(() => setOpen(false), []);

  // Leaving for a page where it doesn't belong closes it; so does the coupon expiring
  useEffect(() => { if (open && !placeOk) close(); }, [open, placeOk, close]);
  useEffect(() => {
    if (!open || !offer?.expiresAt || state === 'claimed') return undefined;
    const timer = setInterval(() => { if (isExpired(offer)) close(); }, 15000);
    return () => clearInterval(timer);
  }, [open, offer, state, close]);

  async function claim() {
    setState('claiming');
    setError('');
    try {
      saveWelcomeClaim(await claimWelcomeOffer());
      setState('claimed');
    } catch (err) {
      setError(getErrorMessage(err));
      setState('offer');
    }
  }

  if (!open || !offer) return null;
  return <WelcomeDialog offer={offer} state={state} error={error} onClaim={claim} onClose={close} />;
}

// "10 %" / "5,00 €" in the visitor's language and currency
function useOfferTexts(offer) {
  const { t, locale } = useLanguage();
  const percent = () => {
    try {
      return new Intl.NumberFormat(locale, { style: 'percent', maximumFractionDigits: 2 }).format(offer.value / 100);
    } catch {
      return `${offer.value} %`;
    }
  };
  const title = offer.type === 'percent'
    ? t('welcome.titlePercent', { value: percent() })
    : t('welcome.titleFixed', { amount: formatPrice(offer.value) });
  let date = '';
  try {
    date = offer.expiresAt ? new Intl.DateTimeFormat(locale, { dateStyle: 'long' }).format(new Date(offer.expiresAt)) : '';
  } catch {
    date = String(offer.expiresAt || '').slice(0, 10);
  }
  const uses = offer.perCustomerLimit || 1;
  const terms = [
    uses === 1
      ? t('welcome.terms', { minOrder: formatPrice(offer.minOrder), date })
      : t('welcome.termsMany', { minOrder: formatPrice(offer.minOrder), date, count: uses }),
    offer.type === 'percent' && offer.maxDiscount ? t('welcome.termsCap', { amount: formatPrice(offer.maxDiscount) }) : '',
  ].filter(Boolean).join(' ');
  return { t, title, terms };
}

function WelcomeDialog({ offer, state, error, onClaim, onClose }) {
  const panelRef = useRef(null);
  const titleId = useId();
  const textId = useId();
  const { settings } = useSiteSettings();
  const { t, title, terms } = useOfferTexts(offer);
  const [imageFailed, setImageFailed] = useState(false);
  const claimed = state === 'claimed';
  const busy = state === 'claiming';

  useBodyScrollLock(true);
  useFocusTrap(panelRef, true, onClose); // focus inside, Tab kept inside, Escape, focus back on close

  // The store's main color for the one button (and a readable text color on it)
  const onAccent = contrastText(settings?.theme?.primary);
  const image = offer.image && !imageFailed ? getImageUrl(offer.image) : '';

  return createPortal(
    <div className="fixed inset-0 z-[80] flex items-center justify-center overflow-y-auto p-4" data-print-hide>
      <div className="fixed inset-0 bg-black/40" aria-hidden="true" onClick={onClose} />
      <div
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        aria-describedby={textId}
        tabIndex={-1}
        className="relative w-full max-w-[420px] overflow-hidden rounded-2xl bg-white text-center shadow-2xl outline-none"
      >
        <button
          type="button"
          onClick={onClose}
          aria-label={t('welcome.close')}
          title={t('welcome.close')}
          className="absolute end-3 top-3 z-10 grid h-10 w-10 place-items-center rounded-full bg-white text-slate-700 shadow ring-1 ring-slate-200 hover:bg-slate-100 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-slate-700"
        >
          <X className="h-5 w-5" aria-hidden="true" />
        </button>

        {image && (
          <img
            src={image}
            alt=""
            className="block h-40 w-full object-cover"
            onError={() => setImageFailed(true)}
          />
        )}

        <div className={`px-6 pb-6 ${image ? 'pt-5' : 'pt-12'}`}>
          <h2 id={titleId} className="break-words text-2xl font-black leading-tight text-secondary">
            {claimed ? t('welcome.claimedTitle') : title}
          </h2>
          <p id={textId} className="mt-2 break-words text-sm text-slate-600">
            {claimed ? t('welcome.claimedBody') : t('welcome.body')}
          </p>

          <button
            type="button"
            onClick={claimed ? onClose : onClaim}
            disabled={busy}
            data-autofocus
            style={{ background: 'var(--color-primary-500)', color: onAccent }}
            className="mt-5 inline-flex w-full items-center justify-center gap-2 rounded-xl px-5 py-3 text-base font-bold shadow-sm transition hover:brightness-95 disabled:opacity-70 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-slate-800"
          >
            {busy && <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />}
            {claimed ? t('welcome.claimedCta') : t('welcome.cta')}
          </button>
          {error && <p className="mt-2 text-sm font-semibold text-rose-700" role="alert">{error}</p>}

          <p className="mt-4 break-words text-xs text-slate-500">{terms}</p>
        </div>
      </div>
    </div>,
    document.body
  );
}
