// Order webhook: POSTs { event, order } to the configured URL for every new order.
const crypto = require("crypto");

module.exports = {
  register(api) {
    api.on("order:created", async ({ order }) => {
      const { url, secret, includeCustomer } = api.getConfig();
      if (!/^https?:\/\//i.test(url || "")) return; // not configured yet

      const payload = { event: "order:created", sentAt: new Date().toISOString(), order: { ...order } };
      if (!includeCustomer) {
        delete payload.order.shippingAddress;
        delete payload.order.user;
      }
      const body = JSON.stringify(payload);
      const headers = { "Content-Type": "application/json", "User-Agent": "TrendJr-Webhook/1.0" };
      if (secret) headers["X-TrendJr-Signature"] = `sha256=${crypto.createHmac("sha256", secret).update(body).digest("hex")}`;

      const res = await fetch(url, { method: "POST", headers, body, signal: AbortSignal.timeout(10000) });
      api.log(`order ${order.id || order._id} -> ${res.status}`);
    });

    // Admin-only test button: POST /api/admin/plugins/order-webhook/api/test
    api.adminRouter.post("/test", async (req, res) => {
      const { url } = api.getConfig();
      if (!/^https?:\/\//i.test(url || "")) return res.status(400).json({ message: "Set the webhook URL first" });
      try {
        const r = await fetch(url, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ event: "test", sentAt: new Date().toISOString() }),
          signal: AbortSignal.timeout(10000),
        });
        res.json({ ok: r.ok, status: r.status });
      } catch (err) {
        res.status(502).json({ message: `Could not reach the URL: ${err.message}` });
      }
    });
  },
};
