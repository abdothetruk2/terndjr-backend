import React, { useCallback, useEffect, useState } from "react";
import { useNavigate } from "react-router-dom";
import { ShieldCheck, LogOut, Database, RefreshCw, Trash2 } from "lucide-react";
import api, { getErrorMessage } from "../../src/services/api";
import { useToast } from "../../src/context/ToastContext";
import { API_URL } from "../../src/services/api";
import { useAuth } from "../../src/context/AuthContext";
import { PageHeader, Panel, StatusBadge } from "../../src/components/admin/AdminUI";
import { ProfileForm, PasswordForm } from "../../src/components/account/AccountForms";
import useLanguage from "../../src/i18n/useLanguage";
import LanguageSwitcher from "../../src/components/LanguageSwitcher";
import { isRemembered } from "../../src/services/authToken";

export default function AdminSettingsPage() {
  const { t } = useLanguage("admin");
  return (
    <div className="max-w-3xl">
      <PageHeader title={t("layout.nav.settings")} description={t("settings.intro")} />
      <div className="space-y-6">
        <Panel title={t("language.label")} description={t("settings.languageText")} bodyClassName="p-5">
          <LanguageSwitcher variant="list" className="max-w-md" />
        </Panel>
        <ProfileForm />
        <PasswordForm />
        <CachePanel />
        <SessionPanel />
      </div>
    </div>
  );
}

function SessionPanel() {
  const { user, logout } = useAuth();
  const navigate = useNavigate();
  const { t } = useLanguage("admin");
  const remembered = isRemembered();

  async function handleSignOut() {
    await logout();
    navigate("/login");
  }

  return (
    <Panel title={t("settings.session")}>
      <dl className="divide-y divide-slate-100 text-sm">
        <div className="flex flex-wrap items-center justify-between gap-2 px-5 py-3">
          <dt className="text-slate-500">{t("settings.role")}</dt>
          <dd><StatusBadge kind="role" status={user?.role} /></dd>
        </div>
        <div className="flex flex-wrap items-center justify-between gap-2 px-5 py-3">
          <dt className="text-slate-500">{t("settings.device")}</dt>
          <dd className="font-semibold text-slate-800">{remembered ? t("settings.remembered") : t("settings.tabOnly")}</dd>
        </div>
        <div className="flex flex-wrap items-center justify-between gap-2 px-5 py-3">
          <dt className="text-slate-500">{t("settings.api")}</dt>
          <dd className="font-mono text-xs text-slate-700" dir="ltr">{API_URL}</dd>
        </div>
      </dl>
      <div className="flex flex-wrap items-center justify-between gap-3 border-t border-slate-100 px-5 py-4">
        <p className="flex items-start gap-2 text-xs text-slate-500">
          <ShieldCheck className="mt-0.5 h-4 w-4 shrink-0 text-emerald-500" aria-hidden="true" />
          {t("settings.serverChecks")}
        </p>
        <button type="button" onClick={handleSignOut} className="btn-outline btn-sm text-rose-600">
          <LogOut className="h-4 w-4" aria-hidden="true" /> {t("nav.signOut")}
        </button>
      </div>
    </Panel>
  );
}

// Response cache of the public API (Redis, or memory when Redis isn't set up)
function CachePanel() {
  const { t } = useLanguage("admin");
  const toast = useToast();
  const [info, setInfo] = useState(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      const res = await api.get("/api/admin/cache");
      setInfo(res.data);
    } catch (err) {
      setInfo({ error: getErrorMessage(err) });
    }
  }, []);
  useEffect(() => { load(); }, [load]);

  async function clear() {
    setBusy(true);
    try {
      const res = await api.post("/api/admin/cache/clear");
      setInfo(res.data);
      toast.success(t("cachePanel.cleared"));
    } catch (err) {
      toast.error(getErrorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  const requests = (info?.hits || 0) + (info?.misses || 0);
  const rows = info && !info.error ? [
    [t("cachePanel.backend"), info.backend === "redis" ? "Redis" : t("cachePanel.memory")],
    [t("cachePanel.entries"), String(info.keys)],
    [t("cachePanel.hitRate"), requests ? `${Math.round((info.hits / requests) * 100)}% (${info.hits} / ${requests})` : "—"],
    [t("cachePanel.ttl"), t("cachePanel.seconds", { count: info.ttl })],
  ] : [];

  return (
    <Panel
      title={t("cachePanel.title")}
      description={t("cachePanel.text")}
      actions={(
        <div className="flex gap-2">
          <button type="button" onClick={load} className="btn-outline btn-sm"><RefreshCw className="h-4 w-4" aria-hidden="true" /><span className="sr-only">{t("cachePanel.refresh")}</span></button>
          <button type="button" onClick={clear} disabled={busy} className="btn-outline btn-sm"><Trash2 className="h-4 w-4" aria-hidden="true" /> {t("cachePanel.clear")}</button>
        </div>
      )}
    >
      {info?.error && <p className="px-5 py-3 text-sm text-rose-600">{info.error}</p>}
      <dl className="divide-y divide-slate-100 text-sm">
        {rows.map(([label, value]) => (
          <div key={label} className="flex flex-wrap items-center justify-between gap-2 px-5 py-3">
            <dt className="flex items-center gap-2 text-slate-500">{label === rows[0][0] && <Database className="h-4 w-4" aria-hidden="true" />}{label}</dt>
            <dd className="font-semibold text-slate-800">{value}</dd>
          </div>
        ))}
      </dl>
      {info && !info.error && info.backend !== "redis" && (
        <p className="border-t border-slate-100 px-5 py-3 text-xs text-amber-800">
          {info.redisError ? t("cachePanel.redisDown", { message: info.redisError }) : t("cachePanel.noRedis")}
        </p>
      )}
    </Panel>
  );
}
