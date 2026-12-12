import React from 'react';
import { Loader2 } from 'lucide-react';

// The look the Google and Facebook sign-in buttons share: Google's own button (drawn by
// Google, "outline" style) and the Facebook button made to match it. Also the placeholder
// while Google's button loads, and the preview in Admin > Sign-in & services.

export function GoogleLogo({ className = 'h-[18px] w-[18px]' }) {
  return (
    <svg viewBox="0 0 48 48" className={className} aria-hidden="true">
      <path fill="#FFC107" d="M43.6 20.5H42V20H24v8h11.3C33.7 32.7 29.2 36 24 36c-6.6 0-12-5.4-12-12s5.4-12 12-12c3.1 0 5.8 1.2 7.9 3.1l5.7-5.7C34 6.1 29.3 4 24 4 12.9 4 4 12.9 4 24s8.9 20 20 20 20-8.9 20-20c0-1.3-.1-2.4-.4-3.5z" />
      <path fill="#FF3D00" d="M6.3 14.7l6.6 4.8C14.7 15.1 19 12 24 12c3.1 0 5.8 1.2 7.9 3.1l5.7-5.7C34 6.1 29.3 4 24 4 16.3 4 9.7 8.3 6.3 14.7z" />
      <path fill="#4CAF50" d="M24 44c5.2 0 9.9-2 13.4-5.2l-6.2-5.2C29.2 35.1 26.7 36 24 36c-5.2 0-9.6-3.3-11.3-7.9l-6.5 5C9.5 39.6 16.2 44 24 44z" />
      <path fill="#1976D2" d="M43.6 20.5H42V20H24v8h11.3c-.8 2.2-2.2 4.2-4.1 5.6l6.2 5.2C37 39.2 44 34 44 24c0-1.3-.1-2.4-.4-3.5z" />
    </svg>
  );
}

export function FacebookLogo({ className = 'h-5 w-5' }) {
  return (
    <svg viewBox="0 0 24 24" className={`${className} text-[#1877f2]`} aria-hidden="true" fill="currentColor">
      <path d="M24 12.07C24 5.4 18.63 0 12 0S0 5.4 0 12.07C0 18.1 4.39 23.1 10.13 24v-8.44H7.08v-3.49h3.05V9.41c0-3.02 1.79-4.69 4.53-4.69 1.31 0 2.68.24 2.68.24v2.97h-1.51c-1.49 0-1.96.93-1.96 1.89v2.25h3.33l-.53 3.49h-2.8V24C19.61 23.1 24 18.1 24 12.07z" />
    </svg>
  );
}

// Google's button shapes, following the store's button shape (Admin > Appearance)
export const googleShape = (buttonShape) => (buttonShape === 'pill' ? 'pill' : 'rectangular');
const RADIUS = { pill: 'rounded-full', rectangular: 'rounded' };

// "Last used" on the method this device signed in with last time
export function LastUsedBadge({ label }) {
  return (
    <span className="pointer-events-none absolute -top-2 end-3 z-10 rounded-full bg-primary-500 px-2 py-0.5 text-[10px] font-bold leading-4 text-white shadow-sm">
      {label}
    </span>
  );
}

// provider: 'google' | 'facebook'. Rendered as a <button> when onClick is given.
export default function SocialButtonFace({ provider, label, shape = 'rectangular', busy = false, onClick, disabled = false, className = '', ...rest }) {
  const Tag = onClick ? 'button' : 'div';
  const logo = busy
    ? <Loader2 className="h-[18px] w-[18px] animate-spin text-slate-500" aria-hidden="true" />
    : provider === 'google' ? <GoogleLogo /> : <FacebookLogo />;
  return (
    <Tag
      {...(onClick ? { type: 'button', onClick, disabled } : { 'aria-hidden': true })}
      {...rest}
      className={`relative flex h-10 w-full items-center justify-center border border-[#dadce0] bg-white px-10 text-sm font-medium text-[#3c4043] transition-colors ${RADIUS[shape] || RADIUS.rectangular} ${
        onClick ? 'hover:border-[#d2e3fc] hover:bg-[#f8faff] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#1877f2] disabled:cursor-not-allowed disabled:opacity-60' : ''
      } ${className}`}
    >
      <span className="absolute start-3 top-1/2 grid -translate-y-1/2 place-items-center">{logo}</span>
      <span className="truncate">{label}</span>
    </Tag>
  );
}
