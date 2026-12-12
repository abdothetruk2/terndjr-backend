import React from 'react';
import { AlertTriangle } from 'lucide-react';
import { definePlugin, formatPrice } from '../sdk';

// Frontend half of the "min-order" plugin (backend: Trend-jr-back/plugins/min-order.js).
// The backend refuses smaller orders; this only tells shoppers in the cart how much is missing.
function MissingAmount({ config, subtotal = 0 }) {
  const minimum = Number(config.minimum) || 0;
  if (!minimum || subtotal >= minimum) return null;
  const text = String(config.message || 'The minimum order is {{minimum}}. Add {{missing}} more to check out.')
    .replace('{{minimum}}', formatPrice(minimum))
    .replace('{{missing}}', formatPrice(minimum - subtotal));
  return (
    <p className="mt-3 flex items-start gap-2 rounded-xl bg-amber-50 px-3 py-2 text-xs font-semibold text-amber-900" role="status">
      <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" /> {text}
    </p>
  );
}

export default definePlugin({
  name: 'min-order',
  title: 'Minimum order value',
  slots: { 'cart.summary': MissingAmount },
});
