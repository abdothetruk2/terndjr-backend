import React, { useEffect, useId, useRef, useState } from 'react';
import { Download, Globe, ImagePlus, Images, Loader2, Server, Sparkles, Trash2, UploadCloud } from 'lucide-react';
import ProductImage from '../ProductImage';
import MediaLibrary from './MediaLibrary';
import api, { getErrorMessage } from '../../services/api';
import { useToast } from '../../context/ToastContext';
import { getImageUrl, isExternalUrl } from '../../utils/product';
import i18n from '../../i18n';
import { MIN_DROPPED_SIZE, announcePhotoAdded, isGooglePreview, isPhotoDrag, previewToFile, readPhotoDrop, usePhotoDragging } from './photoDrop';

const t = (key, options) => i18n.t(key, { ns: 'admin', ...options });

export const ALLOWED_IMAGE_TYPES = ['image/jpeg', 'image/png', 'image/webp', 'image/gif'];
export const ALLOWED_VIDEO_TYPES = ['video/mp4', 'video/webm', 'video/quicktime'];
export const ALLOWED_MEDIA_TYPES = [...ALLOWED_IMAGE_TYPES, ...ALLOWED_VIDEO_TYPES];
export const MAX_IMAGE_MB = 10; // same limits as the API
export const MAX_VIDEO_MB = 50;

export const formatBytes = (bytes) => (bytes >= 1048576 ? `${(bytes / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round(bytes / 1024))} KB`);

// "Optimized: 3.2 MB → 410 KB" for an upload the server made smaller ('' otherwise)
export function savingsText(upload) {
  if (!upload?.optimized || !upload.originalSize || upload.size >= upload.originalSize * 0.95) return '';
  return t('image.optimizedSize', { from: formatBytes(upload.originalSize), to: formatBytes(upload.size) });
}

// Uploads one image or video file (POST /api/admin/uploads) and returns the server's answer:
// { path: "uploads/abc.jpg", size, originalSize, width, height, optimized, … }. Photos are
// optimized on the server (its extension can change, e.g. a PNG photo becomes a .jpg).
// Throws an Error with a readable message.
// allowVideo: false for single images (main product image, category image).
export async function uploadMediaFile(file, { allowVideo = true } = {}) {
  // Some systems report .mov files with an empty type
  const type = file.type || (/\.mov$/i.test(file.name) ? 'video/quicktime' : '');
  const isVideo = ALLOWED_VIDEO_TYPES.includes(type);
  if (!ALLOWED_IMAGE_TYPES.includes(type) && !(allowVideo && isVideo)) {
    throw new Error(t(allowVideo ? 'gallery.wrongType' : 'image.wrongType', { name: file.name }));
  }
  const maxMb = isVideo ? MAX_VIDEO_MB : MAX_IMAGE_MB;
  if (file.size > maxMb * 1024 * 1024) throw new Error(t('image.tooLarge', { name: file.name, max: maxMb }));
  try {
    const res = await api.post('/api/admin/uploads', file, {
      headers: { 'Content-Type': type },
      timeout: isVideo ? 300000 : 60000,
    });
    return res.data;
  } catch (err) {
    throw new Error(getErrorMessage(err));
  }
}

// A web address (not a media path): what "copy from the web" works with
export const isWebUrl = (text) => typeof text === 'string' && /^https?:\/\/\S+$/i.test(text.trim());

// Copies photos from a web address into the store (POST /api/admin/uploads/from-url): the
// server downloads them and stores them like uploads (optimized, on this server).
// A photo's address -> that photo. A web page (e.g. a shop's product page) -> the product
// photos it names, at most `max`, one by one.
//   -> { uploads: [{ path, size, originalSize, optimized, … }], page, found, failed }
// Throws an Error with a readable message. allowVideo: also MP4, WebM or MOV (gallery).
export async function copyFromUrl(url, { allowVideo = false, max = 1 } = {}) {
  const post = async (address, video) => {
    try {
      const res = await api.post('/api/admin/uploads/from-url', { url: address.trim(), video }, { timeout: 120000 });
      return res.data;
    } catch (err) {
      throw new Error(getErrorMessage(err));
    }
  };
  const first = await post(url, allowVideo);
  if (!first.page) return { uploads: [first], page: false, found: 1, failed: 0 };
  const uploads = [];
  let failed = 0;
  let lastError = null;
  for (const address of (first.images || []).slice(0, Math.max(1, max))) {
    try {
      const one = await post(address, false);
      if (one.page) failed += 1;
      else uploads.push(one);
    } catch (err) {
      failed += 1;
      lastError = err;
    }
  }
  if (!uploads.length) throw lastError || new Error(t('image.noPagePhotos'));
  return { uploads, page: true, found: (first.images || []).length, failed };
}

// The same, returning only the stored path
export const uploadMedia = async (file, options) => (await uploadMediaFile(file, options)).path;
export const uploadImage = (file) => uploadMedia(file, { allowVideo: false });

// How uploads are stored: { storage: "local", optimize, maxImageSize }, asked once per page load
let storageStatus = null;
export function useUploadStorage() {
  const [status, setStatus] = useState(storageStatus);
  useEffect(() => {
    if (storageStatus) return undefined;
    let alive = true;
    api.get('/api/admin/uploads/status')
      .then((res) => { storageStatus = { storage: res.data?.storage || 'local', optimize: res.data?.optimize === true, maxImageSize: res.data?.maxImageSize || 2000 }; })
      .catch(() => { storageStatus = { storage: 'local', optimize: false, maxImageSize: 2000 }; })
      .finally(() => { if (alive) setStatus(storageStatus); });
    return () => { alive = false; };
  }, []);
  return status;
}

export function StorageNote() {
  const status = useUploadStorage();
  if (!status) return null;
  const { optimize, maxImageSize } = status;
  const Icon = optimize ? Sparkles : Server;
  return (
    <p className="flex items-start gap-1.5 text-[11px] text-slate-400">
      <Icon className={`mt-px h-3.5 w-3.5 shrink-0 ${optimize ? 'text-emerald-500' : ''}`} aria-hidden="true" />
      {optimize ? t('image.storageOptimized', { size: maxImageSize }) : t('image.storagePlain')}
    </p>
  );
}

// A small picture dragged in as data (data:image/…): uploaded when it is big enough to be a
// photo -> the File, or null after telling the admin why not (toast)
export async function droppedPreviewFile(dataUrl, toast) {
  const preview = await previewToFile(dataUrl);
  if (!preview) {
    toast.error(t('image.dropNothing'));
    return null;
  }
  if (Math.min(preview.width, preview.height) < MIN_DROPPED_SIZE) {
    toast.error(t('image.smallPreview'));
    return null;
  }
  return preview.file;
}

// Image picker (photos only): upload a file (POST /api/admin/uploads), choose one from the
// media library (uploaded files or another product's photos), or paste a photo's web address:
// it is copied into the store (copyFromUrl), so the photo can't vanish with the other site.
// Photos can be dropped on it too: files, a result of "Find photos on Google", or a picture
// dragged from another browser window (e.g. Google Images); it replaces the photo once copied.
// A media path can be typed too. `value` is what gets saved in the product or category
// ("uploads/abc.jpg", "media/x.jpg"; "https://…" when a photo stays on another website).
export default function ImageField({ value, onChange, label, error }) {
  const toast = useToast();
  const inputRef = useRef(null);
  const pathId = useId();
  const [uploading, setUploading] = useState(false);
  const [copying, setCopying] = useState(false);
  const [dragging, setDragging] = useState(false);
  const [libraryOpen, setLibraryOpen] = useState(false);
  const photoDragging = usePhotoDragging(); // photos are dragged somewhere over the page
  const busy = uploading || copying;

  // The photo at a web address -> a copy in the store (true when copied). A pasted address
  // stays on failure, so the photo can still be used from the other website (with the "copy
  // it" button to try again).
  async function copy(address) {
    if (!isWebUrl(address) || copying) return false;
    setCopying(true);
    try {
      const result = await copyFromUrl(address, { max: 1 });
      const upload = result.uploads[0];
      onChange(upload.path);
      const saved = savingsText(upload);
      const message = result.page ? t('image.copiedFromPage') : t('image.copied');
      toast.success(saved ? `${message} · ${saved}` : message);
      return true;
    } catch (err) {
      toast.error(err.message);
      return false;
    } finally {
      setCopying(false);
    }
  }

  function onPaste(e) {
    const text = e.clipboardData?.getData('text')?.trim();
    if (!isWebUrl(text)) return; // a media path: pasted as text
    e.preventDefault();
    onChange(text);
    copy(text);
  }

  async function upload(file) {
    if (!file) return;
    setUploading(true);
    try {
      const upload = await uploadMediaFile(file, { allowVideo: false });
      onChange(upload.path);
      const saved = savingsText(upload);
      toast.success(saved ? `${t('image.uploaded')} · ${saved}` : t('image.uploaded'));
    } catch (err) {
      toast.error(err.message);
    } finally {
      setUploading(false);
      if (inputRef.current) inputRef.current.value = '';
    }
  }

  // A file, a dragged search result or a picture from another window. The photo shown now
  // stays until the new one is copied.
  async function onDrop(e) {
    e.preventDefault();
    setDragging(false);
    if (busy) return;
    const drop = readPhotoDrop(e.dataTransfer);
    if (drop.files.length) {
      upload(drop.files[0]);
      return;
    }
    const address = drop.urls.find((u) => !isGooglePreview(u));
    if (address) {
      if (await copy(address) && drop.result) announcePhotoAdded(drop.result.imageUrl);
      return;
    }
    const preview = drop.previews[0];
    if (preview) {
      const file = await droppedPreviewFile(preview, toast);
      if (file) upload(file);
      return;
    }
    toast.error(drop.urls.length ? t('image.smallPreview') : t('image.dropNothing'));
  }

  const dropProps = {
    onDragOver: (e) => {
      if (!isPhotoDrag(e.dataTransfer)) return;
      e.preventDefault();
      e.dataTransfer.dropEffect = 'copy';
      setDragging(true);
    },
    onDragLeave: (e) => { if (!e.currentTarget.contains(e.relatedTarget)) setDragging(false); },
    onDrop,
  };

  return (
    <div className="@container" {...dropProps}>
      <p className="mb-1.5 block text-xs font-bold text-slate-600">{label ?? t('image.label')}</p>
      {/* Side by side only when this field itself is wide enough (not the screen) */}
      <div className="flex flex-col gap-4 @md:flex-row">
        <div className={`relative h-36 w-36 shrink-0 overflow-hidden rounded-2xl border bg-slate-50 transition ${
          dragging ? 'border-primary-500 ring-4 ring-primary-200' : photoDragging ? 'border-primary-300 ring-2 ring-primary-100' : 'border-slate-200'
        }`}>
          {value ? (
            <ProductImage src={getImageUrl(value)} fallbackSrc={isExternalUrl(value) ? value : ''} alt={t('image.preview')} fit="contain" className="h-full w-full" />
          ) : (
            <div className="grid h-full place-items-center text-slate-300">
              <ImagePlus className="h-9 w-9" aria-hidden="true" />
            </div>
          )}
          {photoDragging && !busy && (
            <div className={`absolute inset-0 grid place-items-center p-2 text-center text-[11px] font-bold leading-tight ${dragging ? 'bg-primary-600/85 text-white' : 'bg-white/80 text-primary-700'}`} aria-hidden="true">
              {t('image.dropHere')}
            </div>
          )}
          {busy && (
            <div className="absolute inset-0 grid place-items-center bg-white/80" role="status">
              <Loader2 className="h-6 w-6 animate-spin text-primary-500" aria-hidden="true" />
              <span className="sr-only">{copying ? t('image.copying') : t('image.uploading')}</span>
            </div>
          )}
        </div>

        <div className="min-w-0 flex-1 space-y-3">
          <div
            className={`flex flex-col items-center justify-center gap-2 rounded-2xl border-2 border-dashed px-4 py-5 text-center transition-colors ${
              dragging ? 'border-primary-400 bg-primary-50' : photoDragging ? 'border-primary-300 bg-primary-50/40' : 'border-slate-200 bg-white'
            }`}
          >
            <UploadCloud className="h-6 w-6 text-slate-400" aria-hidden="true" />
            <p className="text-xs text-slate-500">{t('image.drop')}</p>
            <div className="flex flex-wrap justify-center gap-2">
              <button type="button" onClick={() => inputRef.current?.click()} disabled={busy} className="btn-outline btn-sm">
                {uploading ? t('image.uploading') : t('image.choose')}
              </button>
              <button type="button" onClick={() => setLibraryOpen(true)} disabled={busy} className="btn-outline btn-sm">
                <Images className="h-4 w-4" aria-hidden="true" /> {t('image.fromLibrary')}
              </button>
            </div>
            <p className="text-[11px] text-slate-400">{t('image.formats', { max: MAX_IMAGE_MB })}</p>
            <input
              ref={inputRef}
              type="file"
              accept={ALLOWED_IMAGE_TYPES.join(',')}
              className="sr-only"
              tabIndex={-1}
              aria-hidden="true"
              onChange={(e) => upload(e.target.files?.[0])}
            />
          </div>

          <div>
            <label htmlFor={pathId} className="mb-1 block text-[11px] font-semibold text-slate-500">{t('image.orUrl')}</label>
            <div className="flex gap-2">
              <input
                id={pathId}
                value={value}
                onChange={(e) => onChange(e.target.value)}
                onPaste={onPaste}
                onKeyDown={(e) => { if (e.key === 'Enter' && isWebUrl(value)) { e.preventDefault(); copy(value); } }}
                placeholder={t('image.urlPlaceholder')}
                className="input"
                dir="ltr"
                disabled={copying}
                aria-invalid={error ? true : undefined}
              />
              {value && (
                <button type="button" onClick={() => onChange('')} disabled={copying} className="btn-outline px-3" aria-label={t('image.remove')}>
                  <Trash2 className="h-4 w-4" aria-hidden="true" />
                </button>
              )}
            </div>
            {error && <p className="mt-1.5 text-xs font-semibold text-rose-600">{error}</p>}
            {isWebUrl(value) && (
              <div className="mt-2 flex flex-wrap items-center gap-2 rounded-xl bg-amber-50 px-3 py-2 text-xs text-amber-900 ring-1 ring-amber-200" aria-live="polite">
                <Globe className="h-4 w-4 shrink-0" aria-hidden="true" />
                <span className="min-w-0 flex-1">{copying ? t('image.copying') : t('image.external')}</span>
                {!copying && (
                  <button type="button" onClick={() => copy(value)} className="inline-flex items-center gap-1 rounded-lg bg-white px-2 py-1 font-bold text-amber-900 ring-1 ring-amber-300 hover:bg-amber-100">
                    <Download className="h-3.5 w-3.5" aria-hidden="true" /> {t('image.copyHere')}
                  </button>
                )}
              </div>
            )}
          </div>
          <StorageNote />
        </div>
      </div>
      <MediaLibrary open={libraryOpen} onClose={() => setLibraryOpen(false)} onSelect={onChange} accept="image" current={value} />
    </div>
  );
}
