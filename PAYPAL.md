# PayPal: Sandbox and Live

Customers pay on PayPal's own page; this server then takes the money (it "captures" the payment)
and marks the order paid. PayPal has two separate environments:

| | Sandbox | Live |
|---|---|---|
| Money | play money, for testing | real payments |
| Keys | the Sandbox app's Client ID and Secret | the Live app's Client ID and Secret |
| PayPal API | `api-m.sandbox.paypal.com` | `api-m.paypal.com` |

Sandbox keys only work in Sandbox and Live keys only in Live. Admin > Payments keeps both
pairs; **"Checkout uses"** decides which one customers pay with.

## What you need first

1. **A PayPal Business account.** A personal account can't receive shop payments.
2. **For Live:** the account's email address is confirmed and the account is verified (bank
   account linked). Otherwise PayPal may hold or refuse payments.
3. **Currencies:** in your PayPal account settings, allow payments in every currency the shop
   sells in. Otherwise PayPal holds each payment until you accept it by hand, and the order
   stays "payment on its way" until you do.
4. **The server** (already set on trend-gr.de, in `backend/.env`):
   - `PUBLIC_API_URL=https://www.trend-gr.de`: the address PayPal sends webhooks to.
   - `TRUST_PROXY=1`: nginx sits in front of the API.

## Get the Client ID and Secret

1. Sign in at <https://developer.paypal.com/dashboard/applications> with the **Business** account.
2. At the top, switch to **Sandbox** (to test) or **Live** (for real payments).
3. Click **Create App**, give it a name, choose type **Merchant**, and create it.
4. On the app's page, copy the **Client ID**. Click **Show** under Secret and copy the **Secret**.

Do this once for Sandbox and once for Live. They are two different apps with different keys.

## After you have the Client ID and Secret

1. **Paste the keys.** Open Admin > Payments > PayPal. Paste the Sandbox keys into the
   **Sandbox app** box and the Live keys into the **Live app** box.
2. **Test them.** Click **Test the keys** in each box. It must say the keys work. If it says
   "These are Live keys, not Sandbox keys" (or the other way round), the keys are in the wrong
   box: move them.
3. **Add the webhook.** In each PayPal app (Sandbox and Live), open **Webhooks** > **Add Webhook**.
   - URL: `https://www.trend-gr.de/api/payments/webhooks/paypal` (Admin > Payments shows it with a
     copy button)
   - Events: `CHECKOUT.ORDER.APPROVED`, `CHECKOUT.ORDER.COMPLETED`, `PAYMENT.CAPTURE.COMPLETED`,
     `PAYMENT.CAPTURE.PENDING`, `PAYMENT.CAPTURE.DENIED`, `PAYMENT.CAPTURE.REFUNDED`,
     `PAYMENT.CAPTURE.REVERSED`

   The webhook is a safety net for customers who close the window after paying. Without it, the
   payment is still confirmed when the customer returns to the order page, or by the server's
   check every 10 minutes.
4. **Test in Sandbox.** Set **Checkout uses** to Sandbox, turn on **Offer PayPal**, and click
   **Save and publish**. Place an order in the store and choose PayPal. On PayPal's test page,
   sign in with the **Personal** sandbox account. Find it at developer.paypal.com > Testing Tools >
   Sandbox Accounts; its email and password are under "View/Edit account". You return to the
   order page, and it shows **Paid**. While Sandbox is in use, checkout marks PayPal as a test.
5. **Go live.** Make sure the Live keys are entered and tested and the Live app has the webhook.
   Then set **Checkout uses** to Live and click **Save and publish**. From then on, payments are
   real. The Sandbox keys can stay saved. A test order paid in Sandbox is still checked with the
   Sandbox keys.

Saving is refused if PayPal is on and the keys for the chosen environment are missing. This
prevents PayPal from silently disappearing from checkout.

## Keys in `.env` instead (optional)

Fields left empty in Admin > Payments are filled from `backend/.env`; restart the API after
changing it (`pm2 restart server`):

```
PAYPAL_MODE=sandbox            # used until a mode is saved in Admin > Payments
PAYPAL_SANDBOX_CLIENT_ID=
PAYPAL_SANDBOX_CLIENT_SECRET=
PAYPAL_LIVE_CLIENT_ID=
PAYPAL_LIVE_CLIENT_SECRET=
```

`PAYPAL_CLIENT_ID` / `PAYPAL_CLIENT_SECRET` (the older names) still work; they count for the
environment in `PAYPAL_MODE`.

## When something goes wrong

| What you see | Why | What to do |
|---|---|---|
| "These are Live keys, not Sandbox keys" (or the reverse) | the keys are in the wrong box | move them to the other box |
| "PayPal does not accept this Client ID and Secret" | a typo, or the ID and secret come from different apps | copy both again from the same app |
| PayPal isn't shown at checkout | PayPal is off, the keys for "Checkout uses" are missing, or the shop currency isn't one PayPal takes (EGP isn't) | check Admin > Payments; the customer can switch to EUR or USD |
| The order stays "payment on its way" | PayPal holds the payment: currency not accepted yet, or a review | accept it in your PayPal account; the order updates by itself |
| Orders aren't marked paid until the customer comes back | no webhook | add the webhook (step 3) |
| A refund doesn't show on the order | no webhook for `PAYMENT.CAPTURE.REFUNDED` | add that event; refunds are made in PayPal |

The server log (`pm2 logs server`) shows PayPal's own error text when a payment can't start.
