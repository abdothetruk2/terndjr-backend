// Developer example. Everything a plugin can do, in one small file:
//   GET /api/plugins/store-stats/summary              public route, cached for 60 s
//   GET /api/admin/plugins/store-stats/api/low-stock  admin route (settings: lowStock)
//   GET /api/admin/plugins/store-stats/api/history    admin route reading api.store
//   api.schedule: a snapshot of the catalog every hour, kept with api.store (last 48)
//   api.model:    its own collection of "order:created" events
//   api.on:       listens to "order:created"
module.exports = {
  register(api) {
    const { Product } = api.models;
    const OrderLog = api.model("OrderLog", { orderId: String, total: Number, items: Number });

    async function snapshot() {
      const [products, featured, outOfStock] = await Promise.all([
        Product.countDocuments({ is_active: { $ne: false } }),
        Product.countDocuments({ is_active: { $ne: false }, featured: true }),
        Product.countDocuments({ track_inventory: true, stock: { $lte: 0 } }),
      ]);
      return { products, featured, outOfStock, at: new Date().toISOString() };
    }

    api.router.get("/summary", async (req, res) => {
      const cached = await api.cache.get("store-stats:summary");
      if (cached) return res.json({ ...cached, cached: true });
      const summary = await snapshot();
      await api.cache.set("store-stats:summary", summary, 60);
      res.json(summary);
    });

    api.adminRouter.get("/low-stock", async (req, res) => {
      const limit = Number(api.settings.lowStock) || 3;
      const items = await Product.find({ track_inventory: { $ne: false }, stock: { $gt: 0, $lte: limit } }, { id: 1, name: 1, stock: 1 })
        .sort({ stock: 1 }).limit(50).lean();
      res.json({ limit, items });
    });

    api.adminRouter.get("/history", async (req, res) => {
      const [history, orders] = await Promise.all([
        api.store.get("history", []),
        OrderLog.find().sort({ createdAt: -1 }).limit(10).lean(),
      ]);
      res.json({ history, orders });
    });

    api.adminRouter.post("/snapshot", async (req, res) => {
      const history = [...(await api.store.get("history", [])), await snapshot()].slice(-48);
      await api.store.set("history", history);
      res.json({ history });
    });

    api.schedule("1h", async () => {
      const history = [...(await api.store.get("history", [])), await snapshot()].slice(-48);
      await api.store.set("history", history);
    }, { runOnStart: true });

    api.on("order:created", async ({ order }) => {
      await OrderLog.create({ orderId: String(order._id), total: order.totalPrice, items: (order.items || []).length });
      const limit = Number(api.settings.lowStock) || 3;
      const ids = (order.items || []).map((item) => item.productId).filter((id) => id !== undefined);
      if (!ids.length) return;
      const low = await Product.find({ id: { $in: ids }, stock: { $gt: 0, $lte: limit } }, { id: 1, stock: 1 }).lean();
      for (const p of low) api.log(`low stock: product ${p.id} has ${p.stock} left`);
    });
  },
};
