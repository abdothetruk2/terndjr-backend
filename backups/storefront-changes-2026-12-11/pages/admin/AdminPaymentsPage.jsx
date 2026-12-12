import React, { useCallback, useEffect, useState } from "react";
import { AlertTriangle, Banknote, CheckCircle2, CreditCard, FlaskConical, Landmark, Loader2, Save, Timer, Undo2, Wallet, Webhook, XCircle } from "lucide-react";
import api, { getErrorMessage } from "../../src/services/api";
import { PageHeader, Panel, Toggle, Field, ErrorState } from "../../src/components/admin/AdminUI";
import { useToast } from "../../src/context/ToastContext";
import useLanguage from "../../src/i18n/useLanguage";
import { mergeSettings } from "../../src/settings/theme";
import { ServiceStatus, CopyValue, Steps, SecretInput, ExternalLinkText, isMask } from "../../src/components/admin/ServiceParts";
import { loadPaymentOptions } from "../../src/utils/payments";

// Admin > Payments: what checkout offers. Cash on delivery and bank transfer need no keys;
// Stripe, PayPal and Mollie work as soon as their keys are entered and the method is on.
// Saved in settings.payments (PUT /api/admin/settings); keys come back as "••••••" and stay
// on the server. GET /api/admin/payments says what works and gives the webhook addresses.

const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const STRIPE_EVENTS = [
  "checkout.session.completed",
  "checkout.session.async_payment_succeeded",
  "checkout.session.async_payment_failed",
  "checkout.session.expired",
  "charge.refunded",
];
const PAYPAL_EVENTS = [
  "CHECKOUT.ORDER.APPROVED",
  "CHECKOUT.ORDER.COMPLETED",
  "PAYMENT.CAPTURE.COMPLETED",
  "PAYMENT.CAPTURE.PENDING",
  "PAYMENT.CAPTURE.DENIED",
  "PAYMENT.CAPTURE.REFUNDED",
  "PAYMENT.CAPTURE.REVERSED",
];

function EventList({ events }) {
  return (
    <ul className="mt-1 flex flex-wrap gap-1">
      {events.map((e) => <li key={e}><code className="rounded bg-slate-100 px-1.5 py-0.5 font-mono text-[11px] text-slate-700" dir="ltr">{e}</code></li>)}
    </ul>
  );
}

// "Test keys": asks the provider with the typed (or saved) keys, before saving
function KeyTest({ provider, body, disabled }) {
  const { t } = useLanguage("admin");
  const [state, setState] = useState({ busy: false, result: null, error: "" });
  useEffect(() => { setState({ busy: false, result: null, error: "" }); }, [JSON.stringify(body)]); // eslint-disable-line react-hooks/exhaustive-deps
  async function run() {
    setState({ busy: true, result: null, error: "" });
    try {
      const res = await api.post("/api/admin/payments/test", { provider, ...body });
      if (res.data.ok) setState({ busy: false, result: res.data, error: "" });
      else setState({ busy: false, result: null, error: res.data.error || t("payments.testFailed") });
    } catch (err) {
      setState({ busy: false, result: null, error: getErrorMessage(err) });
    }
  }
  const r = state.result;
  return (
    <div className="space-y-2">
      <button type="button" onClick={run} disabled={disabled || state.busy} className="btn-outline btn-sm">
        {state.busy ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> : <FlaskConical className="h-4 w-4" aria-hidden="true" />} {t("payments.test")}
      </button>
      {state.error && (
        <p className="flex items-start gap-2 rounded-xl bg-rose-50 px-3 py-2 text-sm font-semibold text-rose-700" role="alert">
          <XCircle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" /> <span className="[overflow-wrap:anywhere]">{state.error}</span>
        </p>
      )}
      {r && (
        <div className="rounded-xl bg-emerald-50 px-3 py-2 text-sm text-emerald-800" role="status">
          <p className="flex items-center gap-2 font-bold"><CheckCircle2 className="h-4 w-4" aria-hidden="true" /> {t(r.mode === "live" ? "payments.worksLive" : "payments.worksTest")}</p>
          {r.account && <p className="mt-0.5 text-xs">{t("payments.account", { account: r.account })}</p>}
          {r.methods?.length > 0 && <p className="mt-0.5 text-xs [overflow-wrap:anywhere]">{t("payments.methodsOn", { methods: r.methods.join(", ") })}</p>}
        </div>
      )}
    </div>
  );
}

function FromEnv({ source }) {
  const { t } = useLanguage("admin");
  return source === "env" ? <span className="ms-1 rounded bg-slate-100 px-1.5 py-0.5 text-[10px] font-bold text-slate-500">{t("payments.fromEnv")}</span> : null;
}

export default function AdminPaymentsPage() {
  const { t } = useLanguage("admin");
  const toast = useToast();
  const [saved, setSaved] = useState(null);
  const [draft, setDraft] = useState(null);
  const [status, setStatus] = useState(null);
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);

  const loadStatus = useCallback(() => api.get("/api/admin/payments").then((r) => setStatus(r.data)).catch(() => {}), []);
  const load = useCallback(async () => {
    setError("");
    try {
      const res = await api.get("/api/admin/settings");
      const value = mergeSettings(res.data).payments;
      setSaved(value);
      setDraft(value);
      await loadStatus();
    } catch (err) {
      setError(getErrorMessage(err));
    }
  }, [loadStatus]);
  useEffect(() => { load(); }, [load]);

  const dirty = saved && draft && !same(saved, draft);
  const set = (patch) => setDraft((d) => ({ ...d, ...patch }));

  async function save() {
    setSaving(true);
    try {
      const res = await api.put("/api/admin/settings", { payments: draft });
      const value = mergeSettings(res.data).payments;
      setSaved(value);
      setDraft(value);
      await loadStatus();
      loadPaymentOptions(true).catch(() => {}); // checkout and footer follow at once
      toast.success(t("payments.saved"));
    } catch (err) {
      toast.error(getErrorMessage(err));
    } finally {
      setSaving(false);
    }
  }

  if (error && !draft) return <div className="card"><ErrorState message={error} onRetry={load} /></div>;
  if (!draft) return <div className="grid min-h-[50vh] place-items-center"><Loader2 className="h-8 w-8 animate-spin text-primary-500" aria-label={t("payments.loading")} /></div>;

  const p = status?.providers || {};
  const sources = status?.sources || {};
  // A key typed here is tested before saving; "••••••" (or nothing) tests the saved one
  const typed = (v) => (v && !isMask(v) ? v : undefined);
  const providerState = (id) => {
    if (!draft[id]) return "off";
    const s = p[id];
    if (!s?.configured) return "setup";
    return s.mode === "live" ? "live" : "test";
  };
  const stateLabel = (id) => {
    const state = providerState(id);
    return state === "live" || state === "test" ? t(`payments.mode.${state}`) : undefined;
  };
  const bankReady = draft.bankTransfer && draft.bankIban && draft.bankHolder;
  // A PayPal key pair is there: typed here, saved, or in the server's .env
  const paypalHasKeys = (env) => {
    const Env = env === "live" ? "Live" : "Sandbox";
    return Boolean(draft[`paypal${Env}ClientId`] && draft[`paypal${Env}ClientSecret`]) || Boolean(p.paypal?.keys?.[env]);
  };

  return (
    <div className="max-w-4xl">
      <PageHeader
        title={t("layout.nav.payments")}
        description={t("payments.intro")}
        actions={(
          <div className="flex flex-wrap items-center gap-2">
            {dirty && <span className="rounded-full bg-amber-100 px-2.5 py-1 text-xs font-bold text-amber-800">{t("appearance.unsaved")}</span>}
            <button type="button" onClick={() => setDraft(saved)} disabled={!dirty || saving} className="btn-outline btn-sm"><Undo2 className="h-4 w-4" aria-hidden="true" /> {t("appearance.discard")}</button>
            <button type="button" onClick={save} disabled={!dirty || saving} className="btn-primary btn-sm">
              {saving ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> : <Save className="h-4 w-4" aria-hidden="true" />} {t("appearance.save")}
            </button>
          </div>
        )}
      />

      <div className="space-y-4">
        {/* What checkout offers right now */}
        <Panel title={t("payments.overview")} bodyClassName="space-y-3 p-5">
          {status?.ready?.length
            ? <p className="text-sm text-slate-700">{t("payments.readyNow", { methods: status.ready.map((id) => t(`payments.methodNames.${id}`)).join(", ") })}</p>
            : <p className="flex items-center gap-2 text-sm font-semibold text-rose-700"><AlertTriangle className="h-4 w-4" aria-hidden="true" /> {t("payments.noneReady")}</p>}
          {status && !status.apiPublic && (
            <p className="flex items-start gap-2 rounded-xl bg-amber-50 px-3 py-2 text-xs text-amber-900">
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" /> {t("payments.notPublic", { url: status.apiUrl })}
            </p>
          )}
          {status && <p className="text-xs text-slate-500">{t("payments.returnPages", { url: status.storeUrl })}</p>}
        </Panel>

        {/* Cash on delivery */}
        <Panel
          title={<span className="flex items-center gap-2.5"><Banknote className="h-5 w-5 text-primary-600" aria-hidden="true" /> {t("payments.cod.title")}</span>}
          description={t("payments.cod.text")}
          actions={<ServiceStatus state={draft.cod ? "on" : "off"} />}
          bodyClassName="p-5"
        >
          <Toggle checked={draft.cod} onChange={(cod) => set({ cod })} label={t("payments.cod.toggle")} />
        </Panel>

        {/* Bank transfer in advance */}
        <Panel
          title={<span className="flex items-center gap-2.5"><Landmark className="h-5 w-5 text-primary-600" aria-hidden="true" /> {t("payments.bank.title")}</span>}
          description={t("payments.bank.text")}
          actions={<ServiceStatus state={!draft.bankTransfer ? "off" : bankReady ? "on" : "setup"} />}
          bodyClassName="grid gap-4 p-5 md:grid-cols-2"
        >
          <div className="md:col-span-2"><Toggle checked={draft.bankTransfer} onChange={(bankTransfer) => set({ bankTransfer })} label={t("payments.bank.toggle")} /></div>
          <Field label={t("payments.bank.holder")}><input value={draft.bankHolder || ""} onChange={(e) => set({ bankHolder: e.target.value })} maxLength={100} className="input" /></Field>
          <Field label="IBAN"><input value={draft.bankIban || ""} onChange={(e) => set({ bankIban: e.target.value.toUpperCase() })} maxLength={42} dir="ltr" placeholder="DE89 3704 0044 0532 0130 00" className="input font-mono" /></Field>
          <Field label="BIC"><input value={draft.bankBic || ""} onChange={(e) => set({ bankBic: e.target.value.toUpperCase().replace(/\s/g, "") })} maxLength={11} dir="ltr" placeholder="COBADEFFXXX" className="input font-mono" /></Field>
          <Field label={t("payments.bank.name")}><input value={draft.bankName || ""} onChange={(e) => set({ bankName: e.target.value })} maxLength={100} className="input" /></Field>
          <Field label={t("payments.bank.days")} hint={t("payments.bank.daysHint")}>
            <input type="number" min={1} max={30} value={draft.bankDays} onChange={(e) => set({ bankDays: Math.max(1, Math.min(30, Number(e.target.value) || 1)) })} className="input w-28" />
          </Field>
        </Panel>

        {/* Stripe */}
        <Panel
          title={<span className="flex items-center gap-2.5"><CreditCard className="h-5 w-5 text-[#635bff]" aria-hidden="true" /> Stripe</span>}
          description={t("payments.stripe.text")}
          actions={<ServiceStatus state={providerState("stripe")} label={stateLabel("stripe")} />}
          bodyClassName="grid gap-5 p-5 md:grid-cols-2"
        >
          <div className="space-y-4">
            <Toggle checked={draft.stripe} onChange={(stripe) => set({ stripe })} label={t("payments.stripe.toggle")} />
            <Field label={<>{t("payments.stripe.secretKey")}<FromEnv source={sources.stripeSecretKey} /></>} hint={t("payments.stripe.secretKeyHint")}>
              <SecretInput value={draft.stripeSecretKey} onChange={(stripeSecretKey) => set({ stripeSecretKey })} placeholder="sk_test_…" />
            </Field>
            <Field label={<>{t("payments.stripe.webhookSecret")}<FromEnv source={sources.stripeWebhookSecret} /></>} hint={t("payments.stripe.webhookSecretHint")}>
              <SecretInput value={draft.stripeWebhookSecret} onChange={(stripeWebhookSecret) => set({ stripeWebhookSecret })} placeholder="whsec_…" />
            </Field>
            <KeyTest provider="stripe" body={{ stripeSecretKey: typed(draft.stripeSecretKey) }} disabled={!draft.stripeSecretKey && !p.stripe?.configured} />
            {p.stripe?.configured && !p.stripe?.webhookSecret && (
              <p className="flex items-start gap-2 text-xs text-amber-800"><AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" /> {t("payments.stripe.noSigning")}</p>
            )}
          </div>
          <div className="rounded-xl bg-slate-50 p-4">
            <p className="mb-2 text-xs font-extrabold text-secondary">{t("integrations.howTo")}</p>
            <Steps items={[
              <>{t("payments.stripe.step1")} <ExternalLinkText href="https://dashboard.stripe.com/apikeys">dashboard.stripe.com/apikeys</ExternalLinkText></>,
              <>{t("payments.stripe.step2")} <ExternalLinkText href="https://dashboard.stripe.com/webhooks">dashboard.stripe.com/webhooks</ExternalLinkText>{p.stripe?.webhookUrl && <CopyValue value={p.stripe.webhookUrl} />}</>,
              <>{t("payments.stripe.step3")}<EventList events={STRIPE_EVENTS} /></>,
              t("payments.stripe.step4"),
              <>{t("payments.stripe.step5")} <ExternalLinkText href="https://dashboard.stripe.com/settings/payment_methods">{t("payments.stripe.methodsLink")}</ExternalLinkText></>,
              t("payments.stripe.step6"),
            ]} />
          </div>
        </Panel>

        {/* PayPal: a Sandbox app and a Live app, each with its own Client ID and Secret */}
        <Panel
          title={<span className="flex items-center gap-2.5"><Wallet className="h-5 w-5 text-[#003087]" aria-hidden="true" /> PayPal</span>}
          description={t("payments.paypal.text")}
          actions={<ServiceStatus state={providerState("paypal")} label={stateLabel("paypal")} />}
          bodyClassName="space-y-5 p-5"
        >
          <div className="grid gap-4 md:grid-cols-2">
            <Toggle checked={draft.paypal} onChange={(paypal) => set({ paypal })} label={t("payments.paypal.toggle")} />
            <Field label={t("payments.paypal.mode")} hint={t("payments.paypal.modeHint")}>
              <select value={draft.paypalMode} onChange={(e) => set({ paypalMode: e.target.value })} className="input">
                <option value="sandbox">{t("payments.paypal.sandbox")}</option>
                <option value="live">{t("payments.paypal.live")}</option>
              </select>
            </Field>
          </div>
          {draft.paypal && !(draft.paypalMode === "live" ? paypalHasKeys("live") : paypalHasKeys("sandbox")) && (
            <p className="flex items-start gap-2 rounded-xl bg-amber-50 px-3 py-2 text-xs font-semibold text-amber-900" role="alert">
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" /> {t(draft.paypalMode === "live" ? "payments.paypal.missingLive" : "payments.paypal.missingSandbox")}
            </p>
          )}

          <div className="grid gap-4 md:grid-cols-2">
            {["sandbox", "live"].map((env) => {
              const Env = env === "live" ? "Live" : "Sandbox";
              const idKey = `paypal${Env}ClientId`;
              const secretKey = `paypal${Env}ClientSecret`;
              const active = draft.paypalMode === env;
              return (
                <fieldset key={env} className={`space-y-3 rounded-xl border p-4 ${active ? "border-primary-300 bg-primary-50/40" : "border-slate-200"}`}>
                  <legend className="flex flex-wrap items-center gap-2 px-1 text-sm font-extrabold text-secondary">
                    {t(`payments.paypal.${env}App`)}
                    {active && <span className="rounded-full bg-primary-100 px-2 py-0.5 text-[10px] font-bold text-primary-700">{t("payments.paypal.usedNow")}</span>}
                  </legend>
                  <Field label={<>Client ID<FromEnv source={sources[idKey]} /></>}>
                    <input value={draft[idKey] || ""} onChange={(e) => set({ [idKey]: e.target.value.trim() })} maxLength={120} dir="ltr" className="input font-mono text-xs" autoComplete="off" spellCheck={false} />
                  </Field>
                  <Field label={<>Secret<FromEnv source={sources[secretKey]} /></>} hint={t("integrations.secretHint")}>
                    <SecretInput value={draft[secretKey]} onChange={(value) => set({ [secretKey]: value })} />
                  </Field>
                  <KeyTest
                    provider="paypal"
                    body={{ paypalMode: env, paypalClientId: draft[idKey] || undefined, paypalClientSecret: typed(draft[secretKey]) }}
                    disabled={!(draft[idKey] || paypalHasKeys(env))}
                  />
                </fieldset>
              );
            })}
          </div>

          <div className="rounded-xl bg-slate-50 p-4">
            <p className="mb-1 text-xs font-extrabold text-secondary">{t("payments.paypal.needTitle")}</p>
            <ul className="mb-3 list-disc space-y-1 ps-5 text-xs leading-5 text-slate-600">
              <li>{t("payments.paypal.need1")}</li>
              <li>{t("payments.paypal.need2")}</li>
              <li>{t("payments.paypal.need3")}</li>
            </ul>
            <p className="mb-2 text-xs font-extrabold text-secondary">{t("integrations.howTo")}</p>
            <Steps items={[
              <>{t("payments.paypal.step1")} <ExternalLinkText href="https://developer.paypal.com/dashboard/applications">developer.paypal.com</ExternalLinkText></>,
              t("payments.paypal.step2"),
              t("payments.paypal.step3"),
              <>{t("payments.paypal.step4")}{p.paypal?.webhookUrl && <CopyValue value={p.paypal.webhookUrl} />}<EventList events={PAYPAL_EVENTS} /></>,
              t("payments.paypal.step5"),
              <>{t("payments.paypal.step6")} <ExternalLinkText href="https://developer.paypal.com/dashboard/accounts">{t("payments.paypal.sandboxAccounts")}</ExternalLinkText></>,
              t("payments.paypal.step7"),
            ]} />
          </div>
        </Panel>

        {/* Mollie */}
        <Panel
          title={<span className="flex items-center gap-2.5"><CreditCard className="h-5 w-5 text-slate-900" aria-hidden="true" /> Mollie</span>}
          description={t("payments.mollie.text")}
          actions={<ServiceStatus state={providerState("mollie")} label={stateLabel("mollie")} />}
          bodyClassName="grid gap-5 p-5 md:grid-cols-2"
        >
          <div className="space-y-4">
            <Toggle checked={draft.mollie} onChange={(mollie) => set({ mollie })} label={t("payments.mollie.toggle")} />
            <Field label={<>{t("payments.mollie.apiKey")}<FromEnv source={sources.mollieApiKey} /></>} hint={t("integrations.secretHint")}>
              <SecretInput value={draft.mollieApiKey} onChange={(mollieApiKey) => set({ mollieApiKey })} placeholder="test_…" />
            </Field>
            <KeyTest provider="mollie" body={{ mollieApiKey: typed(draft.mollieApiKey) }} disabled={!draft.mollieApiKey && !p.mollie?.configured} />
          </div>
          <div className="rounded-xl bg-slate-50 p-4">
            <p className="mb-2 text-xs font-extrabold text-secondary">{t("integrations.howTo")}</p>
            <Steps items={[
              <>{t("payments.mollie.step1")} <ExternalLinkText href="https://my.mollie.com/dashboard/developers/api-keys">my.mollie.com</ExternalLinkText></>,
              t("payments.mollie.step2"),
              <>{t("payments.mollie.step3")}{p.mollie?.webhookUrl && <CopyValue value={p.mollie.webhookUrl} />}</>,
            ]} />
          </div>
        </Panel>

        {/* Unpaid online orders */}
        <Panel
          title={<span className="flex items-center gap-2.5"><Timer className="h-5 w-5 text-primary-600" aria-hidden="true" /> {t("payments.hold.title")}</span>}
          description={t("payments.hold.text")}
          bodyClassName="p-5"
        >
          <Field label={t("payments.hold.minutes")} hint={t("payments.hold.hint")}>
            <input type="number" min={0} max={10080} value={draft.holdMinutes} onChange={(e) => set({ holdMinutes: Math.max(0, Math.min(10080, Number(e.target.value) || 0)) })} className="input w-32" />
          </Field>
        </Panel>

        <p className="flex items-start gap-2 px-1 text-xs text-slate-500">
          <Webhook className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" /> {t("payments.testing")}
        </p>
      </div>
    </div>
  );
}
