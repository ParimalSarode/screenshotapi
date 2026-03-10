const express = require("express");
const router = express.Router();

const { authenticate, rateLimit, requireFeature, trackUsage } = require("../middleware/auth");
const { validate, scheduleSchema } = require("../middleware/validate");
const { scheduleScreenshot, removeScheduledJob } = require("../services/queueService");
const { cacheGet, cacheSet, cacheDel } = require("../services/redisClient");
const logger = require("../utils/logger");

router.use(authenticate, rateLimit, requireFeature("schedule"));

// ─────────────────────────────────────────────────────────────────────────────
// POST /v1/schedule
//
// Create a recurring scheduled screenshot.
//
// Body:
//   url         string  required  URL to capture
//   cron        string  required  Cron expression e.g. "0 */6 * * *" (every 6h)
//   width       number  1280
//   height      number  800
//   format      string  png
//   fullPage    boolean false
//   webhookUrl  string  optional  POST results to this URL after each capture
// ─────────────────────────────────────────────────────────────────────────────

router.post("/", validate(scheduleSchema), trackUsage, async (req, res) => {
  const { cron, webhookUrl, ...captureOptions } = req.validated;
  const { userId } = req.auth;

  try {
    const jobId = await scheduleScreenshot(
      { ...captureOptions, webhookUrl, userId },
      cron
    );

    // Store schedule metadata for this user
    const scheduleKey = `schedule:${userId}:${jobId}`;
    await cacheSet(
      scheduleKey,
      {
        jobId,
        url: captureOptions.url,
        cron,
        webhookUrl,
        createdAt: new Date().toISOString(),
        userId,
      },
      90 * 24 * 60 * 60 // 90 days
    );

    logger.info("Schedule created", { jobId, url: captureOptions.url, cron, userId });

    res.status(201).json({
      jobId,
      message: "Scheduled screenshot created",
      cron,
      url: captureOptions.url,
      cancelUrl: `${process.env.API_BASE_URL}/v1/schedule/${jobId}`,
    });
  } catch (err) {
    logger.error("Failed to create schedule", { err: err.message });
    res.status(500).json({ error: err.message });
  }
});

// ─────────────────────────────────────────────────────────────────────────────
// GET /v1/schedule — list user's active schedules
// ─────────────────────────────────────────────────────────────────────────────

router.get("/", async (req, res) => {
  // In production: query DB for this user's schedules
  // For now: this is a placeholder since we'd need to scan Redis keys
  res.json({
    message: "List schedules — implement with a DB in production for efficiency",
    hint: "Store schedule records in PostgreSQL and query by user_id",
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// DELETE /v1/schedule/:jobId — cancel a schedule
// ─────────────────────────────────────────────────────────────────────────────

router.delete("/:jobId", async (req, res) => {
  const { jobId } = req.params;
  const { userId } = req.auth;

  try {
    await removeScheduledJob(jobId);
    await cacheDel(`schedule:${userId}:${jobId}`);

    logger.info("Schedule cancelled", { jobId, userId });
    res.json({ message: "Schedule cancelled", jobId });
  } catch (err) {
    logger.error("Failed to cancel schedule", { jobId, err: err.message });
    res.status(500).json({ error: err.message });
  }
});

module.exports = router;
