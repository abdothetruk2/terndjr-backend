// Plugin key-value storage over HTTP, so React plugins (also ones with no Node.js half)
// can keep data without writing backend code. Same storage as api.store on the backend.
//
// Admins (dashboard pages of a plugin):
//   GET    /api/admin/plugins/:name/store           -> [{ key, value, updatedAt }]
//   GET    /api/admin/plugins/:name/store/:key      -> { key, value }
//   PUT    /api/admin/plugins/:name/store/:key      { value } -> { key, value }
//   DELETE /api/admin/plugins/:name/store/:key
// Everybody, while the plugin is on, only keys starting with "public.":
//   GET    /api/plugins/:name/_store/:key            -> { key, value }
const PluginData = require("../modules/pluginData");
const plugins = require("../utils/plugins");
const baseHttpError = require("../utils/httpError");

const httpError = (status, message) => Object.assign(baseHttpError(status, message), { expose: true });
const KEY_PATTERN = /^[A-Za-z0-9_][\w.:-]{0,119}$/;
const MAX_BYTES = 256 * 1024;

function params(req) {
  const name = String(req.params.name || req.params.plugin || "");
  if (!plugins.NAME_PATTERN.test(name)) throw httpError(400, "Invalid plugin name");
  const key = req.params.key === undefined ? undefined : String(req.params.key);
  if (key !== undefined && !KEY_PATTERN.test(key)) throw httpError(400, "Invalid key (letters, digits, . _ : -)");
  return { name, key };
}

async function listKeys(req, res) {
  const { name } = params(req);
  const docs = await PluginData.find({ plugin: name }, { key: 1, value: 1, updatedAt: 1 }).sort({ key: 1 }).limit(1000).lean();
  res.json(docs.map(({ key, value, updatedAt }) => ({ key, value, updatedAt })));
}

async function getKey(req, res) {
  const { name, key } = params(req);
  const doc = await PluginData.findOne({ plugin: name, key }).lean();
  if (!doc) throw httpError(404, "Not found");
  res.json({ key, value: doc.value, updatedAt: doc.updatedAt });
}

async function putKey(req, res) {
  const { name, key } = params(req);
  if (!req.body || !("value" in req.body)) throw httpError(400, "Send { value }");
  const { value } = req.body;
  if (Buffer.byteLength(JSON.stringify(value) ?? "null") > MAX_BYTES) throw httpError(413, "The value is too large (max 256 KB)");
  await PluginData.updateOne({ plugin: name, key }, { $set: { value } }, { upsert: true });
  res.json({ key, value });
}

async function deleteKey(req, res) {
  const { name, key } = params(req);
  await PluginData.deleteOne({ plugin: name, key });
  res.json({ key, deleted: true });
}

async function getPublicKey(req, res, next) {
  const { name, key } = params(req);
  if (!key.startsWith("public.") || !plugins.isEnabled(name)) return next(); // -> 404
  const doc = await PluginData.findOne({ plugin: name, key }).lean();
  if (!doc) throw httpError(404, "Not found");
  res.json({ key, value: doc.value });
}

module.exports = { listKeys, getKey, putKey, deleteKey, getPublicKey };
