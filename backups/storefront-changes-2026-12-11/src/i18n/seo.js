// Per-page SEO in the active language: <title>, meta description, robots, Open Graph,
// canonical link and hreflang alternates (?lang=en|de|ar|fr|es).
//
// The API writes the same tags into the page's HTML before the app starts, for search engines
// and link previews (backend/controllers/seoPageController.js, along with the structured data
// in script#seo-jsonld): keep the two in step. The app keeps the tags up to date while the
// visitor browses.
import { useEffect } from 'react';
import { useLocation } from 'react-router-dom';
import i18n, { currentLanguage } from './index';
import { LANGUAGES, languageInfo, storeLanguages } from './languages';
import { SITE } from '../config/site';

function setMeta(attr, key, content) {
  let el = document.head.querySelector(`meta[${attr}="${key}"]`);
  if (!content) { el?.remove(); return; }
  if (!el) {
    el = document.createElement('meta');
    el.setAttribute(attr, key);
    document.head.appendChild(el);
  }
  el.setAttribute('content', content);
}

function setLink(selector, attrs) {
  let el = document.head.querySelector(selector);
  if (!el) {
    el = document.createElement('link');
    document.head.appendChild(el);
  }
  Object.entries(attrs).forEach(([k, v]) => el.setAttribute(k, v));
}

// Store-wide defaults from Admin > Appearance > Store info (set by SiteSettingsProvider)
let defaults = { title: {}, description: {}, image: '', noindex: false, siteName: '' };
let lastPage = {};
// The address shown and the store's languages (set by useAlternateLinks)
let place = null;
const pick = (value) => (value && typeof value === 'object' ? value[currentLanguage()] || value.en || '' : '');
const siteName = () => defaults.siteName?.trim() || SITE.name;

const defaultTitle = () => pick(defaults.title) || i18n.t('seo.defaultTitle', { ns: 'common' });
const defaultDescription = () => pick(defaults.description) || i18n.t('seo.defaultDescription', { ns: 'common' });

export function setSeoDefaults(next) {
  defaults = { ...defaults, ...next };
  apply(lastPage);
}

function apply(page) {
  lastPage = page;
  const { title, description, image, type } = page;
  const fullTitle = title ? `${title} | ${siteName()}` : defaultTitle();
  const desc = description || defaultDescription();
  setMeta('name', 'robots', defaults.noindex || page.noindex ? 'noindex, nofollow' : '');
  document.title = fullTitle;
  setMeta('name', 'description', desc);
  setMeta('property', 'og:type', type || 'website');
  setMeta('property', 'og:title', fullTitle);
  setMeta('property', 'og:description', desc);
  setMeta('property', 'og:site_name', siteName());
  setMeta('property', 'og:locale', languageInfo(currentLanguage()).locale.split('-u-')[0].replace('-', '_'));
  // og:locale:alternate for the other offered languages (as the API writes them; kept
  // from the server page until the layout has told us the offered languages)
  if (place) {
    document.head.querySelectorAll('meta[property="og:locale:alternate"]').forEach((el) => el.remove());
    for (const info of LANGUAGES.filter((l) => place.languages.includes(l.code) && l.code !== currentLanguage())) {
      const el = document.createElement('meta');
      el.setAttribute('property', 'og:locale:alternate');
      el.setAttribute('content', info.locale.split('-u-')[0].replace('-', '_'));
      document.head.appendChild(el);
    }
  }
  const ogImage = image || defaults.image || '';
  setMeta('property', 'og:image', ogImage);
  setMeta('property', 'og:image:alt', ogImage ? fullTitle : '');
  setMeta('name', 'twitter:card', ogImage ? 'summary_large_image' : 'summary');
  setMeta('name', 'twitter:title', fullTitle);
  setMeta('name', 'twitter:description', desc);
  setMeta('name', 'twitter:image', ogImage);
  applyLinks();
}

// Plain-text summary for meta descriptions
export const toMetaDescription = (text, max = 160) => {
  const clean = String(text || '').replace(/\s+/g, ' ').trim();
  return clean.length > max ? `${clean.slice(0, max - 1).trimEnd()}…` : clean;
};

// usePageMeta({ title, description, image, path, type, noindex }) - leaves the defaults back
// when the page closes.
//   path     the page's own address when another one shows it (a product's with its slug,
//            a category's with its slug): the canonical link points there
//   type     og:type ("product" on product pages; "website" otherwise)
//   noindex  a page that does not exist ("not found"): search engines leave it out
export function usePageMeta({ title = '', description = '', image = '', path = '', type = '', noindex = false } = {}) {
  const lang = currentLanguage();
  useEffect(() => {
    apply({ title, description, image, path, type, noindex });
    return () => apply({});
  }, [title, description, image, path, type, noindex, lang]);
}

// The ?lang= the page was opened with (read before main.jsx takes it out of the address bar)
const ENTRY_LANG = typeof window !== 'undefined' ? new URLSearchParams(window.location.search).get('lang') : null;

// Canonical link, hreflang alternates and og:url for the address shown, for the languages the
// store offers. Each language has its own address (?lang=xx); the address without ?lang= is
// the x-default one, shown in the visitor's own language. Every language address is its own
// canonical: a page opened with ?lang=de says ?lang=de, one opened without says so too (a
// canonical pointing at another language version tells search engines to drop this one).
// The address that counts is the page's own path (/category/x for /shop?category=x) with
// ?page= beyond the first; sorting, filters and tracking parameters are left out
// (canonicalPath in seoPageController.js). A page that does not exist gets none of them.
function applyLinks() {
  if (!place) return;
  const { pathname, search, languages } = place;
  const lang = currentLanguage();
  if (defaults.noindex || lastPage.noindex) {
    document.head.querySelectorAll('link[rel="canonical"], link[rel="alternate"][hreflang]').forEach((el) => el.remove());
    setMeta('property', 'og:url', '');
    return;
  }
  const params = new URLSearchParams(search);
  const category = params.get('category');
  let path = lastPage.path || pathname;
  if (!lastPage.path && pathname === '/shop' && category && category !== 'all') path = `/category/${encodeURIComponent(category)}`;
  const number = Number.parseInt(params.get('page'), 10);
  const query = number > 1 ? `?page=${number}` : '';
  const base = SITE.url || window.location.origin;
  const urlFor = (code) => `${base}${path}${query}${code ? `${query ? '&' : '?'}lang=${code}` : ''}`;
  const shown = LANGUAGES.filter(({ code }) => languages.includes(code));
  const explicit = ENTRY_LANG && ENTRY_LANG === lang && shown.some(({ code }) => code === lang) ? lang : '';
  setLink('link[rel="canonical"]', { rel: 'canonical', href: urlFor(explicit) });
  document.head.querySelectorAll('link[rel="alternate"][hreflang]').forEach((el) => {
    const code = el.getAttribute('hreflang');
    if (code !== 'x-default' && !shown.some((l) => l.hreflang === code)) el.remove();
  });
  shown.forEach(({ code, hreflang }) => {
    setLink(`link[rel="alternate"][hreflang="${hreflang}"]`, { rel: 'alternate', hreflang, href: urlFor(code) });
  });
  setLink('link[rel="alternate"][hreflang="x-default"]', { rel: 'alternate', hreflang: 'x-default', href: urlFor('') });
  setMeta('property', 'og:url', urlFor(explicit));
}

// The first address the app showed: the structured data the API wrote into the page
// (script#seo-jsonld) describes it, and only it
let entryPath = null;

// Rendered once in the store layout. localization: settings.localization (Admin > Currency & language)
export function useAlternateLinks(localization) {
  const { pathname, search } = useLocation();
  const lang = currentLanguage();
  const { languages } = storeLanguages(localization);
  const offered = languages.join(',');
  useEffect(() => {
    if (entryPath === null) entryPath = pathname;
    else if (pathname !== entryPath) document.getElementById('seo-jsonld')?.remove();
    place = { pathname, search, languages: offered.split(',') };
    applyLinks();
  }, [pathname, search, lang, offered]);
}
