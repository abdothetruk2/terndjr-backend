// Minimum order value — a single-file plugin (no folder, no plugin.json needed).
// Backend half: refuses orders below the minimum (before stock is reserved).
// Frontend half: src/plugins/min-order/index.jsx shows "add €X more" in the cart.
const { BASE_CURRENCY } = require("../config/currency");

module.exports = {
  name: "min-order",
  title: "Minimum order value",
  version: "1.0.0",
  description: "Customers can only order from a minimum amount (before shipping). The cart shows how much is missing.",
  author: "trend gr",
  enabledByDefault: false,
  settings: [
    { key: "minimum", label: `Minimum order (${BASE_CURRENCY}, before shipping)`, type: "number", default: 15 },
    { key: "message", label: "Message when it's not reached", type: "text", default: "The minimum order is {{minimum}}. Add {{missing}} more to check out." },
  ],

  register(api) {
    api.hook("order:beforeCreate", (order) => {
      const minimum = Number(api.settings.minimum) || 0;
      if (minimum > 0 && order.subtotal < minimum) {
        const missing = (minimum - order.subtotal).toFixed(2);
        const text = String(api.settings.message || "")
          .replace("{{minimum}}", `${BASE_CURRENCY} ${minimum.toFixed(2)}`)
          .replace("{{missing}}", `${BASE_CURRENCY} ${missing}`);
        throw api.error(400, text || `The minimum order is ${BASE_CURRENCY} ${minimum.toFixed(2)}.`);
      }
    });

    // Public: the storefront asks for the minimum (also available in /api/settings)
    api.router.get("/rules", (req, res) => res.json({ minimum: Number(api.settings.minimum) || 0 }));
  },
};
