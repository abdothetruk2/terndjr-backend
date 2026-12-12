// Store texts edited in Admin > Appearance > Texts (settings.texts):
//   { en: { 'about.title': 'Our story', … }, ar: { … } }
// They replace the built-in texts of the "common" namespace (src/locales/<lang>/common.json).
// Applied twice: when a language file loads (i18n backend, ./index.js) and whenever the
// settings change (live preview, after saving), for the languages already loaded.
import i18n from 'i18next';

const NAMESPACE = 'common';
let current = {};
const originals = new Map(); // lang -> the built-in common.json (unchanged)

const isObject = (value) => value && typeof value === 'object' && !Array.isArray(value);

// 'about.values.trust.title' -> nested objects; returns a new tree
function withOverrides(base, flat) {
  const out = structuredClone(base);
  for (const [key, value] of Object.entries(flat || {})) {
    if (typeof value !== 'string' || !value) continue;
    const parts = key.split('.');
    let node = out;
    for (const part of parts.slice(0, -1)) {
      if (!isObject(node[part])) node[part] = {};
      node = node[part];
    }
    node[parts[parts.length - 1]] = value;
  }
  return out;
}

// Called by the i18n backend with a freshly loaded language file
export function applyTextOverrides(lang, namespace, resources) {
  if (namespace !== NAMESPACE || !isObject(resources)) return resources;
  originals.set(lang, resources);
  return withOverrides(resources, current[lang]);
}

export function getTextOverrides() {
  return current;
}

// The built-in text tree of a loaded language (for the dashboard editor)
export function getOriginalTexts(lang) {
  return originals.get(lang) || null;
}

export function setTextOverrides(texts) {
  const next = isObject(texts) ? texts : {};
  if (JSON.stringify(next) === JSON.stringify(current)) return;
  const previous = current;
  current = next;
  for (const [lang, base] of originals) {
    if (JSON.stringify(previous[lang] || {}) === JSON.stringify(next[lang] || {})) continue;
    if (!i18n.hasResourceBundle?.(lang, NAMESPACE)) continue;
    // deep=false + overwrite: every top-level group is replaced, so removed overrides go back
    // to the built-in text. Emits "added", which re-renders (react.bindI18nStore).
    i18n.addResourceBundle(lang, NAMESPACE, withOverrides(base, next[lang]), false, true);
  }
}

// Flat list of every text of a tree: [['about.title', 'About us'], …]
export function flattenTexts(tree, prefix = '') {
  const out = [];
  for (const [key, value] of Object.entries(tree || {})) {
    const path = prefix ? `${prefix}.${key}` : key;
    if (isObject(value)) out.push(...flattenTexts(value, path));
    else if (typeof value === 'string') out.push([path, value]);
  }
  return out;
}
