import { forwardRef, useId } from 'react';
import { Gift } from 'lucide-react';
import useLanguage from '../i18n/useLanguage';

// "This is a gift" switch: only a flag (no wrapping, no message, no extra fee).
// Product page: the full card with a hint. compact: one row inside a cart line.
// name: the product, for screen readers (cart lines). ref: the switch itself.
// showHint: the line under the title (Admin > Appearance > Products can turn it off).
// title, hint: other texts than the store's (the dashboard's preview of unsaved texts).
const GiftToggle = forwardRef(function GiftToggle({ checked, onChange, name, compact = false, disabled = false, showHint = true, title, hint, className = '' }, ref) {
  const { t } = useLanguage();
  const id = useId();
  const titleText = title || t('gift.toggle');
  const hintText = !compact && showHint ? hint || t('gift.toggleHint') : '';

  const input = (
    <input
      ref={ref}
      type="checkbox"
      role="switch"
      checked={checked}
      disabled={disabled}
      onChange={(e) => onChange(e.target.checked)}
      {...(name ? { 'aria-label': t('gift.toggleNamed', { name }) } : { 'aria-labelledby': `${id}-title` })}
      aria-describedby={hintText ? `${id}-hint` : undefined}
      className="peer sr-only"
    />
  );
  // Knob on the start side when off, on the end side when on (mirrored in Arabic)
  const track = (size) => (
    <span
      aria-hidden="true"
      className={`relative shrink-0 rounded-full transition-colors peer-focus-visible:outline-2 peer-focus-visible:outline-offset-2 peer-focus-visible:outline-primary-500 ${size.track} ${checked ? 'bg-primary-500' : 'bg-slate-300'}`}
    >
      <span className={`absolute start-0.5 top-0.5 rounded-full bg-white shadow transition-transform duration-200 motion-reduce:transition-none ${size.knob} ${checked ? size.on : ''}`} />
    </span>
  );

  if (compact) {
    return (
      <label className={`flex min-h-11 items-center gap-2.5 rounded-xl border px-3 py-2 transition-colors ${disabled ? 'cursor-not-allowed opacity-60' : 'cursor-pointer'} ${checked ? 'border-primary-300 bg-primary-50/60' : 'border-slate-200 bg-white hover:border-primary-200'} ${className}`}>
        <Gift className={`h-4 w-4 shrink-0 ${checked ? 'text-primary-600' : 'text-slate-400'}`} aria-hidden="true" />
        <span id={`${id}-title`} className="min-w-0 flex-1 text-sm font-bold text-secondary">{titleText}</span>
        {input}
        {track({ track: 'h-5 w-9', knob: 'h-4 w-4', on: 'translate-x-4 rtl:-translate-x-4' })}
      </label>
    );
  }

  return (
    <label className={`flex items-center gap-3 rounded-2xl border p-3.5 transition-colors ${disabled ? 'cursor-not-allowed opacity-60' : 'cursor-pointer'} ${checked ? 'border-primary-300 bg-primary-50/60' : 'border-slate-200 bg-white hover:border-primary-200'} ${className}`}>
      <span className={`grid h-10 w-10 shrink-0 place-items-center rounded-xl transition-colors ${checked ? 'bg-primary-500 text-white' : 'bg-primary-50 text-primary-600'}`}>
        <Gift size={19} aria-hidden="true" />
      </span>
      <span className="min-w-0 flex-1">
        <span id={`${id}-title`} className="block text-sm font-extrabold text-secondary">{titleText}</span>
        {hintText && <span id={`${id}-hint`} className="block text-xs text-slate-500">{hintText}</span>}
      </span>
      {input}
      {track({ track: 'h-6 w-11', knob: 'h-5 w-5', on: 'translate-x-5 rtl:-translate-x-5' })}
    </label>
  );
});

export default GiftToggle;
