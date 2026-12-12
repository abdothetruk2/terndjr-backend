import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Link, useParams, useSearchParams } from "react-router-dom";
import { AlertTriangle, ArrowLeft, ChevronDown, Code2, Loader2, Puzzle, Save, Server, Atom } from "lucide-react";
import api, { getErrorMessage } from "../../src/services/api";
import { PageHeader, Panel, Toggle, Field, ErrorState, EmptyState } from "../../src/components/admin/AdminUI";
import { useToast } from "../../src/context/ToastContext";
import useLanguage from "../../src/i18n/useLanguage";
import { FRONTEND_PLUGINS, SLOTS, isPluginEnabled, pluginConfig } from "../../src/plugins";
import { useSiteSettings } from "../../src/settings/SiteSettingsContext";
import ImageField from "../../src/components/admin/ImageField";
import { LANGUAGES } from "../../src/i18n/languages";
import { TranslateAllButton } from "../../src/components/admin/TranslateAll";

// Backend (Node.js) and frontend (React) plugins with the same name are one plugin.
function mergePlugins(backend, saved) {
  const byName = new Map();
  for (const p of backend) {
    byName.set(p.name, { name: p.name, title: p.title, description: p.description, version: p.version, author: p.author, backend: p, frontend: null, error: p.error, enabled: p.enabled, settings: p.settings, config: p.config });
  }
  for (const p of FRONTEND_PLUGINS) {
    const entry = byName.get(p.name);
    if (entry) {
      entry.frontend = p;
      const keys = new Set(entry.settings.map((f) => f.key));
      entry.settings = [...entry.settings, ...(p.settings || []).filter((f) => !keys.has(f.key))];
      entry.config = { ...pluginConfig(p, saved[p.name]), ...entry.config };
    } else {
      byName.set(p.name, {
        name: p.name, title: p.title || p.name, description: p.description || "", version: p.version || "", author: p.author || "",
        backend: null, frontend: p, error: null,
        enabled: isPluginEnabled(p, saved), settings: p.settings || [], config: pluginConfig(p, saved[p.name]),
      });
    }
  }
  return [...byName.values()].sort((a, b) => a.title.localeCompare(b.title));
}

export default function AdminPluginsPage() {
  const { t } = useLanguage("admin");
  const { name } = useParams();
  // ?edit=<plugin>: that plugin's settings open (the store's admin-only "Edit" links)
  const [params] = useSearchParams();
  const editName = params.get("edit");
  const [data, setData] = useState(null);
  const [error, setError] = useState("");

  const load = useCallback(async () => {
    setError("");
    try {
      const res = await api.get("/api/admin/plugins");
      setData(res.data);
    } catch (err) {
      setError(getErrorMessage(err));
    }
  }, []);
  useEffect(() => { load(); }, [load]);

  const plugins = useMemo(() => (data ? mergePlugins(data.backend, data.saved || {}) : []), [data]);

  if (error) return <div className="card"><ErrorState message={error} onRetry={load} /></div>;
  if (!data) return <div className="grid min-h-60 place-items-center"><Loader2 className="h-7 w-7 animate-spin text-primary-500" aria-label={t("plugins.loading")} /></div>;

  const current = name && plugins.find((p) => p.name === name);
  if (name) {
    const AdminPage = current?.frontend?.adminPage;
    return (
      <div className="max-w-5xl">
        {/* A plugin page with its own place in the sidebar (adminMenu.section) stands on its own */}
        {!current?.frontend?.adminMenu?.section && <Link to="/admin/plugins" className="mb-4 inline-flex items-center gap-1 text-sm font-bold text-primary-600 hover:underline"><ArrowLeft className="h-4 w-4" aria-hidden="true" /> {t("layout.nav.plugins")}</Link>}
        {AdminPage ? <AdminPage config={current.config} /> : <div className="card"><EmptyState icon={Puzzle} title={t("plugins.noPage")} /></div>}
      </div>
    );
  }

  return (
    <div className="max-w-5xl">
      <PageHeader title={t("layout.nav.plugins")} description={t("plugins.intro")} />
      <div className="space-y-4">
        {plugins.length === 0 && <div className="card"><EmptyState icon={Puzzle} title={t("plugins.none")} message={t("plugins.noneText")} /></div>}
        {plugins.map((plugin) => <PluginCard key={plugin.name} plugin={plugin} onSaved={load} startOpen={plugin.name === editName} />)}
        <DeveloperGuide events={data.events || []} hooks={data.hooks || []} />
      </div>
    </div>
  );
}

function PluginCard({ plugin, onSaved, startOpen = false }) {
  const { t } = useLanguage("admin");
  const toast = useToast();
  const site = useSiteSettings();
  const [enabled, setEnabled] = useState(plugin.enabled);
  const [config, setConfig] = useState(plugin.config);
  const [open, setOpen] = useState(startOpen && plugin.settings.length > 0);
  const [busy, setBusy] = useState(false);
  const cardRef = useRef(null);
  useEffect(() => { setEnabled(plugin.enabled); setConfig(plugin.config); }, [plugin]);
  // Opened from a link (?edit=<name>): bring it into view
  useEffect(() => {
    if (startOpen) cardRef.current?.scrollIntoView({ block: "start", behavior: "smooth" });
  }, [startOpen]);

  async function save(patch) {
    setBusy(true);
    try {
      await api.put(`/api/admin/plugins/${plugin.name}`, patch);
      await site.refresh(); // storefront parts of the plugin show/hide right away
      toast.success(patch.config ? t("plugins.settingsSaved") : patch.enabled ? t("plugins.enabled", { name: plugin.title }) : t("plugins.disabled", { name: plugin.title }));
      onSaved();
    } catch (err) {
      toast.error(getErrorMessage(err));
      setEnabled(plugin.enabled);
    } finally {
      setBusy(false);
    }
  }

  const slots = Object.keys(plugin.frontend?.slots || {});
  return (
    <section ref={cardRef} className={`card scroll-mt-24 overflow-hidden ${startOpen ? "ring-2 ring-primary-300" : ""}`}>
      <div className="flex flex-wrap items-start gap-4 p-5">
        <span className="grid h-11 w-11 shrink-0 place-items-center rounded-xl bg-primary-50 text-primary-600"><Puzzle className="h-5 w-5" aria-hidden="true" /></span>
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="font-extrabold text-secondary">{plugin.title}</h2>
            {plugin.version && <span className="text-xs text-slate-400">v{plugin.version}</span>}
            {plugin.backend && <span className="inline-flex items-center gap-1 rounded-full bg-emerald-50 px-2 py-0.5 text-[10px] font-extrabold text-emerald-700"><Server className="h-3 w-3" aria-hidden="true" /> Node.js</span>}
            {plugin.frontend && <span className="inline-flex items-center gap-1 rounded-full bg-sky-50 px-2 py-0.5 text-[10px] font-extrabold text-sky-700"><Atom className="h-3 w-3" aria-hidden="true" /> React</span>}
          </div>
          {plugin.description && <p className="mt-1 text-sm text-slate-600">{plugin.description}</p>}
          <p className="mt-1 font-mono text-[11px] text-slate-400" dir="ltr">
            {plugin.name}{plugin.author ? ` · ${plugin.author}` : ""}{slots.length ? ` · ${slots.join(", ")}` : ""}
          </p>
          {plugin.error && (
            <p className="mt-2 flex items-start gap-1.5 rounded-lg bg-rose-50 px-2.5 py-1.5 text-xs font-semibold text-rose-700">
              <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" /> {t("plugins.loadError", { message: plugin.error })}
            </p>
          )}
        </div>
        <div className="flex items-center gap-3">
          {busy && <Loader2 className="h-4 w-4 animate-spin text-slate-400" aria-hidden="true" />}
          <Toggle
            checked={enabled}
            disabled={busy || Boolean(plugin.error)}
            onChange={(value) => { setEnabled(value); save({ enabled: value }); }}
            label={<span className="sr-only">{t("plugins.toggle", { name: plugin.title })}</span>}
          />
        </div>
      </div>

      {(plugin.settings.length > 0 || plugin.frontend?.adminPage) && (
        <div className="flex flex-wrap items-center gap-2 border-t border-slate-100 px-5 py-2.5">
          {plugin.settings.length > 0 && (
            <button type="button" onClick={() => setOpen((v) => !v)} aria-expanded={open} className="inline-flex items-center gap-1 text-sm font-bold text-primary-600">
              {t("plugins.settings")} <ChevronDown className={`h-4 w-4 transition-transform ${open ? "rotate-180" : ""}`} aria-hidden="true" />
            </button>
          )}
          {plugin.frontend?.adminPage && <Link to={`/admin/plugins/${plugin.name}`} className="ms-auto text-sm font-bold text-primary-600 hover:underline">{t("plugins.openPage")}</Link>}
        </div>
      )}

      {open && (
        <form
          className="grid gap-4 border-t border-slate-100 bg-slate-50/60 p-5 sm:grid-cols-2"
          onSubmit={(e) => { e.preventDefault(); save({ config }); }}
        >
          {plugin.settings.map((field, i) => (
            <React.Fragment key={field.key}>
              {field.group && field.group !== plugin.settings[i - 1]?.group && (
                <h3 className="border-b border-slate-200 pb-1.5 text-xs font-extrabold uppercase tracking-wider text-slate-500 sm:col-span-2">{field.group}</h3>
              )}
              <SettingInput field={field} value={config[field.key]} onChange={(value) => setConfig((c) => ({ ...c, [field.key]: value }))} />
            </React.Fragment>
          ))}
          <div className="sm:col-span-2">
            <button type="submit" disabled={busy} className="btn-primary btn-sm"><Save className="h-4 w-4" aria-hidden="true" /> {t("plugins.saveSettings")}</button>
          </div>
        </form>
      )}
    </section>
  );
}

// Text per language: { en, ar, … }, with "Translate into all languages" from the language shown
function LocalizedInput({ field, value, onChange }) {
  const [lang, setLang] = useState("en");
  const current = value && typeof value === "object" ? value : { en: typeof value === "string" ? value : "" };
  const Tag = field.multiline ? "textarea" : "input";
  const translated = (result) => onChange({ ...current, ...Object.fromEntries(Object.entries(result).map(([code, values]) => [code, values.text])) });
  return (
    <div className="sm:col-span-2">
      <Field label={field.label} hint={field.help}>
        <div className="mb-1.5 flex flex-wrap gap-1" role="group" aria-label={field.label}>
          {LANGUAGES.map((l) => (
            <button key={l.code} type="button" onClick={() => setLang(l.code)} aria-pressed={lang === l.code} className={`rounded-lg px-2 py-1 text-[11px] font-bold ${lang === l.code ? "bg-primary-50 text-primary-700" : "text-slate-500 hover:bg-slate-100"}`}>
              {l.short}{current[l.code] ? "" : " ·"}
            </button>
          ))}
        </div>
        <Tag
          value={current[lang] || ""}
          onChange={(e) => onChange({ ...current, [lang]: e.target.value })}
          rows={field.multiline ? 3 : undefined}
          dir={lang === "ar" ? "rtl" : "ltr"}
          placeholder={lang !== "en" ? current.en || "" : ""}
          className="input"
        />
      </Field>
      <TranslateAllButton className="mt-2" from={lang} texts={{ text: current[lang] || "" }} onDone={translated} />
    </div>
  );
}

function SettingInput({ field, value, onChange }) {
  if (field.type === "boolean") {
    return <div className="sm:col-span-2"><Toggle checked={Boolean(value)} onChange={onChange} label={field.label} description={field.help} /></div>;
  }
  if (field.type === "image") {
    return <div className="sm:col-span-2"><ImageField label={field.label} value={value || ""} onChange={onChange} />{field.help && <p className="mt-1 text-[11px] text-slate-400">{field.help}</p>}</div>;
  }
  if (field.type === "localized") return <LocalizedInput field={field} value={value} onChange={onChange} />;
  let control;
  if (field.type === "list") {
    // One item per line, saved as a list of texts
    control = <textarea value={Array.isArray(value) ? value.join("\n") : value || ""} onChange={(e) => onChange(e.target.value.split("\n"))} onBlur={(e) => onChange(e.target.value.split("\n").map((x) => x.trim()).filter(Boolean))} rows={4} className="input" />;
  } else if (field.type === "date") control = <input type="date" value={value || ""} onChange={(e) => onChange(e.target.value)} className="input" dir="ltr" />;
  else if (field.type === "email") control = <input type="email" value={value || ""} onChange={(e) => onChange(e.target.value)} className="input" dir="ltr" autoComplete="off" />;
  else if (field.type === "textarea") control = <textarea value={value ?? ""} onChange={(e) => onChange(e.target.value)} rows={4} className="input" />;
  else if (field.type === "select") {
    control = (
      <select value={value ?? ""} onChange={(e) => onChange(e.target.value)} className="input">
        {(field.options || []).map((o) => <option key={o} value={o}>{o}</option>)}
      </select>
    );
  } else if (field.type === "color") {
    control = (
      <span className="flex items-center gap-2">
        <input type="color" value={/^#[0-9a-f]{6}$/i.test(value || "") ? value : "#000000"} onChange={(e) => onChange(e.target.value)} className="h-10 w-12 cursor-pointer rounded-lg border border-slate-200 bg-white p-1" aria-label={field.label} />
        <input value={value ?? ""} onChange={(e) => onChange(e.target.value)} className="input font-mono text-xs" dir="ltr" />
      </span>
    );
  } else if (field.type === "number") control = <input type="number" value={value ?? ""} onChange={(e) => onChange(e.target.value === "" ? "" : Number(e.target.value))} className="input" />;
  else control = <input type={field.type === "url" ? "url" : "text"} value={value ?? ""} onChange={(e) => onChange(e.target.value)} className="input" autoComplete="off" dir={field.type === "url" ? "ltr" : undefined} placeholder={field.secret && value ? "" : undefined} />;
  return <Field label={field.label} hint={field.help}>{control}</Field>;
}

function DeveloperGuide({ events, hooks }) {
  const { t } = useLanguage("admin");
  const [open, setOpen] = useState(false);
  return (
    <Panel
      title={t("plugins.devTitle")}
      description={t("plugins.devText")}
      actions={<button type="button" onClick={() => setOpen((v) => !v)} aria-expanded={open} className="btn-outline btn-sm"><Code2 className="h-4 w-4" aria-hidden="true" /> {open ? t("plugins.hide") : t("plugins.show")}</button>}
      bodyClassName={open ? "space-y-5 p-5 text-sm" : "hidden"}
    >
      {open && (
        <>
          <div className="grid gap-4 md:grid-cols-2">
            <div>
              <p className="mb-2 font-extrabold text-secondary">Node.js · Trend-jr-back/plugins/my-plugin.js</p>
              <pre className="overflow-auto rounded-xl bg-secondary-950 p-3 text-[11px] leading-relaxed text-slate-100" dir="ltr">{`// npm run plugin:new -- my-plugin --single
module.exports = {
  name: "my-plugin",
  title: "My plugin",
  settings: [{ key: "max", label: "Max total", type: "number", default: 500 }],
  register(api) {
    api.router.get("/hello", (req, res) => res.json({ hi: 1 }));
    api.hook("order:beforeCreate", (order) => {
      if (order.total > api.settings.max)
        throw api.error(400, "Please call us for big orders");
    });
    api.on("order:created", ({ order }) => api.store.set("last", order._id));
    api.schedule("1h", () => api.log("every hour"));
    const Visit = api.model("Visit", { path: String });
  },
};`}</pre>
            </div>
            <div>
              <p className="mb-2 font-extrabold text-secondary">React · src/plugins/my-plugin/index.jsx</p>
              <pre className="overflow-auto rounded-xl bg-secondary-950 p-3 text-[11px] leading-relaxed text-slate-100" dir="ltr">{`// npm run plugin:new -- my-plugin
import { definePlugin, usePluginApi, useCart } from "../sdk";

function Banner({ config }) {
  const { subtotal } = useCart();
  return <div className="container-page">{config.message}</div>;
}
function Page() {
  const pluginApi = usePluginApi("my-plugin");
  // await pluginApi.get("/hello"), pluginApi.admin.post("/x")
  return <main className="container-page">My page</main>;
}

export default definePlugin({
  name: "my-plugin",
  slots: { "home.afterHero": Banner },
  routes: [{ path: "/my-page", element: Page }],
  adminPage: () => <div>Admin page</div>,
  adminMenu: { label: "My plugin" },
});`}</pre>
            </div>
          </div>
          <div className="grid gap-4 md:grid-cols-2">
            <div>
              <p className="mb-2 font-extrabold text-secondary">{t("plugins.slots")}</p>
              <ul className="space-y-1 text-xs">
                {Object.entries(SLOTS).map(([slot, text]) => <li key={slot}><code className="rounded bg-slate-100 px-1.5 py-0.5 font-mono">{slot}</code> <span className="text-slate-500">{text}</span></li>)}
              </ul>
            </div>
            <div>
              <p className="mb-2 font-extrabold text-secondary">{t("plugins.events")}</p>
              <ul className="flex flex-wrap gap-1.5 text-xs">
                {events.map((event) => <li key={event}><code className="rounded bg-slate-100 px-1.5 py-0.5 font-mono">{event}</code></li>)}
              </ul>
              <p className="mb-2 mt-4 font-extrabold text-secondary">{t("plugins.hooks")}</p>
              <ul className="flex flex-wrap gap-1.5 text-xs">
                {hooks.map((h) => <li key={h}><code className="rounded bg-amber-50 px-1.5 py-0.5 font-mono text-amber-900">{h}</code></li>)}
              </ul>
              <p className="mt-3 text-xs text-slate-500">{t("plugins.guideFile")}</p>
            </div>
          </div>
        </>
      )}
    </Panel>
  );
}
