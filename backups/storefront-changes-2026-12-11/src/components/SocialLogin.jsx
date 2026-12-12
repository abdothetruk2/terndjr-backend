import React from 'react';
import { Link } from 'react-router-dom';
import { Trans } from 'react-i18next';
import GoogleSignInButton, { useAuthOptions } from './GoogleSignInButton';
import FacebookLoginButton from './FacebookLoginButton';
import useLanguage from '../i18n/useLanguage';
import { lastSignInMethod } from '../context/AuthContext';

// Google and Facebook buttons for the sign-in and sign-up pages, each shown when it is set
// up in Admin > Sign-in & services, then an "or" line above the form. On the sign-in page
// the way this device signed in last time is marked "Last used".
// Google and Meta are contacted only when their button is clicked (see the buttons); the note
// under them says so.
export default function SocialLogin({ mode = 'signin', onSuccess }) {
  const { t } = useLanguage();
  const options = useAuthOptions();
  const google = options?.google;
  const facebook = options?.facebook;
  if (!google && !facebook) return null;
  const last = mode === 'signin' ? lastSignInMethod() : null;
  return (
    <div className="space-y-4">
      <div className="mx-auto w-full max-w-[400px] space-y-3">
        {google && <GoogleSignInButton mode={mode} onSuccess={onSuccess} divider={false} lastUsed={last === 'google'} />}
        {facebook && <FacebookLoginButton appId={facebook.appId} mode={mode} onSuccess={onSuccess} lastUsed={last === 'facebook'} />}
        <p className="text-center text-[11px] leading-relaxed text-slate-500">
          <Trans i18nKey="auth.socialPrivacy" components={{ privacy: <Link to="/privacy" target="_blank" className="font-semibold text-primary-600 hover:underline" /> }} />
        </p>
      </div>
      <div className="flex items-center gap-3 text-xs font-bold uppercase tracking-wider text-slate-400">
        <span className="h-px flex-1 bg-slate-200" />
        {t('auth.or')}
        <span className="h-px flex-1 bg-slate-200" />
      </div>
    </div>
  );
}
