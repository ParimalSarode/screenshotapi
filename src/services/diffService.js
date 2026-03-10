/**
 * Visual Diff Service
 *
 * Compares two screenshots pixel-by-pixel using pixelmatch.
 * Returns:
 *  - diff image highlighting changed regions
 *  - percentage of pixels changed
 *  - bounding box of changes
 */

const { PNG } = require("pngjs");
const pixelmatch = require("pixelmatch");
const sharp = require("sharp");
const { captureScreenshot } = require("./screenshotService");
const logger = require("../utils/logger");

/**
 * Compare two URLs visually.
 * @param {string} urlA
 * @param {string} urlB
 * @param {Object} captureOptions  shared screenshot options
 * @returns {{ diffBuffer, changedPercent, totalPixels, changedPixels, hasDiff }}
 */
async function diffUrls(urlA, urlB, captureOptions = {}) {
  logger.info("Running visual diff", { urlA, urlB });

  const [resultA, resultB] = await Promise.all([
    captureScreenshot({ ...captureOptions, url: urlA, format: "png", cache: true }),
    captureScreenshot({ ...captureOptions, url: urlB, format: "png", cache: true }),
  ]);

  return diffBuffers(resultA.buffer, resultB.buffer);
}

/**
 * Compare two PNG buffers.
 */
async function diffBuffers(bufferA, bufferB) {
  // Decode PNGs
  const imgA = PNG.sync.read(bufferA);
  const imgB = PNG.sync.read(bufferB);

  // Resize to same dimensions if needed
  let pngA = imgA;
  let pngB = imgB;

  if (imgA.width !== imgB.width || imgA.height !== imgB.height) {
    const targetW = Math.max(imgA.width, imgB.width);
    const targetH = Math.max(imgA.height, imgB.height);

    const resizedA = await sharp(bufferA).resize(targetW, targetH, { fit: "contain", background: "#ffffff" }).png().toBuffer();
    const resizedB = await sharp(bufferB).resize(targetW, targetH, { fit: "contain", background: "#ffffff" }).png().toBuffer();

    pngA = PNG.sync.read(resizedA);
    pngB = PNG.sync.read(resizedB);
  }

  const { width, height } = pngA;
  const diff = new PNG({ width, height });

  const changedPixels = pixelmatch(
    pngA.data,
    pngB.data,
    diff.data,
    width,
    height,
    {
      threshold: 0.1,          // sensitivity (0=exact, 1=loose)
      includeAA: false,        // ignore anti-aliasing differences
      diffColor: [255, 0, 0],  // red for changed pixels
      aaColor: [255, 255, 0],  // yellow for AA pixels
    }
  );

  const totalPixels = width * height;
  const changedPercent = ((changedPixels / totalPixels) * 100).toFixed(2);
  const hasDiff = changedPixels > 0;

  const diffBuffer = PNG.sync.write(diff);

  // Find bounding box of changes
  const boundingBox = hasDiff ? findChangeBoundingBox(diff) : null;

  return {
    diffBuffer,
    changedPercent: parseFloat(changedPercent),
    totalPixels,
    changedPixels,
    hasDiff,
    dimensions: { width, height },
    boundingBox,
  };
}

/**
 * Find the bounding box of changed pixels in a diff PNG.
 */
function findChangeBoundingBox(diffPng) {
  const { width, height, data } = diffPng;
  let minX = width, minY = height, maxX = 0, maxY = 0;

  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const idx = (y * width + x) * 4;
      const r = data[idx];
      const g = data[idx + 1];
      const b = data[idx + 2];

      // Check if pixel is the diff color (red)
      if (r > 200 && g < 50 && b < 50) {
        minX = Math.min(minX, x);
        minY = Math.min(minY, y);
        maxX = Math.max(maxX, x);
        maxY = Math.max(maxY, y);
      }
    }
  }

  if (maxX === 0 && maxY === 0) return null;

  return { x: minX, y: minY, width: maxX - minX, height: maxY - minY };
}

module.exports = { diffUrls, diffBuffers };
