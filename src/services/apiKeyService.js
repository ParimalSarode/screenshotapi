/**
 * API Key Service
 *
 * In production: replace the in-memory store with a PostgreSQL/MySQL table.
 * Schema example:
 *   CREATE TABLE api_keys (
 *     key VARCHAR(64) PRIMARY KEY,
 *     user_id VARCHAR(36),
 *     tier VARCHAR(20),        -- 'free' | 'starter' | 'pro' | 'enterprise'
 *     monthly_limit INT,
 *     current_month_usage INT DEFAULT 0,
 *     usage_reset_at TIMESTAMP,
 *     active BOOLEAN DEFAULT true,
 *     created_at TIMESTAMP DEFAULT NOW()
 *   );
 */

const { cacheGet, cacheSet, incrementRateLimit } = require("./redisClient");
const logger = require("../utils/logger");

// ─── Tier Definitions ─────────────────────────────────────────────────────────

const TIERS = {
  free: {
    name: "Free",
    monthlyLimit: 100,
    rateLimit: { requests: 10, windowMs: 60_000 },     // 10 req/min
    features: ["screenshot", "thumbnail"],
    maxWidth: 1920,
    maxDelay: 2000,
    cache: true,
  },
  starter: {
    name: "Starter",
    monthlyLimit: 2000,
    rateLimit: { requests: 60, windowMs: 60_000 },     // 60 req/min
    features: ["screenshot", "thumbnail", "pdf", "mobile", "fullPage", "metadata"],
    maxWidth: 3840,
    maxDelay: 10000,
    cache: true,
  },
  pro: {
    name: "Pro",
    monthlyLimit: 10000,
    rateLimit: { requests: 300, windowMs: 60_000 },    // 300 req/min
    features: ["screenshot", "thumbnail", "pdf", "mobile", "fullPage", "metadata", "diff", "schedule", "darkMode"],
    maxWidth: 3840,
    maxDelay: 15000,
    cache: true,
  },
  enterprise: {
    name: "Enterprise",
    monthlyLimit: Infinity,
    rateLimit: { requests: 1000, windowMs: 60_000 },
    features: ["*"],
    maxWidth: 3840,
    maxDelay: 30000,
    cache: true,
  },
};

// ─── In-memory key store (replace with DB in production) ─────────────────────

const API_KEY_STORE = {
  [process.env.DEMO_API_KEY_FREE || "free_demo_key_123"]: {
    userId: "user_free_demo",
    tier: "free",
    active: true,
  },
  [process.env.DEMO_API_KEY_STARTER || "starter_demo_key_456"]: {
    userId: "user_starter_demo",
    tier: "starter",
    active: true,
  },
  [process.env.DEMO_API_KEY_PRO || "pro_demo_key_789"]: {
    userId: "user_pro_demo",
    tier: "pro",
    active: true,
  },
};

// ─── Validate Key ─────────────────────────────────────────────────────────────

async function validateApiKey(key) {
  if (!key) return null;

  // Check cache first
  const cacheKey = `apikey:${key}`;
  const cached = await cacheGet(cacheKey);
  if (cached) return cached;

  // Lookup in store (replace with DB query)
  const record = API_KEY_STORE[key];
  if (!record || !record.active) return null;

  const keyData = {
    ...record,
    tierConfig: TIERS[record.tier],
  };

  // Cache for 5 minutes
  await cacheSet(cacheKey, keyData, 300);
  return keyData;
}

// ─── Rate Limit Check ─────────────────────────────────────────────────────────

async function checkRateLimit(userId, tier) {
  const tierConfig = TIERS[tier];
  if (!tierConfig) return { allowed: false, reason: "Unknown tier" };

  const { requests, windowMs } = tierConfig.rateLimit;
  const key = `ratelimit:${userId}:${Math.floor(Date.now() / windowMs)}`;

  const count = await incrementRateLimit(key, windowMs);

  if (count > requests) {
    logger.warn("Rate limit exceeded", { userId, tier, count, limit: requests });
    return {
      allowed: false,
      remaining: 0,
      resetInMs: windowMs - (Date.now() % windowMs),
      reason: `Rate limit exceeded: ${requests} requests per ${windowMs / 1000}s`,
    };
  }

  return {
    allowed: true,
    remaining: requests - count,
    resetInMs: windowMs - (Date.now() % windowMs),
  };
}

// ─── Feature Check ────────────────────────────────────────────────────────────

function hasFeature(tierConfig, feature) {
  if (!tierConfig) return false;
  if (tierConfig.features.includes("*")) return true;
  return tierConfig.features.includes(feature);
}

// ─── Monthly Usage (simplified — use DB in prod) ─────────────────────────────

async function incrementUsage(userId) {
  const now = new Date();
  const monthKey = `usage:${userId}:${now.getFullYear()}-${now.getMonth()}`;
  const count = await incrementRateLimit(monthKey, 31 * 24 * 60 * 60 * 1000);
  return count;
}

module.exports = {
  validateApiKey,
  checkRateLimit,
  hasFeature,
  incrementUsage,
  TIERS,
};
