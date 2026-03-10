/**
 * Screenshot Service
 *
 * The core capture engine. Handles:
 * - Full page and viewport screenshots
 * - Mobile device emulation
 * - Dark mode rendering
 * - Custom delays and network idle waiting
 * - Bot detection bypass techniques
 * - Format conversion (PNG, JPEG, WebP)
 * - PDF export
 */

const sharp = require("sharp");
const { acquireBrowser, releaseBrowser } = require("./browserPool");
const { cacheGet, cacheSet } = require("./redisClient");
const { uploadToS3 } = require("./storageService");
const logger = require("../utils/logger");
const { buildCacheKey } = require("../utils/cacheKey");

// ─── Device Presets ───────────────────────────────────────────────────────────

const DEVICES = {
  iPhone14: {
    userAgent:
      "Mozilla/5.0 (iPhone; CPU iPhone OS 16_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/16.0 Mobile/15E148 Safari/604.1",
    viewport: { width: 390, height: 844, deviceScaleFactor: 3, isMobile: true, hasTouch: true },
  },
  iPhone14Pro: {
    userAgent:
      "Mozilla/5.0 (iPhone; CPU iPhone OS 16_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/16.0 Mobile/15E148 Safari/604.1",
    viewport: { width: 393, height: 852, deviceScaleFactor: 3, isMobile: true, hasTouch: true },
  },
  iPadPro: {
    userAgent:
      "Mozilla/5.0 (iPad; CPU OS 16_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/16.0 Mobile/15E148 Safari/604.1",
    viewport: { width: 1024, height: 1366, deviceScaleFactor: 2, isMobile: true, hasTouch: true },
  },
  galaxyS23: {
    userAgent:
      "Mozilla/5.0 (Linux; Android 13; SM-S911B) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/112.0.0.0 Mobile Safari/537.36",
    viewport: { width: 360, height: 780, deviceScaleFactor: 3, isMobile: true, hasTouch: true },
  },
  desktop1080p: {
    userAgent:
      "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36",
    viewport: { width: 1920, height: 1080, deviceScaleFactor: 1, isMobile: false, hasTouch: false },
  },
};

// ─── Main Capture Function ────────────────────────────────────────────────────

/**
 * @param {Object} options
 * @param {string} options.url
 * @param {number} [options.width=1280]
 * @param {number} [options.height=800]
 * @param {boolean} [options.fullPage=false]
 * @param {'png'|'jpeg'|'webp'} [options.format='png']
 * @param {number} [options.quality=90]        jpeg/webp quality 1-100
 * @param {number} [options.delay=0]           extra ms to wait after load
 * @param {string} [options.device]            device preset name
 * @param {boolean} [options.darkMode=false]
 * @param {boolean} [options.pdf=false]        export as PDF instead of image
 * @param {string} [options.selector]          CSS selector to screenshot
 * @param {boolean} [options.cache=true]
 * @param {number} [options.cacheTtl=3600]
 * @param {boolean} [options.returnMetadata=false]
 * @returns {{ buffer, contentType, cached, metadata? }}
 */
async function captureScreenshot(options) {
  const {
    url,
    width = 1280,
    height = 800,
    fullPage = false,
    format = "png",
    quality = 90,
    delay = 0,
    device = null,
    darkMode = false,
    pdf = false,
    selector = null,
    cache = true,
    cacheTtl = parseInt(process.env.CACHE_TTL_SECONDS) || 3600,
    returnMetadata = false,
  } = options;

  // ── Cache Check ─────────────────────────────────────────────────────────────
  const cacheKey = buildCacheKey(options);
  if (cache) {
    const cached = await cacheGet(cacheKey);
    if (cached) {
      logger.info("Cache hit", { url, cacheKey });
      return {
        buffer: Buffer.from(cached.data, "base64"),
        contentType: cached.contentType,
        cached: true,
        url: cached.storageUrl || null,
        metadata: cached.metadata || null,
      };
    }
  }

  // ── Acquire Browser ─────────────────────────────────────────────────────────
  let browserEntry = null;
  let page = null;

  try {
    browserEntry = await acquireBrowser();
    page = await browserEntry.browser.newPage();

    // ── Stealth Hardening ───────────────────────────────────────────────────
    await applyStealthPatches(page);

    // ── Viewport / Device Setup ─────────────────────────────────────────────
    const deviceConfig = device ? DEVICES[device] : null;
    if (deviceConfig) {
      await page.setUserAgent(deviceConfig.userAgent);
      await page.setViewport(deviceConfig.viewport);
    } else {
      await page.setViewport({ width, height, deviceScaleFactor: 1 });
    }

    // ── Dark Mode ───────────────────────────────────────────────────────────
    if (darkMode) {
      await page.emulateMediaFeatures([
        { name: "prefers-color-scheme", value: "dark" },
      ]);
    }

    // ── Block Unnecessary Resources (performance) ───────────────────────────
    await page.setRequestInterception(true);
    page.on("request", (req) => {
      const blocked = ["font", "media"]; // block fonts/video to speed up load
      if (blocked.includes(req.resourceType())) {
        req.abort();
      } else {
        req.continue();
      }
    });

    // ── Navigate ────────────────────────────────────────────────────────────
    logger.info("Navigating to page", { url });
    await page.goto(url, {
      waitUntil: "networkidle2",   // wait until <2 network requests for 500ms
      timeout: 30000,
    });

    // ── Extra Delay ─────────────────────────────────────────────────────────
    if (delay > 0) {
      await sleep(Math.min(delay, 15000)); // cap at 15s
    }

    // ── Auto-scroll for lazy-loaded images ─────────────────────────────────
    if (fullPage) {
      await autoScroll(page);
    }

    // ── Metadata ────────────────────────────────────────────────────────────
    let metadata = null;
    if (returnMetadata) {
      metadata = await extractMetadata(page);
    }

    // ── Capture ─────────────────────────────────────────────────────────────
    let buffer;
    let contentType;

    if (pdf) {
      buffer = await page.pdf({
        format: "A4",
        printBackground: true,
        margin: { top: "1cm", bottom: "1cm", left: "1cm", right: "1cm" },
      });
      contentType = "application/pdf";
    } else {
      const captureOptions = {
        fullPage,
        type: format === "jpg" ? "jpeg" : format,
        ...(format !== "png" && { quality }),
      };

      if (selector) {
        const element = await page.$(selector);
        if (!element) throw new Error(`Selector not found: ${selector}`);
        buffer = await element.screenshot(captureOptions);
      } else {
        buffer = await page.screenshot(captureOptions);
      }

      contentType = `image/${format === "jpg" ? "jpeg" : format}`;

      // Post-process with Sharp (optimize file size)
      buffer = await optimizeImage(buffer, format, quality);
    }

    // ── Upload to S3 ────────────────────────────────────────────────────────
    let storageUrl = null;
    try {
      storageUrl = await uploadToS3(buffer, cacheKey, contentType);
    } catch (err) {
      logger.warn("S3 upload failed — returning buffer directly", { err: err.message });
    }

    // ── Store in Cache ──────────────────────────────────────────────────────
    if (cache) {
      await cacheSet(
        cacheKey,
        {
          data: buffer.toString("base64"),
          contentType,
          storageUrl,
          metadata,
          capturedAt: new Date().toISOString(),
        },
        cacheTtl
      );
    }

    return { buffer, contentType, cached: false, url: storageUrl, metadata };
  } finally {
    // Always clean up page and release browser back to pool
    if (page) {
      try {
        await page.close();
      } catch {}
    }
    if (browserEntry) {
      await releaseBrowser(browserEntry);
    }
  }
}

// ─── Stealth Patches ──────────────────────────────────────────────────────────

async function applyStealthPatches(page) {
  // Override navigator.webdriver
  await page.evaluateOnNewDocument(() => {
    Object.defineProperty(navigator, "webdriver", { get: () => undefined });
    Object.defineProperty(navigator, "plugins", {
      get: () => [1, 2, 3, 4, 5], // fake plugin list
    });
    Object.defineProperty(navigator, "languages", {
      get: () => ["en-US", "en"],
    });
    // Chrome runtime mock
    window.chrome = { runtime: {} };
    // Permissions mock
    const originalQuery = window.navigator.permissions.query;
    window.navigator.permissions.query = (parameters) =>
      parameters.name === "notifications"
        ? Promise.resolve({ state: Notification.permission })
        : originalQuery(parameters);
  });
}

// ─── Auto Scroll ─────────────────────────────────────────────────────────────

async function autoScroll(page) {
  await page.evaluate(async () => {
    await new Promise((resolve) => {
      let totalHeight = 0;
      const distance = 300;
      const timer = setInterval(() => {
        window.scrollBy(0, distance);
        totalHeight += distance;
        if (totalHeight >= document.body.scrollHeight) {
          clearInterval(timer);
          window.scrollTo(0, 0); // scroll back to top for screenshot
          resolve();
        }
      }, 100);
    });
  });
}

// ─── Image Optimization ───────────────────────────────────────────────────────

async function optimizeImage(buffer, format, quality) {
  try {
    let pipeline = sharp(buffer);
    if (format === "jpeg" || format === "jpg") {
      pipeline = pipeline.jpeg({ quality, mozjpeg: true });
    } else if (format === "webp") {
      pipeline = pipeline.webp({ quality });
    } else {
      pipeline = pipeline.png({ compressionLevel: 9, adaptiveFiltering: true });
    }
    return await pipeline.toBuffer();
  } catch {
    return buffer; // fallback to original if sharp fails
  }
}

// ─── Metadata Extraction ──────────────────────────────────────────────────────

async function extractMetadata(page) {
  return await page.evaluate(() => {
    const getMeta = (name) => {
      const el =
        document.querySelector(`meta[name="${name}"]`) ||
        document.querySelector(`meta[property="${name}"]`) ||
        document.querySelector(`meta[property="og:${name}"]`);
      return el ? el.getAttribute("content") : null;
    };

    const favicon =
      document.querySelector('link[rel="icon"]')?.href ||
      document.querySelector('link[rel="shortcut icon"]')?.href ||
      `${location.origin}/favicon.ico`;

    return {
      title: document.title,
      description: getMeta("description"),
      ogTitle: getMeta("og:title"),
      ogDescription: getMeta("og:description"),
      ogImage: getMeta("og:image"),
      favicon,
      canonicalUrl: document.querySelector('link[rel="canonical"]')?.href || location.href,
      language: document.documentElement.lang || null,
    };
  });
}

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

module.exports = { captureScreenshot, DEVICES };
