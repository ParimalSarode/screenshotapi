/**
 * Queue Service
 *
 * Uses Bull (Redis-backed) for:
 * - Async screenshot jobs (large batches, scheduled captures)
 * - Retries with exponential backoff
 * - Job progress tracking
 * - Concurrency control
 */

const Bull = require("bull");
const logger = require("../utils/logger");

let screenshotQueue = null;
let scheduledQueue = null;

const QUEUE_CONFIG = {
  redis: {
    host: process.env.REDIS_HOST || "localhost",
    port: parseInt(process.env.REDIS_PORT) || 6379,
    password: process.env.REDIS_PASSWORD || undefined,
  },
  defaultJobOptions: {
    attempts: parseInt(process.env.QUEUE_MAX_ATTEMPTS) || 3,
    backoff: {
      type: "exponential",
      delay: parseInt(process.env.QUEUE_BACKOFF_DELAY) || 5000,
    },
    removeOnComplete: 100,  // keep last 100 completed jobs
    removeOnFail: 50,
  },
};

async function initQueue() {
  screenshotQueue = new Bull("screenshot", QUEUE_CONFIG);
  scheduledQueue = new Bull("scheduled-screenshots", QUEUE_CONFIG);

  // ── Process screenshot jobs ──────────────────────────────────────────────
  screenshotQueue.process(
    parseInt(process.env.QUEUE_CONCURRENCY) || 5,
    async (job) => {
      const { captureScreenshot } = require("./screenshotService");
      logger.info("Processing screenshot job", { jobId: job.id, url: job.data.url });

      job.progress(10);
      const result = await captureScreenshot(job.data);
      job.progress(100);

      return {
        url: result.url,
        contentType: result.contentType,
        cached: result.cached,
        metadata: result.metadata,
        jobId: job.id,
      };
    }
  );

  // ── Process scheduled jobs ───────────────────────────────────────────────
  scheduledQueue.process(async (job) => {
    const { captureScreenshot } = require("./screenshotService");
    logger.info("Processing scheduled screenshot", { jobId: job.id, url: job.data.url });
    const result = await captureScreenshot({ ...job.data, cache: false });
    return { url: result.url, capturedAt: new Date().toISOString() };
  });

  // ── Event listeners ──────────────────────────────────────────────────────
  screenshotQueue.on("failed", (job, err) => {
    logger.error("Screenshot job failed", {
      jobId: job.id,
      url: job.data.url,
      err: err.message,
      attempts: job.attemptsMade,
    });
  });

  screenshotQueue.on("stalled", (job) => {
    logger.warn("Screenshot job stalled", { jobId: job.id });
  });

  logger.info("Job queues initialized");
}

/**
 * Add a screenshot job to the async queue.
 * Returns job ID immediately — client polls for result.
 */
async function enqueueScreenshot(data, priority = 0) {
  if (!screenshotQueue) throw new Error("Queue not initialized");
  const job = await screenshotQueue.add(data, {
    priority,
    ...QUEUE_CONFIG.defaultJobOptions,
  });
  return job.id;
}

/**
 * Add a repeating scheduled screenshot job.
 */
async function scheduleScreenshot(data, cronExpression) {
  if (!scheduledQueue) throw new Error("Queue not initialized");
  const job = await scheduledQueue.add(data, {
    repeat: { cron: cronExpression },
    ...QUEUE_CONFIG.defaultJobOptions,
  });
  return job.id;
}

/**
 * Remove a scheduled job.
 */
async function removeScheduledJob(jobId) {
  if (!scheduledQueue) throw new Error("Queue not initialized");
  const job = await scheduledQueue.getJob(jobId);
  if (job) await job.remove();
}

/**
 * Get job status + result.
 */
async function getJobStatus(jobId) {
  if (!screenshotQueue) throw new Error("Queue not initialized");
  const job = await screenshotQueue.getJob(jobId);
  if (!job) return null;

  const state = await job.getState();
  const progress = job._progress;
  const result = job.returnvalue;
  const failReason = job.failedReason;

  return { jobId, state, progress, result, failReason };
}

function getQueues() {
  return { screenshotQueue, scheduledQueue };
}

async function getQueueStats() {
  if (!screenshotQueue) return {};
  const [waiting, active, completed, failed, delayed] = await Promise.all([
    screenshotQueue.getWaitingCount(),
    screenshotQueue.getActiveCount(),
    screenshotQueue.getCompletedCount(),
    screenshotQueue.getFailedCount(),
    screenshotQueue.getDelayedCount(),
  ]);
  return { waiting, active, completed, failed, delayed };
}

module.exports = {
  initQueue,
  enqueueScreenshot,
  scheduleScreenshot,
  removeScheduledJob,
  getJobStatus,
  getQueues,
  getQueueStats,
};
