import React, { useEffect, useRef, useState } from 'react';
import { AlertCircle } from 'lucide-react';
import api, { getErrorMessage } from '../services/api';
import { useAuth } from '../context/AuthContext';
import useLanguage from '../i18n/useLanguage';
import { useSiteSettings } from '../settings/SiteSettingsContext';
import SocialButtonFace, { LastUsedBadge, googleShape } from './SocialButtonFace';

// "Continue with Google" (Google Identity Services). Shown only when Google sign-in is
// turned on in Admin > Sign-in & services, with a client ID.
// The button gives an ID token; the backend checks it (POST /api/auth/google).
// Nothing is loaded from Google until the visitor clicks our look-alike button (no contact
// with Google just for opening the page: GDPR, § 25 TDDDG). That click loads Google's script,
// which draws the real button in the same place; a second click on it opens Google's window.
// Once loaded, the real button shows straight away for the rest of the visit.
// Google draws the button itself: first a quick stand-in, then its frame. Until the button is
// in the page's language, a look-alike holds the place.

const GSI_SRC = 'https://accounts.google.com/gsi/client';
let scriptPromise = null;
let scriptLang = null; // the language Google's script was loaded in
let optionsPromise = null;
let activeCallback = null; // google.accounts.id.initialize is global: one callback at a time

// ?hl= is the language of Google's quick stand-in (its frame follows renderButton's locale).
// The script loads once per page, in the language of that moment.
function loadGoogleScript(lang) {
  if (window.google?.accounts?.id) return Promise.resolve();
  if (!scriptPromise) {
    scriptLang = lang;
    scriptPromise = new Promise((resolve, reject) => {
      const script = document.createElement('script');
      script.src = `${GSI_SRC}?hl=${encodeURIComponent(lang)}`;
      script.async = true;
      script.defer = true;
      script.onload = () => resolve();
      script.onerror = () => { scriptPromise = null; scriptLang = null; reject(new Error('Google sign-in could not load')); };
      document.head.appendChild(script);
    });
  }
  return scriptPromise;
}

// { google: { clientId } | null, facebook: { appId } | null, allowRegistration }
// from GET /api/auth/options
export function loadAuthOptions(force = false) {
  if (!optionsPromise || force) {
    optionsPromise = api.get('/api/auth/options')
      .then((res) => res.data)
      .catch(() => { optionsPromise = null; return { google: null, facebook: null, allowRegistration: true }; });
  }
  return optionsPromise;
}

// The server decides (it knows the secrets and the .env values); the dashboard draft
// overrides it in the Appearance preview, so changes show before saving.
export function useAuthOptions() {
  const { settings } = useSiteSettings();
  const auth = settings.auth || {};
  const [server, setServer] = useState(null);
  const key = [auth.googleLogin, auth.googleClientId, auth.facebookLogin, auth.facebookAppId, auth.allowRegistration].join('|');
  useEffect(() => {
    let alive = true;
    loadAuthOptions(true).then((data) => { if (alive) setServer(data); });
    return () => { alive = false; };
  }, [key]);
  if (!server) return null;
  const out = { ...server, allowRegistration: auth.allowRegistration !== false };
  if (auth.googleClientId) out.google = auth.googleLogin ? { clientId: auth.googleClientId } : null;
  if (auth.facebookAppId) {
    // The public settings never hold the App Secret: the server says whether one is saved
    out.facebook = auth.facebookLogin && (auth.facebookAppSecret || server.facebook) ? { appId: auth.facebookAppId } : null;
  }
  return out;
}

export default function GoogleSignInButton({ mode = 'signin', onSuccess, divider = true, lastUsed = false }) {
  const { t, lang } = useLanguage();
  const { loginWithGoogle } = useAuth();
  const { settings } = useSiteSettings();
  const options = useAuthOptions();
  const boxRef = useRef(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [drawn, setDrawn] = useState(false); // Google's button is showing
  // Google's script may load: after a click here, or when it is already in the page
  const [armed, setArmed] = useState(() => Boolean(window.google?.accounts?.id));
  const [clicked, setClicked] = useState(false); // armed by a click on this button
  const clientId = options?.google?.clientId;
  const shape = googleShape(settings.theme?.buttonShape);

  useEffect(() => {
    if (!clientId || !armed) return undefined;
    let alive = true;
    let timer = null;
    setDrawn(false);
    activeCallback = async ({ credential }) => {
      setError('');
      setBusy(true);
      try {
        const result = await loginWithGoogle(credential);
        onSuccess?.(result);
      } catch (err) {
        if (alive) setError(getErrorMessage(err));
      } finally {
        if (alive) setBusy(false);
      }
    };
    loadGoogleScript(lang)
      .then(() => {
        if (!alive || !boxRef.current) return;
        window.google.accounts.id.initialize({
          client_id: clientId,
          callback: (response) => activeCallback?.(response),
          ux_mode: 'popup',
          auto_select: false,
          cancel_on_tap_outside: true,
        });
        boxRef.current.innerHTML = '';
        window.google.accounts.id.renderButton(boxRef.current, {
          type: 'standard',
          theme: 'outline',
          size: 'large',
          shape,
          text: mode === 'signup' ? 'signup_with' : 'continue_with',
          logo_alignment: 'left',
          width: Math.max(200, Math.min(400, boxRef.current.offsetWidth || 320)),
          locale: lang,
        });
        // Shown at once when the script is in this language; after a language switch, once
        // Google's frame has loaded, or after a moment whatever happens
        const show = () => { if (alive) setDrawn(true); };
        if (scriptLang === lang) { show(); return; }
        const watch = (tries = 0) => {
          const frame = boxRef.current?.querySelector('iframe');
          if (frame) {
            frame.addEventListener('load', show, { once: true });
            timer = setTimeout(show, 3000);
          } else if (tries < 10) {
            timer = setTimeout(() => watch(tries + 1), 50);
          } else {
            show();
          }
        };
        watch();
      })
      .catch(() => { if (alive) setError(t('auth.googleUnavailable')); });
    return () => { alive = false; clearTimeout(timer); };
  }, [clientId, mode, lang, shape, armed]); // eslint-disable-line react-hooks/exhaustive-deps

  if (!clientId) return null;
  const failed = Boolean(error) && !drawn;
  const label = t(mode === 'signup' ? 'auth.googleSignup' : 'auth.googleSignin');

  return (
    <div className="space-y-3">
      <div className="relative">
        {lastUsed && <LastUsedBadge label={t('auth.lastUsed')} />}
        {!armed && (
          <SocialButtonFace provider="google" shape={shape} label={label} onClick={() => { setClicked(true); setArmed(true); }} />
        )}
        {armed && !drawn && !failed && (
          <div className="absolute inset-0">
            <SocialButtonFace provider="google" shape={shape} label={label} busy />
          </div>
        )}
        <div ref={boxRef} className={`${failed || !armed ? 'hidden' : 'flex'} min-h-10 w-full justify-center [color-scheme:light] ${drawn ? '' : 'opacity-0'}`} />
        {busy && (
          <span className="absolute inset-0" role="status">
            <SocialButtonFace provider="google" shape={shape} label={t('login.signingIn')} busy />
            <span className="sr-only">{t('login.signingIn')}</span>
          </span>
        )}
      </div>
      {clicked && drawn && !busy && !error && <p className="text-center text-xs font-semibold text-slate-500" role="status">{t('auth.clickAgain')}</p>}
      {error && (
        <p className="flex items-start gap-2 rounded-xl bg-rose-50 px-4 py-3 text-sm font-semibold text-rose-700" role="alert">
          <AlertCircle size={17} className="mt-0.5 shrink-0" aria-hidden="true" /> {error}
        </p>
      )}
      {divider && (
        <div className="flex items-center gap-3 text-xs font-bold uppercase tracking-wider text-slate-400">
          <span className="h-px flex-1 bg-slate-200" />
          {t('auth.or')}
          <span className="h-px flex-1 bg-slate-200" />
        </div>
      )}
    </div>
  );
}
