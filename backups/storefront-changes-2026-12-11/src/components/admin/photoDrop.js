import { useEffect, useState } from 'react';

// Dragging photos into the product form: from the results of "Find photos on Google", from a
// Google Images window (or any other website) next to the dashboard, or files from the computer.
// The main photo (ImageField) and the gallery (GalleryField) take the drop and copy the photo
// into the store, like a pasted address (copyFromUrl in ImageField.jsx).

// A result of "Find photos on Google" being dragged: { imageUrl, thumbnailUrl, pageUrl, title }
export const PHOTO_TYPE = 'application/x-trendjr-photo';

export function setPhotoDragData(dataTransfer, photo) {
  dataTransfer.effectAllowed = 'copy';
  dataTransfer.setData(PHOTO_TYPE, JSON.stringify(photo));
  dataTransfer.setData('text/uri-list', photo.imageUrl);
  dataTransfer.setData('text/plain', photo.imageUrl);
}

// What a drag carries that could become a photo (only the kinds are known before the drop)
export function isPhotoDrag(dataTransfer) {
  const types = Array.from(dataTransfer?.types || []);
  return types.includes('Files') || types.includes(PHOTO_TYPE) || types.includes('text/uri-list') || types.includes('text/html');
}

const WEB = /^https?:\/\/\S+$/i;
const DATA_IMAGE = /^data:image\/(jpeg|jpg|png|webp|gif);base64,[a-z0-9+/=\s]+$/i;

// Google wraps addresses in its own links: the photo or page they lead to
function unwrapGoogle(raw) {
  let url;
  try { url = new URL(raw); } catch { return raw; }
  if (!/(^|\.)google\.[a-z.]+$/i.test(url.hostname)) return raw;
  if (url.pathname === '/imgres') return url.searchParams.get('imgurl') || url.searchParams.get('imgrefurl') || raw;
  if (url.pathname === '/url') return url.searchParams.get('url') || url.searchParams.get('q') || raw;
  return raw;
}

// Google's small previews (the result grid): not the photo itself
export const isGooglePreview = (address) => /^https?:\/\/encrypted-tbn\d*\.gstatic\.com\//i.test(address);

// -> { files: File[], urls: string[], previews: string[] (data: addresses), result }
//    result: the "Find photos on Google" result dragged, if it was one
export function readPhotoDrop(dataTransfer) {
  const files = Array.from(dataTransfer?.files || []);
  if (files.length) return { files, urls: [], previews: [], result: null };
  const urls = [];
  const previews = [];
  const add = (raw) => {
    const value = String(raw || '').trim();
    if (DATA_IMAGE.test(value)) {
      if (!previews.includes(value)) previews.push(value);
      return;
    }
    const address = unwrapGoogle(value);
    if (WEB.test(address) && !urls.includes(address)) urls.push(address);
  };
  let result = null;
  try {
    const parsed = JSON.parse(dataTransfer.getData(PHOTO_TYPE) || 'null');
    if (parsed && WEB.test(parsed.imageUrl || '')) result = parsed;
  } catch { /* another kind of drag */ }
  if (result) return { files, urls: [result.imageUrl], previews, result };

  // A picture dragged from a web page: its address (text/html has the <img> itself). On
  // Google Images, a link to the photo itself (/imgres?imgurl=…) beats the small preview.
  const html = dataTransfer.getData('text/html');
  if (html) {
    try {
      const doc = new DOMParser().parseFromString(html, 'text/html');
      const hrefs = Array.from(doc.querySelectorAll('a[href]'), (a) => {
        const href = a.getAttribute('href') || '';
        return /^\/(imgres|url)\?/.test(href) ? `https://www.google.com${href}` : href;
      });
      hrefs.filter((href) => /^https?:\/\/(www\.)?google\.[a-z.]+\/imgres\?/i.test(href)).forEach(add);
      doc.querySelectorAll('img').forEach((img) => add(img.getAttribute('src')));
      if (!urls.length && !previews.length) hrefs.forEach(add);
    } catch { /* not readable */ }
  }
  if (!urls.length && !previews.length) {
    dataTransfer.getData('text/uri-list').split(/\r?\n/).filter((line) => line && !line.startsWith('#')).forEach(add);
  }
  if (!urls.length && !previews.length) add(dataTransfer.getData('text/plain'));
  return { files, urls, previews, result: null };
}

// A data: picture (dragged from a page that shows it inline) -> a File to upload, with its size;
// null when it can't be read
export async function previewToFile(dataUrl) {
  try {
    const blob = await (await fetch(dataUrl)).blob();
    const size = await new Promise((resolve) => {
      const img = new Image();
      img.onload = () => resolve({ width: img.naturalWidth, height: img.naturalHeight });
      img.onerror = () => resolve({ width: 0, height: 0 });
      img.src = dataUrl;
    });
    const ext = (blob.type.split('/')[1] || 'jpg').replace('jpeg', 'jpg');
    return { file: new File([blob], `photo.${ext}`, { type: blob.type }), ...size };
  } catch {
    return null;
  }
}

// Smaller than this, a dragged picture is a thumbnail, not a product photo
export const MIN_DROPPED_SIZE = 300;

// ---------------------------------------------------------------- the form's drop zones

// True while photos are dragged over the page (a result, a picture from another window,
// files): the main photo and the gallery then show where they can be dropped
let dragging = false;
const listeners = new Set();
let timer = null;
const setDragging = (value) => {
  if (dragging === value) return;
  dragging = value;
  listeners.forEach((fn) => fn(value));
};
// dragover fires every few milliseconds while something is dragged over the page; when it
// stops (dropped, cancelled, or left the window), the zones go back to normal
function onDragOver(e) {
  if (!isPhotoDrag(e.dataTransfer)) return;
  setDragging(true);
  clearTimeout(timer);
  timer = setTimeout(() => setDragging(false), 300);
}
function onDragEnd() {
  clearTimeout(timer);
  setDragging(false);
}

export function usePhotoDragging() {
  const [value, setValue] = useState(dragging);
  useEffect(() => {
    if (listeners.size === 0) {
      window.addEventListener('dragover', onDragOver, true);
      window.addEventListener('drop', onDragEnd, true);
      window.addEventListener('dragend', onDragEnd, true);
    }
    listeners.add(setValue);
    return () => {
      listeners.delete(setValue);
      if (listeners.size === 0) {
        window.removeEventListener('dragover', onDragOver, true);
        window.removeEventListener('drop', onDragEnd, true);
        window.removeEventListener('dragend', onDragEnd, true);
      }
    };
  }, []);
  return value;
}

// A dropped result was copied into the product: "Find photos on Google" marks it as added
const ADDED_EVENT = 'trendjr:photo-added';
export function announcePhotoAdded(imageUrl) {
  window.dispatchEvent(new CustomEvent(ADDED_EVENT, { detail: { imageUrl } }));
}
export function onPhotoAdded(callback) {
  const handler = (e) => callback(e.detail?.imageUrl);
  window.addEventListener(ADDED_EVENT, handler);
  return () => window.removeEventListener(ADDED_EVENT, handler);
}
