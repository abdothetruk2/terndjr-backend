const mongoose = require("mongoose");

// Key-value storage for plugins (api.store in utils/plugins.js): one document per
// plugin + key, any JSON value.
const pluginDataSchema = new mongoose.Schema(
  {
    plugin: { type: String, required: true },
    key: { type: String, required: true },
    value: { type: mongoose.Schema.Types.Mixed },
  },
  { timestamps: true, minimize: false }
);
pluginDataSchema.index({ plugin: 1, key: 1 }, { unique: true });

module.exports = mongoose.model("PluginData", pluginDataSchema);
