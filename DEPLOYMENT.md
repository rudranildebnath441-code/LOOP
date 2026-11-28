# LOOP Deployment & Operations Guide

**LOOP** ("Create once. Stay everywhere.") is built with React 19, Vite, Express 4, TypeScript, FFmpeg/FFprobe, `@google/genai`, and embedded SQLite (`node:sqlite` in WAL mode).

---

## 1. Environment Variables

All credentials are strictly server-side (`process.env`). Never expose API keys via `VITE_*` client environment variables.

### Required for Core App & AI
- `PORT` — HTTP listen port (default `3000`).
- `APP_URL` — Public origin URL (used for OAuth callbacks, signed links, and CORS/redirect targets).
- `SESSION_SECRET` — HMAC secret for signing session tokens and `/api/media/stream/:token` URLs. Generate with `openssl rand -hex 32`. If unset in local dev, an ephemeral in-memory key is used (sessions invalidate on restart).
- `GEMINI_API_KEY` — Enables Gemini moment detection, Creator DNA calibration, B-roll suggestions, AI Creative Variations, and AI Content Coach hypotheses. Without it, deterministic fallbacks run cleanly without fabricating stats.

### Optional External Integrations (Gracefully Degraded Until Configured)
- `DEEPGRAM_API_KEY` — Word-level ASR transcription with speaker diarization.
- `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET`, `STRIPE_PRICE_CREATOR_MONTHLY`, `STRIPE_PRICE_PRO_MONTHLY`, `STRIPE_PRICE_AGENCY_MONTHLY` — Subscription billing, checkout, customer portal, and idempotent webhooks.
- `RESEND_API_KEY`, `EMAIL_FROM` — Outbound verification and password-reset emails.
- `OAUTH_TOKEN_ENCRYPTION_KEY` — 32-byte AES-256-GCM key for encrypting stored social OAuth access/refresh tokens.
- `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` — Google Sign-In & YouTube Data API publishing/analytics.
- `META_APP_ID`, `META_APP_SECRET`, `TIKTOK_CLIENT_KEY`, `TIKTOK_CLIENT_SECRET`, `LINKEDIN_CLIENT_ID`, `LINKEDIN_CLIENT_SECRET` — Social channel OAuth & publishing (subject to third-party app review).
- `R2_ACCOUNT_ID`, `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY`, `R2_BUCKET_NAME` — S3-compatible Cloudflare R2 media object storage.

### Reliability, Retention & Cost Controls
- `MAX_RENDER_CONCURRENCY` — Concurrent FFmpeg render workers per process (default `2`). Prevents CPU/RAM saturation.
- `DATA_RETENTION_DAYS` — Default workspace source/render retention window (default `365`, configurable `7–3650` per workspace via Settings).
- `MAX_DAILY_AI_COST_USD_PER_WORKSPACE` — Daily per-workspace estimated AI spend circuit breaker (default `$15`).
- `ALERT_WEBHOOK_URL` — Optional HTTPS webhook for critical alerts (validated against private/metadata IPs via `assertSafeExternalUrl`).

---

## 2. Build & Run Commands

```bash
# Install dependencies
npm install

# Run full integration & HTTP E2E tests
npm test
npx tsx --test tests/http-e2e.test.ts

# Type-check & build production bundle (dist/)
npm run build

# Start production Express + static asset server on port 3000
NODE_ENV=production npm start
```

---

## 3. Sandbox vs. Multi-Instance Production Architecture

| Layer | Current Runtime (Single-Instance / Sandbox) | Multi-Instance Production Scaling Path |
| --- | --- | --- |
| **Database** | Embedded SQLite (`node:sqlite`, `WAL` + `busy_timeout`) stored in `data/loop.sqlite` | Managed PostgreSQL (e.g., Supabase Postgres) with connection pooling (PgBouncer) |
| **Worker Queue** | In-process durable `render_jobs` + `dead_letter_jobs` SQLite table with `MAX_RENDER_CONCURRENCY` cap & startup crash recovery | Externalized BullMQ / Redis or Cloud Tasks dispatching isolated stateless FFmpeg worker containers |
| **Media Storage** | Local disk (`uploads/`) or Cloudflare R2 fallback; signed HMAC tokens checked against workspace DB ownership | Cloudflare R2 / S3 private buckets with short-lived presigned CDN URLs and lifecycle retention rules |
| **Real-Time Events** | Per-workspace SSE stream (`/api/realtime/events`) backed by SQLite `realtime_events` replay (`Last-Event-ID`) | Redis Pub/Sub fanout across stateless API replicas |

---

## 4. Health Checks & Observability

- **Liveness / Readiness (`GET /api/health`)**: Executes `SELECT 1` against SQLite. Returns `200 { status: "ok" }` when healthy or `503 { status: "degraded" }` if the database probe fails.
- **Operations Snapshot (`GET /api/ops/health`)**: Authenticated workspace admin endpoint exposing DB latency, active/queued/DLQ worker counts, HTTP 4xx/5xx & p95 latency metrics, failure counters, disk usage, daily AI cost telemetry, and system alerts.
- **Structured Logging**: Redacted JSON event logs (`logStructuredEvent`) automatically strip passwords, hashes, Bearer tokens, and secret keys (`sk_live`, `AIza`, `dg_`, `re_`, etc.).

---

## 5. Backup, Integrity Verification & Secret Rotation

### Database Backups
- Trigger an online consistent SQLite snapshot and `PRAGMA integrity_check` from **Settings → System Operations** or `POST /api/ops/backup-verify`.
- Snapshots are written via `VACUUM INTO` into `data/backups/loop-backup-*.sqlite` (retaining the latest 5 snapshots) without locking active WAL readers.
- For automated off-box backups, sync `data/backups/` to encrypted R2/S3 storage on a cron schedule and test restores periodically into an isolated `LOOP_DATA_DIR`.

### Credential Rotation
1. **`SESSION_SECRET`**: Rotating invalidates active session cookies and signed media URLs (signed tokens expire in minutes and re-mint on page fetch). Users re-authenticate cleanly.
2. **`OAUTH_TOKEN_ENCRYPTION_KEY`**: Re-encrypt existing `social_accounts` tokens during a maintenance window before swapping the key, or prompt workspace admins to reauthorize affected channels.
3. **`STRIPE_WEBHOOK_SECRET` / Provider Keys**: Update `.env` / secret manager and trigger `POST /api/ops/backup-verify` + `GET /api/health` after rolling restart.
