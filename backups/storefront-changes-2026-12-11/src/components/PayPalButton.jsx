import { useEffect, useRef, useState } from 'react';
import { Loader2 } from 'lucide-react';
import { loadPayPalSdk } from '../utils/payments';

// The official PayPal button (PayPal's JS SDK, Client ID from GET /api/payments/options).
// PayPal opens in a window over the shop; the server creates and captures the payment as for
// the redirect to PayPal's page (only the server ever marks an order as paid).
//
//   onClick()      -> false keeps the window from opening (e.g. the form isn't complete)
//   createOrder()  -> the PayPal order id (startPayPalCheckout)
//   onApprove()    the customer approved: have the server check (and capture) the payment
//   onCancel()     the customer closed the window
//   onError(err)   createOrder failed, or PayPal reported an error
//
// label: PayPal's own button text: "buynow" ("Jetzt kaufen", where the click places the order,
// § 312j BGB) or "pay" ("Mit PayPal zahlen", for an order already placed).
// before: shown above the button (not with the fallback), e.g. what a click on it does.
// fallback: shown instead when PayPal's script can't load (blocked, offline): the redirect button.
export default function PayPalButton({ clientId, currency, lang, label = 'pay', disabled = false, before = null, fallback = null, loadingText = '', ...handlers }) {
  const container = useRef(null);
  const latest = useRef(handlers);
  latest.current = handlers;
  const [state, setState] = useState('loading'); // loading | ready | failed

  useEffect(() => {
    let alive = true;
    let buttons = null;
    setState('loading');
    loadPayPalSdk({ clientId, currency, lang })
      .then((paypal) => {
        if (!alive || !container.current) return undefined;
        buttons = paypal.Buttons({
          fundingSource: paypal.FUNDING.PAYPAL,
          style: { layout: 'vertical', color: 'gold', shape: 'rect', label, height: 48 },
          onClick: (data, actions) => (latest.current.onClick?.() === false ? actions.reject() : actions.resolve()),
          createOrder: () => latest.current.createOrder(),
          onApprove: () => latest.current.onApprove?.(),
          onCancel: () => latest.current.onCancel?.(),
          onError: (err) => latest.current.onError?.(err),
        });
        if (!buttons.isEligible()) {
          setState('failed');
          return undefined;
        }
        container.current.replaceChildren();
        return buttons.render(container.current).then(() => {
          if (alive) setState('ready');
        });
      })
      .catch(() => {
        if (alive) setState('failed');
      });
    return () => {
      alive = false;
      Promise.resolve().then(() => buttons?.close()).catch(() => {});
    };
  }, [clientId, currency, lang, label]);

  // The element PayPal draws into stays on the page, also while the fallback shows
  const failed = state === 'failed';
  return (
    <>
      {failed ? fallback : before}
      <div className={failed ? 'hidden' : 'relative min-h-12'}>
        {state === 'loading' && (
          <div className="absolute inset-0 grid place-items-center rounded-xl bg-slate-100" role="status">
            <Loader2 className="h-5 w-5 animate-spin text-slate-400" aria-hidden="true" />
            {loadingText && <span className="sr-only">{loadingText}</span>}
          </div>
        )}
        {/* PayPal draws its button into this element (an iframe) */}
        <div ref={container} aria-disabled={disabled || undefined} className={`relative z-0 transition-opacity ${disabled ? 'pointer-events-none opacity-50' : ''}`} />
      </div>
    </>
  );
}
