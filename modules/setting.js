const mongoose = require("mongoose");
const { SCHEMA } = require("../config/settingsSchema");

// Store-wide settings edited in the dashboard (Appearance, Plugins). One document
// per `key`; the store uses key "site". Values are validated in
// controllers/settingsController.js against config/settingsSchema.js, so each
// section is stored as a flexible object.
const sections = Object.fromEntries(
  [...Object.keys(SCHEMA), "banner", "customCode", "texts"].map((name) => [name, { type: mongoose.Schema.Types.Mixed, default: {} }])
);

const settingSchema = new mongoose.Schema(
  {
    key: { type: String, required: true, unique: true },
    ...sections,
    // { [pluginName]: { enabled: Boolean, config: { ... } } }
    plugins: { type: mongoose.Schema.Types.Mixed, default: {} },
  },
  { timestamps: true, minimize: false }
);

module.exports = mongoose.model("Setting", settingSchema);
