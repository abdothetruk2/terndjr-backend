import React, { useEffect, useId, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import axios from 'axios';
import { AlertTriangle, Check, Images, Loader2, Package, RotateCw, Search, UploadCloud, X } from 'lucide-react';
import ProductImage from '../ProductImage';
import VideoThumb from '../VideoThumb';
import { EmptyState, ErrorState } from './AdminUI';
import api, { getErrorMessage } from '../../services/api';
import { useToast } from '../../context/ToastContext';
import useLanguage from '../../i18n/useLanguage';
import useBodyScrollLock from '../../hooks/useBodyScrollLock';
import useFocusTrap from '../../hooks/useFocusTrap';
import { getImageUrl, isExternalUrl, isVideoPath } from '../../utils/product';
import { ALLOWED_IMAGE_TYPES, ALLOWED_MEDIA_TYPES, formatBytes, savingsText, uploadMediaFile } from './ImageField';

const FILES_PAGE = 60; // tiles drawn at a time: the grid stays quick with hundreds of uploads
const PRODUCTS_PAGE = 24;
const SEARCH_DELAY = 300; // ms after the last key press before the product search runs

// The file list from the last time the library was open, shown at once while a fresh
// copy loads (the admin often opens it several times while editing one product)
let cachedFiles = null;

// A product's photos and videos as saved: the main image first, then the gallery
function productMedia(product) {
  const main = typeof product.image === 'string' ? product.image : product.image?.url;
  const all = [main, ...(Array.isArray(product.images) ? product.images : [])];
  return [...new Set(all.filter((path) => typeof path === 'string' && path.trim()))];
}

// Wide phones and tablets get the on-screen keyboard when a field is focused, so the
// search box is focused on open only with a mouse or trackpad
const finePointer = () => typeof window !== 'undefined' && Boolean(window.matchMedia?.('(pointer: fine)').matches);

// Media library: pick uploaded files, or reuse photos from other products, whenever the
// admin adds photos (ImageField, GalleryField).
//   <MediaLibrary open onClose onSelect multiple max accept="image" | "media" current />
// - single (default): clicking a file chooses it -> onSelect("uploads/abc.jpg")
// - multiple: tick up to `max` files, then "Add selected" -> onSelect(["uploads/a.jpg", …])
// - accept="image" hides videos; "media" allows photos and videos
// - current: the path(s) the field already has (marked "Current" / "Added")
// Files can also be uploaded here (button or drag & drop). The dialog closes itself
// after onSelect.
export default function MediaLibrary({ open, ...props }) {
  if (!open) return null; // mounted only while open, so every visit starts fresh
  return <LibraryDialog {...props} />;
}

function LibraryDialog({ onClose, onSelect, multiple = false, max = Infinity, accept = 'image', current }) {
  const { t } = useLanguage('admin');
  const toast = useToast();
  const panelRef = useRef(null);
  const inputRef = useRef(null);
  const tabRefs = useRef({});
  const titleId = useId();
  const descriptionId = useId();
  const tabsId = useId();
  const videosOk = accept === 'media';
  const limit = multiple ? Math.max(0, max) : 1;

  const [tab, setTab] = useState('files');
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState('all');
  const [selected, setSelected] = useState([]); // paths, in the order they were picked
  const [fresh, setFresh] = useState(() => new Set()); // uploaded while the dialog is open
  const [uploading, setUploading] = useState(null); // { done, total }
  const [dragging, setDragging] = useState(false);
  const selectedRef = useRef(selected);
  selectedRef.current = selected;
  // False once the dialog is gone (e.g. the page behind it closed during an upload):
  // a late upload must not pick a file or show toasts for a dialog nobody sees
  const aliveRef = useRef(true);
  useEffect(() => {
    aliveRef.current = true;
    return () => { aliveRef.current = false; };
  }, []);

  const library = useLibraryFiles();
  const inField = useMemo(() => new Set((Array.isArray(current) ? current : [current]).filter(Boolean)), [current]);

  // Closing in the middle of an upload would leave the new files unpicked
  const close = () => { if (!uploading) onClose(); };
  useBodyScrollLock(true);
  useFocusTrap(panelRef, true, close);

  function finish(paths) {
    if (!paths.length) return;
    onSelect(multiple ? paths : paths[0]);
    onClose();
  }

  function pick(path) {
    if (!multiple) {
      // A single upload finishing later would replace this choice, so wait for it
      if (uploading) return;
      finish([path]);
      return;
    }
    if (selected.includes(path)) setSelected(selected.filter((p) => p !== path));
    else if (selected.length >= limit) toast.error(t('library.maxReached', { count: limit }));
    else setSelected([...selected, path]);
  }

  async function uploadFiles(fileList) {
    const files = [...(fileList || [])];
    if (!files.length || uploading) return;
    setUploading({ done: 0, total: files.length });
    const uploads = [];
    let sent = 0; // photo bytes before and after the server optimized them
    let stored = 0;
    for (const file of files) {
      if (!aliveRef.current) return; // nobody can pick the rest any more
      try {
        const upload = await uploadMediaFile(file, { allowVideo: videosOk });
        uploads.push(upload);
        if (upload.optimized) { sent += upload.originalSize; stored += upload.size; }
      } catch (err) {
        if (aliveRef.current) toast.error(err.message);
      }
      setUploading((u) => ({ ...u, done: u.done + 1 }));
    }
    if (!aliveRef.current) return;
    setUploading(null);
    if (inputRef.current) inputRef.current.value = '';
    if (!uploads.length) return;

    const paths = uploads.map((u) => u.path);
    const now = new Date().toISOString();
    library.prepend(uploads.map((u) => ({
      path: u.path,
      name: u.path.split('/').pop(),
      size: u.size || 0,
      createdAt: now,
      kind: isVideoPath(u.path) ? 'video' : 'image',
      storage: 'local',
      usedBy: 0,
      usedIn: [],
    })));
    setFresh((prev) => new Set([...prev, ...paths]));
    // Show the new files: they are first in an unfiltered "Uploaded files" list
    setTab('files');
    setQuery('');
    setFilter('all');

    const saved = savingsText({ optimized: sent > 0, originalSize: sent, size: stored });
    const done = t('media.uploadedCount', { count: uploads.length });
    toast.success(saved ? `${done} · ${saved}` : done);

    if (!multiple) {
      // One new photo is clearly the one the admin wants; with several, they pick one
      if (paths.length === 1) finish(paths);
      return;
    }
    const room = Math.max(0, limit - selectedRef.current.length);
    if (paths.length > room) toast.error(t('library.maxReached', { count: limit }));
    const take = paths.slice(0, room);
    setSelected((list) => [...list, ...take.filter((p) => !list.includes(p))].slice(0, limit));
  }

  // Files dragged from the computer onto the dialog are uploaded
  const hasFiles = (e) => [...(e.dataTransfer?.types || [])].includes('Files');
  const dragProps = {
    onDragEnter: (e) => { if (hasFiles(e)) { e.preventDefault(); setDragging(true); } },
    onDragOver: (e) => { if (hasFiles(e)) { e.preventDefault(); e.stopPropagation(); } },
    onDragLeave: (e) => { if (!e.currentTarget.contains(e.relatedTarget)) setDragging(false); },
    onDrop: (e) => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      e.stopPropagation(); // not also into a drop zone of the field that opened the library
      setDragging(false);
      uploadFiles(e.dataTransfer.files);
    },
  };

  function onTabKeyDown(e) {
    if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(e.key)) return;
    e.preventDefault();
    // Two tabs: the arrows just switch (the same in both reading directions)
    let next = tab === 'files' ? 'products' : 'files';
    if (e.key === 'Home') next = 'files';
    if (e.key === 'End') next = 'products';
    setTab(next);
    tabRefs.current[next]?.focus();
  }

  // One tile for an uploaded file or a product photo
  function tile({ path, kind, label, caption, captionTone, meta, title }) {
    const isSelected = selected.includes(path);
    const already = inField.has(path);
    let badge = '';
    if (already) badge = multiple ? t('library.added') : t('library.current');
    else if (fresh.has(path)) badge = t('library.new');
    return (
      <button
        type="button"
        onClick={() => pick(path)}
        // Already in the gallery: adding it again would change nothing. A single pick
        // waits for a running upload (the upload would replace it when it finishes).
        disabled={(multiple && already) || (!multiple && Boolean(uploading))}
        aria-pressed={multiple ? isSelected : undefined}
        title={title}
        className={`group relative block w-full overflow-hidden rounded-xl border-2 bg-white text-start outline-none transition-colors focus-visible:ring-2 focus-visible:ring-primary-400 focus-visible:ring-offset-2 disabled:cursor-not-allowed disabled:opacity-55 ${
          isSelected ? 'border-primary-500' : 'border-slate-100 hover:border-primary-300'
        }`}
      >
        {kind === 'video' ? (
          <VideoThumb src={getImageUrl(path)} className="aspect-square" small />
        ) : (
          <ProductImage src={getImageUrl(path)} fallbackSrc={isExternalUrl(path) ? path : ''} alt="" fit="contain" className="aspect-square" />
        )}
        <span className="sr-only">{label}</span>
        {badge && (
          <span className="absolute start-1.5 top-1.5 rounded-full bg-secondary/85 px-1.5 py-0.5 text-[10px] font-extrabold text-white">{badge}</span>
        )}
        {multiple && !already && (
          <span
            className={`absolute end-1.5 top-1.5 grid h-6 w-6 place-items-center rounded-full border-2 shadow-sm transition-colors ${
              isSelected ? 'border-primary-500 bg-primary-500 text-white' : 'border-white bg-white/80 text-transparent group-hover:text-slate-300'
            }`}
            aria-hidden="true"
          >
            <Check className="h-3.5 w-3.5" strokeWidth={3} />
          </span>
        )}
        {(caption || meta) && (
          <span className="block border-t border-slate-100 px-2 py-1.5">
            {caption && <span className={`block truncate text-[11px] font-semibold ${captionTone || 'text-slate-700'}`}>{caption}</span>}
            {meta && <span className="block truncate text-[10px] text-slate-400">{meta}</span>}
          </span>
        )}
      </button>
    );
  }

  let description = t('library.pickOne');
  if (multiple) description = Number.isFinite(limit) ? t('library.pickMany', { count: limit }) : t('library.pickAny');

  return createPortal(
    // Above other dialogs (z-70: the library can be opened from one), below toasts (z-80)
    <div className="fixed inset-0 z-75 flex items-stretch justify-center sm:items-center sm:p-4">
      <div className="absolute inset-0 bg-secondary/50 backdrop-blur-sm animate-[fade-in_150ms_ease-out]" aria-hidden="true" onClick={close} />
      <div
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        aria-describedby={descriptionId}
        tabIndex={-1}
        {...dragProps}
        // Full screen on phones, a large window elsewhere
        className="relative flex h-dvh w-full flex-col bg-white shadow-2xl outline-none animate-[dialog-in_200ms_ease-out] sm:h-[88vh] sm:max-w-6xl sm:rounded-3xl"
      >
        <div className="flex items-start gap-3 border-b border-slate-100 px-4 py-3 sm:px-6 sm:py-4">
          <span className="hidden h-10 w-10 shrink-0 place-items-center rounded-xl bg-primary-50 text-primary-600 sm:grid">
            <Images className="h-5 w-5" aria-hidden="true" />
          </span>
          <div className="min-w-0 flex-1">
            <h2 id={titleId} className="text-lg font-black text-secondary">{t('library.title')}</h2>
            <p id={descriptionId} className="mt-0.5 text-sm text-slate-500">{description}</p>
          </div>
          <button
            type="button"
            onClick={close}
            disabled={Boolean(uploading)}
            className="-me-2 grid h-9 w-9 shrink-0 place-items-center rounded-xl text-slate-400 hover:bg-slate-100 hover:text-slate-700 disabled:opacity-40"
            aria-label={t('common.close')}
          >
            <X className="h-5 w-5" aria-hidden="true" />
          </button>
        </div>

        <div className="flex flex-wrap items-center gap-2 border-b border-slate-100 px-4 py-2.5 sm:px-6">
          <div role="tablist" aria-label={t('library.title')} onKeyDown={onTabKeyDown} className="inline-flex rounded-xl border border-slate-200 bg-white p-1">
            {[['files', Images], ['products', Package]].map(([key, Icon]) => (
              <button
                key={key}
                ref={(el) => { tabRefs.current[key] = el; }}
                id={`${tabsId}-${key}`}
                type="button"
                role="tab"
                aria-selected={tab === key}
                aria-controls={`${tabsId}-panel`}
                tabIndex={tab === key ? 0 : -1}
                onClick={() => setTab(key)}
                className={`inline-flex items-center gap-2 rounded-lg px-3 py-1.5 text-sm font-bold sm:px-4 ${tab === key ? 'bg-secondary text-white' : 'text-slate-600 hover:bg-slate-100'}`}
              >
                <Icon className="h-4 w-4" aria-hidden="true" /> {t(`library.tabs.${key}`)}
              </button>
            ))}
          </div>
          <button type="button" onClick={() => inputRef.current?.click()} disabled={Boolean(uploading)} className="btn-primary btn-sm ms-auto">
            {uploading ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> : <UploadCloud className="h-4 w-4" aria-hidden="true" />}
            {uploading ? t('media.uploadingCount', { done: uploading.done, total: uploading.total }) : t('library.upload')}
          </button>
          <input
            ref={inputRef}
            type="file"
            multiple
            accept={(videosOk ? ALLOWED_MEDIA_TYPES : ALLOWED_IMAGE_TYPES).join(',')}
            className="sr-only"
            tabIndex={-1}
            aria-hidden="true"
            onChange={(e) => uploadFiles(e.target.files)}
          />
          {uploading && (
            <div className="h-1.5 w-full overflow-hidden rounded-full bg-slate-100" role="progressbar" aria-valuemin={0} aria-valuemax={uploading.total} aria-valuenow={uploading.done}>
              <div className="h-full bg-primary-500 transition-all" style={{ width: `${(uploading.done / uploading.total) * 100}%` }} />
            </div>
          )}
        </div>

        <div id={`${tabsId}-panel`} role="tabpanel" aria-labelledby={`${tabsId}-${tab}`} className="min-h-0 flex-1 overflow-y-auto px-4 py-4 sm:px-6">
          {tab === 'files' ? (
            <FilesTab
              library={library}
              videosOk={videosOk}
              query={query}
              setQuery={setQuery}
              filter={filter}
              setFilter={setFilter}
              tile={tile}
            />
          ) : (
            <ProductsTab videosOk={videosOk} tile={tile} />
          )}
        </div>

        {dragging && (
          <div className="pointer-events-none absolute inset-2 z-10 flex flex-col items-center justify-center gap-2 rounded-2xl border-2 border-dashed border-primary-400 bg-primary-50/95 text-center sm:rounded-3xl">
            <UploadCloud className="h-10 w-10 text-primary-500" aria-hidden="true" />
            <p className="text-sm font-extrabold text-primary-700">{t('library.dropHere')}</p>
          </div>
        )}

        <div className="flex flex-wrap items-center gap-x-3 gap-y-2 border-t border-slate-100 px-4 py-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] sm:px-6">
          {multiple && (
            <>
              <p className="text-sm font-bold text-secondary" aria-live="polite">{t('library.selected', { count: selected.length })}</p>
              {selected.length > 0 && (
                <button type="button" onClick={() => setSelected([])} className="text-xs font-bold text-slate-500 hover:text-primary-600 hover:underline">
                  {t('library.clear')}
                </button>
              )}
            </>
          )}
          <div className="ms-auto flex gap-2">
            <button type="button" onClick={close} disabled={Boolean(uploading)} className="btn-outline">{t('media.cancel')}</button>
            {multiple && (
              <button type="button" onClick={() => finish(selected)} disabled={!selected.length || Boolean(uploading)} className="btn-primary">
                <Check className="h-4 w-4" aria-hidden="true" /> {t('library.addSelected')}
              </button>
            )}
          </div>
        </div>
      </div>
    </div>,
    document.body
  );
}

// GET /api/admin/media, starting from the last copy. prepend() adds new uploads on top.
function useLibraryFiles() {
  const [files, setFiles] = useState(cachedFiles);
  const [error, setError] = useState('');
  const [attempt, setAttempt] = useState(0);
  // Files uploaded while the dialog is open. A list that arrives after an upload (slow
  // server, quick drag & drop) may have been read before the new file was saved, so
  // these stay in front of it instead of disappearing.
  const addedRef = useRef([]);

  useEffect(() => {
    const controller = new AbortController();
    setError('');
    api.get('/api/admin/media', { signal: controller.signal })
      .then((res) => {
        const server = Array.isArray(res.data?.files) ? res.data.files : [];
        const listed = new Set(server.map((f) => f.path));
        cachedFiles = [...addedRef.current.filter((f) => !listed.has(f.path)), ...server];
        setFiles(cachedFiles);
      })
      .catch((err) => {
        if (!axios.isCancel(err)) setError(getErrorMessage(err));
      });
    return () => controller.abort();
  }, [attempt]);

  return {
    files,
    error,
    retry: () => setAttempt((n) => n + 1),
    prepend(entries) {
      const paths = new Set(entries.map((f) => f.path));
      addedRef.current = [...entries, ...addedRef.current.filter((f) => !paths.has(f.path))];
      setFiles((list) => {
        const next = [...entries, ...(list || []).filter((f) => !paths.has(f.path))];
        cachedFiles = next;
        return next;
      });
    },
  };
}

// ---------- uploaded files ----------

function FilesTab({ library, videosOk, query, setQuery, filter, setFilter, tile }) {
  const { t, text } = useLanguage('admin');
  const [visible, setVisible] = useState(FILES_PAGE);
  const { files, error, retry } = library;

  // Start at the top of the list again for a new search
  useEffect(() => { setVisible(FILES_PAGE); }, [query, filter]);

  const placeName = (place) => {
    if (place.kind === 'setting') return t(`library.places.${place.name}`, { defaultValue: place.name });
    return (place.names && text(place.names)) || place.name || `#${place.id}`;
  };

  // Each file with the text the search looks in: its name and every name (all
  // languages) of the products, categories and store images that use it
  const entries = useMemo(() => (files || [])
    .filter((file) => videosOk || file.kind !== 'video')
    .map((file) => {
      const places = Array.isArray(file.usedIn) ? file.usedIn : [];
      const words = [file.name];
      for (const place of places) {
        words.push(place.name, ...Object.values(place.names || {}));
        if (place.kind === 'setting') words.push(t(`library.places.${place.name}`, { defaultValue: place.name }));
      }
      return { file, places, haystack: words.filter(Boolean).join('\n').toLocaleLowerCase() };
    }), [files, videosOk, t]);

  const chips = videosOk ? ['all', 'unused', 'images', 'videos'] : ['all', 'unused'];
  const counts = {
    all: entries.length,
    unused: entries.filter((e) => !e.file.usedBy).length,
    images: entries.filter((e) => e.file.kind !== 'video').length,
    videos: entries.filter((e) => e.file.kind === 'video').length,
  };
  // Every word must appear somewhere ("red dress" finds "Dress, red")
  const terms = query.trim().toLocaleLowerCase().split(/\s+/).filter(Boolean);
  const shown = entries.filter(({ file, haystack }) => {
    if (filter === 'unused' && file.usedBy) return false;
    if (filter === 'images' && file.kind === 'video') return false;
    if (filter === 'videos' && file.kind !== 'video') return false;
    return terms.every((term) => haystack.includes(term));
  });

  function caption(file, places) {
    if (places.length) {
      const name = placeName(places[0]);
      return places.length > 1 ? t('library.usedByMore', { name, more: places.length - 1 }) : t('library.usedBy', { name });
    }
    // Older servers send only the count
    return file.usedBy ? t('media.usedBy', { count: file.usedBy }) : t('media.unused');
  }

  return (
    <div>
      <div className="mb-4 flex flex-wrap items-center gap-2">
        <label className="relative min-w-0 flex-1 basis-56 sm:max-w-sm">
          <span className="sr-only">{t('library.searchFiles')}</span>
          <Search className="pointer-events-none absolute start-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" aria-hidden="true" />
          <input
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={t('library.searchFiles')}
            className="input h-10 py-1.5 ps-9"
            data-autofocus={finePointer() ? true : undefined}
          />
        </label>
        <div role="group" aria-label={t('media.filter')} className="flex flex-wrap gap-1.5">
          {chips.map((key) => (
            <button
              key={key}
              type="button"
              aria-pressed={filter === key}
              onClick={() => setFilter(key)}
              className={`inline-flex items-center gap-1.5 rounded-full px-3 py-1.5 text-xs font-bold transition-colors ${
                filter === key ? 'bg-secondary text-white' : 'bg-slate-100 text-slate-600 hover:bg-slate-200'
              }`}
            >
              {t(`media.filters.${key}`)}
              {files && <span className={filter === key ? 'text-white/70' : 'text-slate-400'}>{counts[key]}</span>}
            </button>
          ))}
        </div>
      </div>

      {/* Files are still listed when a refresh fails (the last copy, new uploads) */}
      {error && files?.length > 0 && (
        <div className="mb-4 flex flex-wrap items-center gap-x-3 gap-y-1 rounded-xl border border-rose-100 bg-rose-50 px-3 py-2 text-sm text-rose-700" role="alert">
          <AlertTriangle className="h-4 w-4 shrink-0" aria-hidden="true" />
          <span className="min-w-0 flex-1">{error}</span>
          <button type="button" onClick={retry} className="inline-flex items-center gap-1 text-xs font-bold hover:underline">
            <RotateCw className="h-3.5 w-3.5" aria-hidden="true" /> {t('common.retry')}
          </button>
        </div>
      )}

      {error && !files?.length ? (
        <ErrorState message={error} onRetry={retry} />
      ) : !files ? (
        <div role="status">
          <span className="sr-only">{t('media.loading')}</span>
          <ul className="grid grid-cols-3 gap-2 sm:grid-cols-4 sm:gap-3 md:grid-cols-5 lg:grid-cols-6" aria-hidden="true">
            {Array.from({ length: 12 }, (_, i) => <li key={i} className="aspect-square animate-pulse rounded-xl bg-slate-100" />)}
          </ul>
        </div>
      ) : entries.length === 0 ? (
        <EmptyState icon={Images} title={t('library.noFiles')} message={t('library.noFilesText')} />
      ) : shown.length === 0 ? (
        <EmptyState
          icon={Search}
          title={t('library.noMatches')}
          message={t('library.noMatchesText')}
          action={(
            <button type="button" onClick={() => { setQuery(''); setFilter('all'); }} className="btn-outline btn-sm">
              {t('library.clearSearch')}
            </button>
          )}
        />
      ) : (
        <>
          <ul className="grid grid-cols-3 gap-2 sm:grid-cols-4 sm:gap-3 md:grid-cols-5 lg:grid-cols-6">
            {shown.slice(0, visible).map(({ file, places }) => (
              <li key={file.path}>
                {tile({
                  path: file.path,
                  kind: file.kind,
                  label: file.name,
                  caption: caption(file, places),
                  captionTone: file.usedBy ? '' : 'text-amber-700',
                  meta: formatBytes(file.size || 0),
                  title: [file.name, ...places.map(placeName)].join('\n'),
                })}
              </li>
            ))}
          </ul>
          {shown.length > visible && (
            <div className="mt-5 text-center">
              <button type="button" onClick={() => setVisible((n) => n + FILES_PAGE)} className="btn-outline btn-sm">
                {t('library.showMore', { left: shown.length - visible })}
              </button>
            </div>
          )}
        </>
      )}
    </div>
  );
}

// ---------- photos of other products ----------

function ProductsTab({ videosOk, tile }) {
  const { t, text } = useLanguage('admin');
  const [query, setQuery] = useState('');
  const [request, setRequest] = useState({ term: '', page: 1, attempt: 0 });
  // term + page: the search the shown products belong to and its last page loaded
  const [state, setState] = useState({ term: '', items: [], total: 0, page: 0, loading: true, error: '' });

  // Search once typing pauses (a new search starts again at page 1)
  useEffect(() => {
    const term = query.trim();
    const timer = setTimeout(() => setRequest((r) => (r.term === term ? r : { term, page: 1, attempt: r.attempt })), SEARCH_DELAY);
    return () => clearTimeout(timer);
  }, [query]);

  useEffect(() => {
    const controller = new AbortController();
    const { term, page } = request;
    setState((s) => ({ ...s, loading: true, error: '' }));
    const params = new URLSearchParams({ limit: String(PRODUCTS_PAGE), page: String(page) });
    if (term) params.set('search', term);
    api.get(`/api/admin/products?${params}`, { signal: controller.signal })
      .then((res) => {
        const list = Array.isArray(res.data) ? res.data : [];
        const total = Number(res.headers['x-total-count']);
        setState((s) => {
          const items = page === 1 || s.term !== term
            ? list
            : [...s.items, ...list.filter((p) => !s.items.some((q) => q.id === p.id))];
          return { term, items, total: Number.isFinite(total) ? total : items.length, page, loading: false, error: '' };
        });
      })
      .catch((err) => {
        if (axios.isCancel(err)) return;
        const message = getErrorMessage(err);
        // A new search that failed must not leave the previous search's products on
        // screen (under the new search text): show the error with "Try again" instead
        setState((s) => (page === 1
          ? { term, items: [], total: 0, page: 0, loading: false, error: message }
          : { ...s, loading: false, error: message }));
      });
    return () => controller.abort();
  }, [request]);

  const { items, total, loading, error } = state;
  // The page after the last one that arrived (after a failure, the same page again),
  // only for the search those products came from
  const more = () => setRequest((r) => (r.term === state.term ? { ...r, page: state.page + 1, attempt: r.attempt + 1 } : r));

  return (
    <div>
      <div className="mb-4 flex items-center gap-3">
        <label className="relative block min-w-0 flex-1 sm:max-w-sm">
          <span className="sr-only">{t('library.searchProducts')}</span>
          <Search className="pointer-events-none absolute start-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" aria-hidden="true" />
          <input
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={t('library.searchProducts')}
            className="input h-10 py-1.5 ps-9"
          />
        </label>
        {loading && items.length > 0 && <Loader2 className="h-4 w-4 shrink-0 animate-spin text-primary-500" aria-hidden="true" />}
      </div>

      {error && !items.length ? (
        <ErrorState message={error} onRetry={() => setRequest((r) => ({ ...r, attempt: r.attempt + 1 }))} />
      ) : loading && !items.length ? (
        <div role="status" className="space-y-3">
          <span className="sr-only">{t('library.loadingProducts')}</span>
          {Array.from({ length: 3 }, (_, i) => (
            <div key={i} className="rounded-2xl border border-slate-100 p-3" aria-hidden="true">
              <div className="mb-3 h-4 w-48 animate-pulse rounded bg-slate-100" />
              <div className="grid grid-cols-4 gap-2 sm:grid-cols-6 lg:grid-cols-8">
                {Array.from({ length: 4 }, (__, j) => <div key={j} className="aspect-square animate-pulse rounded-xl bg-slate-100" />)}
              </div>
            </div>
          ))}
        </div>
      ) : !items.length ? (
        <EmptyState icon={Package} title={t('library.noProducts')} />
      ) : (
        <>
          <ul className={`space-y-3 transition-opacity ${loading ? 'opacity-60' : ''}`} aria-busy={loading || undefined}>
            {items.map((product) => {
              const name = text(product.name) || `#${product.id}`;
              const media = productMedia(product).filter((path) => videosOk || !isVideoPath(path));
              return (
                <li key={product.id} className="rounded-2xl border border-slate-200 p-3">
                  <div className="mb-2 flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
                    <p className="min-w-0 truncate text-sm font-bold text-secondary">{name}</p>
                    {product.sku && <span className="font-mono text-[11px] text-slate-400" dir="ltr">{t('library.sku', { sku: product.sku })}</span>}
                  </div>
                  {media.length ? (
                    <ul className="grid grid-cols-4 gap-2 sm:grid-cols-6 lg:grid-cols-8">
                      {media.map((path, index) => (
                        <li key={path}>
                          {tile({ path, kind: isVideoPath(path) ? 'video' : 'image', label: t('library.productPhoto', { n: index + 1, name }) })}
                        </li>
                      ))}
                    </ul>
                  ) : (
                    <p className="text-xs text-slate-400">{t('library.noPhotos')}</p>
                  )}
                </li>
              );
            })}
          </ul>
          {error && <p className="mt-3 text-center text-xs font-semibold text-rose-600" role="alert">{error}</p>}
          {items.length < total && (
            <div className="mt-5 text-center">
              <button type="button" onClick={more} disabled={loading} className="btn-outline btn-sm">
                {loading && <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />} {t('library.showMoreProducts')}
              </button>
            </div>
          )}
        </>
      )}
    </div>
  );
}
