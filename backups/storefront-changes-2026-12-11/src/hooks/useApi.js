import { startTransition, useCallback, useEffect, useRef, useState } from 'react';
import axios from 'axios';
import api, { getErrorMessage } from '../services/api';
import { onCatalogChange } from '../utils/catalogSync';

// GET one backend path and track { data, total, loading, error, status }.
// `total` comes from the X-Total-Count header of paginated lists (null otherwise).
// The request is cancelled if the component unmounts or the path changes.
// A falsy path means "nothing to load (yet)".
// The answer is shown as a transition: React renders it in small steps, so a long list
// never holds up the page.
// live: the store's product lists. They ask again in the background when the catalog was
// changed in the dashboard or the page comes back after a while (utils/catalogSync.js), so
// a hidden product leaves an open page; what is shown stays until the new answer is there.
// A background refresh that found nothing new doesn't draw the list again
const sameAnswer = (a, b) => !a.loading && !a.error && a.status === b.status && a.total === b.total
    && JSON.stringify(a.data) === JSON.stringify(b.data);

export default function useApi(path, { live = false } = {}) {
    const [state, setState] = useState({ data: null, total: null, loading: Boolean(path), error: '', status: 0 });
    const [attempt, setAttempt] = useState(0);
    const quietRef = useRef(false); // the next request is a background refresh

    useEffect(() => {
        if (!path) {
            setState({ data: null, total: null, loading: false, error: '', status: 0 });
            return undefined;
        }
        const controller = new AbortController();
        const quiet = quietRef.current;
        quietRef.current = false;
        if (!quiet) setState((prev) => (prev.loading && !prev.error ? prev : { ...prev, loading: true, error: '' }));

        api.get(path, { signal: controller.signal })
            .then((res) => {
                const total = Number(res.headers['x-total-count']);
                const next = {
                    data: res.data,
                    total: res.headers['x-total-count'] != null && Number.isFinite(total) ? total : null,
                    loading: false,
                    error: '',
                    status: res.status,
                };
                startTransition(() => setState((prev) => (quiet && sameAnswer(prev, next) ? prev : next)));
            })
            .catch((err) => {
                if (axios.isCancel(err)) return; // path changed or component unmounted
                // A background refresh that failed keeps what is shown (if something is)
                startTransition(() => setState((prev) => (quiet && !prev.loading
                    ? prev
                    : { data: null, total: null, loading: false, error: getErrorMessage(err), status: err.response?.status || 0 })));
            });

        return () => controller.abort();
    }, [path, attempt]);

    useEffect(() => {
        if (!live || !path) return undefined;
        return onCatalogChange(() => {
            quietRef.current = true;
            setAttempt((n) => n + 1);
        });
    }, [live, path]);

    const retry = useCallback(() => setAttempt((n) => n + 1), []);

    return { ...state, retry };
}
