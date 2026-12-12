// The sign-in token (a JWT) lives in a cookie of this site:
//   - "Remember me" (and Google / Facebook sign-ins): the cookie lasts as long as the token
//     itself, which the server issues for 24 hours (JWT_EXPIRES_IN in backend/.env), so the
//     visitor stays signed in across browser restarts until then;
//   - otherwise: until the browser is closed (a session cookie, shared by the site's tabs).
// The API still receives the token in the Authorization header (services/api.js) and never
// reads the cookie, so a form posted from another site can't act for the user (no CSRF).
// Tokens kept by older versions (localStorage / sessionStorage) move into the cookie.
// If cookies are blocked, the token is kept in memory: signed in until the page is reloaded.
const KEY = 'trendjr_token';
const REMEMBER_KEY = 'trendjr_remember'; // "1" while a remembered sign-in lasts (admin settings)
const DAY = 24 * 60 * 60; // seconds

let memory = null; // only when the cookie could not be saved (cookies blocked)

function readCookie(name) {
    if (typeof document === 'undefined') return null;
    const match = document.cookie.match(new RegExp(`(?:^|;\\s*)${name}=([^;]*)`));
    return match ? decodeURIComponent(match[1]) : null;
}

// maxAge: seconds; undefined = until the browser is closed; 0 = delete
// SameSite=Lax rather than Strict: the server ignores the cookie either way, and some browsers
// hide Strict cookies from the page after a visit from another site (back from PayPal, Google).
function writeCookie(name, value, maxAge) {
    if (typeof document === 'undefined') return;
    const secure = window.location.protocol === 'https:' ? '; Secure' : '';
    const age = maxAge === undefined ? '' : `; Max-Age=${maxAge}`;
    document.cookie = `${name}=${encodeURIComponent(value)}; Path=/${age}; SameSite=Lax${secure}`;
}

// How long the cookie keeps the token: until the token expires (its "exp" claim, by this
// device's clock). A token without one, or a clock so far off that the token looks expired,
// gets a day: the sign-in must not be lost to a wrong clock (the server decides anyway, and
// an expired token is cleared at the next request, see AuthContext).
function cookieLifetime(token) {
    try {
        const part = token.split('.')[1].replace(/-/g, '+').replace(/_/g, '/');
        const { exp } = JSON.parse(atob(part));
        const left = typeof exp === 'number' ? Math.floor(exp - Date.now() / 1000) : 0;
        return left > 60 ? left : DAY;
    } catch {
        return DAY;
    }
}

function legacyToken() {
    try {
        const remembered = localStorage.getItem(KEY);
        const token = remembered || sessionStorage.getItem(KEY);
        return token ? { token, remember: Boolean(remembered) } : null;
    } catch {
        return null; // storage not available (private mode)
    }
}

export function getToken() {
    const saved = readCookie(KEY);
    if (saved) return saved;
    if (memory) return memory;
    const legacy = legacyToken();
    if (!legacy) return null;
    saveToken(legacy.token, legacy.remember); // moved into the cookie
    return readCookie(KEY) || memory;
}

export function saveToken(token, remember) {
    clearToken();
    const lifetime = cookieLifetime(token);
    writeCookie(KEY, token, remember ? lifetime : undefined);
    if (readCookie(KEY) !== token) {
        memory = token; // cookies blocked: for this page only
        return;
    }
    if (remember) writeCookie(REMEMBER_KEY, '1', lifetime);
}

export function clearToken() {
    memory = null;
    writeCookie(KEY, '', 0);
    writeCookie(REMEMBER_KEY, '', 0);
    try {
        localStorage.removeItem(KEY);
        sessionStorage.removeItem(KEY);
    } catch {
        // storage not available (private mode)
    }
}

// Is this device's sign-in remembered ("Remember me"), rather than until the browser closes?
export const isRemembered = () => readCookie(REMEMBER_KEY) === '1';
