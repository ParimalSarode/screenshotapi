/**
 * Storage Service
 * S3-compatible (AWS S3, DigitalOcean Spaces, Backblaze B2, MinIO)
 */

const AWS = require("aws-sdk");
const { v4: uuidv4 } = require("uuid");
const logger = require("../utils/logger");

let s3 = null;

function getS3() {
  if (s3) return s3;

  s3 = new AWS.S3({
    endpoint: process.env.S3_ENDPOINT,
    region: process.env.S3_REGION || "us-east-1",
    accessKeyId: process.env.S3_ACCESS_KEY,
    secretAccessKey: process.env.S3_SECRET_KEY,
    s3ForcePathStyle: !!process.env.S3_ENDPOINT, // needed for MinIO / DO Spaces
    signatureVersion: "v4",
  });

  return s3;
}

/**
 * Upload buffer to S3.
 * @param {Buffer} buffer
 * @param {string} cacheKey  used as part of the S3 key for deduplication
 * @param {string} contentType
 * @returns {string} public URL
 */
async function uploadToS3(buffer, cacheKey, contentType) {
  const bucket = process.env.S3_BUCKET;
  if (!bucket || !process.env.S3_ACCESS_KEY) {
    throw new Error("S3 not configured");
  }

  const ext = contentType.includes("pdf") ? "pdf"
    : contentType.includes("jpeg") ? "jpg"
    : contentType.includes("webp") ? "webp"
    : "png";

  // Use cacheKey as filename so the same params always overwrite instead of duplicating
  const key = `screenshots/${cacheKey}.${ext}`;

  await getS3()
    .putObject({
      Bucket: bucket,
      Key: key,
      Body: buffer,
      ContentType: contentType,
      CacheControl: "public, max-age=86400",
      ACL: "public-read",
    })
    .promise();

  const baseUrl = process.env.S3_PUBLIC_BASE_URL || `https://${bucket}.s3.amazonaws.com`;
  return `${baseUrl}/${key}`;
}

/**
 * Delete a file from S3.
 */
async function deleteFromS3(key) {
  const bucket = process.env.S3_BUCKET;
  await getS3()
    .deleteObject({ Bucket: bucket, Key: key })
    .promise();
}

/**
 * Generate a pre-signed URL for temporary access.
 */
async function getSignedUrl(key, expiresInSeconds = 3600) {
  return getS3().getSignedUrlPromise("getObject", {
    Bucket: process.env.S3_BUCKET,
    Key: key,
    Expires: expiresInSeconds,
  });
}

module.exports = { uploadToS3, deleteFromS3, getSignedUrl };
