const crypto = require("crypto");

/**
 * Build a deterministic cache key from screenshot options.
 * Same params → same key → cache hit.
 */
function buildCacheKey(options) {
  const relevant = {
    url: options.url,
    width: options.width || 1280,
    height: options.height || 800,
    fullPage: options.fullPage || false,
    format: options.format || "png",
    device: options.device || null,
    darkMode: options.darkMode || false,
    selector: options.selector || null,
    pdf: options.pdf || false,
  };

  const str = JSON.stringify(relevant, Object.keys(relevant).sort());
  return crypto.createHash("sha256").update(str).digest("hex").slice(0, 32);
}

module.exports = { buildCacheKey };
