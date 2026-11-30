// Template backend plugin. See PLUGINS.md for the full API.
module.exports = {
  register(api) {
    // Public route: GET /api/plugins/my-plugin/hello
    api.router.get("/hello", (req, res) => res.json({ message: api.settings.message }));

    // Admin route: GET /api/admin/plugins/my-plugin/api/info
    api.adminRouter.get("/info", async (req, res) => res.json({ name: api.name, visits: await api.store.get("visits", 0) }));

    // After something happened
    api.on("product:created", ({ product }) => api.log("new product", product.id));

    // Before something happens: change it, or stop it with an error
    // api.hook("order:beforeCreate", (order) => { if (order.total > 5000) throw api.error(400, "Please call us for large orders"); });

    // Every hour
    // api.schedule("1h", async () => api.store.set("lastRun", new Date().toISOString()));
  },
};
