import { startTransition, useCallback, useEffect, useState } from 'react';
import api, { getErrorMessage } from '../services/api';
import { onCatalogChange } from '../utils/catalogSync';

// The store's categories (with product counts), loaded once and shared by every
// component that needs them (home, shop, category and product pages, menus) instead
// of each one requesting /api/categories again. Kept for 5 minutes, and asked again at once
// when the catalog changes in the dashboard (utils/catalogSync.js).
const TTL = 5 * 60 * 1000;
let cache = null; // { data, at }
let inflight = null; // { promise, version }
let version = 0; // +1 with every catalog change: an answer asked for before it is not reused

function load() {
  if (!inflight || inflight.version !== version) {
    const asked = version;
    const promise = api.get('/api/categories?counts=true')
      .then((res) => {
        const data = Array.isArray(res.data) ? res.data : [];
        if (asked === version) cache = { data, at: Date.now() };
        return data;
      })
      .finally(() => { if (inflight?.promise === promise) inflight = null; });
    inflight = { promise, version: asked };
  }
  return inflight.promise;
}

const fresh = () => cache && Date.now() - cache.at < TTL;

// Whether or not a page that shows them is open: the next one asks again
onCatalogChange(() => {
  cache = null;
  version += 1;
});

export default function useCategories() {
  const [state, setState] = useState(() => (fresh()
    ? { data: cache.data, loading: false, error: '' }
    : { data: null, loading: true, error: '' }));
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    if (fresh()) {
      setState({ data: cache.data, loading: false, error: '' });
      return undefined;
    }
    let alive = true;
    setState((prev) => ({ ...prev, loading: true, error: '' }));
    // (shown as a transition, like useApi's answers)
    load()
      .then((data) => { if (alive) startTransition(() => setState({ data, loading: false, error: '' })); })
      .catch((err) => { if (alive) startTransition(() => setState({ data: null, loading: false, error: getErrorMessage(err) })); });
    return () => { alive = false; };
  }, [attempt]);

  // A category or product changed (hidden, moved, renamed): new counts, quietly; what is
  // shown stays if the request fails. (The cache was dropped by the listener above, which
  // runs first; an answer another component already got since then is used.)
  useEffect(() => {
    let alive = true;
    const stop = onCatalogChange(() => {
      (fresh() ? Promise.resolve(cache.data) : load())
        .then((data) => { if (alive) startTransition(() => setState({ data, loading: false, error: '' })); })
        .catch(() => {});
    });
    return () => { alive = false; stop(); };
  }, []);

  const retry = useCallback(() => {
    cache = null;
    setAttempt((n) => n + 1);
  }, []);

  return { ...state, retry };
}
