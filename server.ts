import 'dotenv/config';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import express from 'express';
import multer from 'multer';
import { createServer as createViteServer } from 'vite';
import { z } from 'zod';
import {
  AUDIO_DIR,
  BROLL_DIR,
  CHUNKS_DIR,
  LOGOS_DIR,
  MUSIC_DIR,
  RENDERS_DIR,
  THUMBS_DIR,
  VIDEOS_DIR,
  getIntegrationCapabilities,
  getPublicAppUrl,
} from './server/config/env.ts';
import { getDb } from './server/db/sqlite.ts';
import {
  AuthRequest,
  clearSessionCookie,
  requireAuth,
  requireWorkspaceRole,
  setSessionCookie,
  verifyCsrfForCookieMutation,
  verifySignedMediaToken,
} from './server/middleware/auth.ts';
import {
  checkLoginThrottle,
  clearFailedLoginAttempts,
  createRateLimiter,
  recordFailedLoginAttempt,
} from './server/middleware/rateLimit.ts';
import { generateBrollSuggestionsForClip } from './server/services/aiService.ts';
import {
  generateLearningLoopInsights,
  getWorkspaceAnalyticsOverview,
  syncAllWorkspacesAnalytics,
  syncYouTubeAnalyticsForWorkspace,
} from './server/services/analyticsService.ts';
import {
  consumeEmailVerification,
  consumePasswordReset,
  createGoogleAuthStateToken,
  findOrCreateGoogleUser,
  listUserSessions,
  loginWithEmail,
  registerWithEmail,
  requestPasswordReset,
  resendVerificationEmail,
  revokeAllUserSessions,
  revokeSession,
  revokeSessionById,
  verifyGoogleAuthStateToken,
} from './server/services/authService.ts';
import {
  emergencyPauseAutopilot,
  getAutopilotConfig,
  runAutopilotPipeline,
  runScheduledAutopilotSweep,
  saveAutopilotConfig,
} from './server/services/autopilotService.ts';
import {
  cancelWorkspaceSubscription,
  changeWorkspacePlan,
  createStripeCheckoutSession,
  createStripePortalSession,
  listWorkspaceInvoices,
  processStripeWebhookEvent,
  reconcileCheckoutSession,
  restoreWorkspaceSubscription,
  verifyStripeWebhookSignature,
} from './server/services/billingService.ts';
import {
  actOnCoachRecommendation,
  dismissCoachRecommendation,
  generateContentCoachRecommendations,
  listCoachRecommendations,
} from './server/services/coachService.ts';
import {
  getCreatorSessionBundle,
  learnAdaptiveCreatorDna,
  resetLearnedCreatorDna,
  updateCreatorDnaAndOnboarding,
} from './server/services/creatorDnaService.ts';
import {
  EntitlementError,
  assertEntitlement,
  getWorkspaceEntitlementState,
  getWorkspaceUsageLedger,
  reserveEntitlementAndRecordUsage,
} from './server/services/entitlementService.ts';
import {
  checkDatabaseReady,
  getOpsHealthSnapshot,
  logStructuredEvent,
  recordHttpRequestMetric,
  verifyAndCreateSqliteBackup,
} from './server/services/opsService.ts';
import {
  deleteClip,
  deleteProject,
  deleteSourceVideo,
  deleteUserAccount,
  deleteWorkspace,
  exportUserDataBundle,
  hardDeleteSocialAccount,
  submitCopyrightComplaint,
  sweepExpiredRetentionData,
  updateWorkspaceRetention,
} from './server/services/privacyService.ts';
import {
  acceptCandidateAsClip,
  attachSourceVideo,
  createAdditionalWorkspace,
  createProject,
  dismissCandidate,
  getProjectDetail,
  getStudioMusicLibrary,
  getWorkspaceTelemetry,
  improveCandidateFromSuggestions,
  listProjects,
  listWorkspaceClips,
  listWorkspaceJobs,
  markAllNotificationsRead,
  saveTranscriptAndAnalyze,
  submitCandidateFeedback,
  triggerClipRender,
  updateClipAndLogEdit,
} from './server/services/projectService.ts';
import {
  closeAllRealtimeStreams,
  subscribeWorkspaceEvents,
} from './server/services/realtimeHub.ts';
import {
  buildManualExportKit,
  buildSocialOAuthAuthorizeUrl,
  cancelScheduledPost,
  completeSocialOAuthCallback,
  createOrSchedulePost,
  deleteScheduledPost,
  disconnectSocialAccount,
  getPlatformCapabilityRegistry,
  getPlatformOAuthMatrix,
  listPublishedPosts,
  listScheduledPosts,
  listSocialAccounts,
  refreshSocialAccountToken,
  startDistributionScheduler,
  stopDistributionScheduler,
  triggerPostPublishNow,
  updateScheduledPost,
} from './server/services/socialDistributionService.ts';
import { createPresignedR2Url, isR2Configured } from './server/services/storageService.ts';
import {
  cancelUploadSession,
  completeUploadSession,
  createUploadSession,
  getUploadSession,
  listUploadSessions,
  receiveUploadChunk,
  sweepAbandonedUploadSessions,
} from './server/services/uploadService.ts';
import {
  generateClipVariations,
  listClipVariations,
  selectClipVariation,
} from './server/services/variationService.ts';
import {
  cancelJob,
  cleanupOrphanedWorkerTempFiles,
  listDeadLetterJobs,
  recoverPendingJobsOnStartup,
  requeueDeadLetterJob,
  retryJob,
  stopAllWorkers,
} from './server/services/workerQueue.ts';
import type { PlanTier, SocialPlatformKey } from './src/types/loop.ts';

const PORT = Number(process.env.PORT || 3000);
const isProduction = process.env.NODE_ENV === 'production';

// Initialize SQLite schema on module load
getDb();

export function createLoopApp(): express.Express {
  const app = express();
  app.set('trust proxy', 1);

  // Baseline security headers
  app.use((_req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    res.setHeader('X-DNS-Prefetch-Control', 'off');
    res.setHeader('X-Permitted-Cross-Domain-Policies', 'none');
    next();
  });

  // Stripe Webhook must inspect raw request bytes before express.json()
  app.post('/api/billing/webhook', express.raw({ type: 'application/json' }), (req, res) => {
    const webhookSecret = process.env.STRIPE_WEBHOOK_SECRET?.trim();
    if (!webhookSecret) {
      return res.status(503).json({ error: 'STRIPE_WEBHOOK_SECRET is not configured on this server.' });
    }
    const sig = req.headers['stripe-signature'] as string | undefined;
    const rawBody = Buffer.isBuffer(req.body) ? req.body : Buffer.from(String(req.body || ''));
    if (!verifyStripeWebhookSignature(rawBody, sig, webhookSecret)) {
      return res.status(400).json({ error: 'Invalid Stripe webhook signature.' });
    }
    try {
      const event = JSON.parse(rawBody.toString('utf8'));
      const result = processStripeWebhookEvent(event);
      return res.json({ received: true, deduplicated: result.deduplicated });
    } catch (err: any) {
      return res.status(400).json({ error: err.message || 'Webhook processing error.' });
    }
  });

  app.use(express.json({ limit: '2mb' }));
  app.use('/api', (req, res, next) => {
    res.setHeader('Cache-Control', 'no-store');
    const startedAt = Date.now();
    const requestId =
      typeof req.headers['x-request-id'] === 'string' && req.headers['x-request-id'].trim()
        ? req.headers['x-request-id'].trim().slice(0, 80)
        : crypto.randomUUID();
    res.setHeader('X-Request-Id', requestId);
    res.on('finish', () => {
      const durationMs = Date.now() - startedAt;
      recordHttpRequestMetric(res.statusCode, durationMs);
      if (req.path !== '/health' && res.statusCode >= 400) {
        logStructuredEvent({
          level: res.statusCode >= 500 ? 'error' : 'warn',
          event: 'http.request_error',
          requestId,
          workspaceId: (req as AuthRequest).auth?.workspaceId,
          userId: (req as AuthRequest).auth?.userId,
          durationMs,
          metadata: { method: req.method, path: req.path, status: res.statusCode },
        });
      }
    });
    next();
  });
  app.use('/api', verifyCsrfForCookieMutation);

const authLimiter = createRateLimiter({
  windowMs: 60 * 1000,
  maxRequests: 25,
  keyPrefix: 'auth',
});

const aiLimiter = createRateLimiter({
  windowMs: 60 * 1000,
  maxRequests: 20,
  keyPrefix: 'ai',
});

const videoUpload = multer({
  storage: multer.diskStorage({
    destination: (_req, _file, cb) => cb(null, VIDEOS_DIR),
    filename: (_req, file, cb) => {
      const ext = path.extname(file.originalname).toLowerCase();
      const allowedExt = ['.mp4', '.mov', '.webm', '.m4v'];
      const safeExt = allowedExt.includes(ext) ? ext : '.mp4';
      cb(null, `${crypto.randomUUID()}${safeExt}`);
    },
  }),
  limits: { fileSize: 250 * 1024 * 1024 },
  fileFilter: (_req, file, cb) => {
    const allowedMime = ['video/mp4', 'video/quicktime', 'video/webm', 'video/x-m4v'];
    if (!allowedMime.includes(file.mimetype)) {
      return cb(new Error('Only MP4, MOV, M4V, and WebM video files are supported.'));
    }
    cb(null, true);
  },
});

const brollUpload = multer({
  storage: multer.diskStorage({
    destination: (_req, _file, cb) => cb(null, BROLL_DIR),
    filename: (_req, file, cb) => {
      const ext = path.extname(file.originalname).toLowerCase();
      const allowedExt = ['.mp4', '.mov', '.webm', '.png', '.jpg', '.jpeg'];
      const safeExt = allowedExt.includes(ext) ? ext : '.mp4';
      cb(null, `${crypto.randomUUID()}${safeExt}`);
    },
  }),
  limits: { fileSize: 50 * 1024 * 1024 },
});

const musicUpload = multer({
  storage: multer.diskStorage({
    destination: (_req, _file, cb) => cb(null, MUSIC_DIR),
    filename: (_req, file, cb) => {
      const ext = path.extname(file.originalname).toLowerCase();
      const allowedExt = ['.mp3', '.wav', '.m4a', '.aac', '.ogg'];
      const safeExt = allowedExt.includes(ext) ? ext : '.mp3';
      cb(null, `${crypto.randomUUID()}${safeExt}`);
    },
  }),
  limits: { fileSize: 25 * 1024 * 1024 },
  fileFilter: (_req, file, cb) => {
    const ext = path.extname(file.originalname).toLowerCase();
    const allowedExt = ['.mp3', '.wav', '.m4a', '.aac', '.ogg'];
    if (!allowedExt.includes(ext) && !file.mimetype.startsWith('audio/')) {
      return cb(new Error('Background music must be MP3, WAV, M4A, AAC, or OGG audio.'));
    }
    cb(null, true);
  },
});

const logoUpload = multer({
  storage: multer.diskStorage({
    destination: (_req, _file, cb) => cb(null, LOGOS_DIR),
    filename: (_req, file, cb) => {
      const ext = path.extname(file.originalname).toLowerCase();
      const allowedExt = ['.png', '.jpg', '.jpeg', '.webp'];
      const safeExt = allowedExt.includes(ext) ? ext : '.png';
      cb(null, `${crypto.randomUUID()}${safeExt}`);
    },
  }),
  limits: { fileSize: 5 * 1024 * 1024 },
  fileFilter: (_req, file, cb) => {
    const allowedMime = ['image/png', 'image/jpeg', 'image/webp'];
    if (!allowedMime.includes(file.mimetype)) {
      return cb(new Error('Brand logos must be PNG, JPEG, or WebP images.'));
    }
    cb(null, true);
  },
});

app.get('/api/health', (_req, res) => {
  const database = checkDatabaseReady();
  if (!database.ok) {
    return res.status(503).json({ status: 'degraded', service: 'loop-api', database });
  }
  return res.json({ status: 'ok', service: 'loop-api', database });
});

app.get('/api/integrations/status', (_req, res) => {
  res.json({ capabilities: getIntegrationCapabilities() });
});

app.get('/api/realtime/events', requireAuth, (req: AuthRequest, res) => {
  const lastEventId =
    (typeof req.headers['last-event-id'] === 'string' && req.headers['last-event-id']) ||
    (typeof req.query.lastEventId === 'string' && req.query.lastEventId) ||
    undefined;
  subscribeWorkspaceEvents(req.auth!.workspaceId, res, lastEventId);
});

// Auth routes
app.post('/api/auth/register', authLimiter, async (req, res) => {
  const parsed = z
    .object({
      email: z.string().email().max(200),
      password: z.string().min(8).max(128),
      fullName: z.string().min(1).max(120),
    })
    .safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid registration details.' });
  }
  try {
    const result = await registerWithEmail({
      email: parsed.data.email,
      password: parsed.data.password,
      fullName: parsed.data.fullName,
      ipAddress: req.ip,
      userAgent: req.headers['user-agent'],
    });
    setSessionCookie(res, result.sessionToken, 60 * 60 * 24 * 14, req);
    return res.status(201).json({
      ...result.session,
      emailVerificationSent: result.emailVerificationSent,
    });
  } catch (err: any) {
    return res.status(400).json({ error: err.message || 'Unable to register account.' });
  }
});

app.post('/api/auth/login', authLimiter, (req, res) => {
  const parsed = z
    .object({
      email: z.string().email().max(200),
      password: z.string().min(1).max(128),
    })
    .safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: 'Enter a valid email and password.' });
  }
  const clientIp = req.ip || req.socket.remoteAddress || 'unknown';
  const throttle = checkLoginThrottle(parsed.data.email, clientIp);
  if (!throttle.allowed) {
    res.setHeader('Retry-After', String(throttle.retryAfterSeconds));
    return res.status(429).json({
      error: `Too many failed sign-in attempts. Wait ${throttle.retryAfterSeconds}s before trying again.`,
      retryAfterSeconds: throttle.retryAfterSeconds,
    });
  }
  try {
    const result = loginWithEmail({
      email: parsed.data.email,
      password: parsed.data.password,
      ipAddress: clientIp,
      userAgent: req.headers['user-agent'],
    });
    clearFailedLoginAttempts(parsed.data.email, clientIp);
    setSessionCookie(res, result.sessionToken, 60 * 60 * 24 * 14, req);
    return res.json(result.session);
  } catch (err: any) {
    const lock = recordFailedLoginAttempt(parsed.data.email, clientIp);
    if (lock.locked) {
      res.setHeader('Retry-After', String(lock.retryAfterSeconds));
      return res.status(429).json({
        error: `Too many failed sign-in attempts. Wait ${lock.retryAfterSeconds}s before trying again.`,
        retryAfterSeconds: lock.retryAfterSeconds,
      });
    }
    return res.status(401).json({ error: err.message || 'Invalid email or password.' });
  }
});

app.post('/api/auth/logout', requireAuth, (req: AuthRequest, res) => {
  if (req.auth) {
    revokeSession(req.auth.sessionId, req.auth.userId, req.auth.workspaceId);
  }
  clearSessionCookie(res, req);
  return res.json({ ok: true });
});

app.get('/api/auth/sessions', requireAuth, (req: AuthRequest, res) => {
  return res.json({
    sessions: listUserSessions(req.auth!.userId, req.auth!.sessionId, req.auth!.workspaceId),
  });
});

app.delete('/api/auth/sessions/:sessionId', requireAuth, (req: AuthRequest, res) => {
  const revoked = revokeSessionById(
    String(req.params.sessionId),
    req.auth!.userId,
    req.auth!.workspaceId
  );
  if (!revoked) {
    return res.status(404).json({ error: 'Session not found.' });
  }
  return res.json({ ok: true });
});

app.post('/api/auth/logout-all', requireAuth, (req: AuthRequest, res) => {
  const keepCurrent = Boolean(req.body?.keepCurrent);
  const revokedCount = revokeAllUserSessions(
    req.auth!.userId,
    req.auth!.workspaceId,
    keepCurrent ? req.auth!.sessionId : undefined
  );
  if (!keepCurrent) {
    clearSessionCookie(res, req);
  }
  return res.json({ ok: true, revokedCount });
});

app.get('/api/auth/me', requireAuth, (req: AuthRequest, res) => {
  const bundle = getCreatorSessionBundle(req.auth!.userId, req.auth!.workspaceId);
  if (!bundle) {
    return res.status(404).json({ error: 'Profile not found.' });
  }
  return res.json(bundle);
});

app.get('/api/auth/google', authLimiter, (_req, res) => {
  const clientId = process.env.GOOGLE_CLIENT_ID?.trim();
  const clientSecret = process.env.GOOGLE_CLIENT_SECRET?.trim();
  if (!clientId || !clientSecret) {
    return res.status(503).json({
      error: 'Google Sign-In requires GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET configured on the server.',
      configured: false,
    });
  }
  const redirectUri = `${getPublicAppUrl()}/api/auth/google/callback`;
  const state = createGoogleAuthStateToken();
  const qs = new URLSearchParams({
    client_id: clientId,
    redirect_uri: redirectUri,
    response_type: 'code',
    scope: 'openid email profile',
    prompt: 'select_account',
    state,
  });
  return res.redirect(302, `https://accounts.google.com/o/oauth2/v2/auth?${qs.toString()}`);
});

app.get('/api/auth/google/callback', authLimiter, async (req, res) => {
  const oauthError = typeof req.query.error === 'string' ? req.query.error : '';
  if (oauthError) {
    return res.redirect(302, `/auth/login?oauth_error=${encodeURIComponent(oauthError)}`);
  }

  const code = typeof req.query.code === 'string' ? req.query.code : '';
  const state = typeof req.query.state === 'string' ? req.query.state : '';
  if (!code || !verifyGoogleAuthStateToken(state)) {
    return res.redirect(302, '/auth/login?oauth_error=invalid_state');
  }

  const clientId = process.env.GOOGLE_CLIENT_ID?.trim();
  const clientSecret = process.env.GOOGLE_CLIENT_SECRET?.trim();
  if (!clientId || !clientSecret) {
    return res.redirect(302, '/auth/login?oauth_error=not_configured');
  }

  try {
    const redirectUri = `${getPublicAppUrl()}/api/auth/google/callback`;
    const tokenRes = await fetch('https://oauth2.googleapis.com/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        code,
        client_id: clientId,
        client_secret: clientSecret,
        redirect_uri: redirectUri,
        grant_type: 'authorization_code',
      }),
    });
    const tokenJson = (await tokenRes.json()) as Record<string, any>;
    if (!tokenRes.ok || !tokenJson.access_token) {
      return res.redirect(302, '/auth/login?oauth_error=token_exchange_failed');
    }

    const userRes = await fetch('https://www.googleapis.com/oauth2/v3/userinfo', {
      headers: { Authorization: `Bearer ${tokenJson.access_token}` },
    });
    const userInfo = (await userRes.json()) as Record<string, any>;
    if (!userRes.ok || !userInfo.email) {
      return res.redirect(302, '/auth/login?oauth_error=userinfo_unavailable');
    }

    const authResult = findOrCreateGoogleUser({
      email: String(userInfo.email),
      fullName: typeof userInfo.name === 'string' ? userInfo.name : undefined,
      avatarUrl: typeof userInfo.picture === 'string' ? userInfo.picture : null,
      ipAddress: req.ip,
      userAgent: req.headers['user-agent'],
    });
    setSessionCookie(res, authResult.sessionToken, 60 * 60 * 24 * 14, req);
    return res.redirect(302, authResult.session.profile.onboardingCompleted ? '/app' : '/onboarding');
  } catch {
    return res.redirect(302, '/auth/login?oauth_error=signin_failed');
  }
});

app.post('/api/auth/forgot-password', authLimiter, async (req, res) => {
  const parsed = z.object({ email: z.string().email().max(200) }).safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: 'Enter a valid email address.' });
  }
  const result = await requestPasswordReset(parsed.data.email);
  return res.json({
    ok: true,
    emailDelivered: result.emailDelivered,
    message: result.emailDelivered
      ? 'If an account matches that email, reset instructions have been sent.'
      : 'Reset token recorded, but outbound email delivery requires RESEND_API_KEY in server configuration.',
  });
});

app.post('/api/auth/reset-password', authLimiter, (req, res) => {
  const parsed = z
    .object({ token: z.string().min(10).max(256), password: z.string().min(8).max(128) })
    .safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: 'Provide a valid reset token and password (min 8 chars).' });
  }
  try {
    consumePasswordReset(parsed.data.token, parsed.data.password);
    return res.json({ ok: true });
  } catch (err: any) {
    return res.status(400).json({ error: err.message || 'Invalid or expired token.' });
  }
});

app.post('/api/auth/verify-email', authLimiter, (req, res) => {
  const parsed = z.object({ token: z.string().min(10).max(256) }).safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: 'Invalid verification token.' });
  }
  try {
    consumeEmailVerification(parsed.data.token);
    return res.json({ ok: true });
  } catch (err: any) {
    return res.status(400).json({ error: err.message || 'Verification token expired.' });
  }
});

app.post('/api/auth/resend-verification', requireAuth, authLimiter, async (req: AuthRequest, res) => {
  try {
    const result = await resendVerificationEmail(req.auth!.userId);
    return res.json({
      ok: true,
      emailDelivered: result.emailDelivered,
      message: result.emailDelivered
        ? 'Verification email sent.'
        : 'Email delivery provider (RESEND_API_KEY) is not configured on this server.',
    });
  } catch (err: any) {
    return res.status(400).json({ error: err.message });
  }
});

// Workspaces & Autopilot
const requireAdminRole = requireWorkspaceRole(['owner', 'admin']);
const requireEditorRole = requireWorkspaceRole(['owner', 'admin', 'editor']);

app.post('/api/workspaces', requireAuth, requireAdminRole, (req: AuthRequest, res) => {
  const parsed = z.object({ name: z.string().min(2).max(80) }).safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: 'Workspace name must be 2-80 characters.' });
  }
  try {
    const workspace = createAdditionalWorkspace(req.auth!.userId, parsed.data.name);
    return res.status(201).json({ workspace });
  } catch (err: any) {
    if (err instanceof EntitlementError) {
      return res.status(err.status).json({
        error: err.message,
        code: err.code,
        metric: err.metric,
        currentUsage: err.currentUsage,
        limit: err.limit,
        recommendedPlan: err.recommendedPlan,
      });
    }
    return res.status(400).json({ error: err.message });
  }
});

app.get('/api/workspaces/autopilot', requireAuth, (req: AuthRequest, res) => {
  return res.json(getAutopilotConfig(req.auth!.workspaceId));
});

app.post('/api/workspaces/autopilot', requireAuth, requireAdminRole, (req: AuthRequest, res) => {
  const parsed = z
    .object({
      enabled: z.boolean(),
      rules: z.record(z.string(), z.unknown()).optional(),
    })
    .safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: 'Invalid autopilot configuration.' });
  }
  try {
    const config = saveAutopilotConfig({
      workspaceId: req.auth!.workspaceId,
      userId: req.auth!.userId,
      enabled: parsed.data.enabled,
      rules: (parsed.data.rules || {}) as any,
    });
    return res.json(config);
  } catch (err: any) {
    if (err instanceof EntitlementError) {
      return res.status(err.status).json({
        error: err.message,
        code: err.code,
        metric: err.metric,
        recommendedPlan: err.recommendedPlan,
      });
    }
    return res.status(400).json({ error: err.message });
  }
});

app.post('/api/workspaces/autopilot/emergency-pause', requireAuth, requireAdminRole, (req: AuthRequest, res) => {
  emergencyPauseAutopilot(req.auth!.workspaceId, req.auth!.userId);
  return res.json(getAutopilotConfig(req.auth!.workspaceId));
});

app.post('/api/workspaces/autopilot/run', requireAuth, requireAdminRole, (req: AuthRequest, res) => {
  try {
    const result = runAutopilotPipeline(req.auth!.workspaceId, req.auth!.userId);
    return res.json(result);
  } catch (err: any) {
    if (err instanceof EntitlementError) {
      return res.status(err.status).json({
        error: err.message,
        code: err.code,
        recommendedPlan: err.recommendedPlan,
      });
    }
    return res.status(400).json({ error: err.message });
  }
});

// Onboarding & Creator DNA
const creatorDnaUpdateSchema = z.object({
  creatorType: z.string().max(80).optional(),
  contentCategories: z.array(z.string().max(60)).max(15).optional(),
  audienceDescription: z.string().max(500).optional(),
  targetAgeGroup: z.string().max(60).optional(),
  contentLanguage: z.string().max(60).optional(),
  targetCountries: z.array(z.string().max(80)).max(30).optional(),
  creativeStyle: z.string().max(80).optional(),
  targetPlatforms: z.array(z.string().max(60)).max(10).optional(),
  brandName: z.string().max(120).optional(),
  preferredColors: z.array(z.string().regex(/^#[0-9a-fA-F]{3,8}$/)).max(6).optional(),
  captionStyle: z.string().max(80).optional(),
  typography: z.string().max(80).optional(),
  toneOfVoice: z.string().max(160).optional(),
  wordsToAvoid: z.array(z.string().max(60)).max(40).optional(),
  contentRestrictions: z.string().max(500).optional(),
  preferredDuration: z.string().max(40).optional(),
  publishingFrequency: z.string().max(40).optional(),
  onboardingStep: z.number().int().min(1).max(8).optional(),
  onboardingCompleted: z.boolean().optional(),
});

app.put('/api/creator-dna', requireAuth, requireEditorRole, (req: AuthRequest, res) => {
  const parsed = creatorDnaUpdateSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid Creator DNA fields.' });
  }
  try {
    const updated = updateCreatorDnaAndOnboarding(req.auth!.userId, req.auth!.workspaceId, parsed.data);
    return res.json(updated);
  } catch (err: any) {
    return res.status(400).json({ error: err.message });
  }
});

app.post('/api/creator-dna/logo', requireAuth, requireEditorRole, logoUpload.single('logo'), (req: AuthRequest, res) => {
  if (!req.file) {
    return res.status(400).json({ error: 'Logo image file is required.' });
  }
  try {
    const updated = updateCreatorDnaAndOnboarding(req.auth!.userId, req.auth!.workspaceId, {
      logoStorageKey: req.file.filename,
    });
    return res.json(updated);
  } catch (err: any) {
    return res.status(400).json({ error: err.message });
  }
});

app.post('/api/creator-dna/learn', requireAuth, requireEditorRole, (req: AuthRequest, res) => {
  try {
    const result = learnAdaptiveCreatorDna(req.auth!.workspaceId, req.auth!.userId);
    return res.json(result);
  } catch (err: any) {
    return res.status(400).json({ error: err.message || 'Unable to learn adaptive Creator DNA.' });
  }
});

app.post('/api/creator-dna/reset-learned', requireAuth, requireEditorRole, (req: AuthRequest, res) => {
  try {
    const updated = resetLearnedCreatorDna(req.auth!.workspaceId, req.auth!.userId);
    return res.json({ creatorDna: updated });
  } catch (err: any) {
    return res.status(400).json({ error: err.message || 'Unable to reset learned Creator DNA.' });
  }
});

// Projects & Media Ingestion
app.get('/api/projects', requireAuth, (req: AuthRequest, res) => {
  return res.json({ projects: listProjects(req.auth!.workspaceId) });
});

app.post('/api/projects', requireAuth, requireEditorRole, (req: AuthRequest, res) => {
  const parsed = z
    .object({
      title: z.string().min(1).max(140),
      description: z.string().max(500).optional(),
    })
    .safeParse(req.body);

  if (!parsed.success) {
    return res.status(400).json({ error: 'Project title is required.' });
  }

  const project = createProject({
    workspaceId: req.auth!.workspaceId,
    userId: req.auth!.userId,
    title: parsed.data.title,
    description: parsed.data.description,
  });
  return res.status(201).json({ project });
});

// One-step Drag & Drop CTA: creates project + ingests video + generates thumbnail + queues transcription + AI clip discovery
app.post(
  '/api/projects/ingest-upload',
  requireAuth,
  requireEditorRole,
  videoUpload.single('video'),
  async (req: AuthRequest, res) => {
    if (!req.file) {
      return res.status(400).json({ error: 'Video file is required.' });
    }
    const rightsConfirmed = req.body?.rightsConfirmed === 'true' || req.body?.rightsConfirmed === true;
    if (!rightsConfirmed) {
      try {
        if (fs.existsSync(req.file.path)) fs.unlinkSync(req.file.path);
      } catch {
        // ignore
      }
      return res.status(400).json({
        error: 'Confirm that you own or hold permission to edit and publish this video before uploading.',
      });
    }
    try {
      const baseTitle = path.parse(req.file.originalname).name.replace(/[_-]+/g, ' ').trim() || 'Uploaded Video';
      const title = typeof req.body?.title === 'string' && req.body.title.trim() ? req.body.title.trim() : baseTitle;
      const project = createProject({
        workspaceId: req.auth!.workspaceId,
        userId: req.auth!.userId,
        title,
        description: 'Created via direct video ingest pipeline',
      });
      const { sourceVideo, transcriptionJobId } = await attachSourceVideo({
        projectId: project.id,
        workspaceId: req.auth!.workspaceId,
        userId: req.auth!.userId,
        fileName: req.file.originalname,
        storageKey: req.file.filename,
        mimeType: req.file.mimetype,
        fileSizeBytes: req.file.size,
        autoTranscribe: true,
        rightsConfirmed: true,
      });
      return res.status(201).json({ project, sourceVideo, transcriptionJobId });
    } catch (err: any) {
      if (err instanceof EntitlementError) {
        return res.status(err.status).json({
          error: err.message,
          code: err.code,
          metric: err.metric,
          currentUsage: err.currentUsage,
          limit: err.limit,
          recommendedPlan: err.recommendedPlan,
        });
      }
      return res.status(400).json({ error: err.message || 'Video ingestion failed.' });
    }
  }
);

// Resumable Chunked Video Upload Sessions
const discoveryConfigSchema = z
  .object({
    durationPreset: z.enum(['15-30s', '30-45s', '45-60s', '60-90s']).optional(),
    maxClips: z.number().int().min(1).max(20).optional(),
    contentCategory: z.string().max(60).optional(),
    styleMode: z.string().max(60).optional(),
    strictness: z.enum(['strict', 'exploratory']).optional(),
    language: z.string().max(40).optional(),
  })
  .optional();

app.post('/api/uploads/sessions', requireAuth, requireEditorRole, (req: AuthRequest, res) => {
  const parsed = z
    .object({
      projectId: z.string().min(1).nullable().optional(),
      title: z.string().max(140).optional(),
      fileName: z.string().min(1).max(240),
      mimeType: z.string().min(1).max(120),
      fileSizeBytes: z.number().int().positive(),
      chunkSizeBytes: z.number().int().min(256 * 1024).max(10 * 1024 * 1024).optional(),
      contentHash: z.string().max(128).nullable().optional(),
      allowDuplicate: z.boolean().optional(),
      rightsConfirmed: z.boolean().optional(),
      discoveryConfig: discoveryConfigSchema,
    })
    .safeParse(req.body);

  if (!parsed.success) {
    return res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid upload session parameters.' });
  }
  if (!parsed.data.rightsConfirmed) {
    return res.status(400).json({
      error: 'Confirm that you own or hold permission to edit and publish this video before uploading.',
    });
  }

  try {
    const result = createUploadSession({
      workspaceId: req.auth!.workspaceId,
      userId: req.auth!.userId,
      ...parsed.data,
      rightsConfirmed: true,
    });
    return res.status(result.duplicateFound ? 200 : 201).json(result);
  } catch (err: any) {
    if (err instanceof EntitlementError) {
      return res.status(err.status).json({
        error: err.message,
        code: err.code,
        metric: err.metric,
        currentUsage: err.currentUsage,
        limit: err.limit,
        recommendedPlan: err.recommendedPlan,
      });
    }
    return res.status(400).json({ error: err.message || 'Unable to create upload session.' });
  }
});

app.get('/api/uploads/sessions', requireAuth, (req: AuthRequest, res) => {
  return res.json({ sessions: listUploadSessions(req.auth!.workspaceId) });
});

app.get('/api/uploads/sessions/:sessionId', requireAuth, (req: AuthRequest, res) => {
  const session = getUploadSession(String(req.params.sessionId), req.auth!.workspaceId);
  if (!session) return res.status(404).json({ error: 'Upload session not found.' });
  return res.json({ session });
});

app.put(
  '/api/uploads/sessions/:sessionId/chunk',
  requireAuth,
  requireEditorRole,
  express.raw({ type: 'application/octet-stream', limit: '16mb' }),
  (req: AuthRequest, res) => {
    const idxRaw = req.query.chunkIndex ?? req.headers['x-chunk-index'];
    const chunkIndex = Number(idxRaw);
    if (!Number.isInteger(chunkIndex) || chunkIndex < 0) {
      return res.status(400).json({ error: 'Valid chunkIndex query parameter or x-chunk-index header is required.' });
    }
    const buffer = Buffer.isBuffer(req.body) ? req.body : Buffer.from([]);
    try {
      const session = receiveUploadChunk({
        sessionId: String(req.params.sessionId),
        workspaceId: req.auth!.workspaceId,
        chunkIndex,
        buffer,
      });
      return res.json({ session });
    } catch (err: any) {
      return res.status(400).json({ error: err.message || 'Failed to store upload chunk.' });
    }
  }
);

app.post('/api/uploads/sessions/:sessionId/complete', requireAuth, requireEditorRole, async (req: AuthRequest, res) => {
  const parsed = z
    .object({
      autoTranscribe: z.boolean().optional(),
      allowDuplicate: z.boolean().optional(),
      discoveryConfig: discoveryConfigSchema,
    })
    .safeParse(req.body || {});
  if (!parsed.success) {
    return res.status(400).json({ error: 'Invalid completion payload.' });
  }
  try {
    const result = await completeUploadSession({
      sessionId: String(req.params.sessionId),
      workspaceId: req.auth!.workspaceId,
      userId: req.auth!.userId,
      autoTranscribe: parsed.data.autoTranscribe,
      allowDuplicate: parsed.data.allowDuplicate,
      discoveryConfig: parsed.data.discoveryConfig,
    });
    return res.status(201).json(result);
  } catch (err: any) {
    if (err instanceof EntitlementError) {
      return res.status(err.status).json({
        error: err.message,
        code: err.code,
        metric: err.metric,
        currentUsage: err.currentUsage,
        limit: err.limit,
        recommendedPlan: err.recommendedPlan,
      });
    }
    return res.status(400).json({ error: err.message || 'Unable to finalize uploaded video.' });
  }
});

app.post('/api/uploads/sessions/:sessionId/cancel', requireAuth, requireEditorRole, (req: AuthRequest, res) => {
  try {
    const session = cancelUploadSession(String(req.params.sessionId), req.auth!.workspaceId, req.auth!.userId);
    return res.json({ session });
  } catch (err: any) {
    return res.status(400).json({ error: err.message || 'Unable to cancel upload session.' });
  }
});

app.post('/api/projects/import-youtube', requireAuth, (_req, res) => {
  const hasGoogle = Boolean(process.env.GOOGLE_CLIENT_ID?.trim() && process.env.GOOGLE_CLIENT_SECRET?.trim());
  if (!hasGoogle) {
    return res.status(503).json({
      error:
        'Authorized YouTube import requires GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET with YouTube OAuth permissions configured on the server.',
      configured: false,
    });
  }
  return res.status(501).json({
    error: 'Connect your Google/YouTube account via Connected Accounts before importing.',
  });
});

app.get('/api/projects/:projectId', requireAuth, (req: AuthRequest, res) => {
  const detail = getProjectDetail(String(req.params.projectId), req.auth!.workspaceId);
  if (!detail) {
    return res.status(404).json({ error: 'Project not found.' });
  }
  return res.json(detail);
});

app.post(
  '/api/projects/:projectId/video',
  requireAuth,
  requireEditorRole,
  videoUpload.single('video'),
  async (req: AuthRequest, res) => {
    if (!req.file) {
      return res.status(400).json({ error: 'Video file is required.' });
    }
    const rightsConfirmed = req.body?.rightsConfirmed === 'true' || req.body?.rightsConfirmed === true;
    if (!rightsConfirmed) {
      try {
        if (fs.existsSync(req.file.path)) fs.unlinkSync(req.file.path);
      } catch {
        // ignore
      }
      return res.status(400).json({
        error: 'Confirm that you own or hold permission to edit and publish this video before uploading.',
      });
    }
    const autoTranscribe = req.body?.autoTranscribe !== 'false';
    try {
      const result = await attachSourceVideo({
        projectId: String(req.params.projectId),
        workspaceId: req.auth!.workspaceId,
        userId: req.auth!.userId,
        fileName: req.file.originalname,
        storageKey: req.file.filename,
        mimeType: req.file.mimetype,
        fileSizeBytes: req.file.size,
        autoTranscribe,
        rightsConfirmed: true,
      });
      return res.status(201).json(result);
    } catch (err: any) {
      if (err instanceof EntitlementError) {
        return res.status(err.status).json({
          error: err.message,
          code: err.code,
          metric: err.metric,
          currentUsage: err.currentUsage,
          limit: err.limit,
          recommendedPlan: err.recommendedPlan,
        });
      }
      return res.status(400).json({ error: err.message || 'Failed to attach source video.' });
    }
  }
);

app.delete('/api/projects/:projectId', requireAuth, requireAdminRole, async (req: AuthRequest, res) => {
  try {
    const out = await deleteProject(String(req.params.projectId), req.auth!.workspaceId, req.auth!.userId);
    return res.json(out);
  } catch (err: any) {
    return res.status(404).json({ error: err.message || 'Unable to delete project.' });
  }
});

app.delete('/api/source-videos/:sourceVideoId', requireAuth, requireEditorRole, async (req: AuthRequest, res) => {
  try {
    const out = await deleteSourceVideo(
      String(req.params.sourceVideoId),
      req.auth!.workspaceId,
      req.auth!.userId
    );
    return res.json(out);
  } catch (err: any) {
    return res.status(404).json({ error: err.message || 'Unable to delete source video.' });
  }
});

app.post('/api/projects/:projectId/analyze', requireAuth, requireEditorRole, aiLimiter, (req: AuthRequest, res) => {
  const parsed = z
    .object({
      transcriptText: z.string().min(30, 'Provide at least 30 characters of transcript text.').max(250000),
      language: z.string().max(32).optional(),
      discoveryConfig: discoveryConfigSchema,
    })
    .safeParse(req.body);

  if (!parsed.success) {
    return res.status(400).json({ error: parsed.error.issues[0]?.message || 'Valid transcript text is required.' });
  }

  try {
    const result = saveTranscriptAndAnalyze({
      projectId: String(req.params.projectId),
      workspaceId: req.auth!.workspaceId,
      userId: req.auth!.userId,
      transcriptText: parsed.data.transcriptText,
      language: parsed.data.language,
      discoveryConfig: parsed.data.discoveryConfig,
    });
    return res.status(202).json(result);
  } catch (err: any) {
    if (err instanceof EntitlementError) {
      return res.status(err.status).json({
        error: err.message,
        code: err.code,
        metric: err.metric,
        currentUsage: err.currentUsage,
        limit: err.limit,
        recommendedPlan: err.recommendedPlan,
      });
    }
    return res.status(400).json({ error: err.message });
  }
});

app.post('/api/candidates/:candidateId/accept', requireAuth, requireEditorRole, (req: AuthRequest, res) => {
  try {
    const clip = acceptCandidateAsClip({
      candidateId: String(req.params.candidateId),
      workspaceId: req.auth!.workspaceId,
      userId: req.auth!.userId,
    });
    return res.status(201).json({ clip });
  } catch (err: any) {
    return res.status(400).json({ error: err.message });
  }
});

app.post('/api/candidates/:candidateId/dismiss', requireAuth, requireEditorRole, (req: AuthRequest, res) => {
  dismissCandidate(String(req.params.candidateId), req.auth!.workspaceId);
  return res.json({ ok: true });
});

app.post('/api/candidates/:candidateId/feedback', requireAuth, requireEditorRole, (req: AuthRequest, res) => {
  const parsed = z
    .object({
      feedback: z.enum(['useful', 'not_useful']),
      note: z.string().max(400).optional(),
    })
    .safeParse(req.body || {});
  if (!parsed.success) {
    return res.status(400).json({ error: 'Valid feedback ("useful" or "not_useful") is required.' });
  }
  try {
    const candidate = submitCandidateFeedback({
      candidateId: String(req.params.candidateId),
      workspaceId: req.auth!.workspaceId,
      userId: req.auth!.userId,
      feedback: parsed.data.feedback,
      note: parsed.data.note,
    });
    return res.json({ candidate });
  } catch (err: any) {
    return res.status(400).json({ error: err.message });
  }
});

app.post('/api/candidates/:candidateId/improve', requireAuth, requireEditorRole, aiLimiter, async (req: AuthRequest, res) => {
  try {
    const out = await improveCandidateFromSuggestions({
      candidateId: String(req.params.candidateId),
      workspaceId: req.auth!.workspaceId,
      userId: req.auth!.userId,
    });
    return res.json(out);
  } catch (err: any) {
    return res.status(400).json({ error: err.message || 'Unable to improve candidate.' });
  }
});

app.get('/api/studio/music-library', requireAuth, (req: AuthRequest, res) => {
  try {
    return res.json({ tracks: getStudioMusicLibrary(req.auth!.workspaceId) });
  } catch (err: any) {
    return res.status(400).json({ error: err.message || 'Unable to load music library.' });
  }
});

app.get('/api/clips', requireAuth, (req: AuthRequest, res) => {
  return res.json({ clips: listWorkspaceClips(req.auth!.workspaceId) });
});

app.patch('/api/clips/:clipId', requireAuth, requireEditorRole, (req: AuthRequest, res) => {
  const parsed = z
    .object({
      title: z.string().min(1).max(140).optional(),
      description: z.string().max(1000).optional(),
      startSeconds: z.number().min(0).max(86400).optional(),
      endSeconds: z.number().min(1).max(86400).optional(),
      aspectRatio: z.enum(['9:16', '1:1', '16:9', '4:5']).optional(),
      captionStyle: z.string().max(80).optional(),
      studioConfig: z.any().optional(),
    })
    .safeParse(req.body);

  if (!parsed.success) {
    return res.status(400).json({ error: 'Invalid clip update parameters.' });
  }

  try {
    const clip = updateClipAndLogEdit({
      clipId: String(req.params.clipId),
      workspaceId: req.auth!.workspaceId,
      userId: req.auth!.userId,
      ...parsed.data,
    });
    return res.json({ clip });
  } catch (err: any) {
    return res.status(400).json({ error: err.message });
  }
});

app.post('/api/clips/:clipId/broll-suggestions', requireAuth, requireEditorRole, aiLimiter, async (req: AuthRequest, res) => {
  try {
    const allClips = listWorkspaceClips(req.auth!.workspaceId);
    const clip = allClips.find((c) => c.id === String(req.params.clipId));
    if (!clip) return res.status(404).json({ error: 'Clip not found.' });
    const bundle = getCreatorSessionBundle(req.auth!.userId, req.auth!.workspaceId);
    if (!bundle) return res.status(404).json({ error: 'Creator DNA not found.' });

    const suggestions = await generateBrollSuggestionsForClip({ clip, creatorDna: bundle.creatorDna });
    const nextConfig = { ...clip.studioConfig, brollSuggestions: suggestions };
    const updated = updateClipAndLogEdit({
      clipId: clip.id,
      workspaceId: req.auth!.workspaceId,
      userId: req.auth!.userId,
      studioConfig: nextConfig,
    });
    return res.json({ clip: updated, suggestions });
  } catch (err: any) {
    return res.status(400).json({ error: err.message || 'Unable to generate B-roll suggestions.' });
  }
});

app.post(
  '/api/clips/:clipId/broll-asset',
  requireAuth,
  requireEditorRole,
  brollUpload.single('asset'),
  (req: AuthRequest, res) => {
    if (!req.file) {
      return res.status(400).json({ error: 'B-roll media file is required.' });
    }
    return res.status(201).json({
      fileName: req.file.originalname,
      storageKey: req.file.filename,
    });
  }
);

app.post(
  '/api/clips/:clipId/music-asset',
  requireAuth,
  requireEditorRole,
  musicUpload.single('music'),
  (req: AuthRequest, res) => {
    if (!req.file) {
      return res.status(400).json({ error: 'Background music audio file is required.' });
    }
    return res.status(201).json({
      fileName: req.file.originalname,
      storageKey: req.file.filename,
    });
  }
);

app.post('/api/clips/:clipId/render', requireAuth, requireEditorRole, (req: AuthRequest, res) => {
  try {
    const jobId = triggerClipRender(String(req.params.clipId), req.auth!.workspaceId, req.auth!.userId);
    return res.status(202).json({ jobId });
  } catch (err: any) {
    if (err instanceof EntitlementError) {
      return res.status(err.status).json({
        error: err.message,
        code: err.code,
        metric: err.metric,
        currentUsage: err.currentUsage,
        limit: err.limit,
        recommendedPlan: err.recommendedPlan,
      });
    }
    return res.status(400).json({ error: err.message });
  }
});

app.delete('/api/clips/:clipId', requireAuth, requireEditorRole, async (req: AuthRequest, res) => {
  try {
    const out = await deleteClip(String(req.params.clipId), req.auth!.workspaceId, req.auth!.userId);
    return res.json(out);
  } catch (err: any) {
    return res.status(404).json({ error: err.message || 'Unable to delete clip.' });
  }
});

app.get('/api/clips/:clipId/variations', requireAuth, (req: AuthRequest, res) => {
  try {
    const variations = listClipVariations(String(req.params.clipId), req.auth!.workspaceId);
    return res.json({ variations });
  } catch (err: any) {
    return res.status(400).json({ error: err.message || 'Unable to load clip variations.' });
  }
});

app.post('/api/clips/:clipId/variations', requireAuth, requireEditorRole, aiLimiter, async (req: AuthRequest, res) => {
  try {
    const variations = await generateClipVariations({
      clipId: String(req.params.clipId),
      workspaceId: req.auth!.workspaceId,
      userId: req.auth!.userId,
    });
    return res.status(201).json({ variations });
  } catch (err: any) {
    return res.status(400).json({ error: err.message || 'Unable to generate clip variations.' });
  }
});

app.post('/api/clips/variations/:variationId/select', requireAuth, requireEditorRole, (req: AuthRequest, res) => {
  try {
    const result = selectClipVariation({
      variationId: String(req.params.variationId),
      workspaceId: req.auth!.workspaceId,
      userId: req.auth!.userId,
    });
    return res.json(result);
  } catch (err: any) {
    return res.status(400).json({ error: err.message || 'Unable to apply clip variation.' });
  }
});

app.get('/api/jobs', requireAuth, (req: AuthRequest, res) => {
  return res.json({ jobs: listWorkspaceJobs(req.auth!.workspaceId) });
});

app.get('/api/jobs/dead-letter', requireAuth, (req: AuthRequest, res) => {
  return res.json({ deadLetterJobs: listDeadLetterJobs(req.auth!.workspaceId) });
});

app.post('/api/jobs/dead-letter/:dlqId/requeue', requireAuth, requireEditorRole, (req: AuthRequest, res) => {
  try {
    const jobId = requeueDeadLetterJob(String(req.params.dlqId), req.auth!.workspaceId, req.auth!.userId);
    return res.status(201).json({ jobId });
  } catch (err: any) {
    return res.status(400).json({ error: err.message });
  }
});

app.post('/api/jobs/:jobId/retry', requireAuth, requireEditorRole, (req: AuthRequest, res) => {
  try {
    retryJob(String(req.params.jobId), req.auth!.workspaceId, req.auth!.userId);
    return res.json({ ok: true });
  } catch (err: any) {
    return res.status(400).json({ error: err.message });
  }
});

app.post('/api/jobs/:jobId/cancel', requireAuth, requireEditorRole, (req: AuthRequest, res) => {
  try {
    cancelJob(String(req.params.jobId), req.auth!.workspaceId, req.auth!.userId);
    return res.json({ ok: true });
  } catch (err: any) {
    return res.status(400).json({ error: err.message });
  }
});

app.get('/api/workspace/telemetry', requireAuth, (req: AuthRequest, res) => {
  return res.json(getWorkspaceTelemetry(req.auth!.workspaceId, req.auth!.userId));
});

app.post('/api/notifications/read-all', requireAuth, (req: AuthRequest, res) => {
  const updated = markAllNotificationsRead(req.auth!.userId);
  return res.json({ ok: true, updated });
});

app.post('/api/notifications/:notificationId/read', requireAuth, (req: AuthRequest, res) => {
  const db = getDb();
  db.prepare('UPDATE notifications SET read_at = ? WHERE id = ? AND user_id = ?').run(
    new Date().toISOString(),
    String(req.params.notificationId),
    req.auth!.userId
  );
  return res.json({ ok: true });
});

// Billing & Entitlements (Prompt 09)
app.get('/api/billing/entitlements', requireAuth, (req: AuthRequest, res) => {
  return res.json(getWorkspaceEntitlementState(req.auth!.workspaceId));
});

app.get('/api/billing/invoices', requireAuth, async (req: AuthRequest, res) => {
  try {
    const invoices = await listWorkspaceInvoices(req.auth!.workspaceId);
    return res.json({ invoices });
  } catch (err: any) {
    return res.status(500).json({ error: err.message || 'Unable to load workspace invoices.' });
  }
});

app.get('/api/billing/ledger', requireAuth, (req: AuthRequest, res) => {
  const month = typeof req.query.month === 'string' ? req.query.month : undefined;
  return res.json({ ledger: getWorkspaceUsageLedger(req.auth!.workspaceId, month) });
});

app.post('/api/billing/checkout', requireAuth, requireAdminRole, async (req: AuthRequest, res) => {
  const parsed = z
    .object({ targetTier: z.enum(['creator', 'pro', 'agency']).default('creator') })
    .safeParse(req.body || {});
  const targetTier = (parsed.success ? parsed.data.targetTier : 'creator') as Exclude<PlanTier, 'free'>;
  try {
    const out = await createStripeCheckoutSession({
      workspaceId: req.auth!.workspaceId,
      userId: req.auth!.userId,
      userEmail: req.auth!.email,
      targetTier,
    });
    return res.json(out);
  } catch (err: any) {
    const status = process.env.STRIPE_SECRET_KEY?.trim() ? 400 : 503;
    return res.status(status).json({ error: err.message, configured: Boolean(process.env.STRIPE_SECRET_KEY?.trim()) });
  }
});

app.post('/api/billing/reconcile', requireAuth, requireAdminRole, async (req: AuthRequest, res) => {
  const parsed = z.object({ sessionId: z.string().min(8).max(200) }).safeParse(req.body || {});
  if (!parsed.success) {
    return res.status(400).json({ error: 'Valid Stripe checkout sessionId is required.' });
  }
  try {
    const out = await reconcileCheckoutSession({
      workspaceId: req.auth!.workspaceId,
      userId: req.auth!.userId,
      sessionId: parsed.data.sessionId,
    });
    return res.json({ ...out, entitlement: getWorkspaceEntitlementState(req.auth!.workspaceId) });
  } catch (err: any) {
    const status = process.env.STRIPE_SECRET_KEY?.trim() ? 400 : 503;
    return res.status(status).json({ error: err.message });
  }
});

app.post('/api/billing/portal', requireAuth, requireAdminRole, async (req: AuthRequest, res) => {
  try {
    const out = await createStripePortalSession(req.auth!.workspaceId);
    return res.json(out);
  } catch (err: any) {
    const status = process.env.STRIPE_SECRET_KEY?.trim() ? 400 : 503;
    return res.status(status).json({ error: err.message, configured: Boolean(process.env.STRIPE_SECRET_KEY?.trim()) });
  }
});

app.post('/api/billing/cancel', requireAuth, requireAdminRole, async (req: AuthRequest, res) => {
  try {
    await cancelWorkspaceSubscription(req.auth!.workspaceId, req.auth!.userId);
    return res.json({ ok: true });
  } catch (err: any) {
    const status = process.env.STRIPE_SECRET_KEY?.trim() ? 400 : 503;
    return res.status(status).json({ error: err.message });
  }
});

app.post('/api/billing/restore', requireAuth, requireAdminRole, async (req: AuthRequest, res) => {
  try {
    await restoreWorkspaceSubscription(req.auth!.workspaceId, req.auth!.userId);
    return res.json({ ok: true, entitlement: getWorkspaceEntitlementState(req.auth!.workspaceId) });
  } catch (err: any) {
    const status = process.env.STRIPE_SECRET_KEY?.trim() ? 400 : 503;
    return res.status(status).json({ error: err.message });
  }
});

app.post('/api/billing/change-plan', requireAuth, requireAdminRole, async (req: AuthRequest, res) => {
  const parsed = z.object({ targetTier: z.enum(['creator', 'pro', 'agency']) }).safeParse(req.body || {});
  if (!parsed.success) {
    return res.status(400).json({ error: 'Valid targetTier (creator, pro, or agency) is required.' });
  }
  try {
    const result = await changeWorkspacePlan({
      workspaceId: req.auth!.workspaceId,
      userId: req.auth!.userId,
      userEmail: req.auth!.email,
      targetTier: parsed.data.targetTier,
    });
    return res.json({ ...result, entitlement: getWorkspaceEntitlementState(req.auth!.workspaceId) });
  } catch (err: any) {
    const status = process.env.STRIPE_SECRET_KEY?.trim() ? 400 : 503;
    return res.status(status).json({ error: err.message });
  }
});

// Social Distribution & OAuth (Prompt 07)
app.get('/api/social/platforms', requireAuth, (req: AuthRequest, res) => {
  return res.json({
    platforms: getPlatformOAuthMatrix(),
    capabilities: getPlatformCapabilityRegistry(),
    accounts: listSocialAccounts(req.auth!.workspaceId),
    callbackBaseUrl: `${getPublicAppUrl()}/api/social/oauth/callback`,
  });
});

app.get('/api/social/oauth/url/:platform', requireAuth, requireAdminRole, (req: AuthRequest, res) => {
  const platform = String(req.params.platform) as SocialPlatformKey;
  try {
    const result = buildSocialOAuthAuthorizeUrl({
      platform,
      workspaceId: req.auth!.workspaceId,
      userId: req.auth!.userId,
    });
    return res.json(result);
  } catch (err: any) {
    if (err instanceof EntitlementError) {
      return res.status(err.status).json({
        error: err.message,
        code: err.code,
        recommendedPlan: err.recommendedPlan,
      });
    }
    return res.status(503).json({ error: err.message, configured: false });
  }
});

const oauthCallbackHandler = async (req: express.Request, res: express.Response) => {
  const platform = String(req.params.platform) as SocialPlatformKey;
  const code = typeof req.query.code === 'string' ? req.query.code : '';
  const state = typeof req.query.state === 'string' ? req.query.state : '';
  const oauthError = typeof req.query.error === 'string' ? req.query.error : '';

  if (oauthError) {
    const payload = JSON.stringify({ type: 'OAUTH_AUTH_ERROR', platform, error: oauthError });
    return res.send(
      `<!doctype html><html><body><script>if(window.opener){window.opener.postMessage(${payload},window.location.origin);window.close();}</script><p>Authorization cancelled or denied.</p></body></html>`
    );
  }

  try {
    const result = await completeSocialOAuthCallback({ platform, code, state });
    const payload = JSON.stringify({ type: 'OAUTH_AUTH_SUCCESS', platform: result.platform, handle: result.handle });
    return res.send(
      `<!doctype html><html><body><script>if(window.opener){window.opener.postMessage(${payload},window.location.origin);window.close();}else{window.location.href='/app/accounts';}</script><p>Account connected. Closing window...</p></body></html>`
    );
  } catch (err: any) {
    const payload = JSON.stringify({ type: 'OAUTH_AUTH_ERROR', platform, error: err.message || 'OAuth failed' });
    return res.status(400).send(
      `<!doctype html><html><body><script>if(window.opener){window.opener.postMessage(${payload},window.location.origin);window.close();}</script><p>OAuth connection error.</p></body></html>`
    );
  }
};

app.get(['/api/social/oauth/callback/:platform', '/api/social/oauth/callback/:platform/'], oauthCallbackHandler);

app.post('/api/social/connect/:platform', requireAuth, requireAdminRole, (req: AuthRequest, res) => {
  const platform = String(req.params.platform) as SocialPlatformKey;
  try {
    const result = buildSocialOAuthAuthorizeUrl({
      platform,
      workspaceId: req.auth!.workspaceId,
      userId: req.auth!.userId,
    });
    return res.json(result);
  } catch (err: any) {
    const status = err instanceof EntitlementError ? err.status : 503;
    return res.status(status).json({ error: err.message, configured: false });
  }
});

app.post('/api/social/accounts/:accountId/disconnect', requireAuth, requireAdminRole, (req: AuthRequest, res) => {
  try {
    disconnectSocialAccount(String(req.params.accountId), req.auth!.workspaceId, req.auth!.userId);
    return res.json({ ok: true });
  } catch (err: any) {
    return res.status(400).json({ error: err.message });
  }
});

app.delete('/api/social/accounts/:accountId', requireAuth, requireAdminRole, (req: AuthRequest, res) => {
  try {
    const out = hardDeleteSocialAccount(
      String(req.params.accountId),
      req.auth!.workspaceId,
      req.auth!.userId
    );
    return res.json(out);
  } catch (err: any) {
    return res.status(404).json({ error: err.message || 'Unable to delete social account.' });
  }
});

app.post('/api/social/accounts/:accountId/refresh', requireAuth, requireAdminRole, async (req: AuthRequest, res) => {
  try {
    const account = await refreshSocialAccountToken(
      String(req.params.accountId),
      req.auth!.workspaceId,
      req.auth!.userId
    );
    return res.json({ account });
  } catch (err: any) {
    return res.status(400).json({ error: err.message });
  }
});

app.get('/api/distribution/posts', requireAuth, (req: AuthRequest, res) => {
  return res.json({
    scheduledPosts: listScheduledPosts(req.auth!.workspaceId),
    publishedPosts: listPublishedPosts(req.auth!.workspaceId),
  });
});

app.post('/api/distribution/posts', requireAuth, requireEditorRole, (req: AuthRequest, res) => {
  const parsed = z
    .object({
      clipId: z.string().min(1),
      platform: z.enum(['youtube', 'instagram', 'tiktok', 'linkedin', 'facebook']),
      socialAccountId: z.string().nullable().optional(),
      title: z.string().min(1).max(160),
      description: z.string().max(4000).default(''),
      hashtags: z.string().max(600).default(''),
      scheduledFor: z.string().optional(),
      mode: z.enum(['draft', 'schedule', 'publish_now']),
      idempotencyKey: z.string().max(128).optional(),
    })
    .safeParse(req.body);

  if (!parsed.success) {
    return res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid post parameters.' });
  }

  try {
    const post = createOrSchedulePost({
      workspaceId: req.auth!.workspaceId,
      userId: req.auth!.userId,
      ...parsed.data,
    });
    return res.status(201).json({ post });
  } catch (err: any) {
    return res.status(400).json({ error: err.message });
  }
});

app.patch('/api/distribution/posts/:postId', requireAuth, requireEditorRole, (req: AuthRequest, res) => {
  const parsed = z
    .object({
      title: z.string().min(1).max(160).optional(),
      description: z.string().max(4000).optional(),
      hashtags: z.string().max(600).optional(),
      scheduledFor: z.string().optional(),
      status: z.enum(['draft', 'scheduled']).optional(),
    })
    .safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: 'Invalid post update payload.' });
  }
  try {
    const post = updateScheduledPost({
      postId: String(req.params.postId),
      workspaceId: req.auth!.workspaceId,
      userId: req.auth!.userId,
      ...parsed.data,
    });
    return res.json({ post });
  } catch (err: any) {
    return res.status(400).json({ error: err.message });
  }
});

app.delete('/api/distribution/posts/:postId', requireAuth, requireEditorRole, (req: AuthRequest, res) => {
  try {
    deleteScheduledPost(String(req.params.postId), req.auth!.workspaceId, req.auth!.userId);
    return res.json({ ok: true });
  } catch (err: any) {
    return res.status(400).json({ error: err.message });
  }
});

app.post('/api/distribution/posts/:postId/cancel', requireAuth, requireEditorRole, (req: AuthRequest, res) => {
  try {
    const post = cancelScheduledPost(String(req.params.postId), req.auth!.workspaceId, req.auth!.userId);
    return res.json({ post });
  } catch (err: any) {
    return res.status(400).json({ error: err.message });
  }
});

app.post('/api/distribution/posts/:postId/publish-now', requireAuth, requireEditorRole, (req: AuthRequest, res) => {
  try {
    const jobId = triggerPostPublishNow(String(req.params.postId), req.auth!.workspaceId, req.auth!.userId);
    return res.status(202).json({ jobId });
  } catch (err: any) {
    return res.status(400).json({ error: err.message });
  }
});

app.get('/api/distribution/export-bundle/:clipId', requireAuth, (req: AuthRequest, res) => {
  try {
    const kit = buildManualExportKit(String(req.params.clipId), req.auth!.workspaceId);
    reserveEntitlementAndRecordUsage({
      workspaceId: req.auth!.workspaceId,
      userId: req.auth!.userId,
      action: 'download_export',
      metricName: 'downloaded_exports',
      requestedQuantity: 1,
      referenceId: String(req.params.clipId),
      description: `Manual export kit (${kit.title})`,
    });
    return res.json(kit);
  } catch (err: any) {
    if (err instanceof EntitlementError) {
      return res.status(err.status).json({
        error: err.message,
        code: err.code,
        metric: err.metric,
        currentUsage: err.currentUsage,
        limit: err.limit,
        recommendedPlan: err.recommendedPlan,
      });
    }
    return res.status(404).json({ error: err.message });
  }
});

// Analytics & Learning Loop (Prompt 08)
app.get('/api/analytics/overview', requireAuth, (req: AuthRequest, res) => {
  return res.json(getWorkspaceAnalyticsOverview(req.auth!.workspaceId));
});

app.post('/api/analytics/sync', requireAuth, async (req: AuthRequest, res) => {
  try {
    const sync = await syncYouTubeAnalyticsForWorkspace(req.auth!.workspaceId);
    const overview = getWorkspaceAnalyticsOverview(req.auth!.workspaceId);
    return res.json({ sync, overview });
  } catch (err: any) {
    return res.status(400).json({ error: err.message || 'Unable to sync platform analytics.' });
  }
});

app.post('/api/analytics/performance-insights', requireAuth, aiLimiter, async (req: AuthRequest, res) => {
  try {
    const loopResult = await generateLearningLoopInsights(req.auth!.workspaceId);
    return res.json(loopResult);
  } catch (err: any) {
    return res.status(400).json({ error: err.message || 'Unable to run performance analysis.' });
  }
});

// AI Content Coach
app.get('/api/coach/recommendations', requireAuth, (req: AuthRequest, res) => {
  return res.json({ recommendations: listCoachRecommendations(req.auth!.workspaceId) });
});

app.post('/api/coach/recommendations/generate', requireAuth, requireEditorRole, aiLimiter, async (req: AuthRequest, res) => {
  try {
    const recommendations = await generateContentCoachRecommendations({
      workspaceId: req.auth!.workspaceId,
      userId: req.auth!.userId,
    });
    return res.status(201).json({ recommendations });
  } catch (err: any) {
    return res.status(400).json({ error: err.message || 'Unable to generate Content Coach guidance.' });
  }
});

app.post('/api/coach/recommendations/:id/act', requireAuth, requireEditorRole, (req: AuthRequest, res) => {
  try {
    const result = actOnCoachRecommendation({
      recommendationId: String(req.params.id),
      workspaceId: req.auth!.workspaceId,
      userId: req.auth!.userId,
    });
    return res.status(201).json(result);
  } catch (err: any) {
    return res.status(400).json({ error: err.message || 'Unable to create project from recommendation.' });
  }
});

app.post('/api/coach/recommendations/:id/dismiss', requireAuth, requireEditorRole, (req: AuthRequest, res) => {
  try {
    const recommendation = dismissCoachRecommendation({
      recommendationId: String(req.params.id),
      workspaceId: req.auth!.workspaceId,
      userId: req.auth!.userId,
    });
    return res.json({ recommendation });
  } catch (err: any) {
    return res.status(400).json({ error: err.message || 'Unable to dismiss recommendation.' });
  }
});

// Privacy, Data Portability, Retention & Legal Takedown
app.get('/api/privacy/export', requireAuth, (req: AuthRequest, res) => {
  try {
    const bundle = exportUserDataBundle(req.auth!.userId, req.auth!.workspaceId);
    res.setHeader('Content-Disposition', `attachment; filename="loop-privacy-export-${req.auth!.workspaceId.slice(0, 8)}.json"`);
    return res.json(bundle);
  } catch (err: any) {
    return res.status(400).json({ error: err.message || 'Unable to export workspace data.' });
  }
});

app.patch('/api/workspaces/retention', requireAuth, requireAdminRole, (req: AuthRequest, res) => {
  const parsed = z.object({ retentionDays: z.number().int().min(7).max(3650) }).safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: 'Retention period must be between 7 and 3650 days.' });
  }
  const out = updateWorkspaceRetention(req.auth!.workspaceId, req.auth!.userId, parsed.data.retentionDays);
  return res.json(out);
});

app.delete('/api/workspaces/current', requireAuth, requireAdminRole, async (req: AuthRequest, res) => {
  try {
    const out = await deleteWorkspace(req.auth!.workspaceId, req.auth!.userId);
    return res.json(out);
  } catch (err: any) {
    return res.status(400).json({ error: err.message || 'Unable to delete workspace.' });
  }
});

app.delete('/api/auth/account', requireAuth, async (req: AuthRequest, res) => {
  try {
    const out = await deleteUserAccount(req.auth!.userId);
    clearSessionCookie(res, req);
    return res.json(out);
  } catch (err: any) {
    return res.status(400).json({ error: err.message || 'Unable to delete account.' });
  }
});

app.post('/api/legal/takedown', authLimiter, (req, res) => {
  const parsed = z
    .object({
      reporterName: z.string().min(2).max(120),
      reporterEmail: z.string().email().max(200),
      targetUrlOrId: z.string().min(2).max(400),
      workDescription: z.string().min(10).max(2000),
      goodFaithAttested: z.boolean(),
    })
    .safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid copyright notice fields.' });
  }
  try {
    const complaint = submitCopyrightComplaint(parsed.data);
    return res.status(201).json({ complaint });
  } catch (err: any) {
    return res.status(400).json({ error: err.message || 'Unable to record notice.' });
  }
});

// Operations, Observability & Backup Verification
app.get('/api/ops/health', requireAuth, requireAdminRole, (req: AuthRequest, res) => {
  return res.json(getOpsHealthSnapshot(req.auth!.workspaceId));
});

app.post('/api/ops/backup-verify', requireAuth, requireAdminRole, (_req: AuthRequest, res) => {
  try {
    const result = verifyAndCreateSqliteBackup();
    return res.status(result.ok ? 200 : 500).json(result);
  } catch (err: any) {
    return res.status(500).json({ error: err.message || 'Backup verification failed.' });
  }
});

function verifySignedMediaOwnership(
  resourceType: 'video' | 'render' | 'thumb' | 'broll' | 'music' | 'logo',
  storageKey: string,
  workspaceId: string
): boolean {
  const db = getDb();
  if (resourceType === 'video') {
    const row = db
      .prepare('SELECT id FROM source_videos WHERE workspace_id = ? AND storage_key = ? LIMIT 1')
      .get(workspaceId, storageKey);
    return Boolean(row);
  }
  if (resourceType === 'thumb') {
    const sv = db
      .prepare('SELECT id FROM source_videos WHERE workspace_id = ? AND thumbnail_key = ? LIMIT 1')
      .get(workspaceId, storageKey);
    if (sv) return true;
    const sp = db
      .prepare('SELECT id FROM scheduled_posts WHERE workspace_id = ? AND thumbnail_key = ? LIMIT 1')
      .get(workspaceId, storageKey);
    return Boolean(sp);
  }
  if (resourceType === 'render') {
    const cl = db
      .prepare('SELECT id FROM clips WHERE workspace_id = ? AND output_storage_key = ? LIMIT 1')
      .get(workspaceId, storageKey);
    return Boolean(cl);
  }
  if (resourceType === 'logo') {
    const dna = db
      .prepare('SELECT id FROM creator_dna WHERE workspace_id = ? AND logo_url = ? LIMIT 1')
      .get(workspaceId, storageKey);
    return Boolean(dna);
  }
  if (resourceType === 'broll') {
    const clips = db
      .prepare('SELECT studio_config FROM clips WHERE workspace_id = ?')
      .all(workspaceId) as Array<{ studio_config: string }>;
    return clips.some((c) => {
      try {
        const cfg = JSON.parse(c.studio_config || '{}') as {
          brollSuggestions?: Array<{ attachedStorageKey?: string | null }>;
        };
        return Boolean(cfg.brollSuggestions?.some((b) => path.basename(b.attachedStorageKey || '') === storageKey));
      } catch {
        return false;
      }
    });
  }
  if (resourceType === 'music') {
    const builtin = getStudioMusicLibrary(workspaceId);
    if (builtin.some((t) => path.basename(t.storageKey) === storageKey)) {
      return true;
    }
    const clips = db
      .prepare('SELECT studio_config FROM clips WHERE workspace_id = ?')
      .all(workspaceId) as Array<{ studio_config: string }>;
    return clips.some((c) => {
      try {
        const cfg = JSON.parse(c.studio_config || '{}') as { musicStorageKey?: string | null };
        return Boolean(cfg.musicStorageKey && path.basename(cfg.musicStorageKey) === storageKey);
      } catch {
        return false;
      }
    });
  }
  return false;
}

// Signed media streaming route with strict path-confinement + workspace DB ownership check
app.get('/api/media/stream/:token', (req, res) => {
  const verified = verifySignedMediaToken(String(req.params.token));
  if (!verified) {
    return res.status(403).json({ error: 'Invalid or expired media token.' });
  }

  const baseDir =
    verified.resourceType === 'video'
      ? VIDEOS_DIR
      : verified.resourceType === 'render'
        ? RENDERS_DIR
        : verified.resourceType === 'thumb'
          ? THUMBS_DIR
          : verified.resourceType === 'broll'
            ? BROLL_DIR
            : verified.resourceType === 'music'
              ? MUSIC_DIR
              : LOGOS_DIR;

  const safeName = path.basename(verified.resourceId);
  const resolved = path.resolve(baseDir, safeName);
  if (!resolved.startsWith(baseDir + path.sep)) {
    return res.status(403).json({ error: 'Invalid media path.' });
  }

  if (!verifySignedMediaOwnership(verified.resourceType, safeName, verified.workspaceId)) {
    return res.status(404).json({ error: 'Media asset is no longer available in this workspace.' });
  }

  if (!fs.existsSync(resolved)) {
    if (isR2Configured()) {
      const signedR2Url = createPresignedR2Url({
        method: 'GET',
        resourceType: verified.resourceType,
        storageKey: safeName,
        expiresInSeconds: 600,
      });
      if (signedR2Url) {
        return res.redirect(302, signedR2Url);
      }
    }
    return res.status(404).json({ error: 'Media file not found.' });
  }

  if (req.query.download === '1' && verified.resourceType === 'render') {
    const db = getDb();
    const ws = db.prepare('SELECT owner_id FROM workspaces WHERE id = ?').get(verified.workspaceId) as
      | { owner_id: string }
      | undefined;
    if (ws) {
      try {
        reserveEntitlementAndRecordUsage({
          workspaceId: verified.workspaceId,
          userId: ws.owner_id,
          action: 'download_export',
          metricName: 'downloaded_exports',
          requestedQuantity: 1,
          referenceId: safeName,
          description: `MP4 download (${safeName})`,
        });
      } catch (err: any) {
        return res.status(err.status || 402).json({ error: err.message });
      }
    }
    return res.download(resolved);
  }

  return res.sendFile(resolved);
});

app.use('/api', (err: any, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
  const status = err?.code === 'LIMIT_FILE_SIZE' ? 413 : 400;
  res.status(status).json({ error: err?.message || 'Request failed.' });
});

return app;
}

function cleanupStaleTempMedia() {
  try {
    sweepAbandonedUploadSessions();
    cleanupOrphanedWorkerTempFiles();
    void sweepExpiredRetentionData().catch(() => undefined);
    const audioCutoff = Date.now() - 1000 * 60 * 60 * 24 * 3;
    for (const file of fs.readdirSync(AUDIO_DIR)) {
      const p = path.resolve(AUDIO_DIR, path.basename(file));
      if (p.startsWith(AUDIO_DIR + path.sep) && fs.statSync(p).mtimeMs < audioCutoff) {
        fs.unlinkSync(p);
      }
    }
    const chunkCutoff = Date.now() - 1000 * 60 * 60 * 24;
    if (fs.existsSync(CHUNKS_DIR)) {
      for (const entry of fs.readdirSync(CHUNKS_DIR)) {
        const p = path.resolve(CHUNKS_DIR, path.basename(entry));
        if (p.startsWith(CHUNKS_DIR + path.sep) && fs.statSync(p).mtimeMs < chunkCutoff) {
          fs.rmSync(p, { recursive: true, force: true });
        }
      }
    }
  } catch {
    // non-fatal cleanup
  }
}

async function startServer() {
  const app = createLoopApp();
  recoverPendingJobsOnStartup();
  startDistributionScheduler();
  cleanupStaleTempMedia();
  const cleanupTimer = setInterval(cleanupStaleTempMedia, 1000 * 60 * 60 * 6);
  cleanupTimer.unref();

  const automationTimer = setInterval(() => {
    try {
      runScheduledAutopilotSweep();
    } catch {
      // non-fatal
    }
    void syncAllWorkspacesAnalytics().catch(() => undefined);
  }, 60 * 1000);
  automationTimer.unref();

  if (!isProduction) {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(process.cwd(), 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  const httpServer = app.listen(PORT, '0.0.0.0', () => {
    console.log(`LOOP server listening on http://0.0.0.0:${PORT}`);
  });

  const handleShutdown = (signal: string) => {
    logStructuredEvent({ level: 'info', event: 'server.shutdown_initiated', metadata: { signal } });
    clearInterval(cleanupTimer);
    clearInterval(automationTimer);
    stopDistributionScheduler();
    closeAllRealtimeStreams();
    stopAllWorkers();
    httpServer.close(() => {
      process.exit(0);
    });
    const forceTimer = setTimeout(() => process.exit(0), 5000);
    forceTimer.unref();
  };

  process.once('SIGTERM', () => handleShutdown('SIGTERM'));
  process.once('SIGINT', () => handleShutdown('SIGINT'));
}

if (process.env.LOOP_NO_LISTEN !== '1' && process.env.NODE_ENV !== 'test') {
  startServer().catch((err) => {
    console.error('Failed to start LOOP server:', err);
    process.exit(1);
  });
}

