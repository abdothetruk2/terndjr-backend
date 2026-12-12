import React, { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import { AlertTriangle, AppWindow, Check, ChevronDown, ExternalLink, Hand, ImageOff, Images, KeyRound, Loader2, Plus, RotateCw, Search, SearchX, Star } from 'lucide-react';
import { GoogleLogo } from '../SocialButtonFace';
import { EmptyState } from './AdminUI';
import { useToast } from '../../context/ToastContext';
import useLanguage from '../../i18n/useLanguage';
import { copyFromUrl, formatBytes } from './ImageField';
import api, { getErrorMessage } from '../../services/api';
import { getImageUrl } from '../../utils/product';
import { MAX_GALLERY_IMAGES } from './GalleryField';
import { KEY_SITES, cleanWords, googleUrl, saveSearchKey, searchGoogle, searchWordsFor, useGoogleSearchStatus } from './googleSearch';
import { onPhotoAdded, setPhotoDragData } from './photoDrop';

// "Find photos on Google" (product form > Images): photos for the product's name, from
// Google or from the store's own photo library, right above the main photo and the gallery.
// Results come as the admin types. A Google photo is dragged onto the main photo or the
// gallery (they copy it into the store, photoDrop.js), or added with its buttons: + (the main
// photo while there is none, then the gallery) and ★ (the main photo). A library photo is
// already in the store, so its buttons only add its path. The Google results come from the
// search service of Admin > Sign-in & services (Serper.dev or SerpApi); without one, its key
// can be typed right here, or Google Images opens in a window beside the dashboard and its
// photos are dragged over from there. The library tab searches uploaded files by product
// name (GET /api/admin/media: every file with the products that use it, in all languages).
//   form              the product form values (name, brand, image, images)
//   onPhoto(path)     a copied photo: the main photo while there is none, then the gallery
//   onMainPhoto(path) a copied photo for the main photo
//   onBusy(bool)      true while a photo is copied (saving waits)

const LIVE_DELAY_MS = 700; // a pause in typing searches
const MIN_LIVE_LENGTH = 3; // shorter words only search with Enter
const LIBRARY_PAGE = 60; // library tiles drawn at a time (like the media library dialog)

// Google Images in a window of its own at the side of the screen, so its photos can be
// dragged into the dashboard. A link: where pop-up windows are blocked, it opens as a tab.
function GoogleWindowLink({ words, className, title, children }) {
  const href = googleUrl(words, 'images');
  function onClick(e) {
    const width = Math.min(960, Math.round((window.screen?.availWidth || 1280) / 2));
    const height = window.screen?.availHeight || 900;
    const win = window.open(href, 'trendjr-google-images', `popup=yes,width=${width},height=${height},left=0,top=0`);
    if (!win) return; // blocked: the link opens a tab instead
    e.preventDefault();
    try { win.opener = null; } catch { /* nothing to clear */ }
  }
  return (
    <a href={href} target="_blank" rel="noopener noreferrer" onClick={onClick} className={className} title={title} aria-label={title}>
      {children}
    </a>
  );
}

export default function GooglePhotoSearch({ form, onPhoto, onMainPhoto, onBusy }) {
  const { t } = useLanguage('admin');
  const [open, setOpen] = useState(false);
  const [opened, setOpened] = useState(false); // kept once opened, so closing keeps the results
  const panelId = useId();
  return (
    <div className="space-y-3">
      <button
        type="button"
        onClick={() => { setOpen((v) => !v); setOpened(true); }}
        aria-expanded={open}
        aria-controls={panelId}
        className="group flex w-full items-center gap-3 rounded-2xl border border-slate-200 bg-gradient-to-br from-sky-50 via-white to-amber-50 px-3.5 py-3 text-start shadow-sm transition hover:border-primary-300 hover:shadow-md focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-400"
      >
        <span className="grid h-10 w-10 shrink-0 place-items-center rounded-xl bg-white shadow-sm ring-1 ring-slate-200">
          <GoogleLogo className="h-5 w-5" />
        </span>
        <span className="min-w-0 flex-1">
          <span className="block text-sm font-extrabold text-secondary">{t('googlePhotos.button')}</span>
          <span className="mt-0.5 block text-xs text-slate-500">{t('googlePhotos.buttonHint')}</span>
        </span>
        <ChevronDown className={`h-4 w-4 shrink-0 text-slate-400 transition-transform group-hover:text-primary-500 ${open ? 'rotate-180' : ''}`} aria-hidden="true" />
      </button>
      {opened && (
        <PhotoSearchPanel id={panelId} hidden={!open} form={form} onPhoto={onPhoto} onMainPhoto={onMainPhoto} onBusy={onBusy} />
      )}
    </div>
  );
}

function PhotoSearchPanel({ id, hidden, form, onPhoto, onMainPhoto, onBusy }) {
  const { t, text, lang: uiLang } = useLanguage('admin');
  const toast = useToast();
  const status = useGoogleSearchStatus();
  const searchId = useId();
  const hintId = useId();
  const [start] = useState(() => searchWordsFor(form, uiLang)); // the product's name when opened
  const [query, setQuery] = useState(start.q);
  const [found, setFound] = useState(null); // { q, page, more, results }
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [marks, setMarks] = useState({}); // photo address -> "copying" | "added" | "main" | "failed"
  const [broken, setBroken] = useState(() => new Set()); // previews that did not load
  const requestRef = useRef(null); // the search in progress (AbortController)
  const lastRef = useRef({ q: '', page: 1 }); // the last search asked for
  const tabsId = useId();
  const [source, setSource] = useState('google'); // "google" | "library"
  const sourceTouched = useRef(false); // a tab the admin picked wins over the default below
  const [libFiles, setLibFiles] = useState(null); // uploaded photos, once loaded
  const [libError, setLibError] = useState('');
  const [libAttempt, setLibAttempt] = useState(0);
  const [libVisible, setLibVisible] = useState(LIBRARY_PAGE);
  // False once the panel is gone: a late answer must not touch it
  const aliveRef = useRef(true);
  useEffect(() => {
    aliveRef.current = true;
    return () => {
      aliveRef.current = false;
      requestRef.current?.abort();
    };
  }, []);

  const enabled = status?.enabled === true;
  const words = cleanWords(query);
  const hasMain = Boolean(String(form.image || '').trim());
  const canAdd = !hasMain || form.images.length < MAX_GALLERY_IMAGES;
  const results = found?.results || [];

  // A newer search replaces the one still running (typing on)
  const search = useCallback(async (q, page = 1) => {
    if (q.length < 2) {
      setError(t('googlePhotos.nameFirst'));
      return;
    }
    requestRef.current?.abort();
    const controller = new AbortController();
    requestRef.current = controller;
    lastRef.current = { q, page };
    setLoading(true);
    setError('');
    try {
      const data = await searchGoogle({ q, type: 'images', lang: start.lang, page, signal: controller.signal });
      if (!aliveRef.current || requestRef.current !== controller) return;
      setFound((prev) => {
        if (page > 1 && prev?.q === q) {
          const known = new Set(prev.results.map((p) => p.imageUrl));
          return { ...prev, page, more: data.more, results: [...prev.results, ...data.results.filter((p) => !known.has(p.imageUrl))] };
        }
        return { q, page, more: data.more, results: data.results };
      });
    } catch (err) {
      if (err.canceled || !aliveRef.current || requestRef.current !== controller) return;
      setError(err.message);
    } finally {
      if (aliveRef.current && requestRef.current === controller) {
        requestRef.current = null;
        setLoading(false);
      }
    }
  }, [start.lang, t]);

  // Without a search service the library is the useful source first
  useEffect(() => {
    if (status && !sourceTouched.current) setSource(status.enabled ? 'google' : 'library');
  }, [status]);

  // Live: the product's name at once, then whenever typing pauses (Google tab only)
  useEffect(() => {
    if (source !== 'google' || !enabled || hidden || words.length < MIN_LIVE_LENGTH || words === lastRef.current.q) return undefined;
    const timer = setTimeout(() => search(words), lastRef.current.q ? LIVE_DELAY_MS : 0);
    return () => clearTimeout(timer);
  }, [source, enabled, hidden, words, search]);

  // The photo library, loaded once when its tab is shown and searched here by product name:
  // every uploaded file with the names (all languages) of the products that use it
  useEffect(() => {
    if (source !== 'library' || libFiles !== null) return undefined;
    const controller = new AbortController();
    setLibError('');
    api.get('/api/admin/media', { signal: controller.signal })
      .then((res) => {
        if (controller.signal.aborted) return;
        const files = Array.isArray(res.data?.files) ? res.data.files : [];
        setLibFiles(files.filter((f) => f.kind !== 'video'));
      })
      .catch((err) => {
        if (controller.signal.aborted) return;
        setLibError(getErrorMessage(err));
      });
    return () => controller.abort();
  }, [source, libFiles, libAttempt]);

  useEffect(() => { setLibVisible(LIBRARY_PAGE); }, [words]);

  const placeName = useCallback((place) => {
    if (place.kind === 'setting') return t(`library.places.${place.name}`, { defaultValue: place.name });
    return (place.names && text(place.names)) || place.name || `#${place.id}`;
  }, [t, text]);

  const libEntries = useMemo(() => (libFiles || []).map((file) => {
    const places = Array.isArray(file.usedIn) ? file.usedIn : [];
    const haystackWords = [file.name];
    for (const place of places) {
      haystackWords.push(place.name, ...Object.values(place.names || {}));
      if (place.kind === 'setting') haystackWords.push(t(`library.places.${place.name}`, { defaultValue: place.name }));
    }
    return { file, places, haystack: haystackWords.filter(Boolean).join('\n').toLocaleLowerCase() };
  }), [libFiles, t]);

  // Every word must appear somewhere ("red dress" finds "Dress, red"), like the library dialog
  const libTerms = words.toLocaleLowerCase().split(/\s+/).filter(Boolean);
  const libShown = libEntries.filter(({ haystack }) => libTerms.every((term) => haystack.includes(term)));

  // A result dropped on the main photo or the gallery (they copy it): marked here too
  useEffect(() => onPhotoAdded((address) => {
    if (address) setMarks((m) => ({ ...m, [address]: 'added' }));
  }), []);

  async function add(photo, asMain) {
    const address = photo.imageUrl;
    if (marks[address] === 'copying') return;
    if (!asMain && !canAdd) {
      toast.error(t('fromPage.noRoom', { max: MAX_GALLERY_IMAGES }));
      return;
    }
    setMarks((m) => ({ ...m, [address]: 'copying' }));
    onBusy?.(true);
    try {
      const result = await copyFromUrl(address, { max: 1 });
      const path = result.uploads[0]?.path;
      if (!path) throw new Error(t('image.noPagePhotos'));
      if (asMain) onMainPhoto(path);
      else onPhoto(path);
      if (aliveRef.current) setMarks((m) => ({ ...m, [address]: asMain ? 'main' : 'added' }));
      toast.success(asMain ? t('googlePhotos.mainDone') : t('gallery.copied', { count: 1 }));
    } catch (err) {
      if (aliveRef.current) setMarks((m) => ({ ...m, [address]: 'failed' }));
      toast.error(t('googlePhotos.copyFailed', { message: err.message }));
    } finally {
      onBusy?.(false);
    }
  }

  // A library photo is already in the store, so adding it needs no copy (and no waiting)
  function addLibrary(path, asMain) {
    if (asMain) {
      onMainPhoto(path);
      toast.success(t('googlePhotos.libraryMainDone'));
      return;
    }
    if (!canAdd) {
      toast.error(t('fromPage.noRoom', { max: MAX_GALLERY_IMAGES }));
      return;
    }
    onPhoto(path);
    toast.success(t('googlePhotos.libraryAdded'));
  }

  function pickSource(next) {
    sourceTouched.current = true;
    setSource(next);
  }

  function onSourceKeyDown(e) {
    if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(e.key)) return;
    e.preventDefault();
    let next = source === 'google' ? 'library' : 'google';
    if (e.key === 'Home') next = 'google';
    if (e.key === 'End') next = 'library';
    pickSource(next);
    document.getElementById(`${tabsId}-${next}`)?.focus();
  }

  let body;
  if (source === 'library') {
    let libList = null;
    if (libError && libFiles === null) {
      libList = (
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 rounded-xl border border-rose-100 bg-rose-50 px-3 py-2 text-sm text-rose-700" role="alert">
          <AlertTriangle className="h-4 w-4 shrink-0" aria-hidden="true" />
          <span className="min-w-0 flex-1">{libError}</span>
          <button
            type="button"
            onClick={() => setLibAttempt((n) => n + 1)}
            className="inline-flex items-center gap-1 text-xs font-bold hover:underline"
          >
            <RotateCw className="h-3.5 w-3.5" aria-hidden="true" /> {t('common.retry')}
          </button>
        </div>
      );
    } else if (libFiles === null) {
      libList = (
        <ul className="grid grid-cols-3 gap-2 sm:grid-cols-4 md:grid-cols-5 xl:grid-cols-3" aria-hidden="true">
          {Array.from({ length: 9 }, (_, i) => <li key={i} className="aspect-square animate-pulse rounded-xl bg-slate-100" />)}
        </ul>
      );
    } else if (libFiles.length === 0) {
      libList = <EmptyState icon={Images} title={t('library.noFiles')} message={t('library.noFilesText')} />;
    } else if (libShown.length === 0) {
      libList = (
        <EmptyState
          icon={SearchX}
          title={t('googlePhotos.libraryNoResults')}
          message={t('googlePhotos.libraryNoResultsText')}
          action={(
            <button type="button" onClick={() => setQuery('')} className="btn-outline btn-sm">
              {t('library.clearSearch')}
            </button>
          )}
        />
      );
    } else {
      libList = (
        <>
          <ul className="grid grid-cols-3 gap-2 sm:grid-cols-4 md:grid-cols-5 xl:grid-cols-3">
            {libShown.slice(0, libVisible).map(({ file, places }) => {
              // Already in this product? Marked like a Google photo that was added
              const mark = String(form.image || '').trim() === file.path
                ? 'main'
                : (Array.isArray(form.images) && form.images.includes(file.path) ? 'added' : null);
              return (
                <LibraryTile
                  key={file.path}
                  file={file}
                  places={places}
                  placeName={placeName}
                  mark={mark}
                  broken={broken.has(file.path)}
                  canAdd={canAdd}
                  onBroken={() => setBroken((set) => new Set(set).add(file.path))}
                  onAdd={() => addLibrary(file.path, false)}
                  onMain={() => addLibrary(file.path, true)}
                />
              );
            })}
          </ul>
          {libShown.length > libVisible && (
            <div className="flex justify-center">
              <button type="button" onClick={() => setLibVisible((n) => n + LIBRARY_PAGE)} className="btn-outline btn-sm">
                <Plus className="h-4 w-4" aria-hidden="true" /> {t('library.showMore', { left: libShown.length - libVisible })}
              </button>
            </div>
          )}
        </>
      );
    }
    body = <div className="max-h-[32rem] space-y-3 overflow-y-auto overscroll-contain rounded-xl">{libList}</div>;
  } else if (!status) {
    body = (
      <div className="grid place-items-center py-8" role="status">
        <Loader2 className="h-6 w-6 animate-spin text-primary-500" aria-hidden="true" />
        <span className="sr-only">{t('googlePhotos.searching')}</span>
      </div>
    );
  } else if (!enabled) {
    body = <KeySetup words={words || start.q} />;
  } else {
    let list = null;
    if (loading && !found) {
      list = (
        <ul className="grid grid-cols-3 gap-2 sm:grid-cols-4 md:grid-cols-5 xl:grid-cols-3" aria-hidden="true">
          {Array.from({ length: 9 }, (_, i) => <li key={i} className="aspect-square animate-pulse rounded-xl bg-slate-100" />)}
        </ul>
      );
    } else if (found && results.length === 0) {
      list = <EmptyState icon={SearchX} title={t('googlePhotos.noResults')} message={t('googlePhotos.noResultsText')} />;
    } else if (results.length > 0) {
      list = (
        <ul className={`grid grid-cols-3 gap-2 transition-opacity sm:grid-cols-4 md:grid-cols-5 xl:grid-cols-3 ${loading && lastRef.current.page === 1 ? 'opacity-60' : ''}`}>
          {results.map((photo, index) => (
            <PhotoTile
              key={photo.imageUrl}
              photo={photo}
              n={index + 1}
              mark={marks[photo.imageUrl]}
              broken={broken.has(photo.imageUrl)}
              canAdd={canAdd}
              onBroken={() => setBroken((set) => new Set(set).add(photo.imageUrl))}
              onAdd={() => add(photo, false)}
              onMain={() => add(photo, true)}
            />
          ))}
        </ul>
      );
    }
    body = (
      <>
        {error && (
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1 rounded-xl border border-rose-100 bg-rose-50 px-3 py-2 text-sm text-rose-700" role="alert">
            <AlertTriangle className="h-4 w-4 shrink-0" aria-hidden="true" />
            <span className="min-w-0 flex-1">{error}</span>
            {lastRef.current.q.length >= 2 && (
              <button
                type="button"
                onClick={() => search(lastRef.current.q, lastRef.current.page)}
                disabled={loading}
                className="inline-flex items-center gap-1 text-xs font-bold hover:underline"
              >
                <RotateCw className="h-3.5 w-3.5" aria-hidden="true" /> {t('common.retry')}
              </button>
            )}
          </div>
        )}
        {results.length > 0 && (
          <p className="flex items-start gap-1.5 text-xs font-semibold text-slate-600">
            <Hand className="mt-px h-3.5 w-3.5 shrink-0 text-primary-500" aria-hidden="true" /> {t('googlePhotos.dragHint')}
          </p>
        )}
        {list && <div className="max-h-[32rem] overflow-y-auto overscroll-contain rounded-xl">{list}</div>}
        {found?.more && results.length > 0 && (
          <div className="flex justify-center">
            <button type="button" onClick={() => search(found.q, found.page + 1)} disabled={loading} className="btn-outline btn-sm">
              {loading ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> : <Plus className="h-4 w-4" aria-hidden="true" />} {t('googlePhotos.more')}
            </button>
          </div>
        )}
      </>
    );
  }

  const searching = source === 'library' ? (libFiles === null && !libError) : loading;

  return (
    <div id={id} hidden={hidden} className="space-y-3 rounded-2xl border border-slate-200 bg-white p-3" aria-busy={searching || undefined}>
      <div>
        <div className="flex flex-wrap items-center gap-2">
          <div role="tablist" aria-label={t('googlePhotos.button')} onKeyDown={onSourceKeyDown} className="inline-flex rounded-xl border border-slate-200 bg-white p-1">
            <button
              type="button"
              id={`${tabsId}-google`}
              role="tab"
              aria-selected={source === 'google'}
              tabIndex={source === 'google' ? 0 : -1}
              onClick={() => pickSource('google')}
              className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-sm font-bold ${source === 'google' ? 'bg-secondary text-white' : 'text-slate-600 hover:bg-slate-100'}`}
            >
              <GoogleLogo className="h-4 w-4" /> {t('googlePhotos.sourceGoogle')}
            </button>
            <button
              type="button"
              id={`${tabsId}-library`}
              role="tab"
              aria-selected={source === 'library'}
              tabIndex={source === 'library' ? 0 : -1}
              onClick={() => pickSource('library')}
              className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-sm font-bold ${source === 'library' ? 'bg-secondary text-white' : 'text-slate-600 hover:bg-slate-100'}`}
            >
              <Images className="h-4 w-4" aria-hidden="true" /> {t('googlePhotos.sourceLibrary')}
            </button>
          </div>
          {source === 'google' && (
            <GoogleWindowLink words={words || start.q} className="btn-outline btn-sm ms-auto h-10 shrink-0 px-3" title={t('googlePhotos.sideWindow')}>
              <ExternalLink className="h-4 w-4" aria-hidden="true" />
            </GoogleWindowLink>
          )}
        </div>
        <div className="mt-2 flex items-center gap-2">
          <label htmlFor={searchId} className="sr-only">{t('googlePhotos.searchLabel')}</label>
          <div className="relative min-w-0 flex-1">
            {searching ? (
              <Loader2 className="pointer-events-none absolute start-3 top-1/2 h-4 w-4 -translate-y-1/2 animate-spin text-primary-500" aria-hidden="true" />
            ) : (
              <Search className="pointer-events-none absolute start-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" aria-hidden="true" />
            )}
            <input
              id={searchId}
              type="search"
              value={query}
              onChange={(e) => { setQuery(e.target.value); if (error) setError(''); }}
              // Enter searches Google at once (also short words); the library filters as you type.
              // It never sends the product form.
              onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); if (source === 'google' && enabled) search(words); } }}
              placeholder={source === 'library' ? t('library.searchFiles') : t('googlePhotos.searchLabel')}
              maxLength={200}
              dir="auto"
              className="input h-10 py-1.5 ps-9"
              aria-describedby={hintId}
            />
          </div>
        </div>
        {source === 'library' ? (
          <p id={hintId} className="mt-1 text-[11px] text-slate-500">{t('googlePhotos.libraryHint')}</p>
        ) : enabled ? (
          <p id={hintId} className="mt-1 text-[11px] text-slate-500">{t('googlePhotos.liveHint', { name: status?.name || 'Google' })}</p>
        ) : null}
        <p className="sr-only" role="status">
          {source === 'library'
            ? (libFiles ? t('googlePhotos.resultsCount', { count: libShown.length }) : '')
            : loading ? t('googlePhotos.searching') : found ? t('googlePhotos.resultsCount', { count: results.length }) : ''}
        </p>
      </div>
      {body}
      {source !== 'library' && (
        <p className="flex items-start gap-1.5 text-[11px] leading-4 text-amber-800">
          <AlertTriangle className="mt-px h-3.5 w-3.5 shrink-0" aria-hidden="true" /> {t('googlePhotos.rights')}
        </p>
      )}
    </div>
  );
}

// One result: dragged onto the main photo or the gallery, or added with its buttons
function PhotoTile({ photo, n, mark, broken, canAdd, onBroken, onAdd, onMain }) {
  const { t } = useLanguage('admin');
  const size = photo.width && photo.height ? `${photo.width} × ${photo.height}` : '';
  const copying = mark === 'copying';
  const label = t('googlePhotos.photoN', { n, site: photo.site });
  return (
    <li className="min-w-0">
      <div
        draggable={!copying}
        onDragStart={(e) => setPhotoDragData(e.dataTransfer, {
          imageUrl: photo.imageUrl, thumbnailUrl: photo.thumbnailUrl, pageUrl: photo.pageUrl, title: photo.title,
        })}
        title={[photo.title, size, t('googlePhotos.dragTitle')].filter(Boolean).join('\n')}
        className={`relative aspect-square overflow-hidden rounded-xl border-2 bg-white ${copying ? 'cursor-wait' : 'cursor-grab active:cursor-grabbing'} ${
          mark === 'added' || mark === 'main' ? 'border-emerald-400' : mark === 'failed' ? 'border-rose-300' : 'border-slate-100 hover:border-primary-300'
        }`}
      >
        {broken ? (
          <ImageOff className="absolute inset-0 m-auto h-6 w-6 text-slate-300" aria-hidden="true" />
        ) : (
          <img
            src={photo.thumbnailUrl}
            alt=""
            draggable={false}
            loading="lazy"
            decoding="async"
            referrerPolicy="no-referrer"
            className="h-full w-full object-contain p-1"
            onError={onBroken}
          />
        )}
        {size && !mark && (
          <span className="pointer-events-none absolute bottom-1 start-1 rounded-md bg-secondary/75 px-1.5 py-0.5 text-[10px] font-bold text-white" dir="ltr" aria-hidden="true">
            {photo.width}×{photo.height}
          </span>
        )}
        {copying && (
          <span className="absolute inset-0 grid place-items-center bg-white/75">
            <Loader2 className="h-5 w-5 animate-spin text-primary-500" aria-hidden="true" />
            <span className="sr-only">{t('googlePhotos.copyingMark')}</span>
          </span>
        )}
        {(mark === 'added' || mark === 'main') && (
          <span className="pointer-events-none absolute inset-x-1 bottom-1 inline-flex items-center justify-center gap-1 rounded-md bg-emerald-600 px-1.5 py-0.5 text-[10px] font-bold text-white">
            <Check className="h-3 w-3" aria-hidden="true" /> {mark === 'main' ? t('googlePhotos.mainMark') : t('googlePhotos.addedMark')}
          </span>
        )}
        {mark === 'failed' && (
          <span className="pointer-events-none absolute inset-x-0 bottom-0 bg-rose-600/90 px-1 py-0.5 text-center text-[10px] font-bold text-white">
            {t('googlePhotos.failedMark')}
          </span>
        )}
        <div className="absolute end-1 top-1 flex flex-col gap-1">
          <button
            type="button"
            onClick={onAdd}
            disabled={copying || !canAdd}
            className="grid h-7 w-7 place-items-center rounded-full bg-white/95 text-slate-700 shadow ring-1 ring-slate-200 transition hover:bg-primary-500 hover:text-white disabled:opacity-40 disabled:hover:bg-white/95 disabled:hover:text-slate-700"
            aria-label={t('googlePhotos.addN', { photo: label })}
            title={t('googlePhotos.addTitle')}
          >
            <Plus className="h-4 w-4" aria-hidden="true" />
          </button>
          <button
            type="button"
            onClick={onMain}
            disabled={copying}
            className="grid h-7 w-7 place-items-center rounded-full bg-white/95 text-amber-500 shadow ring-1 ring-slate-200 transition hover:bg-amber-500 hover:text-white disabled:opacity-40"
            aria-label={t('googlePhotos.mainN', { photo: label })}
            title={t('googlePhotos.mainTitle')}
          >
            <Star className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>
      </div>
      <a
        href={photo.pageUrl || photo.imageUrl}
        target="_blank"
        rel="noopener noreferrer nofollow"
        className="mt-1 flex min-w-0 items-center gap-1 text-[11px] text-slate-500 hover:text-primary-600"
        title={photo.title || photo.site}
        aria-label={t('googlePhotos.openSite', { site: photo.site })}
      >
        <span className="truncate" dir="auto">{photo.site}</span>
        <ExternalLink className="h-3 w-3 shrink-0" aria-hidden="true" />
      </a>
    </li>
  );
}

// One library photo: the product it is used by (or its file name), added with + and ★
function LibraryTile({ file, places, placeName, mark, broken, canAdd, onBroken, onAdd, onMain }) {
  const { t } = useLanguage('admin');
  const label = places.length ? placeName(places[0]) : file.name;
  const caption = places.length
    ? (places.length > 1 ? t('library.usedByMore', { name: placeName(places[0]), more: places.length - 1 }) : t('library.usedBy', { name: placeName(places[0]) }))
    : file.name;
  return (
    <li className="min-w-0">
      <div
        title={[file.name, ...places.map(placeName)].join('\n')}
        className={`relative aspect-square overflow-hidden rounded-xl border-2 bg-white ${
          mark === 'added' || mark === 'main' ? 'border-emerald-400' : 'border-slate-100 hover:border-primary-300'
        }`}
      >
        {broken ? (
          <ImageOff className="absolute inset-0 m-auto h-6 w-6 text-slate-300" aria-hidden="true" />
        ) : (
          <img
            src={getImageUrl(file.path)}
            alt=""
            draggable={false}
            loading="lazy"
            decoding="async"
            className="h-full w-full object-contain p-1"
            onError={onBroken}
          />
        )}
        {(mark === 'added' || mark === 'main') && (
          <span className="pointer-events-none absolute inset-x-1 bottom-1 inline-flex items-center justify-center gap-1 rounded-md bg-emerald-600 px-1.5 py-0.5 text-[10px] font-bold text-white">
            <Check className="h-3 w-3" aria-hidden="true" /> {mark === 'main' ? t('googlePhotos.mainMark') : t('googlePhotos.addedMark')}
          </span>
        )}
        <div className="absolute end-1 top-1 flex flex-col gap-1">
          <button
            type="button"
            onClick={onAdd}
            disabled={!canAdd || mark === 'added' || mark === 'main'}
            className="grid h-7 w-7 place-items-center rounded-full bg-white/95 text-slate-700 shadow ring-1 ring-slate-200 transition hover:bg-primary-500 hover:text-white disabled:opacity-40 disabled:hover:bg-white/95 disabled:hover:text-slate-700"
            aria-label={t('googlePhotos.addN', { photo: label })}
            title={t('googlePhotos.addTitle')}
          >
            <Plus className="h-4 w-4" aria-hidden="true" />
          </button>
          <button
            type="button"
            onClick={onMain}
            disabled={mark === 'main'}
            className="grid h-7 w-7 place-items-center rounded-full bg-white/95 text-amber-500 shadow ring-1 ring-slate-200 transition hover:bg-amber-500 hover:text-white disabled:opacity-40"
            aria-label={t('googlePhotos.mainN', { photo: label })}
            title={t('googlePhotos.mainTitle')}
          >
            <Star className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>
      </div>
      <p className="mt-1 truncate text-[11px] font-semibold text-slate-500" title={caption} dir="auto">{caption}</p>
      <p className="truncate text-[10px] text-slate-400" dir="ltr">{formatBytes(file.size || 0)}</p>
    </li>
  );
}

// No search service yet: its key can be typed here (tested, then saved for the whole store),
// or Google Images opens beside the dashboard and photos are dragged over from it
function KeySetup({ words }) {
  const { t } = useLanguage('admin');
  const toast = useToast();
  const keyId = useId();
  const serviceId = useId();
  const [provider, setProvider] = useState('serper');
  const [key, setKey] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const typed = key.trim();

  async function save() {
    if (saving || typed.length < 20) return;
    setSaving(true);
    setError('');
    try {
      await saveSearchKey({ provider, key: typed }); // the panel then searches by itself
      toast.success(t('googlePhotos.keySaved'));
    } catch (err) {
      setError(err.message);
    } finally {
      setSaving(false);
    }
  }

  const site = new URL(KEY_SITES[provider]).hostname;
  return (
    <div className="space-y-4">
      <div className="rounded-xl bg-slate-50 p-3">
        <p className="flex items-center gap-2 text-sm font-extrabold text-secondary">
          <KeyRound className="h-4 w-4 text-primary-500" aria-hidden="true" /> {t('googlePhotos.keyTitle')}
        </p>
        <p className="mt-1 text-xs text-slate-600">{t('googlePhotos.keyText')}</p>
        <div className="mt-3 grid gap-2 sm:grid-cols-[auto_minmax(0,1fr)] xl:grid-cols-1">
          <div>
            <label htmlFor={serviceId} className="sr-only">{t('googlePhotos.service')}</label>
            <select id={serviceId} value={provider} onChange={(e) => setProvider(e.target.value)} disabled={saving} className="input h-10">
              <option value="serper">Serper.dev</option>
              <option value="serpapi">SerpApi</option>
            </select>
          </div>
          <div>
            <label htmlFor={keyId} className="sr-only">{t('googlePhotos.keyLabel')}</label>
            <input
              id={keyId}
              type="password"
              autoComplete="off"
              spellCheck={false}
              dir="ltr"
              value={key}
              onChange={(e) => { setKey(e.target.value); if (error) setError(''); }}
              onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); save(); } }}
              placeholder={t('googlePhotos.keyLabel')}
              disabled={saving}
              className="input h-10"
              aria-invalid={error ? true : undefined}
              aria-describedby={error ? `${keyId}-error` : undefined}
            />
          </div>
        </div>
        {error && <p id={`${keyId}-error`} className="mt-2 text-xs font-semibold text-rose-600" role="alert">{error}</p>}
        <div className="mt-3 flex flex-wrap items-center gap-x-3 gap-y-2">
          <button type="button" onClick={save} disabled={saving || typed.length < 20} className="btn-primary btn-sm">
            {saving ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> : <Search className="h-4 w-4" aria-hidden="true" />}
            {saving ? t('googlePhotos.savingKey') : t('googlePhotos.saveKey')}
          </button>
          <a href={KEY_SITES[provider]} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 text-xs font-bold text-primary-600 hover:underline">
            {t('googlePhotos.getKey', { site })} <ExternalLink className="h-3 w-3" aria-hidden="true" />
          </a>
        </div>
      </div>

      <div className="rounded-xl border border-dashed border-slate-200 p-3">
        <p className="text-xs font-bold text-slate-600">{t('googlePhotos.noKeyTitle')}</p>
        <GoogleWindowLink words={words} className="btn-outline btn-sm mt-2">
          <AppWindow className="h-4 w-4" aria-hidden="true" /> {t('googlePhotos.sideWindow')}
        </GoogleWindowLink>
        <p className="mt-1.5 text-[11px] text-slate-500">{t('googlePhotos.sideWindowHint')}</p>
      </div>
    </div>
  );
}
