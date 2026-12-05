// Backend plugins. Two shapes, both picked up at start-up:
//   plugins/<name>.js                    one file: module.exports = { name, title, settings, register(api) }
//   plugins/<name>/index.js (+ plugin.json, optional: the manifest can also live in index.js)
// Files and folders starting with "_" or "." are skipped. Guide: PLUGINS.md.
// Create one with:  npm run plugin:new -- my-plugin
//
// register(api) is called once with:
//   api.name / api.settings        the plugin's name / its current settings (getter)
//   api.router / api.adminRouter   Express routers: /api/plugins/<name>, /api/admin/plugins/<name>/api (admins only)
//   api.on(event, fn)              store events after they happen (utils/events.js)
//   api.hook(name, fn)             BEFORE an action: change it or stop it with throw api.error(400, "…")
//   api.emit(event, payload)       fire your own event for other plugins ("my-plugin:something")
//   api.schedule(every, fn)        run fn every N minutes ("15m", "2h", "1d" or a number of minutes)
//   api.store                      persistent key-value storage: get(key, fallback), set, delete, list()
//   api.model(name, fields)        your own MongoDB collection (Mongoose model), e.g. api.model("Visit", { path: String })
//   api.models                     the store's models: Product, Category, Order, User, Setting
//   api.cache                      { get, set, bump } (Redis or memory)
//   api.error(status, message)     an error whose message the customer / admin sees
//   api.getConfig(), api.isEnabled(), api.log(...)
//   api.setConfig(patch)           save some of the plugin's own settings (as if edited in the dashboard)
//   api.auth                       middleware: requireUser, requireAdmin, optionalUser (req.user)
//   api.siteSettings               get() the store settings · update({ section: values }) (validated)
//   api.plugins                    other plugins: list(), isEnabled(name), getConfig(name)
//   api.runHooks(name, payload)    run your own hook ("my-plugin:beforeX") so other plugins can change it
//   api.media.save(buffer, { ext, kind: "image"|"video" }) -> { path: "uploads/…", size, … } (photos optimized)
//   api.publicUser(user)           a user without sensitive fields (for your responses)
// A turned-off plugin's routes answer 404, and its listeners, hooks and jobs don't run.
const fs = require("fs");
const path = require("path");
const express = require("express");
const mongoose = require("mongoose");
const events = require("./events");
const cache = require("./cache");
const baseHttpError = require("./httpError");

const PLUGIN_DIR = path.join(__dirname, "..", "plugins");
const NAME_PATTERN = /^[a-z0-9][a-z0-9-]{0,48}$/;
const FIELD_TYPES = ["text", "textarea", "url", "color", "number", "boolean", "select", "image", "localized", "list", "date", "email"];

const registry = new Map(); // name -> { manifest, router, adminRouter, error }
let state = {}; // Setting.plugins: { [name]: { enabled, config } }

function cleanManifest(raw, folder) {
  const name = typeof raw.name === "string" ? raw.name : folder;
  if (!NAME_PATTERN.test(name)) throw new Error(`invalid plugin name "${name}" (lowercase letters, digits, hyphens)`);
  const settings = Array.isArray(raw.settings) ? raw.settings : [];
  return {
    name,
    title: String(raw.title || name),
    version: String(raw.version || "1.0.0"),
    description: String(raw.description || ""),
    author: String(raw.author || ""),
    enabledByDefault: raw.enabledByDefault === true,
    adminWhenOff: raw.adminWhenOff === true, // its admin routes also answer while it is off
    settings: settings
      .filter((field) => field && typeof field.key === "string" && /^[a-zA-Z][\w]{0,39}$/.test(field.key))
      .map((field) => ({
        key: field.key,
        label: String(field.label || field.key),
        type: FIELD_TYPES.includes(field.type) ? field.type : "text",
        default: field.default ?? (field.type === "boolean" ? false : ""),
        help: field.help ? String(field.help) : "",
        options: Array.isArray(field.options) ? field.options.map(String) : undefined,
        group: field.group ? String(field.group) : "",
        multiline: field.multiline === true, // "localized": a text box instead of one line
        secret: field.secret === true, // never sent to the storefront, masked in the dashboard
      })),
  };
}

function isEnabled(name) {
  const entry = registry.get(name);
  const saved = state[name];
  if (saved && typeof saved.enabled === "boolean") return saved.enabled;
  return entry ? entry.manifest.enabledByDefault : false;
}

function getConfig(name) {
  const entry = registry.get(name);
  const saved = state[name]?.config || {};
  const out = {};
  for (const field of entry?.manifest.settings || []) out[field.key] = saved[field.key] ?? field.default;
  // Keys a frontend-only plugin stored (no backend manifest)
  for (const [key, value] of Object.entries(saved)) if (!(key in out)) out[key] = value;
  return out;
}

// Called at start-up and after the dashboard saves plugin settings
function setState(next) {
  state = next && typeof next === "object" ? next : {};
}

const DURATIONS = { m: 1, h: 60, d: 1440 };
function minutesOf(every) {
  if (typeof every === "number" && every > 0) return every;
  const m = /^(\d+)\s*([mhd])$/i.exec(String(every || "").trim());
  if (!m) throw new Error(`schedule: use a number of minutes or "15m", "2h", "1d" (got "${every}")`);
  return Number(m[1]) * DURATIONS[m[2].toLowerCase()];
}

function makeApi(name, router, adminRouter) {
  const PluginData = require("../modules/pluginData");
  const models = new Map();
  const timers = [];
  const api = {
    name,
    router,
    adminRouter,
    get settings() { return getConfig(name); },
    on: (event, handler) => events.on(event, handler, name),
    hook: (hookName, handler) => events.hook(hookName, handler, name),
    emit: (event, payload) => events.emit(event, payload),
    getConfig: () => getConfig(name),
    isEnabled: () => isEnabled(name),
    async setConfig(patch) {
      const { savePluginState } = require("../controllers/settingsController");
      return (await savePluginState(name, { config: patch })).config;
    },
    auth: (() => {
      const { protect, admin, optionalUser } = require("../middleware/auth");
      return { requireUser: protect, requireAdmin: [protect, admin], optionalUser };
    })(),
    siteSettings: {
      get: () => require("../controllers/settingsController").readSettings(),
      update: async (patch) => (await require("../controllers/settingsController").saveSettings(patch)).settings,
    },
    plugins: {
      list: () => list().map(({ name: n, title, enabled }) => ({ name: n, title, enabled })),
      isEnabled: (other) => isEnabled(other),
      getConfig: (other) => {
        // other plugins' secrets stay hidden
        const secrets = new Set((manifestOf(other)?.settings || []).filter((f) => f.secret).map((f) => f.key));
        return Object.fromEntries(Object.entries(getConfig(other)).filter(([key]) => !secrets.has(key)));
      },
    },
    runHooks: (hookName, payload) => events.runHooks(hookName, payload),
    media: {
      save: (buffer, options) => require("./mediaStorage").saveMedia(buffer, options),
    },
    publicUser: (user) => require("../controllers/authController").publicUser(user),
    error: (status, message) => Object.assign(baseHttpError(status, message), { expose: true }),
    log: (...args) => console.log(`[plugin ${name}]`, ...args),
    models: {
      Product: require("../modules/product"),
      Category: require("../modules/category"),
      Order: require("../modules/order"),
      User: require("../modules/user"),
      Setting: require("../modules/setting"),
      Coupon: require("../modules/coupon"),
      Subscriber: require("../modules/subscriber"),
    },
    // generation(): goes up with every saved change; put it in a key that must not outlive one
    cache: { get: cache.get, set: cache.set, bump: cache.bump, generation: cache.generation },
    store: {
      async get(key, fallback = null) {
        const doc = await PluginData.findOne({ plugin: name, key: String(key) }).lean();
        return doc ? doc.value : fallback;
      },
      async set(key, value) {
        await PluginData.updateOne({ plugin: name, key: String(key) }, { $set: { value } }, { upsert: true });
        return value;
      },
      async delete(key) {
        await PluginData.deleteOne({ plugin: name, key: String(key) });
      },
      async list() {
        const docs = await PluginData.find({ plugin: name }, { key: 1, value: 1, updatedAt: 1 }).lean();
        return docs.map(({ key, value, updatedAt }) => ({ key, value, updatedAt }));
      },
    },
    model(modelName, fields, options = {}) {
      if (!/^[A-Za-z][\w]{0,39}$/.test(modelName)) throw new Error(`Invalid model name "${modelName}"`);
      if (models.has(modelName)) return models.get(modelName);
      const full = `Plugin_${name.replace(/-/g, "_")}_${modelName}`;
      const schema = fields instanceof mongoose.Schema ? fields : new mongoose.Schema(fields, { timestamps: true, ...options });
      const model = mongoose.models[full] || mongoose.model(full, schema, `plugin_${name.replace(/-/g, "_")}_${modelName.toLowerCase()}`);
      models.set(modelName, model);
      return model;
    },
    schedule(every, task, { runOnStart = false } = {}) {
      const minutes = minutesOf(every);
      let running = false;
      const run = async () => {
        if (running || !isEnabled(name) || mongoose.connection.readyState !== 1) return;
        running = true;
        try {
          await task();
        } catch (err) {
          console.error(`[plugin ${name}] scheduled job failed:`, err?.message || err);
        } finally {
          running = false;
        }
      };
      const timer = setInterval(run, minutes * 60 * 1000);
      timer.unref();
      timers.push(timer);
      if (runOnStart) setTimeout(run, 5000).unref();
      return () => clearInterval(timer);
    },
  };
  return api;
}

function readManifest(file, mod, fallbackName) {
  const jsonPath = path.join(path.dirname(file), "plugin.json");
  if (path.basename(file) === "index.js" && fs.existsSync(jsonPath)) {
    return cleanManifest(JSON.parse(fs.readFileSync(jsonPath, "utf8")), fallbackName);
  }
  // The manifest fields can sit next to register() in the module itself
  return cleanManifest(typeof mod === "object" && mod ? mod : {}, fallbackName);
}

function load(app) {
  events.setActiveCheck((owner) => owner === "core" || isEnabled(owner));
  if (!fs.existsSync(PLUGIN_DIR)) return;

  for (const entry of fs.readdirSync(PLUGIN_DIR, { withFileTypes: true })) {
    if (entry.name.startsWith(".") || entry.name.startsWith("_")) continue;
    let file;
    let fallbackName;
    if (entry.isDirectory()) {
      file = path.join(PLUGIN_DIR, entry.name, "index.js");
      fallbackName = entry.name;
      if (!fs.existsSync(file)) continue;
    } else if (entry.isFile() && entry.name.endsWith(".js")) {
      file = path.join(PLUGIN_DIR, entry.name);
      fallbackName = entry.name.slice(0, -3);
    } else continue;

    let manifest = { name: fallbackName, title: fallbackName, version: "", description: "", settings: [] };
    const router = express.Router();
    const adminRouter = express.Router();
    try {
      const mod = require(file);
      manifest = readManifest(file, mod, fallbackName);
      if (registry.has(manifest.name)) throw new Error(`a plugin named "${manifest.name}" is already loaded`);
      registry.set(manifest.name, { manifest, router, adminRouter, error: null });
      const register = typeof mod === "function" ? mod : mod.register;
      if (typeof register !== "function") throw new Error("the plugin must export register(api)");
      register(makeApi(manifest.name, router, adminRouter));
      console.log(`Plugin loaded: ${manifest.name}`);
    } catch (err) {
      console.error(`Plugin "${fallbackName}" failed to load:`, err.message);
      const existing = registry.get(manifest.name);
      if (existing) existing.error = err.message;
      else registry.set(manifest.name, { manifest, router, adminRouter, error: err.message });
    }
  }
}

// Express handlers that forward /api/plugins/<name>/... to the plugin's router
function publicHandler(req, res, next) {
  const entry = registry.get(req.params.plugin);
  if (!entry || entry.error || !isEnabled(req.params.plugin)) return next(); // -> 404
  entry.router(req, res, next);
}
// Admin routes follow the plugin's switch too, unless its manifest says "adminWhenOff": true
// (a plugin whose dashboard page previews it and shows its numbers before it is turned on)
function adminHandler(req, res, next) {
  const entry = registry.get(req.params.plugin);
  if (!entry || entry.error) return next();
  if (!isEnabled(req.params.plugin) && entry.manifest.adminWhenOff !== true) return next();
  entry.adminRouter(req, res, next);
}

// For the dashboard
function list() {
  return [...registry.values()].map(({ manifest, error }) => ({
    ...manifest,
    side: "backend",
    enabled: isEnabled(manifest.name),
    error,
  }));
}

const manifestOf = (name) => registry.get(name)?.manifest || null;

module.exports = { load, list, setState, isEnabled, getConfig, manifestOf, publicHandler, adminHandler, NAME_PATTERN, PLUGIN_DIR };
