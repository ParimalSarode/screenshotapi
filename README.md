# 📸 ScreenshotAPI

Production-grade Website Screenshot API built with Node.js, Puppeteer, Redis, and S3.

## Architecture

```
                    ┌─────────────────────────────────────────┐
                    │             Load Balancer               │
                    └────────────────┬────────────────────────┘
                                     │
              ┌──────────────────────▼──────────────────────┐
              │              Express API Server              │
              │  • Auth / Rate Limiting                      │
              │  • Validation                                │
              │  • Sync captures (via browser pool)          │
              │  • Async job enqueue                         │
              └───────┬──────────────────────┬──────────────┘
                      │                      │
         ┌────────────▼────┐      ┌──────────▼──────────────┐
         │   Browser Pool  │      │     Bull Queue (Redis)   │
         │  (2–10 Chromes) │      │  • Async screenshot jobs  │
         └────────────┬────┘      └──────────┬───────────────┘
                      │                      │
                      │           ┌──────────▼───────────────┐
                      │           │   Worker Processes (N)    │
                      │           │  • Own browser pools      │
                      │           │  • Webhook delivery       │
                      │           └──────────┬───────────────┘
                      │                      │
              ┌───────▼──────────────────────▼───────────────┐
              │             S3-Compatible Storage             │
              │        (AWS S3 / DO Spaces / MinIO)          │
              └────────────────────────────────────────────────┘
```

---

## Quick Start

### 1. Install dependencies

```bash
npm install
```

### 2. Configure environment

```bash
cp .env.example .env
# Edit .env with your Redis, S3, and API key settings
```

### 3. Start with Docker (recommended)

```bash
# Production stack (API + Worker + Redis)
docker-compose up -d

# Include MinIO for local S3 in dev
docker-compose --profile dev up -d

# Scale workers for more throughput
docker-compose up -d --scale worker=4
```

### 4. Or run locally

```bash
# Terminal 1 — API server
npm start

# Terminal 2 — Worker process
npm run worker
```

---

## API Reference

### Authentication

Pass your API key in every request:

```
X-API-Key: your_api_key
```
or
```
?api_key=your_api_key
```

---

### `GET /v1/screenshot`

Capture a screenshot of any URL.

| Parameter      | Type    | Default | Description                                      |
|---------------|---------|---------|--------------------------------------------------|
| `url`          | string  | —       | **Required.** Page URL to capture               |
| `width`        | number  | 1280    | Viewport width (px)                             |
| `height`       | number  | 800     | Viewport height (px)                            |
| `fullPage`     | boolean | false   | Capture full scrollable page                    |
| `format`       | string  | png     | `png` \| `jpeg` \| `webp`                       |
| `quality`      | number  | 90      | JPEG/WebP quality 1–100                         |
| `delay`        | number  | 0       | Extra ms to wait after page load                |
| `device`       | string  | —       | `iPhone14` \| `iPhone14Pro` \| `iPadPro` \| `galaxyS23` \| `desktop1080p` |
| `darkMode`     | boolean | false   | Render with `prefers-color-scheme: dark`        |
| `selector`     | string  | —       | CSS selector to screenshot a specific element   |
| `cache`        | boolean | true    | Return cached result if available               |
| `cacheTtl`     | number  | 3600    | Cache lifetime in seconds                       |
| `returnMetadata` | boolean | false | Include page title, description, favicon        |
| `async`        | boolean | false   | Queue job and return job ID immediately         |

**Example — basic screenshot:**
```
GET /v1/screenshot?url=https://github.com&api_key=pro_demo_key_789
```

**Example — mobile dark mode:**
```
GET /v1/screenshot?url=https://vercel.com&device=iPhone14&darkMode=true&format=webp
```

**Example — full page PDF:**
```
GET /v1/screenshot/pdf?url=https://stripe.com/docs&fullPage=true
```

**Example — async for slow pages:**
```
GET /v1/screenshot?url=https://slowsite.com&delay=5000&async=true

→ 202 { jobId: "abc123", statusUrl: "/v1/screenshot/job/abc123" }
```

**Example — with metadata (for link previews):**
```
GET /v1/screenshot?url=https://openai.com&returnMetadata=true

→ {
    url: "https://cdn.../screenshots/abc.png",
    metadata: {
      title: "OpenAI",
      description: "...",
      favicon: "https://openai.com/favicon.ico",
      ...
    }
  }
```

---

### `GET /v1/screenshot/job/:jobId`

Poll async job status.

```json
{ "status": "completed", "result": { "url": "https://cdn.../screenshot.png" } }
```

---

### `GET /v1/screenshot/thumbnail`

Generate a small preview image.

```
GET /v1/screenshot/thumbnail?url=https://github.com&thumbWidth=300&thumbHeight=200
```

---

### `GET /v1/diff`

Compare two URLs visually. Returns a PNG with changed pixels highlighted in red.

```
GET /v1/diff?urlA=https://yoursite.com/v1&urlB=https://yoursite.com/v2
```

Response headers:
- `X-Changed-Percent` — percentage of pixels that changed
- `X-Has-Diff` — true/false

For JSON response, send `Accept: application/json`:
```json
{
  "hasDiff": true,
  "changedPercent": 12.5,
  "changedPixels": 19200,
  "totalPixels": 1024000,
  "boundingBox": { "x": 120, "y": 45, "width": 800, "height": 200 }
}
```

---

### `POST /v1/schedule`

Create a recurring scheduled screenshot.

```json
POST /v1/schedule
{
  "url": "https://yoursite.com",
  "cron": "0 */6 * * *",
  "format": "png",
  "webhookUrl": "https://yourserver.com/hooks/screenshot"
}
```

Cron examples:
- `"0 * * * *"` — every hour
- `"0 */6 * * *"` — every 6 hours
- `"0 9 * * 1"` — every Monday at 9am

---

### `DELETE /v1/schedule/:jobId`

Cancel a scheduled job.

---

### `GET /health`

Returns pool stats, queue counts, and Redis status.

---

## Tiers

| Tier       | Monthly | Rate Limit    | Features                                    | Price  |
|------------|---------|---------------|---------------------------------------------|--------|
| Free       | 100     | 10/min        | Screenshot, Thumbnail                       | Free   |
| Starter    | 2,000   | 60/min        | + PDF, Mobile, Full Page, Metadata          | $9/mo  |
| Pro        | 10,000  | 300/min       | + Visual Diff, Schedule, Dark Mode          | $29/mo |
| Enterprise | ∞       | 1,000/min     | Everything                                  | Custom |

---

## Technical Challenges Solved

### 1. Bot Detection Bypass
- `puppeteer-extra-plugin-stealth` removes all headless browser fingerprints
- `navigator.webdriver` overridden
- Fake plugin list, window.chrome mock, permissions override
- Random realistic user agents per request

### 2. Browser Pool
- Pre-warmed pool of 2–10 Chrome instances
- Browsers recycled after 50 uses to prevent memory leaks
- Idle browsers closed after 30s inactivity
- Wait queue for overflow with 30s timeout

### 3. Memory Management
- `--disable-dev-shm-usage` (crucial in Docker)
- `--js-flags=--max-old-space-size=512` per browser
- Page closed immediately after capture
- Worker process restarts if memory threshold crossed

### 4. Performance
- Redis caching: same URL+params = instant response
- `networkidle2` for efficient page load detection
- Blocking fonts/media resources (not needed for screenshots)
- Sharp for image optimization (mozjpeg, WebP)
- Auto-scroll for lazy image loading

### 5. Scaling
- API and worker processes are independent — scale separately
- Bull queue with Redis enables N worker replicas
- Docker Compose `--scale worker=8` adds more throughput instantly

---

## Monitoring

Bull Board UI: `http://localhost:3001` — view queue stats, job history, retry failed jobs.

Health endpoint: `GET /health` — embed in your uptime monitor.

---

## Production Checklist

- [ ] Set strong `REDIS_PASSWORD`
- [ ] Configure real S3 bucket (not MinIO)
- [ ] Replace in-memory API key store with PostgreSQL
- [ ] Set up SSL termination (nginx/Caddy in front)
- [ ] Configure log aggregation (Datadog, Logtail, etc.)
- [ ] Set up Sentry for error tracking
- [ ] Configure memory limits on workers in Docker
- [ ] Set `shm_size: 2gb` in docker-compose for Chrome
