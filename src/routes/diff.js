const express = require("express");
const router = express.Router();

const { authenticate, rateLimit, requireFeature, trackUsage } = require("../middleware/auth");
const { validate, diffSchema } = require("../middleware/validate");
const { diffUrls } = require("../services/diffService");
const logger = require("../utils/logger");

router.use(authenticate, rateLimit, requireFeature("diff"));

// ─────────────────────────────────────────────────────────────────────────────
// GET /v1/diff
//
// Compare two URLs visually. Returns a diff PNG image with changed
// pixels highlighted in red, plus a JSON summary of changes.
//
// Query params:
//   urlA     string  required  First URL
//   urlB     string  required  Second URL
//   width    number  1280
//   height   number  800
//   fullPage boolean false
// ─────────────────────────────────────────────────────────────────────────────

router.get("/", validate(diffSchema), trackUsage, async (req, res) => {
  const { urlA, urlB, ...captureOptions } = req.validated;

  try {
    logger.info("Visual diff request", { urlA, urlB });
    const result = await diffUrls(urlA, urlB, captureOptions);

    const accept = req.headers.accept || "";

    // Return JSON summary if client wants JSON
    if (accept.includes("application/json")) {
      return res.json({
        hasDiff: result.hasDiff,
        changedPercent: result.changedPercent,
        changedPixels: result.changedPixels,
        totalPixels: result.totalPixels,
        dimensions: result.dimensions,
        boundingBox: result.boundingBox,
        diffImageBase64: result.diffBuffer.toString("base64"),
      });
    }

    // Return diff image directly
    res.set({
      "Content-Type": "image/png",
      "X-Changed-Percent": result.changedPercent,
      "X-Changed-Pixels": result.changedPixels,
      "X-Has-Diff": result.hasDiff.toString(),
    });

    return res.send(result.diffBuffer);
  } catch (err) {
    logger.error("Diff failed", { urlA, urlB, err: err.message });
    res.status(500).json({ error: err.message });
  }
});

module.exports = router;
