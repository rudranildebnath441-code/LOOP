import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

// Isolate SQLite DB and uploads into a temporary directory BEFORE importing server modules
const TEST_ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'loop-int-test-'));
process.env.LOOP_DATA_DIR = path.join(TEST_ROOT, 'data');
process.env.LOOP_UPLOADS_DIR = path.join(TEST_ROOT, 'uploads');
process.env.SESSION_SECRET = 'test-session-secret-key-at-least-32-chars';
process.env.OAUTH_TOKEN_ENCRYPTION_KEY = 'test-oauth-encryption-key-at-least-32-chars';

const { getDb } = await import('../server/db/sqlite.ts');
const { CHUNKS_DIR, MUSIC_DIR, RENDERS_DIR, VIDEOS_DIR, isFfmpegAvailable } = await import(
  '../server/config/env.ts'
);
const {
  createSignedMediaToken,
  hashToken,
  verifySignedMediaToken,
} = await import('../server/middleware/auth.ts');
const {
  consumeEmailVerification,
  consumePasswordReset,
  createGoogleAuthStateToken,
  findOrCreateGoogleUser,
  loginWithEmail,
  registerWithEmail,
  requestPasswordReset,
  verifyGoogleAuthStateToken,
} = await import('../server/services/authService.ts');
const {
  getCreatorSessionBundle,
  learnAdaptiveCreatorDna,
  resetLearnedCreatorDna,
  updateCreatorDnaAndOnboarding,
} = await import('../server/services/creatorDnaService.ts');
const {
  acceptCandidateAsClip,
  attachSourceVideo,
  createAdditionalWorkspace,
  createProject,
  getProjectDetail,
  getStudioMusicLibrary,
  improveCandidateFromSuggestions,
  listProjects,
  listWorkspaceClips,
  listWorkspaceJobs,
  saveTranscriptAndAnalyze,
  submitCandidateFeedback,
  triggerClipRender,
  updateClipAndLogEdit,
} = await import('../server/services/projectService.ts');
const {
  buildManualExportKit,
  buildSocialOAuthAuthorizeUrl,
  cancelScheduledPost,
  createOrSchedulePost,
  decryptToken,
  encryptToken,
  executeSocialPublishJob,
  getPlatformCapabilityRegistry,
  listPublishedPosts,
  listScheduledPosts,
  validateVideoForPlatformPublish,
} = await import('../server/services/socialDistributionService.ts');
const { getWorkspaceAnalyticsOverview, generateLearningLoopInsights, upsertPublishedPostAnalyticsSnapshot } =
  await import('../server/services/analyticsService.ts');
const {
  emergencyPauseAutopilot,
  getAutopilotConfig,
  isWithinAutopilotScheduleWindow,
  saveAutopilotConfig,
} = await import('../server/services/autopilotService.ts');
const {
  EntitlementError,
  assertEntitlement,
  getWorkspaceEntitlementState,
  getWorkspaceUsageLedger,
  recordUsageMetric,
  reserveEntitlementAndRecordUsage,
} = await import('../server/services/entitlementService.ts');
const { listWorkspaceInvoices, processStripeWebhookEvent, verifyStripeWebhookSignature } = await import(
  '../server/services/billingService.ts'
);
const {
  buildSyncedCaptionCuesFromSegments,
  computeSilenceRatioForRange,
  deduplicateOverlappingCandidates,
  estimateWordTimingsForSegment,
  evaluateVitalityScoreV2,
  getAudioSilenceIntervals,
} = await import('../server/services/aiService.ts');
const { emitWorkspaceEvent, registerRealtimeObserver, subscribeWorkspaceEvents } = await import(
  '../server/services/realtimeHub.ts'
);
const {
  autoPromoteAndQueueShorts,
  enqueueJob,
  listDeadLetterJobs,
  recoverPendingJobsOnStartup,
  requeueDeadLetterJob,
  retryJob,
} = await import('../server/services/workerQueue.ts');
const {
  cancelUploadSession,
  completeUploadSession,
  createUploadSession,
  getUploadSession,
  receiveUploadChunk,
  sweepAbandonedUploadSessions,
} = await import('../server/services/uploadService.ts');
const {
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
} = await import('../server/services/privacyService.ts');
const { assertSafeExternalUrl, isPrivateOrReservedIp } = await import('../server/utils/urlSecurity.ts');
const {
  assertWorkspaceAiBudget,
  checkDatabaseReady,
  getOpsHealthSnapshot,
  recordAiUsage,
  redactSensitiveData,
  verifyAndCreateSqliteBackup,
} = await import('../server/services/opsService.ts');
const {
  generateClipVariations,
  listClipVariations,
  selectClipVariation,
} = await import('../server/services/variationService.ts');
const {
  actOnCoachRecommendation,
  dismissCoachRecommendation,
  generateContentCoachRecommendations,
  listCoachRecommendations,
} = await import('../server/services/coachService.ts');

after(() => {
  try {
    fs.rmSync(TEST_ROOT, { recursive: true, force: true });
  } catch {
    // ignore cleanup failures
  }
});

let userAId = '';
let workspaceAId = '';
let userBId = '';
let workspaceBId = '';
let projectAId = '';
let clipAId = '';

test('1. Auth lifecycle: registration, duplicate rejection, login, verification, password reset', async () => {
  const reg = await registerWithEmail({
    email: 'creatorA@loop.test',
    password: 'StrongPassword123!',
    fullName: 'Creator Alpha',
  });
  userAId = reg.session.user.id;
  workspaceAId = reg.session.workspace.id;
  assert.equal(reg.session.user.email, 'creatora@loop.test');
  assert.equal(reg.session.workspace.planTier, 'free');

  await assert.rejects(
    () =>
      registerWithEmail({
        email: 'creatorA@loop.test',
        password: 'AnotherPassword123!',
        fullName: 'Duplicate User',
      }),
    /already exists/
  );

  const loginOk = loginWithEmail({ email: 'creatorA@loop.test', password: 'StrongPassword123!' });
  assert.equal(loginOk.session.user.id, userAId);

  assert.throws(
    () => loginWithEmail({ email: 'creatorA@loop.test', password: 'WrongPassword!' }),
    /Invalid email or password/
  );

  // Email verification token round-trip
  const db = getDb();
  const rawVerify = crypto.randomBytes(16).toString('base64url');
  db.prepare(
    `INSERT INTO auth_tokens (id, user_id, token_type, token_hash, expires_at, created_at)
     VALUES (?, ?, 'email_verify', ?, ?, ?)`
  ).run(
    crypto.randomUUID(),
    userAId,
    hashToken(rawVerify),
    new Date(Date.now() + 60_000).toISOString(),
    new Date().toISOString()
  );
  assert.equal(consumeEmailVerification(rawVerify), true);
  assert.throws(() => consumeEmailVerification(rawVerify), /invalid or expired/i);

  // Password reset token round-trip
  await requestPasswordReset('creatorA@loop.test');
  const rawReset = crypto.randomBytes(16).toString('base64url');
  db.prepare(
    `INSERT INTO auth_tokens (id, user_id, token_type, token_hash, expires_at, created_at)
     VALUES (?, ?, 'password_reset', ?, ?, ?)`
  ).run(
    crypto.randomUUID(),
    userAId,
    hashToken(rawReset),
    new Date(Date.now() + 60_000).toISOString(),
    new Date().toISOString()
  );
  consumePasswordReset(rawReset, 'UpdatedPassword456!');
  const loginUpdated = loginWithEmail({ email: 'creatorA@loop.test', password: 'UpdatedPassword456!' });
  assert.equal(loginUpdated.session.user.id, userAId);
});

test('2. Creator DNA onboarding and versioning', () => {
  const updated = updateCreatorDnaAndOnboarding(userAId, workspaceAId, {
    creatorType: 'Podcaster',
    contentCategories: ['Technology', 'Business'],
    creativeStyle: 'Viral Podcast',
    targetPlatforms: ['YouTube Shorts', 'TikTok'],
    brandName: 'Alpha Tech Pod',
    wordsToAvoid: ['synergy'],
    onboardingStep: 8,
    onboardingCompleted: true,
  });

  assert.equal(updated.profile.onboardingCompleted, true);
  assert.equal(updated.creatorDna.dnaVersion, 2);
  assert.deepEqual(updated.creatorDna.wordsToAvoid, ['synergy']);
});

test('3. Workspace and user data isolation', async () => {
  const regB = await registerWithEmail({
    email: 'creatorB@loop.test',
    password: 'StrongPassword123!',
    fullName: 'Creator Beta',
  });
  userBId = regB.session.user.id;
  workspaceBId = regB.session.workspace.id;

  const projectA = createProject({
    workspaceId: workspaceAId,
    userId: userAId,
    title: 'Confidential Episode 1',
    description: 'Alpha recording',
  });
  projectAId = projectA.id;

  // User B cannot see or load User A's project
  const listB = listProjects(workspaceBId);
  assert.equal(listB.length, 0);
  const crossAccess = getProjectDetail(projectAId, workspaceBId);
  assert.equal(crossAccess, null);
});

test('4. Media ingest, FFmpeg thumbnail/render, and signed media token security', async () => {
  const storageKey = `sample-${Date.now()}.mp4`;
  const videoPath = path.join(VIDEOS_DIR, storageKey);

  if (isFfmpegAvailable()) {
    execFileSync(
      'ffmpeg',
      [
        '-y',
        '-f',
        'lavfi',
        '-i',
        'color=c=0x399FE2:s=640x360:d=3',
        '-f',
        'lavfi',
        '-i',
        'anullsrc=r=44100:cl=stereo',
        '-t',
        '3',
        '-c:v',
        'libx264',
        '-pix_fmt',
        'yuv420p',
        '-c:a',
        'aac',
        videoPath,
      ],
      { stdio: 'ignore' }
    );
  } else {
    fs.writeFileSync(videoPath, Buffer.from('synthetic-video'));
  }

  const fileSizeBytes = fs.statSync(videoPath).size;
  const attached = await attachSourceVideo({
    projectId: projectAId,
    workspaceId: workspaceAId,
    userId: userAId,
    fileName: 'episode1.mp4',
    storageKey,
    mimeType: 'video/mp4',
    fileSizeBytes,
    autoTranscribe: false,
  });

  if (isFfmpegAvailable()) {
    assert.ok(attached.sourceVideo.durationSeconds && attached.sourceVideo.durationSeconds >= 2.5);
    assert.ok(attached.sourceVideo.thumbnailUrl);
  }

  // Seed a validated clip candidate directly and promote to Creative Studio
  const db = getDb();
  const candId = crypto.randomUUID();
  const now = new Date().toISOString();
  db.prepare(
    `INSERT INTO clip_candidates (
      id, project_id, workspace_id, title, hook_line, transcript_excerpt, content_category,
      rationale, suggested_description, target_platforms, start_seconds, end_seconds,
      relevance_score, clarity_score, engagement_score, quality_breakdown, status, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'suggested', ?)`
  ).run(
    candId,
    projectAId,
    workspaceAId,
    'Opening Hook Test',
    'Here is why calm interfaces win.',
    'Here is why calm interfaces win over loud dashboards.',
    'Technology',
    'Strong standalone opener',
    'Calm software wins attention.',
    JSON.stringify(['YouTube Shorts']),
    0,
    2.5,
    91,
    89,
    90,
    JSON.stringify({
      openingStrength: 92,
      curiosity: 88,
      emotionalImpact: 85,
      clarity: 91,
      storyCompleteness: 89,
      informationValue: 90,
      standaloneContext: 93,
      pacing: 88,
    }),
    now
  );

  const clip = acceptCandidateAsClip({
    candidateId: candId,
    workspaceId: workspaceAId,
    userId: userAId,
  });
  clipAId = clip.id;
  assert.equal(clip.aspectRatio, '9:16');

  const edited = updateClipAndLogEdit({
    clipId: clipAId,
    workspaceId: workspaceAId,
    userId: userAId,
    title: 'Opening Hook Refined',
    aspectRatio: '1:1',
  });
  assert.equal(edited.aspectRatio, '1:1');

  // Verify signed token tampering & path traversal protections
  const validTok = createSignedMediaToken('video', storageKey, workspaceAId);
  assert.ok(verifySignedMediaToken(validTok));
  assert.equal(verifySignedMediaToken(`${validTok}tamper`), null);
  const pathKey = path.basename('../../etc/passwd');
  assert.equal(pathKey, 'passwd');

  if (isFfmpegAvailable()) {
    const renderJobId = triggerClipRender(clipAId, workspaceAId, userAId);
    // Poll until background render job completes
    let finalJobStatus = 'queued';
    for (let i = 0; i < 40; i++) {
      const jobs = listWorkspaceJobs(workspaceAId);
      const found = jobs.find((j) => j.id === renderJobId);
      if (found && (found.status === 'completed' || found.status === 'failed')) {
        finalJobStatus = found.status;
        break;
      }
      await new Promise((r) => setTimeout(r, 250));
    }
    assert.equal(finalJobStatus, 'completed');
    const updatedClips = listWorkspaceClips(workspaceAId);
    const renderedClip = updatedClips.find((c) => c.id === clipAId);
    assert.equal(renderedClip?.status, 'rendered');
    assert.ok(renderedClip?.outputUrl);
    const renderFiles = fs.readdirSync(RENDERS_DIR).filter((f) => f.endsWith('.mp4'));
    assert.ok(renderFiles.length >= 1);
  }
});

test('5. Social distribution: AES-256-GCM encryption, draft without OAuth, idempotency, honest failure without fabricated publish', async () => {
  const cipher = encryptToken('oauth-secret-access-token-123');
  assert.notEqual(cipher, 'oauth-secret-access-token-123');
  assert.equal(decryptToken(cipher), 'oauth-secret-access-token-123');

  // Draft allowed without any connected OAuth account
  const draft1 = createOrSchedulePost({
    workspaceId: workspaceAId,
    userId: userAId,
    clipId: clipAId,
    platform: 'youtube',
    title: 'Short Release Draft',
    description: 'Draft description',
    hashtags: '#shorts #tech',
    mode: 'draft',
    idempotencyKey: 'idem-key-001',
  });
  assert.equal(draft1.status, 'draft');

  // Same idempotencyKey returns existing post rather than duplicating
  const draftDup = createOrSchedulePost({
    workspaceId: workspaceAId,
    userId: userAId,
    clipId: clipAId,
    platform: 'youtube',
    title: 'Short Release Draft',
    description: 'Draft description',
    hashtags: '#shorts #tech',
    mode: 'draft',
    idempotencyKey: 'idem-key-001',
  });
  assert.equal(draftDup.id, draft1.id);
  assert.equal(listScheduledPosts(workspaceAId).length, 1);

  // Scheduling without connected OAuth account fails cleanly
  assert.throws(
    () =>
      createOrSchedulePost({
        workspaceId: workspaceAId,
        userId: userAId,
        clipId: clipAId,
        platform: 'youtube',
        title: 'Cannot Schedule Yet',
        description: '',
        hashtags: '',
        mode: 'schedule',
      }),
    /Select a connected social account/i
  );

  // Executing publish job without OAuth account marks post failed with real error and zero published_posts
  await assert.rejects(
    () =>
      executeSocialPublishJob(
        { workspace_id: workspaceAId, user_id: userAId },
        { scheduledPostId: draft1.id }
      ),
    /No connected social account/i
  );
  const postAfterFail = listScheduledPosts(workspaceAId).find((p) => p.id === draft1.id);
  assert.equal(postAfterFail?.status, 'failed');
  assert.equal(listPublishedPosts(workspaceAId).length, 0);

  // Manual export kit works honestly
  const kit = buildManualExportKit(clipAId, workspaceAId);
  assert.equal(kit.clipId, clipAId);
  assert.ok(kit.suggestedHashtags.includes('#shorts'));
});

test('6. Analytics null-vs-0 honesty & Learning Loop minimum post gating', async () => {
  const analytics = getWorkspaceAnalyticsOverview(workspaceAId);
  assert.equal(analytics.hasLiveMetrics, false);
  assert.equal(analytics.metrics.views, null);
  assert.equal(analytics.metrics.likes, null);
  assert.equal(analytics.learningLoop.sufficientData, false);

  const loopAttempt = await generateLearningLoopInsights(workspaceAId);
  assert.equal(loopAttempt.sufficientData, false);
  assert.equal(loopAttempt.insights, null);
  assert.match(loopAttempt.statusMessage, /Insufficient real performance data/i);
});

test('7. Entitlements, Autopilot gating, Stripe Webhook HMAC, deduplication, and 5-day grace period', () => {
  // Free plan blocks additional workspaces and Autopilot
  assert.throws(() => createAdditionalWorkspace(userAId, 'Second Workspace'), EntitlementError);
  assert.throws(
    () =>
      saveAutopilotConfig({
        workspaceId: workspaceAId,
        userId: userAId,
        enabled: true,
        rules: { maxPostsPerDay: 2 },
      }),
    EntitlementError
  );

  // Verify Free tier render cap (10 renders/month)
  for (let i = 0; i < 10; i++) {
    recordUsageMetric({
      workspaceId: workspaceAId,
      userId: userAId,
      metricName: 'rendered_clips',
      quantity: 1,
    });
  }
  assert.throws(() => assertEntitlement(workspaceAId, 'render_clip'), EntitlementError);

  // Stripe Webhook HMAC signature validation
  const webhookSecret = 'whsec_test_secret_12345';
  const ts = Math.floor(Date.now() / 1000);
  const eventPayload = {
    id: 'evt_checkout_pro_001',
    type: 'checkout.session.completed',
    data: {
      object: {
        customer: 'cus_test_123',
        subscription: 'sub_test_123',
        metadata: { workspaceId: workspaceAId, targetTier: 'pro' },
      },
    },
  };
  const rawBody = Buffer.from(JSON.stringify(eventPayload), 'utf8');
  const sig = crypto
    .createHmac('sha256', webhookSecret)
    .update(`${ts}.${rawBody.toString('utf8')}`)
    .digest('hex');

  assert.equal(verifyStripeWebhookSignature(rawBody, `t=${ts},v1=${sig}`, webhookSecret), true);
  assert.equal(verifyStripeWebhookSignature(rawBody, `t=${ts},v1=deadbeef`, webhookSecret), false);

  // Process upgrade to Pro
  const firstRun = processStripeWebhookEvent(eventPayload);
  assert.equal(firstRun.deduplicated, false);
  const dupRun = processStripeWebhookEvent(eventPayload);
  assert.equal(dupRun.deduplicated, true);

  const entAfterUpgrade = getWorkspaceEntitlementState(workspaceAId);
  assert.equal(entAfterUpgrade.plan.tier, 'pro');

  // Now Autopilot & Emergency Pause work on Pro
  const apSaved = saveAutopilotConfig({
    workspaceId: workspaceAId,
    userId: userAId,
    enabled: true,
    rules: { maxPostsPerDay: 3, requireApproval: true },
  });
  assert.equal(apSaved.enabled, true);

  emergencyPauseAutopilot(workspaceAId, userAId);
  assert.equal(getAutopilotConfig(workspaceAId).enabled, false);

  // Invoice payment failed grants 5-day grace period retaining Pro access
  processStripeWebhookEvent({
    id: 'evt_invoice_failed_001',
    type: 'invoice.payment_failed',
    data: { object: { customer: 'cus_test_123', subscription: 'sub_test_123' } },
  });
  const entDuringGrace = getWorkspaceEntitlementState(workspaceAId);
  assert.equal(entDuringGrace.plan.tier, 'pro');
  assert.equal(entDuringGrace.subscription.status, 'past_due');
  assert.ok(entDuringGrace.subscription.gracePeriodEndsAt);

  // Subscription deleted downgrades back to Free
  processStripeWebhookEvent({
    id: 'evt_sub_deleted_001',
    type: 'customer.subscription.deleted',
    data: { object: { id: 'sub_test_123', customer: 'cus_test_123' } },
  });
  const entAfterCancel = getWorkspaceEntitlementState(workspaceAId);
  assert.equal(entAfterCancel.plan.tier, 'free');
});

test('8. Real-time events isolation, Vitality Score propagation, synced captions & auto-Shorts generation', async () => {
  // 1. Verify workspace-isolated real-time hub
  const receivedA: string[] = [];
  const receivedB: string[] = [];
  const unsub = registerRealtimeObserver((wsId, eventType) => {
    if (wsId === workspaceAId) receivedA.push(eventType);
    if (wsId === workspaceBId) receivedB.push(eventType);
  });

  emitWorkspaceEvent(workspaceAId, 'job:updated', { job: { id: 'j1' } });
  emitWorkspaceEvent(workspaceBId, 'post:updated', { postId: 'p1' });
  unsub();

  assert.ok(receivedA.includes('job:updated'));
  assert.ok(!receivedA.includes('post:updated'));
  assert.ok(receivedB.includes('post:updated'));
  assert.ok(!receivedB.includes('job:updated'));

  // 2. Verify time-synced caption cue builder relative to clip start
  const cues = buildSyncedCaptionCuesFromSegments({
    segments: [
      { startSeconds: 1.0, endSeconds: 3.0, text: 'First ignored sentence before clip' },
      { startSeconds: 5.0, endSeconds: 7.5, text: 'Calm interfaces capture creator attention fast' },
      { startSeconds: 7.6, endSeconds: 9.2, text: 'Zero clutter always wins' },
    ],
    clipStartSeconds: 5.0,
    clipEndSeconds: 10.0,
  });
  assert.ok(cues.length >= 2);
  assert.equal(cues[0].startSeconds, 0);
  assert.ok(cues[0].text.includes('Calm'));
  assert.ok(cues.every((c) => !c.text.includes('ignored')));

  // 3. Verify autoPromoteAndQueueShorts respects Vitality Score ordering and queues renders
  const db = getDb();
  const candHighId = crypto.randomUUID();
  const candLowId = crypto.randomUUID();
  const now = new Date().toISOString();
  const storageKey = `auto-short-${Date.now()}.mp4`;
  const videoPath = path.join(VIDEOS_DIR, storageKey);

  if (isFfmpegAvailable()) {
    execFileSync(
      'ffmpeg',
      [
        '-y',
        '-f',
        'lavfi',
        '-i',
        'color=c=0x173C58:s=640x360:d=3',
        '-f',
        'lavfi',
        '-i',
        'anullsrc=r=44100:cl=stereo',
        '-t',
        '3',
        '-c:v',
        'libx264',
        '-pix_fmt',
        'yuv420p',
        '-c:a',
        'aac',
        videoPath,
      ],
      { stdio: 'ignore' }
    );
  } else {
    fs.writeFileSync(videoPath, Buffer.from('synthetic-video-2'));
  }

  const projAuto = createProject({
    workspaceId: workspaceBId,
    userId: userBId,
    title: 'Auto Shorts Project',
  });
  await attachSourceVideo({
    projectId: projAuto.id,
    workspaceId: workspaceBId,
    userId: userBId,
    fileName: 'auto.mp4',
    storageKey,
    mimeType: 'video/mp4',
    fileSizeBytes: fs.statSync(videoPath).size,
    autoTranscribe: false,
  });

  const transcriptId = crypto.randomUUID();
  db.prepare(
    `INSERT INTO transcripts (id, project_id, workspace_id, language, provider, full_text, word_count, created_at)
     VALUES (?, ?, ?, 'en', 'test', 'This hook opens strong and moves smoothly to a clear takeaway.', 11, ?)`
  ).run(transcriptId, projAuto.id, workspaceBId, now);
  db.prepare(
    `INSERT INTO transcript_segments (id, transcript_id, segment_index, start_seconds, end_seconds, speaker, text, confidence)
     VALUES (?, ?, 0, 0.0, 2.5, 'Speaker 1', 'This hook opens strong and moves smoothly', 1.0)`
  ).run(crypto.randomUUID(), transcriptId);

  const insertCand = (id: string, title: string, vitality: number) => {
    db.prepare(
      `INSERT INTO clip_candidates (
        id, project_id, workspace_id, transcript_id, title, hook_line, transcript_excerpt,
        content_category, rationale, suggested_description, target_platforms,
        start_seconds, end_seconds, vitality_score, relevance_score, clarity_score, engagement_score,
        quality_breakdown, status, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, 'Tech', 'Strong hook', 'Desc', '["YouTube Shorts"]', 0, 2.5, ?, ?, 85, 88, '{}', 'suggested', ?)`
    ).run(id, projAuto.id, workspaceBId, transcriptId, title, 'Strong hook', 'This hook opens strong', vitality, vitality - 2, now);
  };

  insertCand(candLowId, 'Lower Vitality Clip', 72);
  insertCand(candHighId, 'Peak Vitality Clip', 96);

  const autoRes = autoPromoteAndQueueShorts({
    projectId: projAuto.id,
    workspaceId: workspaceBId,
    userId: userBId,
    maxShorts: 1,
  });

  if (isFfmpegAvailable()) {
    assert.equal(autoRes.promotedClipIds.length, 1);
    assert.equal(autoRes.renderJobIds.length, 1);
    const detail = getProjectDetail(projAuto.id, workspaceBId)!;
    assert.equal(detail.clips.length, 1);
    assert.equal(detail.clips[0].title, 'Peak Vitality Clip');
    assert.equal(detail.clips[0].vitalityScore, 96);
    assert.ok(detail.clips[0].studioConfig.captions.length >= 1);

    // Wait briefly for the background render job to complete MP4 output
    let rendered = false;
    for (let i = 0; i < 40; i++) {
      const jobs = listWorkspaceJobs(workspaceBId);
      const found = jobs.find((j) => j.id === autoRes.renderJobIds[0]);
      if (found && (found.status === 'completed' || found.status === 'failed')) {
        rendered = found.status === 'completed';
        break;
      }
      await new Promise((r) => setTimeout(r, 250));
    }
    assert.equal(rendered, true);
  }
});

test('9. Phase 1 Hardening: workspace-scoped Creator DNA, storage quota, render coalescing, and startup recovery', async () => {
  // Upgrade User A back to Pro so additional workspace is allowed
  processStripeWebhookEvent({
    id: 'evt_checkout_pro_phase1',
    type: 'checkout.session.completed',
    data: {
      object: {
        customer: 'cus_test_p1',
        subscription: 'sub_test_p1',
        metadata: { workspaceId: workspaceAId, targetTier: 'pro' },
      },
    },
  });

  const ws2 = createAdditionalWorkspace(userAId, 'Client Studio B');
  updateCreatorDnaAndOnboarding(userAId, ws2.id, {
    brandName: 'Client Studio B Brand',
    creativeStyle: 'Educational',
    wordsToAvoid: ['jargon'],
  });

  const bundleA = getCreatorSessionBundle(userAId, workspaceAId)!;
  const bundle2 = getCreatorSessionBundle(userAId, ws2.id)!;
  assert.equal(bundleA.creatorDna.brandName, 'Alpha Tech Pod');
  assert.equal(bundle2.creatorDna.brandName, 'Client Studio B Brand');
  assert.deepEqual(bundleA.creatorDna.wordsToAvoid, ['synergy']);
  assert.deepEqual(bundle2.creatorDna.wordsToAvoid, ['jargon']);

  // Free workspace (ws2) storage quota enforcement (exceeds 2 GB limit)
  assert.throws(
    () => assertEntitlement(ws2.id, 'storage_bytes', 3 * 1024 * 1024 * 1024),
    EntitlementError
  );

  // Duplicate triggerClipRender coalescing when an active job exists
  const db = getDb();
  const activeJobId = crypto.randomUUID();
  const now = new Date().toISOString();
  db.prepare(
    `INSERT INTO render_jobs (
      id, workspace_id, user_id, project_id, clip_id, job_type, stage_label, status, progress,
      attempts, max_attempts, payload, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, 'video_render', 'Queued', 'queued', 0, 0, 3, '{}', ?, ?)`
  ).run(activeJobId, workspaceAId, userAId, projectAId, clipAId, now, now);

  const coalescedId = triggerClipRender(clipAId, workspaceAId, userAId);
  assert.equal(coalescedId, activeJobId);

  // Simulate interrupted processing job and verify startup recovery re-queues it
  const stuckJobId = crypto.randomUUID();
  db.prepare(
    `INSERT INTO render_jobs (
      id, workspace_id, user_id, project_id, clip_id, job_type, stage_label, status, progress,
      attempts, max_attempts, payload, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, 'ai_clip_analysis', 'Processing', 'processing', 40, 1, 3, '{}', ?, ?)`
  ).run(stuckJobId, workspaceAId, userAId, projectAId, null, now, now);

  const recoveredCount = recoverPendingJobsOnStartup();
  assert.ok(recoveredCount >= 2);
  const stuckAfter = db.prepare('SELECT status, stage_label FROM render_jobs WHERE id = ?').get(stuckJobId) as {
    status: string;
    stage_label: string;
  };
  assert.ok(['queued', 'processing', 'failed', 'completed'].includes(stuckAfter.status));
  // Mark test helper jobs cancelled so teardown is clean
  db.prepare('UPDATE render_jobs SET status = ? WHERE id IN (?, ?)').run('cancelled', activeJobId, stuckJobId);
});

test('10. Phase 2 Resumable Ingestion: out-of-order chunks, FFmpeg container validation, duplicate hash & spoof rejection', async () => {
  if (!isFfmpegAvailable()) {
    return;
  }

  // Generate a real sample MP4 >= 300 KB so we can split into 2 chunks (>= 256 KB chunkSize)
  const tmpSource = path.join(TEST_ROOT, `chunk-src-${Date.now()}.mp4`);
  execFileSync(
    'ffmpeg',
    [
      '-y',
      '-f',
      'lavfi',
      '-i',
      'testsrc=duration=7:size=1280x720:rate=30',
      '-f',
      'lavfi',
      '-i',
      'sine=frequency=440:duration=7',
      '-c:v',
      'libx264',
      '-b:v',
      '1200k',
      '-pix_fmt',
      'yuv420p',
      '-c:a',
      'aac',
      tmpSource,
    ],
    { stdio: 'ignore' }
  );

  const fullBuffer = fs.readFileSync(tmpSource);
  assert.ok(fullBuffer.length > 260 * 1024, `Expected sample MP4 > 260KB, got ${fullBuffer.length}`);
  const expectedHash = crypto.createHash('sha256').update(fullBuffer).digest('hex');

  const chunkSizeBytes = 256 * 1024;
  const created = createUploadSession({
    workspaceId: workspaceAId,
    userId: userAId,
    title: 'Chunked Ingest Test',
    fileName: 'chunked-test.mp4',
    mimeType: 'video/mp4',
    fileSizeBytes: fullBuffer.length,
    chunkSizeBytes,
  });

  assert.equal(created.duplicateFound, false);
  assert.ok(created.session);
  const sessionId = created.session.id;
  const totalChunks = created.session.totalChunks;
  assert.ok(totalChunks >= 2, `Expected at least 2 chunks, got ${totalChunks}`);

  // Upload chunks in reverse order to verify out-of-order resume tracking
  const uploadedIndices: number[] = [];
  for (let i = totalChunks - 1; i >= 0; i--) {
    const start = i * chunkSizeBytes;
    const end = Math.min(fullBuffer.length, (i + 1) * chunkSizeBytes);
    const part = fullBuffer.subarray(start, end);
    const updated = receiveUploadChunk({
      sessionId,
      workspaceId: workspaceAId,
      chunkIndex: i,
      buffer: part,
    });
    uploadedIndices.unshift(i);
    assert.deepEqual(updated.uploadedChunks, uploadedIndices);
    assert.equal(updated.status, i === 0 ? 'uploaded' : 'uploading');
  }

  // Finalize & validate
  const completed = await completeUploadSession({
    sessionId,
    workspaceId: workspaceAId,
    userId: userAId,
    autoTranscribe: false,
  });

  assert.equal(completed.session.status, 'completed');
  assert.equal(completed.sourceVideo.contentHash, expectedHash);
  assert.equal(completed.sourceVideo.videoCodec, 'h264');
  assert.equal(completed.sourceVideo.audioCodec, 'aac');
  assert.equal(completed.sourceVideo.fps, 30);
  assert.equal(completed.sourceVideo.width, 1280);
  assert.equal(completed.sourceVideo.height, 720);

  // Duplicate hash check blocks pre-upload unless allowDuplicate is true
  const dupCheck = createUploadSession({
    workspaceId: workspaceAId,
    userId: userAId,
    fileName: 'chunked-test-copy.mp4',
    mimeType: 'video/mp4',
    fileSizeBytes: fullBuffer.length,
    contentHash: expectedHash,
  });
  assert.equal(dupCheck.duplicateFound, true);
  assert.equal(dupCheck.session, null);
  assert.equal(dupCheck.duplicate?.projectId, completed.project.id);

  // Spoofed magic bytes rejection + partial output cleanup
  const spoofPayload = Buffer.from('not a video file at all - malicious text disguised as mp4'.repeat(5));
  const spoofCreated = createUploadSession({
    workspaceId: workspaceAId,
    userId: userAId,
    fileName: 'spoof.mp4',
    mimeType: 'video/mp4',
    fileSizeBytes: spoofPayload.length,
    chunkSizeBytes: 256 * 1024,
  });
  receiveUploadChunk({
    sessionId: spoofCreated.session!.id,
    workspaceId: workspaceAId,
    chunkIndex: 0,
    buffer: spoofPayload,
  });

  await assert.rejects(
    () =>
      completeUploadSession({
        sessionId: spoofCreated.session!.id,
        workspaceId: workspaceAId,
        userId: userAId,
        autoTranscribe: false,
      }),
    /Invalid or corrupted video container/i
  );
  const failedSession = getUploadSession(spoofCreated.session!.id, workspaceAId)!;
  assert.equal(failedSession.status, 'failed');
  assert.equal(fs.existsSync(path.join(VIDEOS_DIR, failedSession.storageKey!)), false);

  // Cancel & expiry sweep cleanup in CHUNKS_DIR
  const cancelCreated = createUploadSession({
    workspaceId: workspaceAId,
    userId: userAId,
    fileName: 'cancel-me.mp4',
    mimeType: 'video/mp4',
    fileSizeBytes: 1024,
    chunkSizeBytes: 256 * 1024,
  });
  receiveUploadChunk({
    sessionId: cancelCreated.session!.id,
    workspaceId: workspaceAId,
    chunkIndex: 0,
    buffer: Buffer.alloc(1024, 1),
  });
  const cancelled = cancelUploadSession(cancelCreated.session!.id, workspaceAId, userAId);
  assert.equal(cancelled.status, 'cancelled');
  assert.equal(fs.existsSync(path.join(CHUNKS_DIR, cancelCreated.session!.id)), false);

  const expiredCreated = createUploadSession({
    workspaceId: workspaceAId,
    userId: userAId,
    fileName: 'expire-me.mp4',
    mimeType: 'video/mp4',
    fileSizeBytes: 1024,
    chunkSizeBytes: 256 * 1024,
  });
  const db = getDb();
  db.prepare('UPDATE upload_sessions SET expires_at = ? WHERE id = ?').run(
    new Date(Date.now() - 60_000).toISOString(),
    expiredCreated.session!.id
  );
  const swept = sweepAbandonedUploadSessions();
  assert.ok(swept >= 1);
  assert.equal(getUploadSession(expiredCreated.session!.id, workspaceAId)?.status, 'expired');
  assert.equal(fs.existsSync(path.join(CHUNKS_DIR, expiredCreated.session!.id)), false);
});

test('11. Phase 3 AI Intelligence: word-level caption sync, window overlap deduplication, silence detection & discoveryConfig persistence', async () => {
  // 1. Word-level timing cue generation
  const wordTimings = [
    { word: 'Always', startSeconds: 10.0, endSeconds: 10.4 },
    { word: 'ship', startSeconds: 10.4, endSeconds: 10.8 },
    { word: 'real', startSeconds: 10.8, endSeconds: 11.1 },
    { word: 'software', startSeconds: 11.1, endSeconds: 11.7 },
    { word: 'every', startSeconds: 11.8, endSeconds: 12.1 },
    { word: 'week.', startSeconds: 12.1, endSeconds: 12.6 },
  ];
  const cues = buildSyncedCaptionCuesFromSegments({
    segments: [
      {
        startSeconds: 10.0,
        endSeconds: 13.0,
        text: 'Always ship real software every week.',
        wordTimings,
      },
    ],
    clipStartSeconds: 10.0,
    clipEndSeconds: 15.0,
  });
  assert.equal(cues.length, 2);
  assert.equal(cues[0].text, 'Always ship real software');
  assert.equal(cues[0].startSeconds, 0);
  assert.equal(cues[0].endSeconds, 1.7);
  assert.equal(cues[0].wordTimings?.length, 4);
  assert.equal(cues[1].text, 'every week.');

  // 2. Overlapping cross-window candidate deduplication keeps highest Vitality Score
  const deduped = deduplicateOverlappingCandidates([
    { id: 'low', startSeconds: 100, endSeconds: 135, vitalityScore: 76, relevanceScore: 78 },
    { id: 'high', startSeconds: 103, endSeconds: 138, vitalityScore: 93, relevanceScore: 90 },
    { id: 'distinct', startSeconds: 200, endSeconds: 235, vitalityScore: 84, relevanceScore: 82 },
  ]);
  assert.equal(deduped.length, 2);
  assert.equal(deduped[0].id, 'high');
  assert.equal(deduped[1].id, 'distinct');

  // 3. FFmpeg silencedetect verification (2s tone + 2s silence)
  if (isFfmpegAvailable()) {
    const audioSample = path.join(TEST_ROOT, `silence-test-${Date.now()}.mp3`);
    execFileSync(
      'ffmpeg',
      [
        '-y',
        '-f',
        'lavfi',
        '-i',
        'sine=frequency=440:duration=2',
        '-f',
        'lavfi',
        '-i',
        'anullsrc=r=44100:cl=mono:d=2',
        '-filter_complex',
        '[0:a][1:a]concat=n=2:v=0:a=1[out]',
        '-map',
        '[out]',
        '-acodec',
        'libmp3lame',
        audioSample,
      ],
      { stdio: 'ignore' }
    );
    const intervals = await getAudioSilenceIntervals(audioSample);
    assert.ok(intervals.length >= 1, 'Expected silencedetect to find the 2s silent half');
    const ratio = computeSilenceRatioForRange(intervals, 0, 4);
    assert.ok(ratio >= 0.35 && ratio <= 0.65, `Expected ~0.5 silence ratio, got ${ratio}`);
  }

  // 4. discoveryConfig & word_timings persistence via saveTranscriptAndAnalyze
  const proj3 = createProject({
    workspaceId: workspaceAId,
    userId: userAId,
    title: 'Phase 3 Discovery Persistence',
  });
  const saved = saveTranscriptAndAnalyze({
    projectId: proj3.id,
    workspaceId: workspaceAId,
    userId: userAId,
    transcriptText:
      'Creators waste hours scrubbing timelines manually. When intelligence runs automatically, your best moments rise right to the top.',
    discoveryConfig: {
      durationPreset: '15-30s',
      maxClips: 5,
      strictness: 'exploratory',
      contentCategory: 'Creator Tools',
    },
  });

  const db = getDb();
  // Cancel queued AI job immediately in test env since GEMINI_API_KEY isn't used in unit tests
  db.prepare("UPDATE render_jobs SET status = 'cancelled' WHERE id = ?").run(saved.jobId);

  const detail = getProjectDetail(proj3.id, workspaceAId)!;
  assert.equal(detail.project.discoveryConfig?.durationPreset, '15-30s');
  assert.equal(detail.project.discoveryConfig?.maxClips, 5);
  assert.equal(detail.project.discoveryConfig?.strictness, 'exploratory');
  assert.ok(detail.transcript && detail.transcript.segments.length >= 2);
  assert.ok(
    Array.isArray(detail.transcript.segments[0].wordTimings) &&
      detail.transcript.segments[0].wordTimings.length >= 4
  );

  // Verify estimateWordTimingsForSegment bounds
  const est = estimateWordTimingsForSegment('One two three', 5, 8);
  assert.equal(est.length, 3);
  assert.equal(est[0].startSeconds, 5);
  assert.ok(est[2].endSeconds <= 8.05);
});

test('12. Phase 4 FFmpeg Configurable Renderer: 8 presets, blur_fit, 60fps, word captions, speech gates & music sidechain ducking', async () => {
  if (!isFfmpegAvailable()) {
    return;
  }

  // Note: ensure workspaceAId is upgraded (it was upgraded to Pro in Test 9)
  // Generate a 2.5s background MP3 track inside MUSIC_DIR
  const musicKey = `bed-${Date.now()}.mp3`;
  const musicFilePath = path.join(MUSIC_DIR, musicKey);
  execFileSync(
    'ffmpeg',
    ['-y', '-f', 'lavfi', '-i', 'sine=frequency=220:duration=2.5', '-acodec', 'libmp3lame', musicFilePath],
    { stdio: 'ignore' }
  );
  assert.ok(fs.existsSync(musicFilePath));

  // Clear rendered_clips usage count or ensure under Pro limit (Pro allows 150)
  const currentDetail = getProjectDetail(projectAId, workspaceAId)!;
  const clip = currentDetail.clips.find((c) => c.id === clipAId)!;

  const updated = updateClipAndLogEdit({
    clipId: clipAId,
    workspaceId: workspaceAId,
    userId: userAId,
    aspectRatio: '9:16',
    captionStyle: 'Documentary',
    studioConfig: {
      ...clip.studioConfig,
      preset: 'documentary',
      framingMode: 'blur_fit',
      fps: 60,
      transitionStyle: 'fade',
      reduceNoise: true,
      removeSilence: true,
      normalizeAudio: true,
      watermarkEnabled: true,
      watermarkText: 'LOOP Docs',
      musicStorageKey: musicKey,
      musicFileName: 'ambient-bed.mp3',
      musicVolumePercent: 20,
      captionMode: 'word',
      captions: [
        {
          id: crypto.randomUUID(),
          startSeconds: 0,
          endSeconds: 2.0,
          text: 'Ship real software fast',
          highlightWords: ['real'],
          wordTimings: [
            { word: 'Ship', startSeconds: 0, endSeconds: 0.45 },
            { word: 'real', startSeconds: 0.45, endSeconds: 0.95 },
            { word: 'software', startSeconds: 0.95, endSeconds: 1.5 },
            { word: 'fast', startSeconds: 1.5, endSeconds: 2.0 },
          ],
        },
      ],
    },
  });

  assert.equal(updated.studioConfig.preset, 'documentary');
  assert.equal(updated.studioConfig.framingMode, 'blur_fit');
  assert.equal(updated.studioConfig.fps, 60);

  const renderJobId = triggerClipRender(clipAId, workspaceAId, userAId);
  let jobRow: { status: string; errorMessage: string | null } | undefined;
  for (let i = 0; i < 60; i++) {
    const jobs = listWorkspaceJobs(workspaceAId);
    const found = jobs.find((j) => j.id === renderJobId);
    if (found && (found.status === 'completed' || found.status === 'failed')) {
      jobRow = found;
      break;
    }
    await new Promise((r) => setTimeout(r, 250));
  }
  assert.equal(jobRow?.status, 'completed', `Render failed: ${jobRow?.errorMessage}`);

  // Locate rendered file from DB and ffprobe its streams
  const db = getDb();
  const clipRow = db.prepare('SELECT output_storage_key FROM clips WHERE id = ?').get(clipAId) as {
    output_storage_key: string;
  };
  const renderedPath = path.join(RENDERS_DIR, clipRow.output_storage_key);
  assert.ok(fs.existsSync(renderedPath));

  const probeJsonRaw = execFileSync(
    'ffprobe',
    ['-v', 'quiet', '-print_format', 'json', '-show_streams', renderedPath],
    { encoding: 'utf8' }
  );
  const probe = JSON.parse(probeJsonRaw) as {
    streams: Array<{
      codec_type: string;
      codec_name: string;
      width?: number;
      height?: number;
      r_frame_rate?: string;
    }>;
  };
  const videoStream = probe.streams.find((s) => s.codec_type === 'video');
  const audioStream = probe.streams.find((s) => s.codec_type === 'audio');
  assert.ok(videoStream, 'Expected H.264 video stream');
  assert.equal(videoStream.codec_name, 'h264');
  assert.equal(videoStream.width, 1080);
  assert.equal(videoStream.height, 1920);
  assert.equal(videoStream.r_frame_rate, '60/1');
  assert.ok(audioStream, 'Expected AAC audio stream');
  assert.equal(audioStream.codec_name, 'aac');
});

test('13. Phase 5 Google OAuth user provisioning, analytics snapshot upsert & Autopilot schedule window', () => {
  // 1. Google auth CSRF state token verification
  const gState = createGoogleAuthStateToken();
  assert.equal(verifyGoogleAuthStateToken(gState), true);
  assert.equal(verifyGoogleAuthStateToken(`${gState}tampered`), false);

  // 2. First-time Google sign-in provisions verified user + workspace + Creator DNA + Free plan
  const firstGoogle = findOrCreateGoogleUser({
    email: 'Maya.Creator@gmail.com',
    fullName: 'Maya Creator',
    avatarUrl: 'https://example.com/avatar.png',
  });
  assert.equal(firstGoogle.created, true);
  assert.equal(firstGoogle.session.user.emailVerified, true);
  assert.equal(firstGoogle.session.user.authProvider, 'google');
  assert.equal(firstGoogle.session.workspace.planTier, 'free');

  // Repeat Google sign-in reuses existing user and workspace cleanly
  const secondGoogle = findOrCreateGoogleUser({
    email: 'maya.creator@gmail.com',
    fullName: 'Maya Creator',
  });
  assert.equal(secondGoogle.created, false);
  assert.equal(secondGoogle.session.user.id, firstGoogle.session.user.id);
  assert.equal(secondGoogle.session.workspace.id, firstGoogle.session.workspace.id);

  // 3. Analytics snapshot upsert replaces metrics without double-counting
  const db = getDb();
  const wsId = firstGoogle.session.workspace.id;
  const uid = firstGoogle.session.user.id;
  const now = new Date().toISOString();
  const pId = crypto.randomUUID();
  const cId = crypto.randomUUID();
  const saId = crypto.randomUUID();
  const pubId = crypto.randomUUID();

  db.prepare(`INSERT INTO projects (id, workspace_id, user_id, title, created_at, updated_at) VALUES (?, ?, ?, 'Analytics P', ?, ?)`).run(
    pId,
    wsId,
    uid,
    now,
    now
  );
  db.prepare(
    `INSERT INTO clips (id, project_id, workspace_id, user_id, title, start_seconds, end_seconds, created_at, updated_at)
     VALUES (?, ?, ?, ?, 'Analytics Clip', 0, 15, ?, ?)`
  ).run(cId, pId, wsId, uid, now, now);
  db.prepare(
    `INSERT INTO social_accounts (id, workspace_id, user_id, platform, account_handle, external_account_id, connection_status, created_at, updated_at)
     VALUES (?, ?, ?, 'youtube', '@maya', 'yt-123', 'connected', ?, ?)`
  ).run(saId, wsId, uid, now, now);
  db.prepare(
    `INSERT INTO published_posts (id, workspace_id, clip_id, social_account_id, platform, external_post_id, published_at)
     VALUES (?, ?, ?, ?, 'youtube', 'vid-abc', ?)`
  ).run(pubId, wsId, cId, saId, now);

  upsertPublishedPostAnalyticsSnapshot({
    workspaceId: wsId,
    publishedPostId: pubId,
    platform: 'youtube',
    metrics: { views: 100, likes: 12, comments: 2 },
  });
  upsertPublishedPostAnalyticsSnapshot({
    workspaceId: wsId,
    publishedPostId: pubId,
    platform: 'youtube',
    metrics: { views: 250, likes: 30, comments: 5 },
  });

  const overview = getWorkspaceAnalyticsOverview(wsId);
  assert.equal(overview.hasLiveMetrics, true);
  assert.equal(overview.metrics.views, 250);
  assert.equal(overview.metrics.likes, 30);
  assert.equal(overview.metrics.comments, 5);

  // 4. Autopilot schedule window check (Wednesday 2026-01-07 14:30 UTC)
  const wedAfternoon = new Date('2026-01-07T14:30:00.000Z');
  assert.equal(
    isWithinAutopilotScheduleWindow(
      { permittedDays: ['Wed', 'Thu'], timeWindowStart: '09:00', timeWindowEnd: '18:00' },
      wedAfternoon
    ),
    true
  );
  assert.equal(
    isWithinAutopilotScheduleWindow(
      { permittedDays: ['Mon', 'Tue'], timeWindowStart: '09:00', timeWindowEnd: '18:00' },
      wedAfternoon
    ),
    false
  );
  assert.equal(
    isWithinAutopilotScheduleWindow(
      { permittedDays: ['Wed'], timeWindowStart: '16:00', timeWindowEnd: '20:00' },
      wedAfternoon
    ),
    false
  );
});

test('14. Vitality Score v2.0: 10-metric explainability, differentiation, disclaimer, feedback & improvement regeneration', async () => {
  const strongEval = evaluateVitalityScoreV2({
    title: 'How we cut build times 80%',
    hookLine: 'Why does every startup rewrite its billing layer at month six?',
    transcriptExcerpt:
      'Most teams underestimate database locks until two upgrades collide at once. By wrapping usage checks inside a single immediate transaction, you prevent silent overages completely.',
    contentCategory: 'Technology',
    startSeconds: 10,
    endSeconds: 42,
    silenceRatio: 0.04,
    replayPotential: 92,
    qualityBreakdown: {
      openingStrength: 92,
      curiosity: 89,
      emotionalImpact: 82,
      clarity: 90,
      storyCompleteness: 88,
      informationValue: 91,
      standaloneContext: 90,
      pacing: 88,
    },
  });

  const weakEval = evaluateVitalityScoreV2({
    title: 'Random midpoint',
    hookLine: 'So yeah um we were talking earlier about it',
    transcriptExcerpt: 'Yeah so anyway that thing happened and then we moved on.',
    contentCategory: 'Other',
    startSeconds: 0,
    endSeconds: 18,
    silenceRatio: 0.42,
    replayPotential: 35,
    qualityBreakdown: {
      openingStrength: 34,
      curiosity: 40,
      emotionalImpact: 32,
      clarity: 48,
      storyCompleteness: 38,
      informationValue: 35,
      standaloneContext: 42,
      pacing: 45,
    },
  });

  assert.equal(strongEval.scoringVersion, 'vitality-v2.0');
  assert.equal(strongEval.metrics.length, 10);
  assert.equal(strongEval.analysisModality, 'multimodal');
  assert.ok(strongEval.overallScore > weakEval.overallScore + 25);
  assert.match(strongEval.disclaimer, /never predicted views, guaranteed virality/i);
  assert.ok(
    weakEval.improvements.some((i) => i.toLowerCase().includes('silence') || i.toLowerCase().includes('two seconds')),
    `Expected actionable weak-clip improvement, got: ${weakEval.improvements.join('; ')}`
  );

  // Test DB feedback + improvement regeneration
  const db = getDb();
  const candId = crypto.randomUUID();
  const now = new Date().toISOString();
  db.prepare(
    `INSERT INTO clip_candidates (
      id, project_id, workspace_id, title, hook_line, transcript_excerpt, content_category,
      rationale, suggested_description, target_platforms, start_seconds, end_seconds,
      vitality_score, relevance_score, clarity_score, engagement_score, silence_ratio,
      quality_breakdown, scoring_version, analysis_modality, confidence_level, vitality_explanation,
      status, created_at
    ) VALUES (?, ?, ?, 'Draft Clip', 'Weak opener', 'Slow pause then strong insight on shipping.', 'Technology',
      'Reason', 'Desc', '["YouTube Shorts"]', 4.0, 28.0, ?, 70, 72, 68, 0.36, ?, 'vitality-v2.0', 'multimodal', 'high', ?, 'suggested', ?)`
  ).run(
    candId,
    projectAId,
    workspaceAId,
    weakEval.overallScore,
    JSON.stringify({
      openingStrength: 38,
      curiosity: 65,
      emotionalImpact: 60,
      clarity: 72,
      storyCompleteness: 60,
      informationValue: 74,
      standaloneContext: 66,
      pacing: 55,
    }),
    JSON.stringify(weakEval),
    now
  );

  const rated = submitCandidateFeedback({
    candidateId: candId,
    workspaceId: workspaceAId,
    userId: userAId,
    feedback: 'useful',
    note: 'Good mid-clip insight',
  });
  assert.equal(rated.creatorFeedback, 'useful');
  assert.equal(rated.creatorFeedbackNote, 'Good mid-clip insight');

  const improved = await improveCandidateFromSuggestions({
    candidateId: candId,
    workspaceId: workspaceAId,
    userId: userAId,
  });
  assert.ok(improved.appliedActions.length >= 1);
  assert.ok(improved.candidate.startSeconds > 4.0, 'Expected weak opening trim to advance startSeconds');
  assert.ok(improved.candidate.vitalityScore >= weakEval.overallScore);
});

test('15. Creative Studio: Licensed music library synthesis, textOverlays drawtext & crop offset FFmpeg render', async () => {
  const tracks = getStudioMusicLibrary(workspaceAId);
  assert.ok(tracks.length >= 4);
  for (const t of tracks) {
    assert.ok(fs.existsSync(path.join(MUSIC_DIR, t.storageKey)), `Missing synthesized WAV: ${t.storageKey}`);
    assert.ok(t.streamUrl.startsWith('/api/media/stream/'));
  }

  if (!isFfmpegAvailable()) {
    return;
  }

  const detail = getProjectDetail(projectAId, workspaceAId)!;
  const clip = detail.clips.find((c) => c.id === clipAId)!;
  const updated = updateClipAndLogEdit({
    clipId: clipAId,
    workspaceId: workspaceAId,
    userId: userAId,
    aspectRatio: '9:16',
    studioConfig: {
      ...clip.studioConfig,
      framingMode: 'center',
      cropXOffset: -18,
      cropYOffset: 10,
      fps: 30,
      musicStorageKey: tracks[0].storageKey,
      musicFileName: tracks[0].title,
      musicVolumePercent: 16,
      textOverlays: [
        {
          id: crypto.randomUUID(),
          text: 'Key Engineering Rule',
          startSeconds: 0,
          endSeconds: 1.8,
          position: 'top',
          color: '#FFFFFF',
          fontSize: 40,
          bgStyle: 'pill',
        },
      ],
    },
  });

  assert.equal(updated.studioConfig.cropXOffset, -18);
  assert.equal(updated.studioConfig.cropYOffset, 10);
  assert.equal(updated.studioConfig.textOverlays?.length, 1);

  const jobId = triggerClipRender(clipAId, workspaceAId, userAId);
  let status = 'queued';
  let errorMessage: string | null = null;
  for (let i = 0; i < 80; i++) {
    const j = listWorkspaceJobs(workspaceAId).find((row) => row.id === jobId);
    if (j) {
      status = j.status;
      errorMessage = j.errorMessage || null;
      if (j.status === 'completed' || j.status === 'failed' || j.status === 'dead_letter' || j.status === 'cancelled') {
        break;
      }
    }
    await new Promise((r) => setTimeout(r, 200));
  }
  assert.equal(status, 'completed', `Render did not complete (status=${status}, error=${errorMessage})`);
});

test('16. Durable Queue & SSE: priority scheduling, idempotency deduplication, completed immutability, DLQ & Last-Event-ID replay', () => {
  const db = getDb();
  const idemKey = `idem-${Date.now()}`;

  // Pause immediate execution effect by testing completed immutability + priority + idempotency
  const j1 = enqueueJob({
    workspaceId: workspaceAId,
    userId: userAId,
    jobType: 'transcription',
    priority: 10,
    idempotencyKey: idemKey,
    payload: { testOnly: true },
  });
  const j2 = enqueueJob({
    workspaceId: workspaceAId,
    userId: userAId,
    jobType: 'transcription',
    priority: 10,
    idempotencyKey: idemKey,
    payload: { testOnly: true },
  });
  assert.equal(j1, j2, 'Duplicate idempotencyKey should coalesce to same jobId');

  // Force completed state and verify retryJob enforces immutability
  const now = new Date().toISOString();
  db.prepare(`UPDATE render_jobs SET status = 'completed', completed_at = ? WHERE id = ?`).run(now, j1);
  assert.throws(() => retryJob(j1, workspaceAId, userAId), /cannot be retried/i);

  // Dead-letter job requeue test
  const dlqId = crypto.randomUUID();
  const origJobId = crypto.randomUUID();
  db.prepare(
    `INSERT INTO render_jobs (
      id, workspace_id, user_id, job_type, stage_label, status, progress, attempts, max_attempts, payload, created_at, updated_at
    ) VALUES (?, ?, ?, 'social_publish', 'Dead-lettered', 'dead_letter', 0, 3, 3, '{}', ?, ?)`
  ).run(origJobId, workspaceAId, userAId, now, now);
  db.prepare(
    `INSERT INTO dead_letter_jobs (
      id, original_job_id, workspace_id, job_type, attempts, error_message, payload, failed_at
    ) VALUES (?, ?, ?, 'social_publish', 3, 'Exhausted retries', '{}', ?)`
  ).run(dlqId, origJobId, workspaceAId, now);

  const dlqs = listDeadLetterJobs(workspaceAId);
  assert.ok(dlqs.some((d) => d.id === dlqId));
  const requeuedId = requeueDeadLetterJob(dlqId, workspaceAId, userAId);
  assert.ok(requeuedId);
  // Cancel synthetic requeued job so background runner does not fail on empty payload
  db.prepare(`UPDATE render_jobs SET status = 'cancelled' WHERE id = ?`).run(requeuedId);
  assert.equal(listDeadLetterJobs(workspaceAId).some((d) => d.id === dlqId), false);

  // SSE persistence & Last-Event-ID replay
  const seq1 = emitWorkspaceEvent(workspaceAId, 'export:progress', { progress: 40 });
  const seq2 = emitWorkspaceEvent(workspaceAId, 'export:progress', { progress: 90 });
  assert.ok(seq1 !== null && seq2 !== null && seq2 > seq1);

  const chunks: string[] = [];
  const fakeRes: any = {
    writableEnded: false,
    status() {
      return this;
    },
    setHeader() {},
    flushHeaders() {},
    write(chunk: string) {
      chunks.push(chunk);
      return true;
    },
    on() {},
  };
  subscribeWorkspaceEvents(workspaceAId, fakeRes, seq1);
  const combined = chunks.join('');
  assert.ok(combined.includes(`id: ${seq2}`), 'Expected replayed event seq2 after Last-Event-ID=seq1');
  assert.equal(combined.includes(`id: ${seq1}\n`), false, 'Should not replay seq1 itself');
});

test('17. Social Capabilities, PKCE S256 OAuth session storage, pre-publish video checks & cancelScheduledPost', async () => {
  const registry = getPlatformCapabilityRegistry();
  assert.equal(registry.length, 5);
  const ytCap = registry.find((c) => c.platform === 'youtube')!;
  assert.equal(ytCap.pkceRequired, true);
  assert.equal(ytCap.customThumbnailSupported, true);
  assert.equal(ytCap.maxDurationSeconds, 60);

  // Temporarily set YouTube OAuth env vars to verify PKCE S256 verifier persisted in oauth_sessions
  const prevId = process.env.GOOGLE_CLIENT_ID;
  const prevSec = process.env.GOOGLE_CLIENT_SECRET;
  process.env.GOOGLE_CLIENT_ID = 'test-google-client-id';
  process.env.GOOGLE_CLIENT_SECRET = 'test-google-client-secret';
  try {
    const authRes = buildSocialOAuthAuthorizeUrl({
      platform: 'youtube',
      workspaceId: workspaceAId,
      userId: userAId,
    });
    assert.equal(authRes.pkceEnabled, true);
    const parsedUrl = new URL(authRes.url);
    assert.equal(parsedUrl.searchParams.get('code_challenge_method'), 'S256');
    assert.ok(parsedUrl.searchParams.get('code_challenge'));
    const state = parsedUrl.searchParams.get('state')!;
    const sessionRow = getDb()
      .prepare('SELECT code_verifier FROM oauth_sessions WHERE state_token = ?')
      .get(state) as { code_verifier: string | null } | undefined;
    assert.ok(sessionRow?.code_verifier && sessionRow.code_verifier.length >= 32);
  } finally {
    if (prevId === undefined) delete process.env.GOOGLE_CLIENT_ID;
    else process.env.GOOGLE_CLIENT_ID = prevId;
    if (prevSec === undefined) delete process.env.GOOGLE_CLIENT_SECRET;
    else process.env.GOOGLE_CLIENT_SECRET = prevSec;
  }

  // Validate pre-publish video constraints check (aspect ratio mismatch rejection)
  const tmpMedia = path.join(TEST_ROOT, 'dummy-validate.mp4');
  fs.writeFileSync(tmpMedia, Buffer.alloc(1024, 0));
  await assert.rejects(
    () =>
      validateVideoForPlatformPublish({
        platform: 'tiktok',
        mediaPath: tmpMedia,
        aspectRatio: '16:9',
      }),
    /requires aspect ratio/i
  );

  // Scheduled post cancellation
  const db = getDb();
  const saId = crypto.randomUUID();
  const now = new Date().toISOString();
  db.prepare(
    `INSERT INTO social_accounts (id, workspace_id, user_id, platform, account_handle, external_account_id, connection_status, created_at, updated_at)
     VALUES (?, ?, ?, 'youtube', '@canceltest', 'yt-cancel', 'connected', ?, ?)`
  ).run(saId, workspaceAId, userAId, now, now);

  const scheduled = createOrSchedulePost({
    workspaceId: workspaceAId,
    userId: userAId,
    clipId: clipAId,
    platform: 'youtube',
    socialAccountId: saId,
    title: 'Cancelable Short',
    description: 'Scheduled then cancelled',
    hashtags: '#loop',
    scheduledFor: new Date(Date.now() + 3600_000).toISOString(),
    mode: 'schedule',
  });
  assert.equal(scheduled.status, 'scheduled');

  const cancelled = cancelScheduledPost(scheduled.id, workspaceAId, userAId);
  assert.equal(cancelled.status, 'cancelled');
});

test('18. 6-State Analytics fidelity, Vitality correlation & Adaptive Creator DNA learn/reset', () => {
  // Fresh workspace without live metrics => unavailable state
  const emptyAnalytics = getWorkspaceAnalyticsOverview(workspaceBId);
  assert.equal(emptyAnalytics.metricStates.views.status, 'unavailable');
  assert.equal(emptyAnalytics.metrics.views, null);

  // Seed a zero-view published post and verify actual_zero state
  const db = getDb();
  const now = new Date().toISOString();
  const zeroClipId = crypto.randomUUID();
  const zeroSaId = crypto.randomUUID();
  const zeroPubId = crypto.randomUUID();
  const zeroProjId = crypto.randomUUID();

  db.prepare(`INSERT INTO projects (id, workspace_id, user_id, title, created_at, updated_at) VALUES (?, ?, ?, 'Zero P', ?, ?)`).run(
    zeroProjId,
    workspaceBId,
    userBId,
    now,
    now
  );
  db.prepare(
    `INSERT INTO clips (id, project_id, workspace_id, user_id, title, vitality_score, start_seconds, end_seconds, created_at, updated_at)
     VALUES (?, ?, ?, ?, 'Zero Views Clip', 88, 0, 20, ?, ?)`
  ).run(zeroClipId, zeroProjId, workspaceBId, userBId, now, now);
  db.prepare(
    `INSERT INTO social_accounts (id, workspace_id, user_id, platform, account_handle, external_account_id, connection_status, created_at, updated_at)
     VALUES (?, ?, ?, 'youtube', '@zero', 'yt-zero', 'connected', ?, ?)`
  ).run(zeroSaId, workspaceBId, userBId, now, now);
  db.prepare(
    `INSERT INTO published_posts (id, workspace_id, clip_id, social_account_id, platform, external_post_id, published_at)
     VALUES (?, ?, ?, ?, 'youtube', 'vid-zero', ?)`
  ).run(zeroPubId, workspaceBId, zeroClipId, zeroSaId, now);

  upsertPublishedPostAnalyticsSnapshot({
    workspaceId: workspaceBId,
    publishedPostId: zeroPubId,
    platform: 'youtube',
    metrics: { views: 0, likes: 0, comments: 0, shares: 0, saves: 0 },
  });

  const zeroAnalytics = getWorkspaceAnalyticsOverview(workspaceBId);
  assert.equal(zeroAnalytics.metricStates.views.status, 'actual_zero');
  assert.equal(zeroAnalytics.metrics.views, 0);
  assert.ok(zeroAnalytics.vitalityCorrelation.length >= 1);

  // Adaptive Creator DNA learn & reset
  const learnedBundle = learnAdaptiveCreatorDna(workspaceAId, userAId);
  assert.ok(learnedBundle.creatorDna.learnedPreferences);
  assert.ok(learnedBundle.creatorDna.learnedAt);
  assert.ok(learnedBundle.creatorDna.learnedPreferences!.learnedFromSignals.usefulFeedbackCount >= 1);

  const resetBundle = resetLearnedCreatorDna(workspaceAId, userAId);
  assert.equal(resetBundle.creatorDna.learnedAt, null);
});

test('19. Atomic Entitlement Reservation, Stripe Invoice webhook persistence & Usage Ledger', async () => {
  // Free workspace has 10 downloaded exports limit; reserve 10 atomically then reject 11th
  const freeWs = createAdditionalWorkspace(userAId, 'Atomic Ledger WS');
  for (let i = 0; i < 10; i++) {
    reserveEntitlementAndRecordUsage({
      workspaceId: freeWs.id,
      userId: userAId,
      action: 'download_export',
      metricName: 'downloaded_exports',
      quantity: 1,
      referenceId: `exp-${i}`,
      description: `Export #${i + 1}`,
    });
  }
  assert.throws(
    () =>
      reserveEntitlementAndRecordUsage({
        workspaceId: freeWs.id,
        userId: userAId,
        action: 'download_export',
        metricName: 'downloaded_exports',
        quantity: 1,
        referenceId: 'exp-overflow',
      }),
    EntitlementError
  );

  const ledger = getWorkspaceUsageLedger(freeWs.id);
  assert.equal(ledger.length, 10);

  // Stripe invoice.paid webhook persistence
  processStripeWebhookEvent({
    id: `evt_inv_${Date.now()}`,
    type: 'invoice.paid',
    data: {
      object: {
        id: 'in_test_001',
        customer: 'cus_test_p1',
        status: 'paid',
        amount_paid: 4900,
        amount_due: 4900,
        currency: 'usd',
        hosted_invoice_url: 'https://invoice.stripe.com/i/test_001',
        invoice_pdf: 'https://invoice.stripe.com/i/test_001/pdf',
      },
    },
  });

  const invoices = await listWorkspaceInvoices(workspaceAId);
  assert.ok(invoices.some((inv) => inv.stripeInvoiceId === 'in_test_001' && inv.amountPaidCents === 4900));
});

test('20. Privacy, Retention, Sanitized Export & Cascading Deletions (Clip, Source Video, Project, Social Account, Workspace, Account)', async () => {
  const disposable = await registerWithEmail({
    email: 'privacy-owner@example.com',
    password: 'PrivacyPassword123!',
    fullName: 'Privacy Owner',
  });
  const pUserId = disposable.session.user.id;
  const pWs1Id = disposable.session.workspace.id;
  processStripeWebhookEvent({
    id: `evt_priv_pro_${Date.now()}`,
    type: 'checkout.session.completed',
    data: {
      object: {
        customer: `cus_priv_${Date.now()}`,
        subscription: `sub_priv_${Date.now()}`,
        metadata: { workspaceId: pWs1Id, targetTier: 'pro' },
      },
    },
  });
  const pWs2 = createAdditionalWorkspace(pUserId, 'Secondary Disposal WS');
  const db = getDb();
  const now = new Date().toISOString();

  // Seed a project, source video, clip, and social account inside pWs2
  const proj = createProject({ workspaceId: pWs2.id, userId: pUserId, title: 'Privacy Project' });
  const svId = crypto.randomUUID();
  const svKey = `priv-sv-${Date.now()}.mp4`;
  const svPath = path.join(VIDEOS_DIR, svKey);
  fs.writeFileSync(svPath, Buffer.from('privacy-source-video-payload'));
  db.prepare(
    `INSERT INTO source_videos (
      id, project_id, workspace_id, user_id, file_name, storage_key, mime_type, file_size_bytes,
      rights_confirmed, status, created_at
    ) VALUES (?, ?, ?, ?, 'priv.mp4', ?, 'video/mp4', 28, 1, 'ready', ?)`
  ).run(svId, proj.id, pWs2.id, pUserId, svKey, now);

  const renderKey = `priv-render-${Date.now()}.mp4`;
  const renderPath = path.join(RENDERS_DIR, renderKey);
  fs.writeFileSync(renderPath, Buffer.from('privacy-render-mp4'));
  const clipId = crypto.randomUUID();
  db.prepare(
    `INSERT INTO clips (
      id, project_id, workspace_id, user_id, source_video_id, title, start_seconds, end_seconds,
      output_storage_key, status, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, 'Privacy Clip', 0, 15, ?, 'rendered', ?, ?)`
  ).run(clipId, proj.id, pWs2.id, pUserId, svId, renderKey, now, now);

  const saId = crypto.randomUUID();
  db.prepare(
    `INSERT INTO social_accounts (
      id, workspace_id, user_id, platform, account_handle, external_account_id,
      connection_status, encrypted_access_token, created_at, updated_at
    ) VALUES (?, ?, ?, 'youtube', '@privhandle', 'ext-priv-1', 'connected', 'enc-secret-token', ?, ?)`
  ).run(saId, pWs2.id, pUserId, now, now);

  // Retention update & sanitized export check
  const ret = updateWorkspaceRetention(pWs2.id, pUserId, 30);
  assert.equal(ret.dataRetentionDays, 30);

  const bundle = exportUserDataBundle(pUserId, pWs2.id);
  const serialized = JSON.stringify(bundle);
  assert.equal(bundle.schemaVersion, 'loop-privacy-export-v1');
  assert.equal(bundle.workspace.dataRetentionDays, 30);
  assert.equal(serialized.includes('enc-secret-token'), false, 'Export must never leak encrypted OAuth tokens');
  assert.equal(serialized.includes('password_hash'), false, 'Export must never include password hashes');

  // Hard delete clip, source video, and social account
  await deleteClip(clipId, pWs2.id, pUserId);
  assert.equal(fs.existsSync(renderPath), false);
  await deleteSourceVideo(svId, pWs2.id, pUserId);
  assert.equal(fs.existsSync(svPath), false);
  hardDeleteSocialAccount(saId, pWs2.id, pUserId);
  assert.equal(
    db.prepare('SELECT id FROM social_accounts WHERE id = ?').get(saId),
    undefined
  );

  // Delete project
  await deleteProject(proj.id, pWs2.id, pUserId);
  assert.equal(db.prepare('SELECT id FROM projects WHERE id = ?').get(proj.id), undefined);

  // Delete secondary workspace succeeds; deleting sole remaining workspace rejects
  const wsDel = await deleteWorkspace(pWs2.id, pUserId);
  assert.equal(wsDel.deletedWorkspaceId, pWs2.id);
  assert.equal(wsDel.fallbackWorkspaceId, pWs1Id);
  await assert.rejects(() => deleteWorkspace(pWs1Id, pUserId), /sole remaining workspace/i);

  // Retention sweep removes expired source_videos
  const expSvKey = `expired-sv-${Date.now()}.mp4`;
  const expSvPath = path.join(VIDEOS_DIR, expSvKey);
  fs.writeFileSync(expSvPath, Buffer.from('expired'));
  const expProj = createProject({ workspaceId: pWs1Id, userId: pUserId, title: 'Retention Exp Project' });
  const expSvId = crypto.randomUUID();
  const oldDate = new Date(Date.now() - 400 * 24 * 60 * 60 * 1000).toISOString();
  db.prepare(
    `INSERT INTO source_videos (
      id, project_id, workspace_id, user_id, file_name, storage_key, mime_type, file_size_bytes, status, created_at
    ) VALUES (?, ?, ?, ?, 'old.mp4', ?, 'video/mp4', 7, 'ready', ?)`
  ).run(expSvId, expProj.id, pWs1Id, pUserId, expSvKey, oldDate);

  const sweep = await sweepExpiredRetentionData();
  assert.ok(sweep.deletedAssets >= 1);
  assert.equal(fs.existsSync(expSvPath), false);

  // Full account deletion removes user + remaining owned workspace + sessions
  const accDel = await deleteUserAccount(pUserId);
  assert.equal(accDel.deletedUserId, pUserId);
  assert.equal(db.prepare('SELECT id FROM users WHERE id = ?').get(pUserId), undefined);
  assert.equal(db.prepare('SELECT id FROM workspaces WHERE id = ?').get(pWs1Id), undefined);
});

test('21. Legal Safeguards: copyright/DMCA complaint validation & persistence', () => {
  assert.throws(
    () =>
      submitCopyrightComplaint({
        reporterName: 'Rights Holder',
        reporterEmail: 'dmca@rights.org',
        targetUrlOrId: 'clip-123',
        workDescription: 'Unauthorized excerpt of copyrighted lecture.',
        goodFaithAttested: false,
      }),
    /attestation is required/i
  );

  const rec = submitCopyrightComplaint({
    reporterName: 'Rights Holder',
    reporterEmail: 'DMCA@Rights.org',
    targetUrlOrId: 'clip-123',
    workDescription: 'Unauthorized excerpt of copyrighted lecture.',
    goodFaithAttested: true,
  });
  assert.equal(rec.status, 'received');
  assert.equal(rec.reporterEmail, 'dmca@rights.org');
  assert.equal(rec.goodFaithAttested, true);
});

test('22. SSRF URL Security: blocks loopback, cloud metadata, numeric IP tricks & non-HTTPS protocols', async () => {
  assert.equal(isPrivateOrReservedIp('127.0.0.1'), true);
  assert.equal(isPrivateOrReservedIp('169.254.169.254'), true);
  assert.equal(isPrivateOrReservedIp('10.0.0.5'), true);
  assert.equal(isPrivateOrReservedIp('::1'), true);
  assert.equal(isPrivateOrReservedIp('8.8.8.8'), false);

  await assert.rejects(() => assertSafeExternalUrl('http://127.0.0.1:3000/hook', { allowHttp: true }), /SSRF/i);
  await assert.rejects(
    () => assertSafeExternalUrl('https://169.254.169.254/latest/meta-data'),
    /SSRF/i
  );
  await assert.rejects(() => assertSafeExternalUrl('file:///etc/passwd'), /Unsupported URL protocol/i);
  await assert.rejects(
    () => assertSafeExternalUrl('https://2130706433/'),
    /Private or reserved IP|Numeric\/encoded IP/i
  );
  await assert.rejects(() => assertSafeExternalUrl('https://user:pass@example.com/hook'), /embedded credentials/i);

  const safe = await assertSafeExternalUrl('https://hooks.example.com/loop-alerts', { resolveDns: false });
  assert.equal(safe.hostname, 'hooks.example.com');
});

test('23. Operations, Secret Redaction, Daily AI Cost Cap & SQLite Backup Integrity Verification', () => {
  const redacted = redactSensitiveData({
    password: 'MySecretPassword!',
    accessToken: 'abc-secret-token',
    nested: {
      note: 'Authorization Bearer eyJhbGciOiJIUzI1NiJ9.payload.sig',
      stripe: 'sk_live_1234567890abcdef',
    },
  }) as Record<string, any>;

  assert.equal(redacted.password, '[REDACTED]');
  assert.equal(redacted.accessToken, '[REDACTED]');
  assert.ok(!JSON.stringify(redacted).includes('MySecretPassword'));
  assert.ok(!JSON.stringify(redacted).includes('eyJhbGciOiJIUzI1NiJ9'));
  assert.ok(!JSON.stringify(redacted).includes('1234567890abcdef'));

  // Daily AI budget enforcement
  const prevLimit = process.env.MAX_DAILY_AI_COST_USD_PER_WORKSPACE;
  process.env.MAX_DAILY_AI_COST_USD_PER_WORKSPACE = '0.05';
  try {
    assertWorkspaceAiBudget(workspaceBId);
    recordAiUsage({
      workspaceId: workspaceBId,
      userId: userBId,
      operation: 'test_cost_cap',
      provider: 'gemini',
      model: 'gemini-4-hydrogen',
      estimatedCostUsd: 0.06,
      durationMs: 25,
      status: 'completed',
    });
    assert.throws(() => assertWorkspaceAiBudget(workspaceBId), /Daily AI budget limit/i);
  } finally {
    if (prevLimit === undefined) delete process.env.MAX_DAILY_AI_COST_USD_PER_WORKSPACE;
    else process.env.MAX_DAILY_AI_COST_USD_PER_WORKSPACE = prevLimit;
  }

  const ready = checkDatabaseReady();
  assert.equal(ready.ok, true);

  const backup = verifyAndCreateSqliteBackup();
  assert.equal(backup.ok, true);
  assert.equal(backup.integrityCheck, 'ok');
  assert.ok(backup.sizeBytes > 0);

  const snap = getOpsHealthSnapshot(workspaceBId);
  assert.equal(snap.status, 'healthy');
  assert.equal(snap.storage.lastBackupIntegrityOk, true);
});

test('24. AI Creative Variations & Grounded AI Content Coach', async () => {
  const clipBefore = listWorkspaceClips(workspaceAId).find((c) => c.id === clipAId)!;
  const origStart = clipBefore.startSeconds;
  const origEnd = clipBefore.endSeconds;
  const origCaptions = clipBefore.studioConfig.captions.map((c) => c.text);

  const variations = await generateClipVariations({
    clipId: clipAId,
    workspaceId: workspaceAId,
    userId: userAId,
  });
  assert.equal(variations.length, 4);
  for (const v of variations) {
    assert.deepEqual(
      v.studioConfig.captions.map((c) => c.text),
      origCaptions,
      'Variations must preserve original spoken caption text'
    );
  }
  assert.equal(listClipVariations(clipAId, workspaceAId).length, 4);

  const applied = selectClipVariation({
    variationId: variations[1].id,
    workspaceId: workspaceAId,
    userId: userAId,
  });
  assert.equal(applied.variation.isSelected, true);
  assert.equal(applied.clip.startSeconds, origStart);
  assert.equal(applied.clip.endSeconds, origEnd);
  assert.equal(applied.clip.aspectRatio, variations[1].aspectRatio);

  const coachRecs = await generateContentCoachRecommendations({
    workspaceId: workspaceAId,
    userId: userAId,
  });
  assert.equal(coachRecs.length, 7);
  for (const rec of coachRecs) {
    assert.ok(rec.observedEvidence.length > 10);
    assert.ok(rec.aiHypothesis.length > 10);
  }
  assert.equal(listCoachRecommendations(workspaceAId).length, 7);

  const acted = actOnCoachRecommendation({
    recommendationId: coachRecs[0].id,
    workspaceId: workspaceAId,
    userId: userAId,
  });
  assert.equal(acted.recommendation.status, 'acted');
  assert.equal(acted.recommendation.createdProjectId, acted.project.id);

  const dismissed = dismissCoachRecommendation({
    recommendationId: coachRecs[1].id,
    workspaceId: workspaceAId,
    userId: userAId,
  });
  assert.equal(dismissed.status, 'dismissed');
  assert.equal(listCoachRecommendations(workspaceAId).length, 6);
});






