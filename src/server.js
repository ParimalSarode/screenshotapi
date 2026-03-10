require("dotenv").config();
const express = require("express");
const helmet = require("helmet");
const cors = require("cors");
const compression = require("compression");
const logger = require("./utils/logger");
const { initBrowserPool } = require("./services/browserPool");
const { initQueue } = require("./services/queueService");
const { connectRedis } = require("./services/redisClient");

// Routes
const screenshotRoutes = require("./routes/screenshot");
const scheduleRoutes = require("./routes/schedule");
const diffRoutes = require("./routes/diff");
const healthRoutes = require("./routes/health");

const app = express();

// ─── Security & Middleware ────────────────────────────────────────────────────
app.use(helmet());
app.use(cors());
app.use(compression());
app.use(express.json({ limit: "1mb" }));
app.use(express.urlencoded({ extended: true }));

// ─── Request Logger ───────────────────────────────────────────────────────────
app.use((req, res, next) => {
  logger.info(`${req.method} ${req.path}`, {
    ip: req.ip,
    ua: req.get("user-agent"),
  });
  next();
});

// ─── Routes ───────────────────────────────────────────────────────────────────
app.use("/health", healthRoutes);
app.use("/v1/screenshot", screenshotRoutes);
app.use("/v1/schedule", scheduleRoutes);
app.use("/v1/diff", diffRoutes);

// ─── 404 Handler ─────────────────────────────────────────────────────────────
app.use((req, res) => {
  res.status(404).json({ error: "Not found", path: req.path });
});

// ─── Global Error Handler ─────────────────────────────────────────────────────
app.use((err, req, res, next) => {
  logger.error("Unhandled error", { err: err.message, stack: err.stack });
  res.status(err.status || 500).json({
    error: err.message || "Internal server error",
    requestId: req.id,
  });
});

// ─── Bootstrap ───────────────────────────────────────────────────────────────
async function start() {
  try {
    logger.info("Connecting to Redis...");
    await connectRedis();

    logger.info("Initializing browser pool...");
    await initBrowserPool();

    logger.info("Initializing job queue...");
    await initQueue();

    const PORT = process.env.PORT || 3000;
    app.listen(PORT, () => {
      logger.info(`🚀 ScreenshotAPI running on port ${PORT}`);
      logger.info(`Environment: ${process.env.NODE_ENV}`);
    });
  } catch (err) {
    logger.error("Failed to start server", { err: err.message });
    process.exit(1);
  }
}

// ─── Graceful Shutdown ────────────────────────────────────────────────────────
process.on("SIGTERM", async () => {
  logger.info("SIGTERM received — shutting down gracefully");
  const { destroyBrowserPool } = require("./services/browserPool");
  await destroyBrowserPool();
  process.exit(0);
});

process.on("unhandledRejection", (reason) => {
  logger.error("Unhandled promise rejection", { reason });
});

start();

module.exports = app;
