import React, { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Gift } from 'lucide-react';
import { definePlugin, usePluginApi, useAuth, useLanguage, useLocation, useSiteSettings } from '../sdk';
import { contrastText } from '../../settings/theme';
import { currentLanguage } from '../../i18n';
import { giftText } from './texts';
import { afterFirstInteraction, otherPopup, takePopup } from '../../utils/welcomeCoupon';
import { onCatalogChange } from '../../utils/catalogSync';
import {
  campaignOf, countdownEnd, isDue, isReturning, markReturning, markSeen, readGiftCodes, saveGiftCodes,
} from './storage';
import {
  MOBILE_QUERY, QUIET_PAGES, audienceAllows, deviceAllows, languageAllows, normalizeConfig, pageTypeOf, scheduleState,
} from './rules';

// Welcome gift popup ("Gift card" in the dashboard): frontend half. The backend half
// (backend/terndjr-backend/plugins/welcome-gift) serves GET /api/plugins/welcome-gift/offer
// and counts views, collected codes and clicks. This file decides whether and when the
// popup opens, following the rules set in Admin > Gift card (rules.js); the popup itself is
// downloaded only when it does (GiftPopup.jsx), so visitors who never see it don't pay for it.
const GiftPopup = lazy(() => import('./GiftPopup'));
const GiftAdminPage = lazy(() => import('./admin/GiftAdminPage'));

// The sidebar label (the page's other words, adminTexts.js, load with the page)
const MENU_LABEL = { en: 'Gift card', de: 'Geschenkkarte', ar: 'بطاقة الهدية', fr: 'Carte cadeau', es: 'Tarjeta regalo' };

const HEX = /^#[0-9a-f]{6}$/i;

// Another dialog, an open drawer or the cookie consent message
// (Google's, see utils/adsense.js): wait until it is gone instead of covering it
const OTHER_LAYERS = '[aria-modal="true"]:not([inert]), .fc-consent-root';
function somethingOnTop() {
  if (document.body.style.overflow === 'hidden') return true;
  return [...document.querySelectorAll(OTHER_LAYERS)].some((el) => el.getClientRects().length > 0);
}

// Phone/tablet layout or computer, kept up to date when the window is resized
function useIsMobile() {
  const query = typeof window !== 'undefined' && window.matchMedia ? window.matchMedia(MOBILE_QUERY) : null;
  const [mobile, setMobile] = useState(() => Boolean(query?.matches));
  useEffect(() => {
    if (!query) return undefined;
    const update = () => setMobile(query.matches);
    update();
    query.addEventListener?.('change', update);
    return () => query.removeEventListener?.('change', update);
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  return mobile;
}

// Waits for the rule's moment ("delay": N seconds, "scroll": N % down the page, "exit": the
// mouse leaves through the top of the window) and then calls fire(). Phones have no mouse:
// "exit" waits for the delay there. A page too short to scroll counts as scrolled.
// The seconds count from the visitor's first scroll, tap or key press, not from the page load
// (afterFirstInteraction): the popup never covers a page that is still loading.
function waitForTrigger(rules, fire) {
  const delay = rules.delaySeconds * 1000;
  const cleanups = [];
  const later = (fn, ms) => { const id = setTimeout(fn, ms); cleanups.push(() => clearTimeout(id)); };
  const listen = (target, type, fn, options) => {
    target.addEventListener(type, fn, options);
    cleanups.push(() => target.removeEventListener(type, fn, options));
  };
  const mouse = Boolean(window.matchMedia?.('(pointer: fine)').matches);

  if (rules.trigger === 'scroll') {
    const check = () => {
      const room = document.documentElement.scrollHeight - window.innerHeight;
      if (room <= 40 || (window.scrollY / room) * 100 >= rules.scrollPercent) fire();
    };
    listen(window, 'scroll', check, { passive: true });
    // The first look once the page has had time to fill (products load after the page)
    cleanups.push(afterFirstInteraction(() => later(check, Math.max(delay, 3000))));
  } else if (rules.trigger === 'exit' && mouse) {
    listen(document, 'mouseout', (e) => { if (!e.relatedTarget && e.clientY <= 0) fire(); });
  } else {
    cleanups.push(afterFirstInteraction(() => later(fire, delay)));
  }
  return () => cleanups.forEach((fn) => fn());
}

// After the popup that the gift button opened has closed, focus belongs on that button. The
// dialog gives it back already, but the button may not have had it (Safari doesn't focus a
// clicked button) or may be gone (it disappears once a code is collected): then it is put
// there, or on the page's main content, so Tab goes on from there instead of from the top of
// the page. Not after a link in the popup was followed: the new page decides then.
// (When the popup opened by itself, focus simply stays where it was.)
function settleFocus(buttonRef) {
  const page = window.location.href;
  requestAnimationFrame(() => {
    const active = document.activeElement;
    if (window.location.href !== page || (active && active !== document.body)) return;
    if (buttonRef.current?.isConnected) {
      buttonRef.current.focus({ preventScroll: true });
      return;
    }
    const main = document.querySelector('main');
    if (!main) return;
    if (!main.hasAttribute('tabindex')) {
      // Focusable just this once, without a focus ring around the whole page
      main.setAttribute('tabindex', '-1');
      main.style.outline = 'none';
      main.addEventListener('blur', () => {
        main.removeAttribute('tabindex');
        main.style.outline = '';
      }, { once: true });
    }
    main.focus({ preventScroll: true });
  });
}

function WelcomeGift({ config }) {
  const { lang } = useLanguage(); // also re-renders when the language changes (the gift button's label)
  const { pathname } = useLocation();
  const { user, checking } = useAuth();
  const { settings } = useSiteSettings();
  const pluginApi = usePluginApi('welcome-gift');
  const isMobile = useIsMobile();
  // The slot passes a new config object on every render of the store layout: kept by its
  // content, so the opening timer only starts over when the rules really change
  const configKey = JSON.stringify(config ?? {});
  const rules = useMemo(() => normalizeConfig(config), [configKey]); // eslint-disable-line react-hooks/exhaustive-deps
  const [offer, setOffer] = useState(null); // { coupons, products }
  const [open, setOpen] = useState(false);
  const [collected, setCollected] = useState(() => readGiftCodes());
  const [now, setNow] = useState(() => Date.now());
  const shown = useRef(false); // opens by itself at most once per page load
  const fetched = useRef(false);
  const buttonRef = useRef(null);
  const fromButton = useRef(false); // opened with the gift button (not by itself)

  const sig = campaignOf(rules.coupons);
  const sigCodes = sig ? sig.split(',') : [];
  const hours = rules.countdownHours;

  // Where and to whom (Admin > Gift card > Rules). The quiet pages never show it.
  const placeOk = !QUIET_PAGES.test(pathname) && rules.pages.includes(pageTypeOf(pathname));
  const inSchedule = scheduleState(rules, now) === 'running';

  // A device that has signed in before doesn't count as a new visitor any more
  useEffect(() => { if (user) markReturning(); }, [user]);
  const newcomer = !user && !isReturning() && collected.length === 0;
  const visitorOk = !checking && audienceAllows(rules.audience, { user, newcomer })
    && deviceAllows(rules.devices, isMobile) && languageAllows(rules.languages, lang) && inSchedule;

  // The countdown is for the coupons: it starts the first time the popup opens with coupons
  // in it. When every coupon has an end date, it never runs past the last one; nor past the
  // campaign's end date.
  const visitorEnd = countdownEnd(hours, sig);
  const coupons = offer?.coupons || [];
  const lastExpiry = coupons.length && coupons.every((c) => c.expiresAt) ? Math.max(...coupons.map((c) => Date.parse(c.expiresAt))) : null;
  const campaignEnd = rules.endsAt ? Date.parse(rules.endsAt) : null;
  const endsAt = visitorEnd ? Math.min(visitorEnd, lastExpiry ?? Infinity, campaignEnd ?? Infinity) : null;
  // When it is over, the gift is over for this visitor: no popup, no gift button. Before the
  // offer is loaded, a countdown that ran out means it was started with coupons (no need to
  // ask); an offer without coupons (deals only) doesn't end with it.
  const ended = endsAt !== null && endsAt <= now && (!offer || coupons.length > 0);

  // Every code collected already: nothing new to give ("Stop showing it after a visitor
  // collects", on by default)
  const allCollected = (sigCodes.length > 0 && sigCodes.every((code) => collected.includes(code)))
    || (coupons.length > 0 && coupons.every((c) => collected.includes(c.code)));
  const done = rules.hideWhenCollected && allCollected;

  // Opens by itself (Admin > Gift card > When it opens), unless only the gift button opens it
  const opensItself = rules.trigger !== 'button';
  const due = opensItself && visitorOk && !ended && !done && isDue(rules.frequency, sig);

  // The gift button (bottom left) shows from the visitor's first scroll, tap or key press, like
  // the popups: nothing extra while the page loads
  const [ready, setReady] = useState(false);
  useEffect(() => afterFirstInteraction(() => setReady(true)), []);

  // Ask the backend only when something may show (once per page load): the popup is due, or
  // the gift button may show
  const wanted = visitorOk && !ended && !done && (due || ready);
  // No offer: nothing shows (a refresh that fails keeps the last one)
  const loadOffer = useCallback(() => pluginApi.get('/offer')
    .then((data) => setOffer({
      coupons: Array.isArray(data?.coupons) ? data.coupons : [],
      products: Array.isArray(data?.products) ? data.products : [],
    }))
    .catch(() => {}), [pluginApi]);
  useEffect(() => {
    if (!wanted || !placeOk || fetched.current) return;
    fetched.current = true;
    loadOffer();
  }, [wanted, placeOk, loadOffer]);
  // Once loaded, a product hidden or changed in the dashboard leaves the popup too
  const offerLoaded = offer !== null;
  useEffect(() => (offerLoaded ? onCatalogChange(loadOffer) : undefined), [offerLoaded, loadOffer]);

  // Counted for Admin > Gift card (views, collected codes, clicks); never in the way
  const track = useCallback((type, count = 1) => {
    pluginApi.post('/event', { type, count }).catch(() => {});
  }, [pluginApi]);

  const hasOffer = Boolean(offer && (offer.coupons.length || offer.products.length));
  // The gift button: on every page where the gift may show, to every visitor it is meant for,
  // while there is something in it (codes not all collected yet, or deals). It stays (under
  // the popup's backdrop) while the popup is open, so focus can come back to it.
  const showButton = ready && visitorOk && placeOk && !ended && !done && hasOffer;
  const autoOpen = hasOffer && due && placeOk && !shown.current;
  useEffect(() => {
    if (!autoOpen) return undefined;
    let retry = null;
    let stopWaiting = () => {};
    const fire = () => {
      if (shown.current) return;
      // One popup that opens by itself per visit: the welcome coupon popup goes first for new
      // visitors (src/components/WelcomeCoupon.jsx); while it may still open, this one waits
      const other = otherPopup('welcome-gift');
      if (other === 'shown') {
        stopWaiting();
        return;
      }
      if (other === 'waiting' || somethingOnTop()) {
        clearTimeout(retry);
        retry = setTimeout(fire, 1500);
        return;
      }
      stopWaiting();
      shown.current = true;
      fromButton.current = false;
      takePopup('welcome-gift');
      setOpen(true);
    };
    stopWaiting = waitForTrigger(rules, fire);
    return () => {
      stopWaiting();
      clearTimeout(retry);
    };
  }, [autoOpen, rules]);

  // Opening with coupons starts the countdown (if there is one and it hasn't started);
  // every opening counts as a view
  const withCoupons = coupons.length > 0;
  useEffect(() => {
    if (!open) return;
    track('view');
    if (!withCoupons) return;
    countdownEnd(hours, sig, { start: true });
    setNow(Date.now());
  }, [open]); // eslint-disable-line react-hooks/exhaustive-deps

  // The clock: every second while the popup shows it, now and then for the gift button.
  // It also notices the campaign's end date.
  const ticking = (endsAt !== null && !ended && withCoupons && (open || showButton)) || (Boolean(rules.endsAt) && (open || showButton));
  useEffect(() => {
    if (!ticking) return undefined;
    const timer = setInterval(() => setNow(Date.now()), open ? 1000 : 30000);
    return () => clearInterval(timer);
  }, [ticking, open]);

  const hide = useCallback(() => {
    markSeen(rules.frequency, sig);
    setOpen(false);
  }, [rules.frequency, sig]);
  // Closed by the visitor (close button, Escape or backdrop)
  const close = useCallback(() => {
    hide();
    if (fromButton.current) settleFocus(buttonRef);
  }, [hide]);
  // A link in the popup (the main button or a deal): counted as a click
  const navigate = useCallback(() => {
    track('click');
    hide();
  }, [hide, track]);

  // Going to a page where it doesn't belong (e.g. the back button to the cart), or the
  // campaign ending, closes it; focus is that page's
  useEffect(() => { if (open && (!placeOk || !inSchedule)) hide(); }, [open, placeOk, inSchedule, hide]);

  const collect = useCallback((list) => {
    const fresh = list.filter((c) => !readGiftCodes().includes(c.code)).length;
    saveGiftCodes(list);
    setCollected(readGiftCodes());
    if (fresh) track('collect', fresh);
  }, [track]);

  if (!placeOk || !hasOffer) return null;

  // The admin's accent color, else the store's main color (and a readable text color on it)
  const custom = HEX.test(rules.accentColor) ? rules.accentColor : '';
  const accent = custom || 'var(--color-primary-500)';
  const onAccent = contrastText(custom || settings.theme?.primary);
  // Stays clear of the chat button when that one sits on the same side
  const chat = settings.plugins?.['chat-button'];
  const raised = chat?.enabled !== false && chat?.config?.position === 'left';

  return (
    <>
      {showButton && (
        // Bottom left in every language (the chat button has the right). Stays visible (under
        // the popup's backdrop) while the popup it opened is open, so focus can come back to
        // it: a hidden button would lose focus before the dialog saves where to return it.
        // Above the phone's bottom bar (MobileBottomNav, under 640 px).
        <button
          ref={buttonRef}
          type="button"
          onClick={() => {
            fromButton.current = true;
            shown.current = true; // opened now: it won't open by itself again on this page
            setOpen(true);
          }}
          aria-label={giftText('reopen')}
          aria-haspopup="dialog"
          title={giftText('reopen')}
          data-print-hide
          style={{ background: accent, color: onAccent }}
          className={`fixed left-4 z-[45] grid h-14 w-14 place-items-center rounded-full shadow-[0_12px_28px_-6px_rgb(78_13_108/0.55),0_4px_10px_-2px_rgb(78_13_108/0.35)] ring-4 ring-white transition-[scale,box-shadow] duration-200 hover:scale-105 hover:shadow-[0_16px_32px_-6px_rgb(78_13_108/0.6),0_5px_12px_-2px_rgb(78_13_108/0.4)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-secondary motion-safe:animate-[gift-pop_0.5s_cubic-bezier(0.2,0.8,0.3,1)_both] ${raised ? 'bottom-36 sm:bottom-24' : 'bottom-20 sm:bottom-6'}`}
        >
          <Gift className="h-6 w-6 drop-shadow-[0_1.5px_2px_rgb(0_0_0/0.3)] motion-safe:animate-[gift-wiggle_1s_ease-in-out_0.7s_2]" aria-hidden="true" />
          <span className="absolute -right-0.5 -top-0.5 h-3.5 w-3.5 rounded-full bg-sale ring-2 ring-white" aria-hidden="true" />
        </button>
      )}
      {open && (
        <Suspense fallback={null}>
          <GiftPopup
            config={rules}
            offer={offer}
            collected={collected}
            onCollect={collect}
            onClose={close}
            onNavigate={navigate}
            endsAt={ended || !coupons.length ? null : endsAt}
            now={now}
            accent={accent}
            onAccent={onAccent}
          />
        </Suspense>
      )}
    </>
  );
}

function AdminPage(props) {
  return (
    <Suspense fallback={null}>
      <GiftAdminPage {...props} />
    </Suspense>
  );
}

export default definePlugin({
  name: 'welcome-gift',
  title: 'Gift card (welcome popup)',
  description: 'A popup with coupon tickets to collect, a countdown and a row of deals. Set it up under Admin > Gift card: coupons, deals, who sees it, where, when and how often.',
  version: '2.0.0',
  author: 'trend gr',
  enabledByDefault: false,
  // The settings and rules are edited on the plugin's own page (Admin > Gift card); their
  // defaults are in rules.js (normalizeConfig), read by both the popup and that page.
  settings: [],
  adminPage: AdminPage,
  // In the Sales section, next to Coupons, even while the gift is off (it is turned on there)
  adminMenu: { label: () => MENU_LABEL[currentLanguage()] || MENU_LABEL.en, icon: Gift, section: 'sales', always: true },
  slots: { 'store.overlay': WelcomeGift },
});
