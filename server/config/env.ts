import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { IntegrationCapability } from '../../src/types/loop.ts';

const ROOT_DIR = process.cwd();
const DEFAULT_DATA_DIR = path.resolve(ROOT_DIR, 'data');
export const DATA_DIR = process.env.LOOP_DATA_DIR ? path.resolve(process.env.LOOP_DATA_DIR) : DEFAULT_DATA_DIR;
export const UPLOADS_DIR = process.env.LOOP_UPLOADS_DIR ? path.resolve(process.env.LOOP_UPLOADS_DIR) : path.resolve(ROOT_DIR, 'uploads');
export const VIDEOS_DIR = path.resolve(UPLOADS_DIR, 'videos');
export const CHUNKS_DIR = path.resolve(UPLOADS_DIR, 'chunks');
export const RENDERS_DIR = path.resolve(UPLOADS_DIR, 'renders');
export const LOGOS_DIR = path.resolve(UPLOADS_DIR, 'logos');
export const THUMBS_DIR = path.resolve(UPLOADS_DIR, 'thumbs');
export const AUDIO_DIR = path.resolve(UPLOADS_DIR, 'audio');
export const MUSIC_DIR = path.resolve(UPLOADS_DIR, 'music');
export const BROLL_DIR = path.resolve(UPLOADS_DIR, 'broll');

for (const dir of [
  DATA_DIR,
  UPLOADS_DIR,
  VIDEOS_DIR,
  CHUNKS_DIR,
  RENDERS_DIR,
  LOGOS_DIR,
  THUMBS_DIR,
  AUDIO_DIR,
  MUSIC_DIR,
  BROLL_DIR,
]) {
  fs.mkdirSync(dir, { recursive: true });
}

// Persistent local CSPRNG fallback in DATA_DIR when SESSION_SECRET is unset so restarts do not invalidate sessions or encrypted tokens
let cachedLocalSecret: string | null = null;
function getOrCreateLocalSecret(): string {
  if (cachedLocalSecret) return cachedLocalSecret;
  const secretPath = path.resolve(DATA_DIR, '.loop-session-secret');
  try {
    if (fs.existsSync(secretPath)) {
      const existing = fs.readFileSync(secretPath, 'utf8').trim();
      if (existing.length >= 32) {
        cachedLocalSecret = existing;
        return existing;
      }
    }
    const generated = crypto.randomBytes(32).toString('hex');
    fs.writeFileSync(secretPath, generated, { mode: 0o600 });
    cachedLocalSecret = generated;
    return generated;
  } catch {
    cachedLocalSecret = crypto.randomBytes(32).toString('hex');
    return cachedLocalSecret;
  }
}

export function getSessionSecret(): string {
  const configured = process.env.SESSION_SECRET?.trim();
  return configured && configured.length >= 16 ? configured : getOrCreateLocalSecret();
}

export function getTokenEncryptionKey(): Buffer {
  const raw = process.env.OAUTH_TOKEN_ENCRYPTION_KEY?.trim() || getSessionSecret();
  return crypto.scryptSync(raw, 'loop-oauth-token-salt-v1', 32);
}

export function getMaxRenderConcurrency(): number {
  const parsed = Number(process.env.MAX_RENDER_CONCURRENCY || 2);
  return Number.isFinite(parsed) && parsed >= 1 && parsed <= 8 ? Math.floor(parsed) : 2;
}

export function getR2Config() {
  const accountId = process.env.R2_ACCOUNT_ID?.trim() || '';
  const accessKeyId = process.env.R2_ACCESS_KEY_ID?.trim() || '';
  const secretAccessKey = process.env.R2_SECRET_ACCESS_KEY?.trim() || '';
  const bucketName = process.env.R2_BUCKET_NAME?.trim() || '';
  const endpoint =
    process.env.R2_ENDPOINT?.trim() ||
    (accountId ? `https://${accountId}.r2.cloudflarestorage.com` : '');
  const configured = Boolean(accountId && accessKeyId && secretAccessKey && bucketName);
  return { configured, accountId, accessKeyId, secretAccessKey, bucketName, endpoint };
}

export function getPublicAppUrl(): string {
  const raw = process.env.APP_URL?.trim();
  if (raw && raw !== 'MY_APP_URL' && /^https?:\/\//i.test(raw)) {
    return raw.replace(/\/+$/, '');
  }
  return 'http://localhost:3000';
}

export function getGeminiApiKey(): string | null {
  const key = process.env.GEMINI_API_KEY?.trim();
  if (!key || key === 'MY_GEMINI_API_KEY') {
    return null;
  }
  return key;
}

export function isFfmpegAvailable(): boolean {
  return fs.existsSync('/usr/bin/ffmpeg') || fs.existsSync('/usr/local/bin/ffmpeg');
}

export function getIntegrationCapabilities(): IntegrationCapability[] {
  const geminiReady = Boolean(getGeminiApiKey());
  const ffmpegReady = isFfmpegAvailable();
  const supabaseReady = Boolean(process.env.SUPABASE_URL?.trim() && process.env.SUPABASE_ANON_KEY?.trim());
  const googleOAuthReady = Boolean(
    process.env.GOOGLE_CLIENT_ID?.trim() && process.env.GOOGLE_CLIENT_SECRET?.trim()
  );
  const stripeReady = Boolean(process.env.STRIPE_SECRET_KEY?.trim());
  const deepgramReady = Boolean(process.env.DEEPGRAM_API_KEY?.trim());
  const r2Ready = Boolean(
    process.env.R2_ACCOUNT_ID?.trim() &&
      process.env.R2_ACCESS_KEY_ID?.trim() &&
      process.env.R2_SECRET_ACCESS_KEY?.trim() &&
      process.env.R2_BUCKET_NAME?.trim()
  );
  const emailReady = Boolean(process.env.RESEND_API_KEY?.trim());
  const metaReady = Boolean(process.env.META_APP_ID?.trim() && process.env.META_APP_SECRET?.trim());
  const tiktokReady = Boolean(process.env.TIKTOK_CLIENT_KEY?.trim() && process.env.TIKTOK_CLIENT_SECRET?.trim());
  const linkedinReady = Boolean(process.env.LINKEDIN_CLIENT_ID?.trim() && process.env.LINKEDIN_CLIENT_SECRET?.trim());

  return [
    {
      key: 'gemini',
      name: 'Gemini AI Content Intelligence',
      category: 'ai',
      configured: geminiReady,
      provider: 'Google Gemini (@google/genai)',
      statusLabel: geminiReady ? 'Active' : 'API key required',
      detail: geminiReady
        ? 'Server-side AI moment selection, Creator DNA hook generation, and transcript analysis ready.'
        : 'Set GEMINI_API_KEY in server environment variables to run AI clip analysis.',
      requiredEnvVars: ['GEMINI_API_KEY'],
    },
    {
      key: 'ffmpeg',
      name: 'FFmpeg Video Processing Engine',
      category: 'media',
      configured: ffmpegReady,
      provider: 'FFmpeg CLI Worker',
      statusLabel: ffmpegReady ? 'Active' : 'Unavailable',
      detail: ffmpegReady
        ? 'Local worker executes real trim, aspect-ratio crop, and MP4 clip extraction.'
        : 'FFmpeg binary not detected on worker host.',
      requiredEnvVars: [],
    },
    {
      key: 'supabase',
      name: 'Supabase PostgreSQL & Auth',
      category: 'auth',
      configured: supabaseReady,
      provider: supabaseReady ? 'Supabase Cloud' : 'Embedded SQLite (Sandbox)',
      statusLabel: supabaseReady ? 'Connected' : 'Local relational fallback active',
      detail: supabaseReady
        ? 'External Supabase instance configured.'
        : 'Running on local relational SQLite database with identical 21-table schema. Add Supabase credentials to migrate to hosted Postgres.',
      requiredEnvVars: ['SUPABASE_URL', 'SUPABASE_ANON_KEY', 'SUPABASE_SERVICE_ROLE_KEY'],
    },
    {
      key: 'google_auth',
      name: 'Google Sign-In OAuth',
      category: 'auth',
      configured: googleOAuthReady,
      provider: 'Google OAuth 2.0',
      statusLabel: googleOAuthReady ? 'Configured' : 'Not configured',
      detail: googleOAuthReady
        ? 'Google OAuth login enabled.'
        : 'Requires GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET (or Supabase Google Auth). Email/password authentication is active.',
      requiredEnvVars: ['GOOGLE_CLIENT_ID', 'GOOGLE_CLIENT_SECRET'],
    },
    {
      key: 'email',
      name: 'Transactional Email Delivery',
      category: 'email',
      configured: emailReady,
      provider: 'Resend',
      statusLabel: emailReady ? 'Configured' : 'Not configured',
      detail: emailReady
        ? 'Verification and password reset emails are dispatched via Resend.'
        : 'Email tokens are hashed and stored server-side; outbound email requires RESEND_API_KEY.',
      requiredEnvVars: ['RESEND_API_KEY', 'EMAIL_FROM'],
    },
    {
      key: 'storage',
      name: 'Object Media Storage',
      category: 'storage',
      configured: r2Ready,
      provider: r2Ready ? 'Cloudflare R2' : 'Local Signed Media Storage',
      statusLabel: r2Ready ? 'Cloudflare R2 Active' : 'Local signed storage active',
      detail: r2Ready
        ? 'Cloudflare R2 bucket active for source videos and renders.'
        : 'Media files are stored securely on local server storage with HMAC-signed streaming URLs.',
      requiredEnvVars: ['R2_ACCOUNT_ID', 'R2_ACCESS_KEY_ID', 'R2_SECRET_ACCESS_KEY', 'R2_BUCKET_NAME'],
    },
    {
      key: 'deepgram',
      name: 'Deepgram Transcription',
      category: 'ai',
      configured: deepgramReady,
      provider: 'Deepgram Nova',
      statusLabel: deepgramReady ? 'Configured' : 'Not configured',
      detail: deepgramReady
        ? 'Deepgram transcription active.'
        : 'Deepgram API key not configured. Paste transcripts directly or use Gemini multimodal analysis.',
      requiredEnvVars: ['DEEPGRAM_API_KEY'],
    },
    {
      key: 'stripe',
      name: 'Stripe Subscriptions & Billing',
      category: 'billing',
      configured: stripeReady,
      provider: 'Stripe',
      statusLabel: stripeReady ? 'Configured' : 'Not configured',
      detail: stripeReady
        ? 'Stripe Checkout and Billing Portal active.'
        : 'Stripe billing is unavailable until STRIPE_SECRET_KEY and price IDs are configured.',
      requiredEnvVars: ['STRIPE_SECRET_KEY', 'STRIPE_WEBHOOK_SECRET', 'STRIPE_PRICE_PRO_MONTHLY', 'STRIPE_PRICE_AGENCY_MONTHLY'],
    },
    {
      key: 'youtube_shorts',
      name: 'YouTube Shorts Publishing',
      category: 'social',
      configured: Boolean(process.env.GOOGLE_CLIENT_ID?.trim() && process.env.GOOGLE_CLIENT_SECRET?.trim()),
      provider: 'YouTube Data API v3',
      statusLabel:
        process.env.GOOGLE_CLIENT_ID?.trim() && process.env.GOOGLE_CLIENT_SECRET?.trim()
          ? 'OAuth Ready'
          : 'Not configured',
      detail: 'Requires Google OAuth credentials with YouTube upload scope before accounts can connect.',
      requiredEnvVars: ['GOOGLE_CLIENT_ID', 'GOOGLE_CLIENT_SECRET'],
    },
    {
      key: 'instagram_reels',
      name: 'Instagram Reels & Facebook Reels',
      category: 'social',
      configured: metaReady,
      provider: 'Meta Graph API',
      statusLabel: metaReady ? 'OAuth Ready' : 'Not configured',
      detail: 'Requires Meta App ID and App Secret for OAuth connection.',
      requiredEnvVars: ['META_APP_ID', 'META_APP_SECRET'],
    },
    {
      key: 'tiktok',
      name: 'TikTok Publishing',
      category: 'social',
      configured: tiktokReady,
      provider: 'TikTok Content Posting API',
      statusLabel: tiktokReady ? 'OAuth Ready' : 'Not configured',
      detail: 'Requires TikTok developer client credentials for OAuth connection.',
      requiredEnvVars: ['TIKTOK_CLIENT_KEY', 'TIKTOK_CLIENT_SECRET'],
    },
    {
      key: 'linkedin',
      name: 'LinkedIn Video Publishing',
      category: 'social',
      configured: linkedinReady,
      provider: 'LinkedIn Marketing API',
      statusLabel: linkedinReady ? 'OAuth Ready' : 'Not configured',
      detail: 'Requires LinkedIn OAuth credentials for OAuth connection.',
      requiredEnvVars: ['LINKEDIN_CLIENT_ID', 'LINKEDIN_CLIENT_SECRET'],
    },
  ];
}
