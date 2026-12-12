import { useEffect, useMemo, useRef, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import {
  LockKeyhole, Truck, CreditCard, ShieldCheck, ChevronRight, Loader2, TicketPercent, AlertTriangle, X,
  ShoppingBag, CheckCircle2, Banknote, Landmark, Wallet, RefreshCw,
} from "lucide-react";
import { Trans } from "react-i18next";
import api, { getErrorMessage } from "../src/services/api";
import { useAuth } from "../src/context/AuthContext";
import { useCart } from "../src/context/CartContext";
import { useToast } from "../src/context/ToastContext";
import ProductImage from "../src/components/ProductImage";
import { CartGiftToggle, LineGiftBadge } from "../src/components/GiftLine";
import { formatMoney, formatPrice, getImageUrl, getText, isExternalUrl } from "../src/utils/product";
import { giftFields, lineKey } from "../src/utils/gift";
import { BASE_CURRENCY, displayCurrency, getCurrencyState } from "../src/currency";
import useLanguage from "../src/i18n/useLanguage";
import { usePageMeta } from "../src/i18n/seo";
import { translateServerMessage } from "../src/i18n/serverMessages";
import i18n from "../src/i18n";
import { PluginSlot } from "../src/plugins";
import GiftCodeChips from "../src/plugins/welcome-gift/GiftCodeChips";
import { useSiteSettings } from "../src/settings/SiteSettingsContext";
import { usePaymentOptions, isOnlineMethod, takesCurrency, methodKey, startOnlinePayment, startPayPalCheckout } from "../src/utils/payments";
import PayPalButton from "../src/components/PayPalButton";
import { markWelcomeUsed, welcomeClaim } from "../src/utils/welcomeCoupon";

const METHOD_ICONS = { cash: Banknote, bank_transfer: Landmark, stripe: CreditCard, paypal: Wallet, mollie: CreditCard };
const LEGAL_LINK = "font-semibold text-primary-600 underline-offset-2 hover:underline";

const PHONE_PATTERN = /^[+\d][\d\s()./-]{3,29}$/;
const COUNTRY_SUGGESTIONS = ["DE", "AT", "CH", "NL", "BE", "FR", "IT", "ES", "EG"]; // shown in the visitor's language

function validate(form) {
  const errors = {};
  const t = i18n.t.bind(i18n);
  if (!form.fullName.trim()) errors.fullName = t("checkout.errors.fullName");
  if (!PHONE_PATTERN.test(form.phone.trim())) errors.phone = t("checkout.errors.phone");
  if (!form.address.trim()) errors.address = t("checkout.errors.address");
  if (!form.city.trim()) errors.city = t("checkout.errors.city");
  if (!form.country.trim()) errors.country = t("checkout.errors.country");
  return errors;
}

function FieldError({ id, children }) {
  if (!children) return null;
  return <span id={id} className="mt-1.5 block text-xs font-semibold text-rose-600">{children}</span>;
}

export default function CheckoutPage() {
  const { user, updateUser } = useAuth();
  const { items, buyable, refresh, clearCart } = useCart();
  const toast = useToast();
  const navigate = useNavigate();
  const { t, locale, lang } = useLanguage();
  const currencyCode = displayCurrency();
  usePageMeta({ title: t("checkout.title"), noindex: true });
  const countryNames = useMemo(() => {
    try {
      const names = new Intl.DisplayNames([locale], { type: "region" });
      return COUNTRY_SUGGESTIONS.map((code) => names.of(code));
    } catch {
      return [];
    }
  }, [locale]);

  const saved = user?.addresses?.[0] || {};
  const [form, setForm] = useState(() => ({
    fullName: saved.fullName || "",
    phone: saved.phone || user?.phone || "",
    address: saved.street || "",
    city: saved.city || "",
    postalCode: saved.postalCode || "",
    country: saved.country || "",
    notes: "",
  }));
  const [saveAddress, setSaveAddress] = useState(!user?.addresses?.length);
  const [errors, setErrors] = useState({});
  const [couponInput, setCouponInput] = useState("");
  // The welcome coupon this visitor claimed is applied by itself (the server checks it like
  // any code). welcomeState: "auto" applied by itself · "waiting" its minimum order isn't
  // reached (tried again when the cart changes) · "refused" the server said no for another
  // reason · "off" the customer removed it or used another code
  const welcome = useMemo(() => welcomeClaim(), []);
  const [welcomeState, setWelcomeState] = useState(welcome ? "auto" : "off");
  const [welcomeNote, setWelcomeNote] = useState("");
  const [couponCode, setCouponCode] = useState(() => welcome?.code || "");
  const [couponNote, setCouponNote] = useState(null); // { ok, text }
  const [quote, setQuote] = useState(null);
  const [quotedIn, setQuotedIn] = useState(""); // the currency the quote was asked for in
  const [quoteError, setQuoteError] = useState("");
  const [quoting, setQuoting] = useState(true);
  const [placing, setPlacing] = useState(false);
  const { settings } = useSiteSettings();
  const { options: payments, loading: paymentsLoading, error: paymentsError, retry: retryPayments } = usePaymentOptions();
  const [method, setMethod] = useState("");

  // The currency the order is placed and paid in: the shopper's own, or, for a payment
  // provider that doesn't take it (PayPal takes no EGP, SAR, AED, TRY …), the store's main
  // currency, else EUR. A provider that takes neither isn't offered.
  const { main: mainCurrency, rates } = getCurrencyState();
  const storeCurrency = rates[mainCurrency] ? mainCurrency : BASE_CURRENCY;
  const payCurrency = (m) => {
    if (!isOnlineMethod(m.id) || takesCurrency(m, currencyCode)) return currencyCode;
    return [storeCurrency, BASE_CURRENCY].find((code) => takesCurrency(m, code)) || null;
  };
  const methods = (payments?.methods || []).filter((m) => payCurrency(m));
  const chosen = methods.find((m) => m.id === method) || null;
  const orderCurrency = chosen ? payCurrency(chosen) : currencyCode;

  // Editing a field clears its error message
  const set = (key) => (e) => {
    const { value } = e.target;
    setForm((f) => ({ ...f, [key]: value }));
    setErrors((errs) => (errs[key] ? { ...errs, [key]: undefined } : errs));
  };

  // Current prices and stock for what's in the cart
  useEffect(() => {
    const controller = new AbortController();
    refresh({ signal: controller.signal }).catch(() => {});
    return () => controller.abort();
  }, [refresh]);

  // A gift line also sends its gift flag (isGift: true)
  const lines = useMemo(() => buyable.map((item) => ({ product: item.id, quantity: item.quantity, ...giftFields(item) })), [buyable]);
  const linesKey = JSON.stringify(lines);

  // The server's price for this exact order (prices, stock, coupon, total)
  useEffect(() => {
    if (lines.length === 0) {
      setQuote(null);
      setQuoting(false);
      return undefined;
    }
    const controller = new AbortController();
    setQuoting(true);
    // The server converts to the display currency with its own exchange rate
    api.post("/api/orders/quote", { items: lines, couponCode: couponCode || undefined, currency: orderCurrency }, { signal: controller.signal })
      .then((res) => {
        setQuote(res.data);
        setQuotedIn(orderCurrency);
        setQuoteError("");
        const autoWelcome = Boolean(welcome) && couponCode === welcome.code && welcomeState === "auto";
        if (couponCode && res.data.couponError && autoWelcome) {
          // Not an error the customer made: a note, and the order goes on without it
          const short = res.data.subtotal < (welcome.minOrder || 0);
          setWelcomeNote(short
            ? t("welcome.checkoutMissing", { amount: formatPrice(welcome.minOrder - res.data.subtotal), minOrder: formatPrice(welcome.minOrder) })
            : t("welcome.unavailable", { reason: translateServerMessage(res.data.couponError) }));
          setWelcomeState(short ? "waiting" : "refused");
          setCouponCode("");
        } else if (couponCode && res.data.couponError) {
          setCouponNote({ ok: false, text: translateServerMessage(res.data.couponError) });
          setCouponCode("");
        } else if (couponCode && res.data.coupon) {
          if (autoWelcome) setWelcomeNote("");
          setCouponNote({ ok: true, code: res.data.coupon.code });
        }
      })
      .catch((err) => {
        if (!controller.signal.aborted) setQuoteError(getErrorMessage(err));
      })
      .finally(() => {
        if (!controller.signal.aborted) setQuoting(false);
      });
    return () => controller.abort();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [linesKey, couponCode, orderCurrency]);

  // The cart changed: the welcome coupon may reach its minimum now
  useEffect(() => {
    if (welcomeState !== "waiting" || couponCode) return;
    setWelcomeState("auto");
    setCouponCode(welcome.code);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [linesKey]);

  // "Use my welcome coupon" after it was removed
  function applyWelcome() {
    setCouponInput("");
    setCouponNote(null);
    setWelcomeNote("");
    setWelcomeState("auto");
    setCouponCode(welcome.code);
  }

  function applyCoupon(e) {
    e.preventDefault();
    const code = couponInput.trim().toUpperCase();
    if (!code) return;
    setCouponNote(null);
    setWelcomeNote("");
    if (welcome) setWelcomeState(code === welcome.code ? "auto" : "off");
    setCouponCode(code);
  }

  // A code collected in the welcome gift popup: applied as if it had been typed
  function applyGiftCode(code) {
    setCouponInput(code);
    setCouponNote(null);
    setWelcomeNote("");
    if (welcome) setWelcomeState(code === welcome.code ? "auto" : "off");
    setCouponCode(code);
  }

  function removeCoupon() {
    if (welcome) setWelcomeState("off"); // "Use my welcome coupon" brings it back
    setCouponCode("");
    setCouponInput("");
    setCouponNote(null);
  }

  // The details are complete and the cart can be ordered; otherwise says what's missing
  function readyToOrder() {
    const found = validate(form);
    setErrors(found);
    if (Object.keys(found).length) {
      toast.error(t("checkout.completeDetails"));
      document.getElementById(`checkout-${Object.keys(found)[0]}`)?.focus();
      return false;
    }
    if (!quote?.ok) {
      toast.error(translateServerMessage(quote?.problems?.[0]?.message) || t("checkout.reviewCart"));
      return false;
    }
    if (!method) {
      toast.error(t("checkout.chooseMethod"));
      document.getElementById("checkout-payment")?.scrollIntoView({ block: "center" });
      return false;
    }
    return true;
  }

  // Places the order (stock is reserved, the coupon used) and returns it
  async function createShopOrder() {
    const shippingAddress = {
      fullName: form.fullName.trim(),
      phone: form.phone.trim(),
      address: form.address.trim(),
      city: form.city.trim(),
      postalCode: form.postalCode.trim(),
      country: form.country.trim(),
    };

    const res = await api.post("/api/orders", {
      items: lines,
      shippingAddress,
      paymentMethod: method,
      notes: form.notes.trim() || undefined,
      couponCode: couponCode || undefined,
      currency: orderCurrency,
    });
    if (welcome && couponCode === welcome.code) markWelcomeUsed(); // not tried again on this device
    if (saveAddress) {
      const { address, ...rest } = shippingAddress;
      api.patch("/api/auth/me", { address: { ...rest, street: address } })
        .then((r) => updateUser(r.data.user))
        .catch(() => {});
    }
    return res.data;
  }

  // The order could not be placed: stock or prices may have changed, show the current state
  function orderFailed(message) {
    toast.error(message);
    refresh().catch(() => {});
    setPlacing(false);
  }

  async function placeOrder(e) {
    e.preventDefault();
    if (!readyToOrder()) return;
    setPlacing(true);
    let order;
    try {
      order = await createShopOrder();
    } catch (err) {
      orderFailed(getErrorMessage(err));
      return;
    }
    clearCart();
    if (isOnlineMethod(method)) {
      // Straight on to the payment page; if it can't open, the order page offers "Pay now"
      try {
        await startOnlinePayment(order._id);
        return; // the browser is leaving
      } catch (err) {
        toast.error(getErrorMessage(err));
      }
    }
    navigate(`/orders/${order._id}?placed=1`, { replace: true });
  }

  // The PayPal button: its click places the order (its label says "Buy now", § 312j BGB) and
  // PayPal opens in a window over the shop. Afterwards the order page has the server check
  // and capture the payment, as after PayPal's own page; when the window is closed or PayPal
  // fails, the order page offers to pay again.
  const paypalOrder = useRef(null); // the order placed with the button
  const paypalFailure = useRef(null); // why createOrder failed (PayPal passes on its own error)
  const toOrderPage = (query) => {
    if (!paypalOrder.current) { // closed before the order was placed: nothing happened
      setPlacing(false);
      return;
    }
    clearCart();
    navigate(`/orders/${paypalOrder.current._id}?${query}`, { replace: true });
  };
  const paypalHandlers = {
    onClick: () => !placing && readyToOrder(),
    createOrder: async () => {
      paypalFailure.current = null;
      paypalOrder.current = null;
      setPlacing(true);
      try {
        paypalOrder.current = await createShopOrder();
        const reference = await startPayPalCheckout(paypalOrder.current._id);
        if (!reference) throw Object.assign(new Error("Nothing to pay"), { nothingToPay: true });
        return reference;
      } catch (err) {
        paypalFailure.current = err;
        throw err;
      }
    },
    onApprove: () => toOrderPage("placed=1&payment=return"),
    onCancel: () => toOrderPage("placed=1&payment=cancelled"),
    onError: (err) => {
      const failure = paypalFailure.current || err;
      const message = failure?.isAxiosError ? getErrorMessage(failure) : t("payment.paypalError");
      if (!paypalOrder.current) {
        orderFailed(message);
        return;
      }
      // The order is placed; nothing to pay (a total of 0) needs no message
      if (failure?.nothingToPay) {
        toOrderPage("placed=1&payment=return");
        return;
      }
      toast.error(message);
      toOrderPage("placed=1");
    },
  };

  const methodIds = methods.map((m) => m.id).join(",");
  useEffect(() => {
    if (!methodIds) return;
    if (!method || !methodIds.split(",").includes(method)) setMethod(methodIds.split(",")[0]);
  }, [methodIds, method]);
  const online = isOnlineMethod(method);
  // PayPal's own button replaces "Place order" (needs the Client ID, from a current API). It
  // charges in the currency of the server's quote, which the order is placed in (while the
  // quote for another currency is on its way: in the currency asked for)
  const paypalButton = chosen?.id === "paypal" && chosen.clientId ? chosen : null;
  const chargeCurrency = quote && quotedIn === orderCurrency ? quote.display?.code || BASE_CURRENCY : orderCurrency;
  const [deliveryMin, deliveryMax] = [settings.product?.deliveryMin ?? 7, settings.product?.deliveryMax ?? 21];

  const unavailableCount = items.length - buyable.length;
  // Amounts as priced by the server: in the display currency when it converted them,
  // otherwise in the base currency
  const shown = quote?.display || null;
  const money = (key) => (shown ? formatMoney(shown[key], shown.code) : formatMoney(quote?.[key] ?? 0, BASE_CURRENCY));
  // The server's line for each cart line (the same product as a gift and not as a gift
  // are two lines): matched by product and gift flag. display.items has the same order.
  const quoteLines = new Map((quote?.items || []).map((line, index) => [lineKey(line.product, line), { line, index }]));
  const lineMoney = ({ line, index }, key) => {
    const converted = shown?.items?.[index];
    return converted ? formatMoney(converted[key], shown.code) : formatMoney(line[key], BASE_CURRENCY);
  };

  if (items.length === 0) {
    return (
      <main className="min-h-[70vh] bg-surface py-12">
        <div className="container-page">
          <div className="card mx-auto max-w-lg p-10 text-center">
            <ShoppingBag className="mx-auto h-12 w-12 text-slate-300" aria-hidden="true" />
            <h1 className="mt-4 text-xl font-black text-secondary">{t("cartPage.empty")}</h1>
            <p className="mt-2 text-sm text-slate-500">{t("checkout.emptyText")}</p>
            <Link to="/shop" className="btn-primary mt-6">{t("notFound.browse")}</Link>
          </div>
        </div>
      </main>
    );
  }

  return (
    <main className="min-h-screen bg-surface py-8">
      <div className="container-page">
        <div className="mb-8">
          <p className="eyebrow">{t("checkout.eyebrow")}</p>
          <h1 className="mt-2 text-3xl font-black text-secondary">{t("checkout.title")}</h1>
          <p className="mt-2 text-sm text-slate-500">{t("checkout.intro")}</p>
        </div>

        {unavailableCount > 0 && (
          <div className="mb-5 flex flex-wrap items-center gap-3 rounded-2xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900" role="status">
            <AlertTriangle className="h-4 w-4 shrink-0" aria-hidden="true" />
            <span className="flex-1">{t("checkout.unavailable", { count: unavailableCount })}</span>
            <Link to="/cart" className="font-bold underline">{t("checkout.reviewCartLink")}</Link>
          </div>
        )}

        <form onSubmit={placeOrder} noValidate className="grid gap-6 lg:grid-cols-[1fr_380px]">
          <div className="space-y-5">
            <section className="card p-5 sm:p-7" aria-labelledby="checkout-shipping">
              <div className="mb-5 flex items-center gap-3">
                <span className="grid h-10 w-10 place-items-center rounded-xl bg-primary-50 text-primary-600"><Truck aria-hidden="true" /></span>
                <div>
                  <h2 id="checkout-shipping" className="font-extrabold text-secondary">{t("checkout.shippingInfo")}</h2>
                  <p className="text-xs text-slate-400">{t("checkout.shippingText")}</p>
                </div>
              </div>
              <div className="grid gap-4 sm:grid-cols-2">
                <label className="text-xs font-bold text-slate-600 sm:col-span-2">{t("address.fullName")} *
                  <input id="checkout-fullName" value={form.fullName} onChange={set("fullName")} autoComplete="name" maxLength={100} className="input mt-2" placeholder={t("checkout.namePlaceholder")} aria-invalid={errors.fullName ? true : undefined} aria-describedby="err-fullName" />
                  <FieldError id="err-fullName">{errors.fullName}</FieldError>
                </label>
                <label className="text-xs font-bold text-slate-600">{t("checkout.phone")} *
                  <input id="checkout-phone" type="tel" value={form.phone} onChange={set("phone")} autoComplete="tel" maxLength={30} className="input mt-2" placeholder={t("checkout.phonePlaceholder")} aria-invalid={errors.phone ? true : undefined} aria-describedby="err-phone" />
                  <FieldError id="err-phone">{errors.phone}</FieldError>
                </label>
                <label className="text-xs font-bold text-slate-600">{t("account.email")}
                  <input type="email" value={user?.email || ""} readOnly className="input mt-2 bg-slate-50 text-slate-500" />
                  <span className="mt-1.5 block text-[11px] font-normal text-slate-400">{t("checkout.emailHint")}</span>
                </label>
                <label className="text-xs font-bold text-slate-600 sm:col-span-2">{t("address.street")} *
                  <input id="checkout-address" value={form.address} onChange={set("address")} autoComplete="street-address" maxLength={200} className="input mt-2" placeholder={t("address.streetPlaceholder")} aria-invalid={errors.address ? true : undefined} aria-describedby="err-address" />
                  <FieldError id="err-address">{errors.address}</FieldError>
                </label>
                <label className="text-xs font-bold text-slate-600">{t("address.city")} *
                  <input id="checkout-city" value={form.city} onChange={set("city")} autoComplete="address-level2" maxLength={100} className="input mt-2" placeholder={t("address.city")} aria-invalid={errors.city ? true : undefined} aria-describedby="err-city" />
                  <FieldError id="err-city">{errors.city}</FieldError>
                </label>
                <label className="text-xs font-bold text-slate-600">{t("address.postalCode")}
                  <input value={form.postalCode} onChange={set("postalCode")} autoComplete="postal-code" maxLength={20} className="input mt-2" placeholder={t("address.postalCode")} />
                </label>
                <label className="text-xs font-bold text-slate-600 sm:col-span-2">{t("address.country")} *
                  <input id="checkout-country" value={form.country} onChange={set("country")} autoComplete="country-name" maxLength={60} list="checkout-countries" className="input mt-2" placeholder={t("address.country")} aria-invalid={errors.country ? true : undefined} aria-describedby="err-country" />
                  <datalist id="checkout-countries">
                    {countryNames.map((c) => <option key={c} value={c} />)}
                  </datalist>
                  <FieldError id="err-country">{errors.country}</FieldError>
                </label>
                <label className="text-xs font-bold text-slate-600 sm:col-span-2">{t("checkout.notes")}
                  <textarea value={form.notes} onChange={set("notes")} maxLength={500} className="input mt-2 min-h-24" placeholder={t("checkout.notesPlaceholder")} />
                </label>
                <label className="flex items-center gap-2 text-sm text-slate-600 sm:col-span-2">
                  <input type="checkbox" checked={saveAddress} onChange={(e) => setSaveAddress(e.target.checked)} className="h-4 w-4 accent-primary" />
                  {t("checkout.saveAddress")}
                </label>
              </div>
            </section>

            <section className="card p-5 sm:p-7" aria-labelledby="checkout-payment">
              <div className="mb-5 flex items-center gap-3">
                <span className="grid h-10 w-10 place-items-center rounded-xl bg-primary-50 text-primary-600"><CreditCard aria-hidden="true" /></span>
                <div>
                  <h2 id="checkout-payment" className="font-extrabold text-secondary">{t("checkout.payment")}</h2>
                  <p className="text-xs text-slate-400">{t("checkout.paymentText")}</p>
                </div>
              </div>
              {paymentsLoading && !payments && (
                <div className="grid h-24 place-items-center" role="status">
                  <Loader2 className="h-6 w-6 animate-spin text-primary-500" aria-hidden="true" />
                  <span className="sr-only">{t("checkout.loadingMethods")}</span>
                </div>
              )}
              {paymentsError && !payments && (
                <div className="flex flex-wrap items-center gap-3 rounded-xl bg-rose-50 px-4 py-3 text-sm text-rose-700" role="alert">
                  <span className="flex-1">{getErrorMessage(paymentsError)}</span>
                  <button type="button" onClick={retryPayments} className="btn-outline btn-sm"><RefreshCw className="h-4 w-4" aria-hidden="true" /> {t("common.retry")}</button>
                </div>
              )}
              {payments && methods.length === 0 && (
                <p className="rounded-xl bg-amber-50 px-4 py-3 text-sm text-amber-900" role="alert">{t("checkout.noMethods")}</p>
              )}
              {methods.length > 0 && (
                <div className="space-y-3" role="radiogroup" aria-labelledby="checkout-payment">
                  {methods.map((m) => {
                    const Icon = METHOD_ICONS[m.id] || CreditCard;
                    const key = methodKey(m.id);
                    const selected = method === m.id;
                    const paidIn = payCurrency(m);
                    return (
                      <label key={m.id} className={`flex cursor-pointer items-center gap-3 rounded-xl border p-4 transition-colors ${selected ? "border-primary-300 bg-primary-50/50" : "border-slate-200 hover:border-slate-300"}`}>
                        <input type="radio" name="payment" value={m.id} checked={selected} onChange={() => setMethod(m.id)} className="accent-primary" />
                        <Icon className="h-5 w-5 shrink-0 text-primary-500" aria-hidden="true" />
                        <span className="flex-1">
                          <strong className="flex flex-wrap items-center gap-2 text-sm text-secondary">
                            {t(`payment.methods.${key}`)}
                            {m.test && <span className="rounded bg-amber-100 px-1.5 py-0.5 text-[10px] font-bold uppercase text-amber-800">{t("payment.testMode")}</span>}
                          </strong>
                          <span className="text-xs text-slate-500">{t(`payment.hints.${key}`)}</span>
                          {paidIn !== currencyCode && (
                            <span className="mt-1 block text-xs font-semibold text-amber-800">
                              {t("checkout.paidIn", { method: t(`payment.methods.${key}`), from: currencyCode, to: paidIn })}
                            </span>
                          )}
                        </span>
                      </label>
                    );
                  })}
                </div>
              )}
            </section>
          </div>

          <aside className="card h-fit p-5 sm:p-6 lg:sticky lg:top-28" aria-labelledby="checkout-summary">
            <h2 id="checkout-summary" className="text-lg font-black text-secondary">{t("checkout.yourOrder")}</h2>

            <ul className="mt-5 max-h-80 space-y-3 overflow-y-auto pe-1">
              {buyable.map((cartItem) => {
                const found = quoteLines.get(cartItem.key); // undefined until the quote for this cart is in
                const line = found?.line;
                const image = line?.image ? getImageUrl(line.image) : cartItem.image;
                const fallback = line?.image && isExternalUrl(line.image) ? line.image : cartItem.imageFallback;
                const name = getText(cartItem.name) || getText(line?.name) || cartItem.title;
                return (
                  <li key={cartItem.key} className="flex gap-3">
                    <ProductImage src={image} fallbackSrc={fallback} alt="" fit="contain" className="h-16 w-16 shrink-0 rounded-xl" />
                    <div className="min-w-0 flex-1">
                      <div className="flex gap-3">
                        <div className="min-w-0 flex-1">
                          <p className="line-clamp-2 text-sm font-bold text-secondary"><bdi>{name}</bdi></p>
                          {/* "This is a gift" can still be switched here (as in the cart); a line
                              with a problem only shows its badge */}
                          {line?.problem
                            ? <LineGiftBadge item={cartItem} className="mt-1" />
                            : <CartGiftToggle item={cartItem} name={name} disabled={placing} className="mt-2" />}
                          <p className="mt-1 text-xs text-slate-400">{t("checkout.qty", { count: line?.quantity ?? cartItem.quantity, price: found ? lineMoney(found, "price") : formatPrice(cartItem.price) })}</p>
                          {line?.problem && <p className="mt-1 text-xs font-semibold text-rose-600">{translateServerMessage(line.problem)}</p>}
                        </div>
                        <strong className="text-sm tabular-nums text-secondary">{found ? lineMoney(found, "subtotal") : formatPrice(cartItem.price * cartItem.quantity)}</strong>
                      </div>
                    </div>
                  </li>
                );
              })}
            </ul>

            {/* Coupon */}
            <div className="mt-5 border-t border-slate-100 pt-5">
              {couponCode && quote?.coupon ? (
                <div className="flex items-center gap-2 rounded-xl bg-emerald-50 px-3 py-2 text-sm text-emerald-800">
                  <CheckCircle2 className="h-4 w-4 shrink-0" aria-hidden="true" />
                  <span className="flex-1 font-semibold">{welcome && quote.coupon.code === welcome.code
                    ? t("welcome.checkoutApplied", { amount: money("discount") })
                    : couponNote?.ok
                      ? t("checkout.couponApplied", { code: couponNote.code, amount: money("discount") })
                      : t("checkout.couponAppliedShort", { code: quote.coupon.code })}</span>
                  <button type="button" onClick={removeCoupon} className="rounded-lg p-1 hover:bg-emerald-100" aria-label={t("checkout.removeCoupon")}>
                    <X className="h-4 w-4" aria-hidden="true" />
                  </button>
                </div>
              ) : (
                <div>
                  <label htmlFor="checkout-coupon" className="flex items-center gap-1.5 text-xs font-bold text-slate-600">
                    <TicketPercent className="h-3.5 w-3.5" aria-hidden="true" /> {t("checkout.couponCode")}
                  </label>
                  <div className="mt-2 flex gap-2">
                    <input
                      id="checkout-coupon"
                      value={couponInput}
                      onChange={(e) => setCouponInput(e.target.value.toUpperCase())}
                      onKeyDown={(e) => { if (e.key === "Enter") applyCoupon(e); }}
                      className="input font-mono uppercase"
                      placeholder={t("checkout.enterCode")}
                      maxLength={32}
                      aria-describedby="checkout-coupon-note"
                    />
                    <button type="button" onClick={applyCoupon} disabled={!couponInput.trim() || quoting} className="btn-outline shrink-0 px-4">
                      {t("checkout.apply")}
                    </button>
                  </div>
                  {!couponInput.trim() && !couponCode && <GiftCodeChips onUse={applyGiftCode} disabled={quoting} />}
                  {welcomeNote && <p className="mt-2 rounded-xl bg-amber-50 px-3 py-2 text-xs font-semibold text-amber-800" role="status">{welcomeNote}</p>}
                  {welcome && welcomeState === "off" && !couponCode && !couponInput.trim() && (
                    <button type="button" onClick={applyWelcome} disabled={quoting} className="mt-2 inline-flex items-center gap-1.5 rounded-full border border-dashed border-primary-300 bg-primary-50 px-3 py-1.5 text-xs font-bold text-primary-700 hover:bg-primary-100 disabled:opacity-50">
                      <TicketPercent className="h-3.5 w-3.5" aria-hidden="true" /> {t("welcome.useAgain")}
                    </button>
                  )}
                  {couponNote && !couponNote.ok && (
                    <p id="checkout-coupon-note" className="mt-1.5 text-xs font-semibold text-rose-600" role="alert">{couponNote.text}</p>
                  )}
                </div>
              )}
            </div>

            <dl className="mt-5 space-y-3 border-t border-slate-100 pt-5 text-sm" aria-live="polite">
              <div className="flex justify-between text-slate-500">
                <dt>{t("checkout.subtotal")}</dt>
                <dd className="font-bold tabular-nums text-secondary">{quote ? money("subtotal") : "…"}</dd>
              </div>
              {quote?.discount > 0 && (
                <div className="flex justify-between text-emerald-700">
                  <dt>{t("checkout.discount")}{quote.coupon ? ` (${quote.coupon.code})` : ""}</dt>
                  <dd className="font-bold tabular-nums"><bdi dir="ltr">−{money("discount")}</bdi></dd>
                </div>
              )}
              <div className="flex justify-between text-slate-500">
                <dt>{t("cartPage.shipping")}</dt>
                <dd className="font-bold text-emerald-700">{quote && quote.shippingFee > 0 ? money("shippingFee") : t("cartPage.free")}</dd>
              </div>
            </dl>
            <div className="mt-5 flex items-baseline justify-between border-t border-slate-100 pt-5">
              <strong className="text-secondary">{t("productPage.total")}</strong>
              <strong className="text-2xl font-black tabular-nums text-primary-600">
                {quoting && !quote ? <Loader2 className="h-5 w-5 animate-spin" aria-label={t("checkout.calculating")} /> : money("total")}
              </strong>
            </div>

            <p className="mt-1 text-end text-xs text-slate-500">
              {settings.legal?.smallBusiness ? t("checkout.vatSmallBusiness") : t("checkout.vatIncluded")}
            </p>
            <p className="mt-3 flex items-center gap-2 text-xs text-slate-500">
              <Truck size={15} className="shrink-0 text-primary-500" aria-hidden="true" />
              {t("checkout.deliveryTime", { min: deliveryMin, max: deliveryMax })}
            </p>

            {quoteError && (
              <p className="mt-4 rounded-xl bg-rose-50 px-3 py-2 text-xs font-semibold text-rose-700" role="alert">{quoteError}</p>
            )}
            {quote && !quote.ok && quote.problems?.length > 0 && (
              <div className="mt-4 rounded-xl bg-amber-50 px-3 py-2 text-xs text-amber-900" role="alert">
                <p className="font-bold">{t("checkout.attention")}</p>
                <ul className="mt-1 list-disc ps-4">
                  {quote.problems.map((p) => <li key={p.product}>{translateServerMessage(p.message)}</li>)}
                </ul>
                <Link to="/cart" className="mt-1 inline-block font-bold underline">{t("checkout.updateCart")}</Link>
              </div>
            )}

            <PluginSlot name="checkout.summary" items={buyable} lines={lines} quote={quote} />
            <p className="mt-5 text-xs leading-5 text-slate-500">
              <Trans
                i18nKey="checkout.legalNotice"
                components={{
                  terms: <Link to="/terms" target="_blank" className={LEGAL_LINK} />,
                  privacy: <Link to="/privacy" target="_blank" className={LEGAL_LINK} />,
                  withdrawal: <Link to="/withdrawal" target="_blank" className={LEGAL_LINK} />,
                }}
              />
            </p>
            {/* § 312j BGB: the button that places the order says only that it costs money */}
            {(() => {
              const submit = (
                <button type="submit" disabled={placing || quoting || !quote?.ok || lines.length === 0 || !method} className="btn-primary mt-4 w-full py-3.5">
                  {placing ? <><Loader2 size={17} className="animate-spin" aria-hidden="true" /> {online ? t("checkout.toPayment") : t("checkout.placing")}</> : <>{t("checkout.placeOrder")} <ChevronRight size={17} aria-hidden="true" /></>}
                </button>
              );
              if (!paypalButton) return submit;
              return (
                <PayPalButton
                  clientId={paypalButton.clientId}
                  currency={chargeCurrency}
                  lang={lang}
                  label="buynow"
                  disabled={placing || quoting || !quote?.ok || lines.length === 0}
                  loadingText={t("checkout.loadingMethods")}
                  before={<p className="mb-3 mt-4 text-xs leading-5 text-slate-600">{t("checkout.paypalHint")}</p>}
                  fallback={submit}
                  {...paypalHandlers}
                />
              );
            })()}
            {method && (
              <p className="mt-4 flex items-center justify-center gap-2 text-center text-xs text-slate-400">
                <LockKeyhole size={14} className="shrink-0" aria-hidden="true" /> {t(`checkout.after.${methodKey(method)}`)}
              </p>
            )}
            <p className="mt-3 flex items-center gap-2 text-xs text-slate-500">
              <ShieldCheck size={15} className="text-primary-500" aria-hidden="true" /> {t("checkout.protection")}
            </p>
          </aside>
        </form>
      </div>
    </main>
  );
}
