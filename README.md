# LOOP — Create once. Stay everywhere.

LOOP is an AI-powered long-form-to-short-form video production and distribution SaaS powered by **Creator DNA**.

## Architecture Overview

1. **Marketing Website (`/`)**: Apple-inspired White + Sky Blue + Liquid Glass landing experience (`src/pages/MarketingPage.tsx`).
2. **Authentication & 8-Step Onboarding (`/auth/*`, `/onboarding`)**: Email signup/login, session persistence (`HttpOnly; Secure; SameSite=None; Partitioned` cookies), email verification & password reset tokens, and an 8-step persistent Creator DNA builder (`src/pages/AuthPage.tsx`, `src/pages/OnboardingPage.tsx`).
3. **Authenticated Creator Workspace (`/app/*`)**:
   - **Floating Liquid Glass Sidebar**: Two-group Primary & Management navigation, workspace switcher (`+ New` workspace creation), monthly usage meter, Upgrade CTA, and profile controls (`src/pages/WorkspaceApp.tsx`).
   - **Overview & AI Content Intelligence (`/app`)**: Drag-and-drop `"Create clips from a video."` ingestion with upload progress, FFmpeg thumbnail generation, real DB metrics, audio extraction (`ffmpeg`), speech transcription (`Deepgram` or `gemini-3.5-transcribe`), Gemini `gemini-4-hydrogen` 5–15 candidate discovery with 8-dimension quality scoring, and Candidate Gallery (`src/components/dashboard/OverviewAndIntelligenceView.tsx`).
   - **Content Studio (`/app/studio`)**: Synced video preview, interactive timeline & trim bounds, 3 Creator DNA presets (`Viral Podcast`, `Educational`, `Cinematic`), multi-ratio framing (`9:16`, `4:5`, `1:1`, `16:9`), dynamic caption cue editor, audio loudness/fade controls, AI B-roll suggestions + user B-roll upload, and 1080p FFmpeg MP4 rendering with ASS caption burn-in (`src/components/studio/CreativeStudioView.tsx`).
   - **Publishing Calendar (`/app/calendar`) & Connected Accounts (`/app/accounts`)**: Official OAuth 2.0 popup flows, AES-256-GCM encrypted token storage, Weekly & Monthly calendar views, idempotent scheduled publishing queue, and downloadable Manual Export Kits (`src/components/distribution/PublishingAndAccountsView.tsx`).
   - **Analytics (`/app/analytics`) & Autopilot (`/app/autopilot`)**: Strict database & platform telemetry distinguishing `Unavailable` (`null`) from `0`, Gemini Learning Loop pattern insights (gated on >=3 tracked posts), 10-step Autopilot pipeline with safety caps, topic exclusions, and Emergency Pause (`src/components/analytics/AnalyticsAndAutopilotView.tsx`).
   - **Billing & Entitlements (`/app/billing`)**: Configurable 4-tier SaaS plans (Free $0, Creator $19, Pro $49, Agency $149), independent usage metering, Stripe Checkout/Portal/Cancel routes, HMAC-verified raw-body webhooks with deduplication and 5-day grace period (`src/components/billing/BillingAndEntitlementsView.tsx`).
   - **Media Library (`/app/media`), Creator DNA (`/app/creator-dna`), and Settings (`/app/settings`)**.
4. **Backend & Workers (`server.ts`, `server/`)**:
   - Express REST API (`/api/*`) with Zod validation, rate limiting, CSRF verification, and HMAC-signed media streaming (`/api/media/stream/:token`).
   - Durable job queue (`server/services/workerQueue.ts`) supporting `transcription`, `ai_clip_analysis`, `video_render`, and `social_publish` with `queued`, `processing`, `completed`, `failed`, `retrying`, and `cancelled` states.
   - Server-side Gemini AI intelligence (`server/services/aiService.ts` using `@google/genai`).

## Environment Adaptations (Google AI Studio Runtime)

- **Framework**: Adapted from Next.js App Router to **Vite + React 19 + Express (`server.ts`)** on port `3000` so frontend and backend run cleanly in a single Node.js process.
- **Database**: Complete 21+ table **PostgreSQL + Supabase RLS** migrations are provided in `supabase/migrations/001_loop_schema.sql`, `supabase/migrations/002_rls_policies.sql`, `supabase/migrations/003_studio_intelligence.sql`, and `supabase/migrations/004_distribution_billing.sql`. In the local sandbox without external database provisioning, `server/db/sqlite.ts` runs an identical relational SQLite (`node:sqlite`) schema.
- **Media Storage & Processing**: Local disk storage (`uploads/videos`, `uploads/renders`, `uploads/logos`, `uploads/thumbs`, `uploads/audio`, `uploads/broll`) protected by HMAC-signed URLs and path-confinement checks, processed locally with `/usr/bin/ffmpeg` and `ffprobe`.

## Local Setup & Verification

```bash
npm install
cp .env.example .env
# Set GEMINI_API_KEY in .env (or AI Studio Secrets)
npm run dev
```

Run automated integration tests & production build:

```bash
npm test
npm run lint
npm run build
npm start
```

## Implemented vs. External Credentials Required

### Implemented & Working Today
- Complete Liquid Glass design system and 16-section marketing site.
- Server-side email registration (`scrypt` password hashing), login, logout, protected routes, workspace switching, and persistent sessions.
- 8-step persistent Onboarding & versioned Creator DNA profile (with real brand logo upload).
- Relational schema (`supabase/migrations/*` and `server/db/sqlite.ts`) with automated schema migration & workspace isolation.
- Real drag-and-drop video upload with progress tracking, `ffprobe` metadata inspection, FFmpeg thumbnail & audio extraction, and signed media streaming.
- Speech transcription (`Deepgram` if configured, else `gemini-3.5-transcribe`) and server-side Gemini AI clip analysis (`gemini-4-hydrogen`) with 8-dimension quality scoring.
- Background job queue (`queued | processing | completed | failed | retrying | cancelled`) with real 1080p FFmpeg clip rendering, ASS caption burn-in, smart framing, and `ffprobe` output validation.
- Publishing Calendar (weekly/monthly), Manual Export Kits, idempotent draft/publish queue, AES-256-GCM OAuth token vault, configurable 4-tier Entitlements (`LOOP_PLAN_CONFIG_JSON`), Stripe raw-body HMAC webhook handler, and Autopilot with Emergency Pause.

### External Integrations Requiring Credentials (Reported Honestly as Unavailable Until Configured)
- **Supabase Cloud (`SUPABASE_URL`, `SUPABASE_ANON_KEY`, `SUPABASE_SERVICE_ROLE_KEY`)**: Optional hosted Postgres/Auth migration.
- **Google Sign-In & YouTube (`GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`)**: Required to enable Google OAuth login & YouTube Data API v3 channel connection/uploads.
- **Transactional Email (`RESEND_API_KEY`, `EMAIL_FROM`)**: Required to deliver verification and password reset emails.
- **Cloudflare R2 (`R2_ACCOUNT_ID`, `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY`, `R2_BUCKET_NAME`)**: Optional cloud object storage.
- **Deepgram (`DEEPGRAM_API_KEY`)**: Optional automated audio-to-text transcription (falls back to Gemini audio transcription when `GEMINI_API_KEY` is active).
- **Stripe (`STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET`, `STRIPE_PRICE_CREATOR_MONTHLY`, `STRIPE_PRICE_PRO_MONTHLY`, `STRIPE_PRICE_AGENCY_MONTHLY`)**: Required for live subscription checkout and Customer Portal.
- **Social Publishing OAuth (`GOOGLE_CLIENT_ID`, `META_APP_ID`, `TIKTOK_CLIENT_KEY`, `LINKEDIN_CLIENT_ID`, `OAUTH_TOKEN_ENCRYPTION_KEY`)**: Required before connecting and direct-publishing to YouTube Shorts, Instagram/Facebook Reels, TikTok, or LinkedIn.
