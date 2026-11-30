# Trend Jr plugins

A plugin adds a feature without touching the store's own code. It can have a
**backend half** (Node.js, in `Trend-jr-back/plugins/`), a **frontend half**
(React, in `src/plugins/` of the frontend), or both. Two halves with the same
`name` are one plugin: one switch and one settings form in **Admin > Plugins**.

The same file lives in both folders (backend and frontend).

## Quick start

```bash
# backend (Trend-jr-back)
npm run plugin:new -- my-plugin            # plugins/my-plugin/ (plugin.json + index.js)
npm run plugin:new -- my-plugin --single   # plugins/my-plugin.js (everything in one file)

# frontend (trend-jr)
npm run plugin:new -- my-plugin            # src/plugins/my-plugin/index.jsx
```

1. Run one or both commands (same name for both halves).
2. The backend restarts by itself with `npm run dev`; the frontend dev server picks the
   React part up at once (for production run `npm run build`).
3. Turn it on in **Admin > Plugins** and fill in its settings.

Turning a plugin off takes effect at once: its storefront parts and pages disappear, its
API routes answer 404, and its listeners, hooks and scheduled jobs stop. No restart needed.

## Backend plugin (Node.js)

The smallest plugin is one file, `plugins/hello.js`:

```js
module.exports = {
  name: "hello",
  title: "Hello",
  settings: [{ key: "message", label: "Message", type: "text", default: "Hi!" }],
  register(api) {
    api.router.get("/", (req, res) => res.json({ message: api.settings.message }));
  },
};
// -> GET /api/plugins/hello
```

The same thing as a folder: `plugins/hello/index.js` with `register(api)`, and the
manifest (`name`, `title`, `settings`, …) in `plugins/hello/plugin.json` or in `index.js`.
Files and folders starting with `_` or `.` are skipped (`_template` is an example).

### Manifest

| Field | Meaning |
| --- | --- |
| `name` | lowercase letters, digits, hyphens; the same name joins the backend and frontend halves |
| `title`, `description`, `version`, `author` | shown in Admin > Plugins |
| `enabledByDefault` | `true` = on until an admin turns it off |
| `settings` | `[{ key, label, type, default, help, options, secret }]` — a form in Admin > Plugins |

Setting types: `text`, `textarea`, `url`, `color`, `number`, `boolean`, `select` (with `options`).
`"secret": true` keeps a value out of the public `/api/settings` answer and masks it in
the dashboard (API keys, webhook secrets).

### The `api` object

| `api.` | What it is |
| --- | --- |
| `name` | the plugin's name |
| `settings` | its current settings (defaults filled in); always up to date |
| `router` | Express router, public: `/api/plugins/<name>/…` |
| `adminRouter` | Express router, admins only (login + role checked): `/api/admin/plugins/<name>/api/…` |
| `on(event, fn)` | run after something happened (table below); never blocks the request |
| `hook(name, fn)` | run **before** something happens: change it, or stop it with `throw api.error(…)` |
| `emit(event, payload)` | fire your own event, e.g. `"my-plugin:done"`, for other plugins |
| `schedule(every, fn, { runOnStart })` | run `fn` every `"15m"`, `"2h"`, `"1d"` or N minutes |
| `store` | saved key-value data: `await get(key, fallback)`, `set(key, value)`, `delete(key)`, `list()` |
| `model(name, fields)` | your own MongoDB collection: `const Visit = api.model("Visit", { path: String })` |
| `models` | the store's Mongoose models: `Product`, `Category`, `Order`, `User`, `Setting` |
| `cache` | `get(key)`, `set(key, value, ttlSeconds)`, `bump()` — Redis or memory |
| `error(status, message)` | an error whose message reaches the customer / admin |
| `log(...)` | `console.log` with the plugin's name |
| `getConfig()`, `isEnabled()` | the same as `settings`, and whether it is on |

### Events (`api.on`) — after the fact

| Event | Payload |
| --- | --- |
| `order:created` | `{ order }` |
| `product:created` / `product:updated` | `{ product, source }` (`admin`, `import`, `media`) |
| `product:deleted` | `{ product }` |
| `products:bulk` | `{ action, ids, value }` — a bulk action in Admin > Products |
| `settings:updated` | `{ settings }` or `{ plugin }` |
| `import:finished` | `{ created, updated, deleted, failed }` |

Listeners run after the response is sent. An error in a listener is only logged.

### Hooks (`api.hook`) — before the fact

| Hook | Payload | Use it to |
| --- | --- | --- |
| `order:beforeCreate` | `{ user, items, subtotal, shippingFee, discount, total, shippingAddress, couponCode, notes }` | refuse an order: `throw api.error(400, "…")` — the customer sees the message |
| `product:beforeSave` | `{ data, existing, source }` | change `data` (the fields being saved: add a SKU, round prices…) or refuse with an error |

Hooks run one after another, before stock is reserved / before the product is written.
An error with a status below 500 stops the action; other errors are logged and skipped.

### A complete example

```js
// plugins/big-orders.js
module.exports = {
  name: "big-orders",
  title: "Big orders by phone",
  settings: [
    { key: "max", label: "Largest online order (USD)", type: "number", default: 500 },
    { key: "slackUrl", label: "Slack webhook", type: "url", secret: true },
  ],
  register(api) {
    const Refused = api.model("Refused", { email: String, total: Number });

    api.hook("order:beforeCreate", async (order) => {
      if (order.total > Number(api.settings.max)) {
        await Refused.create({ email: order.user.email, total: order.total });
        throw api.error(400, "Please call us for orders this large.");
      }
    });

    api.on("order:created", async ({ order }) => {
      await api.store.set("lastOrder", String(order._id));
      if (api.settings.slackUrl) {
        await fetch(api.settings.slackUrl, { method: "POST", body: JSON.stringify({ text: `New order ${order.totalPrice}` }) });
      }
    });

    api.schedule("1d", async () => {
      const count = await Refused.countDocuments();
      await api.store.set("refusedSoFar", count);
    });

    api.adminRouter.get("/refused", async (req, res) => res.json(await Refused.find().sort({ createdAt: -1 }).limit(50)));
  },
};
```

A plugin that throws while loading is listed in the dashboard with its error and stays
off; the rest of the store keeps working.

## Frontend plugin (React)

```jsx
// src/plugins/my-plugin/index.jsx
import React from "react";
import { definePlugin, usePluginApi, usePluginData, useCart, formatPrice } from "../sdk";

function FreeShippingHint({ config, subtotal }) {           // a slot component
  const missing = Number(config.threshold) - subtotal;
  return missing > 0 ? <p>Add {formatPrice(missing)} for free shipping</p> : null;
}

function LookbookPage() {                                    // a whole store page
  const pluginApi = usePluginApi("my-plugin");
  const { data, loading } = usePluginData(() => pluginApi.get("/looks"));
  return <main className="container-page py-8">{loading ? "…" : data.length} looks</main>;
}

function AdminPage({ config }) {                             // its own dashboard page
  return <div className="card p-6">Settings: {config.threshold}</div>;
}

export default definePlugin({
  name: "my-plugin",
  title: "My plugin",
  settings: [{ key: "threshold", label: "Free shipping from", type: "number", default: 49 }],
  slots: { "cart.summary": FreeShippingHint },
  routes: [{ path: "/lookbook", element: LookbookPage }],
  adminPage: AdminPage,
  adminMenu: { label: "Lookbook" },                          // link in the admin sidebar
});
```

Each slot or page component receives `{ config, ...props of the slot }`. A component that
crashes is hidden instead of breaking the page.

### Slots

| Slot | Where | Extra props |
| --- | --- | --- |
| `store.top` | above the store header (every page) | |
| `header.actions` | header, next to the wishlist and cart buttons | |
| `store.bottom` | above the footer (every page) | |
| `footer.bottom` | footer, in the bottom line | |
| `store.overlay` | floating over the store (chat buttons…) | |
| `home.afterHero` | homepage, under the banner | |
| `product.afterBuy` | product page, under the buy buttons | `product` |
| `cart.summary` | cart page, in the order summary | `items`, `subtotal` (USD) |
| `admin.dashboard` | admin dashboard, at the top | |

To add a slot: put `<PluginSlot name="my.slot" />` (from `src/plugins`) where it should
render and list it in `SLOTS` in `src/plugins/index.jsx`.

### `src/plugins/sdk.js`

| Export | What it is |
| --- | --- |
| `definePlugin(def)` | checks the definition (warnings in the console) and fills in defaults |
| `usePluginApi(name)` | `get/post/put/patch/del(path, …)` → `/api/plugins/<name>`; `.admin.get(…)` → admin routes; returns the response body |
| `usePluginData(load, deps)` | `{ data, loading, error, reload }` for one async call |
| `usePluginConfig(name)`, `usePluginEnabled(name)` | another plugin's settings / state |
| `useCart`, `useAuth`, `useWishlist`, `useToast`, `useSiteSettings`, `useStoreInfo`, `useLanguage` | the store's own hooks |
| `api`, `getErrorMessage`, `formatPrice`, `formatMoney`, `getText`, `getImageUrl`, `getProductView`, `productPath` | helpers |

## Included plugins

| Plugin | Halves | What it shows |
| --- | --- | --- |
| `announcement-bar` | React | a colored message strip above the header (slot + settings) |
| `chat-button` | React | a floating WhatsApp / chat button (slot + select setting) |
| `order-webhook` | Node.js | POSTs every new order to a URL, HMAC-signed (event + secret setting + admin route) |
| `min-order` | Node.js (single file) + React | refuses orders below a minimum (hook) and says how much is missing in the cart (slot) |
| `store-stats` | Node.js + React | developer example: cached public route, admin routes, `api.store`, `api.schedule`, `api.model`, dashboard card, own admin page with sidebar link |
