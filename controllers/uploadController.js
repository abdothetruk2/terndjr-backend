const httpError = require("../utils/httpError");
const { saveMedia, storageName, UPLOAD_DIR } = require("../utils/mediaStorage");

const MAX_IMAGE_BYTES = 10 * 1024 * 1024; // Cloudinary free plan: 10 MB per image
const MAX_VIDEO_BYTES = 50 * 1024 * 1024; // Cloudinary free plan: 100 MB per video
const MAX_BYTES = MAX_VIDEO_BYTES; // largest body the upload route accepts

// Allowed Content-Types -> { ext, kind }. SVG is deliberately not allowed
// (it can carry scripts).
const MEDIA_TYPES = {
  "image/jpeg": { ext: "jpg", kind: "image" },
  "image/png": { ext: "png", kind: "image" },
  "image/webp": { ext: "webp", kind: "image" },
  "image/gif": { ext: "gif", kind: "image" },
  "video/mp4": { ext: "mp4", kind: "video" },
  "video/webm": { ext: "webm", kind: "video" },
  "video/quicktime": { ext: "mov", kind: "video" },
};
const IMAGE_TYPES = Object.fromEntries(
  Object.entries(MEDIA_TYPES).filter(([, info]) => info.kind === "image").map(([type, info]) => [type, info.ext])
);

// Detects the real file type from its first bytes
function sniff(buf) {
  if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return "jpg";
  if (buf.length >= 8 && buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return "png";
  if (buf.length >= 6 && /^GIF8[79]a$/.test(buf.subarray(0, 6).toString("latin1"))) return "gif";
  if (buf.length >= 12 && buf.subarray(0, 4).toString("latin1") === "RIFF" && buf.subarray(8, 12).toString("latin1") === "WEBP") return "webp";
  if (buf.length >= 4 && buf.subarray(0, 4).equals(Buffer.from([0x1a, 0x45, 0xdf, 0xa3]))) return "webm";
  // ISO base media (MP4 / MOV): "ftyp" box at byte 4, brand after it
  if (buf.length >= 12 && buf.subarray(4, 8).toString("latin1") === "ftyp") {
    return buf.subarray(8, 12).toString("latin1") === "qt  " ? "mov" : "mp4";
  }
  return null;
}

// POST /api/admin/uploads   (admin)
// The request body is the file itself, sent with its Content-Type: an image
// (JPEG, PNG, WebP, GIF, max 10 MB) or a video (MP4, WebM, MOV, max 50 MB).
//   -> 201 { path, url, size, type, kind, storage }
// Save `path` in a product's `image` / `images` (videos: `images` only) or a category's `image`.
// It is "uploads/<file>" (local disk) or a https://res.cloudinary.com/… URL (Cloudinary).
async function uploadMedia(req, res) {
  const type = String(req.get("content-type") || "").split(";")[0].trim().toLowerCase();
  const info = MEDIA_TYPES[type];
  if (!info) throw httpError(415, "Only JPEG, PNG, WebP or GIF images, or MP4, WebM or MOV videos can be uploaded");

  const body = req.body;
  if (!Buffer.isBuffer(body) || body.length === 0) throw httpError(400, "No file was received");
  if (info.kind === "image" && body.length > MAX_IMAGE_BYTES) throw httpError(413, "Images can be at most 10 MB");

  const real = sniff(body);
  // An MP4 sent as video/quicktime (or the other way round) is fine: both are the same container
  const sameContainer = ["mp4", "mov"].includes(real) && ["mp4", "mov"].includes(info.ext);
  if (real !== info.ext && !sameContainer) {
    throw httpError(415, info.kind === "video"
      ? "The file is not a valid MP4, WebM or MOV video"
      : "The file is not a valid JPEG, PNG, WebP or GIF image");
  }

  const saved = await saveMedia(body, { ext: real, kind: info.kind, type });
  res.status(201).json({
    path: saved.path,
    url: saved.storage === "local" ? `${req.protocol}://${req.get("host")}/${saved.path}` : saved.path,
    size: body.length,
    type,
    kind: info.kind,
    storage: saved.storage,
  });
}

// GET /api/admin/uploads/status -> { storage: "cloudinary" | "local", maxImageBytes, maxVideoBytes }
async function uploadStatus(req, res) {
  res.json({ storage: storageName(), maxImageBytes: MAX_IMAGE_BYTES, maxVideoBytes: MAX_VIDEO_BYTES });
}

module.exports = {
  uploadMedia,
  uploadImage: uploadMedia, // old name
  uploadStatus,
  UPLOAD_DIR,
  MEDIA_TYPES,
  IMAGE_TYPES,
  MAX_BYTES,
  MAX_IMAGE_BYTES,
  MAX_VIDEO_BYTES,
};
