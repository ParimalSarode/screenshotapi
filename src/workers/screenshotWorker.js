/**
 * Screenshot Worker Process
 *
 * Run this as a separate process (or multiple replicas) to scale
 * screenshot throughput independently of the API server.
 *
 * Usage:
 *   node src/workers/screenshotWorker.js
 *
 * Docker:
 *   docker-compose up --scale worker=4
 */

require("dotenv").config();
const Bull = require("bull");
const { initBrowserPool, destroyBrowserPool } = require("../services/browserPool");
const { captureScreenshot } = require("../services/screenshotService");
const { connectRedis } = require("../services/redisClient");
const logger = require("../utils/logger");
const axios = require("axios");

const CONCURRENCY = parseInt(process.env.QUEUE_CONCURRENCY) || 3;

async function main() {
  logger.info("Starting screenshot worker", { concurrency: CONCURRENCY, pid: process.pid });

  await connectRedis();
  await initBrowserPool();

  const queue = new Bull("screenshot", {
    redis: {
      host: process.env.REDIS_HOST || "localhost",
      port: parseInt(process.env.REDIS_PORT) || 6379,
      password: process.env.REDIS_PASSWORD || undefined,
    },
  });

  queue.process(CONCURRENCY, async (job) => {
    logger.info("Worker processing job", { jobId: job.id, url: job.data.url });
    job.progress(10);

    const result = await captureScreenshot(job.data);
    job.progress(90);

    // Fire webhook if configured
    if (job.data.webhookUrl) {
      try {
        await axios.post(job.data.webhookUrl, {
          jobId: job.id,
          url: job.data.url,
          screenshotUrl: result.url,
          contentType: result.contentType,
          cached: result.cached,
          metadata: result.metadata,
          completedAt: new Date().toISOString(),
        }, { timeout: 10000 });
        logger.info("Webhook delivered", { jobId: job.id, webhookUrl: job.data.webhookUrl });
      } catch (err) {
        logger.warn("Webhook delivery failed", { jobId: job.id, err: err.message });
        // Don't fail the job just because webhook failed
      }
    }

    job.progress(100);
    return {
      url: result.url,
      contentType: result.contentType,
      cached: result.cached,
      metadata: result.metadata,
    };
  });

  queue.on("completed", (job, result) => {
    logger.info("Job completed", { jobId: job.id, storageUrl: result.url });
  });

  queue.on("failed", (job, err) => {
    logger.error("Job failed", { jobId: job.id, err: err.message, attempts: job.attemptsMade });
  });

  queue.on("stalled", (job) => {
    logger.warn("Job stalled — will retry", { jobId: job.id });
  });

  logger.info(`Worker ready. Listening for jobs...`);
}

process.on("SIGTERM", async () => {
  logger.info("Worker SIGTERM — shutting down");
  await destroyBrowserPool();
  process.exit(0);
});

process.on("unhandledRejection", (reason) => {
  logger.error("Unhandled rejection in worker", { reason });
});

main().catch((err) => {
  logger.error("Worker failed to start", { err: err.message });
  process.exit(1);
});
