import React, { useState } from "react";
import { AlertTriangle, CheckCircle2, Loader2, Mail, Send, XCircle } from "lucide-react";
import api, { getErrorMessage } from "../../services/api";
import { Panel, Field } from "./AdminUI";
import { ServiceStatus, SecretInput, ExternalLinkText, Steps } from "./ServiceParts";
import useLanguage from "../../i18n/useLanguage";

// Admin > Sign-in & services > Email (settings.mail): how the store sends its order emails.
// The server sends the order receipt (§ 312i BGB), the contract confirmation with the terms,
// the withdrawal policy and the model form (§ 312f BGB), the acknowledgement of a withdrawal
// (§ 356a BGB) and copies to the shop. Empty fields use the server's .env (status.sources).

export const MAIL_PROVIDERS = ["smtp", "brevo", "resend", "postmark", "mailgun", "sendgrid"];
const NAMES = { smtp: "SMTP", brevo: "Brevo", resend: "Resend", postmark: "Postmark", mailgun: "Mailgun", sendgrid: "SendGrid" };
// Where each service shows its API key
const KEY_PAGES = {
  brevo: "https://app.brevo.com/settings/keys/api",
  resend: "https://resend.com/api-keys",
  postmark: "https://account.postmarkapp.com/servers",
  mailgun: "https://app.mailgun.com/settings/api_security",
  sendgrid: "https://app.sendgrid.com/settings/api_keys",
};
// Mailbox providers' SMTP servers (SSL/TLS on port 465)
const SMTP_PRESETS = [
  ["Hostinger", "smtp.hostinger.com"],
  ["IONOS", "smtp.ionos.de"],
  ["Strato", "smtp.strato.de"],
  ["Gmail / Google Workspace", "smtp.gmail.com"],
];
const EMAIL = /^\S+@\S+\.\S+$/;
const HOST = /^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)*$/i;
const filled = (value) => Boolean(String(value ?? "").trim());

// The service these (maybe unsaved) values send with. status: GET /api/admin/mail
export function mailProvider(mail, status) {
  if (mail.provider === "off") return "off";
  if (MAIL_PROVIDERS.includes(mail.provider)) return mail.provider;
  return status?.envProvider || "off"; // "" = the server's MAIL_PROVIDER
}

// What is missing (integrations.mail.problem.<key>), or null when emails can go out
export function mailProblem(mail, status) {
  const provider = mailProvider(mail, status);
  const has = (field) => filled(mail[field]) || status?.sources?.[field] === "env";
  if (provider === "off") return "off";
  if (!has("from") || (filled(mail.from) && !EMAIL.test(mail.from.trim()))) return "from";
  if (provider === "smtp") return !has("smtpHost") || (has("smtpUser") && !has("smtpPass")) ? "smtp" : null;
  if (!has("apiKey")) return "apiKey";
  if (provider === "mailgun" && !has("mailgunDomain")) return "mailgunDomain";
  return null;
}

export default function MailPanel({ mail, saved, status, storeEmail = "", storeName = "", onChange }) {
  const { t, lang } = useLanguage("admin");
  const [test, setTest] = useState({ busy: false, result: null, error: "" });
  const [testTo, setTestTo] = useState("");
  const set = (patch) => {
    onChange({ ...mail, ...patch });
    setTest({ busy: false, result: null, error: "" });
  };
  const provider = mailProvider(mail, status);
  const problem = mailProblem(mail, status);
  const state = problem === "off" ? "off" : problem ? "setup" : "on";
  const envProvider = status?.envProvider || "";
  const fromEnv = (field) => !filled(mail[field]) && status?.sources?.[field] === "env";
  const envHint = t("integrations.mail.fromServer");
  const emailError = (value) => (filled(value) && !EMAIL.test(value.trim()) ? t("integrations.mail.emailInvalid") : "");
  const hostError = (value) => (filled(value) && !HOST.test(value.trim()) ? t("integrations.mail.hostInvalid") : "");
  const storeDefault = storeEmail ? t("integrations.mail.storeEmailDefault", { email: storeEmail }) : t("integrations.mail.storeEmailMissing");
  const unsaved = JSON.stringify(mail) !== JSON.stringify(saved);
  const testToError = emailError(testTo);
  const canTest = !problem && !testToError && !hostError(mail.smtpHost) && !hostError(mail.mailgunDomain)
    && !emailError(mail.replyTo) && !emailError(mail.notify);

  async function sendTest() {
    setTest({ busy: true, result: null, error: "" });
    try {
      const res = await api.post("/api/admin/mail/test", { mail, to: testTo.trim(), lang: lang === "de" ? "de" : "en" });
      setTest(res.data?.ok ? { busy: false, result: res.data, error: "" } : { busy: false, result: null, error: res.data?.error || "" });
    } catch (err) {
      setTest({ busy: false, result: null, error: getErrorMessage(err) });
    }
  }

  return (
    <Panel
      title={<span className="flex items-center gap-2.5"><Mail className="h-5 w-5 text-primary-600" aria-hidden="true" /> {t("integrations.mail.title")}</span>}
      description={t("integrations.mail.text")}
      actions={<ServiceStatus state={state} />}
      bodyClassName="grid gap-5 p-5 md:grid-cols-2"
    >
      <div className="space-y-4">
        <Field label={t("integrations.mail.service")}>
          <select value={mail.provider || ""} onChange={(e) => set({ provider: e.target.value })} className="input">
            <option value="">{envProvider ? t("integrations.mail.fromEnv", { name: NAMES[envProvider] || envProvider }) : t("integrations.mail.off")}</option>
            {(envProvider || mail.provider === "off") && <option value="off">{t("integrations.mail.off")}</option>}
            <option value="smtp">{t("integrations.mail.smtpOption")}</option>
            {MAIL_PROVIDERS.filter((id) => id !== "smtp").map((id) => <option key={id} value={id}>{NAMES[id]}</option>)}
          </select>
        </Field>

        {provider !== "off" && (
          <>
            <Field label={t("integrations.mail.from")} hint={fromEnv("from") ? envHint : t("integrations.mail.fromHint")} error={emailError(mail.from)}>
              <input type="email" value={mail.from || ""} onChange={(e) => set({ from: e.target.value.trim() })} dir="ltr" maxLength={200} placeholder="shop@trend-gr.de" className="input" />
            </Field>
            <div className="grid gap-4 sm:grid-cols-2">
              <Field label={t("integrations.mail.fromName")}>
                <input value={mail.fromName || ""} onChange={(e) => set({ fromName: e.target.value })} maxLength={100} placeholder={storeName || "trend gr"} className="input" />
              </Field>
              <Field label={t("integrations.mail.replyTo")} hint={storeDefault} error={emailError(mail.replyTo)}>
                <input type="email" value={mail.replyTo || ""} onChange={(e) => set({ replyTo: e.target.value.trim() })} dir="ltr" maxLength={200} placeholder={storeEmail} className="input" />
              </Field>
            </div>
            <Field label={t("integrations.mail.notify")} hint={storeDefault} error={emailError(mail.notify)}>
              <input type="email" value={mail.notify || ""} onChange={(e) => set({ notify: e.target.value.trim() })} dir="ltr" maxLength={200} placeholder={storeEmail} className="input" />
            </Field>

            {provider === "smtp" ? (
              <>
                <div>
                  <p className="mb-1.5 text-xs font-bold text-slate-600">{t("integrations.mail.presets")}</p>
                  <div className="flex flex-wrap gap-1.5">
                    {SMTP_PRESETS.map(([name, host]) => (
                      <button key={host} type="button" onClick={() => set({ smtpHost: host, smtpPort: 465 })} aria-pressed={mail.smtpHost === host}
                        className={`rounded-full border px-2.5 py-1 text-xs font-bold transition ${mail.smtpHost === host ? "border-primary-500 bg-primary-50 text-primary-700" : "border-slate-200 bg-white text-slate-600 hover:border-primary-300"}`}>
                        {name}
                      </button>
                    ))}
                  </div>
                </div>
                <div className="grid gap-4 sm:grid-cols-[1fr_8rem]">
                  <Field label={t("integrations.mail.smtpHost")} hint={fromEnv("smtpHost") ? envHint : ""} error={hostError(mail.smtpHost)}>
                    <input value={mail.smtpHost || ""} onChange={(e) => set({ smtpHost: e.target.value.trim() })} dir="ltr" maxLength={200} placeholder="smtp.hostinger.com" autoComplete="off" className="input font-mono text-xs" />
                  </Field>
                  <Field label={t("integrations.mail.smtpPort")} hint={(Number(mail.smtpPort) || 465) === 465 ? "SSL/TLS" : "STARTTLS"}>
                    {/* "" while typing: the server takes it as 465 */}
                    <input type="number" min={1} max={65535} value={mail.smtpPort ?? 465} onChange={(e) => set({ smtpPort: e.target.value === "" ? "" : Math.min(65535, Math.max(1, Math.round(Number(e.target.value)) || 465)) })} dir="ltr" className="input" />
                  </Field>
                </div>
                <div className="grid gap-4 sm:grid-cols-2">
                  <Field label={t("integrations.mail.smtpUser")} hint={fromEnv("smtpUser") ? envHint : t("integrations.mail.smtpUserHint")}>
                    <input value={mail.smtpUser || ""} onChange={(e) => set({ smtpUser: e.target.value.trim() })} dir="ltr" maxLength={200} placeholder="shop@trend-gr.de" autoComplete="off" className="input" />
                  </Field>
                  <Field label={t("integrations.mail.smtpPass")} hint={fromEnv("smtpPass") ? envHint : t("integrations.secretHint")}>
                    <SecretInput value={mail.smtpPass} onChange={(smtpPass) => set({ smtpPass })} />
                  </Field>
                </div>
                {mail.smtpHost === "smtp.gmail.com" && <p className="text-xs text-slate-500">{t("integrations.mail.gmailHint")}</p>}
              </>
            ) : (
              <>
                <Field label={t("integrations.mail.apiKey")} hint={fromEnv("apiKey") ? envHint : t("integrations.secretHint")}>
                  <SecretInput value={mail.apiKey} onChange={(apiKey) => set({ apiKey })} />
                </Field>
                <p className="-mt-2 text-xs text-slate-500">
                  {t(`integrations.mail.keyWhere.${provider}`)} <ExternalLinkText href={KEY_PAGES[provider]}>{new URL(KEY_PAGES[provider]).hostname}</ExternalLinkText>
                </p>
                {provider === "mailgun" && (
                  <div className="grid gap-4 sm:grid-cols-[1fr_10rem]">
                    <Field label={t("integrations.mail.mailgunDomain")} hint={fromEnv("mailgunDomain") ? envHint : ""} error={hostError(mail.mailgunDomain)}>
                      <input value={mail.mailgunDomain || ""} onChange={(e) => set({ mailgunDomain: e.target.value.trim() })} dir="ltr" maxLength={200} placeholder="mg.trend-gr.de" className="input font-mono text-xs" />
                    </Field>
                    <Field label={t("integrations.mail.mailgunRegion")}>
                      <select value={mail.mailgunRegion || "eu"} onChange={(e) => set({ mailgunRegion: e.target.value })} className="input">
                        <option value="eu">{t("integrations.mail.regionEu")}</option>
                        <option value="us">{t("integrations.mail.regionUs")}</option>
                      </select>
                    </Field>
                  </div>
                )}
              </>
            )}

            {/* Test email: with the values above, saved or not */}
            <div className="rounded-xl border border-slate-200 p-3">
              <Field label={t("integrations.mail.testTo")} error={testToError}>
                <div className="flex flex-col gap-2 sm:flex-row">
                  <input type="email" value={testTo} onChange={(e) => { setTestTo(e.target.value); setTest({ busy: false, result: null, error: "" }); }} dir="ltr" maxLength={200} placeholder={t("integrations.mail.testToPlaceholder")} className="input flex-1" />
                  <button type="button" onClick={sendTest} disabled={test.busy || !canTest} className="btn-outline shrink-0">
                    {test.busy ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> : <Send className="h-4 w-4" aria-hidden="true" />} {t("integrations.mail.test")}
                  </button>
                </div>
              </Field>
              {test.error && (
                <p className="mt-2 flex items-start gap-2 rounded-xl bg-rose-50 px-3 py-2 text-sm font-semibold text-rose-700" role="alert">
                  <XCircle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
                  <span>{t("integrations.mail.testFailed")} <span className="break-all font-mono text-xs" dir="ltr">{test.error}</span></span>
                </p>
              )}
              {test.error && provider === "smtp" && /Could not reach the mail server|did not answer/.test(test.error) && (
                <p className="mt-2 text-xs font-semibold text-slate-600">{t("integrations.mail.portsBlocked")}</p>
              )}
              {test.result && (
                <div className="mt-2 space-y-1 rounded-xl bg-emerald-50 px-3 py-2 text-sm" role="status">
                  <p className="flex items-start gap-2 font-bold text-emerald-800"><CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" /> {t("integrations.mail.testSent", { to: test.result.to, service: NAMES[test.result.provider] || test.result.provider })}</p>
                  {unsaved && <p className="text-xs font-semibold text-amber-800">{t("integrations.mail.testUnsaved")}</p>}
                </div>
              )}
            </div>
          </>
        )}

        {problem && (
          <p className={`flex items-start gap-2 rounded-xl px-3 py-2 text-xs font-semibold ${problem === "off" ? "bg-amber-50 text-amber-900" : "bg-slate-50 text-slate-600"}`} role="note">
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" /> {t(`integrations.mail.problem.${problem}`)}
          </p>
        )}
      </div>

      <div className="space-y-4 rounded-xl bg-slate-50 p-4">
        <div>
          <p className="mb-2 text-xs font-extrabold text-secondary">{t("integrations.mail.whatTitle")}</p>
          <Steps items={[t("integrations.mail.what1"), t("integrations.mail.what2"), t("integrations.mail.what3"), t("integrations.mail.what4")]} />
        </div>
        <div>
          <p className="mb-2 text-xs font-extrabold text-secondary">{t("integrations.howTo")}</p>
          <Steps items={provider === "smtp" || provider === "off"
            ? [t("integrations.mail.smtpStep1"), t("integrations.mail.smtpStep2"), t("integrations.mail.smtpStep3"), t("integrations.mail.stepTest")]
            : [t("integrations.mail.apiStep1", { name: NAMES[provider] }), t("integrations.mail.apiStep2"), t("integrations.mail.apiStep3"), t("integrations.mail.stepTest")]} />
        </div>
        <p className="text-xs text-slate-500">{t("integrations.mail.domainNote")}</p>
      </div>
    </Panel>
  );
}
