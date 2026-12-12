// Response cache for the public GET API (products, categories, settings).
//
// Uses Redis when REDIS_URL is set (e.g. redis://127.0.0.1:6379), otherwise a small
// in-memory cache, so the store works the same without Redis.
//
// Invalidation: every cached key includes a "generation" number. Any successful
// change (POST/PUT/PATCH/DELETE under /api) bumps the generation, so all old entries
// are skipped at once and expire by themselves (TTL). Nothing is ever served stale
// after an admin edit or an order.
//
//   CACHE_TTL      seconds an entry lives (default 300)
//   CACHE_DISABLED "true" turns caching off
const crypto = require("crypto");

const TTL = Math.max(5, Number(process.env.CACHE_TTL) || 300);
const PREFIX = "trendjr:cache:e:"; // entries (kept apart from the generation counter)
const GEN_KEY = "trendjr:cache:generation";
const MEMORY_MAX = 500;

let redis = null; // connected client, or null
let redisError = null;
let memoryGeneration = 1;
const memory = new Map(); // key -> { value, expires }
const stats = { hits: 0, misses: 0, sets: 0, bumps: 0 };

async function connect() {
  if (!process.env.REDIS_URL || process.env.CACHE_DISABLED === "true") return;
  try {
    const { createClient } = require("redis");
    const client = createClient({
      url: process.env.REDIS_URL,
      socket: { connectTimeout: 3000, reconnectStrategy: (tries) => Math.min(tries * 500, 10000) },
    });
    client.on("error", (err) => {
      if (redisError !== err.message) console.error("Redis:", err.message);
      redisError = err.message;
    });
    client.on("ready", () => { redisError = null; });
    await client.connect();
    redis = client;
    console.log("Redis cache connected");
  } catch (err) {
    redisError = err.message;
    redis = null;
    console.error("Redis is not available, using the in-memory cache:", err.message);
  }
}

const redisReady = () => Boolean(redis?.isReady);

async function generation() {
  if (redisReady()) {
    try {
      return Number(await redis.get(GEN_KEY)) || 0;
    } catch { /* fall through to memory */ }
  }
  return memoryGeneration;
}

async function get(key) {
  if (redisReady()) {
    try {
      const raw = await redis.get(PREFIX + key);
      return raw === null ? undefined : JSON.parse(raw);
    } catch { return undefined; }
  }
  const entry = memory.get(key);
  if (!entry) return undefined;
  if (entry.expires < Date.now()) {
    memory.delete(key);
    return undefined;
  }
  return entry.value;
}

async function set(key, value, ttl = TTL) {
  stats.sets += 1;
  if (redisReady()) {
    try {
      await redis.set(PREFIX + key, JSON.stringify(value), { EX: ttl });
      return;
    } catch { /* fall back to memory */ }
  }
  if (memory.size >= MEMORY_MAX) memory.delete(memory.keys().next().value); // drop the oldest
  memory.set(key, { value, expires: Date.now() + ttl * 1000 });
}

// Everything cached so far becomes outdated
async function bump() {
  stats.bumps += 1;
  memoryGeneration += 1;
  memory.clear();
  if (redisReady()) {
    try { await redis.incr(GEN_KEY); } catch { /* memory already cleared */ }
  }
}

async function clear() {
  await bump();
  if (redisReady()) {
    try {
      for await (const keys of redis.scanIterator({ MATCH: `${PREFIX}*`, COUNT: 500 })) {
        const list = Array.isArray(keys) ? keys : [keys];
        if (list.length) await redis.del(list);
      }
    } catch (err) {
      console.error("Redis clear failed:", err.message);
    }
  }
}

async function info() {
  let keys = memory.size;
  if (redisReady()) {
    try {
      keys = 0;
      for await (const batch of redis.scanIterator({ MATCH: `${PREFIX}*`, COUNT: 500 })) {
        keys += Array.isArray(batch) ? batch.length : 1;
      }
    } catch { /* keep memory count */ }
  }
  return {
    backend: redisReady() ? "redis" : "memory",
    redisConfigured: Boolean(process.env.REDIS_URL),
    redisError: process.env.REDIS_URL ? redisError : null,
    enabled: process.env.CACHE_DISABLED !== "true",
    ttl: TTL,
    generation: await generation(),
    keys,
    ...stats,
  };
}

// Express middleware: caches the JSON answer of a public GET request.
// publicRoute: the routes answer the same with or without a login token (products,
// categories, settings); otherwise requests with a token are never cached.
function cacheResponse({ ttl = TTL, publicRoute = false } = {}) {
  return async (req, res, next) => {
    if (process.env.CACHE_DISABLED === "true" || req.method !== "GET") return next();
    if (!publicRoute && req.get("authorization")) return next();
    const gen = await generation();
    const raw = `${req.lang || "en"}|${req.originalUrl}`;
    const key = `g${gen}:${crypto.createHash("sha1").update(raw).digest("hex")}`;
    const hit = await get(key);
    if (hit) {
      stats.hits += 1;
      if (hit.total !== undefined) res.set("X-Total-Count", hit.total);
      res.set("X-Cache", "HIT");
      return res.status(200).json(hit.body);
    }
    stats.misses += 1;
    res.set("X-Cache", "MISS");
    const json = res.json.bind(res);
    res.json = (body) => {
      if (res.statusCode === 200) {
        set(key, { body, total: res.get("X-Total-Count") }, ttl).catch(() => {});
      }
      return json(body);
    };
    next();
  };
}

// Express middleware: after any successful change under /api, outdated entries are dropped
const READ_ONLY_POSTS = /^\/api\/admin\/(translate|import\/parse|uploads|cache|products\/from-url|google-search)/;
function invalidateOnWrite(req, res, next) {
  if (req.method === "GET" || req.method === "HEAD" || req.method === "OPTIONS") return next();
  if (READ_ONLY_POSTS.test(req.originalUrl)) return next();
  res.on("finish", () => {
    if (res.statusCode < 400) bump().catch(() => {});
  });
  next();
}

module.exports = { connect, get, set, bump, clear, info, generation, cacheResponse, invalidateOnWrite };
