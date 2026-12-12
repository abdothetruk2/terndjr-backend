// Store events that plugins can listen to (see utils/plugins.js and PLUGINS.md).
//
//   order:created      { order }                       a customer placed an order
//   product:created    { product, source }             source: "admin" | "import"
//   product:updated    { product, source }
//   product:deleted    { product }
//   settings:updated   { settings }                    Appearance / plugin settings saved
//   import:finished    { created, updated, deleted, failed }  a bulk import batch ended
//   products:bulk      { action, ids, value }          a bulk action in Admin > Products
//   order:statusChanged  { order, from, to, by }      by: "admin" | "user" (a customer cancelled)
//                                                     | "system" (online payment not made in time)
//   order:paymentChanged { order, from, to, by? }     by: "stripe" | "paypal" | "mollie" when the
//                                                     provider confirmed it (none: an admin changed it)
//   order:withdrawn      { order, withdrawal }        the customer used "Withdraw from contract"
//   user:registered    { user, source }                a new account; source: "password" | "google"
//   user:login         { user, method }                method: "password" | "google"
//
// Listeners run after the response is sent and can never break a request:
// errors are logged and swallowed.
//
// Hooks (runHooks) are different: they run BEFORE something is saved, one after the
// other, and may change the payload or stop the action by throwing an error with a
// status (api.error(400, "message") in a plugin):
//   order:beforeCreate   { user, items, subtotal, shippingFee, discount, total, shippingAddress, couponCode, notes }
//                        throw to refuse the order (the message is shown to the customer)
//   product:beforeSave   { data, existing, source }   change `data` (the fields being saved) or throw
//   user:beforeRegister  { data, source, profile? }   data: { username, email, phone }; throw to refuse the sign-up
// Plugins can also run hooks of their own: api.runHooks("my-plugin:beforeX", payload)
const listeners = new Map(); // event -> Set<{ handler, owner }>

function on(event, handler, owner = "core") {
  if (typeof handler !== "function") throw new Error(`Listener for "${event}" must be a function`);
  if (!listeners.has(event)) listeners.set(event, new Set());
  const entry = { handler, owner };
  listeners.get(event).add(entry);
  return () => listeners.get(event)?.delete(entry);
}

// isActive(owner): whether that owner's listeners should run (plugins can be turned off)
let isActive = () => true;
function setActiveCheck(fn) {
  isActive = fn;
}

function emit(event, payload = {}) {
  const set = listeners.get(event);
  if (!set || set.size === 0) return;
  setImmediate(() => {
    for (const { handler, owner } of set) {
      if (!isActive(owner)) continue;
      Promise.resolve()
        .then(() => handler(payload))
        .catch((err) => console.error(`[${owner}] "${event}" listener failed:`, err?.message || err));
    }
  });
}

const hooks = new Map(); // name -> [{ handler, owner }]

function hook(name, handler, owner = "core") {
  if (typeof handler !== "function") throw new Error(`Hook "${name}" needs a function`);
  if (!hooks.has(name)) hooks.set(name, []);
  const entry = { handler, owner };
  hooks.get(name).push(entry);
  return () => hooks.set(name, hooks.get(name).filter((e) => e !== entry));
}

// Runs the hooks of `name` in order; an error with a status (< 500) stops the action
// and goes to the client. Other errors are logged and the hook is skipped.
async function runHooks(name, payload) {
  for (const { handler, owner } of hooks.get(name) || []) {
    if (!isActive(owner)) continue;
    try {
      await handler(payload);
    } catch (err) {
      if (err && err.status && err.status < 500) throw err;
      console.error(`[${owner}] hook "${name}" failed:`, err?.message || err);
    }
  }
  return payload;
}

const HOOKS = ["order:beforeCreate", "product:beforeSave", "user:beforeRegister"];

const EVENTS = ["order:created", "order:statusChanged", "order:paymentChanged", "order:withdrawn", "product:created", "product:updated", "product:deleted", "products:bulk", "settings:updated", "import:finished", "user:registered", "user:login"];

module.exports = { on, emit, hook, runHooks, setActiveCheck, EVENTS, HOOKS };
