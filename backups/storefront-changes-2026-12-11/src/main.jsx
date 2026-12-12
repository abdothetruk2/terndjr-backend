import React from 'react';
import ReactDOM from 'react-dom/client';
import $ from 'jquery';
import App from './App.jsx'
import "./index.css" // Tailwind + theme, loaded once for every page
import i18n, { i18nReady, applyDocumentLanguage } from './i18n';
import { saveLanguage } from './i18n/languages';
import { initCurrency } from './currency';

// Global jQuery: custom code from Admin > Appearance (src/settings/theme.js) may call $()
window.$ = $;
window.jQuery = $;

// Render once the visitor's language (and only that language) and currency are known. Both
// follow the store's choice in Admin > Currency & language (src/settings/cache.js: from the
// last visit at once, else loaded first). On the homepage, also once the outline from
// index.html shows its banner picture: replacing it earlier would only paint the same
// picture a second time, later.
Promise.allSettled([i18nReady, initCurrency(), window.__trendjrShellPainted]).finally(() => {
  const language = i18n.resolvedLanguage || i18n.language;
  applyDocumentLanguage(language);

  // A ?lang= link has done its job: the language is kept as the visitor's choice (when the
  // store offers it), and the URL stays clean
  const url = new URL(window.location.href);
  if (url.searchParams.has('lang')) {
    if (url.searchParams.get('lang') === language) saveLanguage(language);
    url.searchParams.delete('lang');
    window.history.replaceState(window.history.state, '', `${url.pathname}${url.search}${url.hash}`);
  }

  // As a transition, React renders the first page in small steps (the browser can still
  // answer taps meanwhile) and replaces the homepage outline in one go when it is done
  const root = ReactDOM.createRoot(document.getElementById('root'));
  React.startTransition(() => {
    root.render(
      <React.StrictMode>
        <App />
      </React.StrictMode>
    );
  });
});
