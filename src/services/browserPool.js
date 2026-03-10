/**
 * Browser Pool Service
 *
 * Solves two major production problems:
 *  1. Performance — launching Chrome per request is slow (~1-3s overhead).
 *     Pool keeps browsers alive and recycles pages.
 *  2. Memory — unconstrained Chrome processes eat RAM.
 *     Pool enforces a max cap and recycles browsers after N uses.
 */

const puppeteer = require("puppeteer-extra");
const StealthPlugin = require("puppeteer-extra-plugin-stealth");
const AnonymizeUA = require("puppeteer-extra-plugin-anonymize-ua");
const logger = require("../utils/logger");

// Apply stealth — hides headless signals (navigator.webdriver, plugins, etc.)
puppeteer.use(StealthPlugin());
puppeteer.use(AnonymizeUA({ makeWindows: true }));

const POOL_MIN = parseInt(process.env.BROWSER_POOL_MIN) || 2;
const POOL_MAX = parseInt(process.env.BROWSER_POOL_MAX) || 10;
const IDLE_TIMEOUT = parseInt(process.env.BROWSER_IDLE_TIMEOUT) || 30000;
const MAX_USES_PER_BROWSER = 50; // recycle browser after N page loads to avoid memory leaks

// Pool state
const pool = {
  available: [],  // { browser, useCount, lastUsed }
  inUse: new Set(),
  waitQueue: [],  // resolve callbacks for callers waiting for a browser
};

let idleCleanupInterval = null;

// ─── Launch ───────────────────────────────────────────────────────────────────

async function launchBrowser() {
  const browser = await puppeteer.launch({
    headless: "new",
    args: [
      "--no-sandbox",
      "--disable-setuid-sandbox",
      "--disable-dev-shm-usage",       // use /tmp instead of /dev/shm (crucial in Docker)
      "--disable-accelerated-2d-canvas",
      "--disable-gpu",
      "--no-first-run",
      "--no-zygote",
      "--disable-infobars",
      "--window-position=0,0",
      "--ignore-certificate-errors",
      "--ignore-certificate-errors-spki-list",
      // Anti-bot: hide automation indicators
      "--disable-blink-features=AutomationControlled",
      "--disable-features=IsolateOrigins,site-per-process",
      // Memory management
      "--js-flags=--max-old-space-size=512",
      "--memory-pressure-off",
    ],
    ignoreDefaultArgs: ["--enable-automation"],
    ignoreHTTPSErrors: true,
  });

  browser.on("disconnected", () => {
    // Remove from pool if it disconnects unexpectedly
    pool.available = pool.available.filter((b) => b.browser !== browser);
    pool.inUse.delete(browser);
    logger.warn("Browser disconnected unexpectedly — removed from pool");
  });

  return browser;
}

// ─── Pool Management ──────────────────────────────────────────────────────────

async function initBrowserPool() {
  logger.info(`Initializing browser pool (min=${POOL_MIN}, max=${POOL_MAX})`);
  for (let i = 0; i < POOL_MIN; i++) {
    try {
      const browser = await launchBrowser();
      pool.available.push({ browser, useCount: 0, lastUsed: Date.now() });
      logger.info(`Browser ${i + 1}/${POOL_MIN} launched`);
    } catch (err) {
      logger.error(`Failed to launch browser ${i + 1}`, { err: err.message });
    }
  }

  // Periodically close idle browsers above POOL_MIN
  idleCleanupInterval = setInterval(cleanupIdleBrowsers, IDLE_TIMEOUT);

  logger.info(`Browser pool ready (${pool.available.length} browsers)`);
}

async function cleanupIdleBrowsers() {
  const now = Date.now();
  const toClose = [];

  while (
    pool.available.length > POOL_MIN &&
    pool.available[0] &&
    now - pool.available[0].lastUsed > IDLE_TIMEOUT
  ) {
    toClose.push(pool.available.shift());
  }

  for (const entry of toClose) {
    try {
      await entry.browser.close();
      logger.info("Closed idle browser");
    } catch (err) {
      logger.warn("Error closing idle browser", { err: err.message });
    }
  }
}

/**
 * Acquire a browser from the pool.
 * If pool is at max capacity, callers wait in a queue.
 */
async function acquireBrowser() {
  // Try to get one from available
  if (pool.available.length > 0) {
    const entry = pool.available.shift();
    pool.inUse.add(entry.browser);
    entry.lastUsed = Date.now();
    return entry;
  }

  const totalInUse = pool.inUse.size;

  // Launch a new browser if under cap
  if (totalInUse < POOL_MAX) {
    const browser = await launchBrowser();
    const entry = { browser, useCount: 0, lastUsed: Date.now() };
    pool.inUse.add(browser);
    return entry;
  }

  // Wait in queue
  logger.warn("Browser pool exhausted — request queued");
  return new Promise((resolve, reject) => {
    const timeout = setTimeout(() => {
      reject(new Error("Browser pool timeout — all browsers busy"));
    }, 30000);

    pool.waitQueue.push((entry) => {
      clearTimeout(timeout);
      resolve(entry);
    });
  });
}

/**
 * Return a browser to the pool (or close it if overused).
 */
async function releaseBrowser(entry) {
  pool.inUse.delete(entry.browser);
  entry.useCount++;
  entry.lastUsed = Date.now();

  // Recycle browser if it's been used too many times
  if (entry.useCount >= MAX_USES_PER_BROWSER) {
    logger.info(`Recycling browser after ${entry.useCount} uses`);
    try {
      await entry.browser.close();
    } catch {}
    // Launch replacement
    try {
      const fresh = await launchBrowser();
      entry = { browser: fresh, useCount: 0, lastUsed: Date.now() };
    } catch (err) {
      logger.error("Failed to launch replacement browser", { err: err.message });
      return;
    }
  }

  // Serve waiting caller if any
  if (pool.waitQueue.length > 0) {
    const next = pool.waitQueue.shift();
    pool.inUse.add(entry.browser);
    next(entry);
  } else {
    pool.available.push(entry);
  }
}

async function destroyBrowserPool() {
  clearInterval(idleCleanupInterval);
  const all = [...pool.available];
  pool.available = [];
  for (const entry of all) {
    try {
      await entry.browser.close();
    } catch {}
  }
  logger.info("Browser pool destroyed");
}

function getPoolStats() {
  return {
    available: pool.available.length,
    inUse: pool.inUse.size,
    waiting: pool.waitQueue.length,
    total: pool.available.length + pool.inUse.size,
  };
}

module.exports = {
  initBrowserPool,
  destroyBrowserPool,
  acquireBrowser,
  releaseBrowser,
  getPoolStats,
};
