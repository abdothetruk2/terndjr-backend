# trend gr plugins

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
| `settings` | `[{ key, label, type, default, help, options, secret, group, multiline }]` — a form in Admin > Plugins |

Setting types: `text`, `textarea`, `url`, `email`, `date`, `color`, `number`, `boolean`,
`select` (with `options`), `image` (upload / media picker, saved as a path), `localized`
(one text per store language, `{ en, ar, … }`, with a "Translate into all languages" button
in the form; `multiline: true` for a text box; read it with
`text(config.key)` from `useLanguage()`), `list` (one item per line, saved as a list of texts).
`group: "Texts"` puts a heading above the fields of that group.
`/admin/plugins?edit=<name>` opens a plugin's settings form directly (the announcement bar's
admin-only pencil in the store links there).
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
| `models` | the store's Mongoose models: `Product`, `Category`, `Order`, `User`, `Setting`, `Coupon`, `Subscriber` |
| `cache` | `get(key)`, `set(key, value, ttlSeconds)`, `bump()` — Redis or memory |
| `error(status, message)` | an error whose message reaches the customer / admin |
| `log(...)` | `console.log` with the plugin's name |
| `getConfig()`, `isEnabled()` | the same as `settings`, and whether it is on |
| `setConfig(patch)` | save some of its own settings (as if an admin edited them) → the new config |
| `auth` | Express middleware: `requireUser`, `requireAdmin`, `optionalUser` — then `req.user` is the signed-in user |
| `publicUser(user)` | a user without sensitive fields, for your responses |
| `siteSettings` | `await get()` the store settings (theme, texts, home sections…), `await update({ section: values })` — validated like the dashboard |
| `plugins` | other plugins: `list()`, `isEnabled(name)`, `getConfig(name)` (their secrets hidden) |
| `runHooks(name, payload)` | run a hook of your own (`"my-plugin:beforeX"`) so other plugins can change or stop it |
| `media.save(buffer, { ext, kind })` | store an image/video like a dashboard upload (photos optimized, in `uploads/`) → `{ path, size, type, width, height, … }` |

### Events (`api.on`) — after the fact

| Event | Payload |
| --- | --- |
| `order:created` | `{ order }` |
| `order:statusChanged` | `{ order, from, to, by }` — `by`: `admin` or `user` (a customer cancelled) |
| `order:paymentChanged` | `{ order, from, to }` |
| `user:registered` | `{ user, source }` — `source`: `password` or `google` |
| `user:login` | `{ user, method }` — `method`: `password` or `google` |
| `product:created` / `product:updated` | `{ product, source }` (`admin`, `import`, `media`) |
| `product:deleted` | `{ product }` |
| `products:bulk` | `{ action, ids, value }` — a bulk action in Admin > Products |
| `settings:updated` | `{ settings }` or `{ plugin }` |
| `import:finished` | `{ created, updated, deleted, failed }` |

Listeners run after the response is sent. An error in a listener is only logged.

### Hooks (`api.hook`) — before the fact

| Hook | Payload | Use it to |
| --- | --- | --- |
| `order:beforeCreate` | `{ user, items, subtotal, shippingFee, discount, total, shippingAddress, couponCode, notes }` (each item: `{ productId, name, sku, price, quantity, subtotal, isGift }`) | refuse an order: `throw api.error(400, "…")` — the customer sees the message |
| `product:beforeSave` | `{ data, existing, source }` | change `data` (the fields being saved: add a SKU, round prices…) or refuse with an error |
| `user:beforeRegister` | `{ data: { username, email, phone }, source, profile? }` | refuse a sign-up (blocked domains, invite-only…) or change `data`; `profile` is the Google profile for Google sign-ups |

Hooks run one after another, before stock is reserved / before the product is written.

Example: an endpoint only signed-in customers can use, and one only admins can use.

```js
api.router.get("/my-points", api.auth.requireUser, async (req, res) => {
  res.json({ points: await api.store.get(`points:${req.user._id}`, 0) });
});
api.router.post("/theme/dark", api.auth.requireAdmin, async (req, res) => {
  const { theme } = await api.siteSettings.get();
  res.json(await api.siteSettings.update({ theme: { ...theme, background: "#0f172a" } }));
});
```
An error with a status below 500 stops the action; other errors are logged and skipped.

### A complete example

```js
// plugins/big-orders.js
module.exports = {
  name: "big-orders",
  title: "Big orders by phone",
  settings: [
    { key: "max", label: "Largest online order (EUR)", type: "number", default: 500 },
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
  return missing > 0 ? <p>Add {formatPrice(missing)} for Free shipping on orders over over 49 €</p> : null;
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
  settings: [{ key: "threshold", label: "Free shipping on orders over over 49 € from", type: "number", default: 49 }],
  slots: { "cart.summary": FreeShippingHint },
  routes: [{ path: "/lookbook", element: LookbookPage }],
  adminPage: AdminPage,
  adminMenu: { label: "Lookbook" },                          // link in the admin sidebar
  homeSections: {                                            // homepage sections (see below)
    looks: { title: "Lookbook", element: LookbookTeaser },
  },
});
```

### Homepage sections

`homeSections` adds sections to the homepage. They appear in **Admin > Appearance >
Layout > Homepage sections** next to the built-in ones, so the admin can move them up and
down and hide them. A new section starts at the end; it disappears while its plugin is off.
Saved as `plugin:<plugin>:<key>` in `settings.home.sections`.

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
| `home.end` | homepage, after the last section | |
| `shop.top` | shop page, above the products | `category` (slug) |
| `category.top` | category page, above the products | `category` |
| `product.afterBuy` | product page, under the buy buttons | `product` |
| `product.bottom` | product page, under the description | `product` |
| `cart.summary` | cart page, in the order summary | `items`, `subtotal` (EUR) |
| `checkout.summary` | checkout, above "Place order" | `items`, `lines`, `quote` |
| `order.detail` | a customer's order page, at the bottom | `order` |
| `account.profile` | My account, under the forms | `user` |
| `login.after` / `register.after` | sign-in / sign-up page, under the form | |
| `footer.top` | footer, at the top | |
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
| `usePluginStore(name)` | saved data **without Node.js code**: `get(key, fallback)`, `set(key, value)`, `delete(key)`, `list()` (admins only), `getPublic(key)` (everybody, keys starting with `public.`, while the plugin is on). Same data as `api.store` on the backend |
| `usePublicPluginValue(name, key, fallback)` | `{ data, loading, error, reload }` for one `public.*` value |
| `useCategories`, `useApi`, `usePageMeta` | categories, a GET with loading state, page title / description |
| `Link`, `NavLink`, `useNavigate`, `useLocation`, `useParams`, `useSearchParams` | from react-router |
| `ProductCard`, `PriceTag`, `ProductGrid`, `SectionHeader`, `Modal`, `PluginSlot` | store components |
| `PageHeader`, `Panel`, `Field`, `Toggle`, `EmptyState`, `ErrorState`, `SearchBox`, `ImageField`, `uploadImage` | dashboard components, for `adminPage` |

Example: an admin page that saves a banner text, and a store slot that shows it.

```jsx
function Admin() {
  const store = usePluginStore("promo");
  const [text, setText] = React.useState("");
  return <Panel title="Promo"><input className="input" value={text} onChange={(e) => setText(e.target.value)} />
    <button className="btn-primary" onClick={() => store.set("public.text", text)}>Save</button></Panel>;
}
function Strip() {
  const { data } = usePublicPluginValue("promo", "public.text", "");
  return data ? <div className="container-page py-2">{data}</div> : null;
}
export default definePlugin({ name: "promo", slots: { "store.top": Strip }, adminPage: Admin, adminMenu: { label: "Promo" } });
```

HTTP routes behind it: `GET/PUT/DELETE /api/admin/plugins/<name>/store/<key>`,
`GET /api/admin/plugins/<name>/store`, `GET /api/plugins/<name>/_store/public.<key>`.

## Included plugins

| Plugin | Halves | What it shows |
| --- | --- | --- |
| `announcement-bar` | React | a colored message strip above the header (slot + settings) |
| `chat-button` | React | a floating WhatsApp / chat button (slot + select setting) |
| `order-webhook` | Node.js | POSTs every new order to a URL, HMAC-signed (event + secret setting + admin route) |
| `min-order` | Node.js (single file) + React | refuses orders below a minimum (hook) and says how much is missing in the cart (slot) |
| `store-stats` | Node.js + React | developer example: cached public route, admin routes, `api.store`, `api.schedule`, `api.model`, dashboard card, own admin page with sidebar link |
| `welcome-gift` | Node.js + React | a welcome popup with coupon tickets to collect, a countdown and a row of deals (`store.overlay` slot) |

`welcome-gift` (off by default): the backend answers `GET /api/plugins/welcome-gift/offer` with
the coupon codes listed in its settings that are active right now (never other codes, never the
coupon's internal description) and up to 6 deal products, cached for 60 s; outside the campaign's
`startsAt`/`endsAt` dates it answers an empty offer. It is set up on its own dashboard page,
Admin > Gift card (sidebar, Sales section, shown even while it is off: `adminWhenOff`), with the
rules: who (`audience`: everyone, new visitors, guests, signed-in customers), which pages, devices,
languages, when it opens (`trigger`: after N seconds, after scrolling N %, on leaving), how often
(`once`, `day`, `week`, `session`, `always`), the countdown, start/end dates and whether to stop
once every code is collected. It never shows on the cart, checkout, sign-in, account, orders or
legal pages, nor over another dialog. Defaults and checks are in `src/plugins/welcome-gift/rules.js`,
read by the popup and the dashboard page alike. Views, collected codes and clicks are counted per
day (`POST /api/plugins/welcome-gift/event`, limited per visitor); the page shows them with the
orders that used the gift's codes (`GET /api/admin/plugins/welcome-gift/api/stats`) and previews
unsaved settings (`POST …/api/preview`). The per-visitor countdown and the collected codes are kept
in the visitor's browser (`trendgr_gift_*`); the checkout offers the collected codes ("Use your
gift code …").
