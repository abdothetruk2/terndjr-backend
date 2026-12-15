// Free gifts at checkout (Admin > Free gifts, settings section "gifts").
//
// The admin picks store products as gifts, each with the amount the products in an order must
// reach (after a coupon). The checkout shows them; when several are reached the customer picks
// one, and the order keeps a snapshot of it (order.gift). The gift is never a cart line and
// costs nothing; a tracked gift takes one unit of stock.
//
// With no gift products set up, or none of them for sale right now, the old rule applies:
// orders from config/offers.js giftFrom are marked (order.freeGift) and the packing team picks
// the gift. Switched off in the dashboard: no gift at all.
const Setting = require("../modules/setting");
const Product = require("../modules/product");
const OFFERS = require("../config/offers");
const { isTracked } = require("./inventory");
const httpError = require("./httpError");

const round2 = (n) => Math.round(n * 100) / 100;

async function giftSettings() {
  const doc = await Setting.findOne({ key: "site" }, { gifts: 1 }).lean();
  const gifts = doc?.gifts || {};
  const placement = gifts.placement === "after_checkout" ? "after_checkout" : "checkout";
  return { enabled: gifts.enabled !== false, placement, items: Array.isArray(gifts.items) ? gifts.items : [] };
}

// What the gift offer looks like for an order whose products cost `amount` (base currency,
// after the coupon).
// -> { enabled, from, eligible, missing, options: [{ id, slug, name, image, minOrder, tracked,
//      eligible, missing }] }  (options empty: the old rule, see above)
async function giftOffer(amount) {
  const settings = await giftSettings();
  if (!settings.enabled) return { enabled: false, placement: settings.placement, from: null, eligible: false, missing: 0, options: [] };

  let options = [];
  if (settings.items.length) {
    const ids = settings.items.map((item) => Number(item.product)).filter(Number.isFinite);
    const products = await Product.find({ id: { $in: ids }, is_active: { $ne: false } })
      .select("id slug name image images stock track_inventory")
      .lean();
    const byId = new Map(products.map((p) => [Number(p.id), p]));
    options = settings.items
      .map((item) => {
        const product = byId.get(Number(item.product));
        if (!product) return null; // deleted or hidden
        const tracked = isTracked(product);
        if (tracked && !(Number(product.stock) >= 1)) return null; // sold out
        const minOrder = Number(item.minOrder) || 0;
        const eligible = amount > minOrder;
        return {
          id: Number(product.id),
          slug: product.slug || "",
          name: product.name,
          image: product.image || product.images?.[0] || "",
          minOrder,
          tracked,
          eligible,
          missing: eligible ? 0 : Math.max(0.01, round2(minOrder - amount + 0.01)),
        };
      })
      .filter(Boolean)
      .sort((a, b) => a.minOrder - b.minOrder);
  }

  const from = options.length ? options[0].minOrder : OFFERS.giftFrom;
  const eligible = amount > from;
  return {
    enabled: true,
    placement: settings.placement,
    from,
    eligible,
    missing: eligible ? 0 : Math.max(0.01, round2(from - amount + 0.01)),
    options,
  };
}

// The gift an order gets: the one the customer chose when it is reached, else the reached gift
// with the highest amount. null: no gift product (the old rule, or not reached).
function pickGift(offer, requested) {
  const reached = (offer?.options || []).filter((o) => o.eligible);
  if (!reached.length) return null;
  const id = Number(requested);
  return reached.find((o) => o.id === id) || reached[reached.length - 1];
}

// One unit of a tracked gift is set aside (atomically: never below 0)
async function reserveGift(gift) {
  if (!gift?.tracked) return;
  const result = await Product.collection.updateOne({ id: gift.id, stock: { $gte: 1 } }, { $inc: { stock: -1 } });
  if (result.modifiedCount !== 1) throw httpError(409, "The gift you chose has just run out. Please choose another one.");
}

// order.gift of a cancelled order (or a gift whose order could not be saved)
async function releaseGift(gift) {
  const id = gift?.productId ?? gift?.id;
  if (!gift?.tracked || id === undefined || id === null) return;
  await Product.collection.updateOne({ id: Number(id) }, { $inc: { stock: 1 } });
}

module.exports = { giftSettings, giftOffer, pickGift, reserveGift, releaseGift };
