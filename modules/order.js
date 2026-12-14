const mongoose = require("mongoose");

const orderSchema = new mongoose.Schema({

  // Customer
  user: {
    type: mongoose.Schema.Types.ObjectId,
    ref: "User",
    required: true
  },

  // Generated automatically (see pre("validate") hook below)
  orderNumber: {
    type: String,
    unique: true
  },

  // Products snapshot
  items: [
    {
      // The product's _id as stored: imported catalog products have numeric
      // _ids, products created in the admin have ObjectIds
      product: {
        type: mongoose.Schema.Types.Mixed,
        ref: "Product",
        required: true
      },

      // Public numeric id and slug at order time (for links from the order pages)
      productId: Number,
      slug: String,

      // Whether this line reserved stock (so cancelling gives exactly that back)
      tracked: { type: Boolean, default: false },

      name: {
        type: mongoose.Schema.Types.Mixed,
        required: true
      },

      sku: String,

      image: String,

      price: {
        type: Number,
        required: true
      },

      quantity: {
        type: Number,
        required: true,
        min: 1
      },

      subtotal: {
        type: Number,
        required: true
      }
    }
  ],

  // Shipping
  shippingAddress: {
    fullName: String,
    phone: String,
    country: String,
    city: String,
    address: String,
    postalCode: String
  },

  // Financial
  subtotal: {
    type: Number,
    required: true
  },

  shippingFee: {
    type: Number,
    default: 0
  },

  discount: {
    type: Number,
    default: 0
  },

  // Coupon applied to this order (a snapshot: the coupon itself may change later)
  coupon: {
    code: String,
    type: { type: String },
    value: Number,
    welcome: Boolean // it was the welcome coupon (one per customer, whichever it is)
  },

  // The order reached the free gift amount (after the coupon, utils/gifts.js): the packing
  // team adds a free gift to the parcel. Set when the order is placed; older orders: false.
  freeGift: { type: Boolean, default: false },

  // The free gift product the customer chose at checkout (Admin > Free gifts, utils/gifts.js):
  // a snapshot. Missing when no gift product was set up (the packing team picks the gift) and
  // on older orders. tracked: one unit of its stock was taken (given back when cancelled).
  gift: {
    productId: Number,
    slug: String,
    name: mongoose.Schema.Types.Mixed,
    image: String,
    minOrder: Number,
    tracked: Boolean
  },

  totalPrice: {
    type: Number,
    required: true
  },
  // The currency the customer saw at checkout (all amounts above stay in the
  // store's base currency). Converted by the server with its own exchange rate;
  // missing on orders placed before multi-currency, which are in the base currency.
  currency: {
    code: String,
    rate: Number, // 1 base unit in `code`
    ratesUpdatedAt: Date,
    subtotal: Number,
    shippingFee: Number,
    discount: Number,
    total: Number
  },

  // Payment. "card" is from before online payments (no longer offered); stripe, paypal and
  // mollie are paid on the provider's page (utils/payments).
  paymentMethod: {
    type: String,
    enum: ["cash", "card", "bank_transfer", "stripe", "paypal", "mollie"],
    default: "cash"
  },

  paymentStatus: {
    type: String,
    enum: ["pending", "paid", "failed", "refunded"],
    default: "pending"
  },

  // Online payment: the provider's ids for the current attempt. Only the server's own
  // question to the provider can change paymentStatus, never what a browser sends.
  payment: {
    provider: String,       // stripe | paypal | mollie
    mode: String,           // live, or sandbox / test: which keys the payment was made with
    reference: String,      // Checkout Session (cs_…), PayPal order id, Mollie payment (tr_…)
    transactionId: String,  // PaymentIntent (pi_…), PayPal capture id, Mollie payment id: for refunds
    state: String,          // open | processing | paid | failed | cancelled | refunded
    method: String,         // what the customer paid with, when the provider says (card, sepa_debit…)
    amount: Number,         // what was asked for, in `currency`
    currency: String,
    attempts: Number,
    startedAt: Date,
    paidAt: Date,
    checkedAt: Date,
  },

  // Order status
  status: {
    type: String,
    enum: [
      "pending",
      "confirmed",
      "processing",
      "shipped",
      "delivered",
      "cancelled"
    ],
    default: "pending"
  },

  notes: String,

  cancelledAt: Date,

  // When the order was marked delivered (the withdrawal period starts then)
  deliveredAt: Date,

  // Withdrawal declared with the withdrawal function (§ 356a BGB, "Withdraw from contract")
  withdrawal: {
    requestedAt: Date,
    name: String,
    email: String,
    message: String,
    source: String, // account | form
  },

  // The shop language the order was placed in (emails are written in it)
  lang: String,

  // Emails sent for this order (utils/mail): each one once
  emails: {
    received: Date,      // "we have received your order" (§ 312i BGB)
    confirmation: Date,  // contract confirmation with terms and withdrawal policy (§ 312f BGB)
  },

}, {
  timestamps: true
});

// Webhooks find the order by the provider's id
orderSchema.index({ "payment.reference": 1 }, { sparse: true });

orderSchema.pre("validate", function () {
  if (!this.orderNumber) {
    const date = new Date().toISOString().slice(0, 10).replace(/-/g, "");
    const rand = Math.random().toString(36).slice(2, 8).toUpperCase();
    this.orderNumber = `ORD-${date}-${rand}`;
  }
});

module.exports = mongoose.model("Order", orderSchema);
