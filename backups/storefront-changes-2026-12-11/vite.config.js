import fs from 'node:fs';
import path from 'node:path';
import { defineConfig, loadEnv } from 'vite';
import react from '@vitejs/plugin-react';

import tailwindcss from '@tailwindcss/vite'

// Google AdSense site verification. With VITE_ADSENSE_CLIENT=ca-pub-… in .env:
//   - every page gets <meta name="google-adsense-account" content="ca-pub-…">
//     (choose "Meta tag" when AdSense asks how to verify the site),
//   - the site gets /ads.txt with Google's line, unless public/ads.txt exists (then that one
//     is served as it is; add the line from Admin > Sign-in & services yourself).
// The ad code itself is loaded by the store (src/utils/adsense.js) once AdSense is turned on in
// Admin > Sign-in & services, on store pages only.
function adsense(client) {
  const valid = /^ca-pub-\d{10,20}$/.test(client);
  if (client && !valid) console.warn(`VITE_ADSENSE_CLIENT "${client}" is not a publisher ID like ca-pub-1234567890123456: ignored`);
  const ownFile = () => fs.existsSync(path.resolve('public/ads.txt'));
  const line = valid ? `google.com, ${client.replace(/^ca-/, '')}, DIRECT, f08c47fec0942fa0\n` : '';
  return {  
    name: 'trendjr-adsense',
    transformIndexHtml() {
      return valid ? [{ tag: 'meta', attrs: { name: 'google-adsense-account', content: client }, injectTo: 'head' }] : [];
    },
    configureServer(server) {
      if (!valid) return;
      server.middlewares.use('/ads.txt', (req, res, next) => {
        if (ownFile()) return next();
        res.setHeader('Content-Type', 'text/plain; charset=utf-8');
        res.end(line);
      });
    },
    generateBundle() {
      if (valid && !ownFile()) this.emitFile({ type: 'asset', fileName: 'ads.txt', source: line });
    },
  };
}

// Google Search Console ownership verification. With VITE_GOOGLE_SITE_VERIFICATION
// set in .env (the code from Search Console > Settings > Ownership verification,
// "HTML tag" method), every page gets:
//   <meta name="google-site-verification" content="...">
function siteVerification(code) {
  return {
    name: 'trendjr-site-verification',
    transformIndexHtml() {
      return code ? [{ tag: 'meta', attrs: { name: 'google-site-verification', content: code }, injectTo: 'head' }] : [];
    },
  };
}

// Fills in the placeholders of index.html's first script: the API address (as in
// src/settings/cache.js) and, per language, the files with that language's store texts
// (src/locales/<lang>/common.json and server.json), so the page can start downloading them
// before the app's code has loaded.
function bootHints(apiUrl) {
  return {
    name: 'trendjr-boot-hints',
    transformIndexHtml: {
      order: 'post',
      handler(html, ctx) {
        const texts = {};
        for (const chunk of Object.values(ctx.bundle || {})) {
          const match = chunk.type === 'chunk' && /\/locales\/([a-z]{2})\/(common|server)\.json$/.exec(chunk.facadeModuleId || '');
          if (match) (texts[match[1]] ||= []).push(`/${chunk.fileName}`);
        }
        return html
          .replace('__TRENDJR_API_URL__', JSON.stringify(apiUrl))
          .replace('__TRENDJR_LOCALE_CHUNKS__', JSON.stringify(texts));
      },
    },
  };
}

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), 'VITE_');
  return {
    plugins: [
      react(),
      tailwindcss(),
      adsense(String(env.VITE_ADSENSE_CLIENT || '').trim()),
      siteVerification(String(env.VITE_GOOGLE_SITE_VERIFICATION || '').trim()),
      bootHints((env.VITE_API_URL || 'http://localhost:3000').replace(/\/+$/, '').replace(/\/api$/, '')),
    ],

    // Source maps for the built files: silences Lighthouse's "missing source map"
    // insight and allows debugging production in DevTools. Note the maps are public
    // (anyone can read the original source); set this to false to stop shipping them.
    build: { sourcemap: true },

    publicDir: 'public',
  };
});
