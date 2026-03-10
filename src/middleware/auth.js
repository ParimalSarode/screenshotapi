const { validateApiKey, checkRateLimit, incrementUsage, hasFeature } = require("../services/apiKeyService");
const logger = require("../utils/logger");

/**
 * Validates API key from:
 *  - Header: X-API-Key: your_key
 *  - Query:  ?api_key=your_key
 * 
 * Attaches req.auth = { userId, tier, tierConfig } on success.
 */
async function authenticate(req, res, next) {
  const key =
    req.headers["x-api-key"] ||
    req.query.api_key ||
    req.headers.authorization?.replace("Bearer ", "");

  if (!key) {
    return res.status(401).json({
      error: "Missing API key. Pass it via X-API-Key header or ?api_key= query param.",
    });
  }

  const keyData = await validateApiKey(key);
  if (!keyData) {
    return res.status(403).json({ error: "Invalid or inactive API key." });
  }

  req.auth = keyData;
  next();
}

/**
 * Checks per-minute rate limit for the authenticated user.
 */
async function rateLimit(req, res, next) {
  if (!req.auth) return next();

  const { userId, tier } = req.auth;
  const result = await checkRateLimit(userId, tier);

  res.set({
    "X-RateLimit-Remaining": result.remaining || 0,
    "X-RateLimit-Reset": Math.floor(Date.now() / 1000) + Math.floor((result.resetInMs || 60000) / 1000),
  });

  if (!result.allowed) {
    return res.status(429).json({
      error: result.reason,
      retryAfterMs: result.resetInMs,
    });
  }

  next();
}

/**
 * Feature gate middleware factory.
 * Usage: requireFeature("pdf")
 */
function requireFeature(feature) {
  return (req, res, next) => {
    if (!req.auth) return res.status(401).json({ error: "Not authenticated" });
    if (!hasFeature(req.auth.tierConfig, feature)) {
      return res.status(403).json({
        error: `Feature '${feature}' not available on your ${req.auth.tier} plan. Please upgrade.`,
        upgradeUrl: "https://yoursite.com/pricing",
      });
    }
    next();
  };
}

/**
 * Track monthly usage after a successful request.
 */
async function trackUsage(req, res, next) {
  if (req.auth?.userId) {
    try {
      await incrementUsage(req.auth.userId);
    } catch (err) {
      logger.warn("Failed to track usage", { err: err.message });
    }
  }
  next();
}

module.exports = { authenticate, rateLimit, requireFeature, trackUsage };
