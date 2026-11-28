import { execFile } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import { MUSIC_DIR, THUMBS_DIR, VIDEOS_DIR, isFfmpegAvailable } from '../config/env.ts';
import { getDb } from '../db/sqlite.ts';
import { createSignedMediaToken } from '../middleware/auth.ts';
import {
  buildSyncedCaptionCuesFromSegments,
  estimateWordTimingsForSegment,
  evaluateVitalityScoreV2,
  improveClipCandidateWithAi,
} from './aiService.ts';
import { recordAuditLog } from './auditService.ts';
import { getCreatorSessionBundle } from './creatorDnaService.ts';
import {
  assertEntitlement,
  getWorkspaceEntitlementState,
  reserveEntitlementAndRecordUsage,
} from './entitlementService.ts';
import { emitWorkspaceEvent } from './realtimeHub.ts';
import { computeFileSha256, validateVideoFileIntegrity, type ValidatedMediaMetadata } from './uploadService.ts';
import { enqueueJob } from './workerQueue.ts';
import type {
  AiDiscoveryConfig,
  CaptionCue,
  ClipCandidateRecord,
  ClipRecord,
  LicensedMusicTrack,
  NotificationRecord,
  ProjectRecord,
  QualityBreakdown,
  RenderJobRecord,
  SourceVideoRecord,
  StudioEditConfig,
  StudioPresetId,
  TranscriptRecord,
  VitalityEvaluation,
  WordTiming,
} from '../../src/types/loop.ts';

const execFileAsync = promisify(execFile);

function parseJsonArray(raw: string | null | undefined): string[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.map(String) : [];
  } catch {
    return [];
  }
}

function parseJsonObject<T>(raw: string | null | undefined, fallback: T): T {
  if (!raw) return fallback;
  try {
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? (parsed as T) : fallback;
  } catch {
    return fallback;
  }
}

export function buildDefaultStudioConfig(
  preset: StudioPresetId = 'dynamic_podcast',
  brandColor = '#399FE2',
  font = 'Plus Jakarta Sans',
  captions: CaptionCue[] = []
): StudioEditConfig {
  const base: Omit<StudioEditConfig, 'preset' | 'captionMode' | 'captionSize' | 'captionPosition' | 'captionBgStyle' | 'captionAnimation' | 'brandColor' | 'highlightColor' | 'framingFocus' | 'dynamicZoom' | 'audioGainPercent' | 'normalizeAudio' | 'fadeAudio' | 'watermarkEnabled'> = {
    captionFont: font,
    framingMode: 'smart_crop',
    cropXOffset: 0,
    cropYOffset: 0,
    fps: 30,
    transitionStyle: 'fade',
    removeSilence: false,
    reduceNoise: true,
    musicStorageKey: null,
    musicFileName: null,
    musicVolumePercent: 18,
    safeAreaOverlay: false,
    captions,
    textOverlays: [],
    brollSuggestions: [],
  };

  switch (preset) {
    case 'clean_podcast':
      return {
        ...base,
        preset: 'clean_podcast',
        captionMode: 'sentence',
        captionSize: 44,
        captionPosition: 'bottom',
        captionBgStyle: 'clean',
        captionAnimation: 'fade',
        brandColor: '#FFFFFF',
        highlightColor: brandColor,
        framingFocus: 'center',
        dynamicZoom: 'none',
        audioGainPercent: 100,
        normalizeAudio: true,
        fadeAudio: true,
        watermarkEnabled: true,
      };
    case 'educational':
      return {
        ...base,
        preset: 'educational',
        captionMode: 'sentence',
        captionSize: 42,
        captionPosition: 'bottom',
        captionBgStyle: 'clean',
        captionAnimation: 'slide',
        brandColor,
        highlightColor: '#399FE2',
        framingFocus: 'center',
        dynamicZoom: 'subtle',
        audioGainPercent: 100,
        normalizeAudio: true,
        fadeAudio: true,
        watermarkEnabled: true,
      };
    case 'documentary':
      return {
        ...base,
        preset: 'documentary',
        captionMode: 'sentence',
        captionSize: 38,
        captionPosition: 'bottom',
        captionBgStyle: 'outline',
        captionAnimation: 'fade',
        brandColor: '#F8FAFC',
        highlightColor: brandColor,
        framingFocus: 'center',
        framingMode: 'blur_fit',
        dynamicZoom: 'subtle',
        audioGainPercent: 100,
        normalizeAudio: true,
        fadeAudio: true,
        watermarkEnabled: false,
      };
    case 'cinematic':
      return {
        ...base,
        preset: 'cinematic',
        captionMode: 'sentence',
        captionSize: 36,
        captionPosition: 'bottom',
        captionBgStyle: 'outline',
        captionAnimation: 'fade',
        brandColor: '#FFFFFF',
        highlightColor: brandColor,
        framingFocus: 'center',
        framingMode: 'blur_fit',
        dynamicZoom: 'none',
        audioGainPercent: 100,
        normalizeAudio: true,
        fadeAudio: true,
        watermarkEnabled: false,
      };
    case 'high_energy':
      return {
        ...base,
        preset: 'high_energy',
        captionMode: 'word',
        captionSize: 56,
        captionPosition: 'middle',
        captionBgStyle: 'pill',
        captionAnimation: 'pop',
        brandColor: '#FFFFFF',
        highlightColor: brandColor,
        framingFocus: 'auto',
        dynamicZoom: 'emphasis',
        fps: 60,
        audioGainPercent: 108,
        normalizeAudio: true,
        fadeAudio: false,
        watermarkEnabled: true,
      };
    case 'minimal':
      return {
        ...base,
        preset: 'minimal',
        captionMode: 'sentence',
        captionSize: 36,
        captionPosition: 'bottom',
        captionBgStyle: 'clean',
        captionAnimation: 'none',
        brandColor: '#FFFFFF',
        highlightColor: brandColor,
        framingFocus: 'center',
        dynamicZoom: 'none',
        audioGainPercent: 100,
        normalizeAudio: true,
        fadeAudio: true,
        watermarkEnabled: false,
      };
    case 'talking_head':
      return {
        ...base,
        preset: 'talking_head',
        captionMode: 'word',
        captionSize: 46,
        captionPosition: 'bottom',
        captionBgStyle: 'pill',
        captionAnimation: 'slide',
        brandColor: '#FFFFFF',
        highlightColor: brandColor,
        framingFocus: 'center',
        dynamicZoom: 'subtle',
        audioGainPercent: 102,
        normalizeAudio: true,
        fadeAudio: true,
        watermarkEnabled: true,
      };
    case 'dynamic_podcast':
    case 'viral_podcast':
    default:
      return {
        ...base,
        preset: preset === 'viral_podcast' ? 'viral_podcast' : 'dynamic_podcast',
        captionMode: 'word',
        captionSize: 52,
        captionPosition: 'middle',
        captionBgStyle: 'pill',
        captionAnimation: 'pop',
        brandColor: '#FFFFFF',
        highlightColor: brandColor,
        framingFocus: 'auto',
        dynamicZoom: 'emphasis',
        audioGainPercent: 105,
        normalizeAudio: true,
        fadeAudio: false,
        watermarkEnabled: true,
      };
  }
}

export async function probeVideoAndGenerateThumbnail(
  storageKey: string,
  options?: { maxDurationSeconds?: number; preProbedMeta?: ValidatedMediaMetadata }
): Promise<ValidatedMediaMetadata & { thumbnailKey: string | null }> {
  const safeName = path.basename(storageKey);
  const fullPath = path.resolve(VIDEOS_DIR, safeName);
  if (!fullPath.startsWith(VIDEOS_DIR + path.sep)) {
    return {
      durationSeconds: null,
      width: null,
      height: null,
      fps: null,
      videoCodec: null,
      audioCodec: null,
      thumbnailKey: null,
    };
  }

  let meta: ValidatedMediaMetadata;
  if (options?.preProbedMeta) {
    meta = options.preProbedMeta;
  } else {
    meta = await validateVideoFileIntegrity(fullPath, {
      maxDurationSeconds: options?.maxDurationSeconds,
      strictMagicBytes: isFfmpegAvailable(),
    });
  }

  let thumbnailKey: string | null = null;
  if (isFfmpegAvailable()) {
    const thumbFile = `${path.parse(safeName).name}-thumb.jpg`;
    const thumbPath = path.resolve(THUMBS_DIR, thumbFile);
    const seekSec = meta.durationSeconds && meta.durationSeconds > 2 ? Math.min(3, meta.durationSeconds * 0.15) : 0;
    try {
      await execFileAsync(
        'ffmpeg',
        ['-y', '-ss', String(seekSec.toFixed(1)), '-i', fullPath, '-vframes', '1', '-vf', 'scale=640:-1', thumbPath],
        { timeout: 15000 }
      );
      if (fs.existsSync(thumbPath) && fs.statSync(thumbPath).size > 0) {
        thumbnailKey = thumbFile;
      }
    } catch {
      thumbnailKey = null;
    }
  }

  return { ...meta, thumbnailKey };
}

export function listProjects(workspaceId: string): ProjectRecord[] {
  const db = getDb();
  const rows = db
    .prepare(
      `SELECT p.*,
              (SELECT COUNT(*) FROM source_videos sv WHERE sv.project_id = p.id) AS source_video_count,
              (SELECT COUNT(*) FROM clips c WHERE c.project_id = p.id) AS clip_count,
              (SELECT COUNT(*) FROM clip_candidates cc WHERE cc.project_id = p.id) AS candidate_count,
              (SELECT sv.thumbnail_key FROM source_videos sv WHERE sv.project_id = p.id ORDER BY sv.created_at DESC LIMIT 1) AS thumbnail_key,
              (SELECT sv.duration_seconds FROM source_videos sv WHERE sv.project_id = p.id ORDER BY sv.created_at DESC LIMIT 1) AS duration_seconds
       FROM projects p
       WHERE p.workspace_id = ?
       ORDER BY p.created_at DESC`
    )
    .all(workspaceId) as Array<Record<string, any>>;

  return rows.map((r) => ({
    id: r.id,
    workspaceId: r.workspace_id,
    userId: r.user_id,
    title: r.title,
    description: r.description,
    status: r.status,
    thumbnailUrl: r.thumbnail_key
      ? `/api/media/stream/${createSignedMediaToken('thumb', r.thumbnail_key, workspaceId)}`
      : null,
    durationSeconds: r.duration_seconds !== null ? Number(r.duration_seconds) : null,
    discoveryConfig: parseJsonObject<AiDiscoveryConfig>(r.discovery_config, {}),
    createdAt: r.created_at,
    updatedAt: r.updated_at,
    sourceVideoCount: Number(r.source_video_count || 0),
    clipCount: Number(r.clip_count || 0),
    candidateCount: Number(r.candidate_count || 0),
  }));
}

export function createProject(params: {
  workspaceId: string;
  userId: string;
  title: string;
  description?: string;
  discoveryConfig?: AiDiscoveryConfig;
}): ProjectRecord {
  const db = getDb();
  const id = crypto.randomUUID();
  const now = new Date().toISOString();
  const discoveryConfig = params.discoveryConfig || {};
  db.prepare(
    `INSERT INTO projects (id, workspace_id, user_id, title, description, status, discovery_config, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, 'draft', ?, ?, ?)`
  ).run(
    id,
    params.workspaceId,
    params.userId,
    params.title.trim(),
    (params.description ?? '').trim(),
    JSON.stringify(discoveryConfig),
    now,
    now
  );

  recordAuditLog({
    userId: params.userId,
    workspaceId: params.workspaceId,
    action: 'project.created',
    resourceType: 'project',
    resourceId: id,
  });

  emitWorkspaceEvent(params.workspaceId, 'project:updated', { projectId: id });

  return {
    id,
    workspaceId: params.workspaceId,
    userId: params.userId,
    title: params.title.trim(),
    description: (params.description ?? '').trim(),
    status: 'draft',
    thumbnailUrl: null,
    durationSeconds: null,
    discoveryConfig,
    createdAt: now,
    updatedAt: now,
    sourceVideoCount: 0,
    clipCount: 0,
    candidateCount: 0,
  };
}

export function getProjectDetail(projectId: string, workspaceId: string) {
  const db = getDb();
  const proj = db
    .prepare('SELECT * FROM projects WHERE id = ? AND workspace_id = ?')
    .get(projectId, workspaceId) as Record<string, any> | undefined;

  if (!proj) return null;

  const videosRaw = db
    .prepare('SELECT * FROM source_videos WHERE project_id = ? AND workspace_id = ? ORDER BY created_at DESC')
    .all(projectId, workspaceId) as Array<Record<string, any>>;

  const sourceVideos: SourceVideoRecord[] = videosRaw.map((v) => ({
    id: v.id,
    projectId: v.project_id,
    fileName: v.file_name,
    mimeType: v.mime_type,
    fileSizeBytes: Number(v.file_size_bytes || 0),
    durationSeconds: v.duration_seconds !== null ? Number(v.duration_seconds) : null,
    width: v.width !== null ? Number(v.width) : null,
    height: v.height !== null ? Number(v.height) : null,
    fps: v.fps !== null && v.fps !== undefined ? Number(v.fps) : null,
    videoCodec: v.video_codec || null,
    audioCodec: v.audio_codec || null,
    contentHash: v.content_hash || null,
    ingestionState: v.ingestion_state || 'completed',
    storageProvider: v.storage_provider === 'r2' ? 'r2' : 'local',
    status: v.status,
    rightsConfirmed: Boolean(v.rights_confirmed),
    streamUrl: v.storage_key
      ? `/api/media/stream/${createSignedMediaToken('video', v.storage_key, workspaceId)}`
      : null,
    thumbnailUrl: v.thumbnail_key
      ? `/api/media/stream/${createSignedMediaToken('thumb', v.thumbnail_key, workspaceId)}`
      : null,
    createdAt: v.created_at,
  }));

  const transcriptRaw = db
    .prepare('SELECT * FROM transcripts WHERE project_id = ? AND workspace_id = ? ORDER BY created_at DESC LIMIT 1')
    .get(projectId, workspaceId) as Record<string, any> | undefined;

  let transcript: TranscriptRecord | null = null;
  if (transcriptRaw) {
    const segRows = db
      .prepare('SELECT * FROM transcript_segments WHERE transcript_id = ? ORDER BY segment_index ASC')
      .all(transcriptRaw.id) as Array<Record<string, any>>;
    transcript = {
      id: transcriptRaw.id,
      sourceVideoId: transcriptRaw.source_video_id,
      projectId: transcriptRaw.project_id,
      language: transcriptRaw.language,
      provider: transcriptRaw.provider,
      fullText: transcriptRaw.full_text,
      wordCount: Number(transcriptRaw.word_count || 0),
      segments: segRows.map((s) => {
        let wordTimings: WordTiming[] | null = null;
        if (s.word_timings) {
          try {
            const parsed = JSON.parse(s.word_timings);
            if (Array.isArray(parsed)) wordTimings = parsed;
          } catch {
            wordTimings = null;
          }
        }
        return {
          id: s.id,
          segmentIndex: Number(s.segment_index),
          startSeconds: Number(s.start_seconds),
          endSeconds: Number(s.end_seconds),
          speaker: s.speaker,
          text: s.text,
          confidence: s.confidence !== null ? Number(s.confidence) : null,
          wordTimings,
        };
      }),
      createdAt: transcriptRaw.created_at,
    };
  }

  const candRows = db
    .prepare(
      'SELECT * FROM clip_candidates WHERE project_id = ? AND workspace_id = ? ORDER BY vitality_score DESC, relevance_score DESC'
    )
    .all(projectId, workspaceId) as Array<Record<string, any>>;

  const defaultBreakdown: QualityBreakdown = {
    openingStrength: 75,
    curiosity: 75,
    emotionalImpact: 75,
    clarity: 75,
    storyCompleteness: 75,
    informationValue: 75,
    standaloneContext: 75,
    pacing: 75,
  };

  const candidates: ClipCandidateRecord[] = candRows.map((c) => {
    const qb = parseJsonObject(c.quality_breakdown, defaultBreakdown);
    const silenceRatio = c.silence_ratio !== null && c.silence_ratio !== undefined ? Number(c.silence_ratio) : null;
    const replayPotential =
      c.replay_potential !== null && c.replay_potential !== undefined ? Number(c.replay_potential) : null;
    let vitalityEvaluation: VitalityEvaluation | null = null;
    if (c.vitality_explanation && c.vitality_explanation !== '{}') {
      try {
        const parsed = JSON.parse(c.vitality_explanation) as VitalityEvaluation;
        if (parsed && Array.isArray(parsed.metrics) && parsed.metrics.length > 0) {
          vitalityEvaluation = parsed;
        }
      } catch {
        vitalityEvaluation = null;
      }
    }
    if (!vitalityEvaluation) {
      vitalityEvaluation = evaluateVitalityScoreV2({
        title: c.title,
        hookLine: c.hook_line,
        transcriptExcerpt: c.transcript_excerpt || '',
        contentCategory: c.content_category || 'General',
        startSeconds: Number(c.start_seconds),
        endSeconds: Number(c.end_seconds),
        silenceRatio,
        replayPotential,
        qualityBreakdown: qb,
      });
    }

    return {
      id: c.id,
      projectId: c.project_id,
      title: c.title,
      hookLine: c.hook_line,
      transcriptExcerpt: c.transcript_excerpt || '',
      contentCategory: c.content_category || 'General',
      rationale: c.rationale,
      suggestedDescription: c.suggested_description,
      targetPlatforms: parseJsonArray(c.target_platforms),
      startSeconds: Number(c.start_seconds),
      endSeconds: Number(c.end_seconds),
      vitalityScore: Number(c.vitality_score || c.relevance_score),
      relevanceScore: Number(c.relevance_score),
      clarityScore: Number(c.clarity_score || c.relevance_score),
      engagementScore: Number(c.engagement_score || c.relevance_score),
      speakerInfo: c.speaker_info || null,
      silenceRatio,
      replayPotential,
      qualityBreakdown: qb,
      scoringVersion: c.scoring_version || vitalityEvaluation.scoringVersion,
      analysisModality:
        c.analysis_modality === 'multimodal' ? 'multimodal' : vitalityEvaluation.analysisModality,
      confidenceLevel:
        c.confidence_level === 'high' || c.confidence_level === 'low'
          ? c.confidence_level
          : vitalityEvaluation.confidenceLevel,
      vitalityEvaluation,
      creatorFeedback:
        c.creator_feedback === 'useful' || c.creator_feedback === 'not_useful' ? c.creator_feedback : null,
      creatorFeedbackNote: c.creator_feedback_note || null,
      creatorFeedbackAt: c.creator_feedback_at || null,
      status: c.status,
      createdAt: c.created_at,
    };
  });

  const clipRows = db
    .prepare(
      `SELECT c.*, sv.storage_key AS source_storage_key
       FROM clips c
       LEFT JOIN source_videos sv ON sv.id = c.source_video_id
       WHERE c.project_id = ? AND c.workspace_id = ?
       ORDER BY c.vitality_score DESC, c.created_at DESC`
    )
    .all(projectId, workspaceId) as Array<Record<string, any>>;

  const clips: ClipRecord[] = clipRows.map((cl) => ({
    id: cl.id,
    projectId: cl.project_id,
    candidateId: cl.candidate_id,
    sourceVideoId: cl.source_video_id,
    sourceStreamUrl: cl.source_storage_key
      ? `/api/media/stream/${createSignedMediaToken('video', cl.source_storage_key, workspaceId)}`
      : null,
    title: cl.title,
    description: cl.description,
    startSeconds: Number(cl.start_seconds),
    endSeconds: Number(cl.end_seconds),
    aspectRatio: cl.aspect_ratio,
    captionStyle: cl.caption_style,
    vitalityScore: Number(cl.vitality_score || 0),
    studioConfig: parseJsonObject(cl.studio_config, buildDefaultStudioConfig()),
    outputUrl: cl.output_storage_key
      ? `/api/media/stream/${createSignedMediaToken('render', cl.output_storage_key, workspaceId)}`
      : null,
    status: cl.status,
    createdAt: cl.created_at,
    updatedAt: cl.updated_at,
  }));

  const jobRows = db
    .prepare('SELECT * FROM render_jobs WHERE project_id = ? AND workspace_id = ? ORDER BY created_at DESC LIMIT 20')
    .all(projectId, workspaceId) as Array<Record<string, any>>;

  const jobs: RenderJobRecord[] = jobRows.map((j) => ({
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
  }));

  return {
    project: {
      id: proj.id,
      workspaceId: proj.workspace_id,
      userId: proj.user_id,
      title: proj.title,
      description: proj.description,
      status: proj.status,
      thumbnailUrl: sourceVideos[0]?.thumbnailUrl ?? null,
      durationSeconds: sourceVideos[0]?.durationSeconds ?? null,
      discoveryConfig: parseJsonObject<AiDiscoveryConfig>(proj.discovery_config, {}),
      createdAt: proj.created_at,
      updatedAt: proj.updated_at,
    } satisfies ProjectRecord,
    sourceVideos,
    transcript,
    candidates,
    clips,
    jobs,
  };
}

export async function attachSourceVideo(params: {
  projectId: string;
  workspaceId: string;
  userId: string;
  fileName: string;
  storageKey: string;
  mimeType: string;
  fileSizeBytes: number;
  autoTranscribe?: boolean;
  contentHash?: string | null;
  storageProvider?: 'local' | 'r2';
  preProbedMeta?: ValidatedMediaMetadata;
  discoveryConfig?: AiDiscoveryConfig;
  rightsConfirmed?: boolean;
}): Promise<{ sourceVideo: SourceVideoRecord; transcriptionJobId: string | null }> {
  const db = getDb();
  const proj = db
    .prepare('SELECT id, discovery_config FROM projects WHERE id = ? AND workspace_id = ?')
    .get(params.projectId, params.workspaceId) as { id: string; discovery_config?: string } | undefined;
  if (!proj) throw new Error('Project not found.');

  const safePath = path.resolve(VIDEOS_DIR, path.basename(params.storageKey));
  const entState = getWorkspaceEntitlementState(params.workspaceId);

  let probe: ValidatedMediaMetadata & { thumbnailKey: string | null };
  try {
    probe = await probeVideoAndGenerateThumbnail(params.storageKey, {
      maxDurationSeconds: entState.plan.maxDurationSeconds,
      preProbedMeta: params.preProbedMeta,
    });
  const additionalMinutes = probe.durationSeconds ? Number((probe.durationSeconds / 60).toFixed(2)) : 0;
    reserveEntitlementAndRecordUsage({
      workspaceId: params.workspaceId,
      userId: params.userId,
      action: 'storage_bytes',
      metricName: 'storage_bytes',
      quantity: params.fileSizeBytes,
      referenceId: params.projectId,
      description: `Source video upload (${params.fileName})`,
    });
    if (additionalMinutes > 0) {
      reserveEntitlementAndRecordUsage({
        workspaceId: params.workspaceId,
        userId: params.userId,
        action: 'upload_source',
        metricName: 'source_minutes',
        quantity: additionalMinutes,
        referenceId: params.projectId,
        description: `Source duration (${additionalMinutes} min)`,
      });
    }
  } catch (err) {
    if (safePath.startsWith(VIDEOS_DIR + path.sep) && fs.existsSync(safePath)) {
      fs.unlinkSync(safePath);
    }
    throw err;
  }

  let contentHash = params.contentHash || null;
  if (!contentHash && safePath.startsWith(VIDEOS_DIR + path.sep) && fs.existsSync(safePath)) {
    contentHash = await computeFileSha256(safePath);
  }

  const effectiveDiscoveryConfig =
    params.discoveryConfig || parseJsonObject<AiDiscoveryConfig>(proj.discovery_config, {});

  const id = crypto.randomUUID();
  const now = new Date().toISOString();
  const ingestionState = params.autoTranscribe ? 'queued' : 'completed';
  const storageProvider = params.storageProvider || 'local';

  db.exec('BEGIN');
  try {
    db.prepare(
      `INSERT INTO source_videos (
        id, project_id, workspace_id, user_id, file_name, storage_key, thumbnail_key, mime_type,
        file_size_bytes, duration_seconds, width, height, fps, video_codec, audio_codec,
        content_hash, ingestion_state, storage_provider, rights_confirmed, status, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      id,
      params.projectId,
      params.workspaceId,
      params.userId,
      params.fileName,
      params.storageKey,
      probe.thumbnailKey,
      params.mimeType,
      params.fileSizeBytes,
      probe.durationSeconds,
      probe.width,
      probe.height,
      probe.fps,
      probe.videoCodec,
      probe.audioCodec,
      contentHash,
      ingestionState,
      storageProvider,
      params.rightsConfirmed ? 1 : 0,
      params.autoTranscribe ? 'transcribing' : 'ready',
      now
    );

    db.prepare('UPDATE projects SET status = ?, discovery_config = ?, updated_at = ? WHERE id = ?').run(
      params.autoTranscribe ? 'transcribing' : 'ingesting',
      JSON.stringify(effectiveDiscoveryConfig),
      now,
      params.projectId
    );

    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }

  recordAuditLog({
    userId: params.userId,
    workspaceId: params.workspaceId,
    action: 'upload.started',
    resourceType: 'source_video',
    resourceId: id,
    metadata: {
      fileName: params.fileName,
      durationSeconds: probe.durationSeconds,
      videoCodec: probe.videoCodec,
      fps: probe.fps,
      storageProvider,
    },
  });

  let transcriptionJobId: string | null = null;
  if (params.autoTranscribe) {
    transcriptionJobId = enqueueJob({
      workspaceId: params.workspaceId,
      userId: params.userId,
      projectId: params.projectId,
      jobType: 'transcription',
      stageLabel: 'Queued for transcription',
      payload: {
        projectId: params.projectId,
        sourceVideoId: id,
        autoAnalyze: true,
        discoveryConfig: effectiveDiscoveryConfig,
      },
    });
  }

  emitWorkspaceEvent(params.workspaceId, 'project:updated', { projectId: params.projectId });

  return {
    sourceVideo: {
      id,
      projectId: params.projectId,
      fileName: params.fileName,
      mimeType: params.mimeType,
      fileSizeBytes: params.fileSizeBytes,
      durationSeconds: probe.durationSeconds,
      width: probe.width,
      height: probe.height,
      fps: probe.fps,
      videoCodec: probe.videoCodec,
      audioCodec: probe.audioCodec,
      contentHash,
      ingestionState,
      storageProvider,
      status: params.autoTranscribe ? 'transcribing' : 'ready',
      rightsConfirmed: Boolean(params.rightsConfirmed),
      streamUrl: `/api/media/stream/${createSignedMediaToken('video', params.storageKey, params.workspaceId)}`,
      thumbnailUrl: probe.thumbnailKey
        ? `/api/media/stream/${createSignedMediaToken('thumb', probe.thumbnailKey, params.workspaceId)}`
        : null,
      createdAt: now,
    },
    transcriptionJobId,
  };
}

export function saveTranscriptAndAnalyze(params: {
  projectId: string;
  workspaceId: string;
  userId: string;
  transcriptText: string;
  language?: string;
  discoveryConfig?: AiDiscoveryConfig;
}): { transcriptId: string; jobId: string } {
  const db = getDb();
  const proj = db
    .prepare('SELECT id, discovery_config FROM projects WHERE id = ? AND workspace_id = ?')
    .get(params.projectId, params.workspaceId) as { id: string; discovery_config?: string } | undefined;
  if (!proj) throw new Error('Project not found.');

  assertEntitlement(params.workspaceId, 'ai_candidates');

  const sourceVideo = db
    .prepare('SELECT id, duration_seconds FROM source_videos WHERE project_id = ? ORDER BY created_at DESC LIMIT 1')
    .get(params.projectId) as { id: string; duration_seconds: number | null } | undefined;

  const cleanText = params.transcriptText.trim();
  const words = cleanText.split(/\s+/).filter(Boolean);
  const transcriptId = crypto.randomUUID();
  const now = new Date().toISOString();

  const effectiveDiscoveryConfig: AiDiscoveryConfig = {
    ...parseJsonObject<AiDiscoveryConfig>(proj.discovery_config, {}),
    ...(params.discoveryConfig || {}),
  };

  const sentences = cleanText
    .split(/(?<=[.!?])\s+/)
    .map((s) => s.trim())
    .filter(Boolean);
  const totalDuration =
    sourceVideo?.duration_seconds && sourceVideo.duration_seconds > 5
      ? sourceVideo.duration_seconds
      : Math.max(60, words.length * 0.4);
  const perSentence = sentences.length ? totalDuration / sentences.length : totalDuration;

  db.exec('BEGIN');
  try {
    db.prepare(
      `INSERT INTO transcripts (id, source_video_id, project_id, workspace_id, language, provider, full_text, word_count, created_at)
       VALUES (?, ?, ?, ?, ?, 'creator_input', ?, ?, ?)`
    ).run(
      transcriptId,
      sourceVideo?.id ?? null,
      params.projectId,
      params.workspaceId,
      params.language || 'en',
      cleanText,
      words.length,
      now
    );

    sentences.forEach((sentence, idx) => {
      const start = Number((idx * perSentence).toFixed(2));
      const end = Number(((idx + 1) * perSentence).toFixed(2));
      const wordTimings = estimateWordTimingsForSegment(sentence, start, end, 1.0);
      db.prepare(
        `INSERT INTO transcript_segments (id, transcript_id, segment_index, start_seconds, end_seconds, speaker, text, confidence, word_timings)
         VALUES (?, ?, ?, ?, ?, 'Speaker 1', ?, 1.0, ?)`
      ).run(crypto.randomUUID(), transcriptId, idx, start, end, sentence, JSON.stringify(wordTimings));
    });

    db.prepare('UPDATE projects SET status = ?, discovery_config = ?, updated_at = ? WHERE id = ?').run(
      'analyzing',
      JSON.stringify(effectiveDiscoveryConfig),
      now,
      params.projectId
    );
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }

  const jobId = enqueueJob({
    workspaceId: params.workspaceId,
    userId: params.userId,
    projectId: params.projectId,
    jobType: 'ai_clip_analysis',
    stageLabel: 'Queued for AI moment discovery',
    payload: {
      projectId: params.projectId,
      transcriptId,
      discoveryConfig: effectiveDiscoveryConfig,
    },
  });

  emitWorkspaceEvent(params.workspaceId, 'transcript:ready', { projectId: params.projectId, transcriptId });
  emitWorkspaceEvent(params.workspaceId, 'project:updated', { projectId: params.projectId });

  return { transcriptId, jobId };
}

export function acceptCandidateAsClip(params: {
  candidateId: string;
  workspaceId: string;
  userId: string;
}): ClipRecord {
  const db = getDb();
  const cand = db
    .prepare('SELECT * FROM clip_candidates WHERE id = ? AND workspace_id = ?')
    .get(params.candidateId, params.workspaceId) as Record<string, any> | undefined;
  if (!cand) throw new Error('Clip candidate not found.');

  const sourceVideo = db
    .prepare('SELECT id, storage_key FROM source_videos WHERE project_id = ? ORDER BY created_at DESC LIMIT 1')
    .get(cand.project_id) as { id: string; storage_key: string } | undefined;

  const bundle = getCreatorSessionBundle(params.userId, params.workspaceId);
  const dna = bundle?.creatorDna;

  // Map creative style to one of the 8 Studio Presets
  const styleLower = (dna?.creativeStyle || '').toLowerCase();
  const preset: StudioPresetId = styleLower.includes('educat')
    ? 'educational'
    : styleLower.includes('cinem')
      ? 'cinematic'
      : styleLower.includes('minimal')
        ? 'minimal'
        : styleLower.includes('energ')
          ? 'high_energy'
          : styleLower.includes('story') || styleLower.includes('docu')
            ? 'documentary'
            : styleLower.includes('clean')
              ? 'clean_podcast'
              : 'dynamic_podcast';

  // Generate time-synced caption cues from overlapping transcript_segments
  const transcriptIdToUse =
    cand.transcript_id ||
    (
      db
        .prepare('SELECT id FROM transcripts WHERE project_id = ? ORDER BY created_at DESC LIMIT 1')
        .get(cand.project_id) as { id: string } | undefined
    )?.id;

  const segRows = transcriptIdToUse
    ? (db
        .prepare(
          'SELECT start_seconds, end_seconds, text, word_timings FROM transcript_segments WHERE transcript_id = ? ORDER BY segment_index ASC'
        )
        .all(transcriptIdToUse) as Array<{
          start_seconds: number;
          end_seconds: number;
          text: string;
          word_timings?: string | null;
        }>)
    : [];

  const rawExcerpt = (cand.transcript_excerpt || cand.hook_line || cand.title || '').trim();
  const cues = buildSyncedCaptionCuesFromSegments({
    segments: segRows.map((s) => {
      let wordTimings: WordTiming[] | null = null;
      if (s.word_timings) {
        try {
          const parsed = JSON.parse(s.word_timings);
          if (Array.isArray(parsed)) wordTimings = parsed;
        } catch {
          wordTimings = null;
        }
      }
      return {
        startSeconds: Number(s.start_seconds),
        endSeconds: Number(s.end_seconds),
        text: s.text,
        wordTimings,
      };
    }),
    clipStartSeconds: Number(cand.start_seconds),
    clipEndSeconds: Number(cand.end_seconds),
    fallbackText: rawExcerpt,
  });

  const studioConfig = buildDefaultStudioConfig(
    preset,
    dna?.preferredColors?.[0] || '#399FE2',
    dna?.typography || 'Plus Jakarta Sans',
    cues
  );
  // Auto-enable fade audio on generated Shorts for clean transitions
  studioConfig.fadeAudio = true;

  const vitalityScore = Number(cand.vitality_score || cand.relevance_score || 75);
  const clipId = crypto.randomUUID();
  const now = new Date().toISOString();

  db.exec('BEGIN');
  try {
    db.prepare(
      `INSERT INTO clips (
        id, project_id, workspace_id, user_id, candidate_id, source_video_id,
        title, description, start_seconds, end_seconds, aspect_ratio, caption_style,
        vitality_score, studio_config, status, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, '9:16', ?, ?, ?, 'draft', ?, ?)`
    ).run(
      clipId,
      cand.project_id,
      params.workspaceId,
      params.userId,
      cand.id,
      sourceVideo?.id ?? null,
      cand.title,
      cand.suggested_description || cand.hook_line,
      cand.start_seconds,
      cand.end_seconds,
      dna?.captionStyle || 'Clean Kinetic',
      vitalityScore,
      JSON.stringify(studioConfig),
      now,
      now
    );

    db.prepare('UPDATE clip_candidates SET status = ? WHERE id = ?').run('accepted', cand.id);
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }

  emitWorkspaceEvent(params.workspaceId, 'clip:updated', { projectId: cand.project_id, clipId });
  emitWorkspaceEvent(params.workspaceId, 'project:updated', { projectId: cand.project_id });

  return {
    id: clipId,
    projectId: cand.project_id,
    candidateId: cand.id,
    sourceVideoId: sourceVideo?.id ?? null,
    sourceStreamUrl: sourceVideo?.storage_key
      ? `/api/media/stream/${createSignedMediaToken('video', sourceVideo.storage_key, params.workspaceId)}`
      : null,
    title: cand.title,
    description: cand.suggested_description || cand.hook_line,
    startSeconds: Number(cand.start_seconds),
    endSeconds: Number(cand.end_seconds),
    aspectRatio: '9:16',
    captionStyle: dna?.captionStyle || 'Clean Kinetic',
    vitalityScore,
    studioConfig,
    outputUrl: null,
    status: 'draft',
    createdAt: now,
    updatedAt: now,
  };
}

export function dismissCandidate(candidateId: string, workspaceId: string) {
  const db = getDb();
  db.prepare('UPDATE clip_candidates SET status = ? WHERE id = ? AND workspace_id = ?').run(
    'dismissed',
    candidateId,
    workspaceId
  );
}

export function submitCandidateFeedback(params: {
  candidateId: string;
  workspaceId: string;
  userId: string;
  feedback: 'useful' | 'not_useful';
  note?: string;
}): ClipCandidateRecord {
  const db = getDb();
  const cand = db
    .prepare('SELECT * FROM clip_candidates WHERE id = ? AND workspace_id = ?')
    .get(params.candidateId, params.workspaceId) as Record<string, any> | undefined;
  if (!cand) throw new Error('Clip candidate not found.');

  const now = new Date().toISOString();
  const cleanNote = params.note ? params.note.trim().slice(0, 400) : null;
  db.prepare(
    `UPDATE clip_candidates
     SET creator_feedback = ?, creator_feedback_note = ?, creator_feedback_at = ?
     WHERE id = ? AND workspace_id = ?`
  ).run(params.feedback, cleanNote, now, params.candidateId, params.workspaceId);

  recordAuditLog({
    userId: params.userId,
    workspaceId: params.workspaceId,
    action: 'candidate.feedback_submitted',
    resourceType: 'clip_candidate',
    resourceId: params.candidateId,
    metadata: { feedback: params.feedback, hasNote: Boolean(cleanNote) },
  });

  emitWorkspaceEvent(params.workspaceId, 'project:updated', { projectId: cand.project_id });

  const detail = getProjectDetail(cand.project_id, params.workspaceId);
  const updated = detail?.candidates.find((c) => c.id === params.candidateId);
  if (!updated) throw new Error('Candidate missing after feedback update.');
  return updated;
}

export async function improveCandidateFromSuggestions(params: {
  candidateId: string;
  workspaceId: string;
  userId: string;
}): Promise<{ candidate: ClipCandidateRecord; appliedActions: string[] }> {
  const db = getDb();
  const cand = db
    .prepare('SELECT * FROM clip_candidates WHERE id = ? AND workspace_id = ?')
    .get(params.candidateId, params.workspaceId) as Record<string, any> | undefined;
  if (!cand) throw new Error('Clip candidate not found.');

  const detail = getProjectDetail(cand.project_id, params.workspaceId);
  const existingCand = detail?.candidates.find((c) => c.id === params.candidateId);
  if (!existingCand) throw new Error('Candidate record unavailable.');

  const bundle = getCreatorSessionBundle(params.userId, params.workspaceId);
  if (!bundle) throw new Error('Creator DNA not found.');

  const maxDur = detail?.sourceVideos[0]?.durationSeconds || Math.max(120, existingCand.endSeconds + 15);
  const segments = (detail?.transcript?.segments || []).map((s) => ({
    startSeconds: s.startSeconds,
    endSeconds: s.endSeconds,
    text: s.text,
  }));

  const improved = await improveClipCandidateWithAi({
    candidate: {
      title: existingCand.title,
      hookLine: existingCand.hookLine,
      transcriptExcerpt: existingCand.transcriptExcerpt,
      contentCategory: existingCand.contentCategory,
      startSeconds: existingCand.startSeconds,
      endSeconds: existingCand.endSeconds,
      silenceRatio: existingCand.silenceRatio ?? null,
      qualityBreakdown: existingCand.qualityBreakdown,
    },
    improvements: existingCand.vitalityEvaluation?.improvements || [],
    segments,
    creatorDna: bundle.creatorDna,
    maxDurationSeconds: maxDur,
  });

  db.prepare(
    `UPDATE clip_candidates
     SET title = ?, hook_line = ?, start_seconds = ?, end_seconds = ?,
         vitality_score = ?, quality_breakdown = ?, scoring_version = ?,
         analysis_modality = ?, confidence_level = ?, vitality_explanation = ?
     WHERE id = ? AND workspace_id = ?`
  ).run(
    improved.title,
    improved.hookLine,
    improved.startSeconds,
    improved.endSeconds,
    improved.vitalityEvaluation.overallScore,
    JSON.stringify(improved.qualityBreakdown),
    improved.vitalityEvaluation.scoringVersion,
    improved.vitalityEvaluation.analysisModality,
    improved.vitalityEvaluation.confidenceLevel,
    JSON.stringify(improved.vitalityEvaluation),
    params.candidateId,
    params.workspaceId
  );

  recordAuditLog({
    userId: params.userId,
    workspaceId: params.workspaceId,
    action: 'candidate.improved',
    resourceType: 'clip_candidate',
    resourceId: params.candidateId,
    metadata: {
      previousScore: existingCand.vitalityScore,
      nextScore: improved.vitalityEvaluation.overallScore,
      appliedActions: improved.appliedActions,
    },
  });

  emitWorkspaceEvent(params.workspaceId, 'project:updated', { projectId: cand.project_id });

  const refreshed = getProjectDetail(cand.project_id, params.workspaceId)?.candidates.find(
    (c) => c.id === params.candidateId
  );
  if (!refreshed) throw new Error('Candidate missing after improvement.');
  return { candidate: refreshed, appliedActions: improved.appliedActions };
}

export function updateClipAndLogEdit(params: {
  clipId: string;
  workspaceId: string;
  userId: string;
  title?: string;
  description?: string;
  startSeconds?: number;
  endSeconds?: number;
  aspectRatio?: '9:16' | '1:1' | '16:9' | '4:5';
  captionStyle?: string;
  studioConfig?: StudioEditConfig;
}): ClipRecord {
  const db = getDb();
  const clip = db
    .prepare(
      `SELECT c.*, sv.storage_key AS source_storage_key
       FROM clips c
       LEFT JOIN source_videos sv ON sv.id = c.source_video_id
       WHERE c.id = ? AND c.workspace_id = ?`
    )
    .get(params.clipId, params.workspaceId) as Record<string, any> | undefined;
  if (!clip) throw new Error('Clip not found.');

  const now = new Date().toISOString();
  const nextTitle = params.title !== undefined ? params.title.trim() : clip.title;
  const nextDesc = params.description !== undefined ? params.description.trim() : clip.description;
  const nextStart = params.startSeconds !== undefined ? Math.max(0, params.startSeconds) : Number(clip.start_seconds);
  const nextEnd = params.endSeconds !== undefined ? Math.max(nextStart + 1, params.endSeconds) : Number(clip.end_seconds);
  const nextAspect = params.aspectRatio ?? clip.aspect_ratio;
  const nextCaption = params.captionStyle ?? clip.caption_style;
  const nextStudioConfig = params.studioConfig ?? parseJsonObject(clip.studio_config, buildDefaultStudioConfig());

  db.exec('BEGIN');
  try {
    db.prepare(
      `UPDATE clips
       SET title = ?, description = ?, start_seconds = ?, end_seconds = ?, aspect_ratio = ?,
           caption_style = ?, studio_config = ?, updated_at = ?
       WHERE id = ?`
    ).run(
      nextTitle,
      nextDesc,
      nextStart,
      nextEnd,
      nextAspect,
      nextCaption,
      JSON.stringify(nextStudioConfig),
      now,
      params.clipId
    );

    db.prepare(
      `INSERT INTO clip_edits (id, clip_id, user_id, edit_type, payload, created_at)
       VALUES (?, ?, ?, 'studio_update', ?, ?)`
    ).run(
      crypto.randomUUID(),
      params.clipId,
      params.userId,
      JSON.stringify({ nextTitle, nextStart, nextEnd, nextAspect, preset: nextStudioConfig.preset }),
      now
    );

    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }

  emitWorkspaceEvent(params.workspaceId, 'clip:updated', { projectId: clip.project_id, clipId: clip.id });

  return {
    id: clip.id,
    projectId: clip.project_id,
    candidateId: clip.candidate_id,
    sourceVideoId: clip.source_video_id,
    sourceStreamUrl: clip.source_storage_key
      ? `/api/media/stream/${createSignedMediaToken('video', clip.source_storage_key, params.workspaceId)}`
      : null,
    title: nextTitle,
    description: nextDesc,
    startSeconds: nextStart,
    endSeconds: nextEnd,
    aspectRatio: nextAspect,
    captionStyle: nextCaption,
    vitalityScore: Number(clip.vitality_score || 0),
    studioConfig: nextStudioConfig,
    outputUrl: clip.output_storage_key
      ? `/api/media/stream/${createSignedMediaToken('render', clip.output_storage_key, params.workspaceId)}`
      : null,
    status: clip.status,
    createdAt: clip.created_at,
    updatedAt: now,
  };
}

export function triggerClipRender(clipId: string, workspaceId: string, userId: string): string {
  const db = getDb();
  const clip = db
    .prepare('SELECT id, project_id, title FROM clips WHERE id = ? AND workspace_id = ?')
    .get(clipId, workspaceId) as { id: string; project_id: string; title: string } | undefined;
  if (!clip) throw new Error('Clip not found.');

  const existingActiveJob = db
    .prepare(
      `SELECT id FROM render_jobs
       WHERE clip_id = ? AND workspace_id = ? AND job_type = 'video_render'
         AND status IN ('queued', 'processing', 'retrying')
       ORDER BY created_at DESC LIMIT 1`
    )
    .get(clipId, workspaceId) as { id: string } | undefined;
  if (existingActiveJob) {
    return existingActiveJob.id;
  }

  const ent = getWorkspaceEntitlementState(workspaceId);
  reserveEntitlementAndRecordUsage({
    workspaceId,
    userId,
    action: 'render_clip',
    metricName: 'rendered_clips',
    quantity: 1,
    referenceId: clipId,
    description: `1080p MP4 render: ${clip.title}`,
  });

  const now = new Date().toISOString();
  db.prepare('UPDATE clips SET status = ?, updated_at = ? WHERE id = ?').run('rendering', now, clipId);
  emitWorkspaceEvent(workspaceId, 'clip:updated', { projectId: clip.project_id, clipId });

  const priority = ent.plan.tier === 'agency' || ent.plan.tier === 'pro' ? 10 : ent.plan.tier === 'creator' ? 7 : 5;
  return enqueueJob({
    workspaceId,
    userId,
    projectId: clip.project_id,
    clipId,
    jobType: 'video_render',
    stageLabel: 'Queued for 1080p FFmpeg render',
    payload: { clipId },
    priority,
  });
}

function writeSynthesizedWavTrack(filePath: string, freqs: number[], durationSec = 8): void {
  if (fs.existsSync(filePath) && fs.statSync(filePath).size > 1024) return;
  const sampleRate = 44100;
  const numChannels = 2;
  const bitsPerSample = 16;
  const totalSamples = Math.floor(sampleRate * durationSec);
  const dataBytes = totalSamples * numChannels * (bitsPerSample / 8);
  const buf = Buffer.alloc(44 + dataBytes);

  buf.write('RIFF', 0);
  buf.writeUInt32LE(36 + dataBytes, 4);
  buf.write('WAVE', 8);
  buf.write('fmt ', 12);
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20);
  buf.writeUInt16LE(numChannels, 22);
  buf.writeUInt32LE(sampleRate, 24);
  buf.writeUInt32LE(sampleRate * numChannels * (bitsPerSample / 8), 28);
  buf.writeUInt16LE(numChannels * (bitsPerSample / 8), 32);
  buf.writeUInt16LE(bitsPerSample, 34);
  buf.write('data', 36);
  buf.writeUInt32LE(dataBytes, 40);

  let offset = 44;
  for (let i = 0; i < totalSamples; i++) {
    const t = i / sampleRate;
    const envelope = Math.min(1, t / 0.35, (durationSec - t) / 0.35);
    const barProgress = (t % 2) / 2;
    const pulse = 0.65 + 0.35 * Math.sin(Math.PI * barProgress);
    let sampleVal = 0;
    for (let fIdx = 0; fIdx < freqs.length; fIdx++) {
      sampleVal += Math.sin(2 * Math.PI * freqs[fIdx] * t) * (0.28 / freqs.length);
    }
    const pcm = Math.max(-32767, Math.min(32767, Math.round(sampleVal * envelope * pulse * 14000)));
    buf.writeInt16LE(pcm, offset);
    buf.writeInt16LE(pcm, offset + 2);
    offset += 4;
  }
  fs.writeFileSync(filePath, buf);
}

const BUILTIN_MUSIC_TRACKS: Array<{
  id: string;
  title: string;
  mood: string;
  bpm: number;
  durationSeconds: number;
  storageKey: string;
  freqs: number[];
}> = [
  {
    id: 'focus-pulse',
    title: 'Focus Pulse',
    mood: 'Clean Podcast Bed',
    bpm: 96,
    durationSeconds: 8,
    storageKey: 'loop-focus-pulse.wav',
    freqs: [220, 277.18, 329.63, 440],
  },
  {
    id: 'clean-horizon',
    title: 'Clean Horizon',
    mood: 'Modern Tech & SaaS',
    bpm: 108,
    durationSeconds: 8,
    storageKey: 'loop-clean-horizon.wav',
    freqs: [261.63, 329.63, 392.0, 493.88],
  },
  {
    id: 'calm-documentary',
    title: 'Calm Documentary',
    mood: 'Editorial Narrative',
    bpm: 82,
    durationSeconds: 8,
    storageKey: 'loop-calm-documentary.wav',
    freqs: [174.61, 220.0, 261.63, 349.23],
  },
  {
    id: 'midnight-lofi',
    title: 'Midnight Lo-Fi',
    mood: 'Warm Creator Study',
    bpm: 88,
    durationSeconds: 8,
    storageKey: 'loop-midnight-lofi.wav',
    freqs: [196.0, 246.94, 293.66, 369.99],
  },
];

export function getStudioMusicLibrary(workspaceId: string): LicensedMusicTrack[] {
  if (!fs.existsSync(MUSIC_DIR)) {
    fs.mkdirSync(MUSIC_DIR, { recursive: true });
  }
  return BUILTIN_MUSIC_TRACKS.map((track) => {
    const filePath = path.resolve(MUSIC_DIR, path.basename(track.storageKey));
    if (filePath.startsWith(MUSIC_DIR + path.sep)) {
      writeSynthesizedWavTrack(filePath, track.freqs, track.durationSeconds);
    }
    return {
      id: track.id,
      title: track.title,
      mood: track.mood,
      bpm: track.bpm,
      durationSeconds: track.durationSeconds,
      storageKey: track.storageKey,
      streamUrl: `/api/media/stream/${createSignedMediaToken('music', track.storageKey, workspaceId)}`,
    };
  });
}

export function listWorkspaceClips(workspaceId: string): ClipRecord[] {
  const db = getDb();
  const rows = db
    .prepare(
      `SELECT c.*, sv.storage_key AS source_storage_key
       FROM clips c
       LEFT JOIN source_videos sv ON sv.id = c.source_video_id
       WHERE c.workspace_id = ?
       ORDER BY c.updated_at DESC`
    )
    .all(workspaceId) as Array<Record<string, any>>;

  return rows.map((cl) => ({
    id: cl.id,
    projectId: cl.project_id,
    candidateId: cl.candidate_id,
    sourceVideoId: cl.source_video_id,
    sourceStreamUrl: cl.source_storage_key
      ? `/api/media/stream/${createSignedMediaToken('video', cl.source_storage_key, workspaceId)}`
      : null,
    title: cl.title,
    description: cl.description,
    startSeconds: Number(cl.start_seconds),
    endSeconds: Number(cl.end_seconds),
    aspectRatio: cl.aspect_ratio,
    captionStyle: cl.caption_style,
    vitalityScore: Number(cl.vitality_score || 0),
    studioConfig: parseJsonObject(cl.studio_config, buildDefaultStudioConfig()),
    outputUrl: cl.output_storage_key
      ? `/api/media/stream/${createSignedMediaToken('render', cl.output_storage_key, workspaceId)}`
      : null,
    status: cl.status,
    createdAt: cl.created_at,
    updatedAt: cl.updated_at,
  }));
}

export function listWorkspaceJobs(workspaceId: string): RenderJobRecord[] {
  const db = getDb();
  const rows = db
    .prepare('SELECT * FROM render_jobs WHERE workspace_id = ? ORDER BY created_at DESC LIMIT 30')
    .all(workspaceId) as Array<Record<string, any>>;

  return rows.map((j) => ({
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
  }));
}

export function getWorkspaceTelemetry(workspaceId: string, userId: string) {
  const db = getDb();
  const periodMonth = new Date().toISOString().slice(0, 7);

  const usageRows = db
    .prepare(
      `SELECT metric_name, SUM(quantity) AS total
       FROM usage_records
       WHERE workspace_id = ? AND period_month = ?
       GROUP BY metric_name`
    )
    .all(workspaceId, periodMonth) as Array<{ metric_name: string; total: number }>;

  const usage: Record<string, number> = {
    source_minutes: 0,
    ai_analyses: 0,
    rendered_clips: 0,
    storage_bytes: 0,
  };
  for (const row of usageRows) {
    usage[row.metric_name] = Number(row.total || 0);
  }

  const counts = db
    .prepare(
      `SELECT
        (SELECT COUNT(*) FROM source_videos WHERE workspace_id = ?) AS source_videos_processed,
        (SELECT COUNT(*) FROM clips WHERE workspace_id = ?) AS clips_generated,
        (SELECT COUNT(*) FROM published_posts WHERE workspace_id = ?) AS clips_published,
        (SELECT COUNT(*) FROM scheduled_posts WHERE workspace_id = ? AND status = 'scheduled') AS scheduled_clips`
    )
    .get(workspaceId, workspaceId, workspaceId, workspaceId) as Record<string, number>;

  const workspaceRow = db
    .prepare('SELECT plan_tier, autopilot_enabled, autopilot_rules FROM workspaces WHERE id = ?')
    .get(workspaceId) as
    | { plan_tier: string; autopilot_enabled: number; autopilot_rules: string }
    | undefined;

  const entState = getWorkspaceEntitlementState(workspaceId, periodMonth);
  const planTier = entState.plan.tier;
  const monthlyLimitMinutes = entState.plan.sourceHoursPerMonth * 60;
  const remainingMinutes = Math.max(0, Number((monthlyLimitMinutes - (usage.source_minutes || 0)).toFixed(1)));

  const notifications = (
    db
      .prepare('SELECT * FROM notifications WHERE user_id = ? ORDER BY created_at DESC LIMIT 20')
      .all(userId) as Array<Record<string, any>>
  ).map(
    (n): NotificationRecord => ({
      id: n.id,
      title: n.title,
      message: n.message,
      category: n.category,
      readAt: n.read_at,
      createdAt: n.created_at,
    })
  );

  const auditLogs = db
    .prepare(
      'SELECT id, action, resource_type, resource_id, metadata, created_at FROM audit_logs WHERE workspace_id = ? ORDER BY created_at DESC LIMIT 25'
    )
    .all(workspaceId) as Array<Record<string, any>>;

  const socialAccounts = db
    .prepare('SELECT id, platform, account_handle, connection_status, created_at FROM social_accounts WHERE workspace_id = ?')
    .all(workspaceId) as Array<Record<string, any>>;

  const scheduledPosts = db
    .prepare('SELECT * FROM scheduled_posts WHERE workspace_id = ? ORDER BY scheduled_for ASC LIMIT 25')
    .all(workspaceId) as Array<Record<string, any>>;

  const publishedPosts = db
    .prepare('SELECT * FROM published_posts WHERE workspace_id = ? ORDER BY published_at DESC LIMIT 25')
    .all(workspaceId) as Array<Record<string, any>>;

  const sourceVideos = (
    db
      .prepare('SELECT * FROM source_videos WHERE workspace_id = ? ORDER BY created_at DESC LIMIT 50')
      .all(workspaceId) as Array<Record<string, any>>
  ).map((v) => ({
    id: v.id,
    projectId: v.project_id,
    fileName: v.file_name,
    mimeType: v.mime_type,
    fileSizeBytes: Number(v.file_size_bytes || 0),
    durationSeconds: v.duration_seconds !== null ? Number(v.duration_seconds) : null,
    width: v.width !== null ? Number(v.width) : null,
    height: v.height !== null ? Number(v.height) : null,
    status: v.status,
    streamUrl: v.storage_key
      ? `/api/media/stream/${createSignedMediaToken('video', v.storage_key, workspaceId)}`
      : null,
    thumbnailUrl: v.thumbnail_key
      ? `/api/media/stream/${createSignedMediaToken('thumb', v.thumbnail_key, workspaceId)}`
      : null,
    createdAt: v.created_at,
  }));

  const subscription = db
    .prepare('SELECT plan_tier, status, current_period_start, current_period_end FROM subscriptions WHERE workspace_id = ?')
    .get(workspaceId) as Record<string, any> | undefined;

  const bundle = getCreatorSessionBundle(userId, workspaceId);
  const aiRecommendations: Array<{ title: string; detail: string; actionLabel: string; route: string }> = [];
  if (Number(counts.source_videos_processed || 0) === 0) {
    aiRecommendations.push({
      title: 'Upload your first long-form video',
      detail: `LOOP will extract speech and score clip moments tailored to your ${bundle?.creatorDna.creativeStyle || 'Creator DNA'} style.`,
      actionLabel: 'Create clips from a video',
      route: '/app',
    });
  } else if (Number(counts.clips_generated || 0) === 0) {
    aiRecommendations.push({
      title: 'Promote top AI candidates into Studio',
      detail: 'Review your scored clip candidates and open the strongest hook inside Creative Studio.',
      actionLabel: 'Review candidates',
      route: '/app',
    });
  } else {
    aiRecommendations.push({
      title: `Optimize hooks for ${bundle?.creatorDna.targetPlatforms?.[0] || 'YouTube Shorts'}`,
      detail: 'Open Creative Studio to apply the matching preset and render a 1080p vertical MP4.',
      actionLabel: 'Open Content Studio',
      route: '/app/studio',
    });
  }

  if (socialAccounts.length === 0) {
    aiRecommendations.push({
      title: 'Authorize a publishing destination',
      detail: 'Connect an official social OAuth channel when credentials are configured to unlock Publishing Calendar and Autopilot.',
      actionLabel: 'Manage Connected Accounts',
      route: '/app/accounts',
    });
  }

  return {
    usage,
    overviewStats: {
      sourceVideosProcessed: Number(counts.source_videos_processed || 0),
      clipsGenerated: Number(counts.clips_generated || 0),
      clipsPublished: Number(counts.clips_published || 0),
      scheduledClips: Number(counts.scheduled_clips || 0),
      monthlyLimitMinutes,
      remainingMinutes,
      usedMinutes: Number((usage.source_minutes || 0).toFixed(1)),
    },
    autopilot: {
      enabled: Boolean(workspaceRow?.autopilot_enabled),
      rules: parseJsonObject(workspaceRow?.autopilot_rules, {
        minRelevanceScore: 80,
        requireApproval: true,
        targetPlatforms: bundle?.creatorDna.targetPlatforms || [],
      }),
    },
    aiRecommendations,
    notifications,
    auditLogs,
    socialAccounts,
    scheduledPosts,
    publishedPosts,
    sourceVideos,
    subscription: subscription ?? { plan_tier: planTier, status: 'active' },
  };
}

export function createAdditionalWorkspace(userId: string, name: string) {
  const db = getDb();
  const existingWs = db
    .prepare('SELECT id FROM workspaces WHERE owner_id = ? ORDER BY created_at ASC LIMIT 1')
    .get(userId) as { id: string } | undefined;
  if (existingWs) {
    assertEntitlement(existingWs.id, 'create_workspace');
  }
  const id = crypto.randomUUID();
  const now = new Date().toISOString();
  const slug =
    (name
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 32) || 'workspace') +
    '-' +
    crypto.randomBytes(3).toString('hex');

  const userRow = db.prepare('SELECT full_name FROM users WHERE id = ?').get(userId) as
    | { full_name: string }
    | undefined;
  const displayName = userRow?.full_name || 'Creator';

  db.exec('BEGIN');
  try {
    db.prepare(
      `INSERT INTO workspaces (id, owner_id, name, slug, plan_tier, created_at, updated_at)
       VALUES (?, ?, ?, ?, 'free', ?, ?)`
    ).run(id, userId, name.trim(), slug, now, now);

    db.prepare(
      `INSERT INTO workspace_members (id, workspace_id, user_id, role, joined_at)
       VALUES (?, ?, ?, 'owner', ?)`
    ).run(crypto.randomUUID(), id, userId, now);

    db.prepare(
      `INSERT INTO subscriptions (id, workspace_id, plan_tier, status, current_period_start, created_at, updated_at)
       VALUES (?, ?, 'free', 'active', ?, ?, ?)`
    ).run(crypto.randomUUID(), id, now, now, now);

    db.prepare(
      `INSERT INTO creator_profiles (id, user_id, workspace_id, display_name, onboarding_step, onboarding_completed, onboarding_completed_at, created_at, updated_at)
       VALUES (?, ?, ?, ?, 8, 1, ?, ?, ?)`
    ).run(crypto.randomUUID(), userId, id, displayName, now, now, now);

    db.prepare(
      `INSERT INTO creator_dna (id, user_id, workspace_id, brand_name, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?)`
    ).run(crypto.randomUUID(), userId, id, name.trim(), now, now);

    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }

  return { id, ownerId: userId, name: name.trim(), slug, planTier: 'free' as const };
}

export function markAllNotificationsRead(userId: string): number {
  const db = getDb();
  const now = new Date().toISOString();
  const res = db
    .prepare('UPDATE notifications SET read_at = ? WHERE user_id = ? AND read_at IS NULL')
    .run(now, userId);
  return Number(res.changes || 0);
}

