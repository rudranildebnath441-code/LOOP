import { type ChildProcess, execFile } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import {
  AUDIO_DIR,
  BROLL_DIR,
  MUSIC_DIR,
  RENDERS_DIR,
  VIDEOS_DIR,
  getMaxRenderConcurrency,
  isFfmpegAvailable,
} from '../config/env.ts';
import { getDb } from '../db/sqlite.ts';
import {
  analyzeTranscriptWithCreatorDna,
  getAudioSilenceIntervals,
  transcribeAudioFile,
} from './aiService.ts';
import { createNotification, recordAuditLog } from './auditService.ts';
import { getCreatorSessionBundle } from './creatorDnaService.ts';
import { getWorkspaceEntitlementState } from './entitlementService.ts';
import { acceptCandidateAsClip, triggerClipRender } from './projectService.ts';
import {
  incrementFailureCounter,
  logStructuredEvent,
  setActiveWorkersGauge,
} from './opsService.ts';
import { emitWorkspaceEvent } from './realtimeHub.ts';
import { executeSocialPublishJob } from './socialDistributionService.ts';
import {
  ensureLocalMediaFile,
  isR2Configured,
  putObjectToR2FromFile,
} from './storageService.ts';
import type {
  AiDiscoveryConfig,
  DeadLetterJobRecord,
  JobStatus,
  JobType,
  StudioEditConfig,
} from '../../src/types/loop.ts';

const execFileAsync = promisify(execFile);

const WORKER_ID = `worker-${process.pid}`;
const activeJobIds = new Set<string>();
const runningChildProcesses = new Map<string, ChildProcess>();

function resolveSafePath(baseDir: string, storageKey: string): string {
  const safeName = path.basename(storageKey);
  const resolved = path.resolve(baseDir, safeName);
  if (!resolved.startsWith(baseDir + path.sep)) {
    throw new Error('Invalid media storage path.');
  }
  return resolved;
}

function mapJobRow(j: Record<string, any>) {
  return {
    id: j.id,
    workspaceId: j.workspace_id,
    projectId: j.project_id,
    clipId: j.clip_id,
    jobType: j.job_type,
    stageLabel: j.stage_label || null,
    status: j.status,
    progress: Number(j.progress || 0),
    attempts: Number(j.attempts || 0),
    maxAttempts: Number(j.max_attempts || 3),
    priority: Number(j.priority ?? 5),
    idempotencyKey: j.idempotency_key || null,
    nextRunAt: j.next_run_at || null,
    queuedAt: j.queued_at || j.created_at,
    waitMs: j.wait_ms !== null && j.wait_ms !== undefined ? Number(j.wait_ms) : null,
    processingMs: j.processing_ms !== null && j.processing_ms !== undefined ? Number(j.processing_ms) : null,
    workerId: j.worker_id || null,
    errorMessage: j.error_message,
    createdAt: j.created_at,
    updatedAt: j.updated_at,
    completedAt: j.completed_at,
  };
}

function emitJobUpdate(jobId: string) {
  const db = getDb();
  const j = db.prepare('SELECT * FROM render_jobs WHERE id = ?').get(jobId) as Record<string, any> | undefined;
  if (!j) return;
  emitWorkspaceEvent(j.workspace_id, 'job:updated', {
    job: mapJobRow(j),
  });
}

function updateJobStage(jobId: string, progress: number, stageLabel: string) {
  const db = getDb();
  db.prepare('UPDATE render_jobs SET progress = ?, stage_label = ?, updated_at = ? WHERE id = ?').run(
    progress,
    stageLabel,
    new Date().toISOString(),
    jobId
  );
  emitJobUpdate(jobId);
}

export function enqueueJob(params: {
  workspaceId: string;
  userId: string;
  projectId?: string | null;
  clipId?: string | null;
  jobType: JobType;
  stageLabel?: string;
  payload: Record<string, unknown>;
  priority?: number;
  idempotencyKey?: string;
  maxAttempts?: number;
}): string {
  const db = getDb();

  if (params.idempotencyKey) {
    const existing = db
      .prepare(
        `SELECT id FROM render_jobs
         WHERE workspace_id = ? AND idempotency_key = ?
           AND status IN ('queued', 'processing', 'retrying', 'completed')
         LIMIT 1`
      )
      .get(params.workspaceId, params.idempotencyKey) as { id: string } | undefined;
    if (existing) {
      return existing.id;
    }
  }

  let priority = params.priority;
  if (priority === undefined) {
    try {
      const ent = getWorkspaceEntitlementState(params.workspaceId);
      priority = ent.plan.tier === 'agency' || ent.plan.tier === 'pro' ? 10 : ent.plan.tier === 'creator' ? 7 : 5;
    } catch {
      priority = 5;
    }
  }

  const jobId = crypto.randomUUID();
  const now = new Date().toISOString();
  const maxAttempts = Math.max(1, Math.min(6, Number(params.maxAttempts || 3)));

  db.prepare(
    `INSERT INTO render_jobs (
      id, workspace_id, user_id, project_id, clip_id, job_type, stage_label, status, progress,
      attempts, max_attempts, priority, idempotency_key, next_run_at, queued_at, payload, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, 'queued', 0, 0, ?, ?, ?, NULL, ?, ?, ?, ?)`
  ).run(
    jobId,
    params.workspaceId,
    params.userId,
    params.projectId ?? null,
    params.clipId ?? null,
    params.jobType,
    params.stageLabel ?? 'Queued',
    maxAttempts,
    priority,
    params.idempotencyKey ?? null,
    now,
    JSON.stringify(params.payload),
    now,
    now
  );

  emitJobUpdate(jobId);
  scheduleJobExecution(jobId);
  return jobId;
}

export function cancelJob(jobId: string, workspaceId: string, userId: string): void {
  const db = getDb();
  const job = db
    .prepare('SELECT id, status, project_id, clip_id FROM render_jobs WHERE id = ? AND workspace_id = ?')
    .get(jobId, workspaceId) as
    | { id: string; status: JobStatus; project_id: string | null; clip_id: string | null }
    | undefined;

  if (!job) throw new Error('Job not found.');
  if (job.status === 'completed' || job.status === 'cancelled' || job.status === 'dead_letter') {
    return;
  }

  const child = runningChildProcesses.get(jobId);
  if (child) {
    child.kill('SIGTERM');
    runningChildProcesses.delete(jobId);
  }

  const now = new Date().toISOString();
  db.prepare(
    `UPDATE render_jobs
     SET status = 'cancelled', stage_label = 'Cancelled by user', error_message = NULL, updated_at = ?
     WHERE id = ?`
  ).run(now, jobId);

  if (job.clip_id) {
    db.prepare('UPDATE clips SET status = ?, updated_at = ? WHERE id = ?').run('draft', now, job.clip_id);
    emitWorkspaceEvent(workspaceId, 'clip:updated', { projectId: job.project_id, clipId: job.clip_id });
  }

  emitJobUpdate(jobId);

  recordAuditLog({
    userId,
    workspaceId,
    action: 'job.cancelled',
    resourceType: 'render_job',
    resourceId: jobId,
  });
}

export function retryJob(jobId: string, workspaceId: string, userId: string): void {
  const db = getDb();
  const job = db
    .prepare('SELECT id, status FROM render_jobs WHERE id = ? AND workspace_id = ?')
    .get(jobId, workspaceId) as { id: string; status: JobStatus } | undefined;

  if (!job) throw new Error('Job not found.');
  if (job.status === 'completed') {
    throw new Error('Completed jobs are immutable and cannot be retried.');
  }
  if (job.status === 'processing' || job.status === 'queued') return;

  const now = new Date().toISOString();
  db.prepare(
    `UPDATE render_jobs
     SET status = 'queued', stage_label = 'Retrying', progress = 0, next_run_at = NULL, queued_at = ?, error_message = NULL, updated_at = ?
     WHERE id = ?`
  ).run(now, now, jobId);

  emitJobUpdate(jobId);

  recordAuditLog({
    userId,
    workspaceId,
    action: 'job.retried',
    resourceType: 'render_job',
    resourceId: jobId,
  });

  scheduleJobExecution(jobId);
}

export function listDeadLetterJobs(workspaceId: string): DeadLetterJobRecord[] {
  const db = getDb();
  const rows = db
    .prepare('SELECT * FROM dead_letter_jobs WHERE workspace_id = ? AND requeued_at IS NULL ORDER BY failed_at DESC LIMIT 50')
    .all(workspaceId) as Array<Record<string, any>>;

  return rows.map((r) => ({
    id: r.id,
    originalJobId: r.original_job_id,
    workspaceId: r.workspace_id,
    projectId: r.project_id || null,
    clipId: r.clip_id || null,
    jobType: r.job_type as JobType,
    attempts: Number(r.attempts || 0),
    errorMessage: r.error_message,
    payload: r.payload || '{}',
    failedAt: r.failed_at,
    requeuedAt: r.requeued_at || null,
  }));
}

export function requeueDeadLetterJob(dlqId: string, workspaceId: string, userId: string): string {
  const db = getDb();
  const dlq = db
    .prepare('SELECT * FROM dead_letter_jobs WHERE id = ? AND workspace_id = ?')
    .get(dlqId, workspaceId) as Record<string, any> | undefined;
  if (!dlq) {
    throw new Error('Dead-letter job not found.');
  }

  let payload: Record<string, unknown> = {};
  try {
    payload = JSON.parse(dlq.payload || '{}') as Record<string, unknown>;
  } catch {
    payload = {};
  }

  const newJobId = enqueueJob({
    workspaceId,
    userId,
    projectId: dlq.project_id || null,
    clipId: dlq.clip_id || null,
    jobType: dlq.job_type as JobType,
    stageLabel: 'Requeued from Dead-Letter Queue',
    payload,
    priority: 8,
  });

  db.prepare('UPDATE dead_letter_jobs SET requeued_at = ? WHERE id = ?').run(new Date().toISOString(), dlqId);

  recordAuditLog({
    userId,
    workspaceId,
    action: 'job.dead_letter_requeued',
    resourceType: 'render_job',
    resourceId: newJobId,
    metadata: { deadLetterId: dlqId, originalJobId: dlq.original_job_id },
  });

  return newJobId;
}

function drainJobQueue() {
  const db = getDb();
  const maxConcurrency = getMaxRenderConcurrency();
  if (activeJobIds.size >= maxConcurrency) return;

  const availableSlots = maxConcurrency - activeJobIds.size;
  const nowIso = new Date().toISOString();
  const candidates = db
    .prepare(
      `SELECT id
       FROM render_jobs
       WHERE status IN ('queued', 'retrying')
         AND (next_run_at IS NULL OR next_run_at <= ?)
       ORDER BY priority DESC, created_at ASC
       LIMIT ?`
    )
    .all(nowIso, availableSlots + activeJobIds.size + 4) as Array<{ id: string }>;

  for (const cand of candidates) {
    if (activeJobIds.size >= maxConcurrency) break;
    if (activeJobIds.has(cand.id)) continue;
    activeJobIds.add(cand.id);
    setActiveWorkersGauge(activeJobIds.size);
    setTimeout(() => {
      void executeJob(cand.id).finally(() => {
        activeJobIds.delete(cand.id);
        setActiveWorkersGauge(activeJobIds.size);
        drainJobQueue();
      });
    }, 60);
  }
}

function scheduleJobExecution(_jobId?: string) {
  drainJobQueue();
}

export function cleanupOrphanedWorkerTempFiles(): number {
  let removed = 0;
  try {
    const db = getDb();
    const referencedRenders = new Set(
      (db.prepare('SELECT output_storage_key FROM clips WHERE output_storage_key IS NOT NULL').all() as Array<{
        output_storage_key: string;
      }>).map((r) => path.basename(r.output_storage_key))
    );
    const cutoff = Date.now() - 1000 * 60 * 60 * 2;

    if (fs.existsSync(RENDERS_DIR)) {
      for (const file of fs.readdirSync(RENDERS_DIR)) {
        const base = path.basename(file);
        const full = path.resolve(RENDERS_DIR, base);
        if (!full.startsWith(RENDERS_DIR + path.sep)) continue;
        const stat = fs.statSync(full);
        if (base.endsWith('.ass') && stat.mtimeMs < cutoff) {
          fs.unlinkSync(full);
          removed++;
        } else if (base.endsWith('.mp4') && !referencedRenders.has(base) && stat.mtimeMs < cutoff) {
          fs.unlinkSync(full);
          removed++;
        }
      }
    }
  } catch {
    // non-fatal temp cleanup
  }
  return removed;
}

export function recoverPendingJobsOnStartup(): number {
  const db = getDb();
  const now = new Date().toISOString();

  cleanupOrphanedWorkerTempFiles();

  db.prepare(
    `UPDATE render_jobs
     SET status = 'queued', stage_label = 'Recovered after server restart', next_run_at = NULL, updated_at = ?
     WHERE status IN ('processing', 'retrying')`
  ).run(now);

  // Reset clips stuck in 'rendering' if their render job is no longer active
  db.prepare(
    `UPDATE clips
     SET status = 'draft', updated_at = ?
     WHERE status = 'rendering'
       AND NOT EXISTS (
         SELECT 1 FROM render_jobs rj
         WHERE rj.clip_id = clips.id AND rj.job_type = 'video_render' AND rj.status IN ('queued', 'processing', 'retrying')
       )`
  ).run(now);

  const pending = db
    .prepare("SELECT id FROM render_jobs WHERE status = 'queued' ORDER BY priority DESC, created_at ASC")
    .all() as Array<{ id: string }>;

  drainJobQueue();
  return pending.length;
}

async function executeJob(jobId: string): Promise<void> {
  const db = getDb();
  const row = db.prepare('SELECT * FROM render_jobs WHERE id = ?').get(jobId) as Record<string, any> | undefined;
  if (!row || row.status === 'cancelled' || row.status === 'completed' || row.status === 'dead_letter') {
    return;
  }

  const startMs = Date.now();
  const startedAt = new Date(startMs).toISOString();
  const queuedMs = Date.parse(row.queued_at || row.created_at);
  const waitMs = Number.isFinite(queuedMs) ? Math.max(0, startMs - queuedMs) : 0;
  const attempts = Number(row.attempts || 0) + 1;

  db.prepare(
    `UPDATE render_jobs
     SET status = 'processing', progress = 10, stage_label = 'Starting', attempts = ?,
         started_at = ?, wait_ms = ?, worker_id = ?, next_run_at = NULL, updated_at = ?
     WHERE id = ? AND status IN ('queued', 'retrying')`
  ).run(attempts, startedAt, waitMs, WORKER_ID, startedAt, jobId);
  emitJobUpdate(jobId);

  try {
    const payload = JSON.parse(row.payload || '{}') as Record<string, any>;
    const jobType = row.job_type as JobType;

    if (jobType === 'transcription') {
      await runTranscriptionJob(row, payload);
    } else if (jobType === 'ai_clip_analysis') {
      await runAiAnalysisJob(row, payload);
    } else if (jobType === 'video_render') {
      await runFfmpegRenderJob(row, payload);
    } else if (jobType === 'social_publish') {
      await executeSocialPublishJob(row, payload);
    } else {
      throw new Error(`Unsupported job type: ${jobType}`);
    }

    const latest = db.prepare('SELECT status FROM render_jobs WHERE id = ?').get(jobId) as
      | { status: JobStatus }
      | undefined;
    if (latest?.status === 'cancelled') return;

    const endMs = Date.now();
    const completedAt = new Date(endMs).toISOString();
    const processingMs = Math.max(1, endMs - startMs);
    db.prepare(
      `UPDATE render_jobs
       SET status = 'completed', stage_label = 'Completed', progress = 100,
           processing_ms = ?, completed_at = ?, updated_at = ?
       WHERE id = ?`
    ).run(processingMs, completedAt, completedAt, jobId);
    emitJobUpdate(jobId);
    logStructuredEvent({
      event: 'worker.job_completed',
      workspaceId: row.workspace_id,
      userId: row.user_id,
      jobId,
      projectId: row.project_id,
      stage: row.job_type,
      durationMs: processingMs,
    });
  } catch (err: any) {
    const latest = db.prepare('SELECT status FROM render_jobs WHERE id = ?').get(jobId) as
      | { status: JobStatus }
      | undefined;
    if (latest?.status === 'cancelled') return;

    const message = err instanceof Error ? err.message : 'Background job failed.';
    const failedAt = new Date().toISOString();
    const maxAttempts = Number(row.max_attempts || 3);
    const isTransient = /429|503|timeout|ECONNRESET|ETIMEDOUT|rate limit/i.test(message);
    const shouldRetry = isTransient && attempts < maxAttempts;

    if (shouldRetry) {
      const backoffMs = Math.min(60000, 1500 * Math.pow(2, attempts - 1));
      const nextRunAt = new Date(Date.now() + backoffMs).toISOString();
      db.prepare(
        `UPDATE render_jobs
         SET status = 'retrying', stage_label = ?, error_message = ?, next_run_at = ?, updated_at = ?
         WHERE id = ?`
      ).run(
        `Retrying in ${Math.round(backoffMs / 1000)}s (attempt ${attempts}/${maxAttempts})`,
        message,
        nextRunAt,
        failedAt,
        jobId
      );
      emitJobUpdate(jobId);

      setTimeout(() => {
        drainJobQueue();
      }, backoffMs + 50);
    } else {
      // Archive exhausted or non-transient job into dead_letter_jobs
      const dlqId = crypto.randomUUID();
      db.exec('BEGIN');
      try {
        db.prepare(
          `INSERT INTO dead_letter_jobs (
            id, original_job_id, workspace_id, user_id, project_id, clip_id, job_type,
            payload, error_message, attempts, failed_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        ).run(
          dlqId,
          jobId,
          row.workspace_id,
          row.user_id,
          row.project_id ?? null,
          row.clip_id ?? null,
          row.job_type,
          row.payload || '{}',
          message,
          attempts,
          failedAt
        );

        db.prepare(
          `UPDATE render_jobs
           SET status = 'dead_letter', stage_label = 'Moved to Dead-Letter Queue', error_message = ?, updated_at = ?
           WHERE id = ?`
        ).run(message, failedAt, jobId);

        if (row.project_id) {
          db.prepare('UPDATE projects SET status = ?, updated_at = ? WHERE id = ?').run('failed', failedAt, row.project_id);
        }
        if (row.clip_id) {
          db.prepare('UPDATE clips SET status = ?, updated_at = ? WHERE id = ?').run('failed', failedAt, row.clip_id);
        }
        db.exec('COMMIT');
      } catch (dlqErr) {
        db.exec('ROLLBACK');
        throw dlqErr;
      }

      if (row.project_id) {
        emitWorkspaceEvent(row.workspace_id, 'project:updated', { projectId: row.project_id });
      }
      if (row.clip_id) {
        emitWorkspaceEvent(row.workspace_id, 'clip:updated', { projectId: row.project_id, clipId: row.clip_id });
      }

      emitJobUpdate(jobId);

      const failureCat =
        row.job_type === 'transcription'
          ? 'transcription'
          : row.job_type === 'ai_clip_analysis'
            ? 'ai'
            : row.job_type === 'social_publish'
              ? 'publish'
              : 'ffmpeg';
      incrementFailureCounter(failureCat);
      logStructuredEvent({
        level: 'error',
        event: 'worker.job_dead_letter',
        workspaceId: row.workspace_id,
        userId: row.user_id,
        jobId,
        projectId: row.project_id,
        stage: row.job_type,
        errorCategory: failureCat,
        metadata: { attempts, error: message },
      });

      recordAuditLog({
        userId: row.user_id,
        workspaceId: row.workspace_id,
        action: 'processing.dead_letter',
        resourceType: 'render_job',
        resourceId: jobId,
        metadata: { dlqId, jobType: row.job_type, attempts, error: message },
      });

      createNotification({
        userId: row.user_id,
        workspaceId: row.workspace_id,
        title: 'Processing failed',
        message,
        category: row.job_type === 'video_render' ? 'render' : 'ai',
      });
    }
  }
}

async function runTranscriptionJob(jobRow: Record<string, any>, payload: Record<string, any>) {
  const db = getDb();
  const projectId = String(jobRow.project_id || payload.projectId);
  const sourceVideoId = String(payload.sourceVideoId);
  const sourceVideo = db
    .prepare('SELECT id, storage_key, duration_seconds FROM source_videos WHERE id = ?')
    .get(sourceVideoId) as { id: string; storage_key: string; duration_seconds: number | null } | undefined;

  if (!sourceVideo) {
    throw new Error('Source video not found for transcription.');
  }

  if (!isFfmpegAvailable()) {
    throw new Error('FFmpeg is required to extract audio for transcription.');
  }

  const inputVideoPath = resolveSafePath(VIDEOS_DIR, sourceVideo.storage_key);
  const audioFileName = `${sourceVideo.id}.mp3`;
  const outputAudioPath = resolveSafePath(AUDIO_DIR, audioFileName);

  updateJobStage(jobRow.id, 25, 'Extracting audio track');
  await execFileAsync(
    'ffmpeg',
    ['-y', '-i', inputVideoPath, '-vn', '-acodec', 'libmp3lame', '-ar', '16000', '-ac', '1', '-b:a', '64k', outputAudioPath],
    { timeout: 120000 }
  );

  if (!fs.existsSync(outputAudioPath) || fs.statSync(outputAudioPath).size === 0) {
    throw new Error('No audio stream could be extracted from this video. Upload a video with audio or paste a transcript.');
  }

  const bundle = getCreatorSessionBundle(jobRow.user_id, jobRow.workspace_id);
  updateJobStage(jobRow.id, 55, 'Transcribing speech');
  const transcription = await transcribeAudioFile({
    audioPath: outputAudioPath,
    durationSeconds: sourceVideo.duration_seconds,
    languageHint: bundle?.creatorDna.contentLanguage || 'English',
  });

  const transcriptId = crypto.randomUUID();
  const now = new Date().toISOString();
  const wordCount = transcription.fullText.split(/\s+/).filter(Boolean).length;

  db.exec('BEGIN');
  try {
    db.prepare(
      `INSERT INTO transcripts (id, source_video_id, project_id, workspace_id, language, provider, full_text, word_count, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      transcriptId,
      sourceVideo.id,
      projectId,
      jobRow.workspace_id,
      transcription.language,
      transcription.provider,
      transcription.fullText,
      wordCount,
      now
    );

    transcription.segments.forEach((seg, idx) => {
      db.prepare(
        `INSERT INTO transcript_segments (id, transcript_id, segment_index, start_seconds, end_seconds, speaker, text, confidence, word_timings)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
      ).run(
        crypto.randomUUID(),
        transcriptId,
        idx,
        seg.startSeconds,
        seg.endSeconds,
        seg.speaker,
        seg.text,
        seg.confidence,
        seg.wordTimings ? JSON.stringify(seg.wordTimings) : null
      );
    });

    db.prepare('UPDATE source_videos SET status = ?, ingestion_state = ? WHERE id = ?').run(
      'ready',
      'completed',
      sourceVideo.id
    );
    db.prepare('UPDATE projects SET status = ?, updated_at = ? WHERE id = ?').run('analyzing', now, projectId);
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }

  recordAuditLog({
    userId: jobRow.user_id,
    workspaceId: jobRow.workspace_id,
    action: 'transcription.completed',
    resourceType: 'transcript',
    resourceId: transcriptId,
    metadata: { provider: transcription.provider, wordCount },
  });

  emitWorkspaceEvent(jobRow.workspace_id, 'transcript:ready', { projectId, transcriptId });
  emitWorkspaceEvent(jobRow.workspace_id, 'project:updated', { projectId });

  if (payload.autoAnalyze !== false) {
    enqueueJob({
      workspaceId: jobRow.workspace_id,
      userId: jobRow.user_id,
      projectId,
      jobType: 'ai_clip_analysis',
      stageLabel: 'Queued for AI moment discovery & Vitality scoring',
      payload: {
        projectId,
        transcriptId,
        autoGenerateShorts: true,
        discoveryConfig: payload.discoveryConfig || {},
      },
    });
  }
}

export function autoPromoteAndQueueShorts(params: {
  projectId: string;
  workspaceId: string;
  userId: string;
  maxShorts?: number;
}): { promotedClipIds: string[]; renderJobIds: string[]; skippedForQuota: boolean } {
  const db = getDb();
  const maxShorts = params.maxShorts ?? 3;
  const sourceVideo = db
    .prepare('SELECT id FROM source_videos WHERE project_id = ? ORDER BY created_at DESC LIMIT 1')
    .get(params.projectId) as { id: string } | undefined;

  if (!sourceVideo || !isFfmpegAvailable()) {
    return { promotedClipIds: [], renderJobIds: [], skippedForQuota: false };
  }

  const ent = getWorkspaceEntitlementState(params.workspaceId);
  const remainingRenders = Math.max(0, ent.plan.renderedClipsPerMonth - ent.usage.renderedClips);
  if (remainingRenders === 0) {
    return { promotedClipIds: [], renderJobIds: [], skippedForQuota: true };
  }

  const topCandidates = db
    .prepare(
      `SELECT id
       FROM clip_candidates
       WHERE project_id = ? AND workspace_id = ? AND status = 'suggested'
       ORDER BY vitality_score DESC, relevance_score DESC
       LIMIT ?`
    )
    .all(params.projectId, params.workspaceId, Math.min(maxShorts, remainingRenders)) as Array<{ id: string }>;

  const promotedClipIds: string[] = [];
  const renderJobIds: string[] = [];

  for (const cand of topCandidates) {
    const clip = acceptCandidateAsClip({
      candidateId: cand.id,
      workspaceId: params.workspaceId,
      userId: params.userId,
    });
    promotedClipIds.push(clip.id);
    const renderJobId = triggerClipRender(clip.id, params.workspaceId, params.userId);
    renderJobIds.push(renderJobId);
  }

  if (promotedClipIds.length > 0) {
    emitWorkspaceEvent(params.workspaceId, 'shorts:queued', {
      projectId: params.projectId,
      clipIds: promotedClipIds,
      renderJobIds,
    });
    recordAuditLog({
      userId: params.userId,
      workspaceId: params.workspaceId,
      action: 'shorts.auto_queued',
      resourceType: 'project',
      resourceId: params.projectId,
      metadata: { count: promotedClipIds.length },
    });
  }

  return { promotedClipIds, renderJobIds, skippedForQuota: false };
}

async function runAiAnalysisJob(jobRow: Record<string, any>, payload: Record<string, any>) {
  const db = getDb();
  const projectId = String(jobRow.project_id || payload.projectId);
  const project = db
    .prepare('SELECT id, title, user_id, workspace_id, discovery_config FROM projects WHERE id = ?')
    .get(projectId) as
    | { id: string; title: string; user_id: string; workspace_id: string; discovery_config?: string }
    | undefined;
  if (!project) {
    throw new Error('Project not found for AI clip analysis.');
  }

  const transcript = db
    .prepare('SELECT id, full_text FROM transcripts WHERE project_id = ? ORDER BY created_at DESC LIMIT 1')
    .get(projectId) as { id: string; full_text: string } | undefined;

  if (!transcript || !transcript.full_text.trim()) {
    throw new Error('A transcript is required before running AI moment analysis.');
  }

  const segments = db
    .prepare('SELECT start_seconds, end_seconds, speaker, text FROM transcript_segments WHERE transcript_id = ? ORDER BY segment_index ASC')
    .all(transcript.id) as Array<{ start_seconds: number; end_seconds: number; speaker: string; text: string }>;

  const bundle = getCreatorSessionBundle(project.user_id, project.workspace_id);
  if (!bundle) {
    throw new Error('Creator DNA profile not found.');
  }

  const sourceVideo = db
    .prepare('SELECT id, duration_seconds FROM source_videos WHERE project_id = ? ORDER BY created_at DESC LIMIT 1')
    .get(projectId) as { id: string; duration_seconds: number | null } | undefined;

  let projectDiscoveryConfig: AiDiscoveryConfig = {};
  try {
    if (project.discovery_config) {
      projectDiscoveryConfig = JSON.parse(project.discovery_config) as AiDiscoveryConfig;
    }
  } catch {
    projectDiscoveryConfig = {};
  }
  const effectiveDiscoveryConfig: AiDiscoveryConfig = {
    ...projectDiscoveryConfig,
    ...((payload.discoveryConfig as AiDiscoveryConfig) || {}),
  };

  let silenceIntervals: Array<{ startSeconds: number; endSeconds: number }> = [];
  if (sourceVideo) {
    const audioCandidatePath = resolveSafePath(AUDIO_DIR, `${sourceVideo.id}.mp3`);
    if (fs.existsSync(audioCandidatePath)) {
      silenceIntervals = await getAudioSilenceIntervals(audioCandidatePath);
    }
  }

  updateJobStage(jobRow.id, 40, 'Analysing hooks, context & Vitality Score');

  const candidates = await analyzeTranscriptWithCreatorDna({
    projectTitle: project.title,
    transcriptText: transcript.full_text,
    segments: segments.map((s) => ({
      startSeconds: Number(s.start_seconds),
      endSeconds: Number(s.end_seconds),
      speaker: s.speaker,
      text: s.text,
    })),
    durationSeconds: sourceVideo?.duration_seconds ?? null,
    creatorDna: bundle.creatorDna,
    discoveryConfig: effectiveDiscoveryConfig,
    silenceIntervals,
  });

  updateJobStage(jobRow.id, 78, 'Scoring Vitality & validating boundaries');

  const now = new Date().toISOString();
  db.exec('BEGIN');
  try {
    for (const c of candidates) {
      db.prepare(
        `INSERT INTO clip_candidates (
          id, project_id, workspace_id, transcript_id, title, hook_line, transcript_excerpt,
          content_category, rationale, suggested_description, target_platforms,
          start_seconds, end_seconds, vitality_score, relevance_score, clarity_score, engagement_score,
          speaker_info, silence_ratio, replay_potential, quality_breakdown,
          scoring_version, analysis_modality, confidence_level, vitality_explanation,
          status, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'suggested', ?)`
      ).run(
        crypto.randomUUID(),
        projectId,
        project.workspace_id,
        transcript.id,
        c.title,
        c.hookLine,
        c.transcriptExcerpt,
        c.contentCategory,
        c.rationale,
        c.suggestedDescription,
        JSON.stringify(c.targetPlatforms),
        c.startSeconds,
        c.endSeconds,
        c.vitalityScore,
        c.relevanceScore,
        c.clarityScore,
        c.engagementScore,
        c.speakerInfo,
        c.silenceRatio,
        c.replayPotential,
        JSON.stringify(c.qualityBreakdown),
        c.scoringVersion,
        c.analysisModality,
        c.confidenceLevel,
        JSON.stringify(c.vitalityEvaluation),
        now
      );
    }

    db.prepare('UPDATE projects SET status = ?, updated_at = ? WHERE id = ?').run('ready', now, projectId);

    const periodMonth = now.slice(0, 7);
    db.prepare(
      `INSERT INTO usage_records (id, workspace_id, user_id, metric_name, quantity, reference_id, description, period_month, created_at)
       VALUES (?, ?, ?, 'ai_analyses', 1, ?, ?, ?, ?)`
    ).run(crypto.randomUUID(), project.workspace_id, project.user_id, projectId, `AI moment discovery for ${project.title}`, periodMonth, now);

    if (candidates.length > 0) {
      db.prepare(
        `INSERT INTO usage_records (id, workspace_id, user_id, metric_name, quantity, reference_id, description, period_month, created_at)
         VALUES (?, ?, ?, 'ai_candidates', ?, ?, ?, ?, ?)`
      ).run(
        crypto.randomUUID(),
        project.workspace_id,
        project.user_id,
        candidates.length,
        projectId,
        `Generated ${candidates.length} Vitality-scored clip candidates`,
        periodMonth,
        now
      );
    }

    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }

  emitWorkspaceEvent(project.workspace_id, 'candidates:ready', {
    projectId,
    count: candidates.length,
  });
  emitWorkspaceEvent(project.workspace_id, 'project:updated', { projectId });

  recordAuditLog({
    userId: project.user_id,
    workspaceId: project.workspace_id,
    action: 'clips.generated',
    resourceType: 'project',
    resourceId: projectId,
    metadata: { candidateCount: candidates.length },
  });

  // Automatically edit, caption-sync, and render top Vitality Score Shorts when source video + FFmpeg are ready
  let autoRes = { promotedClipIds: [] as string[], renderJobIds: [] as string[], skippedForQuota: false };
  if (sourceVideo && payload.autoGenerateShorts !== false) {
    updateJobStage(jobRow.id, 90, 'Auto-editing & queuing captioned Shorts');
    const maxAuto = effectiveDiscoveryConfig.maxClips
      ? Math.max(1, Math.min(5, Math.min(3, effectiveDiscoveryConfig.maxClips)))
      : 3;
    autoRes = autoPromoteAndQueueShorts({
      projectId,
      workspaceId: project.workspace_id,
      userId: project.user_id,
      maxShorts: maxAuto,
    });
  }

  createNotification({
    userId: project.user_id,
    workspaceId: project.workspace_id,
    title: autoRes.promotedClipIds.length > 0 ? 'Shorts auto-editing started' : 'Clips generated',
    message:
      autoRes.promotedClipIds.length > 0
        ? `Scored ${candidates.length} moments with Vitality ratings and queued ${autoRes.promotedClipIds.length} captioned 9:16 Shorts for 1080p render.`
        : autoRes.skippedForQuota
          ? `Scored ${candidates.length} moments for "${project.title}", but monthly 1080p render quota is full. Upgrade to auto-render Shorts.`
          : `Discovered ${candidates.length} validated clip candidates for "${project.title}".`,
    category: 'ai',
  });
}

function formatAssTime(sec: number): string {
  const s = Math.max(0, sec);
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const secs = s % 60;
  return `${h}:${String(m).padStart(2, '0')}:${secs.toFixed(2).padStart(5, '0')}`;
}

function hexToAssBgr(hex: string): string {
  const clean = hex.replace('#', '');
  if (!/^[0-9a-fA-F]{6}$/.test(clean)) return '&H00FFFFFF';
  const r = clean.slice(0, 2);
  const g = clean.slice(2, 4);
  const b = clean.slice(4, 6);
  return `&H00${b}${g}${r}`.toUpperCase();
}

function resolveSystemAssFont(fontName: string | undefined): string {
  const f = (fontName || '').toLowerCase();
  if (f.includes('mono') || f.includes('code')) return 'JetBrains Mono';
  if (f.includes('serif')) return 'Liberation Serif';
  return 'Noto Sans';
}

function buildAssSubtitleFile(params: {
  config: StudioEditConfig;
  clipDuration: number;
  width: number;
  height: number;
}): string {
  const alignment = params.config.captionPosition === 'top' ? 8 : params.config.captionPosition === 'middle' ? 5 : 2;
  // Safe-area margins so Reels/Shorts/TikTok overlays never obscure captions
  const marginV =
    params.config.captionPosition === 'middle'
      ? 0
      : params.config.captionPosition === 'top'
        ? Math.max(120, Math.round(params.height * 0.1))
        : Math.max(210, Math.round(params.height * 0.125));
  const fontSize = Math.max(24, Math.min(84, params.config.captionSize || 48));
  const primaryCol = hexToAssBgr(params.config.brandColor || '#FFFFFF');
  const highlightCol = hexToAssBgr(params.config.highlightColor || '#399FE2');
  const outlineCol = params.config.captionBgStyle === 'outline' ? '&H00173C58' : '&H60000000';
  const borderStyle = params.config.captionBgStyle === 'pill' ? 3 : 1;
  const resolvedFont = resolveSystemAssFont(params.config.captionFont);

  const header = `[Script Info]
ScriptType: v4.00+
PlayResX: ${params.width}
PlayResY: ${params.height}

[V4+ Styles]
Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding
Style: Default,${resolvedFont},${fontSize},${primaryCol},${highlightCol},${outlineCol},&H80173C58,-1,0,0,0,100,100,0,0,${borderStyle},2,1,${alignment},72,72,${marginV},1

[Events]
Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text
`;

  const lines = (params.config.captions || [])
    .filter((c) => c.text.trim())
    .map((c) => {
      const start = Math.max(0, Math.min(params.clipDuration - 0.2, c.startSeconds));
      const end = Math.max(start + 0.3, Math.min(params.clipDuration, c.endSeconds));

      let formattedText = c.text.replace(/\r?\n/g, '\\N').replace(/[{}]/g, '');
      if (params.config.captionMode === 'word' && Array.isArray(c.wordTimings) && c.wordTimings.length > 0) {
        formattedText = c.wordTimings
          .map((wt) => {
            const wordDurCs = Math.max(8, Math.round((wt.endSeconds - wt.startSeconds) * 100));
            const cleanWord = wt.word.replace(/[{}]/g, '');
            const cleanCmp = cleanWord.replace(/[^a-zA-Z0-9]/g, '').toLowerCase();
            const isHighlighted = (c.highlightWords || []).some((hw) => hw.toLowerCase() === cleanCmp);
            return isHighlighted
              ? `{\\kf${wordDurCs}\\c${highlightCol}}${cleanWord}{\\c${primaryCol}}`
              : `{\\kf${wordDurCs}}${cleanWord}`;
          })
          .join(' ');
      } else if (Array.isArray(c.highlightWords) && c.highlightWords.length > 0) {
        const hiSet = new Set(c.highlightWords.map((w) => w.toLowerCase()));
        formattedText = formattedText
          .split(' ')
          .map((w) => {
            const cmp = w.replace(/[^a-zA-Z0-9]/g, '').toLowerCase();
            return hiSet.has(cmp) ? `{\\c${highlightCol}}${w}{\\c${primaryCol}}` : w;
          })
          .join(' ');
      }

      return `Dialogue: 0,${formatAssTime(start)},${formatAssTime(end)},Default,,0,0,0,,${formattedText}`;
    });

  return header + lines.join('\n') + '\n';
}

async function runFfmpegRenderJob(jobRow: Record<string, any>, _payload: Record<string, any>) {
  const db = getDb();
  const clipId = String(jobRow.clip_id);
  const clip = db.prepare('SELECT * FROM clips WHERE id = ?').get(clipId) as Record<string, any> | undefined;
  if (!clip) {
    throw new Error('Clip not found.');
  }

  if (!isFfmpegAvailable()) {
    throw new Error('FFmpeg binary is not available on this worker.');
  }

  if (!clip.source_video_id) {
    throw new Error('Upload a source video file to this project before rendering an MP4 clip.');
  }

  const sourceVideo = db
    .prepare('SELECT storage_key, storage_provider, duration_seconds FROM source_videos WHERE id = ?')
    .get(clip.source_video_id) as
    | { storage_key: string; storage_provider?: string; duration_seconds: number | null }
    | undefined;

  if (!sourceVideo?.storage_key) {
    throw new Error('Source video file is missing.');
  }

  let inputPath = resolveSafePath(VIDEOS_DIR, sourceVideo.storage_key);
  if (!fs.existsSync(inputPath)) {
    updateJobStage(jobRow.id, 18, 'Fetching source media from R2 storage');
    inputPath = await ensureLocalMediaFile('video', sourceVideo.storage_key);
  }

  const outputFileName = `${clip.id}-${Date.now()}.mp4`;
  const outputPath = resolveSafePath(RENDERS_DIR, outputFileName);
  const assPath = resolveSafePath(RENDERS_DIR, `${clip.id}-${Date.now()}.ass`);

  let studioConfig: StudioEditConfig;
  try {
    studioConfig = JSON.parse(clip.studio_config || '{}') as StudioEditConfig;
  } catch {
    studioConfig = {} as StudioEditConfig;
  }

  const startSec = Math.max(0, Number(clip.start_seconds) || 0);
  const endSec = Math.max(startSec + 1, Number(clip.end_seconds) || startSec + 15);
  const durationSec = Math.max(1, endSec - startSec);
  const targetFps = studioConfig.fps === 60 ? 60 : 30;

  let targetW = 1080;
  let targetH = 1920;
  if (clip.aspect_ratio === '1:1') {
    targetW = 1080;
    targetH = 1080;
  } else if (clip.aspect_ratio === '16:9') {
    targetW = 1920;
    targetH = 1080;
  } else if (clip.aspect_ratio === '4:5') {
    targetW = 1080;
    targetH = 1350;
  }

  // Probe input to know whether an audio stream exists (safety for silent/screen videos)
  let hasInputAudio = true;
  try {
    const { stdout: probeIn } = await execFileAsync(
      'ffprobe',
      ['-v', 'quiet', '-print_format', 'json', '-show_streams', inputPath],
      { timeout: 10000 }
    );
    const inData = JSON.parse(probeIn) as { streams?: Array<{ codec_type?: string }> };
    hasInputAudio = Boolean(inData.streams?.some((s) => s.codec_type === 'audio'));
  } catch {
    hasInputAudio = true;
  }

  // Build base video transform chain (smart_crop vs blur_fit) with manual crop offsets
  const effectiveFramingMode = studioConfig.framingMode || 'smart_crop';
  const offsetXFrac = Math.max(-0.5, Math.min(0.5, Number(studioConfig.cropXOffset || 0) / 100));
  const offsetYFrac = Math.max(-0.5, Math.min(0.5, Number(studioConfig.cropYOffset || 0) / 100));
  let cropX =
    offsetXFrac !== 0
      ? `'max(0,min(iw-ow,(iw-ow)/2+(iw-ow)*${offsetXFrac.toFixed(2)}))'`
      : '(iw-ow)/2';
  const cropY =
    offsetYFrac !== 0
      ? `'max(0,min(ih-oh,(ih-oh)/2+(ih-oh)*${offsetYFrac.toFixed(2)}))'`
      : '(ih-oh)/2';
  if (effectiveFramingMode === 'left' || studioConfig.framingFocus === 'left') cropX = '0';
  else if (effectiveFramingMode === 'right' || studioConfig.framingFocus === 'right') cropX = 'iw-ow';

  const zoomFactor =
    studioConfig.dynamicZoom === 'emphasis'
      ? 1.12
      : studioConfig.dynamicZoom === 'subtle'
        ? 1.06
        : 1.0;

  // Resolve attached B-roll overlays (if present in BROLL_DIR)
  const brollInputs: Array<{
    path: string;
    startSec: number;
    endSec: number;
    isImage: boolean;
  }> = [];
  for (const b of studioConfig.brollSuggestions || []) {
    if (b.attachedStorageKey) {
      try {
        const bPath = resolveSafePath(BROLL_DIR, b.attachedStorageKey);
        if (fs.existsSync(bPath)) {
          const ext = path.extname(bPath).toLowerCase();
          brollInputs.push({
            path: bPath,
            startSec: Math.max(0, Number(b.timestampSeconds) || 0),
            endSec: Math.min(durationSec, (Number(b.timestampSeconds) || 0) + (Number(b.durationSeconds) || 3)),
            isImage: ['.png', '.jpg', '.jpeg', '.webp'].includes(ext),
          });
        }
      } catch {
        // skip invalid path
      }
    }
  }

  // Resolve background music track (if attached in MUSIC_DIR)
  let musicPath: string | null = null;
  if (studioConfig.musicStorageKey) {
    try {
      const mPath = resolveSafePath(MUSIC_DIR, studioConfig.musicStorageKey);
      if (fs.existsSync(mPath)) {
        musicPath = mPath;
      }
    } catch {
      musicPath = null;
    }
  }

  // Generate ASS captions file if captions exist
  let hasSubtitles = false;
  if (Array.isArray(studioConfig.captions) && studioConfig.captions.length > 0) {
    const assContent = buildAssSubtitleFile({
      config: studioConfig,
      clipDuration: durationSec,
      width: targetW,
      height: targetH,
    });
    fs.writeFileSync(assPath, assContent, 'utf8');
    hasSubtitles = true;
  }

  const bundle = getCreatorSessionBundle(clip.user_id, clip.workspace_id);
  const watermarkLabel = (studioConfig.watermarkText || bundle?.creatorDna.brandName || 'LOOP').replace(/[':]/g, '');

  const buildFilterGraph = (opts: { includeAss: boolean; includeWatermark: boolean }) => {
    const extraInputs: string[] = [];
    const graphParts: string[] = [];

    // 1. Video framing filter stage -> [vbase]
    if (effectiveFramingMode === 'blur_fit') {
      graphParts.push(
        `[0:v]split=2[bg][fg]`,
        `[bg]scale=${targetW}:${targetH}:force_original_aspect_ratio=increase,crop=${targetW}:${targetH},boxblur=24:4[bgb]`,
        `[fg]scale=${targetW}:${targetH}:force_original_aspect_ratio=decrease[fgb]`,
        `[bgb][fgb]overlay=(W-w)/2:(H-h)/2[vbase]`
      );
    } else {
      const scaleW = Math.round(targetW * zoomFactor);
      const scaleH = Math.round(targetH * zoomFactor);
      graphParts.push(
        `[0:v]scale=${scaleW}:${scaleH}:force_original_aspect_ratio=increase,crop=${targetW}:${targetH}:${cropX}:${cropY}[vbase]`
      );
    }

    let currentVideoPad = 'vbase';
    let nextInputIdx = 1;

    // 2. B-Roll cutaways -> [vbrollN]
    brollInputs.forEach((b, idx) => {
      if (b.isImage) {
        extraInputs.push('-loop', '1', '-t', String(durationSec), '-i', b.path);
      } else {
        extraInputs.push('-stream_loop', '-1', '-t', String(durationSec), '-i', b.path);
      }
      const inIdx = nextInputIdx++;
      const scaledPad = `bscaled${idx}`;
      const outPad = `vbroll${idx}`;
      graphParts.push(
        `[${inIdx}:v]scale=${targetW}:${targetH}:force_original_aspect_ratio=increase,crop=${targetW}:${targetH},setsar=1[${scaledPad}]`,
        `[${currentVideoPad}][${scaledPad}]overlay=0:0:enable='between(t,${b.startSec.toFixed(2)},${b.endSec.toFixed(2)})'[${outPad}]`
      );
      currentVideoPad = outPad;
    });

    // 3. Post-overlays video finishing (transitions, watermark, textOverlays, subtitles) -> [vout]
    const postFilters: string[] = [];
    if (studioConfig.transitionStyle === 'fade' && durationSec > 1.5) {
      postFilters.push(`fade=t=in:st=0:d=0.25,fade=t=out:st=${(durationSec - 0.25).toFixed(2)}:d=0.25`);
    }
    if (opts.includeWatermark && studioConfig.watermarkEnabled && watermarkLabel) {
      postFilters.push(
        `drawtext=text='${watermarkLabel}':x=44:y=64:fontsize=26:fontcolor=white@0.85:box=1:boxcolor=0x173C58@0.55:boxborderw=10`
      );
    }
    if (opts.includeWatermark && Array.isArray(studioConfig.textOverlays)) {
      for (const ov of studioConfig.textOverlays) {
        const cleanText = String(ov.text || '').replace(/[':%\\]/g, '').trim();
        if (!cleanText) continue;
        const st = Math.max(0, Math.min(durationSec - 0.2, Number(ov.startSeconds) || 0));
        const en = Math.max(st + 0.3, Math.min(durationSec, Number(ov.endSeconds) || durationSec));
        const yExpr = ov.position === 'top' ? 'h*0.14' : ov.position === 'bottom' ? 'h*0.78' : '(h-text_h)/2';
        const fontSize = Math.max(24, Math.min(72, Number(ov.fontSize) || 40));
        const hexCol = String(ov.color || '#FFFFFF').replace('#', '');
        const safeCol = /^[0-9a-fA-F]{6}$/.test(hexCol) ? `0x${hexCol}` : 'white';
        postFilters.push(
          `drawtext=text='${cleanText}':x=(w-text_w)/2:y=${yExpr}:fontsize=${fontSize}:fontcolor=${safeCol}:box=1:boxcolor=0x173C58@0.65:boxborderw=12:enable='between(t,${st.toFixed(
            2
          )},${en.toFixed(2)})'`
        );
      }
    }
    if (opts.includeAss && hasSubtitles) {
      const escapedAss = assPath.replace(/\\/g, '/').replace(/:/g, '\\:');
      postFilters.push(`ass=${escapedAss}`);
    }
    postFilters.push('format=yuv420p');

    graphParts.push(`[${currentVideoPad}]${postFilters.join(',')}[vout]`);

    // 4. Audio chain -> [aout] (when input has audio)
    let hasOutputAudio = false;
    if (hasInputAudio) {
      hasOutputAudio = true;
      const speechFilters: string[] = [];
      if (studioConfig.reduceNoise) {
        speechFilters.push('afftdn=nf=-25');
      }
      if (studioConfig.removeSilence) {
        speechFilters.push('agate=threshold=-35dB:ratio=4:attack=15:release=120');
      }
      const gain = Number(studioConfig.audioGainPercent ?? 100) / 100;
      if (Number.isFinite(gain) && gain !== 1 && gain >= 0 && gain <= 2.5) {
        speechFilters.push(`volume=${gain.toFixed(2)}`);
      }
      if (studioConfig.normalizeAudio) {
        speechFilters.push('loudnorm=I=-16:TP=-1.5:LRA=11');
      }
      if (studioConfig.fadeAudio && durationSec > 2) {
        speechFilters.push(`afade=t=in:st=0:d=0.4,afade=t=out:st=${(durationSec - 0.5).toFixed(2)}:d=0.5`);
      }

      if (musicPath) {
        const musicIdx = nextInputIdx++;
        extraInputs.push('-stream_loop', '-1', '-t', String(durationSec), '-i', musicPath);
        const musicVol = Math.max(0.03, Math.min(0.8, (studioConfig.musicVolumePercent ?? 18) / 100));
        const audioFormatNorm = 'aformat=sample_fmts=fltp:sample_rates=44100:channel_layouts=stereo';
        if (speechFilters.length > 0) {
          graphParts.push(`[0:a]${speechFilters.join(',')},${audioFormatNorm}[speech]`);
        } else {
          graphParts.push(`[0:a]${audioFormatNorm}[speech]`);
        }
        graphParts.push(
          `[speech]asplit=2[sp_sc][sp_mix]`,
          `[${musicIdx}:a]volume=${musicVol.toFixed(2)},${audioFormatNorm}[mus]`,
          `[mus][sp_sc]sidechaincompress=threshold=0.02:ratio=6:attack=40:release=350[mus_duck]`,
          `[sp_mix][mus_duck]amix=inputs=2:duration=first:dropout_transition=2[aout]`
        );
      } else if (speechFilters.length > 0) {
        graphParts.push(`[0:a]${speechFilters.join(',')}[aout]`);
      } else {
        graphParts.push('[0:a]anull[aout]');
      }
    }

    return {
      extraInputs,
      filterComplex: graphParts.join(';'),
      hasOutputAudio,
    };
  };

  updateJobStage(
    jobRow.id,
    45,
    hasSubtitles
      ? `Burning synced captions & encoding 1080p @ ${targetFps}fps`
      : `Rendering 1080p frames & audio @ ${targetFps}fps`
  );
  emitWorkspaceEvent(clip.workspace_id, 'export:progress', {
    clipId: clip.id,
    jobId: jobRow.id,
    progress: 45,
    stageLabel: 'Encoding 1080p frames',
  });

  const runFfmpegWithGraph = (opts: { includeAss: boolean; includeWatermark: boolean }) =>
    new Promise<void>((resolve, reject) => {
      const { extraInputs, filterComplex, hasOutputAudio } = buildFilterGraph(opts);
      const args = [
        '-y',
        '-ss',
        String(startSec),
        '-t',
        String(durationSec),
        '-i',
        inputPath,
        ...extraInputs,
        '-filter_complex',
        filterComplex,
        '-map',
        '[vout]',
        ...(hasOutputAudio ? ['-map', '[aout]', '-c:a', 'aac', '-b:a', '192k'] : ['-an']),
        '-r',
        String(targetFps),
        '-c:v',
        'libx264',
        '-preset',
        'veryfast',
        '-crf',
        '21',
        '-pix_fmt',
        'yuv420p',
        '-movflags',
        '+faststart',
        outputPath,
      ];
      let stderrTail = '';
      let lastEmitAt = 0;
      let lastPct = 45;

      const child = execFile('ffmpeg', args, { timeout: 240000 }, (error, _stdout, stderr) => {
        runningChildProcesses.delete(jobRow.id);
        if (error) {
          reject(new Error((stderr || stderrTail).slice(-500) || error.message));
        } else {
          resolve();
        }
      });

      child.stderr?.on('data', (chunk: Buffer | string) => {
        const text = String(chunk);
        stderrTail = (stderrTail + text).slice(-1400);
        const match = /time=(\d+):(\d+):(\d+(?:\.\d+)?)/.exec(text);
        if (match && Date.now() - lastEmitAt >= 650) {
          const outSec = Number(match[1]) * 3600 + Number(match[2]) * 60 + Number(match[3]);
          const frac = Math.max(0, Math.min(1, outSec / durationSec));
          const pct = Math.min(88, Math.max(lastPct, Math.round(45 + frac * 43)));
          if (pct > lastPct) {
            lastPct = pct;
            lastEmitAt = Date.now();
            const label = hasSubtitles
              ? `Burning synced captions & encoding 1080p @ ${targetFps}fps`
              : `Encoding 1080p frames & audio @ ${targetFps}fps`;
            updateJobStage(jobRow.id, pct, label);
            emitWorkspaceEvent(clip.workspace_id, 'export:progress', {
              clipId: clip.id,
              jobId: jobRow.id,
              progress: pct,
              stageLabel: label,
            });
          }
        }
      });

      runningChildProcesses.set(jobRow.id, child);
    });

  try {
    try {
      await runFfmpegWithGraph({ includeAss: hasSubtitles, includeWatermark: true });
    } catch {
      try {
        // Fallback if drawtext/freetype filter isn't compiled into FFmpeg
        await runFfmpegWithGraph({ includeAss: hasSubtitles, includeWatermark: false });
      } catch {
        // Final fallback without libass subtitles if libass unavailable
        await runFfmpegWithGraph({ includeAss: false, includeWatermark: false });
      }
    } finally {
      if (fs.existsSync(assPath)) fs.unlinkSync(assPath);
    }

    updateJobStage(jobRow.id, 90, 'Validating rendered MP4');

    if (!fs.existsSync(outputPath) || fs.statSync(outputPath).size < 1024) {
      throw new Error('Rendered MP4 validation failed: output file missing or empty.');
    }

    const { stdout: probeOut } = await execFileAsync(
      'ffprobe',
      ['-v', 'quiet', '-print_format', 'json', '-show_streams', outputPath],
      { timeout: 15000 }
    );
    const probeData = JSON.parse(probeOut) as { streams?: Array<{ codec_type?: string }> };
    if (!probeData.streams?.some((s) => s.codec_type === 'video')) {
      throw new Error('Rendered MP4 validation failed: no valid video stream found.');
    }

    if (isR2Configured()) {
      updateJobStage(jobRow.id, 94, 'Syncing rendered MP4 to R2 storage');
      await putObjectToR2FromFile({
        resourceType: 'render',
        storageKey: outputFileName,
        localPath: outputPath,
        contentType: 'video/mp4',
      });
    }
  } catch (err) {
    if (fs.existsSync(assPath)) {
      try {
        fs.unlinkSync(assPath);
      } catch {
        // ignore cleanup error
      }
    }
    if (fs.existsSync(outputPath)) {
      try {
        fs.unlinkSync(outputPath);
      } catch {
        // ignore cleanup error
      }
    }
    throw err;
  }

  const now = new Date().toISOString();
  db.exec('BEGIN');
  try {
    db.prepare('UPDATE clips SET output_storage_key = ?, status = ?, updated_at = ? WHERE id = ?').run(
      outputFileName,
      'rendered',
      now,
      clip.id
    );

    const periodMonth = now.slice(0, 7);
    const alreadyReserved = db
      .prepare(
        `SELECT id FROM usage_records
         WHERE workspace_id = ? AND metric_name = 'rendered_clips' AND reference_id IN (?, ?) AND period_month = ?
         LIMIT 1`
      )
      .get(clip.workspace_id, jobRow.id, clip.id, periodMonth) as { id: string } | undefined;

    if (!alreadyReserved) {
      db.prepare(
        `INSERT INTO usage_records (id, workspace_id, user_id, metric_name, quantity, reference_id, description, period_month, created_at)
         VALUES (?, ?, ?, 'rendered_clips', 1, ?, ?, ?, ?)`
      ).run(
        crypto.randomUUID(),
        clip.workspace_id,
        clip.user_id,
        jobRow.id,
        `1080p MP4 render: ${clip.title}`,
        periodMonth,
        now
      );
    }

    const ent = getWorkspaceEntitlementState(clip.workspace_id);
    if (ent.plan.priorityRendering) {
      db.prepare(
        `INSERT INTO usage_records (id, workspace_id, user_id, metric_name, quantity, reference_id, description, period_month, created_at)
         VALUES (?, ?, ?, 'priority_renders', 1, ?, ?, ?, ?)`
      ).run(
        crypto.randomUUID(),
        clip.workspace_id,
        clip.user_id,
        jobRow.id,
        `Priority render: ${clip.title}`,
        periodMonth,
        now
      );
    }

    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }

  recordAuditLog({
    userId: clip.user_id,
    workspaceId: clip.workspace_id,
    action: 'rendering.completed',
    resourceType: 'clip',
    resourceId: clip.id,
    metadata: { aspectRatio: clip.aspect_ratio, fps: targetFps, preset: studioConfig.preset },
  });

  emitWorkspaceEvent(clip.workspace_id, 'clip:rendered', {
    projectId: clip.project_id,
    clipId: clip.id,
  });
  emitWorkspaceEvent(clip.workspace_id, 'project:updated', {
    projectId: clip.project_id,
  });

  createNotification({
    userId: clip.user_id,
    workspaceId: clip.workspace_id,
    title: 'Rendering completed',
    message: `"${clip.title}" finished rendering in ${clip.aspect_ratio} (${targetFps} fps) via FFmpeg.`,
    category: 'render',
  });
}

export function stopAllWorkers(): number {
  let killed = 0;
  for (const [jobId, proc] of runningChildProcesses.entries()) {
    try {
      proc.kill('SIGTERM');
      killed += 1;
    } catch {
      // ignore already exited child
    }
    runningChildProcesses.delete(jobId);
  }
  activeJobIds.clear();
  setActiveWorkersGauge(0);
  return killed;
}


