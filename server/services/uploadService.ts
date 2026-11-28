import { execFile } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import { CHUNKS_DIR, VIDEOS_DIR, isFfmpegAvailable } from '../config/env.ts';
import { getDb } from '../db/sqlite.ts';
import { recordAuditLog } from './auditService.ts';
import { EntitlementError, assertEntitlement, getWorkspaceEntitlementState } from './entitlementService.ts';
import { attachSourceVideo, createProject } from './projectService.ts';
import { emitWorkspaceEvent } from './realtimeHub.ts';
import { isR2Configured, putObjectToR2FromFile } from './storageService.ts';
import type {
  AiDiscoveryConfig,
  ProjectRecord,
  SourceVideoRecord,
  UploadSessionRecord,
  UploadSessionStatus,
} from '../../src/types/loop.ts';

const execFileAsync = promisify(execFile);

const SUPPORTED_VIDEO_EXTS = new Set(['.mp4', '.mov', '.webm', '.m4v', '.mkv']);
const SUPPORTED_VIDEO_CODECS = new Set(['h264', 'hevc', 'h265', 'vp8', 'vp9', 'av1', 'mpeg4', 'prores']);

export interface ValidatedMediaMetadata {
  durationSeconds: number | null;
  width: number | null;
  height: number | null;
  fps: number | null;
  videoCodec: string | null;
  audioCodec: string | null;
}

export interface DuplicateVideoMatch {
  sourceVideoId: string;
  projectId: string;
  projectTitle: string;
  fileName: string;
  createdAt: string;
}

function getChunkSessionDir(sessionId: string): string {
  const safeId = path.basename(sessionId);
  const resolved = path.resolve(CHUNKS_DIR, safeId);
  if (!resolved.startsWith(CHUNKS_DIR + path.sep)) {
    throw new Error('Invalid upload session path.');
  }
  return resolved;
}

export function inspectVideoMagicBytes(filePath: string): { valid: boolean; detectedFormat: string } {
  const fd = fs.openSync(filePath, 'r');
  try {
    const header = Buffer.alloc(16);
    const bytesRead = fs.readSync(fd, header, 0, 16, 0);
    if (bytesRead < 12) {
      return { valid: false, detectedFormat: 'too_small' };
    }

    // WebM / Matroska EBML header: 1A 45 DF A3
    if (header[0] === 0x1a && header[1] === 0x45 && header[2] === 0xdf && header[3] === 0xa3) {
      return { valid: true, detectedFormat: 'webm_mkv' };
    }

    // ISO Base Media File Format (MP4 / M4V / MOV): 'ftyp' or QuickTime atom ('moov','free','wide','mdat','pnot','skip') at bytes 4..8
    const boxType = header.toString('ascii', 4, 8);
    if (boxType === 'ftyp' || boxType === 'moov' || boxType === 'wide' || boxType === 'free' || boxType === 'mdat') {
      const brand = header.toString('ascii', 8, 12);
      if (brand === 'qt  ' || boxType !== 'ftyp') {
        return { valid: true, detectedFormat: 'mov' };
      }
      return { valid: true, detectedFormat: 'mp4' };
    }

    return { valid: false, detectedFormat: `unknown_${boxType.replace(/[^\x20-\x7e]/g, '?')}` };
  } finally {
    fs.closeSync(fd);
  }
}

function parseFrameRate(raw: string | undefined): number | null {
  if (!raw || raw === '0/0') return null;
  if (raw.includes('/')) {
    const [numStr, denStr] = raw.split('/');
    const num = Number(numStr);
    const den = Number(denStr);
    if (Number.isFinite(num) && Number.isFinite(den) && den > 0) {
      return Number((num / den).toFixed(2));
    }
    return null;
  }
  const n = Number(raw);
  return Number.isFinite(n) && n > 0 ? Number(n.toFixed(2)) : null;
}

export async function validateVideoFileIntegrity(
  filePath: string,
  options?: { maxDurationSeconds?: number; strictMagicBytes?: boolean }
): Promise<ValidatedMediaMetadata> {
  if (!fs.existsSync(filePath)) {
    throw new Error('Uploaded media file could not be found for validation.');
  }
  const stat = fs.statSync(filePath);
  if (stat.size < 64) {
    throw new Error('Uploaded file is empty or too small to be a valid video.');
  }

  const magic = inspectVideoMagicBytes(filePath);
  if (!magic.valid && options?.strictMagicBytes !== false) {
    throw new Error(
      'Invalid or corrupted video container signature. Upload an authentic MP4, MOV, M4V, or WebM video file.'
    );
  }

  if (!isFfmpegAvailable()) {
    return {
      durationSeconds: null,
      width: null,
      height: null,
      fps: null,
      videoCodec: null,
      audioCodec: null,
    };
  }

  let parsed: {
    format?: { duration?: string; format_name?: string };
    streams?: Array<{
      codec_type?: string;
      codec_name?: string;
      width?: number;
      height?: number;
      avg_frame_rate?: string;
      r_frame_rate?: string;
    }>;
  };
  try {
    const { stdout } = await execFileAsync(
      'ffprobe',
      ['-v', 'error', '-print_format', 'json', '-show_format', '-show_streams', filePath],
      { timeout: 25000 }
    );
    parsed = JSON.parse(stdout);
  } catch {
    throw new Error('FFprobe could not parse this video container. The file may be corrupted or incomplete.');
  }

  const videoStream = parsed.streams?.find((s) => s.codec_type === 'video');
  if (!videoStream || !videoStream.width || !videoStream.height) {
    throw new Error('No readable video track found in uploaded file.');
  }

  const videoCodec = (videoStream.codec_name || '').toLowerCase() || null;
  if (videoCodec && !SUPPORTED_VIDEO_CODECS.has(videoCodec)) {
    throw new Error(`Unsupported video codec "${videoCodec}". Re-encode to H.264, HEVC, VP9, or AV1 and try again.`);
  }

  const audioStream = parsed.streams?.find((s) => s.codec_type === 'audio');
  const audioCodec = audioStream?.codec_name ? audioStream.codec_name.toLowerCase() : null;

  const durationNum = parsed.format?.duration ? Number(parsed.format.duration) : NaN;
  const durationSeconds = Number.isFinite(durationNum) && durationNum > 0 ? Number(durationNum.toFixed(2)) : null;

  if (!durationSeconds || durationSeconds < 0.5) {
    throw new Error('Video duration is zero or invalid. Ensure the recording finalized properly.');
  }

  if (options?.maxDurationSeconds && durationSeconds > options.maxDurationSeconds) {
    const maxMins = Math.round(options.maxDurationSeconds / 60);
    throw new Error(
      `Video duration (${Math.round(durationSeconds / 60)} min) exceeds your current plan maximum of ${maxMins} minutes per upload.`
    );
  }

  const fps = parseFrameRate(videoStream.avg_frame_rate) || parseFrameRate(videoStream.r_frame_rate);

  return {
    durationSeconds,
    width: Number(videoStream.width),
    height: Number(videoStream.height),
    fps,
    videoCodec,
    audioCodec,
  };
}

export async function computeFileSha256(filePath: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash('sha256');
    const stream = fs.createReadStream(filePath);
    stream.on('data', (chunk) => hash.update(chunk));
    stream.on('end', () => resolve(hash.digest('hex')));
    stream.on('error', reject);
  });
}

export function findDuplicateWorkspaceVideo(workspaceId: string, contentHash: string): DuplicateVideoMatch | null {
  if (!contentHash) return null;
  const db = getDb();
  const row = db
    .prepare(
      `SELECT sv.id, sv.project_id, sv.file_name, sv.created_at, p.title AS project_title
       FROM source_videos sv
       JOIN projects p ON p.id = sv.project_id
       WHERE sv.workspace_id = ? AND sv.content_hash = ?
       ORDER BY sv.created_at DESC
       LIMIT 1`
    )
    .get(workspaceId, contentHash) as
    | { id: string; project_id: string; file_name: string; created_at: string; project_title: string }
    | undefined;

  if (!row) return null;
  return {
    sourceVideoId: row.id,
    projectId: row.project_id,
    projectTitle: row.project_title,
    fileName: row.file_name,
    createdAt: row.created_at,
  };
}

function mapUploadSessionRow(row: Record<string, any>): UploadSessionRecord {
  let uploadedChunks: number[] = [];
  let discoveryConfig: AiDiscoveryConfig = {};
  try {
    const parsed = JSON.parse(row.uploaded_chunks || '[]');
    if (Array.isArray(parsed)) uploadedChunks = parsed.map(Number);
  } catch {
    uploadedChunks = [];
  }
  try {
    const parsedCfg = JSON.parse(row.discovery_config || '{}');
    if (parsedCfg && typeof parsedCfg === 'object') discoveryConfig = parsedCfg;
  } catch {
    discoveryConfig = {};
  }

  return {
    id: row.id,
    workspaceId: row.workspace_id,
    userId: row.user_id,
    projectId: row.project_id || null,
    title: row.title,
    fileName: row.file_name,
    mimeType: row.mime_type,
    fileSizeBytes: Number(row.file_size_bytes || 0),
    chunkSizeBytes: Number(row.chunk_size_bytes || 0),
    totalChunks: Number(row.total_chunks || 0),
    uploadedChunks,
    bytesUploaded: Number(row.bytes_uploaded || 0),
    contentHash: row.content_hash || null,
    storageKey: row.storage_key || null,
    storageProvider: row.storage_provider === 'r2' ? 'r2' : 'local',
    status: row.status as UploadSessionStatus,
    errorMessage: row.error_message || null,
    discoveryConfig,
    sourceVideoId: row.source_video_id || null,
    rightsConfirmed: Boolean(row.rights_confirmed),
    expiresAt: row.expires_at,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export function createUploadSession(params: {
  workspaceId: string;
  userId: string;
  projectId?: string | null;
  title?: string;
  fileName: string;
  mimeType: string;
  fileSizeBytes: number;
  chunkSizeBytes?: number;
  contentHash?: string | null;
  allowDuplicate?: boolean;
  rightsConfirmed?: boolean;
  discoveryConfig?: AiDiscoveryConfig;
}): {
  session: UploadSessionRecord | null;
  duplicateFound: boolean;
  duplicate: DuplicateVideoMatch | null;
} {
  const ext = path.extname(params.fileName).toLowerCase();
  if (!SUPPORTED_VIDEO_EXTS.has(ext)) {
    throw new Error('Only MP4, MOV, M4V, WebM, and MKV video files are supported.');
  }
  if (!Number.isFinite(params.fileSizeBytes) || params.fileSizeBytes <= 0) {
    throw new Error('Video file size must be greater than 0 bytes.');
  }

  const ent = getWorkspaceEntitlementState(params.workspaceId);
  if (params.fileSizeBytes > ent.plan.maxFileSizeBytes) {
    const maxMb = Math.round(ent.plan.maxFileSizeBytes / (1024 * 1024));
    throw new EntitlementError({
      message: `File exceeds your ${ent.plan.name} plan maximum file size (${maxMb} MB). Upgrade your plan to upload larger source recordings.`,
      metric: 'max_file_size_bytes',
      currentUsage: params.fileSizeBytes,
      limit: ent.plan.maxFileSizeBytes,
      recommendedPlan: ent.plan.tier === 'free' ? 'creator' : ent.plan.tier === 'creator' ? 'pro' : 'agency',
    });
  }

  assertEntitlement(params.workspaceId, 'storage_bytes', params.fileSizeBytes);
  assertEntitlement(params.workspaceId, 'upload_source');

  if (params.contentHash && !params.allowDuplicate) {
    const duplicate = findDuplicateWorkspaceVideo(params.workspaceId, params.contentHash);
    if (duplicate) {
      return { session: null, duplicateFound: true, duplicate };
    }
  }

  const db = getDb();
  if (params.projectId) {
    const proj = db
      .prepare('SELECT id FROM projects WHERE id = ? AND workspace_id = ?')
      .get(params.projectId, params.workspaceId);
    if (!proj) throw new Error('Target project not found.');
  }

  const chunkSizeBytes = Math.max(
    256 * 1024,
    Math.min(10 * 1024 * 1024, Math.floor(params.chunkSizeBytes || 5 * 1024 * 1024))
  );
  const totalChunks = Math.max(1, Math.ceil(params.fileSizeBytes / chunkSizeBytes));
  const sessionId = crypto.randomUUID();
  const baseTitle =
    params.title?.trim() || path.parse(params.fileName).name.replace(/[_-]+/g, ' ').trim() || 'Uploaded Video';
  const safeExt = SUPPORTED_VIDEO_EXTS.has(ext) ? ext : '.mp4';
  const storageKey = `${crypto.randomUUID()}${safeExt}`;
  const now = new Date();
  const nowIso = now.toISOString();
  const expiresIso = new Date(now.getTime() + 24 * 60 * 60 * 1000).toISOString();

  fs.mkdirSync(getChunkSessionDir(sessionId), { recursive: true });

  db.prepare(
    `INSERT INTO upload_sessions (
      id, workspace_id, user_id, project_id, title, file_name, mime_type,
      file_size_bytes, chunk_size_bytes, total_chunks, uploaded_chunks, bytes_uploaded,
      content_hash, storage_key, storage_provider, status, discovery_config, rights_confirmed,
      expires_at, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, '[]', 0, ?, ?, ?, 'created', ?, ?, ?, ?, ?)`
  ).run(
    sessionId,
    params.workspaceId,
    params.userId,
    params.projectId ?? null,
    baseTitle.slice(0, 140),
    path.basename(params.fileName).slice(0, 240),
    params.mimeType || 'video/mp4',
    params.fileSizeBytes,
    chunkSizeBytes,
    totalChunks,
    params.contentHash || null,
    storageKey,
    isR2Configured() ? 'r2' : 'local',
    JSON.stringify(params.discoveryConfig || {}),
    params.rightsConfirmed ? 1 : 0,
    expiresIso,
    nowIso,
    nowIso
  );

  recordAuditLog({
    userId: params.userId,
    workspaceId: params.workspaceId,
    action: 'upload.session_created',
    resourceType: 'upload_session',
    resourceId: sessionId,
    metadata: { fileName: params.fileName, fileSizeBytes: params.fileSizeBytes, totalChunks },
  });

  return {
    session: getUploadSession(sessionId, params.workspaceId),
    duplicateFound: false,
    duplicate: null,
  };
}

export function getUploadSession(sessionId: string, workspaceId: string): UploadSessionRecord | null {
  const db = getDb();
  const row = db
    .prepare('SELECT * FROM upload_sessions WHERE id = ? AND workspace_id = ?')
    .get(sessionId, workspaceId) as Record<string, any> | undefined;
  return row ? mapUploadSessionRow(row) : null;
}

export function listUploadSessions(workspaceId: string): UploadSessionRecord[] {
  const db = getDb();
  const rows = db
    .prepare('SELECT * FROM upload_sessions WHERE workspace_id = ? ORDER BY created_at DESC LIMIT 25')
    .all(workspaceId) as Array<Record<string, any>>;
  return rows.map(mapUploadSessionRow);
}

export function receiveUploadChunk(params: {
  sessionId: string;
  workspaceId: string;
  chunkIndex: number;
  buffer: Buffer;
}): UploadSessionRecord {
  const db = getDb();
  const row = db
    .prepare('SELECT * FROM upload_sessions WHERE id = ? AND workspace_id = ?')
    .get(params.sessionId, params.workspaceId) as Record<string, any> | undefined;

  if (!row) throw new Error('Upload session not found.');
  const status = row.status as UploadSessionStatus;
  if (status === 'cancelled' || status === 'expired' || status === 'completed') {
    throw new Error(`Upload session is already ${status}.`);
  }
  if (new Date(row.expires_at).getTime() < Date.now()) {
    db.prepare("UPDATE upload_sessions SET status = 'expired', updated_at = ? WHERE id = ?").run(
      new Date().toISOString(),
      params.sessionId
    );
    throw new Error('Upload session expired. Start a new upload.');
  }

  const totalChunks = Number(row.total_chunks);
  const chunkSizeBytes = Number(row.chunk_size_bytes);
  if (!Number.isInteger(params.chunkIndex) || params.chunkIndex < 0 || params.chunkIndex >= totalChunks) {
    throw new Error(`Chunk index ${params.chunkIndex} out of bounds (0..${totalChunks - 1}).`);
  }
  if (!params.buffer || params.buffer.length === 0) {
    throw new Error('Chunk payload is empty.');
  }
  if (params.buffer.length > chunkSizeBytes + 4096) {
    throw new Error('Chunk exceeds declared session chunk size.');
  }

  const chunkDir = getChunkSessionDir(params.sessionId);
  fs.mkdirSync(chunkDir, { recursive: true });
  const partPath = path.resolve(chunkDir, `${params.chunkIndex}.part`);
  const tmpPath = `${partPath}.tmp-${process.pid}-${Date.now()}`;
  fs.writeFileSync(tmpPath, params.buffer);
  fs.renameSync(tmpPath, partPath);

  const uploadedChunks = new Set<number>();
  for (const file of fs.readdirSync(chunkDir)) {
    const match = /^(\d+)\.part$/.exec(file);
    if (match) uploadedChunks.add(Number(match[1]));
  }
  const sortedChunks = Array.from(uploadedChunks).sort((a, b) => a - b);

  let totalBytes = 0;
  for (const idx of sortedChunks) {
    const p = path.resolve(chunkDir, `${idx}.part`);
    if (fs.existsSync(p)) totalBytes += fs.statSync(p).size;
  }

  const nextStatus: UploadSessionStatus = sortedChunks.length >= totalChunks ? 'uploaded' : 'uploading';
  const now = new Date().toISOString();

  db.prepare(
    `UPDATE upload_sessions
     SET uploaded_chunks = ?, bytes_uploaded = ?, status = ?, error_message = NULL, updated_at = ?
     WHERE id = ?`
  ).run(JSON.stringify(sortedChunks), totalBytes, nextStatus, now, params.sessionId);

  const updatedSession = getUploadSession(params.sessionId, params.workspaceId)!;
  emitWorkspaceEvent(params.workspaceId, 'upload:progress', {
    sessionId: updatedSession.id,
    projectId: updatedSession.projectId,
    fileName: updatedSession.fileName,
    status: updatedSession.status,
    uploadedChunks: updatedSession.uploadedChunks.length,
    totalChunks: updatedSession.totalChunks,
    bytesUploaded: updatedSession.bytesUploaded,
    fileSizeBytes: updatedSession.fileSizeBytes,
    percent: Math.min(100, Math.round((updatedSession.uploadedChunks.length / Math.max(1, totalChunks)) * 100)),
  });

  return updatedSession;
}

export async function completeUploadSession(params: {
  sessionId: string;
  workspaceId: string;
  userId: string;
  autoTranscribe?: boolean;
  allowDuplicate?: boolean;
  discoveryConfig?: AiDiscoveryConfig;
}): Promise<{
  session: UploadSessionRecord;
  project: ProjectRecord;
  sourceVideo: SourceVideoRecord;
  transcriptionJobId: string | null;
  duplicateWarning: DuplicateVideoMatch | null;
}> {
  const db = getDb();
  const row = db
    .prepare('SELECT * FROM upload_sessions WHERE id = ? AND workspace_id = ?')
    .get(params.sessionId, params.workspaceId) as Record<string, any> | undefined;

  if (!row) throw new Error('Upload session not found.');
  if (row.status === 'cancelled' || row.status === 'expired') {
    throw new Error(`Upload session cannot be completed because it is ${row.status}.`);
  }

  const chunkDir = getChunkSessionDir(params.sessionId);
  const totalChunks = Number(row.total_chunks);
  for (let i = 0; i < totalChunks; i++) {
    const partPath = path.resolve(chunkDir, `${i}.part`);
    if (!fs.existsSync(partPath)) {
      throw new Error(`Missing chunk ${i + 1} of ${totalChunks}. Resume upload before finalizing.`);
    }
  }

  const now = new Date().toISOString();
  db.prepare("UPDATE upload_sessions SET status = 'validating', error_message = NULL, updated_at = ? WHERE id = ?").run(
    now,
    params.sessionId
  );
  emitWorkspaceEvent(params.workspaceId, 'upload:progress', {
    sessionId: params.sessionId,
    fileName: row.file_name,
    status: 'validating',
    percent: 100,
  });

  const storageKey = row.storage_key || `${crypto.randomUUID()}.mp4`;
  const finalVideoPath = path.resolve(VIDEOS_DIR, path.basename(storageKey));

  try {
    // Assemble chunks sequentially & compute SHA-256 hash
    const hash = crypto.createHash('sha256');
    const outFd = fs.openSync(finalVideoPath, 'w');
    let assembledBytes = 0;
    try {
      for (let i = 0; i < totalChunks; i++) {
        const partPath = path.resolve(chunkDir, `${i}.part`);
        const buf = fs.readFileSync(partPath);
        hash.update(buf);
        fs.writeSync(outFd, buf);
        assembledBytes += buf.length;
      }
    } finally {
      fs.closeSync(outFd);
    }

    const contentHash = hash.digest('hex');
    const ent = getWorkspaceEntitlementState(params.workspaceId);
    const meta = await validateVideoFileIntegrity(finalVideoPath, {
      maxDurationSeconds: ent.plan.maxDurationSeconds,
      strictMagicBytes: true,
    });

    const duplicateWarning = findDuplicateWorkspaceVideo(params.workspaceId, contentHash);
    if (duplicateWarning && !params.allowDuplicate) {
      // Informative audit/flag but keep clean upload if client didn't know hash ahead of time, OR block?
      // Wait: if client wanted duplicate rejection pre-upload they passed hash to createUploadSession.
      // Here if allowDuplicate === false explicitly, clean up & fail cleanly with duplicate notice.
      if (params.allowDuplicate === false) {
        if (fs.existsSync(finalVideoPath)) fs.unlinkSync(finalVideoPath);
        const dupMsg = `Duplicate video detected: identical content already exists in project "${duplicateWarning.projectTitle}".`;
        db.prepare("UPDATE upload_sessions SET status = 'failed', error_message = ?, updated_at = ? WHERE id = ?").run(
          dupMsg,
          new Date().toISOString(),
          params.sessionId
        );
        throw new Error(dupMsg);
      }
    }

    let storageProvider: 'local' | 'r2' = 'local';
    if (isR2Configured()) {
      storageProvider = await putObjectToR2FromFile({
        resourceType: 'video',
        storageKey,
        localPath: finalVideoPath,
        contentType: row.mime_type || 'video/mp4',
      });
    }

    const savedDiscoveryConfig = {
      ...(JSON.parse(row.discovery_config || '{}') as AiDiscoveryConfig),
      ...(params.discoveryConfig || {}),
    };

    let projectRecord: ProjectRecord;
    if (row.project_id) {
      const existingProj = db
        .prepare('SELECT * FROM projects WHERE id = ? AND workspace_id = ?')
        .get(row.project_id, params.workspaceId) as Record<string, any> | undefined;
      if (!existingProj) throw new Error('Target project no longer exists.');
      db.prepare('UPDATE projects SET discovery_config = ?, updated_at = ? WHERE id = ?').run(
        JSON.stringify(savedDiscoveryConfig),
        new Date().toISOString(),
        row.project_id
      );
      projectRecord = {
        id: existingProj.id,
        workspaceId: existingProj.workspace_id,
        userId: existingProj.user_id,
        title: existingProj.title,
        description: existingProj.description,
        status: existingProj.status,
        discoveryConfig: savedDiscoveryConfig,
        createdAt: existingProj.created_at,
        updatedAt: new Date().toISOString(),
      };
    } else {
      projectRecord = createProject({
        workspaceId: params.workspaceId,
        userId: params.userId,
        title: row.title,
        description: 'Created via resumable video ingest pipeline',
        discoveryConfig: savedDiscoveryConfig,
      });
    }

    const autoTranscribe = params.autoTranscribe !== false;
    const { sourceVideo, transcriptionJobId } = await attachSourceVideo({
      projectId: projectRecord.id,
      workspaceId: params.workspaceId,
      userId: params.userId,
      fileName: row.file_name,
      storageKey,
      mimeType: row.mime_type,
      fileSizeBytes: assembledBytes,
      autoTranscribe,
      contentHash,
      storageProvider,
      preProbedMeta: meta,
      discoveryConfig: savedDiscoveryConfig,
      rightsConfirmed: Boolean(row.rights_confirmed),
    });

    const finalSessionStatus: UploadSessionStatus = autoTranscribe ? 'queued' : 'completed';
    db.prepare(
      `UPDATE upload_sessions
       SET project_id = ?, source_video_id = ?, content_hash = ?, storage_provider = ?,
           status = ?, bytes_uploaded = ?, updated_at = ?
       WHERE id = ?`
    ).run(
      projectRecord.id,
      sourceVideo.id,
      contentHash,
      storageProvider,
      finalSessionStatus,
      assembledBytes,
      new Date().toISOString(),
      params.sessionId
    );

    fs.rmSync(chunkDir, { recursive: true, force: true });
    emitWorkspaceEvent(params.workspaceId, 'project:updated', { projectId: projectRecord.id });

    return {
      session: getUploadSession(params.sessionId, params.workspaceId)!,
      project: projectRecord,
      sourceVideo,
      transcriptionJobId,
      duplicateWarning,
    };
  } catch (err: any) {
    if (fs.existsSync(finalVideoPath)) {
      try {
        fs.unlinkSync(finalVideoPath);
      } catch {
        // ignore
      }
    }
    const errMsg = err instanceof Error ? err.message : 'Video validation failed.';
    db.prepare("UPDATE upload_sessions SET status = 'failed', error_message = ?, updated_at = ? WHERE id = ?").run(
      errMsg,
      new Date().toISOString(),
      params.sessionId
    );
    throw err;
  }
}

export function cancelUploadSession(sessionId: string, workspaceId: string, userId: string): UploadSessionRecord {
  const db = getDb();
  const row = db
    .prepare('SELECT id, status FROM upload_sessions WHERE id = ? AND workspace_id = ?')
    .get(sessionId, workspaceId) as { id: string; status: UploadSessionStatus } | undefined;
  if (!row) throw new Error('Upload session not found.');
  if (row.status === 'completed' || row.status === 'queued' || row.status === 'processing') {
    throw new Error('Upload has already completed and entered processing.');
  }

  const chunkDir = getChunkSessionDir(sessionId);
  if (fs.existsSync(chunkDir)) {
    fs.rmSync(chunkDir, { recursive: true, force: true });
  }

  db.prepare("UPDATE upload_sessions SET status = 'cancelled', updated_at = ? WHERE id = ?").run(
    new Date().toISOString(),
    sessionId
  );

  recordAuditLog({
    userId,
    workspaceId,
    action: 'upload.session_cancelled',
    resourceType: 'upload_session',
    resourceId: sessionId,
  });

  return getUploadSession(sessionId, workspaceId)!;
}

export function sweepAbandonedUploadSessions(): number {
  const db = getDb();
  const nowIso = new Date().toISOString();
  const expiredRows = db
    .prepare(
      `SELECT id FROM upload_sessions
       WHERE status IN ('created', 'uploading', 'uploaded') AND expires_at < ?`
    )
    .all(nowIso) as Array<{ id: string }>;

  for (const row of expiredRows) {
    try {
      const dir = getChunkSessionDir(row.id);
      if (fs.existsSync(dir)) fs.rmSync(dir, { recursive: true, force: true });
    } catch {
      // ignore
    }
  }

  if (expiredRows.length > 0) {
    db.prepare(
      `UPDATE upload_sessions SET status = 'expired', updated_at = ?
       WHERE status IN ('created', 'uploading', 'uploaded') AND expires_at < ?`
    ).run(nowIso, nowIso);
  }

  return expiredRows.length;
}
