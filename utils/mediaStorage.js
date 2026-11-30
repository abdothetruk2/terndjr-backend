// Where uploaded images and videos are stored.
//
// Cloudinary (free plan: 25 credits/month, CDN, images + videos) when it is set up
// in .env, otherwise the local uploads/ folder (served at /uploads/<file>).
//
//   CLOUDINARY_URL=cloudinary://<api_key>:<api_secret>@<cloud_name>
//     (copy it from the Cloudinary dashboard), or the three separate variables
//   CLOUDINARY_CLOUD_NAME / CLOUDINARY_API_KEY / CLOUDINARY_API_SECRET
//   CLOUDINARY_FOLDER  (optional, default "trendjr")
//
// Local files disappear on hosts with a temporary disk (e.g. Render redeploys),
// so Cloudinary is the safer choice in production.
const fs = require("fs/promises");
const path = require("path");
const crypto = require("crypto");

const UPLOAD_DIR = path.join(__dirname, "..", "uploads");

function cloudinaryConfig() {
  const url = process.env.CLOUDINARY_URL;
  if (url) {
    const match = /^cloudinary:\/\/([^:]+):([^@]+)@([^/?#]+)/.exec(url.trim());
    if (match) return { apiKey: match[1], apiSecret: match[2], cloudName: match[3] };
  }
  const { CLOUDINARY_CLOUD_NAME: cloudName, CLOUDINARY_API_KEY: apiKey, CLOUDINARY_API_SECRET: apiSecret } = process.env;
  if (cloudName && apiKey && apiSecret) return { cloudName, apiKey, apiSecret };
  return null;
}

const storageName = () => (cloudinaryConfig() ? "cloudinary" : "local");

async function saveLocal(buffer, ext) {
  await fs.mkdir(UPLOAD_DIR, { recursive: true });
  const name = `${crypto.randomBytes(16).toString("hex")}.${ext}`;
  await fs.writeFile(path.join(UPLOAD_DIR, name), buffer, { flag: "wx" });
  return { path: `uploads/${name}`, storage: "local" };
}

// Signed upload to the Cloudinary REST API (no SDK needed)
async function saveCloudinary(config, buffer, { kind, type }) {
  const folder = (process.env.CLOUDINARY_FOLDER || "trendjr").replace(/[^\w\-/]/g, "") || "trendjr";
  const timestamp = Math.floor(Date.now() / 1000);
  const params = { folder, timestamp };
  const toSign = Object.keys(params).sort().map((key) => `${key}=${params[key]}`).join("&");
  const signature = crypto.createHash("sha1").update(toSign + config.apiSecret).digest("hex");

  const form = new FormData();
  form.append("file", new Blob([buffer], { type }), `upload.${type.split("/")[1] || "bin"}`);
  form.append("api_key", config.apiKey);
  form.append("timestamp", String(timestamp));
  form.append("folder", folder);
  form.append("signature", signature);

  const resource = kind === "video" ? "video" : "image";
  let res;
  try {
    res = await fetch(`https://api.cloudinary.com/v1_1/${encodeURIComponent(config.cloudName)}/${resource}/upload`, {
      method: "POST",
      body: form,
      signal: AbortSignal.timeout(kind === "video" ? 180000 : 60000),
    });
  } catch (err) {
    console.error("Cloudinary upload failed:", err.message);
    throw Object.assign(new Error("The image cloud could not be reached. Try again."), { status: 502, expose: true });
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok || !data.secure_url) {
    console.error("Cloudinary upload rejected:", res.status, data?.error?.message);
    const message = res.status === 401 || res.status === 403
      ? "The image cloud rejected the upload: check CLOUDINARY_URL in the backend .env"
      : `The image cloud rejected the upload${data?.error?.message ? `: ${data.error.message}` : ""}`;
    throw Object.assign(new Error(message), { status: 502, expose: true });
  }
  return { path: data.secure_url, storage: "cloudinary" };
}

// buffer: the file; ext: "jpg" | "mp4" …; kind: "image" | "video"; type: its MIME type
// -> { path, storage }  (path: "uploads/<file>" or a https://res.cloudinary.com/… URL)
async function saveMedia(buffer, { ext, kind, type }) {
  const config = cloudinaryConfig();
  return config ? saveCloudinary(config, buffer, { kind, type }) : saveLocal(buffer, ext);
}

module.exports = { saveMedia, storageName, cloudinaryConfig, UPLOAD_DIR };
