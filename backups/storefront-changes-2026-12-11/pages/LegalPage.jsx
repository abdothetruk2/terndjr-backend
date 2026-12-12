import React, { useEffect, useMemo, useState } from "react";
import { Link, useLocation } from "react-router-dom";
import { Printer, Loader2, AlertTriangle, Cookie, Search } from "lucide-react";
import useLanguage from "../src/i18n/useLanguage";
import { usePageMeta } from "../src/i18n/seo";
import { useSiteSettings, useStoreInfo } from "../src/settings/SiteSettingsContext";
import { useAuth } from "../src/context/AuthContext";
import { loadAuthOptions } from "../src/components/GoogleSignInButton";
import WithdrawalForm from "../src/components/WithdrawalForm";
import { usePaymentOptions, offeredPayments } from "../src/utils/payments";
import { adsenseClientOf, openCookieSettings } from "../src/utils/adsense";
import { FRONTEND_PLUGINS, isPluginEnabled } from "../src/plugins";
import api from "../src/services/api";
import { SITE } from "../src/config/site";

// Imprint, privacy policy, terms and withdrawal policy (/imprint, /privacy, /terms,
// /withdrawal). The texts are in src/legal/<de|en>.json; German is the binding version.
// They are filled in from the store settings: Admin > Appearance > Store info (address,
// email, phone, WhatsApp) and "Legal details"; sections about Google/Facebook sign-in,
// AdSense and the payment methods only show when those are set up.
//
// Text blocks: "text" | { h } | { list } | { note } | { component } | { text, when }; a block,
// a list item or a section can have when: "<flag>" or "!<flag>". In texts:
// [label](url), **bold** and {{placeholder}}.

const DOCS = import.meta.glob("../src/legal/*.json");
const DOC_LANGS = ["de", "en"];
const DEFAULT_UPDATED = "2026-12-03";

// Words inside the documents (in the document's language, not the store's)
const WORDS = {
  de: {
    updated: "Stand", contents: "Inhalt", phone: "Telefon", email: "E-Mail", representedBy: "Vertreten durch",
    registerCourt: "Registergericht", registerNumber: "Registernummer",
    vatId: "Umsatzsteuer-Identifikationsnummer gemäß § 27a Umsatzsteuergesetz",
    cookieSettings: "Cookie-Einstellungen öffnen",
    deletionTitle: "Stand Ihrer Löschanfrage", deletionCode: "Bestätigungscode", deletionCheck: "Abrufen",
    deletionDone: "Ihre Löschanfrage mit dem Code {code} ist am {date} eingegangen und wurde ausgeführt.",
    deletionUnknown: "Zu diesem Code haben wir keine Löschanfrage gefunden. Bitte prüfen Sie den Code oder schreiben Sie uns.",
    deletionError: "Der Stand konnte gerade nicht abgerufen werden. Bitte versuchen Sie es später erneut.",
  },
  en: {
    updated: "Last updated", contents: "Contents", phone: "Phone", email: "Email", representedBy: "Represented by",
    registerCourt: "Register court", registerNumber: "Registration number",
    vatId: "VAT identification number under § 27a of the German VAT Act",
    cookieSettings: "Open cookie settings",
    deletionTitle: "Status of your deletion request", deletionCode: "Confirmation code", deletionCheck: "Check",
    deletionDone: "Your deletion request with code {code} was received on {date} and has been carried out.",
    deletionUnknown: "We couldn't find a deletion request with this code. Please check the code or write to us.",
    deletionError: "The status couldn't be checked right now. Please try again later.",
  },
};
const fill = (text, values) => text.replace(/\{(\w+)\}/g, (_, k) => values[k] ?? "");
const dateLocale = (docLang) => (docLang === "de" ? "de-DE" : "en-GB");

// ----- inline text: [label](url), **bold**, {{placeholder}} -----

function DocLink({ href, children }) {
  if (href.startsWith("/")) return <Link to={href} className="font-semibold text-primary-600 underline-offset-2 hover:underline">{children}</Link>;
  const external = /^https?:/i.test(href);
  return (
    <a href={href} className="font-semibold text-primary-600 underline-offset-2 hover:underline [overflow-wrap:anywhere]" {...(external ? { target: "_blank", rel: "noopener noreferrer" } : {})}>
      {children}
    </a>
  );
}

const INLINE = /\[([^\]]+)\]\(([^)\s]+)\)|\*\*([^*]+)\*\*/g;
function inline(text, key) {
  const out = [];
  let last = 0;
  let n = 0;
  for (const m of text.matchAll(INLINE)) {
    if (m.index > last) out.push(text.slice(last, m.index));
    out.push(m[1]
      ? <DocLink key={`${key}l${n++}`} href={m[2]}>{m[1]}</DocLink>
      : <strong key={`${key}b${n++}`} className="font-bold text-secondary">{m[3]}</strong>);
    last = m.index + m[0].length;
  }
  if (last < text.length) out.push(text.slice(last));
  return out;
}

// Placeholders are filled after the markup is read, so a value is shown as typed
function rich(text, values, key = "t") {
  return text.split(/\{\{(\w+)\}\}/).flatMap((part, i) => (i % 2
    ? [<React.Fragment key={`${key}p${i}`}>{values[part] ?? ""}</React.Fragment>]
    : inline(part, `${key}s${i}`)));
}

// ----- components inside the documents -----

function CompanyDetails({ info, words }) {
  const { company, representative, address, phone, email, registerCourt, registerNumber, vatId } = info;
  return (
    <address className="not-italic rounded-2xl border border-slate-200 bg-white p-4 text-sm leading-7 text-slate-700">
      <strong className="block text-secondary">{company}</strong>
      {address && address.split(/\s*,\s*|\n/).map((line) => <span key={line} className="block">{line}</span>)}
      {representative && <span className="block">{words.representedBy}: {representative}</span>}
      {phone && <span className="block">{words.phone}: <a href={`tel:${phone.replace(/[^\d+]/g, "")}`} className="text-primary-600 hover:underline" dir="ltr">{phone}</a></span>}
      {email && <span className="block">{words.email}: <a href={`mailto:${email}`} className="text-primary-600 hover:underline" dir="ltr">{email}</a></span>}
      {registerCourt && <span className="block">{words.registerCourt}: {registerCourt}</span>}
      {registerNumber && <span className="block">{words.registerNumber}: {registerNumber}</span>}
      {vatId && <span className="block">{words.vatId}: <span dir="ltr">{vatId}</span></span>}
    </address>
  );
}

// Meta's data deletion callback sends people here with ?deletion=<code>
function DeletionStatus({ words, docLang }) {
  const { search } = useLocation();
  const fromUrl = (new URLSearchParams(search).get("deletion") || "").trim().toUpperCase();
  const [code, setCode] = useState(fromUrl);
  const [result, setResult] = useState({ status: "idle", data: null }); // idle | checking | done | unknown | error

  async function check(value) {
    const clean = value.trim().toUpperCase();
    if (!/^[A-Z0-9-]{6,64}$/.test(clean)) { setResult({ status: "unknown", data: null }); return; }
    setResult({ status: "checking", data: null });
    try {
      const res = await api.get(`/api/auth/facebook/data-deletion/${encodeURIComponent(clean)}`);
      setResult({ status: "done", data: { ...res.data, code: clean } });
    } catch (err) {
      setResult({ status: err.response?.status === 404 ? "unknown" : "error", data: null });
    }
  }
  useEffect(() => { if (fromUrl) check(fromUrl); }, [fromUrl]); // eslint-disable-line react-hooks/exhaustive-deps

  return (
    <div className="rounded-2xl border border-slate-200 bg-white p-4 print:hidden">
      <h3 className="text-sm font-bold text-secondary">{words.deletionTitle}</h3>
      <form className="mt-2 flex flex-wrap gap-2" onSubmit={(e) => { e.preventDefault(); check(code); }}>
        <label className="sr-only" htmlFor="deletion-code">{words.deletionCode}</label>
        <input id="deletion-code" value={code} onChange={(e) => setCode(e.target.value)} placeholder={words.deletionCode} maxLength={64} dir="ltr" className="input max-w-xs flex-1 font-mono text-xs" />
        <button type="submit" className="btn-outline btn-sm" disabled={result.status === "checking"}>
          {result.status === "checking" ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> : <Search className="h-4 w-4" aria-hidden="true" />}
          {words.deletionCheck}
        </button>
      </form>
      <p className="mt-2 min-h-5 text-sm" aria-live="polite">
        {result.status === "done" && (
          <span className="text-emerald-700">
            {fill(words.deletionDone, {
              code: result.data.code,
              date: new Intl.DateTimeFormat(dateLocale(docLang), { dateStyle: "long" }).format(new Date(result.data.requestedAt)),
            })}
          </span>
        )}
        {result.status === "unknown" && <span className="text-rose-600">{words.deletionUnknown}</span>}
        {result.status === "error" && <span className="text-rose-600">{words.deletionError}</span>}
      </p>
    </div>
  );
}

function CookieSettings({ words, settings }) {
  return (
    <button type="button" onClick={() => openCookieSettings(settings)} className="btn-outline btn-sm print:hidden">
      <Cookie className="h-4 w-4" aria-hidden="true" /> {words.cookieSettings}
    </button>
  );
}

// ----- the page -----

function useLegalFlags(settings, store, legal) {
  const { options } = usePaymentOptions();
  const [serverAuth, setServerAuth] = useState(null);
  useEffect(() => {
    let alive = true;
    loadAuthOptions().then((data) => { if (alive) setServerAuth(data); });
    return () => { alive = false; };
  }, []);
  const auth = settings.auth || {};
  const chat = FRONTEND_PLUGINS.find((p) => p.name === "chat-button");
  const chatOn = chat && isPluginEnabled(chat, settings.plugins) && settings.plugins?.["chat-button"]?.config?.whatsapp;
  return {
    flags: {
      ...offeredPayments(options),
      google: Boolean(auth.googleLogin || auth.googleClientId || serverAuth?.google),
      facebook: Boolean(auth.facebookLogin || auth.facebookAppId || serverAuth?.facebook),
      adsense: Boolean(adsenseClientOf(settings)),
      newsletter: Boolean(settings.footer?.showNewsletter),
      whatsapp: Boolean(store.whatsapp || chatOn),
      contentResponsible: Boolean(legal.contentResponsible?.trim()),
      hostingProvider: Boolean(legal.hostingProvider?.trim()),
      supervisoryAuthority: Boolean(legal.supervisoryAuthority?.trim()),
      smallBusiness: Boolean(legal.smallBusiness),
    },
    bankDays: options?.bankTransfer?.days || 7,
  };
}

const shown = (when, flags) => {
  if (!when) return true;
  return when.startsWith("!") ? !flags[when.slice(1)] : Boolean(flags[when]);
};

export default function LegalPage({ doc: docKey }) {
  const { t, lang } = useLanguage();
  const { settings } = useSiteSettings();
  const store = useStoreInfo();
  const { user } = useAuth();
  const { hash } = useLocation();
  const legal = settings.legal || {};
  const { flags, bankDays } = useLegalFlags(settings, store, legal);

  const [docLang, setDocLang] = useState(lang === "de" ? "de" : "en");
  useEffect(() => { setDocLang(lang === "de" ? "de" : "en"); }, [lang]);
  const [loaded, setLoaded] = useState({ lang: null, docs: null, error: false });
  useEffect(() => {
    let alive = true;
    DOCS[`../src/legal/${docLang}.json`]()
      .then((m) => { if (alive) setLoaded({ lang: docLang, docs: m.default, error: false }); })
      .catch(() => { if (alive) setLoaded({ lang: docLang, docs: null, error: true }); });
    return () => { alive = false; };
  }, [docLang]);

  const doc = loaded.docs?.[docKey];
  const words = WORDS[loaded.lang || docLang];
  usePageMeta({ title: doc?.title || "", description: doc?.intro || "" });

  // Open at the section named in the address (#data-deletion, #withdraw…)
  useEffect(() => {
    if (!doc || !hash) return undefined;
    const timer = setTimeout(() => document.getElementById(decodeURIComponent(hash.slice(1)))?.scrollIntoView({ block: "start" }), 50);
    return () => clearTimeout(timer);
  }, [doc, hash]);

  const siteUrl = (SITE.url || window.location.origin).replace(/\/+$/, "");
  const company = legal.companyName?.trim() || store.name;
  const info = {
    company,
    representative: legal.representative?.trim(),
    address: store.address,
    phone: store.phone,
    email: store.email,
    registerCourt: legal.registerCourt?.trim(),
    registerNumber: legal.registerNumber?.trim(),
    vatId: legal.vatId?.trim(),
  };
  const values = useMemo(() => ({
    email: store.email ? <a href={`mailto:${store.email}`} className="font-semibold text-primary-600 hover:underline" dir="ltr">{store.email}</a> : "",
    siteUrl: <a href={siteUrl} className="font-semibold text-primary-600 hover:underline" dir="ltr">{siteUrl.replace(/^https?:\/\//, "")}</a>,
    withdrawalUrl: <Link to="/withdrawal#withdraw" className="font-semibold text-primary-600 hover:underline [overflow-wrap:anywhere]" dir="ltr">{`${siteUrl}/withdrawal`}</Link>,
    contactLine: [company, store.address, store.phone && `${words.phone} ${store.phone}`, store.email && `${words.email} ${store.email}`].filter(Boolean).join(", "),
    bankDays: String(bankDays),
    hostingProvider: legal.hostingProvider?.trim() || "",
    contentResponsible: legal.contentResponsible?.trim() || "",
    supervisoryAuthority: legal.supervisoryAuthority?.trim() || "",
  }), [store.email, store.address, store.phone, siteUrl, company, words, bankDays, legal.hostingProvider, legal.contentResponsible, legal.supervisoryAuthority]);

  const components = {
    companyDetails: () => <CompanyDetails info={info} words={words} />,
    deletionStatus: () => <DeletionStatus words={words} docLang={loaded.lang} />,
    cookieSettings: () => <CookieSettings words={words} settings={settings} />,
    withdrawalForm: () => <WithdrawalForm />,
  };

  function block(b, key) {
    if (typeof b === "string") return <p key={key}>{rich(b, values, key)}</p>;
    if (!shown(b.when, flags)) return null;
    if (b.component) { const C = components[b.component]; return C ? <div key={key}>{C()}</div> : null; }
    if (b.h) return <h3 key={key} className="pt-2 text-base font-bold text-secondary">{rich(b.h, values, key)}</h3>;
    if (b.note) return <p key={key} className="rounded-xl border border-primary-100 bg-primary-50/60 p-3 text-slate-700">{rich(b.note, values, key)}</p>;
    if (b.list) {
      return (
        <ul key={key} className="list-disc space-y-1.5 ps-5 marker:text-primary-400">
          {b.list.map((item, i) => {
            const text = typeof item === "string" ? item : shown(item.when, flags) ? item.text : null;
            return text ? <li key={i}>{rich(text, values, `${key}-${i}`)}</li> : null;
          })}
        </ul>
      );
    }
    if (b.text) return <p key={key}>{rich(b.text, values, key)}</p>;
    return null;
  }

  // Admins see what is still missing for these pages
  const missing = user?.role === "admin"
    ? [["companyName", legal.companyName?.trim()], ["address", store.address], ["email", store.email], ["phone", store.phone]]
      .filter(([, v]) => !v).map(([k]) => t(`legal.fields.${k}`))
    : [];

  const updated = /^\d{4}-\d{2}-\d{2}$/.test(legal.updated || "") ? legal.updated : DEFAULT_UPDATED;
  const sections = doc ? doc.sections.filter((s) => shown(s.when, flags)) : [];

  return (
    <main className="min-h-screen bg-surface py-8">
      <div className="container-page max-w-3xl">
        {missing.length > 0 && (
          <div role="note" className="mb-6 flex gap-3 rounded-2xl border border-amber-200 bg-amber-50 p-4 text-sm text-amber-900 print:hidden">
            <AlertTriangle className="mt-0.5 h-5 w-5 shrink-0" aria-hidden="true" />
            <p>
              {t("legal.adminMissing", { fields: missing.join(", ") })}{" "}
              <Link to="/admin/appearance?tab=info" className="font-bold underline">{t("legal.adminFix")}</Link>
            </p>
          </div>
        )}

        <div className="mb-4 flex flex-wrap items-center justify-between gap-3 print:hidden">
          <div role="group" aria-label={t("legal.documentLanguage")} className="inline-flex rounded-xl border border-slate-200 bg-white p-1">
            {DOC_LANGS.map((code) => (
              <button
                key={code}
                type="button"
                lang={code}
                onClick={() => setDocLang(code)}
                aria-pressed={docLang === code}
                className={`rounded-lg px-3 py-1.5 text-xs font-bold ${docLang === code ? "bg-primary-500 text-white" : "text-slate-600 hover:bg-slate-50"}`}
              >
                {code === "de" ? "Deutsch" : "English"}
              </button>
            ))}
          </div>
          <button type="button" onClick={() => window.print()} className="btn-outline btn-sm">
            <Printer className="h-4 w-4" aria-hidden="true" /> {t("legal.print")}
          </button>
        </div>

        {!doc && !loaded.error && (
          <div className="grid min-h-[40vh] place-items-center" role="status">
            <Loader2 className="h-7 w-7 animate-spin text-primary-500" aria-hidden="true" />
            <span className="sr-only">{t("app.loadingPage")}</span>
          </div>
        )}
        {loaded.error && <p role="alert" className="card p-6 text-sm text-rose-700">{t("legal.loadError")}</p>}

        {doc && (
          <article lang={loaded.lang} className="card p-6 sm:p-10">
            <div className="border-b border-slate-100 pb-5">
              <h1 className="text-3xl font-black text-secondary">{doc.title}</h1>
              {doc.intro && <p className="mt-2 text-sm text-slate-500">{doc.intro}</p>}
              <p className="mt-2 text-xs text-slate-400">
                {words.updated}: {new Intl.DateTimeFormat(dateLocale(loaded.lang), { dateStyle: "long" }).format(new Date(`${updated}T12:00:00`))}
              </p>
              {loaded.lang === "en" && (
                <p className="mt-3 rounded-xl bg-slate-50 px-3 py-2 text-xs text-slate-600">{t("legal.translationNotice")}</p>
              )}
            </div>

            {sections.length > 6 && (
              <nav aria-label={words.contents} className="mt-6 rounded-2xl bg-slate-50 p-4 print:hidden">
                <p className="text-xs font-extrabold uppercase tracking-wider text-slate-400">{words.contents}</p>
                <ol className="mt-2 grid gap-x-6 gap-y-1 text-sm sm:grid-cols-2">
                  {sections.map((s) => (
                    <li key={s.id}><a href={`#${s.id}`} className="text-slate-600 hover:text-primary-600 hover:underline">{s.title}</a></li>
                  ))}
                </ol>
              </nav>
            )}

            <div className="mt-6 space-y-8">
              {sections.map((s) => (
                <section key={s.id} id={s.id} className="scroll-mt-28" aria-labelledby={`${s.id}-title`}>
                  <h2 id={`${s.id}-title`} className="text-lg font-black text-secondary">{s.title}</h2>
                  <div className="mt-3 space-y-3 text-sm leading-7 text-slate-600">
                    {s.blocks.map((b, i) => block(b, `${s.id}-${i}`))}
                  </div>
                </section>
              ))}
            </div>
          </article>
        )}
      </div>
    </main>
  );
}
