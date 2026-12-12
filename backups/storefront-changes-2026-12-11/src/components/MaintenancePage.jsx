import React from 'react';
import { Link } from 'react-router-dom';
import { Wrench } from 'lucide-react';
import BrandLogo from './BrandLogo';
import useLanguage from '../i18n/useLanguage';
import { useSiteSettings, useStoreInfo } from '../settings/SiteSettingsContext';

// Shown to shoppers while maintenance mode is on (Admin > Appearance > Advanced).
// Admins keep browsing the store normally and see MaintenanceNotice instead.
export default function MaintenancePage() {
  const { t, text } = useLanguage();
  const { settings } = useSiteSettings();
  const store = useStoreInfo();
  const message = text(settings.advanced.maintenanceMessage) || t('maintenance.text');
  return (
    <main className="grid min-h-screen place-items-center bg-surface px-4 py-12">
      <div className="card w-full max-w-lg p-8 text-center">
        <div className="flex justify-center"><BrandLogo /></div>
        <span className="mx-auto mt-6 grid h-14 w-14 place-items-center rounded-2xl bg-primary-50 text-primary-600">
          <Wrench className="h-7 w-7" aria-hidden="true" />
        </span>
        <h1 className="mt-4 text-2xl font-black text-secondary">{t('maintenance.title')}</h1>
        <p className="mt-3 whitespace-pre-line text-sm leading-7 text-slate-600">{message}</p>
        {store.email && <a href={`mailto:${store.email}`} className="link-primary mt-5 inline-block text-sm">{store.email}</a>}
        <p className="mt-6 text-xs text-slate-400"><Link to="/login" className="hover:text-primary-600">{t('maintenance.staff')}</Link></p>
      </div>
    </main>
  );
}

export function MaintenanceNotice() {
  const { t } = useLanguage();
  return (
    <div className="bg-amber-400 px-4 py-1.5 text-center text-xs font-bold text-amber-950" role="status">
      {t('maintenance.adminNote')} <Link to="/admin/appearance" className="underline">{t('maintenance.change')}</Link>
    </div>
  );
}
