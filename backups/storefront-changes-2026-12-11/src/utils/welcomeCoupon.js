// The welcome coupon on this device (components/WelcomeCoupon.jsx shows the offer; the cart
// and checkout apply the claimed coupon by themselves). The server decides what is offered
// and checks the coupon again at the cart and when the order is placed
// (backend controllers/welcomeCouponController.js).
import api from '../services/api';

// { shownAt: ms, claim: { code, type, value, maxDiscount, minOrder, expiresAt } }
// The version in the name: a new format starts from scratch instead of misreading the old one.
const STORE_KEY = 'trendjr_welcome_v1';
const DEVICE_KEY = 'trendjr_device';
// The popup that opens by itself in this visit (tab): one per visit, this one or the gift card
// plugin's. "<name>:waiting" while it waits for its moment (6 s / scrolling), "<name>" once open.
const SESSION_KEY = 'trendjr_popup';

export const POPUP_NAME = 'welcome-coupon';
export const SHOW_EVERY_DAYS = 14;
const DAY = 24 * 60 * 60 * 1000;

function read() {
  try {
    const data = JSON.parse(window.localStorage.getItem(STORE_KEY));
    return data && typeof data === 'object' ? data : {};
  } catch {
    return {};
  }
}
function write(data) {
  try {
    window.localStorage.setItem(STORE_KEY, JSON.stringify(data));
  } catch {
    // private mode / storage full: the popup may show again, nothing breaks
  }
}

// A random id for this browser, so the server can give it the same coupon again
export function deviceId() {
  try {
    let id = window.localStorage.getItem(DEVICE_KEY);
    if (!id || !/^[A-Za-z0-9-]{16,64}$/.test(id)) {
      id = window.crypto?.randomUUID?.()
        || `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}-${Math.random().toString(36).slice(2, 12)}`;
      window.localStorage.setItem(DEVICE_KEY, id);
    }
    return id;
  } catch {
    return null;
  }
}

// Has this device claimed a welcome coupon (then the popup never shows again)?
export const hasClaimed = () => Boolean(read().claim?.code);

// The claimed coupon while it can still be used (null when there is none, it expired or an
// order on this device used it)
export function welcomeClaim(now = Date.now()) {
  const { claim } = read();
  if (!claim?.code || claim.used) return null;
  if (claim.expiresAt && Date.parse(claim.expiresAt) <= now) return null;
  return claim;
}

export function saveWelcomeClaim(data) {
  const claim = {
    code: data.code,
    type: data.type,
    value: data.value,
    maxDiscount: data.maxDiscount ?? null,
    minOrder: data.minOrder ?? 0,
    expiresAt: data.expiresAt ?? null,
  };
  write({ ...read(), claim });
  return claim;
}

// An order placed with it: the cart and checkout stop applying it (the server refuses a
// second use anyway)
export function markWelcomeUsed() {
  const data = read();
  if (data.claim) write({ ...data, claim: { ...data.claim, used: true } });
}

// Shown in the last 14 days (closing counts: the timestamp is set when it opens)
export function shownRecently(now = Date.now()) {
  const { shownAt } = read();
  return typeof shownAt === 'number' && now - shownAt < SHOW_EVERY_DAYS * DAY;
}
export const markShown = (now = Date.now()) => write({ ...read(), shownAt: now });

// --- one popup per visit (shared with src/plugins/welcome-gift)
function sessionValue() {
  try {
    return window.sessionStorage.getItem(SESSION_KEY) || '';
  } catch {
    return '';
  }
}
function setSession(value) {
  try {
    if (value) window.sessionStorage.setItem(SESSION_KEY, value);
    else window.sessionStorage.removeItem(SESSION_KEY);
  } catch {
    // no session storage: each popup follows its own rules
  }
}
// Another popup's claim on this visit: null, "waiting" (it may still open) or "shown"
export function otherPopup(name) {
  const value = sessionValue();
  if (!value) return null;
  const [owner, state] = value.split(':');
  if (owner === name) return null;
  return state === 'waiting' ? 'waiting' : 'shown';
}
// A popup (this one or the other) already opened in this visit
export const popupShownThisVisit = () => {
  const value = sessionValue();
  return Boolean(value) && !value.endsWith(':waiting');
};
export const holdPopup = (name) => { if (!otherPopup(name)) setSession(`${name}:waiting`); };
export const takePopup = (name) => setSession(name);
export const releasePopup = (name) => { if (sessionValue() === `${name}:waiting`) setSession(''); };

// Popups that open by themselves count their seconds from the visitor's first scroll, tap,
// click or key press, not from the page load: they never cover a page that is still loading
// or that nobody has looked at yet (Google's advice on intrusive interstitials; it also keeps
// a popup from becoming the page's Largest Contentful Paint). Once per page load is enough.
const INTERACTIONS = ['scroll', 'wheel', 'pointerdown', 'touchstart', 'keydown'];
let interacted = false;
const waitingForInteraction = new Set();
if (typeof window !== 'undefined') {
  const mark = () => {
    if (interacted) return;
    interacted = true;
    INTERACTIONS.forEach((type) => window.removeEventListener(type, mark, true));
    [...waitingForInteraction].forEach((fn) => fn());
    waitingForInteraction.clear();
  };
  INTERACTIONS.forEach((type) => window.addEventListener(type, mark, { capture: true, passive: true }));
}
// Calls fn now if the visitor has interacted already, else at the first interaction.
// -> a function that cancels the wait
export function afterFirstInteraction(fn) {
  if (interacted) {
    fn();
    return () => {};
  }
  waitingForInteraction.add(fn);
  return () => waitingForInteraction.delete(fn);
}

// --- the API
export const fetchWelcomeOffer = () => api.get('/api/welcome-coupon').then((res) => res.data?.offer || null);
export const claimWelcomeOffer = () => api.post('/api/welcome-coupon', { deviceId: deviceId() }).then((res) => res.data);
// The cart's check: the store's prices for these items, and whether the coupon applies
export const quoteWelcome = (code, items, currency, signal) => api
  .post('/api/welcome-coupon/quote', { code, items, currency }, { signal })
  .then((res) => res.data);
