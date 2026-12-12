import { DEFAULT_SETTINGS } from './schema';

export { DEFAULT_SETTINGS };

// Applies the store's appearance settings (Admin > Appearance) to the page at runtime:
// colors (Tailwind v4 reads them from CSS variables), fonts, text size, roundness,
// favicon and the admin's custom code.

// Fonts offered in the dashboard (any Google Fonts name can also be typed in; they load
// from Bunny Fonts, which serves the same fonts without logging visitors)
export const FONT_CHOICES = [
  'Plus Jakarta Sans', 'Inter', 'Poppins', 'Montserrat', 'Roboto', 'Open Sans', 'Lato', 'Nunito',
  'DM Sans', 'Manrope', 'Outfit', 'Work Sans', 'Rubik', 'Raleway', 'Playfair Display', 'Merriweather',
  'Lora', 'Cairo', 'Tajawal', 'Almarai', 'IBM Plex Sans Arabic', 'Noto Kufi Arabic', 'System',
];

export function mergeSettings(saved) {
  const out = {};
  for (const [section, defaults] of Object.entries(DEFAULT_SETTINGS)) {
    const value = saved?.[section];
    out[section] = { ...structuredClone(defaults), ...(value && typeof value === 'object' && !Array.isArray(value) ? value : {}) };
  }
  out.banner.slides = Array.isArray(saved?.banner?.slides) ? saved.banner.slides : [];
  return out;
}

// ---------- colors ----------

function hexToRgb(hex) {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex || '');
  if (!m) return null;
  const n = parseInt(m[1], 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}
const mix = (rgb, target, amount) => rgb.map((c, i) => Math.round(c + (target[i] - c) * amount));
const css = (rgb) => `rgb(${rgb[0]} ${rgb[1]} ${rgb[2]})`;
const WHITE = [255, 255, 255];
const BLACK = [0, 0, 0];

// One brand color -> the 50…950 shades the components use
export function palette(hex) {
  const base = hexToRgb(hex);
  if (!base) return null;
  return {
    50: css(mix(base, WHITE, 0.95)),
    100: css(mix(base, WHITE, 0.9)),
    200: css(mix(base, WHITE, 0.78)),
    300: css(mix(base, WHITE, 0.6)),
    400: css(mix(base, WHITE, 0.32)),
    500: css(base),
    600: css(mix(base, BLACK, 0.1)),
    700: css(mix(base, BLACK, 0.22)),
    800: css(mix(base, BLACK, 0.34)),
    900: css(mix(base, BLACK, 0.46)),
    950: css(mix(base, BLACK, 0.6)),
  };
}

// Readable text color on top of a background color
export function contrastText(hex) {
  const rgb = hexToRgb(hex);
  if (!rgb) return '#ffffff';
  const [r, g, b] = rgb.map((c) => {
    const s = c / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b > 0.45 ? '#111a2e' : '#ffffff';
}

// Unlayered rules: they win over Tailwind's layered component classes
const BUTTONS = { pill: '9999px', square: '0.25rem' };
const CONTAINERS = { narrow: '72rem', wide: '96rem', full: '100%' };
const SHADOWS = {
  none: 'none',
  soft: '0 2px 10px rgb(17 26 46 / 5%)',
  strong: '0 10px 32px rgb(17 26 46 / 16%)',
};

const RADIUS = {
  sharp: { sm: '0.125rem', md: '0.1875rem', lg: '0.25rem', xl: '0.375rem', '2xl': '0.5rem', '3xl': '0.625rem' },
  round: { sm: '0.375rem', md: '0.5rem', lg: '0.75rem', xl: '1rem', '2xl': '1.5rem', '3xl': '2rem' },
};

const fontStack = (name) => (name && name !== 'System' ? `"${name}", ui-sans-serif, system-ui, sans-serif` : 'ui-sans-serif, system-ui, sans-serif');

function ensureFont(name) {
  if (!name || name === 'System' || !/^[A-Za-z0-9 ]{2,40}$/.test(name)) return;
  const id = `trendjr-font-${name.replace(/\s+/g, '-').toLowerCase()}`;
  if (document.getElementById(id)) return;
  const link = document.createElement('link');
  link.id = id;
  link.rel = 'stylesheet';
  link.href = `https://fonts.bunny.net/css2?family=${encodeURIComponent(name).replace(/%20/g, '+')}:wght@400;500;600;700;800&display=swap`;
  document.head.appendChild(link);
}

function styleTag(id) {
  let el = document.getElementById(id);
  if (!el) {
    el = document.createElement('style');
    el.id = id;
    document.head.appendChild(el);
  }
  return el;
}

export function applyTheme(theme) {
  const t = { ...DEFAULT_SETTINGS.theme, ...(theme || {}) };
  const d = DEFAULT_SETTINGS.theme;
  const vars = [];
  // The default purple keeps its hand-tuned shades from index.css
  if (t.primary.toLowerCase() !== d.primary) {
    const p = palette(t.primary);
    if (p) for (const [shade, value] of Object.entries(p)) if (shade !== '950') vars.push(`--color-primary-${shade}: ${value};`);
  }
  if (t.secondary.toLowerCase() !== d.secondary) {
    const s = palette(t.secondary);
    if (s) vars.push(`--color-secondary: ${s[500]};`, `--color-secondary-800: ${s[400]};`, `--color-secondary-900: ${s[500]};`, `--color-secondary-950: ${s[700]};`);
  }
  if (hexToRgb(t.accent)) vars.push(`--color-accent: ${t.accent};`);
  if (hexToRgb(t.background)) vars.push(`--color-surface: ${t.background};`);
  if (hexToRgb(t.saleColor)) vars.push(`--color-sale: ${t.saleColor};`);
  if (hexToRgb(t.headerBg)) vars.push(`--header-bg: ${t.headerBg};`, `--header-text: ${contrastText(t.headerBg)};`);
  if (hexToRgb(t.footerBg)) vars.push(`--footer-bg: ${t.footerBg};`);
  for (const [size, value] of Object.entries(RADIUS[t.roundness] || {})) vars.push(`--radius-${size}: ${value};`);
  if (SHADOWS[t.shadow]) vars.push(`--shadow-card: ${SHADOWS[t.shadow]};`, `--shadow-soft: ${SHADOWS[t.shadow]};`);

  ensureFont(t.font);
  if (t.headingFont) ensureFont(t.headingFont);
  // Browser chrome color follows the brand color (static #4e0d6c in index.html until this runs)
  if (hexToRgb(t.primary)) {
    let el = document.querySelector('meta[name="theme-color"]');
    if (!el) { el = document.createElement('meta'); el.setAttribute('name', 'theme-color'); document.head.appendChild(el); }
    el.setAttribute('content', t.primary);
  }
  const scale = Math.min(130, Math.max(80, Number(t.fontScale) || 100));

  styleTag('trendjr-theme').textContent = [
    `:root { ${vars.join(' ')} }`,
    `html { font-size: ${scale}%; }`,
    `body { font-family: ${fontStack(t.font)}; }`,
    t.headingFont ? `h1, h2, h3, .font-heading { font-family: ${fontStack(t.headingFont)}; }` : '',
    // Arabic keeps a font with Arabic letters first
    `html[lang="ar"] body { font-family: "Noto Kufi Arabic", ${fontStack(t.font)}; }`,
    hexToRgb(t.textColor) && t.textColor.toLowerCase() !== d.textColor ? `body { color: ${t.textColor}; }` : '',
    BUTTONS[t.buttonShape] ? `.btn, .btn-primary, .btn-secondary, .btn-light, .btn-outline, .btn-ghost { border-radius: ${BUTTONS[t.buttonShape]}; }` : '',
    CONTAINERS[t.containerWidth] ? `.container-page { max-width: ${CONTAINERS[t.containerWidth]}; }` : '',
    t.reduceMotion ? '*, *::before, *::after { animation-duration: 0.01ms !important; animation-iteration-count: 1 !important; transition-duration: 0.01ms !important; scroll-behavior: auto !important; }' : '',
  ].filter(Boolean).join('\n');
}

export function applyFavicon(path, resolve) {
  const link = document.querySelector('link[rel="icon"]');
  if (!link) return;
  if (!link.dataset.original) link.dataset.original = link.getAttribute('href') || '';
  link.setAttribute('href', path ? resolve(path) : link.dataset.original);
  if (path) link.removeAttribute('type');
}

// Custom CSS always; custom <head>/<body> HTML (scripts run) only on the real store,
// not in the dashboard's live preview.
export function applyCustomCode(code, { allowScripts = true } = {}) {
  const c = code || {};
  const on = c.enabled !== false;
  styleTag('trendjr-custom-css').textContent = on ? c.css || '' : '';

  document.querySelectorAll('[data-trendjr-custom]').forEach((node) => node.remove());
  if (!on || !allowScripts) return;
  const insert = (html, parent, where) => {
    if (!html || !html.trim()) return;
    // createContextualFragment (unlike innerHTML) runs <script> tags
    const fragment = document.createRange().createContextualFragment(html);
    for (const node of [...fragment.childNodes]) {
      if (node.nodeType !== Node.ELEMENT_NODE) continue; // loose text between tags is dropped
      node.setAttribute('data-trendjr-custom', where);
      parent.appendChild(node);
    }
  };
  try {
    insert(c.head, document.head, 'head');
    insert(c.body, document.body, 'body');
  } catch (err) {
    console.error('Custom code could not be added:', err);
  }
}
