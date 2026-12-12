import React from 'react';
import { Activity, BarChart3, RefreshCw } from 'lucide-react';
import { definePlugin, usePluginApi, usePluginData, getText } from '../sdk';

// Frontend half of the backend example plugin "store-stats" (same name = one plugin).
// Shows a dashboard card (slot), its own admin page (adminPage) with a sidebar link
// (adminMenu), and how a React plugin calls its own backend routes (usePluginApi).
function StatsCard({ config }) {
  const pluginApi = usePluginApi('store-stats');
  const summary = usePluginData(() => pluginApi.get('/summary'));
  const low = usePluginData(() => pluginApi.admin.get('/low-stock'));
  if (summary.error && low.error) return null;
  return (
    <div className="card flex flex-wrap items-center gap-x-6 gap-y-2 px-5 py-4 text-sm">
      <span className="flex items-center gap-2 font-extrabold text-secondary">
        <Activity className="h-4 w-4 text-primary-500" aria-hidden="true" /> Store stats plugin
      </span>
      {summary.data && <span className="text-slate-600"><b>{summary.data.products}</b> active products · <b>{summary.data.featured}</b> featured</span>}
      {low.data && <span className="text-slate-600"><b>{low.data.items.length}</b> products with {low.data.limit} or fewer left</span>}
      {config.note && <span className="text-slate-400">{config.note}</span>}
    </div>
  );
}

function StatsPage() {
  const pluginApi = usePluginApi('store-stats');
  const history = usePluginData(() => pluginApi.admin.get('/history'));
  const low = usePluginData(() => pluginApi.admin.get('/low-stock'));
  async function snapshot() {
    await pluginApi.admin.post('/snapshot');
    history.reload();
  }
  const rows = [...(history.data?.history || [])].reverse();
  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="flex items-center gap-2 text-2xl font-black text-secondary"><BarChart3 className="h-6 w-6 text-primary-500" aria-hidden="true" /> Store stats</h1>
        <button type="button" onClick={snapshot} className="btn-primary btn-sm"><RefreshCw className="h-4 w-4" aria-hidden="true" /> Take a snapshot now</button>
      </div>
      <section className="card overflow-hidden">
        <h2 className="border-b border-slate-100 px-5 py-3 font-extrabold text-secondary">Hourly snapshots (saved with api.store, taken by api.schedule)</h2>
        {history.loading ? <p className="p-5 text-sm text-slate-400">Loading…</p> : (
          <table className="w-full text-sm">
            <thead className="bg-slate-50 text-xs text-slate-500"><tr><th className="px-5 py-2 text-start">Time</th><th className="px-5 py-2 text-end">Active products</th><th className="px-5 py-2 text-end">Featured</th><th className="px-5 py-2 text-end">Sold out</th></tr></thead>
            <tbody className="divide-y divide-slate-100">
              {rows.map((row) => (
                <tr key={row.at}><td className="px-5 py-2">{new Date(row.at).toLocaleString()}</td><td className="px-5 py-2 text-end">{row.products}</td><td className="px-5 py-2 text-end">{row.featured}</td><td className="px-5 py-2 text-end">{row.outOfStock}</td></tr>
              ))}
            </tbody>
          </table>
        )}
      </section>
      <section className="card p-5 text-sm">
        <h2 className="font-extrabold text-secondary">Low stock (≤ {low.data?.limit ?? '…'})</h2>
        <ul className="mt-2 space-y-1">
          {(low.data?.items || []).map((p) => <li key={p.id}>#{p.id} {getText(p.name)} — <b>{p.stock}</b> left</li>)}
          {low.data && !low.data.items.length && <li className="text-slate-400">Nothing is running low.</li>}
        </ul>
        <p className="mt-4 text-xs text-slate-400">Recent orders logged in the plugin's own collection (api.model): {history.data?.orders?.length ?? 0}</p>
      </section>
    </div>
  );
}

export default definePlugin({
  name: 'store-stats',
  title: 'Store stats (developer example)',
  description: 'Example React + Node.js plugin: a dashboard card, its own admin page, storage, a scheduled job.',
  enabledByDefault: true,
  settings: [
    { key: 'note', label: 'Note on the card', type: 'text', default: '' },
  ],
  slots: { 'admin.dashboard': StatsCard },
  adminPage: StatsPage,
  adminMenu: { label: 'Store stats', icon: BarChart3 },
});
