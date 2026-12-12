import React, { useId, useRef, useState } from 'react';
import { ArrowLeft, ArrowRight, Download, ImagePlus, Images, Link2, Loader2, Star, X } from 'lucide-react';
import ProductImage from '../ProductImage';
import { useToast } from '../../context/ToastContext';
import VideoThumb from '../VideoThumb';
import { getImageUrl, isExternalUrl, isVideoPath } from '../../utils/product';
import { ALLOWED_MEDIA_TYPES, MAX_IMAGE_MB, MAX_VIDEO_MB, copyFromUrl, droppedPreviewFile, isWebUrl, savingsText, uploadMediaFile } from './ImageField';
import MediaLibrary from './MediaLibrary';
import { announcePhotoAdded, isGooglePreview, isPhotoDrag, readPhotoDrop, usePhotoDragging } from './photoDrop';
import i18n from '../../i18n';

const t = (key, options) => i18n.t(key, { ns: 'admin', ...options });

export const MAX_GALLERY_IMAGES = 12; // same limit as the API
const MEDIA_PATH = /^\/?(media|uploads)\/[\w\-./]+$/i;

// Extra product photos and videos (the `images` list), shown after the main image on the
// product page. Upload several files at once, pick them from the media library (uploaded
// files or other products' photos), paste web addresses of photos (one per line) or a shop's
// product page link: they are copied into the store (copyFromUrl). Media paths can be typed
// too. Reorder, remove, or promote a photo to the main image (onMakeMain swaps it with the
// current main image). Photos can be dropped on it: files, results of "Find photos on Google",
// pictures dragged from another browser window (e.g. Google Images).
export default function GalleryField({ value, onChange, onMakeMain }) {
  const toast = useToast();
  const inputRef = useRef(null);
  const urlId = useId();
  const [uploading, setUploading] = useState(0);
  const [url, setUrl] = useState('');
  const [copying, setCopying] = useState(0); // addresses still to copy
  const [failed, setFailed] = useState([]); // [{ url, message }] of the last try
  const [libraryOpen, setLibraryOpen] = useState(false);
  const [over, setOver] = useState(false); // photos dragged over the gallery
  const photoDragging = usePhotoDragging(); // … or anywhere over the page
  const room = MAX_GALLERY_IMAGES - value.length;

  function add(paths) {
    const next = [...value];
    for (const path of paths) if (path && !next.includes(path)) next.push(path);
    onChange(next.slice(0, MAX_GALLERY_IMAGES));
  }

  async function uploadFiles(fileList) {
    const files = [...(fileList || [])];
    if (files.length === 0) return;
    if (files.length > room) toast.error(t('gallery.roomLeft', { count: room, max: MAX_GALLERY_IMAGES }));
    const batch = files.slice(0, room);
    setUploading(batch.length);
    const paths = [];
    let sent = 0; // photo bytes before and after the server optimized them
    let stored = 0;
    for (const file of batch) {
      try {
        const upload = await uploadMediaFile(file);
        paths.push(upload.path);
        if (upload.optimized) { sent += upload.originalSize; stored += upload.size; }
      } catch (err) {
        toast.error(err.message);
      }
      setUploading((n) => n - 1);
    }
    if (paths.length) {
      add(paths);
      const saved = savingsText({ optimized: sent > 0, originalSize: sent, size: stored });
      toast.success(saved ? `${t('gallery.uploaded', { count: paths.length })} · ${saved}` : t('gallery.uploaded', { count: paths.length }));
    }
    if (inputRef.current) inputRef.current.value = '';
  }

  // Every address in the box (or dropped): photos (and videos) are copied into the store, a
  // product page gives its product photos; media paths are added as they are. What failed
  // stays in the box. -> how many were copied
  async function addUrls(dropped) {
    const lines = (dropped || url.split(/\s+/)).map((line) => line.trim()).filter(Boolean);
    if (!lines.length || copying) return 0;
    if (lines.some((line) => !isWebUrl(line) && !MEDIA_PATH.test(line))) {
      toast.error(t('gallery.badUrl'));
      return 0;
    }
    setFailed([]);
    let free = room;
    const paths = [];
    const problems = [];
    const left = [];
    let copied = 0; // copied into the store (media paths are just added)
    let sent = 0;
    let stored = 0;
    setCopying(lines.length);
    for (const line of lines) {
      if (free <= 0) {
        left.push(line);
      } else if (!isWebUrl(line)) {
        paths.push(line.replace(/^\//, ''));
        free -= 1;
      } else {
        try {
          const result = await copyFromUrl(line, { allowVideo: true, max: free });
          for (const upload of result.uploads) {
            paths.push(upload.path);
            copied += 1;
            if (upload.optimized) { sent += upload.originalSize; stored += upload.size; }
          }
          free -= result.uploads.length;
        } catch (err) {
          problems.push({ url: line, message: err.message });
        }
      }
      setCopying((n) => n - 1);
    }
    setCopying(0);
    if (paths.length) add(paths);
    if (copied) {
      const saved = savingsText({ optimized: sent > 0, originalSize: sent, size: stored });
      const message = t('gallery.copied', { count: copied });
      toast.success(saved ? `${message} · ${saved}` : message);
    }
    if (left.length) toast.error(t('gallery.roomLeft', { count: Math.max(0, room), max: MAX_GALLERY_IMAGES }));
    setFailed(problems);
    setUrl([...problems.map((p) => p.url), ...left].join('\n'));
    return copied;
  }

  async function onDrop(e) {
    e.preventDefault();
    setOver(false);
    if (uploading > 0 || copying > 0) return;
    if (room <= 0) {
      toast.error(t('gallery.roomLeft', { count: 0, max: MAX_GALLERY_IMAGES }));
      return;
    }
    const drop = readPhotoDrop(e.dataTransfer);
    if (drop.files.length) {
      uploadFiles(drop.files);
      return;
    }
    const addresses = drop.urls.filter((u) => !isGooglePreview(u));
    if (addresses.length) {
      if (await addUrls(addresses) && drop.result) announcePhotoAdded(drop.result.imageUrl);
      return;
    }
    if (drop.previews.length) {
      const file = await droppedPreviewFile(drop.previews[0], toast);
      if (file) uploadFiles([file]);
      return;
    }
    toast.error(drop.urls.length ? t('image.smallPreview') : t('image.dropNothing'));
  }

  // The addresses that could not be copied, used from the other website as they are
  function linkFailed() {
    add(failed.map((f) => f.url));
    setFailed([]);
    setUrl('');
  }

  const move = (index, step) => {
    const next = [...value];
    const [item] = next.splice(index, 1);
    next.splice(index + step, 0, item);
    onChange(next);
  };

  return (
    <div>
      <div className="mb-3 flex items-baseline justify-between gap-2">
        <p className="text-xs font-bold text-slate-600">{t('gallery.more')}</p>
        <p className="text-[11px] text-slate-400">{value.length} / {MAX_GALLERY_IMAGES}</p>
      </div>

      <div
        onDragOver={(e) => {
          if (!isPhotoDrag(e.dataTransfer)) return;
          e.preventDefault();
          e.dataTransfer.dropEffect = room > 0 ? 'copy' : 'none';
          setOver(true);
        }}
        onDragLeave={(e) => { if (!e.currentTarget.contains(e.relatedTarget)) setOver(false); }}
        onDrop={onDrop}
        className={`relative rounded-2xl transition ${
          over ? 'bg-primary-50 outline-2 outline-offset-4 outline-dashed outline-primary-500' : photoDragging ? 'outline-2 outline-offset-4 outline-dashed outline-primary-300' : ''
        }`}
      >
      {photoDragging && (
        <p className={`mb-2 rounded-lg px-2 py-1 text-center text-[11px] font-bold ${over ? 'bg-primary-600 text-white' : 'bg-primary-50 text-primary-700'}`} aria-hidden="true">
          {room > 0 ? t('gallery.dropHere') : t('gallery.roomLeft', { count: 0, max: MAX_GALLERY_IMAGES })}
        </p>
      )}
      <ul className="grid grid-cols-3 gap-2 sm:grid-cols-4">
        {value.map((path, index) => (
          <li key={path} className="group relative overflow-hidden rounded-xl border border-slate-200 bg-white">
            {isVideoPath(path) ? (
              <VideoThumb src={getImageUrl(path)} className="aspect-square" />
            ) : (
              <ProductImage
                src={getImageUrl(path)}
                fallbackSrc={isExternalUrl(path) ? path : ''}
                alt={t('gallery.photo', { n: index + 2 })}
                fit="contain"
                className="aspect-square"
              />
            )}
            <button
              type="button"
              onClick={() => onChange(value.filter((p) => p !== path))}
              className="absolute end-1 top-1 grid h-6 w-6 place-items-center rounded-full bg-white/95 text-slate-500 shadow hover:text-rose-600"
              aria-label={t('gallery.remove', { n: index + 2 })}
              title={t('cartPage.remove')}
            >
              <X className="h-3.5 w-3.5" aria-hidden="true" />
            </button>
            <div className="flex items-center justify-between border-t border-slate-100 bg-slate-50 px-1 py-0.5">
              <button
                type="button"
                onClick={() => move(index, -1)}
                disabled={index === 0}
                className="grid h-6 w-6 place-items-center rounded text-slate-500 hover:text-primary-600 disabled:opacity-30"
                aria-label={t('gallery.earlier', { n: index + 2 })}
              >
                <ArrowLeft className="h-3.5 w-3.5" aria-hidden="true" />
              </button>
              {onMakeMain && !isVideoPath(path) && (
                <button
                  type="button"
                  onClick={() => onMakeMain(path)}
                  className="grid h-6 w-6 place-items-center rounded text-slate-500 hover:text-amber-500"
                  aria-label={t('gallery.makeMain', { n: index + 2 })}
                  title={t('gallery.useAsMain')}
                >
                  <Star className="h-3.5 w-3.5" aria-hidden="true" />
                </button>
              )}
              <button
                type="button"
                onClick={() => move(index, 1)}
                disabled={index === value.length - 1}
                className="grid h-6 w-6 place-items-center rounded text-slate-500 hover:text-primary-600 disabled:opacity-30"
                aria-label={t('gallery.later', { n: index + 2 })}
              >
                <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
              </button>
            </div>
          </li>
        ))}

        {room > 0 && (
          <li>
            <button
              type="button"
              onClick={() => inputRef.current?.click()}
              disabled={uploading > 0}
              className="flex aspect-square w-full flex-col items-center justify-center gap-1 rounded-xl border-2 border-dashed border-slate-200 bg-white text-slate-400 transition-colors hover:border-primary-300 hover:text-primary-600 disabled:pointer-events-none"
            >
              {uploading > 0 ? (
                <>
                  <Loader2 className="h-5 w-5 animate-spin" aria-hidden="true" />
                  <span className="text-[11px] font-semibold">{t('gallery.uploading', { n: uploading })}</span>
                </>
              ) : (
                <>
                  <ImagePlus className="h-5 w-5" aria-hidden="true" />
                  <span className="text-[11px] font-semibold">{t('gallery.add')}</span>
                </>
              )}
            </button>
            <input
              ref={inputRef}
              type="file"
              multiple
              accept={ALLOWED_MEDIA_TYPES.join(',')}
              className="sr-only"
              tabIndex={-1}
              aria-hidden="true"
              onChange={(e) => uploadFiles(e.target.files)}
            />
          </li>
        )}

        {room > 0 && (
          <li>
            <button
              type="button"
              onClick={() => setLibraryOpen(true)}
              disabled={uploading > 0}
              className="flex aspect-square w-full flex-col items-center justify-center gap-1 rounded-xl border-2 border-dashed border-slate-200 bg-white px-1 text-center text-slate-400 transition-colors hover:border-primary-300 hover:text-primary-600 disabled:pointer-events-none disabled:opacity-50"
            >
              <Images className="h-5 w-5" aria-hidden="true" />
              <span className="text-[11px] font-semibold">{t('gallery.fromLibrary')}</span>
            </button>
          </li>
        )}
      </ul>
      {copying > 0 && (
        <p className="mt-2 flex items-center gap-1.5 text-[11px] font-semibold text-primary-700" role="status">
          <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" /> {t('gallery.copying', { n: copying })}
        </p>
      )}
      </div>
      {/* Only as many as still fit; files already in the gallery are marked and can't be picked twice */}
      <MediaLibrary open={libraryOpen} onClose={() => setLibraryOpen(false)} onSelect={add} multiple max={room} accept="media" current={value} />

      {room > 0 && (
        // Not a <form>: this sits inside the product form
        <div className="mt-3">
          <label htmlFor={urlId} className="mb-1 block text-[11px] font-semibold text-slate-500">{t('gallery.orUrl')}</label>
          <div className="flex items-start gap-2">
            <textarea
              id={urlId}
              value={url}
              onChange={(e) => setUrl(e.target.value)}
              // Enter copies; Shift+Enter starts a new line
              onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); addUrls(); } }}
              placeholder={t('image.urlPlaceholder')}
              rows={Math.min(4, Math.max(1, url.split('\n').length))}
              className="input resize-y"
              dir="ltr"
              disabled={copying > 0}
            />
            <button type="button" onClick={() => addUrls()} className="btn-outline btn-sm h-10 shrink-0" disabled={!url.trim() || copying > 0}>
              {copying > 0 ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> : <Download className="h-4 w-4" aria-hidden="true" />}
              <span>{copying > 0 ? t('gallery.copying', { n: copying }) : t('gallery.getUrls')}</span>
            </button>
          </div>
          {failed.length > 0 && (
            <div className="mt-2 rounded-xl bg-amber-50 px-3 py-2 text-xs text-amber-900 ring-1 ring-amber-200" role="alert">
              <ul className="space-y-1">
                {failed.map((f) => <li key={f.url} className="break-all">{t('gallery.copyFailed', { url: f.url, message: f.message })}</li>)}
              </ul>
              {failed.every((f) => isWebUrl(f.url)) && (
                <button type="button" onClick={linkFailed} className="mt-1.5 inline-flex items-center gap-1 font-bold underline">
                  <Link2 className="h-3.5 w-3.5" aria-hidden="true" /> {t('gallery.linkInstead')}
                </button>
              )}
            </div>
          )}
          <p className="mt-1.5 text-[11px] text-slate-400">{t('gallery.urlHint')}</p>
        </div>
      )}
      <p className="mt-2 text-[11px] text-slate-400">{t('gallery.hint', { imageMax: MAX_IMAGE_MB, videoMax: MAX_VIDEO_MB })}</p>
    </div>
  );
}
