import { useEffect } from 'react';

// Google AdSense (Admin > Sign-in & services > Google AdSense).
//
// - The ad code is loaded on store pages only: never in the dashboard, the Appearance preview,
//   on checkout, cart, account and legal pages, or for signed-in admins (no clicks on the
//   store's own ads).
// - Consent: the EU consent message (a Google-certified CMP) comes with the ad code once it is
//   turned on in AdSense under Privacy & messaging. Ads appear only after it has been answered.
// - The page stays a single-page app, so the code stays loaded after leaving an ads page:
//   <html class="no-ads"> hides every ad on the pages above (see index.css).

const SCRIPT_ID = 'adsbygoogle-js';
const CLIENT = /^ca-pub-\d{10,20}$/;

export const isAdsenseClient = (value) => CLIENT.test(String(value || '').trim());

// "google.com, pub-…, DIRECT, f08c47fec0942fa0": the line for /ads.txt
export const adsTxtLine = (client) => (isAdsenseClient(client)
  ? `google.com, ${String(client).trim().replace(/^ca-/, '')}, DIRECT, f08c47fec0942fa0`
  : '');

const NO_ADS = [
  /^\/admin(\/|$)/,
  /^\/(cart|checkout|login|register|profile|orders)(\/|$)/,
  /^\/(privacy|terms|imprint|withdrawal)(\/|$)/,
  // The other addresses of the legal pages (they forward to the ones above, App.jsx)
  /^\/(datenschutz|datenschutzerklaerung|privacy-policy|agb|terms-of-service|terms-and-conditions|impressum|legal-notice|widerruf|widerrufsbelehrung|vertrag-widerrufen|data-deletion)(\/|$)/,
];
export const adsAllowedOn = (pathname) => !NO_ADS.some((re) => re.test(pathname));

export function adsenseClientOf(settings) {
  const { adsense, adsenseClient } = settings?.integrations || {};
  return adsense && isAdsenseClient(adsenseClient) ? adsenseClient.trim() : '';
}

function loadScript(client) {
  if (typeof document === 'undefined' || !isAdsenseClient(client)) return;
  if (document.getElementById(SCRIPT_ID)) return;
  const script = document.createElement('script');
  script.id = SCRIPT_ID;
  script.async = true;
  script.crossOrigin = 'anonymous';
  script.src = `https://pagead2.googlesyndication.com/pagead/js/adsbygoogle.js?client=${encodeURIComponent(client)}`;
  document.head.appendChild(script);
}

// In the store layout: loads the ad code where ads may show
export function useAdSense({ pathname, settings, isAdmin, preview }) {
  const client = adsenseClientOf(settings);
  const show = Boolean(client) && !isAdmin && !preview && adsAllowedOn(pathname);
  useEffect(() => {
    document.documentElement.classList.toggle('no-ads', !show);
    if (show) loadScript(client);
  }, [show, client]);
}

// "Cookie settings": opens the consent message again so a visitor can change or withdraw
// their choice (required for the EU consent message). Loads the ad code first where it isn't.
export function openCookieSettings(settings) {
  const client = adsenseClientOf(settings);
  if (!client) return false;
  window.googlefc = window.googlefc || {};
  window.googlefc.callbackQueue = window.googlefc.callbackQueue || [];
  window.googlefc.callbackQueue.push(() => window.googlefc.showRevocationMessage?.());
  loadScript(client);
  return true;
}
