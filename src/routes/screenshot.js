const express = require("express");
const router = express.Router();

const { authenticate, rateLimit, requireFeature, trackUsage } = require("../middleware/auth");
const { validate, enforceTierConstraints, screenshotSchema } = require("../middleware/validate");
const { captureScreenshot } = require("../services/screenshotService");
const { enqueueScreenshot, getJobStatus } = require("../services/queueService");
const logger = require("../utils/logger");

// Apply auth + rate limit to all routes
router.use(authenticate, rateLimit);

// ─────────────────────────────────────────────────────────────────────────────
// GET /v1/screenshot
// POST /v1/screenshot
//
// Query / Body params:
//   url          string    required  URL to capture
//   width        number    1280      viewport width
//   height       number    800       viewport height
//   fullPage     boolean   false     capture full scrollable page
//   format       string    png       png | jpeg | jpg | webp
//   quality      number    90        jpeg/webp quality 1-100
//   delay        number    0         extra ms to wait after page load
//   device       string             iPhone14 | iPhone14Pro | iPadPro | ...
//   darkMode     boolean   false     render with prefers-color-scheme: dark
//   selector     string             CSS selector to screenshot
//   cache        boolean   true      use cached result if available
//   cacheTtl     number    3600      cache lifetime in seconds
//   returnMetadata boolean false     also return page title/description/favicon
//   async        boolean   false     return job ID immediately (for slow pages)
// ─────────────────────────────────────────────────────────────────────────────

router.get(
  "/",
  validate(screenshotSchema),
  enforceTierConstraints,
  trackUsage,
  async (req, res) => {
    const params = req.validated;

    // Check feature gates
    if (params.device && !req.auth.tierConfig.features.includes("mobile") && !req.auth.tierConfig.features.includes("*")) {
      return res.status(403).json({ error: "Mobile device emulation requires Starter plan or higher." });
    }
    if (params.darkMode && !req.auth.tierConfig.features.includes("darkMode") && !req.auth.tierConfig.features.includes("*")) {
      return res.status(403).json({ error: "Dark mode requires Pro plan or higher." });
    }

    try {
      // Async mode: enqueue and return job ID
      if (params.async) {
        const jobId = await enqueueScreenshot(params);
        return res.status(202).json({
          jobId,
          statusUrl: `${process.env.API_BASE_URL}/v1/screenshot/job/${jobId}`,
          message: "Screenshot job queued. Poll the statusUrl for results.",
        });
      }

      // Sync mode: capture and return
      logger.info("Synchronous screenshot request", { url: params.url, user: req.auth.userId });
      const result = await captureScreenshot(params);

      // Return metadata as JSON if requested
      if (params.returnMetadata) {
        // Send image as base64 in JSON response along with metadata
        return res.json({
          url: result.url,
          cached: result.cached,
          contentType: result.contentType,
          imageBase64: result.buffer.toString("base64"),
          metadata: result.metadata,
        });
      }

      // Return raw image
      res.set({
        "Content-Type": result.contentType,
        "X-Cache": result.cached ? "HIT" : "MISS",
        "X-Storage-Url": result.url || "",
        "Cache-Control": `public, max-age=${params.cacheTtl}`,
      });

      return res.send(result.buffer);
    } catch (err) {
      logger.error("Screenshot failed", { url: params.url, err: err.message });

      if (err.message.includes("net::ERR") || err.message.includes("Navigation timeout")) {
        return res.status(422).json({ error: "Failed to load URL. The page may be unreachable.", detail: err.message });
      }
      if (err.message.includes("pool timeout")) {
        return res.status(503).json({ error: "Server busy. Try again shortly or use async=true." });
      }

      return res.status(500).json({ error: "Screenshot capture failed.", detail: err.message });
    }
  }
);

// Also support POST for richer options
router.post(
  "/",
  validate(screenshotSchema),
  enforceTierConstraints,
  trackUsage,
  (req, res, next) => {
    req.query = {}; // already in req.validated via body
    next();
  },
  router.stack[router.stack.length - 1].handle  // reuse GET handler
);

// ─────────────────────────────────────────────────────────────────────────────
// GET /v1/screenshot/job/:jobId  — poll async job status
// ─────────────────────────────────────────────────────────────────────────────

router.get("/job/:jobId", async (req, res) => {
  try {
    const status = await getJobStatus(req.params.jobId);
    if (!status) return res.status(404).json({ error: "Job not found" });

    if (status.state === "completed") {
      return res.json({ status: "completed", result: status.result });
    }
    if (status.state === "failed") {
      return res.status(500).json({ status: "failed", error: status.failReason });
    }

    return res.json({
      status: status.state,
      progress: status.progress,
      message: `Job is ${status.state}`,
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ─────────────────────────────────────────────────────────────────────────────
// GET /v1/screenshot/pdf — export page as PDF
// ─────────────────────────────────────────────────────────────────────────────

router.get(
  "/pdf",
  requireFeature("pdf"),
  validate(screenshotSchema),
  enforceTierConstraints,
  trackUsage,
  async (req, res) => {
    try {
      const result = await captureScreenshot({ ...req.validated, pdf: true });
      res.set({
        "Content-Type": "application/pdf",
        "Content-Disposition": `inline; filename="screenshot.pdf"`,
        "X-Cache": result.cached ? "HIT" : "MISS",
      });
      return res.send(result.buffer);
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  }
);

// ─────────────────────────────────────────────────────────────────────────────
// GET /v1/screenshot/thumbnail — generate small preview image
// ─────────────────────────────────────────────────────────────────────────────

router.get(
  "/thumbnail",
  validate(screenshotSchema),
  enforceTierConstraints,
  trackUsage,
  async (req, res) => {
    const sharp = require("sharp");
    const thumbWidth = parseInt(req.query.thumbWidth) || 300;
    const thumbHeight = parseInt(req.query.thumbHeight) || 200;

    try {
      const result = await captureScreenshot({ ...req.validated, format: "jpeg" });
      const thumbnail = await sharp(result.buffer)
        .resize(thumbWidth, thumbHeight, { fit: "cover" })
        .jpeg({ quality: 80 })
        .toBuffer();

      res.set({
        "Content-Type": "image/jpeg",
        "X-Cache": result.cached ? "HIT" : "MISS",
        "Cache-Control": "public, max-age=3600",
      });
      return res.send(thumbnail);
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  }
);

module.exports = router;
