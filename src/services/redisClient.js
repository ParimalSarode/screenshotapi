const Redis = require("ioredis");
const logger = require("../utils/logger");

let client = null;
let subscriber = null;

function createClient() {
  const options = {
    maxRetriesPerRequest: 3,
    retryStrategy(times) {
      if (times > 10) return null; // stop retrying after 10 attempts
      return Math.min(times * 200, 2000);
    },
    enableReadyCheck: true,
    lazyConnect: true,
  };

  if (process.env.REDIS_URL) {
    return new Redis(process.env.REDIS_URL, options);
  }

  return new Redis({
    host: process.env.REDIS_HOST || "localhost",
    port: parseInt(process.env.REDIS_PORT) || 6379,
    password: process.env.REDIS_PASSWORD || undefined,
    db: parseInt(process.env.REDIS_DB) || 0,
    ...options,
  });
}

async function connectRedis() {
  client = createClient();
  subscriber = createClient();

  client.on("error", (err) => logger.error("Redis client error", { err: err.message }));
  client.on("reconnecting", () => logger.warn("Redis reconnecting..."));
  client.on("ready", () => logger.info("Redis client ready"));

  await client.connect();
  await subscriber.connect();

  return client;
}

function getClient() {
  if (!client) throw new Error("Redis not initialized. Call connectRedis() first.");
  return client;
}

function getSubscriber() {
  if (!subscriber) throw new Error("Redis subscriber not initialized.");
  return subscriber;
}

// ─── Cache Helpers ────────────────────────────────────────────────────────────

async function cacheGet(key) {
  try {
    const val = await getClient().get(key);
    return val ? JSON.parse(val) : null;
  } catch {
    return null;
  }
}

async function cacheSet(key, value, ttlSeconds = 3600) {
  try {
    await getClient().setex(key, ttlSeconds, JSON.stringify(value));
  } catch (err) {
    logger.warn("Cache set failed", { key, err: err.message });
  }
}

async function cacheDel(key) {
  try {
    await getClient().del(key);
  } catch (err) {
    logger.warn("Cache del failed", { key, err: err.message });
  }
}

async function cacheExists(key) {
  try {
    return (await getClient().exists(key)) === 1;
  } catch {
    return false;
  }
}

// ─── Rate Limit Helpers ───────────────────────────────────────────────────────

async function incrementRateLimit(key, windowMs) {
  const redis = getClient();
  const pipeline = redis.pipeline();
  pipeline.incr(key);
  pipeline.pexpire(key, windowMs);
  const results = await pipeline.exec();
  return results[0][1]; // current count
}

module.exports = {
  connectRedis,
  getClient,
  getSubscriber,
  cacheGet,
  cacheSet,
  cacheDel,
  cacheExists,
  incrementRateLimit,
};
