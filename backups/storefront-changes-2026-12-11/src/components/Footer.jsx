import React, { useState } from 'react';
import { Link } from 'react-router-dom';
import { Mail, Loader2, CheckCircle2, Banknote, Truck, Facebook, Instagram, Youtube, Linkedin, Twitter, Send, Music2, Pin, Ghost, Phone, MapPin, Landmark, CreditCard, Wallet, FileX2 } from 'lucide-react';
import bagLogo from '../data/trend_gr_bag_icon.svg';
import { useAuth } from '../context/AuthContext';
import api, { getErrorMessage, getServerMessage } from '../services/api';
import useLanguage from '../i18n/useLanguage';
import { useSiteSettings, useStoreInfo } from '../settings/SiteSettingsContext';
import { getImageUrl } from '../utils/product';
import { PluginSlot } from '../plugins';
import { WhatsAppIcon, whatsappLink } from './BrandIcons';
import { logoWidthFor } from './BrandLogo';
import { usePaymentOptions, methodKey } from '../utils/payments';
import { adsenseClientOf, openCookieSettings } from '../utils/adsense';

// Social profiles (Admin > Appearance > Footer)
const SOCIAL = [
  ['facebook', Facebook, 'Facebook'], ['instagram', Instagram, 'Instagram'], ['tiktok', Music2, 'TikTok'],
  ['x', Twitter, 'X'], ['youtube', Youtube, 'YouTube'], ['linkedin', Linkedin, 'LinkedIn'],
  ['pinterest', Pin, 'Pinterest'], ['telegram', Send, 'Telegram'], ['snapchat', Ghost, 'Snapchat'],
];

function FooterLink({ link, className }) {
  if (/^(https?:|mailto:|tel:)/i.test(link.to)) {
    return <a href={link.to} className={className} {...(link.newTab ? { target: '_blank', rel: 'noopener noreferrer' } : {})}>{link.text}</a>;
  }
  return <Link to={link.to} className={className} {...(link.newTab ? { target: '_blank' } : {})}>{link.text}</Link>;
}

const SHOP_LINKS = [
  { to: '/shop', label: 'footer.allProducts' },
  { to: '/offers', label: 'footer.offersDeals' },
  { to: '/shop?sort=newest', label: 'footer.newArrivals' },
  { to: '/shop?sort=popular', label: 'footer.bestSelling' },
  { to: '/shop?sort=rating', label: 'footer.topRated' },
];

const CARE_LINKS = [
  { to: '/orders', label: 'footer.trackOrder' },
  { to: '/faq', label: 'footer.shippingInfo' },
  { to: '/faq#payments', label: 'footer.paymentProtection' },
  { to: '/contact', label: 'footer.helpReturns' },
];

// Payment methods the checkout offers (Admin > Payments)
const PAYMENT_ICONS = { cash: Banknote, bank_transfer: Landmark, stripe: CreditCard, paypal: Wallet, mollie: CreditCard };

// Required on every page in Germany: imprint, privacy, terms, withdrawal policy, and the
// withdrawal function ("Withdraw from contract", § 356a BGB), which must stand out
const LEGAL_LINKS = [
  { to: '/imprint', label: 'footer.imprint' },
  { to: '/privacy', label: 'footer.privacy' },
  { to: '/terms', label: 'footer.terms' },
  { to: '/withdrawal', label: 'footer.withdrawalPolicy' },
];

// Footer newsletter sign-up (POST /api/newsletter)
function NewsletterForm() {
  const { t } = useLanguage();
  const [email, setEmail] = useState('');
  const [state, setState] = useState({ status: 'idle', message: '' }); // idle | sending | done | error

  async function handleSubmit(e) {
    e.preventDefault();
    if (!/^\S+@\S+\.\S+$/.test(email.trim())) {
      setState({ status: 'error', message: t('validation.email') });
      return;
    }
    setState({ status: 'sending', message: '' });
    try {
      const res = await api.post('/api/newsletter', { email: email.trim() });
      setState({ status: 'done', message: getServerMessage(res.data, t('footer.newsletterDone')) });
      setEmail('');
    } catch (err) {
      setState({ status: 'error', message: getErrorMessage(err) });
    }
  }

  return (
    <form className="mt-5 max-w-xs" onSubmit={handleSubmit} noValidate>
      <label htmlFor="newsletter-email" className="text-xs font-bold text-white block mb-2">
        {t('footer.newsletterLabel')}
      </label>
      <div className="flex gap-2">
        <div className="relative flex-1">
          <Mail className="input-icon start-3" aria-hidden="true" />
          <input
            id="newsletter-email"
            type="email"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            autoComplete="email"
            placeholder="you@example.com"
            aria-describedby="newsletter-status"
            className="input-with-icon ps-9 py-2 text-xs bg-white/10 border-white/10 text-white focus:border-primary-400"
          />
        </div>
        <button type="submit" className="btn-primary btn-sm" disabled={state.status === 'sending'}>
          {state.status === 'sending' ? <Loader2 className="w-3.5 h-3.5 animate-spin" aria-label={t('common.sending')} /> : t('footer.join')}
        </button>
      </div>
      <p id="newsletter-status" className="mt-2 min-h-4 text-[11px]" aria-live="polite">
        {state.status === 'done' && <span className="inline-flex items-center gap-1 text-emerald-400"><CheckCircle2 className="w-3.5 h-3.5" aria-hidden="true" /> {state.message}</span>}
        {state.status === 'error' && <span className="text-rose-300">{state.message}</span>}
      </p>
    </form>
  );
}

export default function Footer() {
  const { user } = useAuth();
  const { t, text } = useLanguage();
  const { settings } = useSiteSettings();
  const store = useStoreInfo();
  const f = settings.footer;
  const { branding } = settings;
  const logoHeight = Math.min(64, branding.logoHeight || 40);
  const logoWidth = logoWidthFor(branding, logoHeight);
  const socials = SOCIAL.filter(([key]) => settings.social[key]);
  const extraLinks = (f.links || []).map((link) => ({ to: link.url, text: text(link.label), newTab: link.newTab }));
  const { options: payments } = usePaymentOptions();
  const methods = payments?.methods || [];
  const adsense = Boolean(adsenseClientOf(settings));
  const whatsapp = whatsappLink(store.whatsapp);

  const companyLinks = [
    { to: '/about', label: 'footer.aboutUs' },
    { to: '/contact', label: 'footer.contactUs' },
    user ? { to: '/profile', label: 'nav.myAccount' } : { to: '/login', label: 'nav.signIn' },
    user ? { to: '/orders', label: 'nav.myOrders' } : { to: '/register', label: 'footer.createAccount' },
    { to: '/wishlist', label: 'nav.wishlist' },
  ];

  const column = (title, links, span) => (
    <nav className={span} aria-label={title}>
      <h2 className="text-xs font-extrabold uppercase tracking-wider text-white mb-3">{title}</h2>
      <ul className="space-y-2 text-xs">
        {links.map((link) => (
          <li key={link.text || link.label}>
            <FooterLink link={{ ...link, text: link.text || t(link.label) }} className="link-muted" />
          </li>
        ))}
      </ul>
    </nav>
  );

  return (
    <footer className="render-later bg-[var(--footer-bg,var(--color-secondary))] text-slate-300 mt-8 pb-20 sm:pb-0">
      <PluginSlot name="footer.top" />
      <div className="container-page py-12 grid grid-cols-1 md:grid-cols-2 lg:grid-cols-12 gap-8">
        {/* Brand Column */}
        <div className="lg:col-span-4">
          <Link to="/" className="flex items-center gap-2 w-fit">
            {branding.logo ? (
              <img src={getImageUrl(branding.logo)} alt="" width={logoWidth} height={logoWidth ? logoHeight : undefined} style={{ height: logoHeight }} className="w-auto max-w-[12rem] rounded bg-white/95 object-contain p-1" />
            ) : (
              <div className="logo-mark bg-white p-0.5">
                <img src={bagLogo} alt="" className="w-full h-full" />
              </div>
            )}
            {(branding.showName || !branding.logo) && (
              <div className="text-xl font-extrabold text-white">
                {branding.siteName?.trim() || <>Trend<span className="text-primary-400">Jr</span></>}
              </div>
            )}
          </Link>
          <p className="mt-3 text-xs text-slate-400 leading-relaxed max-w-xs whitespace-pre-line">
            {text(f.about) || t('footer.about')}
          </p>

          {socials.length > 0 && f.showSocial && (
            <ul className="mt-4 flex flex-wrap gap-2" aria-label={t('footer.followUs', { defaultValue: 'Follow us' })}>
              {socials.map(([key, Icon, label]) => (
                <li key={key}>
                  <a href={settings.social[key]} target="_blank" rel="noopener noreferrer" aria-label={label} title={label} className="grid h-9 w-9 place-items-center rounded-full bg-white/10 text-slate-200 transition-colors hover:bg-primary-500 hover:text-white">
                    <Icon className="h-4 w-4" aria-hidden="true" />
                  </a>
                </li>
              ))}
            </ul>
          )}

          {f.showNewsletter && <NewsletterForm />}
        </div>

        {f.showShopLinks && column(t('footer.shop'), SHOP_LINKS, 'lg:col-span-2')}
        {f.showCareLinks && column(t('footer.customerCare'), CARE_LINKS, 'lg:col-span-2')}
        {extraLinks.length > 0 && column(text(f.linksTitle) || t('footer.links', { defaultValue: 'Links' }), extraLinks, 'lg:col-span-2')}

        <div className="lg:col-span-2">
          {f.showCompanyLinks && column(t('footer.companyAccount'), companyLinks, '')}
          <ul className="mt-3 space-y-1.5 text-xs text-slate-400">
            {store.email && <li><a href={`mailto:${store.email}`} className="inline-flex items-center gap-1.5 link-muted"><Mail className="h-3.5 w-3.5" aria-hidden="true" />{store.email}</a></li>}
            {store.phone && <li><a href={`tel:${store.phone.replace(/[^\d+]/g, '')}`} className="inline-flex items-center gap-1.5 link-muted" dir="ltr"><Phone className="h-3.5 w-3.5" aria-hidden="true" />{store.phone}</a></li>}
            {whatsapp && <li><a href={whatsapp} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1.5 link-muted"><WhatsAppIcon size={14} />{t('footer.whatsapp')}</a></li>}
            {store.address && <li className="inline-flex items-start gap-1.5"><MapPin className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />{store.mapUrl ? <a href={store.mapUrl} target="_blank" rel="noopener noreferrer" className="link-muted">{store.address}</a> : store.address}</li>}
          </ul>
        </div>
      </div>

      <div className="border-t border-white/10">
        <nav aria-label={t('footer.legal')} className="container-page flex flex-wrap items-center justify-center gap-x-4 gap-y-2 pt-4 text-xs sm:justify-start">
          <Link to="/withdrawal#withdraw" className="inline-flex items-center gap-1.5 rounded-full border border-white/40 bg-white/10 px-3 py-1.5 font-bold text-white transition-colors hover:bg-white hover:text-secondary">
            <FileX2 className="h-3.5 w-3.5" aria-hidden="true" /> {t('footer.withdraw')}
          </Link>
          {LEGAL_LINKS.map((link) => <Link key={link.to} to={link.to} className="link-muted">{t(link.label)}</Link>)}
          {adsense && <button type="button" onClick={() => openCookieSettings(settings)} className="link-muted">{t('footer.cookieSettings')}</button>}
        </nav>
        <div className="container-page py-4 flex flex-col sm:flex-row items-center justify-between gap-2 text-[11px] text-slate-400">
          <div>{text(f.copyright) ? text(f.copyright).replace('{{year}}', new Date().getFullYear()) : t('footer.copyright', { year: new Date().getFullYear() })}</div>
          <PluginSlot name="footer.bottom" />
          {f.showPayments && <ul className="flex flex-wrap items-center justify-center gap-2" aria-label={t('footer.paymentDelivery')}>
            {methods.map(({ id }) => {
              const Icon = PAYMENT_ICONS[id] || CreditCard;
              return (
                <li key={id} className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-white/10 text-slate-200 font-semibold">
                  <Icon className="w-3.5 h-3.5" aria-hidden="true" /> {t(`payment.short.${methodKey(id)}`)}
                </li>
              );
            })}
            <li className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-white/10 text-slate-200 font-semibold">
              <Truck className="w-3.5 h-3.5" aria-hidden="true" /> {t('footer.freeShipping')}
            </li>
          </ul>}
        </div>
      </div>
    </footer>
  );
}
