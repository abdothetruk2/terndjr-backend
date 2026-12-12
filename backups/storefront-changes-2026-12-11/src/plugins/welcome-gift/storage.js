// What the welcome gift remembers on this device. Nothing is sent anywhere: it only decides
// when the popup shows again and which codes the checkout suggests.
export const CODES_KEY = 'trendjr_gift_codes'; // [{ code, expiresAt }]: collected codes (checkout suggests them)
const SEEN_KEY = 'trendjr_gift_seen'; // { at, sig }: when the popup was last closed
const TIMER_KEY = 'trendjr_gift_timer'; // { start, sig }: when this visitor's countdown started
const RETURNING_KEY = 'trendjr_gift_returning'; // 1: someone signed in on this device before

const CODE = /^[A-Z0-9_-]{3,32}$/;
const DAY = 24 * 60 * 60 * 1000;
const PERIODS = { day: DAY, week: 7 * DAY };
export const FREQUENCIES = ['once', 'day', 'week', 'session', 'always'];

// Storage can be missing or throw (private mode, blocked cookies): then nothing is remembered
function storageOf(kind) {
  try {
    return kind === 'session' ? window.sessionStorage : window.localStorage;
  } catch {
    return null;
  }
}
function read(kind, key) {
  try {
    return JSON.parse(storageOf(kind)?.getItem(key) ?? 'null');
  } catch {
    return null;
  }
}
function write(kind, key, value) {
  try {
    storageOf(kind)?.setItem(key, JSON.stringify(value));
  } catch { /* full or blocked */ }
}

// The coupon codes listed in the settings, as the backend reads them: the "campaign". A new
// list counts as a new gift, so visitors who closed the old one see it again.
export function campaignOf(coupons) {
  const list = Array.isArray(coupons) ? coupons : String(coupons ?? '').split(/[\n,]/);
  return list.map((code) => String(code ?? '').trim().toUpperCase()).filter(Boolean).join(',');
}

// ----- collected codes -----

function codeEntries() {
  const list = read('local', CODES_KEY);
  if (!Array.isArray(list)) return [];
  return list
    .map((item) => (typeof item === 'string' ? { code: item } : item))
    .filter((item) => item && CODE.test(item.code || ''));
}

// Codes collected on this device that haven't reached their end date
export function readGiftCodes(now = Date.now()) {
  return codeEntries()
    .filter((item) => !item.expiresAt || Date.parse(item.expiresAt) > now)
    .map((item) => item.code);
}

// coupons: [{ code, expiresAt }] from GET /api/plugins/welcome-gift/offer
export function saveGiftCodes(coupons) {
  const list = codeEntries();
  for (const { code, expiresAt } of coupons) {
    if (!CODE.test(code || '') || list.some((item) => item.code === code)) continue;
    list.push({ code, expiresAt: expiresAt || null });
  }
  write('local', CODES_KEY, list.slice(-20));
}

// ----- how often the popup shows -----

// true when the popup may show again: "once" (per gift), "day", "week", "session" or "always"
export function isDue(frequency, sig, now = Date.now()) {
  if (frequency === 'always') return true;
  const seen = read(frequency === 'session' ? 'session' : 'local', SEEN_KEY);
  if (!seen || seen.sig !== sig) return true;
  if (frequency === 'once' || frequency === 'session') return false;
  return now - Number(seen.at || 0) >= (PERIODS[frequency] || DAY);
}

export function markSeen(frequency, sig) {
  if (frequency === 'always') return;
  write(frequency === 'session' ? 'session' : 'local', SEEN_KEY, { at: Date.now(), sig });
}

// Closed before on this device (any frequency): the small gift button may show
export function wasSeen(sig) {
  return [read('local', SEEN_KEY), read('session', SEEN_KEY)].some((seen) => seen?.sig === sig);
}

// ----- the visitor's countdown -----

// When this visitor's countdown ends (ms), or null: no countdown, or not started yet.
// start: begin it now if it hasn't begun (the first time the popup opens).
export function countdownEnd(hours, sig, { start = false } = {}) {
  const length = Number(hours) * 60 * 60 * 1000;
  if (!(length > 0)) return null;
  let timer = read('local', TIMER_KEY);
  if (!timer || timer.sig !== sig || !Number.isFinite(timer.start)) {
    if (!start) return null;
    timer = { start: Date.now(), sig };
    write('local', TIMER_KEY, timer);
  }
  return timer.start + length;
}

// ----- returning visitors ("new visitors only") -----

export const markReturning = () => write('local', RETURNING_KEY, 1);
export const isReturning = () => read('local', RETURNING_KEY) === 1;
