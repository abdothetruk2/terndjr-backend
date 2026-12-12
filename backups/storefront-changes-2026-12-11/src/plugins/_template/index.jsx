import React from 'react';
import { definePlugin, usePluginApi, usePluginData } from '../sdk';

// Template frontend plugin: `npm run plugin:new -- my-plugin` copies this for you.
// Vite picks it up automatically; turn it on in Admin > Plugins. See PLUGINS.md.

// 1. A part of an existing page (slot)
function Hello({ config }) {
  return <div className="container-page py-3 text-center text-sm">{config.message}</div>;
}

// 2. A whole new store page at /my-plugin (header and footer included)
function Page({ config }) {
  const pluginApi = usePluginApi('my-plugin');
  const { data } = usePluginData(() => pluginApi.get('/hello').catch(() => null));
  return (
    <main className="container-page py-10">
      <h1 className="text-3xl font-black text-secondary">{config.message}</h1>
      {data && <p className="mt-2 text-slate-600">The backend says: {data.message}</p>}
    </main>
  );
}

// 3. Its own page in the dashboard (Admin > sidebar > "My plugin")
function AdminPage() {
  return <div className="card p-6">My plugin's settings page</div>;
}

export default definePlugin({
  name: 'my-plugin',
  title: 'My plugin',
  description: 'What it does, in one sentence.',
  settings: [{ key: 'message', label: 'Message', type: 'text', default: 'Hello from my plugin' }],
  slots: { 'home.afterHero': Hello },
  routes: [{ path: '/my-plugin', element: Page }],
  adminPage: AdminPage,
  adminMenu: { label: 'My plugin' },
});
