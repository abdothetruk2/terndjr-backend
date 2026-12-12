import React from 'react';
import { Play } from 'lucide-react';

// Still preview of a video with a play badge (thumbnails, admin gallery tiles).
// poster: an optional still image; otherwise the video's first frame is shown.
export default function VideoThumb({ src, poster = '', className = '', small = false }) {
  return (
    <div className={`relative overflow-hidden bg-slate-900 ${className}`}>
      {poster ? (
        <img src={poster} alt="" loading="lazy" className="absolute inset-0 h-full w-full object-contain" />
      ) : (
        <video
          src={`${src}#t=0.1`}
          preload="metadata"
          muted
          playsInline
          tabIndex={-1}
          aria-hidden="true"
          className="pointer-events-none absolute inset-0 h-full w-full object-contain"
        />
      )}
      <span className="absolute inset-0 grid place-items-center" aria-hidden="true">
        <span className={`grid place-items-center rounded-full bg-black/60 text-white shadow ${small ? 'h-6 w-6' : 'h-9 w-9'}`}>
          <Play className={small ? 'h-3 w-3' : 'h-4 w-4'} fill="currentColor" />
        </span>
      </span>
    </div>
  );
}
