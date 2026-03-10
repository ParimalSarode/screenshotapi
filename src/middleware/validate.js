const Joi = require("joi");

const ALLOWED_FORMATS = ["png", "jpeg", "jpg", "webp"];
const ALLOWED_DEVICES = ["iPhone14", "iPhone14Pro", "iPadPro", "galaxyS23", "desktop1080p"];

// ─── Screenshot Schema ────────────────────────────────────────────────────────

const screenshotSchema = Joi.object({
  url: Joi.string().uri({ scheme: ["http", "https"] }).required()
    .messages({ "string.uri": "url must be a valid http/https URL" }),

  width: Joi.number().integer().min(320).max(3840).default(1280),
  height: Joi.number().integer().min(240).max(2160).default(800),

  fullPage: Joi.boolean().default(false),
  format: Joi.string().valid(...ALLOWED_FORMATS).default("png"),
  quality: Joi.number().integer().min(1).max(100).default(90),

  delay: Joi.number().integer().min(0).max(30000).default(0),

  device: Joi.string().valid(...ALLOWED_DEVICES).optional(),
  darkMode: Joi.boolean().default(false),

  selector: Joi.string().max(500).optional(),

  cache: Joi.boolean().default(true),
  cacheTtl: Joi.number().integer().min(0).max(86400).default(3600),

  returnMetadata: Joi.boolean().default(false),

  // Async mode
  async: Joi.boolean().default(false),

  // Internal
  api_key: Joi.string().optional(), // allowed in query string
});

// ─── Diff Schema ──────────────────────────────────────────────────────────────

const diffSchema = Joi.object({
  urlA: Joi.string().uri({ scheme: ["http", "https"] }).required(),
  urlB: Joi.string().uri({ scheme: ["http", "https"] }).required(),
  width: Joi.number().integer().min(320).max(3840).default(1280),
  height: Joi.number().integer().min(240).max(2160).default(800),
  fullPage: Joi.boolean().default(false),
  api_key: Joi.string().optional(),
});

// ─── Schedule Schema ──────────────────────────────────────────────────────────

const scheduleSchema = Joi.object({
  url: Joi.string().uri({ scheme: ["http", "https"] }).required(),
  cron: Joi.string().required()
    .pattern(/^[\d\s\*\/\-\,]+$/)
    .messages({ "string.pattern.base": "cron must be a valid cron expression (e.g. '0 */6 * * *')" }),
  width: Joi.number().integer().min(320).max(3840).default(1280),
  height: Joi.number().integer().min(240).max(2160).default(800),
  fullPage: Joi.boolean().default(false),
  format: Joi.string().valid(...ALLOWED_FORMATS).default("png"),
  webhookUrl: Joi.string().uri().optional(),
  api_key: Joi.string().optional(),
});

// ─── Validator Factory ────────────────────────────────────────────────────────

function validate(schema) {
  return (req, res, next) => {
    // Merge query params + body for flexibility
    const input = { ...req.query, ...req.body };

    const { error, value } = schema.validate(input, {
      abortEarly: false,
      stripUnknown: true,
      convert: true,
    });

    if (error) {
      return res.status(400).json({
        error: "Validation failed",
        details: error.details.map((d) => ({
          field: d.path.join("."),
          message: d.message,
        })),
      });
    }

    req.validated = value;
    next();
  };
}

// ─── Tier-based constraint enforcement ───────────────────────────────────────

function enforceTierConstraints(req, res, next) {
  if (!req.auth || !req.validated) return next();

  const { tierConfig } = req.auth;
  const params = req.validated;

  // Clamp width to tier maximum
  if (params.width && params.width > tierConfig.maxWidth) {
    params.width = tierConfig.maxWidth;
  }

  // Clamp delay to tier maximum
  if (params.delay && params.delay > tierConfig.maxDelay) {
    params.delay = tierConfig.maxDelay;
  }

  req.validated = params;
  next();
}

module.exports = {
  validate,
  enforceTierConstraints,
  screenshotSchema,
  diffSchema,
  scheduleSchema,
};
