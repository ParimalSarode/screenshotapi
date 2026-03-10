const express = require("express");
const router = express.Router();
const { getPoolStats } = require("../services/browserPool");
const { getQueueStats } = require("../services/queueService");
const { getClient } = require("../services/redisClient");

router.get("/", async (req, res) => {
  let redisOk = false;
  try {
    await getClient().ping();
    redisOk = true;
  } catch {}

  let poolStats = {};
  let queueStats = {};

  try { poolStats = getPoolStats(); } catch {}
  try { queueStats = await getQueueStats(); } catch {}

  const status = redisOk ? "ok" : "degraded";

  res.status(status === "ok" ? 200 : 503).json({
    status,
    timestamp: new Date().toISOString(),
    uptime: Math.floor(process.uptime()),
    memory: {
      heapUsedMB: Math.round(process.memoryUsage().heapUsed / 1024 / 1024),
      rssMB: Math.round(process.memoryUsage().rss / 1024 / 1024),
    },
    redis: redisOk ? "connected" : "disconnected",
    browserPool: poolStats,
    queue: queueStats,
  });
});

module.exports = router;
