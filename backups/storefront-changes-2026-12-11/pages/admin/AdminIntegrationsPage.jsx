import React, { useCallback, useEffect, useState } from "react";
import { AlertTriangle, Bot, CheckCircle2, ExternalLink, Eye, FileText, FlaskConical, Languages, Loader2, Megaphone, Save, ShoppingBag, Undo2, UserPlus, XCircle } from "lucide-react";
import api, { API_URL, getErrorMessage } from "../../src/services/api";
import { PageHeader, Panel, Toggle, Field, ErrorState } from "../../src/components/admin/AdminUI";
import { useToast } from "../../src/context/ToastContext";
import useLanguage from "../../src/i18n/useLanguage";
import { useSiteSettings } from "../../src/settings/SiteSettingsContext";
import { mergeSettings } from "../../src/settings/theme";
import { resetTranslationStatus } from "../../src/components/admin/TranslationEditor";
import { resetGoogleSearchStatus } from "../../src/components/admin/googleSearch";
import SocialButtonFace, { FacebookLogo, GoogleLogo, googleShape } from "../../src/components/SocialButtonFace";
import { ServiceStatus as StatusBadge, CopyValue, Steps, SecretInput, ExternalLinkText, isMask } from "../../src/components/admin/ServiceParts";
import { isAdsenseClient, adsTxtLine } from "../../src/utils/adsense";
import { SITE } from "../../src/config/site";
import MailPanel from "../../src/components/admin/MailPanel";

// Admin > Sign-in & services: Google and Facebook sign-in, new accounts, order emails, DeepL
// translation, Google search for product photos and pages (Serper.dev or SerpApi), the Apify
// token, Shopify, Google AdSense, and the addresses Google, Meta and AdSense ask for.
// Saved in settings.auth, settings.integrations and settings.mail (PUT /api/admin/settings).
// Secrets (the Facebook App Secret, the email password or API key, the DeepL, search and Apify
// keys) come back as "••••••"; sending that back keeps them.

const pick = (s) => ({ auth: s.auth, integrations: s.integrations, mail: s.mail });
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

const GoogleIcon = () => <GoogleLogo className="h-6 w-6" />;
const FacebookIcon = () => <FacebookLogo className="h-6 w-6" />;

// The sign-in page's buttons as shoppers will see them with these settings
function SignInPreview({ google, facebook, shape }) {
  const { t } = useLanguage("admin");
  return (
    <div className="mx-auto max-w-[400px] space-y-3 rounded-2xl border border-dashed border-slate-200 bg-slate-50/70 p-5">
      {google && <SocialButtonFace provider="google" shape={shape} label={t("auth.googleSignin", { ns: "common" })} />}
      {facebook && <SocialButtonFace provider="facebook" shape={shape} label={t("auth.facebookSignin", { ns: "common" })} />}
      {(google || facebook) && (
        <div className="flex items-center gap-3 text-[10px] font-bold uppercase tracking-wider text-slate-400" aria-hidden="true">
          <span className="h-px flex-1 bg-slate-200" />{t("auth.or", { ns: "common" })}<span className="h-px flex-1 bg-slate-200" />
        </div>
      )}
      <div className="space-y-2" aria-hidden="true">
        <div className="h-10 rounded-xl border border-slate-200 bg-white" />
        <div className="h-10 rounded-xl border border-slate-200 bg-white" />
        <div className="h-10 rounded-xl bg-primary-500/90" />
      </div>
      {!google && !facebook && <p className="text-center text-xs font-semibold text-slate-500">{t("integrations.preview.none")}</p>}
    </div>
  );
}

export default function AdminIntegrationsPage() {
  const { t, locale } = useLanguage("admin");
  const toast = useToast();
  const site = useSiteSettings();
  const [saved, setSaved] = useState(null);
  const [draft, setDraft] = useState(null);
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const [translation, setTranslation] = useState(null); // GET /api/admin/translate/status
  const [mailStatus, setMailStatus] = useState(null); // GET /api/admin/mail
  const [test, setTest] = useState({ busy: false, result: null, error: "" });
  const [searchStatus, setSearchStatus] = useState(null); // GET /api/admin/google-search/status
  const [searchTest, setSearchTest] = useState({ busy: false, result: null, error: "" });
  const [shopTest, setShopTest] = useState({ busy: false, result: null, error: "" });
  const [apifyStatus, setApifyStatus] = useState(null); // GET /api/admin/apify/status
  const [apifyTest, setApifyTest] = useState({ busy: false, result: null, error: "" });
  const [adsTxt, setAdsTxt] = useState({ busy: false, found: null }); // found: true | false | null (not checked)

  const load = useCallback(async () => {
    setError("");
    try {
      const [settings, status, mail, search, apify] = await Promise.all([
        api.get("/api/admin/settings"),
        api.get("/api/admin/translate/status").catch(() => ({ data: null })),
        api.get("/api/admin/mail").catch(() => ({ data: null })),
        api.get("/api/admin/google-search/status").catch(() => ({ data: null })),
        api.get("/api/admin/apify/status").catch(() => ({ data: null })),
      ]);
      const value = pick(mergeSettings(settings.data));
      setSaved(value);
      setDraft(value);
      setTranslation(status.data);
      setMailStatus(mail.data);
      setSearchStatus(search.data);
      setApifyStatus(apify.data);
    } catch (err) {
      setError(getErrorMessage(err));
    }
  }, []);
  useEffect(() => { load(); }, [load]);

  const dirty = saved && draft && !same(saved, draft);
  const setAuth = (patch) => setDraft((d) => ({ ...d, auth: { ...d.auth, ...patch } }));
  const setKey = (deeplApiKey) => { setDraft((d) => ({ ...d, integrations: { ...d.integrations, deeplApiKey } })); setTest({ busy: false, result: null, error: "" }); };

  async function save() {
    setSaving(true);
    try {
      const res = await api.put("/api/admin/settings", draft);
      const value = pick(mergeSettings(res.data));
      setSaved(value);
      setDraft(value);
      resetTranslationStatus();
      resetGoogleSearchStatus();
      api.get("/api/admin/translate/status").then((r) => setTranslation(r.data)).catch(() => {});
      api.get("/api/admin/google-search/status").then((r) => setSearchStatus(r.data)).catch(() => {});
      api.get("/api/admin/apify/status").then((r) => setApifyStatus(r.data)).catch(() => {});
      api.get("/api/admin/mail").then((r) => setMailStatus(r.data)).catch(() => {});
      await site.refresh(); // the sign-in buttons follow at once
      toast.success(t("integrations.saved"));
    } catch (err) {
      toast.error(getErrorMessage(err));
    } finally {
      setSaving(false);
    }
  }

  // Is the ads.txt line on this site? (/ads.txt of the store's own address)
  async function checkAdsTxt(line) {
    setAdsTxt({ busy: true, found: null });
    try {
      const res = await fetch(`${window.location.origin}/ads.txt`, { cache: "no-store" });
      const text = res.ok ? await res.text() : "";
      const want = line.replace(/\s+/g, "").toLowerCase();
      setAdsTxt({ busy: false, found: text.split(/\r?\n/).some((l) => l.replace(/\s+/g, "").toLowerCase() === want) });
    } catch {
      setAdsTxt({ busy: false, found: false });
    }
  }

  // One real image search with the typed key (or, when masked, with the service in use)
  async function runSearchTest() {
    setSearchTest({ busy: true, result: null, error: "" });
    try {
      const res = await api.post("/api/admin/google-search/test", {
        provider: draft.integrations.googleSearchProvider || "serper",
        key: draft.integrations.googleSearchKey || "",
      }, { timeout: 30000 });
      setSearchTest({ busy: false, result: res.data, error: "" });
    } catch (err) {
      setSearchTest({ busy: false, result: null, error: getErrorMessage(err) });
    }
  }

  // Which Apify account the typed (or saved) token belongs to, and this month's usage (no credit used)
  async function runApifyTest() {
    setApifyTest({ busy: true, result: null, error: "" });
    try {
      const res = await api.post("/api/admin/apify/test", { token: draft.integrations.apifyToken || "" }, { timeout: 45000 });
      setApifyTest({ busy: false, result: res.data, error: "" });
    } catch (err) {
      setApifyTest({ busy: false, result: null, error: getErrorMessage(err) });
    }
  }

  // Ask the shop who it is with the typed (or saved) Admin API token
  async function runShopTest() {
    setShopTest({ busy: true, result: null, error: "" });
    try {
      const res = await api.post("/api/admin/shopify/test", {
        store: draft.integrations.shopifyStore || "",
        key: draft.integrations.shopifyApiKey || "",
      }, { timeout: 30000 });
      setShopTest({ busy: false, result: res.data, error: "" });
    } catch (err) {
      setShopTest({ busy: false, result: null, error: getErrorMessage(err) });
    }
  }

  async function runTest() {
    setTest({ busy: true, result: null, error: "" });
    try {
      const res = await api.post("/api/admin/translate/test", { key: draft.integrations.deeplApiKey || "" });
      setTest({ busy: false, result: res.data, error: "" });
    } catch (err) {
      setTest({ busy: false, result: null, error: getErrorMessage(err) });
    }
  }

  if (error && !draft) return <div className="card"><ErrorState message={error} onRetry={load} /></div>;
  if (!draft) return <div className="grid min-h-[50vh] place-items-center"><Loader2 className="h-8 w-8 animate-spin text-primary-500" aria-label={t("integrations.loading")} /></div>;

  const { auth, integrations } = draft;
  const origin = window.location.origin;
  const host = window.location.hostname;
  const googleState = auth.googleLogin ? (auth.googleClientId ? "on" : "setup") : "off";
  const facebookState = auth.facebookLogin ? (auth.facebookAppId && auth.facebookAppSecret ? "on" : "setup") : "off";
  const deeplSaved = Boolean(saved.integrations.deeplApiKey);
  const deeplFromEnv = !deeplSaved && translation?.provider === "deepl";
  const deeplState = deeplSaved || deeplFromEnv ? "on" : "off";
  const usage = test.result?.usage;
  const siteUrl = (SITE.url || origin).replace(/\/+$/, "");
  const apiBase = API_URL.replace(/\/+$/, "");
  const adsClient = (integrations.adsenseClient || "").trim();
  const adsValid = isAdsenseClient(adsClient);
  const adsState = integrations.adsense ? (adsValid ? "on" : "setup") : "off";
  const setIntegrations = (patch) => setDraft((d) => ({ ...d, integrations: { ...d.integrations, ...patch } }));
  const searchProvider = integrations.googleSearchProvider === "serpapi" ? "serpapi" : "serper";
  const searchSaved = Boolean(saved.integrations.googleSearchKey);
  const searchFromEnv = !searchSaved && searchStatus?.from === "env";
  const searchState = searchSaved || searchFromEnv ? "on" : "off";
  const setSearch = (patch) => { setIntegrations(patch); setSearchTest({ busy: false, result: null, error: "" }); };
  const shopSaved = Boolean(saved.integrations.shopifyApiKey);
  const shopState = shopSaved ? "on" : integrations.shopifyStore ? "setup" : "off";
  const setShop = (patch) => { setIntegrations(patch); setShopTest({ busy: false, result: null, error: "" }); };
  const apifySaved = Boolean(saved.integrations.apifyToken);
  const apifyFromEnv = !apifySaved && apifyStatus?.from === "env";
  const apifyState = apifySaved || apifyFromEnv ? "on" : "off";
  const setApify = (apifyToken) => { setIntegrations({ apifyToken }); setApifyTest({ busy: false, result: null, error: "" }); };
  const apifyUsage = apifyTest.result?.usage;
  const usd = (n) => new Intl.NumberFormat(locale, { style: "currency", currency: "USD" }).format(n);

  return (
    <div className="max-w-4xl">
      <PageHeader
        title={t("layout.nav.integrations")}
        description={t("integrations.intro")}
        actions={(
          <div className="flex flex-wrap items-center gap-2">
            {dirty && <span className="rounded-full bg-amber-100 px-2.5 py-1 text-xs font-bold text-amber-800">{t("appearance.unsaved")}</span>}
            <a href="/login" target="_blank" rel="noopener noreferrer" className="btn-outline btn-sm"><ExternalLink className="h-4 w-4" aria-hidden="true" /> {t("integrations.openLogin")}</a>
            <button type="button" onClick={() => setDraft(saved)} disabled={!dirty || saving} className="btn-outline btn-sm"><Undo2 className="h-4 w-4" aria-hidden="true" /> {t("appearance.discard")}</button>
            <button type="button" onClick={save} disabled={!dirty || saving} className="btn-primary btn-sm">
              {saving ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> : <Save className="h-4 w-4" aria-hidden="true" />} {t("appearance.save")}
            </button>
          </div>
        )}
      />

      <div className="space-y-4">
        {/* Google */}
        <Panel
          title={<span className="flex items-center gap-2.5"><GoogleIcon /> {t("integrations.google.title")}</span>}
          description={t("integrations.google.text")}
          actions={<StatusBadge state={googleState} />}
          bodyClassName="grid gap-5 p-5 md:grid-cols-2"
        >
          <div className="space-y-4">
            <Toggle checked={auth.googleLogin} onChange={(googleLogin) => setAuth({ googleLogin })} label={t("integrations.google.toggle")} />
            <Field label={t("builder.auth.googleClientId")}>
              <input value={auth.googleClientId || ""} onChange={(e) => setAuth({ googleClientId: e.target.value.trim() })} dir="ltr" maxLength={200} placeholder="1234-abc.apps.googleusercontent.com" className="input font-mono text-xs" />
            </Field>
          </div>
          <div className="rounded-xl bg-slate-50 p-4">
            <p className="mb-2 text-xs font-extrabold text-secondary">{t("integrations.howTo")}</p>
            <Steps items={[
              <>{t("integrations.google.step1")} <a href="https://console.cloud.google.com/apis/credentials" target="_blank" rel="noopener noreferrer" className="font-bold text-primary-600 hover:underline">Google Cloud Console</a></>,
              t("integrations.google.step2"),
              <>{t("integrations.google.step3")}<CopyValue value={origin} /></>,
              t("integrations.google.step4"),
              <>{t("integrations.google.step5")}<CopyValue value={`${siteUrl}/privacy`} /><CopyValue value={`${siteUrl}/terms`} /></>,
              <>{t("integrations.google.step6")}<CopyValue value={host.replace(/^www\./, "")} /></>,
            ]} />
          </div>
        </Panel>

        {/* Facebook */}
        <Panel
          title={<span className="flex items-center gap-2.5"><FacebookIcon /> {t("integrations.facebook.title")}</span>}
          description={t("integrations.facebook.text")}
          actions={<StatusBadge state={facebookState} />}
          bodyClassName="grid gap-5 p-5 md:grid-cols-2"
        >
          <div className="space-y-4">
            <Toggle checked={auth.facebookLogin} onChange={(facebookLogin) => setAuth({ facebookLogin })} label={t("integrations.facebook.toggle")} />
            <Field label={t("builder.auth.facebookAppId")}>
              <input value={auth.facebookAppId || ""} onChange={(e) => setAuth({ facebookAppId: e.target.value.replace(/\D/g, "") })} dir="ltr" inputMode="numeric" maxLength={20} placeholder="1234567890123456" className="input font-mono text-xs" />
            </Field>
            <Field label={t("builder.auth.facebookAppSecret")} hint={t("integrations.secretHint")}>
              <SecretInput value={auth.facebookAppSecret} onChange={(facebookAppSecret) => setAuth({ facebookAppSecret })} />
            </Field>
          </div>
          <div className="rounded-xl bg-slate-50 p-4">
            <p className="mb-2 text-xs font-extrabold text-secondary">{t("integrations.howTo")}</p>
            <Steps items={[
              <>{t("integrations.facebook.step1")} <a href="https://developers.facebook.com/apps" target="_blank" rel="noopener noreferrer" className="font-bold text-primary-600 hover:underline">developers.facebook.com</a></>,
              t("integrations.facebook.step2"),
              <>{t("integrations.facebook.step3")}<CopyValue value={host} /></>,
              t("integrations.facebook.step4"),
              <>{t("integrations.facebook.step5")}<CopyValue value={`${siteUrl}/privacy`} /><CopyValue value={`${siteUrl}/terms`} /></>,
              <>{t("integrations.facebook.step6")}<CopyValue value={`${apiBase}/api/auth/facebook/data-deletion`} /></>,
              <>{t("integrations.facebook.step7")}<CopyValue value={`${siteUrl}/privacy#data-deletion`} /></>,
            ]} />
          </div>
        </Panel>

        {/* What the sign-in page shows */}
        <Panel
          title={<span className="flex items-center gap-2.5"><Eye className="h-5 w-5 text-primary-600" aria-hidden="true" /> {t("integrations.preview.title")}</span>}
          description={t("integrations.preview.text")}
          bodyClassName="p-5"
        >
          <SignInPreview google={googleState === "on"} facebook={facebookState === "on"} shape={googleShape(site.settings.theme?.buttonShape)} />
        </Panel>

        {/* New accounts */}
        <Panel title={<span className="flex items-center gap-2.5"><UserPlus className="h-5 w-5 text-primary-600" aria-hidden="true" /> {t("builder.auth.allowRegistration")}</span>} bodyClassName="p-5">
          <Toggle checked={auth.allowRegistration} onChange={(allowRegistration) => setAuth({ allowRegistration })} label={t("builder.auth.allowRegistration")} description={t("builder.auth.allowRegistrationHint")} />
        </Panel>

        {/* Order emails */}
        <MailPanel
          mail={draft.mail}
          saved={saved.mail}
          status={mailStatus}
          storeEmail={site.settings.store?.email || ""}
          storeName={site.settings.branding?.siteName || ""}
          onChange={(mail) => setDraft((d) => ({ ...d, mail }))}
        />

        {/* DeepL */}
        <Panel
          title={<span className="flex items-center gap-2.5"><Languages className="h-5 w-5 text-[#0f2b46]" aria-hidden="true" /> {t("integrations.deepl.title")}</span>}
          description={t("integrations.deepl.text")}
          actions={<StatusBadge state={deeplState} />}
          bodyClassName="space-y-4 p-5"
        >
          <Field label={t("integrations.deepl.key")} hint={deeplFromEnv ? t("integrations.deepl.fromEnv") : t("integrations.secretHint")}>
            <div className="flex flex-col gap-2 sm:flex-row">
              <div className="flex-1"><SecretInput value={integrations.deeplApiKey} onChange={setKey} placeholder="xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx:fx" /></div>
              <button type="button" onClick={runTest} disabled={test.busy || (!integrations.deeplApiKey && !deeplFromEnv)} className="btn-outline shrink-0">
                {test.busy ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> : <FlaskConical className="h-4 w-4" aria-hidden="true" />} {t("integrations.deepl.test")}
              </button>
            </div>
          </Field>
          {test.error && (
            <p className="flex items-start gap-2 rounded-xl bg-rose-50 px-3 py-2 text-sm font-semibold text-rose-700" role="alert"><XCircle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" /> {test.error}</p>
          )}
          {test.result && (
            <div className="space-y-2 rounded-xl bg-emerald-50 p-3 text-sm" role="status">
              <p className="flex items-center gap-2 font-bold text-emerald-800"><CheckCircle2 className="h-4 w-4" aria-hidden="true" /> {t("integrations.deepl.works", { plan: usage?.plan === "free" ? "Free" : "Pro" })}</p>
              <p className="text-xs text-slate-600" dir="ltr">EN: {test.result.sample}</p>
              <p className="text-xs text-slate-600" dir="rtl">AR: {test.result.translations.ar}</p>
              <p className="text-xs text-slate-600" dir="ltr">DE: {test.result.translations.de}</p>
              {usage?.limit > 0 && (
                <div>
                  <div className="mb-1 flex justify-between text-[11px] font-bold text-slate-600">
                    <span>{t("integrations.deepl.usage")}</span>
                    <span dir="ltr">{usage.used.toLocaleString()} / {usage.limit.toLocaleString()}</span>
                  </div>
                  <div className="h-2 overflow-hidden rounded-full bg-white">
                    <div className="h-full rounded-full bg-emerald-500" style={{ width: `${Math.max(1, Math.min(100, (usage.used / usage.limit) * 100))}%` }} />
                  </div>
                </div>
              )}
              {!deeplSaved && integrations.deeplApiKey && !isMask(integrations.deeplApiKey) && <p className="text-xs font-semibold text-amber-800">{t("integrations.deepl.saveToUse")}</p>}
            </div>
          )}
          {translation?.provider && (
            <p className="text-xs text-slate-500">{t("integrations.deepl.current", { provider: t(`translate.provider.${translation.provider}`, { defaultValue: translation.provider }) })}</p>
          )}
        </Panel>

        {/* Google search for products (photos and product pages) */}
        <Panel
          title={<span className="flex items-center gap-2.5"><GoogleIcon /> {t("integrations.googleSearch.title")}</span>}
          description={t("integrations.googleSearch.text")}
          actions={<StatusBadge state={searchState} />}
          bodyClassName="grid gap-5 p-5 md:grid-cols-2"
        >
          <div className="space-y-4">
            <Field label={t("integrations.googleSearch.service")}>
              <select value={searchProvider} onChange={(e) => setSearch({ googleSearchProvider: e.target.value })} className="input">
                <option value="serper">Serper.dev</option>
                <option value="serpapi">SerpApi</option>
              </select>
            </Field>
            <Field
              label={t("integrations.googleSearch.key")}
              hint={searchFromEnv ? t("integrations.googleSearch.fromEnv", { name: searchStatus?.name || "" }) : t("integrations.secretHint")}
            >
              <div className="flex flex-col gap-2 sm:flex-row">
                <div className="flex-1"><SecretInput value={integrations.googleSearchKey} onChange={(googleSearchKey) => setSearch({ googleSearchKey })} /></div>
                <button type="button" onClick={runSearchTest} disabled={searchTest.busy || (!integrations.googleSearchKey && !searchFromEnv)} className="btn-outline shrink-0">
                  {searchTest.busy ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> : <FlaskConical className="h-4 w-4" aria-hidden="true" />} {t("integrations.googleSearch.test")}
                </button>
              </div>
            </Field>
            {searchTest.error && (
              <p className="flex items-start gap-2 rounded-xl bg-rose-50 px-3 py-2 text-sm font-semibold text-rose-700" role="alert"><XCircle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" /> {searchTest.error}</p>
            )}
            {searchTest.result && (
              <div className="space-y-2 rounded-xl bg-emerald-50 p-3 text-sm" role="status">
                <p className="flex items-center gap-2 font-bold text-emerald-800"><CheckCircle2 className="h-4 w-4" aria-hidden="true" /> {t("integrations.googleSearch.works", { name: searchTest.result.name, n: searchTest.result.count })}</p>
                {searchTest.result.sample?.length > 0 && (
                  <div className="flex flex-wrap gap-2" aria-hidden="true">
                    {searchTest.result.sample.map((photo) => (
                      <img key={photo.imageUrl} src={photo.thumbnailUrl} alt="" referrerPolicy="no-referrer" loading="lazy" className="h-14 w-14 rounded-lg bg-white object-contain p-0.5 ring-1 ring-emerald-100" />
                    ))}
                  </div>
                )}
                {integrations.googleSearchKey && !isMask(integrations.googleSearchKey) && <p className="text-xs font-semibold text-amber-800">{t("integrations.googleSearch.saveToUse")}</p>}
              </div>
            )}
            <p className="text-xs text-slate-500">{t("integrations.googleSearch.where")}</p>
          </div>
          <div className="rounded-xl bg-slate-50 p-4">
            <p className="mb-2 text-xs font-extrabold text-secondary">{t("integrations.howTo")}</p>
            <Steps items={searchProvider === "serpapi" ? [
              <>{t("integrations.googleSearch.step1")} <ExternalLinkText href="https://serpapi.com/">serpapi.com</ExternalLinkText> {t("integrations.googleSearch.serpapiFree")}</>,
              <>{t("integrations.googleSearch.step2")} <ExternalLinkText href="https://serpapi.com/manage-api-key">serpapi.com/manage-api-key</ExternalLinkText></>,
              t("integrations.googleSearch.step3"),
              t("integrations.googleSearch.step4"),
            ] : [
              <>{t("integrations.googleSearch.step1")} <ExternalLinkText href="https://serper.dev/">serper.dev</ExternalLinkText> {t("integrations.googleSearch.serperFree")}</>,
              <>{t("integrations.googleSearch.step2")} <ExternalLinkText href="https://serper.dev/api-key">serper.dev/api-key</ExternalLinkText></>,
              t("integrations.googleSearch.step3"),
              t("integrations.googleSearch.step4"),
            ]} />
            <p className="mt-3 text-[11px] leading-4 text-slate-500">{t("integrations.googleSearch.why")}</p>
          </div>
        </Panel>

        {/* Apify: the owner's Apify account, for pages the store's server can't read itself */}
        <Panel
          title={<span className="flex items-center gap-2.5"><Bot className="h-6 w-6 text-primary-600" aria-hidden="true" /> {t("integrations.apify.title")}</span>}
          description={t("integrations.apify.text")}
          actions={<StatusBadge state={apifyState} />}
          bodyClassName="grid gap-5 p-5 md:grid-cols-2"
        >
          <div className="space-y-4">
            <Field label={t("integrations.apify.key")} hint={apifyFromEnv ? t("integrations.apify.fromEnv") : t("integrations.secretHint")}>
              <div className="flex flex-col gap-2 sm:flex-row">
                <div className="flex-1"><SecretInput value={integrations.apifyToken} onChange={setApify} placeholder="apify_api_…" /></div>
                <button type="button" onClick={runApifyTest} disabled={apifyTest.busy || (!integrations.apifyToken && !apifyFromEnv)} className="btn-outline shrink-0">
                  {apifyTest.busy ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> : <FlaskConical className="h-4 w-4" aria-hidden="true" />} {t("integrations.apify.test")}
                </button>
              </div>
            </Field>
            {apifyTest.error && (
              <p className="flex items-start gap-2 rounded-xl bg-rose-50 px-3 py-2 text-sm font-semibold text-rose-700" role="alert"><XCircle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" /> {apifyTest.error}</p>
            )}
            {apifyTest.result && (
              <div className="space-y-1.5 rounded-xl bg-emerald-50 p-3 text-sm" role="status">
                <p className="flex items-center gap-2 font-bold text-emerald-800">
                  <CheckCircle2 className="h-4 w-4 shrink-0" aria-hidden="true" />
                  {t("integrations.apify.works", { name: apifyTest.result.username || "?", plan: apifyTest.result.plan || "?" })}
                </p>
                {apifyUsage && (
                  <p className="text-xs text-slate-600">
                    {(apifyUsage.includedUsd ?? apifyUsage.limitUsd) != null
                      ? t("integrations.apify.usage", { used: usd(apifyUsage.usedUsd), included: usd(apifyUsage.includedUsd ?? apifyUsage.limitUsd) })
                      : t("integrations.apify.usageOnly", { used: usd(apifyUsage.usedUsd) })}
                  </p>
                )}
                {integrations.apifyToken && !isMask(integrations.apifyToken) && <p className="text-xs font-semibold text-amber-800">{t("integrations.apify.saveToUse")}</p>}
              </div>
            )}
            <p className="text-xs text-slate-500">{t("integrations.apify.where")}</p>
          </div>
          <div className="rounded-xl bg-slate-50 p-4">
            <p className="mb-2 text-xs font-extrabold text-secondary">{t("integrations.howTo")}</p>
            <Steps items={[
              <>{t("integrations.apify.step1")} <ExternalLinkText href="https://console.apify.com/">console.apify.com</ExternalLinkText></>,
              <>{t("integrations.apify.step2")} <ExternalLinkText href="https://console.apify.com/settings/integrations">console.apify.com/settings/integrations</ExternalLinkText></>,
              t("integrations.apify.step3"),
            ]} />
            <p className="mt-3 text-[11px] leading-4 text-slate-500">{t("integrations.apify.why")}</p>
          </div>
        </Panel>

        {/* Shopify (product import) */}
        <Panel
          title={<span className="flex items-center gap-2.5"><ShoppingBag className="h-6 w-6 text-[#96bf48]" aria-hidden="true" /> {t("integrations.shopify.title")}</span>}
          description={t("integrations.shopify.text")}
          actions={<StatusBadge state={shopState} />}
          bodyClassName="grid gap-5 p-5 md:grid-cols-2"
        >
          <div className="space-y-4">
            <Field label={t("integrations.shopify.store")} hint={t("integrations.shopify.storeHint")}>
              <input value={integrations.shopifyStore || ""} onChange={(e) => setShop({ shopifyStore: e.target.value.trim() })} dir="ltr" maxLength={100} placeholder="your-shop.myshopify.com" className="input font-mono text-xs" />
            </Field>
            <Field label={t("integrations.shopify.key")} hint={t("integrations.secretHint")}>
              <div className="flex flex-col gap-2 sm:flex-row">
                <div className="flex-1"><SecretInput value={integrations.shopifyApiKey} onChange={(shopifyApiKey) => setShop({ shopifyApiKey })} placeholder="shpat_…" /></div>
                <button type="button" onClick={runShopTest} disabled={shopTest.busy} className="btn-outline shrink-0">
                  {shopTest.busy ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> : <FlaskConical className="h-4 w-4" aria-hidden="true" />}
                  {t("integrations.shopify.test")}
                </button>
              </div>
            </Field>
            {shopTest.error && (
              <p className="flex items-start gap-2 rounded-xl bg-rose-50 px-3 py-2 text-sm font-semibold text-rose-700" role="alert"><XCircle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" /> {shopTest.error}</p>
            )}
            {shopTest.result && (
              <div className="space-y-2 rounded-xl bg-emerald-50 p-3 text-sm" role="status">
                <p className="flex items-center gap-2 font-bold text-emerald-800"><CheckCircle2 className="h-4 w-4 shrink-0" aria-hidden="true" /> {t("integrations.shopify.works", { name: shopTest.result.name, currency: shopTest.result.currency })}</p>
                {integrations.shopifyApiKey && !isMask(integrations.shopifyApiKey) && <p className="text-xs font-semibold text-amber-800">{t("integrations.shopify.saveToUse")}</p>}
              </div>
            )}
            <p className="text-xs text-slate-500">{t("integrations.shopify.where")}</p>
          </div>
          <div className="rounded-xl bg-slate-50 p-4">
            <p className="mb-2 text-xs font-extrabold text-secondary">{t("integrations.howTo")}</p>
            <Steps items={[
              t("integrations.shopify.step1"),
              t("integrations.shopify.step2"),
              t("integrations.shopify.step3"),
            ]} />
            <p className="mt-3 text-[11px] leading-4 text-slate-500">{t("integrations.shopify.why")}</p>
          </div>
        </Panel>

        {/* Google AdSense */}
        <Panel
          title={<span className="flex items-center gap-2.5"><Megaphone className="h-5 w-5 text-[#fbbc04]" aria-hidden="true" /> {t("integrations.adsense.title")}</span>}
          description={t("integrations.adsense.text")}
          actions={<StatusBadge state={adsState} />}
          bodyClassName="grid gap-5 p-5 md:grid-cols-2"
        >
          <div className="space-y-4">
            <Toggle checked={integrations.adsense} onChange={(adsense) => setIntegrations({ adsense })} label={t("integrations.adsense.toggle")} />
            <Field label={t("builder.integrations.adsenseClient")} hint={t("integrations.adsense.clientHint")} error={adsClient && !adsValid ? t("integrations.adsense.clientInvalid") : ""}>
              <input value={integrations.adsenseClient || ""} onChange={(e) => { setIntegrations({ adsenseClient: e.target.value.trim() }); setAdsTxt({ busy: false, found: null }); }} dir="ltr" maxLength={30} placeholder="ca-pub-1234567890123456" className="input font-mono text-xs" />
            </Field>
            {adsValid && (
              <div>
                <p className="text-xs font-bold text-slate-600">{t("integrations.adsense.adsTxt")}</p>
                <CopyValue value={adsTxtLine(adsClient)} />
                <div className="mt-2 flex flex-wrap items-center gap-2">
                  <button type="button" onClick={() => checkAdsTxt(adsTxtLine(adsClient))} disabled={adsTxt.busy} className="btn-outline btn-sm">
                    {adsTxt.busy ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> : <FlaskConical className="h-4 w-4" aria-hidden="true" />} {t("integrations.adsense.checkAdsTxt")}
                  </button>
                  {adsTxt.found === true && <span className="flex items-center gap-1 text-xs font-bold text-emerald-700"><CheckCircle2 className="h-4 w-4" aria-hidden="true" /> {t("integrations.adsense.adsTxtFound")}</span>}
                  {adsTxt.found === false && <span className="flex items-center gap-1 text-xs font-bold text-amber-800"><AlertTriangle className="h-4 w-4" aria-hidden="true" /> {t("integrations.adsense.adsTxtMissing")}</span>}
                </div>
              </div>
            )}
            <p className="text-xs text-slate-500">{t("integrations.adsense.where")}</p>
          </div>
          <div className="rounded-xl bg-slate-50 p-4">
            <p className="mb-2 text-xs font-extrabold text-secondary">{t("integrations.howTo")}</p>
            <Steps items={[
              <>{t("integrations.adsense.step1")} <ExternalLinkText href="https://adsense.google.com/">adsense.google.com</ExternalLinkText><CopyValue value={host.replace(/^www\./, "")} /></>,
              t("integrations.adsense.step2"),
              <>{t("integrations.adsense.step3")}{adsValid && <CopyValue value={`VITE_ADSENSE_CLIENT=${adsClient}`} />}</>,
              t("integrations.adsense.step4"),
              t("integrations.adsense.step5"),
              t("integrations.adsense.step6"),
            ]} />
          </div>
        </Panel>

        {/* Addresses Google, Meta and AdSense ask for */}
        <Panel
          title={<span className="flex items-center gap-2.5"><FileText className="h-5 w-5 text-primary-600" aria-hidden="true" /> {t("integrations.legal.title")}</span>}
          description={t("integrations.legal.text")}
          bodyClassName="grid gap-x-6 gap-y-3 p-5 sm:grid-cols-2"
        >
          {[
            ["home", siteUrl],
            ["privacy", `${siteUrl}/privacy`],
            ["terms", `${siteUrl}/terms`],
            ["imprint", `${siteUrl}/imprint`],
            ["withdrawal", `${siteUrl}/withdrawal`],
            ["deletionInstructions", `${siteUrl}/privacy#data-deletion`],
            ["deletionCallback", `${apiBase}/api/auth/facebook/data-deletion`],
          ].map(([key, value]) => (
            <div key={key}>
              <p className="text-xs font-bold text-slate-600">{t(`integrations.legal.${key}`)}</p>
              <CopyValue value={value} />
            </div>
          ))}
          <p className="text-xs text-slate-500 sm:col-span-2">
            {t("integrations.legal.details")} <a href="/admin/appearance?tab=info" className="font-bold text-primary-600 hover:underline">{t("integrations.legal.detailsLink")}</a>
          </p>
        </Panel>
      </div>
    </div>
  );
}
