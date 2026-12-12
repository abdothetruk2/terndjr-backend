import React, { lazy, Suspense, useEffect, useRef } from 'react';
import { BrowserRouter, Routes, Route, Navigate, Outlet, Link, useLocation, useParams } from 'react-router-dom';

import Header from './components/Header';
import Footer from './components/Footer';
import MobileBottomNav from './components/MobileBottomNav';
import AdminRoute, { FullPageSpinner } from './components/admin/AdminRoute';
import RequireAuth from './components/RequireAuth';
import ErrorBoundary from './components/ErrorBoundary';
import { ConfirmProvider } from './components/admin/ConfirmDialog';
import { AuthProvider } from './context/AuthContext';
import { CartProvider } from './context/CartContext';
import { WishlistProvider } from './context/WishlistContext';
import { ToastProvider } from './context/ToastContext';
import { useTranslation } from 'react-i18next';
import i18n from './i18n';
import { detectLanguage } from './i18n/languages';
import { useAlternateLinks } from './i18n/seo';
import { SiteSettingsProvider, useSiteSettings } from './settings/SiteSettingsContext';
import MaintenancePage, { MaintenanceNotice } from './components/MaintenancePage';
import { useAuth } from './context/AuthContext';
import useLanguage from './i18n/useLanguage';
import { PluginSlot, PluginPage, PLUGIN_ROUTES } from './plugins';
import WelcomeCoupon from './components/WelcomeCoupon';
import { useAdSense } from './utils/adsense';
import { afterFirstInteraction } from './utils/welcomeCoupon';

// The homepage is part of the main bundle; every other page is downloaded when
// it's first opened (the common ones are fetched in the background, see below).
import HomePage from '../pages/Homepage';

// After a new deploy, an open tab may ask for a page file that no longer exists:
// reload once to get the new version instead of failing.
const RELOAD_KEY = 'trendjr_chunk_reload';
function lazyPage(load) {
  return lazy(() => load().catch((error) => {
    const last = Number(sessionStorage.getItem(RELOAD_KEY)) || 0;
    if (Date.now() - last > 10000) {
      sessionStorage.setItem(RELOAD_KEY, String(Date.now()));
      window.location.reload();
      return new Promise(() => {}); // keep the loading state until the page reloads
    }
    throw error;
  }));
}

const load = {
  shop: () => import('../pages/ShopPage'),
  category: () => import('../pages/CategoryPage'),
  product: () => import('../pages/ProductPage'),
  search: () => import('../pages/SearchPage'),
  cart: () => import('../pages/CartPage'),
};
const ShopPage = lazyPage(load.shop);
const CategoryPage = lazyPage(load.category);
const ProductPage = lazyPage(load.product);
const SearchPage = lazyPage(load.search);
const CartPage = lazyPage(load.cart);
const OffersPage = lazyPage(() => import('../pages/OffersPage'));
const WishlistPage = lazyPage(() => import('../pages/WishlistPage'));
const CheckoutPage = lazyPage(() => import('../pages/CheckoutPage'));
const LoginPage = lazyPage(() => import('../pages/LoginPage'));
const RegisterPage = lazyPage(() => import('../pages/RegisterPage'));
const ProfilePage = lazyPage(() => import('../pages/ProfilePage'));
const OrdersPage = lazyPage(() => import('../pages/OrdersPage'));
const OrderDetailPage = lazyPage(() => import('../pages/OrderDetailPage'));
const AboutPage = lazyPage(() => import('../pages/AboutPage'));
const ContactPage = lazyPage(() => import('../pages/ContactPage'));
const FAQPage = lazyPage(() => import('../pages/FAQPage'));
const LegalPage = lazyPage(() => import('../pages/LegalPage'));
const NotFoundPage = lazyPage(() => import('../pages/NotFoundPage'));

// Admin dashboard: loaded only when an admin opens it, so shoppers never download it
const AdminLayout = lazyPage(() => import('./components/admin/AdminLayout'));
const AdminDashboardPage = lazyPage(() => import('../pages/admin/AdminDashboardPage'));
const AdminProductsPage = lazyPage(() => import('../pages/admin/AdminProductsPage'));
const AdminProductFormPage = lazyPage(() => import('../pages/admin/AdminProductFormPage'));
const AdminInventoryPage = lazyPage(() => import('../pages/admin/AdminInventoryPage'));
const AdminCategoriesPage = lazyPage(() => import('../pages/admin/AdminCategoriesPage'));
const AdminOrdersPage = lazyPage(() => import('../pages/admin/AdminOrdersPage'));
const AdminCustomersPage = lazyPage(() => import('../pages/admin/AdminCustomersPage'));
const AdminCouponsPage = lazyPage(() => import('../pages/admin/AdminCouponsPage'));
const AdminSettingsPage = lazyPage(() => import('../pages/admin/AdminSettingsPage'));
const AdminAppearancePage = lazyPage(() => import('../pages/admin/AdminAppearancePage'));
const AdminImportPage = lazyPage(() => import('../pages/admin/AdminImportPage'));
const AdminBulkUrlImportPage = lazyPage(() => import('../pages/admin/AdminBulkUrlImportPage'));
const AdminMediaPage = lazyPage(() => import('../pages/admin/AdminMediaPage'));
const AdminPluginsPage = lazyPage(() => import('../pages/admin/AdminPluginsPage'));
const AdminIntegrationsPage = lazyPage(() => import('../pages/admin/AdminIntegrationsPage'));
const AdminLocalizationPage = lazyPage(() => import('../pages/admin/AdminLocalizationPage'));
const AdminPaymentsPage = lazyPage(() => import('../pages/admin/AdminPaymentsPage'));

// Once the visitor scrolls or taps (and the browser is idle), fetch the pages people open
// most, so going there is instant. Not before: the first page has the bandwidth to itself.
function usePreloadCommonPages() {
  useEffect(() => {
    const run = () => Object.values(load).forEach((fetchPage) => fetchPage().catch(() => {}));
    const idle = 'requestIdleCallback' in window;
    let id = null;
    const cancelWait = afterFirstInteraction(() => {
      id = idle ? window.requestIdleCallback(run, { timeout: 3000 }) : setTimeout(run, 1000);
    });
    return () => {
      cancelWait();
      if (id !== null) (idle ? window.cancelIdleCallback(id) : clearTimeout(id));
    };
  }, []);
}

// Shown in the page area (header and footer stay) while a page's code downloads
function PageLoading() {
  const { t } = useTranslation();
  return (
    <div className="container-page py-8" role="status">
      <span className="sr-only">{t('app.loadingPage')}</span>
      <div className="h-7 w-56 max-w-full animate-pulse rounded-lg bg-slate-200" aria-hidden="true" />
      <div className="mt-3 h-4 w-80 max-w-full animate-pulse rounded bg-slate-100" aria-hidden="true" />
      <div className="mt-8 grid grid-cols-2 gap-3 sm:gap-4" aria-hidden="true">
        {Array.from({ length: 8 }, (_, i) => <div key={i} className="aspect-square animate-pulse rounded-2xl bg-slate-100" />)}
      </div>
    </div>
  );
}

// Start every new page at the top (otherwise a product opens wherever the list was scrolled)
function ScrollToTop() {
  const { pathname } = useLocation();

  useEffect(() => {
    window.scrollTo({ top: 0, left: 0, behavior: 'instant' });
  }, [pathname]);

  return null;
}

// Shoppers only get the languages turned on in Admin > Currency & language. A visitor who
// hasn't picked one follows the store's main language (or their browser's, when detection is
// on), also after it was changed in the dashboard. (Same rules as at start-up: detectLanguage.)
function useLanguageGuard() {
  const { settings } = useSiteSettings();
  const { lang } = useLanguage();
  const { languages, defaultLanguage, detectLanguage: detect } = settings.localization;
  const tried = useRef(null);
  const offered = (languages || []).join(',');
  useEffect(() => {
    const wanted = detectLanguage({ languages: offered ? offered.split(',') : null, defaultLanguage, detectLanguage: detect });
    if (wanted === lang) { tried.current = null; return; }
    if (tried.current === wanted) return; // asked already (its texts may not load)
    tried.current = wanted;
    i18n.changeLanguage(wanted);
  }, [offered, defaultLanguage, detect, lang]);
}

// Other names of the legal pages (German ones, common ones); keeps ?query and #section
function Alias({ to, hash: forcedHash }) {
  const { search, hash } = useLocation();
  return <Navigate to={`${to}${search}${forcedHash || hash}`} replace />;
}
const LEGAL_ALIASES = [
  ['/datenschutz', '/privacy'], ['/privacy-policy', '/privacy'], ['/datenschutzerklaerung', '/privacy'],
  ['/agb', '/terms'], ['/terms-of-service', '/terms'], ['/terms-and-conditions', '/terms'],
  ['/impressum', '/imprint'], ['/legal-notice', '/imprint'],
  ['/widerruf', '/withdrawal'], ['/widerrufsbelehrung', '/withdrawal'], ['/vertrag-widerrufen', '/withdrawal', '#withdraw'],
  ['/data-deletion', '/privacy', '#data-deletion'],
];

// Header, footer and phone navigation around every store page
function StoreLayout() {
  const { pathname } = useLocation();
  const { settings } = useSiteSettings();
  const { user, checking: authLoading } = useAuth();
  const { preview } = useSiteSettings();
  usePreloadCommonPages();
  useAlternateLinks(settings.localization);
  useLanguageGuard();
  useAdSense({ pathname, settings, isAdmin: user?.role === 'admin', preview });

  // Maintenance mode: shoppers see a notice; admins (and the sign-in page) work as usual
  const maintenance = settings.advanced.maintenance;
  const isAdmin = user?.role === 'admin';
  if (maintenance && !isAdmin && !authLoading && pathname !== '/login') return <MaintenancePage />;

  return (
    <div className="min-h-screen flex flex-col">

      {maintenance && isAdmin && <MaintenanceNotice />}

      <PluginSlot name="store.top" />

      <Header />

      <div className="flex-1">
        <ErrorBoundary resetKey={pathname}>
          <Suspense fallback={<PageLoading />}>
            <Outlet />
          </Suspense>
        </ErrorBoundary>
      </div>

      <PluginSlot name="store.bottom" />

      <Footer />

      <MobileBottomNav />

      <PluginSlot name="store.overlay" />
      <WelcomeCoupon />

    </div>
  );
}

function AdminShell() {
  const { t } = useTranslation();
  return (
    <AdminRoute>
      <ErrorBoundary>
        <Suspense fallback={<FullPageSpinner label={t('app.loadingDashboard')} />}>
          <AdminLayout />
        </Suspense>
      </ErrorBoundary>
    </AdminRoute>
  );
}

// A fresh form for every product (and for "new"), so no state carries over
function ProductFormRoute() {
  const { id } = useParams();
  return <AdminProductFormPage key={id || 'new'} />;
}

function AdminNotFound() {
  const { t } = useTranslation();
  return (
    <div className="card mx-auto max-w-lg p-8 text-center">
      <h1 className="text-xl font-black text-secondary">{t('notFound.title')}</h1>
      <p className="mt-2 text-sm text-slate-500">{t('app.adminNotFound')}</p>
      <Link to="/admin" className="btn-primary mt-6">{t('app.backToDashboard')}</Link>
    </div>
  );
}

export default function App() {
  return (
    <BrowserRouter>
      <SiteSettingsProvider>
      <AuthProvider>
      <CartProvider>
      <WishlistProvider>
      <ToastProvider>
      <ConfirmProvider>

      <ScrollToTop />

      <Routes>

        <Route element={<StoreLayout />}>

          {/* Main */}
          <Route path="/" element={<HomePage />} />

          {/* Products */}
          <Route path="/shop" element={<ShopPage />} />
          <Route path="/products" element={<Navigate to="/shop" replace />} />
          <Route path="/category/:id" element={<CategoryPage />} />
          <Route path="/product/:id/:slug?" element={<ProductPage />} />
          <Route path="/search" element={<SearchPage />} />
          <Route path="/offers" element={<OffersPage />} />

          {/* Shopping */}
          <Route path="/cart" element={<CartPage />} />
          <Route path="/wishlist" element={<WishlistPage />} />
          <Route path="/checkout" element={<RequireAuth><CheckoutPage /></RequireAuth>} />

          {/* Authentication */}
          <Route path="/login" element={<LoginPage />} />
          <Route path="/register" element={<RegisterPage />} />

          {/* User (signed in only) */}
          <Route path="/profile" element={<RequireAuth><ProfilePage /></RequireAuth>} />
          <Route path="/orders" element={<RequireAuth><OrdersPage /></RequireAuth>} />
          <Route path="/orders/:id" element={<RequireAuth><OrderDetailPage /></RequireAuth>} />

          {/* Information */}
          <Route path="/about" element={<AboutPage />} />
          <Route path="/contact" element={<ContactPage />} />
          <Route path="/faq" element={<FAQPage />} />

          {/* Legal (texts: src/legal; details: Admin > Appearance > Store info) */}
          <Route path="/privacy" element={<LegalPage doc="privacy" />} />
          <Route path="/terms" element={<LegalPage doc="terms" />} />
          <Route path="/imprint" element={<LegalPage doc="imprint" />} />
          <Route path="/withdrawal" element={<LegalPage doc="withdrawal" />} />
          {LEGAL_ALIASES.map(([from, to, hash]) => <Route key={from} path={from} element={<Alias to={to} hash={hash} />} />)}

          {/* Pages added by plugins (src/plugins/<name>, "routes") */}
          {PLUGIN_ROUTES.map(({ path, plugin, Component }) => (
            <Route key={`${plugin.name}:${path}`} path={path} element={<PluginPage plugin={plugin} Component={Component} NotFound={NotFoundPage} />} />
          ))}

          {/* Anything else */}
          <Route path="*" element={<NotFoundPage />} />

        </Route>

        {/* Admin dashboard (admins only; the API checks the role on every request too) */}
        <Route path="/admin" element={<AdminShell />}>
          <Route index element={<AdminDashboardPage />} />
          <Route path="products" element={<AdminProductsPage />} />
          <Route path="products/new" element={<ProductFormRoute />} />
          <Route path="products/:id/edit" element={<ProductFormRoute />} />
          <Route path="inventory" element={<AdminInventoryPage />} />
          <Route path="categories" element={<AdminCategoriesPage />} />
          <Route path="orders" element={<AdminOrdersPage />} />
          <Route path="customers" element={<AdminCustomersPage />} />
          <Route path="coupons" element={<AdminCouponsPage />} />
          <Route path="payments" element={<AdminPaymentsPage />} />
          <Route path="settings" element={<AdminSettingsPage />} />
          <Route path="appearance" element={<AdminAppearancePage />} />
          <Route path="import" element={<AdminImportPage />} />
          <Route path="import-urls" element={<AdminBulkUrlImportPage />} />
          <Route path="media" element={<AdminMediaPage />} />
          <Route path="plugins" element={<AdminPluginsPage />} />
          <Route path="integrations" element={<AdminIntegrationsPage />} />
          <Route path="localization" element={<AdminLocalizationPage />} />
          <Route path="plugins/:name" element={<AdminPluginsPage />} />
          <Route path="*" element={<AdminNotFound />} />
        </Route>

      </Routes>

      </ConfirmProvider>
      </ToastProvider>
      </WishlistProvider>
      </CartProvider>
      </AuthProvider>
      </SiteSettingsProvider>
    </BrowserRouter>
  );
}
