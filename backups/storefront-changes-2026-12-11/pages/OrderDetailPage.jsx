import { useEffect, useRef, useState } from "react";
import { Link, useParams, useSearchParams } from "react-router-dom";
import { ArrowLeft, CheckCircle2, Clock, CreditCard, FileX2, Info, Landmark, Loader2, MapPin, PartyPopper, RotateCw, StickyNote, TicketPercent, Wallet, XCircle } from "lucide-react";
import api, { getErrorMessage } from "../src/services/api";
import useApi from "../src/hooks/useApi";
import { useToast } from "../src/context/ToastContext";
import { useConfirm } from "../src/components/admin/ConfirmDialog";
import ProductImage from "../src/components/ProductImage";
import StatusBadge from "../src/components/StatusBadge";
import { LineGiftBadge } from "../src/components/GiftLine";
import { getImageUrl, getText, isExternalUrl, orderMoney, productPath } from "../src/utils/product";
import { formatDateTime } from "../src/utils/format";
import useLanguage from "../src/i18n/useLanguage";
import { usePageMeta } from "../src/i18n/seo";
import { statusLabel } from "../src/components/StatusBadge";
import { PluginSlot } from "../src/plugins";
import { usePaymentOptions, isOnlineMethod, takesCurrency, methodKey, startOnlinePayment, startPayPalCheckout, verifyPayment } from "../src/utils/payments";
import PayPalButton from "../src/components/PayPalButton";
import { BASE_CURRENCY } from "../src/currency";

const STEPS = ["pending", "confirmed", "processing", "shipped", "delivered"].map((status) => ({ status }));
const CANCELLABLE = ["pending", "confirmed"];
// Later on the customer withdraws instead (the withdrawal function, § 356a BGB)
const WITHDRAWABLE = ["processing", "shipped", "delivered"];

// An online payment that hasn't gone through: pay now (again), or with another provider.
// Unpaid orders are cancelled after the hold time (Admin > Payments).
// A PayPal order gets PayPal's own button (PayPal opens in a window); onPaid has the page
// check the payment afterwards.
function PayNow({ order, options, onPaid }) {
  const { t, lang } = useLanguage();
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const currency = order.currency?.code || BASE_CURRENCY;
  const others = (options?.methods || []).filter((m) => isOnlineMethod(m.id) && m.id !== order.paymentMethod && takesCurrency(m, currency));
  const paypal = order.paymentMethod === "paypal"
    ? (options?.methods || []).find((m) => m.id === "paypal" && m.clientId && takesCurrency(m, currency))
    : null;
  const nothingToPay = useRef(false);
  const hold = options?.holdMinutes || 0;
  const since = Math.max(new Date(order.createdAt).getTime(), new Date(order.payment?.startedAt || 0).getTime());
  const deadline = hold > 0 ? new Date(since + hold * 60000) : null;

  async function pay(method) {
    setBusy(method || "same");
    setError("");
    try {
      await startOnlinePayment(order._id, method);
    } catch (err) {
      setError(getErrorMessage(err));
      setBusy("");
    }
  }

  return (
    <div className="mt-6 rounded-2xl border border-primary-200 bg-primary-50/50 p-4 sm:p-5">
      <p className="flex items-center gap-2 font-extrabold text-secondary"><CreditCard className="h-5 w-5 text-primary-500" aria-hidden="true" /> {t("orderDetail.payTitle")}</p>
      <p className="mt-1 text-sm text-slate-600">{t("orderDetail.payText", { method: t(`payment.methods.${methodKey(order.paymentMethod)}`) })}</p>
      {deadline && deadline > new Date() && (
        <p className="mt-2 flex items-center gap-1.5 text-xs text-slate-500"><Clock className="h-3.5 w-3.5" aria-hidden="true" /> {t("orderDetail.payBy", { time: formatDateTime(deadline) })}</p>
      )}
      <div className="mt-4 flex flex-wrap items-start gap-2">
        {(() => {
          const payNow = (
            <button type="button" onClick={() => pay()} disabled={Boolean(busy)} className="btn-primary">
              {busy === "same" && <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />} {t("orderDetail.payNow")}
            </button>
          );
          if (!paypal) return payNow;
          return (
            <div className="w-full sm:w-72">
              <PayPalButton
                clientId={paypal.clientId}
                currency={currency}
                lang={lang}
                label="pay"
                disabled={Boolean(busy)}
                fallback={payNow}
                onClick={() => setError("")}
                createOrder={async () => {
                  nothingToPay.current = false;
                  const reference = await startPayPalCheckout(order._id);
                  if (reference) return reference;
                  nothingToPay.current = true; // paid meanwhile: the window closes, the page checks
                  throw new Error("Nothing to pay");
                }}
                onApprove={onPaid}
                onError={(err) => {
                  if (nothingToPay.current) onPaid();
                  else setError(err?.isAxiosError ? getErrorMessage(err) : t("payment.paypalError"));
                }}
              />
            </div>
          );
        })()}
        {others.map((m) => (
          <button key={m.id} type="button" onClick={() => pay(m.id)} disabled={Boolean(busy)} className="btn-outline">
            {busy === m.id && <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />} {t("orderDetail.payWith", { method: t(`payment.methods.${methodKey(m.id)}`) })}
          </button>
        ))}
      </div>
      {error && <p className="mt-3 text-sm font-semibold text-rose-700" role="alert">{error}</p>}
    </div>
  );
}

// Prepayment by bank transfer: where to send the money
function BankDetails({ order, options }) {
  const { t } = useLanguage();
  const bank = options?.bankTransfer;
  const money = orderMoney(order);
  return (
    <div className="mt-6 rounded-2xl border border-sky-200 bg-sky-50 p-4 text-sm text-sky-950 sm:p-5">
      <p className="flex items-center gap-2 font-extrabold"><Landmark className="h-5 w-5 text-sky-600" aria-hidden="true" /> {t("orderDetail.bankTitle")}</p>
      {bank ? (
        <>
          <p className="mt-1">{t("orderDetail.bankText", { days: bank.days })}</p>
          <dl className="mt-3 grid gap-x-6 gap-y-1.5 sm:grid-cols-[auto_1fr]">
            <dt className="font-semibold text-sky-800">{t("orderDetail.bankHolder")}</dt><dd>{bank.holder}</dd>
            <dt className="font-semibold text-sky-800">IBAN</dt><dd className="font-mono" dir="ltr">{bank.iban}</dd>
            {bank.bic && <><dt className="font-semibold text-sky-800">BIC</dt><dd className="font-mono" dir="ltr">{bank.bic}</dd></>}
            {bank.bank && <><dt className="font-semibold text-sky-800">{t("orderDetail.bankName")}</dt><dd>{bank.bank}</dd></>}
            <dt className="font-semibold text-sky-800">{t("orderDetail.bankAmount")}</dt><dd className="font-bold">{money.total()}</dd>
            <dt className="font-semibold text-sky-800">{t("orderDetail.bankReference")}</dt><dd className="font-mono font-bold" dir="ltr">{order.orderNumber}</dd>
          </dl>
        </>
      ) : (
        <p className="mt-1">{t("orderDetail.bankContact")}</p>
      )}
    </div>
  );
}

function Progress({ status }) {
  const { t } = useLanguage();
  if (status === "cancelled") return null;
  const current = Math.max(0, STEPS.findIndex((step) => step.status === status));
  return (
    <ol className="grid grid-cols-5 gap-1" aria-label={t("orderDetail.progress")}>
      {STEPS.map((step, i) => {
        const done = i <= current;
        return (
          <li key={step.status} className="flex flex-col items-center text-center" aria-current={i === current ? "step" : undefined}>
            <span className={`h-1.5 w-full rounded-full ${done ? "bg-primary-500" : "bg-slate-200"}`} aria-hidden="true" />
            <span className={`mt-2 whitespace-nowrap text-xs font-bold ${i === current ? "" : "max-sm:sr-only"} ${done ? "text-secondary" : "text-slate-400"}`}>
              {done && <CheckCircle2 className="me-0.5 inline h-3.5 w-3.5 text-primary-500" aria-hidden="true" />}
              {step.status === "pending" ? t("orderDetail.placed") : statusLabel("order", step.status)}
            </span>
          </li>
        );
      })}
    </ol>
  );
}

export default function OrderDetailPage() {
  const { id } = useParams();
  const [params] = useSearchParams();
  const justPlaced = params.get("placed") === "1";
  // back from the payment page: return | cancelled (or paid with the PayPal button just now)
  const [paidHere, setPaidHere] = useState(0);
  const paymentReturn = paidHere ? "return" : params.get("payment");
  const { data, loading, error, status, retry } = useApi(`/api/orders/${encodeURIComponent(id)}`);
  const [updated, setUpdated] = useState(null);
  const [cancelling, setCancelling] = useState(false);
  const toast = useToast();
  const confirm = useConfirm();
  const order = updated || data;
  const { t } = useLanguage();
  const { options: paymentOptions } = usePaymentOptions();
  const [checking, setChecking] = useState(false);

  // Back from the payment page: ask the provider (through the server) how it went. A payment
  // that is still being confirmed is checked a few more times.
  const loadedId = data?._id;
  const loadedOnline = isOnlineMethod(data?.paymentMethod);
  useEffect(() => {
    if (!loadedId || !paymentReturn || !loadedOnline) return undefined;
    let alive = true;
    let timer = null;
    let tries = 0;
    setChecking(true);
    const check = async () => {
      try {
        const fresh = await verifyPayment(loadedId);
        if (!alive) return;
        setUpdated(fresh);
        const settled = fresh.paymentStatus !== "pending" || ["processing", "failed", "cancelled"].includes(fresh.payment?.state);
        if (!settled && paymentReturn === "return" && ++tries < 5) { timer = setTimeout(check, 2500); return; }
      } catch {
        // the order shows as loaded
      }
      if (alive) setChecking(false);
    };
    check();
    return () => { alive = false; clearTimeout(timer); };
  }, [loadedId, loadedOnline, paymentReturn, paidHere]);
  usePageMeta({ title: order?.orderNumber ? t("orderDetail.metaTitle", { number: order.orderNumber }) : t("orders.order"), noindex: true });

  async function cancel() {
    const ok = await confirm({
      title: t("orderDetail.cancelTitle"),
      message: t("orderDetail.cancelText"),
      confirmLabel: t("orderDetail.cancel"),
      cancelLabel: t("orderDetail.keep"),
      tone: "danger",
    });
    if (!ok) return;
    setCancelling(true);
    try {
      const res = await api.patch(`/api/orders/${order._id}/cancel`);
      setUpdated(res.data);
      toast.success(t("orderDetail.cancelled"));
    } catch (err) {
      toast.error(getErrorMessage(err));
    } finally {
      setCancelling(false);
    }
  }

  if (loading && !data) {
    return (
      <main className="grid min-h-[60vh] place-items-center bg-surface" role="status">
        <Loader2 className="h-7 w-7 animate-spin text-primary-500" aria-hidden="true" />
        <span className="sr-only">{t("orderDetail.loading")}</span>
      </main>
    );
  }

  if (error || !order) {
    const notFound = status === 404 || status === 400 || status === 403;
    return (
      <main className="min-h-[60vh] bg-surface py-16">
        <div className="container-page">
          <div className="card mx-auto max-w-lg p-8 text-center" role="alert">
            <h1 className="text-xl font-black text-secondary">{notFound ? t("orderDetail.notFound") : t("orderDetail.loadError")}</h1>
            <p className="mt-2 text-sm text-slate-500">{notFound ? t("orderDetail.notFoundText") : error}</p>
            <div className="mt-6 flex flex-wrap justify-center gap-3">
              {!notFound && <button type="button" onClick={retry} className="btn-primary"><RotateCw size={16} aria-hidden="true" /> {t("common.retry")}</button>}
              <Link to="/orders" className="btn-outline">{t("nav.myOrders")}</Link>
            </div>
          </div>
        </div>
      </main>
    );
  }

  const money = orderMoney(order);
  const address = order.shippingAddress || {};
  const addressLines = [address.fullName, address.address, [address.postalCode, address.city].filter(Boolean).join(" "), address.country, address.phone].filter(Boolean);

  return (
    <main className="min-h-screen bg-surface py-8">
      <div className="container-page max-w-4xl">
        <Link to="/orders" className="mb-5 inline-flex items-center gap-1.5 text-sm font-bold text-slate-500 hover:text-primary-600">
          <ArrowLeft size={16} aria-hidden="true" /> {t("nav.myOrders")}
        </Link>

        {justPlaced && order.status !== "cancelled" && (
          <div className="mb-6 flex items-start gap-3 rounded-2xl border border-emerald-200 bg-emerald-50 p-5 text-emerald-900" role="status">
            <PartyPopper className="mt-0.5 h-6 w-6 shrink-0 text-emerald-600" aria-hidden="true" />
            <div>
              <p className="font-extrabold">{t("orderDetail.thanks")}</p>
              <p className="mt-1 text-sm">
                {order.paymentMethod === "bank_transfer" ? t("orderDetail.thanksBank")
                  : isOnlineMethod(order.paymentMethod) ? (order.paymentStatus === "paid" ? t("orderDetail.thanksPaid") : t("orderDetail.thanksOnline"))
                    : t("orderDetail.thanksText", { phone: address.phone || t("orderDetail.yourPhone") })}
              </p>
            </div>
          </div>
        )}

        {paymentReturn && isOnlineMethod(order.paymentMethod) && order.status !== "cancelled" && (
          checking && order.paymentStatus === "pending" ? (
            <div className="mb-6 flex items-center gap-3 rounded-2xl border border-slate-200 bg-white p-5 text-sm text-slate-700" role="status">
              <Loader2 className="h-5 w-5 animate-spin text-primary-500" aria-hidden="true" /> {t("orderDetail.checkingPayment")}
            </div>
          ) : order.paymentStatus === "paid" ? (
            <div className="mb-6 flex items-start gap-3 rounded-2xl border border-emerald-200 bg-emerald-50 p-5 text-emerald-900" role="status">
              <CheckCircle2 className="mt-0.5 h-6 w-6 shrink-0 text-emerald-600" aria-hidden="true" />
              <div><p className="font-extrabold">{t("orderDetail.paidTitle")}</p><p className="mt-1 text-sm">{t("orderDetail.paidText")}</p></div>
            </div>
          ) : order.payment?.state === "processing" ? null : (
            <div className="mb-6 flex items-start gap-3 rounded-2xl border border-amber-200 bg-amber-50 p-5 text-amber-900" role="alert">
              <Info className="mt-0.5 h-6 w-6 shrink-0 text-amber-600" aria-hidden="true" />
              <div>
                <p className="font-extrabold">{paymentReturn === "cancelled" ? t("orderDetail.payCancelledTitle") : t("orderDetail.payFailedTitle")}</p>
                <p className="mt-1 text-sm">{t("orderDetail.payRetryText")}</p>
              </div>
            </div>
          )
        )}

        <div className="card p-5 sm:p-7">
          <div className="flex flex-wrap items-start justify-between gap-4 border-b border-slate-100 pb-5">
            <div>
              <p className="text-xs text-slate-400">{t("orders.number")}</p>
              <h1 className="mt-1 font-mono text-xl font-black text-secondary sm:text-2xl">{order.orderNumber}</h1>
              <p className="mt-1 text-xs text-slate-500">{t("orderDetail.placedAt", { date: formatDateTime(order.createdAt) })}</p>
            </div>
            <div className="flex flex-wrap items-center gap-2 sm:flex-col sm:items-end">
              <StatusBadge kind="order" status={order.status} />
              <StatusBadge kind="payment" status={order.paymentStatus} />
            </div>
          </div>

          <div className="py-6">
            {order.status === "cancelled" ? (
              <p className="flex items-center gap-2 rounded-xl bg-rose-50 px-4 py-3 text-sm font-semibold text-rose-700">
                <XCircle className="h-4 w-4" aria-hidden="true" /> {order.cancelledAt ? t("orderDetail.wasCancelledOn", { date: formatDateTime(order.cancelledAt) }) : t("orderDetail.wasCancelled")}
              </p>
            ) : (
              <Progress status={order.status} />
            )}
          </div>

          <h2 className="mb-3 text-sm font-extrabold text-secondary">{t("orderDetail.items")}</h2>
          <ul className="divide-y divide-slate-100 rounded-2xl border border-slate-200">
            {(order.items || []).map((item, index) => {
              const title = getText(item.name) || t("orderDetail.product");
              const link = item.productId ? productPath({ id: item.productId, slug: item.slug }) : null;
              return (
                <li key={`${item.product}-${index}`} className="flex items-center gap-3 p-3 sm:p-4">
                  <ProductImage src={getImageUrl(item.image)} fallbackSrc={isExternalUrl(item.image) ? item.image : ""} alt="" fit="contain" className="h-16 w-16 shrink-0 rounded-xl" />
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-3">
                      <div className="min-w-0 flex-1">
                        {link
                          ? <Link to={link} className="line-clamp-2 text-sm font-bold text-secondary hover:text-primary-600">{title}</Link>
                          : <p className="line-clamp-2 text-sm font-bold text-secondary">{title}</p>}
                        <p className="mt-1 text-xs text-slate-400">{item.quantity} × {money.unit(item.price)}</p>
                        <LineGiftBadge item={item} className="mt-1.5" />
                      </div>
                      <strong className="text-sm tabular-nums text-secondary">{money.line(item)}</strong>
                    </div>
                  </div>
                </li>
              );
            })}
          </ul>

          <dl className="ms-auto mt-4 max-w-xs space-y-2 text-sm">
            <div className="flex justify-between text-slate-500"><dt>{t("checkout.subtotal")}</dt><dd className="tabular-nums">{money.subtotal()}</dd></div>
            {order.discount > 0 && (
              <div className="flex justify-between text-emerald-700">
                <dt className="inline-flex items-center gap-1"><TicketPercent className="h-3.5 w-3.5" aria-hidden="true" /> {t("checkout.discount")}{order.coupon?.code ? ` (${order.coupon.code})` : ""}</dt>
                <dd className="tabular-nums"><bdi dir="ltr">−{money.discount()}</bdi></dd>
              </div>
            )}
            <div className="flex justify-between text-slate-500"><dt>{t("cartPage.shipping")}</dt><dd>{order.shippingFee ? money.shipping() : t("cartPage.free")}</dd></div>
            <div className="flex justify-between border-t border-slate-100 pt-2 text-base font-black text-secondary"><dt>{t("productPage.total")}</dt><dd className="tabular-nums">{money.total()}</dd></div>
          </dl>

          <div className="mt-6 grid gap-3 sm:grid-cols-2">
            <div className="rounded-2xl bg-slate-50 p-4 text-sm">
              <p className="mb-1.5 inline-flex items-center gap-1.5 text-xs font-bold text-slate-500"><MapPin className="h-3.5 w-3.5" aria-hidden="true" /> {t("account.address")}</p>
              {addressLines.map((line) => <p key={line} className="text-slate-700">{line}</p>)}
            </div>
            <div className="rounded-2xl bg-slate-50 p-4 text-sm">
              <p className="mb-1.5 inline-flex items-center gap-1.5 text-xs font-bold text-slate-500"><Wallet className="h-3.5 w-3.5" aria-hidden="true" /> {t("orderDetail.payment")}</p>
              <p className="text-slate-700">{t(`payment.methods.${methodKey(order.paymentMethod)}`)}</p>
              {order.paymentStatus !== "pending" && <p className="mt-0.5 text-xs text-slate-500">{statusLabel("payment", order.paymentStatus)}{order.payment?.paidAt ? ` · ${formatDateTime(order.payment.paidAt)}` : ""}</p>}
            </div>
          </div>

          {order.status !== "cancelled" && order.paymentStatus === "pending" && order.paymentMethod === "bank_transfer" && (
            <BankDetails order={order} options={paymentOptions} />
          )}
          {order.status !== "cancelled" && isOnlineMethod(order.paymentMethod) && order.paymentStatus !== "paid" && order.paymentStatus !== "refunded" && (
            order.payment?.state === "processing" ? (
              <p className="mt-6 flex items-start gap-2 rounded-2xl border border-sky-200 bg-sky-50 p-4 text-sm text-sky-900" role="status">
                <Clock className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" /> {t("orderDetail.processing")}
              </p>
            ) : !(checking && order.paymentStatus === "pending") && <PayNow order={order} options={paymentOptions} onPaid={() => setPaidHere((n) => n + 1)} />
          )}

          {order.notes && (
            <div className="mt-3 rounded-2xl border border-amber-200 bg-amber-50 p-4 text-sm text-amber-900">
              <p className="mb-1 inline-flex items-center gap-1.5 text-xs font-bold"><StickyNote className="h-3.5 w-3.5" aria-hidden="true" /> {t("orderDetail.note")}</p>
              <p className="whitespace-pre-line">{order.notes}</p>
            </div>
          )}

          {CANCELLABLE.includes(order.status) && (
            <div className="mt-6 flex flex-wrap items-center justify-between gap-3 border-t border-slate-100 pt-5">
              <p className="text-xs text-slate-500">{t("orderDetail.cancelHint")}</p>
              <button type="button" onClick={cancel} disabled={cancelling} className="btn bg-rose-50 text-rose-700 hover:bg-rose-100">
                {cancelling ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> : <XCircle className="h-4 w-4" aria-hidden="true" />}
                {t("orderDetail.cancel")}
              </button>
            </div>
          )}
          {order.withdrawal?.requestedAt ? (
            <p className="mt-6 flex items-start gap-2 rounded-2xl border border-slate-200 bg-slate-50 p-4 text-sm text-slate-700">
              <FileX2 className="mt-0.5 h-4 w-4 shrink-0 text-slate-500" aria-hidden="true" />
              {t("orderDetail.withdrawalReceived", { date: formatDateTime(order.withdrawal.requestedAt) })}
            </p>
          ) : WITHDRAWABLE.includes(order.status) && (
            <div className="mt-6 flex flex-wrap items-center justify-between gap-3 border-t border-slate-100 pt-5">
              <p className="text-xs text-slate-500">{t("orderDetail.withdrawHint")}</p>
              <Link to={`/withdrawal?order=${encodeURIComponent(order.orderNumber)}#withdraw`} className="btn-outline btn-sm">
                <FileX2 className="h-4 w-4" aria-hidden="true" /> {t("footer.withdraw")}
              </Link>
            </div>
          )}
        </div>
        <PluginSlot name="order.detail" order={order} />
      </div>
    </main>
  );
}
