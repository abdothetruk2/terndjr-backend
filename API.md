# trend gr API

Base URL: `http://localhost:3000/api` (port comes from `PORT` in `.env`, default `3000`)

All request and response bodies are JSON.

### Currencies

Product prices, coupon amounts and order amounts are stored in the base currency (`EUR`) and never change.
Other currencies are display conversions with exchange rates the backend fetches (open.er-api.com, falling
back to the ECB rates of api.frankfurter.dev), caches in memory and in the `exchangerates` collection with
the time of the last successful update, and refreshes every 6 hours (`RATES_TTL_HOURS`). When the rates
services are down, the saved rates are used; with none saved, only EUR is offered.

The store's main currency and the currencies shoppers can pick are chosen in Admin > Currency & language
(`settings.localization`, see `GET /settings`).

Configuration (`.env`, all optional): `BASE_CURRENCY=EUR`, `DEFAULT_CURRENCY=EUR` (main currency until one is chosen in the dashboard),
`SUPPORTED_CURRENCIES=EUR,USD,GBP,EGP,SAR,AED,KWD,QAR,CHF,TRY,CAD,AUD`,
`COUNTRY_CURRENCY_MAP={"MA":"MAD"}` (merged over the built-in country map), `RATES_TTL_HOURS=6`.

### Languages

The store supports English (`en`, default), German (`de`), Arabic (`ar`), French (`fr`) and Spanish (`es`).
Translatable content is stored as `{ "en": "...", "de": "...", "ar": "...", "fr": "...", "es": "..." }` (product `name`, `description`, `seo.title`, `seo.description`;
category `name`, `subtitle`, `description`). Clients show the visitor's language and fall back to English
when a translation is empty. The storefront sends `Accept-Language: en|de|ar|fr|es`; the API uses it for product
names inside messages (e.g. `Only 2 left of Kabellose Kopfhörer`) and for the admin "Name A–Z" sort.
Messages themselves stay English; the frontend translates them (`src/locales/<lang>/server.json`).

## Authentication

Protected routes need a JWT in the `Authorization` header:

```
Authorization: Bearer <token>
```

You get a token from `POST /auth/register` or `POST /auth/login`. Tokens expire after `JWT_EXPIRES_IN` (default `1h`).

Access levels used below:

| Level    | Meaning                                        |
| -------- | ---------------------------------------------- |
| Public   | No token needed                                |
| User     | Any logged-in user                             |
| Admin    | Logged-in user with `role: "admin"`            |

> Registration always creates a `user`. To make the first admin, register the account on the
> website, then run `npm run make-admin -- <username or email>` in the backend folder.
> After that, admins can grant or remove admin access from the dashboard (`PATCH /admin/customers/:id`).
>
> The role is read from the database on every request (not from the token), so a role change or a
> block takes effect immediately.

## Lists, pagination and totals

Paginated lists take `?page=` (from 1) and `?limit=` (default 20, max 100) and send the total
number of matches in the `X-Total-Count` response header (exposed to the browser through CORS).
The body is always the plain array of items.

## Errors

Every error returns a JSON body with a `message`:

```json
{ "message": "Product not found" }
```

| Status | When                                                   |
| ------ | ------------------------------------------------------ |
| 400    | Missing/invalid fields, invalid id or filter value     |
| 401    | No token, bad/expired token, wrong credentials         |
| 403    | Not an admin, not the owner of the order, or the account is blocked |
| 404    | Resource or route not found                            |
| 409    | Duplicate value (e.g. username, email, slug already used), or a delete that would break other data |
| 413    | Upload too large (images 10 MB, videos 50 MB)          |
| 415    | Upload that is not a JPEG, PNG, WebP or GIF image, or an MP4, WebM or MOV video |
| 429    | Too many failed sign-ins from this address (10 within 15 minutes) |
| 500    | Server error (the message is always just `Server error`; details go to the server log) |

---

## Auth — `/api/auth`

| Method | Path                  | Access | Description                    |
| ------ | --------------------- | ------ | ------------------------------ |
| POST   | `/auth/register`      | Public | Create an account              |
| POST   | `/auth/login`         | Public | Log in                         |
| POST   | `/auth/logout`        | User   | Log out                        |
| GET    | `/auth/me`            | User   | Get the current user           |
| PATCH  | `/auth/me`            | User   | Update own email / phone       |
| POST   | `/auth/resetPassword` | User   | Change the current user's password |
| GET    | `/auth/options`       | Public | Sign-in options (Google client ID, sign-ups open) |
| POST   | `/auth/google`        | Public | Sign in / sign up with Google  |
| POST   | `/auth/facebook`      | Public | Sign in / sign up with Facebook |
| POST   | `/auth/facebook/data-deletion` | Meta | Meta's data deletion callback (signed) |
| GET    | `/auth/facebook/data-deletion/:code` | Public | Status of a deletion request |

`username`, `email`, `password` and `phone` must be text: anything else (e.g. an object such as
`{ "$ne": null }`) is refused with **400**.

### POST `/auth/register`

```json
{
  "username": "ahmed",
  "email": "ahmed@example.com",
  "password": "secret123",
  "phone": "0100000000"
}
```

`username`, `email`, `password` are required. `password` must be at least 8 characters. `phone` is optional.

**201**

```json
{
  "token": "<jwt>",
  "user": {
    "id": "665f...",
    "username": "ahmed",
    "email": "ahmed@example.com",
    "phone": "0100000000",
    "role": "user",
    "addresses": []
  }
}
```

### POST `/auth/login`

```json
{ "username": "ahmed", "password": "secret123" }
```

**200** — same shape as register: `{ token, user }`.
**401** — `Invalid username or password`.
**403** — `This account has been blocked`.
**429** — too many failed attempts from this address; try again later.

### POST `/auth/logout`

No body. **200** — `{ "message": "Logged out" }`

> This marks the user inactive but does not revoke the token. The client should delete its stored token.

### GET `/auth/me`

**200** — `{ "user": { id, username, email, phone, role, addresses } }`

### PATCH `/auth/me`

```json
{ "email": "new@example.com", "phone": "+20 100 000 0000" }
```

Both fields are optional; send `""` as `phone` to remove it.
**200** — `{ "user": { ... } }` · **400** — invalid email/phone · **409** — email used by another account.

### POST `/auth/resetPassword`

Changes the password of the logged-in user (this is not a "forgot password" flow).

```json
{ "currentPassword": "secret123", "newPassword": "newSecret456" }
```

**200** — `{ "message": "Password updated" }`
**400** — `Current password is incorrect` (400, not 401: the session itself is still valid).

An account created with Google has no password yet (`user.hasPassword: false`): it sets its
first one with only `{ "newPassword": "…" }`.

### GET `/auth/options`

**200** — `{ "google": { "clientId": "1234-abc.apps.googleusercontent.com" } | null, "facebook": { "appId": "1234567" } | null, "allowRegistration": true }`

Set in **Admin > Appearance > Advanced > Sign-in** (`settings.auth`): `googleLogin`,
`googleClientId`, `facebookLogin`, `facebookAppId`, `facebookAppSecret`, `allowRegistration`.
`GOOGLE_CLIENT_ID`, `FACEBOOK_APP_ID` and `FACEBOOK_APP_SECRET` in the backend `.env` are used
when the dashboard fields are empty. The App Secret is a `secret` setting: never part of
`GET /api/settings`, shown as `••••••` in `GET /api/admin/settings`; sending `••••••` back
keeps the saved value.

### POST `/auth/google`

```json
{ "credential": "<ID token from Google Identity Services>" }
```

The backend checks the token's signature against Google's public keys, its issuer, expiry
and audience (= the client ID). Then it signs in the account linked to that Google account;
otherwise it links the account with the same (Google-verified) email; otherwise it creates a
new account (username from the email, no password) when sign-ups are allowed.

**200 / 201** — `{ "token", "user", "created" }` (201 = new account).
**403** — Google sign-in off, email not verified at Google, sign-ups closed, or account blocked.
**401** — invalid or expired credential. **502** — Google could not be reached.

### POST `/auth/facebook`

```json
{ "accessToken": "<user access token from the Facebook JS SDK (FB.login)>" }
```

The backend asks Facebook (`debug_token` with the app token) whether the token is valid and
was made for this app, then reads the profile (`/me` with `appsecret_proof`). Same account
rules and answers as `/auth/google`. A Facebook account that shares no email address can't
create a new account (**400**).

The user object now also has `avatar`, `google`, `facebook` (linked accounts) and `hasPassword`.

### POST `/auth/facebook/data-deletion`  (called by Meta)

Paste `<PUBLIC_API_URL>/api/auth/facebook/data-deletion` in the Meta app under App settings > Basic >
"Data deletion callback URL". Meta calls it (form-encoded `signed_request`, signed with the App Secret) when
someone removes the app and asks for their data to be deleted.

- The signature (HMAC-SHA256 with the App Secret) is checked; otherwise **400**. No App Secret set: **503**.
- An account that exists only through Facebook (no password, no Google, not an admin) and has no orders is
  deleted. Otherwise the Facebook link (`facebookId`) and a Facebook profile picture are removed; orders stay for
  the periods tax and commercial law require (§ 147 AO, § 257 HGB).
- **200** `{ "url": "<STORE_URL>/privacy?deletion=<code>#data-deletion", "confirmation_code": "<code>" }`, as
  Meta requires. The privacy page shows the status of that code.

### GET `/auth/facebook/data-deletion/:code`

**200** `{ "status": "completed", "requestedAt": "..." }` for a code this server issued (codes are signed),
**404** otherwise.

---

## Products — `/api/products`

Products are looked up by their **numeric `id`** (e.g. `/products/12`), not the MongoDB `_id`.

| Method       | Path              | Access | Description                     |
| ------------ | ----------------- | ------ | ------------------------------- |
| GET          | `/products`       | Public | List active products            |
| GET          | `/products/flash` | Public | List active flash-sale products |
| GET          | `/products/best-sellers` | Public | List active best-seller products (most sold first) |
| GET          | `/products/:id`   | Public | Get one active product (hidden products: **404**) |
| POST         | `/products`       | Admin  | Create a product                |
| PUT / PATCH  | `/products/:id`   | Admin  | Update a product                |
| DELETE       | `/products/:id`   | Admin  | Delete a product                |

### GET `/products`

Optional query params:

| Param        | Example                  | Description                                    |
| ------------ | ------------------------ | ---------------------------------------------- |
| `brand`      | `?brand=Nivea`           | Exact brand match                              |
| `featured`   | `?featured=true`         | `true` or `false`                              |
| `best_seller` | `?best_seller=true`     | `true` or `false`                              |
| `search`     | `?search=cream`          | Case-insensitive match on name (en/de/ar) or brand |
| `category`   | `?category=home-kitchen` | Category slug, numeric `id` or `_id`. Matches products of that category or one of its sub-categories: products whose `category` field is the slug (set from the dashboard) or that are tagged `category-request:<slug>` (imported data). Unknown category → empty list |
| `discounted` | `?discounted=true`       | Only products with `discount > 0`              |
| `maxPrice`   | `?maxPrice=25`           | Only products with `price <= maxPrice` (**400** if not a number) |
| `sort`       | `?sort=price-asc`        | `newest`, `best-seller` (marked products first, then most sold), `popular`, `rating`, `discount`, `price-asc`, `price-desc` (default: by `id`) |
| `page`       | `?page=2`                | Page number, starts at 1                       |
| `limit`      | `?limit=20`              | Page size, default 20, max 100                 |

**200** — array of products, sorted by `id` unless `sort` is given.

Pagination is opt-in: without `page`/`limit` the full list is returned (unchanged behavior).
With them, only that page is returned and the total number of matching products is sent in
the `X-Total-Count` response header (exposed to the browser through CORS).

### Product object

```json
{
  "id": 12,
  "slug": "face-cream-50ml",
  "sku": "FC-050",
  "brand": "Nivea",
  "name": { "en": "Face Cream", "de": "Gesichtscreme", "ar": "كريم وجه" },
  "description": { "en": "...", "de": "...", "ar": "..." },
  "seo": { "title": { "en": "...", "de": "...", "ar": "..." }, "description": { "en": "...", "de": "", "ar": "" } },
  "price": "4.99",
  "old_price": "6.99",
  "discount": 28,
  "rating": "4.5",
  "reviews_count": 10,
  "stock": 50,
  "image": "https://...",
  "images": ["https://...", "media/photo-2.jpg"],
  "category": "skin-care",
  "tags": ["category-request:skin-care", "..."],
  "featured": false,
  "best_seller": true,
  "flash_sale": true,
  "reward_points": 5,
  "is_active": true,
  "created_at": "2026-11-23T20:00:00.000Z",
  "updated_at": "2026-11-23T20:00:00.000Z"
}
```

Note: `price`, `old_price` and `rating` are **strings**.
`category` is only present on products whose category was set through the API; imported products
use the `category-request:<slug>` tag. `images` (extra gallery photos shown after `image`) is only
present on products that have more than one photo. `tags` is either a list of texts or an object with import details.

### POST `/products`

Body: fields from the product object above. Validation:

| Field | Rule |
| ----- | ---- |
| `name` | required: text or `{ en, de, ar }` with a non-empty `en` (max 200 characters) |
| `description` | text or `{ en, de, ar }` (max 5000 characters each). Lines like `Material: Steel` show as the specifications table of that language |
| `seo` | optional `{ title: { en, de, ar }, description: { en, de, ar } }` (max 120 / 300 characters); empty = use name / description |
| `price` | required number, 0 – 1,000,000 (stored as a string with 2 decimals) |
| `old_price` | number ≥ 0 or `null` |
| `discount` | whole number 0 – 100; computed from `old_price` when omitted |
| `stock`, `reviews_count`, `reward_points` | whole numbers ≥ 0 |
| `rating` | number 0 – 5 |
| `slug` | lowercase letters, numbers and single hyphens; generated from the English name when omitted |
| `sku` | optional, unique, max 64 characters |
| `image` | an `http(s)://` URL, or a `media/…` or `uploads/…` path (a photo: videos are refused with **400**) |
| `images` | list of up to 12 extra photos **or videos** (`.mp4`, `.webm`, `.mov`), each an `http(s)://` URL or `media/…` / `uploads/…` path (empty entries and repeats are dropped); `[]` or `null` removes them |
| `category` | slug of an existing category, or `null` |
| `featured`, `best_seller`, `flash_sale`, `is_active` | `true` / `false` |

`id` is optional — if omitted, the next free number is used.

**201** — the created product. **400** — the first invalid field, e.g. `price must be a number`.

### PUT / PATCH `/products/:id`

Body: only the fields you want to change (`id` cannot be changed). Both methods behave the same (partial update).
For `name`, `description` and `seo`, only the languages you send are changed: `{ "name": { "de": "..." } }`
updates the German name and keeps the English and Arabic ones.
For `name` / `description`, only the languages you send are changed (other translations are kept).
Sending `category` also removes the product's imported `category-request:` tags, so it doesn't stay in its old category.
`sku: ""` removes the SKU.

**200** — the updated product.
**400** — `No valid fields to update` if the body has no known fields, or a validation message.

### DELETE `/products/:id`

Orders keep their own copy of name, price and image, so order history is not affected.

**200** — `{ "message": "Product deleted", "id": 12 }`

---

## Categories — `/api/categories`

Categories are looked up by MongoDB `_id`.

| Method       | Path                | Access | Description             |
| ------------ | ------------------- | ------ | ----------------------- |
| GET          | `/categories`       | Public | List active categories  |
| GET          | `/categories/:id`   | Public | Get one category        |
| POST         | `/categories`       | Admin  | Create a category       |
| PUT / PATCH  | `/categories/:id`   | Admin  | Update a category       |
| DELETE       | `/categories/:id`   | Admin  | Delete a category       |

### Category object

```json
{
  "_id": "665f...",
  "name": "Skin Care",
  "slug": "skin-care",
  "image": "https://...",
  "description": "...",
  "isActive": true,
  "createdAt": "...",
  "updatedAt": "..."
}
```

`name`, `subtitle` and `description` are localized (`{ en, de, ar }`); older categories may hold plain strings
(read as English). Sending one of them on update merges the languages; an empty text removes that language
(English names always stay).
Imported categories store a localized name (`"name": { "en": "Home & Kitchen Tools", "de": "...", "ar": "..." }`)
and also carry the imported fields `id`, `parent_id` (numeric id of the parent, `null` for top-level),
`subtitle`, `sort_order` and `is_active`. Categories created through the API may use a plain string name.

### POST `/categories`

```json
{
  "name": { "en": "Skin Care", "de": "Hautpflege" },
  "slug": "skin-care",
  "parent_id": 81,
  "sort_order": 10,
  "image": "uploads/3f9c….jpg",
  "subtitle": { "en": "Gentle care", "de": "Sanfte Pflege", "ar": "عناية لطيفة" },
  "description": { "en": "...", "de": "...", "ar": "..." },
  "isActive": true
}
```

`name.en` is required and must be unique (case-insensitive). `slug` is generated from the English
name when omitted. `parent_id` is the numeric `id` of a **top-level** category (only two levels),
or `null`. A new numeric `id` is assigned automatically. **201** — the created category.

### PUT / PATCH `/categories/:id`

Body: any of `name`, `slug`, `parent_id`, `sort_order`, `image`, `description`, `isActive`.
Translations are merged with the stored ones (an empty translation removes that language).
`isActive` updates both `isActive` and `is_active`. Changing the `slug` moves the products of the
category to the new slug. A category with sub-categories can't get a parent. **200** — the updated category.

### DELETE `/categories/:id`

**200** — `{ "message": "Category deleted", "id": "665f..." }`
**409** — the category still has sub-categories or products (move them, or hide the category instead).

---

## Orders — `/api/orders`

All order routes require login, except `POST /orders/withdrawal`. Orders are looked up by MongoDB `_id`.

| Method | Path                    | Access          | Description                    |
| ------ | ----------------------- | --------------- | ------------------------------ |
| POST   | `/orders`               | User            | Place an order                 |
| GET    | `/orders/my-orders`     | User            | List my orders (newest first)  |
| GET    | `/orders/:id`           | Owner or Admin  | Get one order                  |
| PATCH  | `/orders/:id/cancel`    | Owner or Admin  | Cancel an order                |
| GET    | `/orders`               | Admin           | List all orders                |
| PATCH  | `/orders/:id/status`    | Admin           | Change order status            |
| PATCH  | `/orders/:id/payment`   | Admin           | Change payment status          |
| POST   | `/orders/withdrawal`    | Public          | Withdraw from the contract (§ 356a BGB) |

### POST `/orders`

```json
{
  "items": [
    { "product": 12, "quantity": 2 },
    { "product": 12, "quantity": 1, "isGift": true },
    { "product": "665f1c2e9b1d4a0012345678", "quantity": 1 }
  ],
  "shippingAddress": {
    "fullName": "Ahmed Ali",
    "phone": "0100000000",
    "country": "Egypt",
    "city": "Cairo",
    "address": "12 Example St",
    "postalCode": "11511"
  },
  "paymentMethod": "cash",
  "notes": "Call before delivery",
  "couponCode": "WELCOME10"
}
```

- `items` is required and must not be empty (at most 100 items).
- `product` can be the product's numeric `id` or its MongoDB `_id`.
- `quantity` must be a whole number from 1 to 1000 (for one product, over all its lines).
- `isGift` is optional per item (`true` / `false`, default `false`): the customer marked the line as a gift. It is
  only a flag: no wrapping, no message and no extra charge. Anything else is **400** "isGift must be true or false".
  `giftWrap` and `giftMessage` (sent by storefronts before 2026-12-04) are ignored. The same product as a gift and not
  as a gift is two order lines; two gift lines of one product are one line. Stock is checked over all lines of a product.
  `POST /orders/quote` takes the same items and returns `isGift` on each line. Orders placed before the flag existed
  read as `isGift: false`.
- `paymentMethod`: `cash` (cash on delivery, the default), `bank_transfer` (prepayment to the account in Admin >
  Payments), or an online payment: `stripe`, `paypal`, `mollie`. It must be turned on (and, for the online ones, have
  its keys) in Admin > Payments, otherwise **400** "This payment method is not available right now…". An online
  method must take the currency the order is shown in (PayPal and Mollie have a list, Stripe takes any), otherwise
  **400**. An online order is placed unpaid; the customer then pays through `POST /payments/orders/:id/checkout`.
- `couponCode` is optional; an unknown, inactive, expired, not-yet-valid or used-up code, a subtotal below
  the coupon's minimum, a customer who reached its `perCustomerLimit`, or a second welcome coupon for the same
  customer gives **400** with the reason. A valid coupon's use is counted atomically.
- Prices and the discount are calculated on the server, never taken from the request.

**201** — the created order.

### Order object

```json
{
  "_id": "6660...",
  "orderNumber": "ORD-20261124-K3J9QX",
  "user": "665f...",
  "items": [
    {
      "product": "665f...",
      "name": { "en": "Face Cream", "de": "...", "ar": "..." },
      "sku": "FC-050",
      "image": "https://...",
      "price": 4.99,
      "quantity": 2,
      "subtotal": 9.98,
      "isGift": true
    }
  ],
  "shippingAddress": { "fullName": "...", "phone": "...", "country": "...", "city": "...", "address": "...", "postalCode": "..." },
  "subtotal": 9.98,
  "shippingFee": 0,
  "discount": 1.00,
  "coupon": { "code": "WELCOME10", "type": "percent", "value": 10, "welcome": true },
  "totalPrice": 8.98,
  "paymentMethod": "cash",
  "paymentStatus": "pending",
  "payment": null,
  "status": "pending",
  "notes": "Call before delivery",
  "cancelledAt": null,
  "deliveredAt": null,
  "withdrawal": null,
  "createdAt": "...",
  "updatedAt": "..."
}
```

`coupon.welcome` is `true` when the order used a welcome coupon (one per customer); it is left out otherwise.
`payment` (online payments only): `{ provider, mode, reference, transactionId, state, method, amount, currency, attempts,
startedAt, paidAt, checkedAt }`. `mode`: `live`, or `sandbox` / `test` — the keys it was made with (a PayPal payment
started in Sandbox is still checked with the Sandbox keys after the shop goes Live). `reference` is the provider's checkout id (Stripe session `cs_…`, PayPal order id,
Mollie `tr_…`); `transactionId` the payment itself (Stripe `pi_…`, PayPal capture id, Mollie `tr_…`); `state` is
`open`, `processing` (finished, money on its way, e.g. SEPA Direct Debit), `paid`, `failed`, `cancelled` or
`refunded`; `method` what the customer used (`card`, `sepa_debit`, `klarna`, `creditcard`, `banktransfer`, `paypal`…).
`deliveredAt` is set when an admin marks the order delivered (the withdrawal period starts then).
`withdrawal`: `{ requestedAt, name, email, message, source }` once the customer withdrew (`source`: `form` or `account`).
`lang`: the language the order was placed in (its emails are in German for `de`, otherwise in English).
`emails`: `{ received, confirmation }`, when the order receipt and the contract confirmation were emailed (see
"Order emails" below).

### POST `/orders/withdrawal`  (Public)

The withdrawal function required since 19 June 2026 (§ 356a BGB): open without signing in.

```json
{ "orderNumber": "ORD-20261124-K3J9QX", "name": "Ahmed Ali", "email": "ahmed@example.com", "message": "optional" }
```

- Signed in as the order's customer, `email` may be left out; otherwise it must be the order's account email.
- Unknown order number or another email: **404** "We couldn't find an order with this number for this email address"
  (the same answer for both).
- Sent again for the same order: the first request stays (same `requestedAt`).
- **201** `{ orderNumber, requestedAt, name, email, message, emailed }` — the storefront shows it as the receipt.
  `emailed`: whether the acknowledgement of receipt went out by email (it is sent before the answer; `false` when
  email is off or the sending failed — the page then tells the customer to keep the receipt). Listeners get the
  `order:withdrawn` event. Limited to 15 requests an hour per connection.

### Order emails

Sent by the server when an email service is set up (Admin > Sign-in & services > Email, or `.env`; see `mail` in
the settings). A failed email never fails the order or the withdrawal: it is logged (without addresses).

| When | To | What |
|------|----|------|
| An order is placed | customer | Order receipt (§ 312i BGB): the order, and for bank transfer the bank details. Not yet the acceptance. |
| An order is placed | shop (`notify`) | Copy of the new order |
| Paid online (Stripe, PayPal, Mollie), or the status becomes confirmed, processing, shipped or delivered | customer | Contract confirmation (§ 312f BGB) with the order, the terms (AGB), the withdrawal policy and the model withdrawal form — once per order |
| A withdrawal is declared | customer | Acknowledgement of receipt with date and time (§ 356a BGB), right away |
| A withdrawal is declared | shop (`notify`) | Copy of the withdrawal with the customer's message |

The legal texts come from `config/legal/de.json` and `config/legal/en.json`, the same texts as the storefront's
`src/legal/*.json`: after changing those, copy them here too. Dates and times are in `STORE_TIMEZONE`
(default `Europe/Berlin`).

### GET `/orders`  (Admin)

Optional query:

| Param | Description |
| ----- | ----------- |
| `status` | `pending`, `confirmed`, `processing`, `shipped`, `delivered` or `cancelled` (**400** otherwise) |
| `paymentStatus` | `pending`, `paid`, `failed` or `refunded` |
| `search` | order number, customer username/email, delivery name or phone |
| `from`, `to` | date range on `createdAt`; ISO timestamps, or `YYYY-MM-DD` (`to` then includes that whole day) |
| `page`, `limit` | opt-in pagination (total in `X-Total-Count`); without them the full list is returned as before |

Each order's `user` is populated with `{ _id, username, email }`. Newest first.

### PATCH `/orders/:id/cancel`

No body. Only works while status is `pending` or `confirmed`; otherwise **400**.
**200** — the updated order (`status: "cancelled"`, `cancelledAt` set).

### PATCH `/orders/:id/status`  (Admin)

```json
{ "status": "shipped" }
```

Allowed values: `pending`, `confirmed`, `processing`, `shipped`, `delivered`, `cancelled`.
**200** — the updated order.

### PATCH `/orders/:id/payment`  (Admin)

```json
{ "paymentStatus": "paid" }
```

Allowed values: `pending`, `paid`, `failed`, `refunded`.
**200** — the updated order.

## Payments — `/api/payments`

Online payments go through the providers' own payment pages: card data never passes through this server.
Keys are entered in Admin > Payments (or `.env`, see `.env.example`); a key saved in the dashboard wins.

| Provider | Methods (as turned on in the provider's dashboard) | Keys |
| -------- | -------------------------------------------------- | ---- |
| Stripe Checkout | cards, Apple Pay, Google Pay, Link, SEPA Direct Debit, Klarna, iDEAL, Bancontact, EPS, Przelewy24, PayPal… | secret key `sk_…`, webhook signing secret `whsec_…` |
| PayPal Checkout | PayPal, Pay Later, cards through PayPal | Client ID + Secret of a Sandbox app and/or a Live app; `paypalMode` picks the pair checkout uses (setup: `PAYPAL.md`) |
| Mollie | cards, PayPal, SEPA Direct Debit, bank transfer, Klarna, iDEAL, Bancontact, EPS, Przelewy24, Twint… | API key `test_…` / `live_…` |

Rule: the browser never tells the server that an order is paid. The server asks the provider itself — when the
customer comes back to the order page (`verify`), when a webhook arrives (a webhook only means "look again") and every
5 minutes in the background. Unpaid online orders are cancelled after the hold time (Admin > Payments, default 60
minutes; 0 = never) and their stock and coupon go back; a payment on its way (SEPA, bank transfer) is never cancelled.

| Method | Path | Access | Description |
| ------ | ---- | ------ | ----------- |
| GET | `/payments/options` | Public | What checkout offers now |
| POST | `/payments/orders/:id/checkout` | Owner | Start (or restart) the payment: `{ method? }` → payment page URL |
| POST | `/payments/orders/:id/verify` | Owner or Admin | Ask the provider again → the order |
| POST | `/payments/webhooks/stripe` | Stripe | Webhook (signed) |
| POST | `/payments/webhooks/paypal` | PayPal | Webhook |
| POST | `/payments/webhooks/mollie` | Mollie | Webhook (`id=tr_…`) |
| GET | `/admin/payments` | Admin | Which providers are ready, URLs to paste |
| POST | `/admin/payments/test` | Admin | Check keys before saving |

### GET `/payments/options`

```json
{
  "methods": [
    { "id": "cash", "currencies": null },
    { "id": "bank_transfer", "currencies": null },
    { "id": "stripe", "currencies": null, "test": true },
    { "id": "paypal", "currencies": ["AUD", "BRL", "CAD", "…", "USD"], "test": false, "clientId": "AU0q…" },
    { "id": "mollie", "currencies": ["AED", "AUD", "…", "ZAR"], "test": false }
  ],
  "bankTransfer": { "holder": "Trend GmbH", "iban": "DE89 3704 0044 0532 0130 00", "bic": "COBADEFFXXX", "bank": "…", "days": 7 },
  "holdMinutes": 60
}
```

Only methods that are turned on and have their keys. `currencies: null` means any; checkout hides a method that
can't take the shopper's currency. `test: true` when the keys are test/sandbox keys.

`clientId` (PayPal only) is the public Client ID of the key pair checkout uses: the storefront loads PayPal's
button script with it (`src/components/PayPalButton.jsx`). The secret never leaves the server.

### POST `/payments/orders/:id/checkout`

`{ "method": "stripe" }` (optional: switch to another online method; default the order's `paymentMethod`).
**200** `{ "url": "https://checkout.stripe.com/…", "order": { … } }` — send the customer to `url`. `url` is `null`
when nothing is left to pay (an earlier attempt was paid meanwhile, e.g. in another tab).

- The provider sends the customer back to `<storefront>/orders/<id>?payment=return` (or `?payment=cancelled`).
  The storefront is the request's `Origin` when it is in `CORS_ORIGIN`, else `STORE_URL`.
- An open earlier attempt is closed first, so one order can't be paid twice. Each attempt has its own idempotency key.
- **400**: not an online method, method off, currency not taken, order cancelled or already paid. **403**: not your
  order. **409**: the order changed meanwhile. **400/502** "The payment could not be started…" when the provider refused
  or can't be reached (the provider's own words are in the server log).

### POST `/payments/orders/:id/verify`

No body. Asks the provider about the order's current payment, saves the answer and returns the order. PayPal:
an approved payment is captured here. When the provider can't be reached, the order is returned as it is.

### Webhooks — URLs to paste

| Where | URL | Events |
| ----- | --- | ------ |
| Stripe Dashboard > Developers > Webhooks | `<PUBLIC_API_URL>/api/payments/webhooks/stripe` | `checkout.session.completed`, `checkout.session.async_payment_succeeded`, `checkout.session.async_payment_failed`, `checkout.session.expired`, `charge.refunded` |
| PayPal app > Webhooks | `<PUBLIC_API_URL>/api/payments/webhooks/paypal` | Checkout order approved, Payment capture completed / denied / pending / refunded |
| Mollie | nothing to paste: each payment carries its webhook URL (only when `PUBLIC_API_URL` is a public address) | — |

The Stripe webhook needs the signing secret (`whsec_…`) in Admin > Payments: unsigned or wrongly signed calls get
**400**, and so do calls older than 5 minutes. Webhooks about unknown payments get **200** and change nothing.
Without webhooks payments are still confirmed (order page and background check), only later.

### GET `/admin/payments`  (Admin)

```json
{
  "providers": {
    "stripe": { "enabled": true, "configured": true, "ready": true, "mode": "test", "currencies": null,
                "webhookUrl": "https://api.trend-gr.de/api/payments/webhooks/stripe", "webhookSecret": true },
    "paypal": { "enabled": false, "configured": false, "ready": false, "mode": null, "currencies": ["…"], "webhookUrl": "…",
                "keys": { "sandbox": true, "live": false }, "selectedMode": "sandbox" },
    "mollie": { "…": "…" }
  },
  "ready": ["cash", "stripe"],
  "sources": { "stripeSecretKey": "settings", "stripeWebhookSecret": "env", "paypalSandboxClientId": "settings", "paypalSandboxClientSecret": "settings",
               "paypalLiveClientId": null, "paypalLiveClientSecret": null, "mollieApiKey": null },
  "storeUrl": "https://trend-gr.de",
  "apiUrl": "https://api.trend-gr.de",
  "apiPublic": true
}
```

`sources`: where each key comes from (`settings`, `env` or none). PayPal: `keys` says which environments have a full
key pair, `selectedMode` which one checkout uses (`configured`/`mode` describe that one). `apiPublic: false` (e.g. localhost): providers
can't reach the webhooks yet; payments are confirmed by the order page and the background check.

### POST `/admin/payments/test`  (Admin)

`{ "provider": "stripe", "stripeSecretKey": "sk_test_…" }` — keys typed in the form are tested before saving;
`"••••••"` or nothing means the saved key. Also `mollieApiKey`, and for PayPal `paypalMode` (`sandbox` | `live`, default
the saved mode: which pair is tested) with `paypalClientId`, `paypalClientSecret` typed for that environment. Keys of
the other environment get a clear answer: `"error": "These are Live keys, not Sandbox keys. …"` (or the reverse).
**200** `{ "ok": true, "mode": "test", "account": "Shop name", "methods": ["card", "sepa_debit", "klarna"] }` or
`{ "ok": false, "mode": "test", "error": "Invalid API Key provided: sk_test_****" }` (the provider's own words).

### GET `/admin/mail`  (Admin)

The email service in use: `{ provider, envProvider, ready, problem, from, fromName, replyTo, notify, sources }`.
`provider`: `off`, `smtp`, `brevo`, `resend`, `postmark`, `mailgun` or `sendgrid`; `envProvider`: `MAIL_PROVIDER`
from `.env` (or `null`); `problem`: what is missing (`null` when ready); `sources`: for `provider`, `from`, `smtpHost`,
`smtpUser`, `smtpPass`, `apiKey`, `mailgunDomain` whether the value comes from `"settings"`, `"env"` or nowhere (`null`).

### POST `/admin/mail/test`  (Admin)

`{ "to": "me@example.com", "lang": "de", "mail": { …the Email fields as typed… } }` sends a test email with the
typed settings, before saving them (`"••••••"` = the saved secret; without `mail`, the saved settings). `to` empty:
the signed-in admin's address. **200** `{ "ok": true, "provider": "smtp", "from": "shop@trend-gr.de", "to": "…" }`
or `{ "ok": false, "error": "sign-in (user name or password wrong?): the mail server answered 535 …" }` (the mail
server's or service's own words). At most 30 in 10 minutes.

### Testing without real accounts

`npm run test:payments` starts a server with a local fake of the Stripe, PayPal and Mollie APIs, of a mail server
and of the email services' APIs, and runs the whole flow (checkout, webhooks, capture, refunds, retries, switching
methods, the background check, the withdrawal form, the order emails, Meta's data deletion callback) against the
local database, then removes its test data and puts the settings back. Nothing is sent anywhere.
To try the real payment pages, use test keys: Stripe test mode (card `4242 4242 4242 4242`), a PayPal sandbox app,
a Mollie `test_…` key.

---

## Coupons — `/api/coupons`

Coupons are looked up by MongoDB `_id`.

| Method       | Path                 | Access | Description                                  |
| ------------ | -------------------- | ------ | -------------------------------------------- |
| POST         | `/coupons/validate`  | User   | Check a code against a subtotal              |
| GET          | `/coupons`           | Admin  | List coupons (paginated)                     |
| POST         | `/coupons`           | Admin  | Create a coupon                              |
| GET          | `/coupons/:id`       | Admin  | Get one coupon                               |
| PUT / PATCH  | `/coupons/:id`       | Admin  | Update a coupon (partial)                    |
| DELETE       | `/coupons/:id`       | Admin  | Delete a coupon                              |

### Coupon object

```json
{
  "_id": "6661...",
  "code": "WELCOME10",
  "description": "10% off for newsletter sign-ups",
  "type": "percent",
  "value": 10,
  "minOrderAmount": 20,
  "maxDiscount": 5,
  "startsAt": null,
  "expiresAt": "2026-12-31T22:59:59.999Z",
  "usageLimit": 100,
  "usedCount": 3,
  "perCustomerLimit": null,
  "isWelcome": false,
  "image": "",
  "isActive": true,
  "status": "active",
  "createdAt": "...",
  "updatedAt": "..."
}
```

- `type`: `percent` (`value` 0.01–100) or `fixed` (`value` is an amount).
- `maxDiscount` caps a percent discount (`null` = no cap; always `null` for fixed coupons).
- `usageLimit`: total number of orders that may use it (`null` = unlimited). `usedCount` is maintained by the server.
- `perCustomerLimit`: how many orders one customer may place with it (`null` = no limit). Cancelled orders don't count.
- `isWelcome`: the coupon the welcome popup offers (see `/api/welcome-coupon`). Only one coupon has it: marking another
  one moves it. A welcome coupon needs `expiresAt` (in the future), `minOrderAmount` above 0 and, for a percent coupon,
  a `maxDiscount`; its largest discount (`maxDiscount`, or `value` for a fixed coupon) can't be more than
  `minOrderAmount` (**400** otherwise). `perCustomerLimit` then defaults to 1. A customer gets one welcome coupon,
  whichever it is.
- `image`: optional picture for the welcome popup (an uploads path or a web address).
- `status` is computed: `active`, `inactive` (switched off), `scheduled` (before `startsAt`), `expired` (after `expiresAt`) or `used-up`.
- `code` is stored upper-case: 3–32 characters, letters, numbers, `-` or `_`; unique (**409** otherwise).

### GET `/coupons`

Query: `search` (code or description), `status` (one of the values above), `page`, `limit`. Total in `X-Total-Count`.

### POST `/coupons/validate`

```json
{ "code": "welcome10", "subtotal": 45.5 }
```

**200** — `{ "code": "WELCOME10", "type": "percent", "value": 10, "description": "...", "discount": 4.55 }`
**404** — unknown code · **400** — not usable (inactive, expired, not valid yet, used up, or subtotal below the minimum;
for this customer: `perCustomerLimit` reached, or a welcome coupon after already using one).
This only checks the code; the discount is applied when the order is placed with `couponCode`.

---

## Welcome coupon — `/api/welcome-coupon`

The popup for new visitors (`src/components/WelcomeCoupon.jsx`) offers **one** coupon: the one marked
`isWelcome` in Admin > Coupons. No account is needed; a signed-in customer is recognised when the token is sent.

| Method | Path                    | Access | Description                                             |
| ------ | ----------------------- | ------ | ------------------------------------------------------- |
| GET    | `/welcome-coupon`       | Public | What the popup shows (never the code)                   |
| POST   | `/welcome-coupon`       | Public | Issue the coupon to this visitor (asking again is safe) |
| POST   | `/welcome-coupon/quote` | Public | The cart's check of the welcome code, at store prices   |

### GET `/welcome-coupon`

**200** — `{ "offer": { "type": "percent", "value": 10, "maxDiscount": 15, "minOrder": 30, "expiresAt": "2027-01-03T22:59:59.999Z", "perCustomerLimit": 1, "image": "" } }`

`{ "offer": null }` when there is no welcome coupon, or it is switched off, not started, expired or used up, or the
signed-in customer already placed an order with a welcome coupon. Amounts in the base currency. Never cached.

### POST `/welcome-coupon`

```json
{ "deviceId": "3f0c9a3e-5b7d-4c1e-9a2b-7d1e0c4b8f61", "email": "optional@example.com" }
```

`deviceId`: 16–64 letters, digits or `-` (a random id the browser keeps). Signed in, the account's email is used.
The first time **201**; the same device or email again gets the same coupon with **200**:

`{ "code": "WELCOME10", "type": "percent", "value": 10, "maxDiscount": 15, "minOrder": 30, "expiresAt": "…", "perCustomerLimit": 1, "image": "" }`

**400** — no usable device id or email · **404** — no welcome offer right now · **409** — this customer already used
a welcome coupon. Rate limit: 20 per 10 minutes.

### POST `/welcome-coupon/quote`

```json
{ "code": "WELCOME10", "items": [{ "product": 12, "quantity": 2 }], "currency": "EUR" }
```

Only codes the popup gives or gave out (**404** for any other code). Prices come from the store, as for `/orders/quote`.

**200** — `{ "code": "WELCOME10", "ok": true, "reason": null, "status": "active", "subtotal": 33.62, "discount": 3.36, "minOrder": 30, "missing": 0, "expiresAt": "…", "display": { "code": "EUR", "subtotal": 31, "discount": 3.1 } }`

`ok: false` with `reason` (the same messages as at checkout) when it can't be used; `missing` is how much the cart
still needs to reach `minOrder`. Rate limit: 120 per 10 minutes.

The code is checked again by `/orders/quote` and when the order is placed (`POST /orders`): switched on, started,
not expired, total uses left, minimum order, uses per customer, and one welcome coupon per customer.

---

## Admin — `/api/admin`

Every route here needs an admin token (**401** without a valid token, **403** for non-admins).

| Method | Path                     | Description                                              |
| ------ | ------------------------ | -------------------------------------------------------- |
| GET    | `/admin/stats`           | Dashboard figures                                        |
| GET    | `/admin/products`        | Product list including hidden products (paginated)      |
| GET    | `/admin/products/:id`    | One product (also hidden ones) by numeric id             |
| GET    | `/admin/categories`      | Every category (also hidden ones) with `productCount`    |
| GET    | `/admin/customers`       | Accounts with order totals (paginated)                   |
| GET    | `/admin/customers/:id`   | One account with its 10 latest orders                    |
| PATCH  | `/admin/customers/:id`   | Change `role` and/or `isBlocked`                         |
| POST   | `/admin/uploads`         | Upload an image or a video                               |
| POST   | `/admin/uploads/from-url` | Copy a photo (or video) from a web address into the store |
| POST   | `/admin/products/from-url` | Read another shop's product page (name, price, photos…) |
| POST   | `/admin/products/bulk-from-url/preview` | Read many product pages / links at once for a preview |
| POST   | `/admin/products/bulk-from-url/commit` | Add the previewed products (photos copied into `uploads/`) |
| GET    | `/admin/uploads/status`  | Where uploads are stored, and the size limits            |
| GET/PUT | `/admin/settings`       | Every store option (Appearance page)                     |
| POST   | `/admin/products/bulk`   | Bulk action on many products                             |
| GET    | `/admin/products/export` | Products as Excel / CSV (re-importable)                  |
| POST   | `/admin/media/attach`    | Put uploaded photos on products by file name             |
| POST   | `/admin/media/delete`    | Delete many uploaded files                               |
| GET    | `/admin/plugins`         | Backend plugins with their state                         |
| PUT    | `/admin/plugins/:name`   | Turn a plugin on/off, save its settings                  |
| *      | `/admin/plugins/:name/api/...` | A plugin's own admin routes                        |
| GET    | `/admin/media`           | Uploaded files with how often and where each is used     |
| GET    | `/admin/media/references`| Every image path used by products and categories         |
| POST   | `/admin/media/replace`   | Replace / remove one image path everywhere               |
| DELETE | `/admin/media?path=`     | Delete an uploaded file                                  |
| POST   | `/admin/import/parse`    | Read an Excel / CSV / Word / PDF product list            |
| POST   | `/admin/import/commit`   | Create / update products from mapped rows                |
| GET    | `/admin/import/template.xlsx` | Example spreadsheet                                 |
| GET    | `/admin/cache`           | Cache status (Redis or memory)                           |
| POST   | `/admin/cache/clear`     | Empty the cache                                          |

### GET `/admin/stats?days=30&tz=Europe/Berlin`

`days`: `7`, `30` (default) or `90`. `tz`: IANA time zone used for day boundaries (default `UTC`).
Revenue counts orders that are **not cancelled**; nothing is estimated.

```json
{
  "range": { "days": 30, "timeZone": "Europe/Berlin", "from": "2026-10-26", "to": "2026-11-24" },
  "totals": {
    "revenue": 1250.4, "paidRevenue": 980, "orders": 42, "pendingOrders": 3,
    "products": 355, "activeProducts": 350, "hiddenProducts": 5, "lowStockProducts": 2,
    "customers": 120
  },
  "period": { "revenue": 410.2, "orders": 12, "ordersPlaced": 13, "averageOrderValue": 34.18, "newCustomers": 9 },
  "ordersByStatus": { "pending": 3, "confirmed": 1, "processing": 0, "shipped": 4, "delivered": 33, "cancelled": 1 },
  "sales": [{ "date": "2026-10-26", "revenue": 0, "orders": 0 }, "... one entry per day ..."],
  "bestSellers": [{ "productId": 12, "name": { "en": "..." }, "image": "...", "isActive": true, "units": 9, "orders": 7, "revenue": 81.5 }],
  "recentOrders": [{ "_id": "...", "orderNumber": "ORD-...", "customer": { "username": "...", "email": "..." }, "totalPrice": 32, "status": "shipped", "paymentStatus": "paid", "createdAt": "...", "itemsCount": 2 }]
}
```

`period.orders` counts the period's orders that are not cancelled (the ones behind `period.revenue`);
`period.ordersPlaced` counts every order placed in the period. `bestSellers[].productId` is `null` when the product was deleted.

### GET `/admin/products`

Query: `search` (name, brand, SKU, slug or numeric id), `category` (slug; `none` = without category),
`status` (`active` / `inactive`), `stock` (`in`, `low` = 1–5, `none` = 0), `flag` (`featured`, `best_seller`, `flash`, `discounted`),
`translation` (`missing` = a German, Arabic, French or Spanish name is empty, `missing-de`, `missing-ar`, `missing-fr`, `missing-es`, `complete`),
`sort` (`id-desc` default, `id-asc`, `updated`, `name-asc`, `newest`, `price-asc`, `price-desc`, `stock-asc`, `stock-desc`, …),
`page`, `limit`. Same product objects as the public API plus `category_slug` (from the `category` field or the imported tag).

### GET `/admin/customers`

Query: `search` (username, email, phone), `role` (`user` / `admin`), `status` (`active` / `blocked`),
`sort` (`newest`, `oldest`, `name-asc`), `page`, `limit`.

```json
[{ "_id": "...", "username": "ahmed", "email": "...", "phone": null, "role": "user", "isBlocked": false,
   "addresses": [], "createdAt": "...", "ordersCount": 2, "totalSpent": 32, "lastOrderAt": "..." }]
```

`totalSpent` leaves out cancelled orders. Passwords are never returned.

### PATCH `/admin/customers/:id`

```json
{ "role": "admin", "isBlocked": false }
```

An admin can't change their own role or block themselves (**400**). A blocked account is refused at
login and on every request (**403**) until it is unblocked.

### POST `/admin/uploads`

Send the file itself as the request body with its type, e.g. `Content-Type: image/jpeg` (no multipart form).
Accepted, checked against the file's actual content: JPEG, PNG, WebP and GIF images (max 10 MB) and
MP4, WebM and MOV videos (`video/mp4`, `video/webm`, `video/quicktime`, max 50 MB).

**201** — `{ "path": "uploads/3f9c…e1.jpg", "url": "http://localhost:3000/uploads/3f9c…e1.jpg", "size": 48213, "originalSize": 3254120, "width": 1500, "height": 2000, "type": "image/jpeg", "kind": "image", "storage": "local", "optimized": true }`

Store `path` in a product's `image` / `images` (videos: `images` only), a category's `image` or an image setting.

Files are stored on the backend server (`utils/mediaStorage.js`), in its `uploads/` folder or the folder set
with `UPLOADS_DIR`, and served at `/uploads/<file>` (cached for 30 days: names are never reused). Back the folder
up with the database, and on hosts that replace the app folder on every deploy put it outside the app.

Photos are optimized first (`utils/imageOptimizer.js`, sharp): turned upright, metadata (camera, GPS) removed,
at most 2000 px on the longest side (`IMAGE_MAX_SIZE`), photos saved as JPEG (quality 82, `IMAGE_QUALITY`),
transparent photos as WebP, logos and graphics as PNG, animated GIFs unchanged. The extension can therefore differ
from the upload's; `size` is what was stored, `originalSize` what was sent. Two smaller WebP copies are made
for the store pages: `/uploads/w480/<name>.webp` and `/uploads/w960/<name>.webp` (copies of older photos are made
the first time they are asked for, or all at once with `npm run media:optimize`; add `-- --originals` to also
shrink the stored photos). Videos are stored unchanged.

### POST `/admin/uploads/from-url`

```json
{ "url": "https://ae01.alicdn.com/kf/S1a2b….jpg_480x480.jpg", "video": false }
```

The server downloads the file and stores it like an upload (optimized, WebP copies): the store then no longer
depends on the other website. `video: true` also accepts MP4, WebM and MOV videos (the product gallery).

**201** — as `POST /admin/uploads`, plus `"source"`: the address it was copied from.

**200** — `{ "page": true, "url": "https://shop.example/products/x", "images": ["https://…", …] }` when the address
is a web page: the product photos it names (its JSON-LD Product `image`, else `og:image` / `twitter:image`), at most
12, to copy one by one with this route. Pages built in the browser (AliExpress) or behind a captcha (Alibaba) name
none: copy the photo's own address there. AliExpress / Alibaba preview addresses (`…jpg_480x480q75.jpg_.avif`) are
fetched in full size.

Safety (`utils/remoteMedia.js`): http(s) on ports 80/443 only; every address a name resolves to must be on the
public internet — never this server, a private network or a cloud metadata address — checked when connecting and
again on each of at most 5 redirects; 25 s and 10 MB (photos) / 50 MB (videos) at most, only the first 4 MB of a
web page are read. The file's bytes decide what it is: JPEG, PNG, WebP, GIF are kept, AVIF and TIFF are converted,
SVG is refused. Limited to 150 copies per 10 minutes.

**400** not a usable address (also: local / private network) · **413** too large · **415** not a photo (or video)
· **422** a web page without product photos · **502** the website could not be reached or answered with an error
(`The website answered with error 403`) · **504** it took too long.

### POST `/admin/products/from-url`

```json
{ "url": "https://www.ikea.com/de/de/p/billy-buecherregal-weiss-00263850/" }
```

Reads the product a web page shows, for **Fill from a product page** in the product form. Nothing is saved:
the dashboard lets the admin tick what to use, and copies the chosen photos one by one with
`POST /admin/uploads/from-url`.

**200**

```json
{
  "source": "https://www.ikea.com/de/de/p/billy-buecherregal-weiss-00263850/",
  "baseCurrency": "EUR",
  "site": "ikea.com",
  "language": "de",
  "pageLanguage": "de",
  "productData": true,
  "name": "BILLY Bücherregal - weiß 80x28x202 cm",
  "description": "BILLY Bücherregal - weiß 80x28x202 cm. Versetzbare Einlegeböden. …",
  "brand": "IKEA",
  "sku": "002.638.50",
  "price": { "amount": 49.99, "currency": "EUR", "base": 54.22 },
  "oldPrice": null,
  "images": ["https://www.ikea.com/de/de/images/products/billy-buecherregal-weiss__1590272_pe1038911_s5.jpg", "…"]
}
```

Read field by field, best source first (`utils/pageProduct.js`): the page's JSON-LD `Product` / `ProductGroup`
(Shopify, WooCommerce, Shopware, Magento and most shops publish it), microdata, AliExpress's own photo list, then
Open Graph / product meta tags. **Ratings and reviews are never read.** `price.base` is the amount in the store's
base currency at the stored exchange rate (`null` when the page names no currency or there is no rate for it);
`oldPrice` is the crossed-out price, only when it is higher than `price`. `language` is the page's language when
the store has it (else `null`; `pageLanguage` is what the page says). `productData: false`: the page has no product
data, only a title and a share picture. At most 12 photos, a name of 200 and a description of 5000 characters.
AliExpress pages give the name and the full-size photos only (their price and description load in the browser).

The page is downloaded with the same safeguards as photos (above); only its first 4 MB are read. Limited to 60
pages per 10 minutes.

**400** not an http(s) address, or a local / private one · **415** not a web page · **422** a photo's address
(`… add it under Images`), a security check instead of the product (Alibaba, Cloudflare) or no product details
· **502** the website could not be reached, or refused (`The website did not let the store read this page (error 403)`:
many large shops block servers) · **504** it took too long.

### POST `/admin/products/bulk-from-url/preview`

```json
{ "urls": ["https://www.facebook.com/marketplace/item/123", "https://shop.example/products/gold-ring?utm_source=fb"],
  "expandListings": true, "maxPerListing": 50 }
```

```json
{ "items": [{ "url": "https://www.facebook.com/permalink.php?id=1", "html": "<html>…</html>" }] }
```

Bulk version of `from-url` for **Admin > Add from URLs**. Nothing is saved. Each address is read with the same
safeguards and product reading as `from-url` (JSON-LD, microdata, meta tags; ratings and reviews never), plus:
**Facebook / Instagram** share tags (a public post's or Marketplace listing's name, price, text and photo; a
login wall answers with a row that says to paste the page's code), and **listing pages**: a category, search or
collection page without product data is recognised, its product links are collected (JSON-LD `ItemList` first,
then same-shop links scored by address, text and product-card context; navigation, cart, pagination and other
shops' links are left out) and — with `expandListings` — each product is read as its own row
(`viaListing: true`, `sourceUrl` stays the listing). With `expandListings: false` the listing comes back as one
`status: "listing"` row with its `links`. `items` reads pages the admin pasted from their own browser (at most
32 MB each), like `from-html`. At most 100 addresses per request and 150 pages fetched; three pages at once.
Tracking parameters (`utm_*`, `fbclid`, …) never change a link, and the same page twice in one reading is one row.

**200** — `{ baseCurrency, expanded: [{ source, found, used }], results: [...] }`. Every row is
`{ url, sourceUrl, site, language, pageLanguage, productData, inStock, category, name, description, brand, sku,
price: { amount, currency, base } | null, oldPrice, images: [remote addresses] }` plus `status: "ok" | "failed" |
"listing"`, and per failure an `error` (that row only; the others still come back), per listing `links`, and per
product the store already has `existing: { id, by: "source" | "sku" | "slug" }`. `inStock` is the shop's stated
availability (`null` when it says nothing); `category` is a suggestion from the page (JSON-LD `category` or
breadcrumb), not yet a store category.

**400** no links, or more than 100 · **422** (per row) a security check, a Facebook login page, or no product
details on that page. Limited to 60 readings per 10 minutes.

### POST `/admin/products/bulk-from-url/commit`

```json
{ "rows": [{ "url": "https://shop.example/products/gold-ring",
             "sourceUrl": "https://shop.example/collections/jewelry",
             "name": "Gold ring", "description": "Shiny.", "brand": "trend gr", "sku": "GR-1",
             "price": 12.99, "old_price": 19.99, "category": "jewelry", "language": "en",
             "images": ["https://shop.example/img/ring.jpg"] }],
  "options": { "mode": "upsert", "matchBy": "source", "hidden": true, "copyImages": true,
               "createCategories": false, "defaultCategory": "", "priceAdjustPercent": 20, "defaultStock": 0 } }
```

Saves the previewed (and in the dashboard corrected) rows, at most 500 at a time. `price` / `old_price` are in the
store's base currency; `priceAdjustPercent` (-90…500) applies to both. The text goes under `language` and under
English when English is missing (a product needs an English name). `mode` is `upsert` (default), `create` (skip
existing) or `update` (skip new); `matchBy` finds existing products by `source` (default: the remembered source
page tag `source:<address>`, then SKU), `sku`, `slug` or English `name`. Every saved product remembers its source
page in `tags`, so reading the same links again updates instead of duplicating. With `copyImages` (default) the
selected photos are downloaded and stored in `uploads/` like `uploads/from-url` (a photo that cannot be copied
fails only that photo); without it the remote addresses are kept. The first photo becomes `image`, the rest
`images`. New products start hidden when `hidden` is true (default) and with `defaultStock`. `category` is a
store slug or a category name resolved like the file import's (unknown names fail the row unless
`createCategories`).

**200** — `{ created, updated, skipped, failed: [{ row, message, url }], results: [{ row, status, id?, url,
imagesCopied, imagesFailed, message? }] }`, the same shape as `import/commit`. Limited to 30 saves per 10 minutes.

### GET `/admin/uploads/status`

**200** — `{ "storage": "local", "optimize": true, "maxImageBytes": 10485760, "maxVideoBytes": 52428800, "maxImageSize": 2000 }`
(`optimize` is `false` when the image library could not load on the server: files are then stored unchanged.)

### GET `/admin/apify/status` · POST `/admin/apify/test`

`GET` **200** — `{ "enabled": true, "from": "settings" | "env" | null }`: is an Apify token in use (Admin > Sign-in &
services, else `.env` `APIFY_TOKEN`).

`POST { "token"?: "apify_api_…" }` checks a typed token before it is saved (without it, or with the mask `"••••••"`,
the token in use). **200** — `{ "ok": true, "username": "…", "plan": "FREE", "usage": { "usedUsd": 0.42,
"includedUsd": 5, "limitUsd": 5, "cycleEnd": "2026-12-31T23:59:59.999Z" } | null }` (`usage` is `null` when the token
may not read it). Only these fields come back: never the account's email or proxy password. It reads Apify's
`/users/me` and `/users/me/limits`, which cost no Apify credit. **400** when Apify refuses the token, **429** when
Apify asks to slow down, **502/504** when Apify fails or doesn't answer.

### GET `/admin/translate/status`

**200** — `{ "enabled": true, "provider": "claude" | "deepl" | "libretranslate" | "mymemory", "model": "claude-opus-5-5" | null }`.
`enabled` is `false` only when `TRANSLATION_PROVIDER=off`.

### POST `/admin/translate`  (machine translation)

```json
{ "from": "en", "to": ["de", "ar"], "fields": { "name": "Wireless Headphones", "description": "..." } }
```

**200** — `{ "from": "en", "translations": { "de": { "name": "...", "description": "..." }, "ar": { ... } }, "provider": "mymemory", "model": null }`

Suggestions only: nothing is saved. The dashboard fills them into **empty** fields (existing translations are
never overwritten) and marks them as drafts to review before saving. Up to 10 fields, 5000 characters each.
The dashboard calls it by itself ("Auto-translate", on by default) shortly after the English text changes.

Providers, set in the backend `.env` (`TRANSLATION_PROVIDER`: `auto` (default), `claude`, `free` or `off`):
- **Claude** when `ANTHROPIC_API_KEY` is set (optional `TRANSLATION_MODEL`, default `claude-opus-5-5`).
- **Free** otherwise, and as the fallback when Claude fails (`utils/freeTranslate.js`):
  **DeepL API Free** when `DEEPL_API_KEY` is set (free account, 500,000 characters a month),
  **LibreTranslate** when `LIBRETRANSLATE_URL` is set (+ `LIBRETRANSLATE_API_KEY` if needed),
  else **MyMemory** with no setup (5,000 characters a day per server IP; 50,000 with `MYMEMORY_EMAIL`).

**503** when translation is off or the free daily limit is used up, **502** when the service fails, **422** when it declines.

### GET `/settings`  (public) · GET / PUT `/admin/settings`

Store appearance, edited in Admin > Appearance:

```json
{
  "theme": { "primary": "#4e0d6c", "secondary": "#111a2e", "accent": "#8ac926", "background": "#f6f7fb",
             "font": "Plus Jakarta Sans", "headingFont": "", "fontScale": 100, "roundness": "default" },
  "branding": { "siteName": "", "logo": "", "logoHeight": 40, "showName": true, "favicon": "" },
  "banner": { "mode": "default", "heightDesktop": 300, "heightLaptop": 275, "heightTablet": 215, "heightMobile": 260,
              "widthDesktop": 100, "widthLaptop": 100, "widthTablet": 100, "widthMobile": 100, "autoplay": true, "interval": 6,
              "slides": [{ "image": "uploads/x.jpg", "mobileImage": "", "alt": {}, "title": { "en": "Sale" }, "subtitle": {},
                           "buttonText": { "en": "Shop now" }, "buttonLink": "/shop", "align": "start",
                           "textColor": "light", "overlay": 35 }] },
  "customCode": { "enabled": true, "css": "", "head": "", "body": "" },
  "plugins": { "announcement-bar": { "enabled": true, "config": { "text": "..." } } }
}
```

`GET /settings` (cached) also holds `plugins` (secret plugin settings removed). `PUT /admin/settings` takes any
of `theme`, `branding`, `banner`, `customCode` (each replaces that whole section; max 1 MB body):
colors are `#rrggbb`, fonts letters/digits/spaces (any Google Fonts name), `fontScale` 80–130, `roundness`
`sharp|default|round`, `logoHeight` 20–120, banner `mode` `default|custom|hidden`, heights per device (phone
120–900, tablet/laptop/desktop 160–900), widths 50–100 (% of the page content), up to 8 slides, slide links
start with `/` or `http(s)://`. `customCode.css` max 50 000
characters, `head` / `body` max 20 000 (HTML; scripts run on the storefront for every visitor). The admin answer
also has `defaults`.

Since the store builder, `/settings` has more sections, all checked against
`config/settingsSchema.js` (the admin GET also returns that `schema`): `store` (tagline, email, phone, whatsapp,
address, mapUrl, promoCode), `header` (sticky, menu links, which buttons show), `home` (section order and visibility,
titles), `product` (products per page, columns, card and product-page elements, delivery days), `footer` (texts,
own links, which columns show), `social` (profile URLs), `seo` (default title/description, share image, noindex),
`advanced` (maintenance mode + message), `localization` (Admin > Currency & language: `defaultLanguage`,
`languages`, `detectLanguage`, `defaultCurrency`, `currencies` — the store's main language and currency and
the ones shoppers can switch to), and more `theme` options (text, sale, header and footer colors, button shape,
page width, shadows, reduced motion). Links must start with `/`, `https://`, `mailto:` or `tel:`; the default
language must be one of the enabled languages and the default currency one of the enabled currencies. The answers
still repeat `languages` / `defaultLanguage` inside `advanced` for older dashboards.

More sections for the legal pages, payments and ads:

- `legal` — company details for the imprint and the legal pages: `companyName`, `representative`, `registerCourt`,
  `registerNumber`, `vatId` (e.g. `DE123456789`), `smallBusiness` (§ 19 UStG), `contentResponsible` (§ 18 MStV),
  `hostingProvider`, `supervisoryAuthority`, `updated` (`YYYY-MM-DD`, shown as "last updated").
- `payments` — Admin > Payments: `cod`, `bankTransfer` with `bankHolder`, `bankIban` (check digits verified),
  `bankBic`, `bankName`, `bankDays` (1–30); `stripe` + `stripeSecretKey`, `stripeWebhookSecret`; `paypal` +
  `paypalMode` (`sandbox|live`: the pair checkout uses), `paypalSandboxClientId`, `paypalSandboxClientSecret`,
  `paypalLiveClientId`, `paypalLiveClientSecret` (both pairs can be saved; PayPal can only be on when the chosen
  environment's pair is there); `mollie` + `mollieApiKey`; `holdMinutes`
  (0–10080). Keys are secrets (masked as `"••••••"` for the dashboard; sending the mask back keeps the saved key). A
  provider can only be turned on with its keys (here or in `.env`), and at least one method must stay on.
  **This section is not in `GET /settings`**: checkout uses `GET /payments/options`.
- `integrations` — also `adsense` (on/off) and `adsenseClient` (the AdSense publisher ID, `ca-pub-` + digits; needed
  to turn ads on). The storefront loads the AdSense code on store pages only. Plus `shopifyStore` (a shop domain like
  `your-shop.myshopify.com`) and `shopifyApiKey` (secret, a Shopify Admin API access token): with both, "Fill from a
  product page" reads Shopify products through the Admin API (REST first, then GraphQL for newer apps whose tokens
  REST refuses; `POST /admin/shopify/test` checks them); without them it uses each shop's public product JSON. The
  product form's "Shopify advanced" fields can override domain and token for one import only (sent as `shopifyStore` /
  `shopifyKey` with `POST /admin/products/from-url` and `/from-html`, never saved). Empty fields fall back to `.env` (`SHOPIFY_STORE`, `SHOPIFY_API_KEY`).
  And `apifyToken` (secret, an Apify personal API token): the store owner's Apify account, for pages this server can't
  read itself (`GET /admin/apify/status`, `POST /admin/apify/test`); empty falls back to `.env` `APIFY_TOKEN`.
- `mail` — Admin > Sign-in & services > Email: `provider` (`""` = `MAIL_PROVIDER` from `.env`, else off; `off`,
  `smtp`, `brevo`, `resend`, `postmark`, `mailgun`, `sendgrid`), `from` (sender address), `fromName` (default: the
  store name), `replyTo` and `notify` (default: the store email), `smtpHost`, `smtpPort` (465 = SSL/TLS, 587 =
  STARTTLS), `smtpUser`, `smtpPass`, `apiKey`, `mailgunDomain`, `mailgunRegion` (`eu|us`). `smtpPass` and `apiKey` are
  secrets (masked). Empty fields fall back to `.env` (`MAIL_FROM`, `SMTP_HOST`, … see `.env.example`). A service
  chosen here can only be saved with what it needs. **Not in `GET /settings`.**
- `social.facebook` defaults to the store's Facebook page.

### Bulk products — POST `/admin/products/bulk`

```json
{ "action": "saleStart", "value": 20, "ids": [18801, 18802] }
{ "action": "delete", "query": { "search": "ring", "category": "accessories-rings", "status": "inactive" } }
```

`ids` (max 5000) or `query` (the same filters as `GET /admin/products`: every matching product).
Actions: `activate`, `deactivate`, `feature`, `unfeature`, `bestSellerOn`, `bestSellerOff`, `flashOn`, `flashOff`, `delete`,
`setStock` (value: whole number), `setCategory` (value: slug, or `""` for none; drops imported category tags),
`priceChange` (value: percent, −90…500), `saleStart` (value: percent off 1…90; the regular price becomes
`old_price`), `saleEnd` (price back to `old_price`). Discounts are recalculated. Two more actions fill empty texts
only (existing texts stay), at most 500 products per run: `translateMissing` translates empty name/description/SEO
languages from English (first text found), and `seoFill` first writes missing SEO titles/descriptions from the
product data per language (then translates the rest); their answer also has `filled` (texts filled). **200** — `{ action, matched, modified }`.

### Export — GET `/admin/products/export?format=xlsx|csv&<list filters>`

A spreadsheet (or UTF-8 CSV) with the import's column names (`ID`, `Name`, `Name DE`, …, `Price`, `Old price`,
`SKU`, `Category`, `Image`, `Images`, `Active`, …): edit it and import it again with mode `update`.

### Photos by file name — POST `/admin/media/attach`

`{ "files": [{ "path": "uploads/x.jpg", "name": "NECK-001-2.jpg" }], "matchBy": "sku"|"slug"|"id", "replaceMain": false }`
— the whole file name is tried first (`SET-12.jpg` → SKU `SET-12`), else a trailing `-2` / `_2` is the photo
position (`NECK-001-2.jpg` → SKU `NECK-001`, photo 2). Position 1 becomes the main photo when the product has none
(or always with `replaceMain`); the rest go to the gallery (max 12). **200** — `{ matched: [{ productId, name, sku, files }], unmatched: [names] }`.

### Delete many files — POST `/admin/media/delete`

`{ "paths": ["uploads/a.jpg"], "force": true }` → `{ deleted: [...], failed: [{ path, message }] }` (without
`force`, files still in use are refused).

### Import: delete mode

`POST /admin/import/commit` also takes `options.mode: "delete"`: every row that matches a product (by `matchBy`)
deletes it; other rows are skipped. The summary then has `deleted`.

### Plugins — GET `/admin/plugins`, PUT `/admin/plugins/:name`

**200** — `{ backend: [{ name, title, version, description, author, settings, enabled, error, config }], saved: { [name]: { enabled, config } }, events: [...], hooks: [...] }`.
Secret settings come back as `"••••••"`; sending that value back leaves the secret unchanged.

`PUT /admin/plugins/:name` with `{ "enabled": true }` and/or `{ "config": { "key": "value" } }` (text, numbers or
true/false; frontend-only plugin names are accepted too). Plugin routes: public `/api/plugins/<name>/...`,
admin `/api/admin/plugins/<name>/api/...` (404 while the plugin is off). How to write one: `PLUGINS.md`.

### Media — `/admin/media`

- `GET /admin/media` → `{ storage: "local", files: [{ path, name, size, createdAt, kind, storage, usedBy, usedIn }] }`
  (the uploaded files, newest first; `usedBy` counts products, categories and the store's logo, favicon, sharing
  image and banner slides). `usedIn` names up to 5 of those places: `[{ kind: "product"|"category"|"setting", id, name, names? }]`
  — `names` is a product's or category's name in every language (only when it differs from `name`); settings have
  an `id` like `branding.logo` or `banner.image.0` and a `name` of `logo`, `favicon`, `ogImage`, `banner` or `bannerMobile`.
- `GET /admin/media/references` → `[{ kind: "product"|"category", id, name, slug, active, field: "image"|"images", index, path }]`
  (one entry per image; products without a main image have `path: ""`).
- `POST /admin/media/replace` `{ "from": "media/a.jpg", "to": "uploads/b.jpg" }` → `{ from, to, products, categories, settings }`
  (also in the logo, favicon, sharing image and banner slides, unless `only` is given).
  `to: ""` removes the path: from galleries, and from main images (the first gallery photo then becomes the
  main image). A video `to` only goes into galleries. Optional `only: [{ kind, id }]` limits it to some items.
- `DELETE /admin/media?path=uploads/x.jpg` deletes an uploaded file and its WebP copies.
  **409** while it is still used, unless `&force=1`.

### Bulk import — `/admin/import`

1. `POST /admin/import/parse?filename=products.xlsx[&sheet=Sheet1]` with the file as the raw body (max 25 MB):
   Excel `.xlsx`, CSV, Word `.docx` or PDF (old `.xls` / `.doc`: **415**, save as .xlsx / .docx).
   **200** — `{ format, sheets, sheet, columns, rows, mapping, fields, warnings }`. `mapping` suggests a product field
   for each column (English, German, French, Spanish and Arabic header names are recognised). Pictures placed on
   Excel rows or inside Word table rows are saved as uploads and returned in a `Pictures (in file)` column.
   **422** when no product rows are found.
2. `POST /admin/import/commit` (max 10 MB, 500 rows per call):

```json
{ "rows": [{ "name.en": "Gold ring", "name.de": "Goldring", "price": "12,99 €", "sku": "R-1", "stock": "5",
             "category": "Accessories > Rings", "image": "ring.jpg", "images": "https://…/a.jpg\nhttps://…/b.jpg" }],
  "options": { "mode": "upsert", "matchBy": "sku", "createCategories": false, "hidden": true,
               "defaultCategory": "", "firstRow": 0 } }
```

   Field keys: `name.<lang>`, `description.<lang>`, `price`, `old_price`, `discount`, `sku`, `brand`, `slug`, `stock`,
   `category` (slug or name in any language; "Parent > Child" uses the last part), `image`, `images` (several
   separated by new lines, `;` or `|`), `featured`, `best_seller`, `flash_sale`, `is_active` (yes/no, true/false, 1/0, ja/nein,
   oui/non, sí/no, نعم/لا), `rating`, `reviews_count`, `reward_points`. Prices accept `12,99`, `1.299,90`, `€ 12.99`.
   A bare file name like `ring.jpg` becomes `media/ring.jpg`. Empty cells never change existing data.
   `mode`: `upsert` (add + update), `create` (skip existing), `update` (skip new); `matchBy`: `sku`, `slug` or `name`
   (English, case-insensitive). `hidden` adds new products with `is_active: false`.
   **200** — `{ created, updated, skipped, failed: [{ row, message }], results: [{ row, status, id, message }] }`.
3. `GET /admin/import/template.xlsx` — an example spreadsheet with every column.

### Cache — GET `/admin/cache`, POST `/admin/cache/clear`

`GET /products…`, `GET /categories…` and `GET /settings` answers are cached (header `X-Cache: HIT|MISS`), in
Redis when `REDIS_URL` is set (e.g. `redis://127.0.0.1:6379`), otherwise in memory. Any successful
POST/PUT/PATCH/DELETE under `/api/products`, `/api/categories`, `/api/admin`, `/api/orders`, `/api/coupons` or
`/api/plugins` makes every cached answer outdated at once. `.env`: `CACHE_TTL` (seconds, default 300),
`CACHE_DISABLED=true`. **200** — `{ backend: "redis"|"memory", redisConfigured, redisError, enabled, ttl, generation, keys, hits, misses, sets, bumps }`.

## Payment options and sitemap

### GET `/payments/options`  (public)

What checkout offers. This server takes cash on delivery only, so the answer is always
`{ methods: [{ id: "cash", currencies: null }], bankTransfer: null, holdMinutes: 0 }` (the storefront's
checkout and footer read it: `src/utils/payments.js`). Online payments replace this route when they are added.

### GET `/sitemap.xml` (also `/api/sitemap.xml`)  (public)

Every public page, active category and active product, each with its language versions (`?lang=en|de|ar|fr|es`,
the store's languages) as `xhtml:link` hreflang alternates and an `x-default`. Built from the catalog, kept for
10 minutes. Addresses start with `SITE_URL` from `.env` (e.g. `https://www.trend-gr.de`; default: the host the
request came in on). nginx serves it at the site's `/sitemap.xml`; `robots.txt` (frontend `public/`) points to it.

### Logo size in `GET /settings`

`branding.logoSize` = `{ width, height }` in pixels of the uploaded logo (read once per file), so the storefront
can give the logo `<img>` its size before it loads. Only in the public answer; never saved.

### Photo copies

Uploaded photos get WebP copies 320, 480, 640 and 960 px wide (`uploads/w320/…` to `uploads/w960/…`); a missing
copy is made when it is first asked for, or all at once with `npm run media:optimize`.

## Currency — `/api/currency`

### GET `/currency`

Everything the store needs at start-up: `{ base, rates: { EUR: 1, USD: 1.09, EGP: 54.2, ... }, provider, providerUpdatedAt,
updatedAt, stale, default, currencies: [{ code, decimals }] }`. `updatedAt` is the last successful update; `stale` is
`true` when the rates are older than `RATES_TTL_HOURS` (a refresh then runs in the background). `default` is the store's
main currency and `currencies` the ones shoppers can pick (both chosen in Admin > Currency & language); only currencies
with a rate are listed.

### GET `/currency/currencies`

`{ base, default, currencies: [{ code, decimals }], countries: { "EG": "EGP", "DE": "EUR", ... } }`

### GET `/currency/rates`

`{ base, rates, provider, providerUpdatedAt, updatedAt, stale }`

### GET `/currency/detect`

The visitor's country and its currency: `{ "country": "EG", "currency": "EGP", "source": "ip-lookup" }`.
`source` is `header` (a CDN country header such as `CF-IPCountry`), `ip-lookup` (api.country.is, then ipapi.co;
cached per IP for a day) or `default` (unknown country, a currency the store doesn't offer, local address or no rate:
the store's main currency). Limited to
30 requests a minute per visitor. Outside production `?ip=<address>` tests another visitor's address.

### GET `/currency/convert?amount=19.99&to=EGP[&from=EUR]`

`{ amount, from, to, rate, converted, updatedAt }` — `converted` is rounded to the currency's decimals.

### POST `/admin/currency/refresh`  (Admin)

Fetches new rates now and returns them like `GET /currency/rates`.

### Orders in a display currency

`POST /orders/quote` and `POST /orders` accept an optional `currency` (e.g. `"EGP"`). All prices are still taken from
the database and converted on the server with its own rate — amounts sent by the browser are ignored. Each unit price
is converted and rounded first, then multiplied, so lines and totals add up exactly.

- The quote adds `currency` (the base, `"EUR"`) and `display`: `{ code, rate, ratesUpdatedAt, items: [{ product, price,
  subtotal }], subtotal, shippingFee, discount, total }` (`null` for EUR or when no rate is available).
- A new order keeps its amounts in EUR as before and adds a snapshot `currency: { code, rate, ratesUpdatedAt, subtotal,
  shippingFee, discount, total }`. Orders placed before this (or in EUR) have no `currency` and are in EUR.
