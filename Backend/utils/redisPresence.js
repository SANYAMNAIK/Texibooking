import { createClient } from "redis";

const ACTIVE_DRIVER_SET_KEY = "active:drivers";
const DRIVER_HASH_PREFIX = "active:driver:";

let redisClient = null;
let redisReady = false;
let connecting = null;
let redisDisabledUntil = 0;
let lastConnectFailureLogAt = 0;

const getRedisUrl = () => {
  if (process.env.REDIS_URL) {
    return String(process.env.REDIS_URL).trim();
  }
  const host = process.env.REDIS_HOST || "127.0.0.1";
  const port = process.env.REDIS_PORT || "6379";
  const password = process.env.REDIS_PASSWORD || "";
  const db = process.env.REDIS_DB || "0";

  if (password) {
    return `redis://:${password}@${host}:${port}/${db}`;
  }
  return `redis://${host}:${port}/${db}`;
};
const REDIS_CONNECT_TIMEOUT_MS = Math.max(500, Number(process.env.REDIS_CONNECT_TIMEOUT_MS || 1200));
const REDIS_RETRY_BACKOFF_MS = Math.max(5000, Number(process.env.REDIS_RETRY_BACKOFF_MS || 30000));

export const isRedisReady = () => redisReady && !!redisClient;

export const initRedis = async () => {
  if (Date.now() < redisDisabledUntil) return null;
  if (redisReady && redisClient) return redisClient;
  if (connecting) return connecting;

  connecting = (async () => {
    try {
      const client = createClient({
        url: getRedisUrl(),
        socket: {
          connectTimeout: REDIS_CONNECT_TIMEOUT_MS,
          // Disable endless reconnect loops in local/dev when Redis is not running.
          reconnectStrategy: () => false,
        },
      });
      client.on("error", (err) => {
        redisReady = false;
        console.error("redis error", err?.message || err);
      });
      client.on("end", () => {
        redisReady = false;
      });

      await client.connect();
      redisClient = client;
      redisReady = true;
      return redisClient;
    } catch (err) {
      try {
        if (redisClient?.isOpen) {
          await redisClient.quit();
        }
      } catch {
        // Ignore cleanup failures.
      }
      redisClient = null;
      redisReady = false;
      redisDisabledUntil = Date.now() + REDIS_RETRY_BACKOFF_MS;
      if (Date.now() - lastConnectFailureLogAt > 15000) {
        lastConnectFailureLogAt = Date.now();
        console.error("redis connect failed", err?.message || err);
      }
      return null;
    } finally {
      connecting = null;
    }
  })();

  return connecting;
};

const ensureRedis = async () => {
  if (isRedisReady()) return redisClient;
  return await initRedis();
};

const toDriverHashKey = (vendorId) => `${DRIVER_HASH_PREFIX}${String(vendorId || "").trim()}`;

export const upsertActiveDriver = async (vendorId, payload = {}) => {
  const key = String(vendorId || "").trim();
  if (!key) return false;
  const client = await ensureRedis();
  if (!client) return false;

  const fields = {
    vendorId: key,
    updatedAt: String(Date.now()),
  };

  if (payload.vehicleId !== undefined) fields.vehicleId = String(payload.vehicleId || "");
  if (payload.socketId !== undefined) fields.socketId = String(payload.socketId || "");
  if (payload.status !== undefined) fields.status = String(payload.status || "");
  if (payload.isOnline !== undefined) fields.isOnline = payload.isOnline ? "1" : "0";
  if (Number.isFinite(Number(payload.lat))) fields.lat = String(Number(payload.lat));
  if (Number.isFinite(Number(payload.lon))) fields.lon = String(Number(payload.lon));

  try {
    const hashKey = toDriverHashKey(key);

    await client.sAdd(ACTIVE_DRIVER_SET_KEY, key);

    // Use HMSET for Redis 3.x compatibility (sets multiple fields at once)
    const fieldValuePairs = Object.entries(fields).flat();
    await client.sendCommand(['HMSET', hashKey, ...fieldValuePairs]);

    // Keep presence fresh and self-healing if disconnect cleanup is missed.
    await client.expire(hashKey, 120);
    return true;
  } catch (err) {
    console.error("redis upsertActiveDriver failed", err?.message || err);
    return false;
  }
};

export const removeActiveDriver = async (vendorId) => {
  const key = String(vendorId || "").trim();
  if (!key) return false;
  const client = await ensureRedis();
  if (!client) return false;

  try {
    await client.sRem(ACTIVE_DRIVER_SET_KEY, key);
    await client.del(toDriverHashKey(key));
    return true;
  } catch (err) {
    console.error("redis removeActiveDriver failed", err?.message || err);
    return false;
  }
};

export const listActiveDriverSnapshots = async (limit = 500) => {
  const client = await ensureRedis();
  if (!client) return [];

  try {
    const ids = await client.sMembers(ACTIVE_DRIVER_SET_KEY);
    if (!Array.isArray(ids) || !ids.length) return [];

    const capped = ids.slice(0, Math.max(1, Number(limit) || 500));
    const snapshots = await Promise.all(
      capped.map(async (vendorId) => {
        const row = await client.hGetAll(toDriverHashKey(vendorId));
        if (!row || !Object.keys(row).length) return null;

        const lat = Number(row.lat);
        const lon = Number(row.lon);
        return {
          vendorId: String(vendorId),
          vehicleId: String(row.vehicleId || "").trim() || null,
          socketId: String(row.socketId || "").trim() || null,
          status: String(row.status || "").trim() || "active",
          isOnline: String(row.isOnline || "1") === "1",
          lat: Number.isFinite(lat) ? lat : null,
          lon: Number.isFinite(lon) ? lon : null,
          updatedAt: Number(row.updatedAt || Date.now()),
        };
      })
    );

    return snapshots.filter(Boolean);
  } catch (err) {
    console.error("redis listActiveDriverSnapshots failed", err?.message || err);
    return [];
  }
};
