import { apiRequest, getActiveWorkspaceHeader } from './api.ts';
import type {
  AiDiscoveryConfig,
  ProjectRecord,
  SourceVideoRecord,
  UploadSessionRecord,
} from '../types/loop.ts';

export interface DuplicateMatchInfo {
  sourceVideoId: string;
  projectId: string;
  projectTitle: string;
  fileName: string;
  createdAt: string;
}

export interface PersistedUploadMeta {
  sessionId: string;
  workspaceId: string;
  projectId: string | null;
  fileName: string;
  fileSizeBytes: number;
  lastModified: number;
  updatedAt: string;
}

export interface ResumableUploadState {
  stage: 'hashing' | 'uploading' | 'paused' | 'validating' | 'completed' | 'failed' | 'cancelled';
  sessionId: string | null;
  fileName: string;
  fileSizeBytes: number;
  bytesUploaded: number;
  percent: number;
  chunkProgressLabel: string;
  errorMessage: string | null;
}

function getStorageKey(workspaceId: string | null) {
  return `loop_resumable_upload_${workspaceId || 'default'}`;
}

export function loadSavedUploadSessionMeta(workspaceId: string | null): PersistedUploadMeta | null {
  try {
    const raw = window.localStorage.getItem(getStorageKey(workspaceId));
    if (!raw) return null;
    const parsed = JSON.parse(raw) as PersistedUploadMeta;
    if (!parsed?.sessionId || !parsed?.fileName) return null;
    return parsed;
  } catch {
    return null;
  }
}

export function saveUploadSessionMeta(workspaceId: string | null, meta: PersistedUploadMeta | null) {
  try {
    const key = getStorageKey(workspaceId);
    if (!meta) {
      window.localStorage.removeItem(key);
    } else {
      window.localStorage.setItem(key, JSON.stringify(meta));
    }
  } catch {
    // ignore storage quota errors
  }
}

async function computeClientSha256(file: File): Promise<string | null> {
  // Hash files up to 64MB in-browser for pre-upload duplicate detection; larger files are hashed streaming on server
  if (file.size > 64 * 1024 * 1024 || !window.crypto?.subtle) return null;
  try {
    const buf = await file.arrayBuffer();
    const digest = await window.crypto.subtle.digest('SHA-256', buf);
    return Array.from(new Uint8Array(digest))
      .map((b) => b.toString(16).padStart(2, '0'))
      .join('');
  } catch {
    return null;
  }
}

async function uploadSingleChunkWithRetry(params: {
  sessionId: string;
  chunkIndex: number;
  blob: Blob;
  signal: AbortSignal;
}): Promise<UploadSessionRecord> {
  const maxAttempts = 4;
  let lastError: Error = new Error('Chunk upload failed.');
  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    if (params.signal.aborted) {
      throw new DOMException('Aborted', 'AbortError');
    }
    try {
      const headers: Record<string, string> = {
        'Content-Type': 'application/octet-stream',
        'X-Requested-With': 'LOOP-Client',
        'X-Chunk-Index': String(params.chunkIndex),
      };
      const ws = getActiveWorkspaceHeader();
      if (ws) headers['X-Workspace-Id'] = ws;

      const res = await fetch(
        `/api/uploads/sessions/${encodeURIComponent(params.sessionId)}/chunk?chunkIndex=${params.chunkIndex}`,
        {
          method: 'PUT',
          headers,
          body: params.blob,
          credentials: 'include',
          signal: params.signal,
        }
      );
      const parsed = await res.json().catch(() => ({}));
      if (!res.ok) {
        if (res.status >= 400 && res.status < 500 && res.status !== 408 && res.status !== 429) {
          throw new Error(parsed?.error || `Chunk ${params.chunkIndex + 1} rejected (${res.status})`);
        }
        throw new Error(parsed?.error || `Transient chunk upload error (${res.status})`);
      }
      return parsed.session as UploadSessionRecord;
    } catch (err: any) {
      if (err?.name === 'AbortError' || params.signal.aborted) {
        throw err;
      }
      lastError = err instanceof Error ? err : new Error('Network error uploading chunk.');
      if (attempt < maxAttempts - 1) {
        const delayMs = 600 * Math.pow(2, attempt) + Math.floor(Math.random() * 250);
        await new Promise((r) => setTimeout(r, delayMs));
      }
    }
  }
  throw lastError;
}

export interface ChunkedUploadRunResult {
  duplicateFound?: boolean;
  duplicate?: DuplicateMatchInfo | null;
  paused?: boolean;
  cancelled?: boolean;
  completed?: {
    session: UploadSessionRecord;
    project: ProjectRecord;
    sourceVideo: SourceVideoRecord;
    transcriptionJobId: string | null;
    duplicateWarning: DuplicateMatchInfo | null;
  };
}

export async function runResumableVideoUpload(params: {
  file: File;
  workspaceId: string | null;
  projectId?: string | null;
  title?: string;
  allowDuplicate?: boolean;
  rightsConfirmed?: boolean;
  resumeSessionId?: string | null;
  discoveryConfig?: AiDiscoveryConfig;
  abortController: AbortController;
  isPausedRef: { current: boolean };
  onState: (state: ResumableUploadState) => void;
}): Promise<ChunkedUploadRunResult> {
  const { file, workspaceId, abortController, onState } = params;
  let session: UploadSessionRecord | null = null;

  onState({
    stage: 'hashing',
    sessionId: params.resumeSessionId || null,
    fileName: file.name,
    fileSizeBytes: file.size,
    bytesUploaded: 0,
    percent: 0,
    chunkProgressLabel: 'Preparing resumable upload...',
    errorMessage: null,
  });

  // Try resuming existing server session if matched
  const saved = params.resumeSessionId
    ? { sessionId: params.resumeSessionId }
    : loadSavedUploadSessionMeta(workspaceId);

  if (
    saved &&
    (params.resumeSessionId ||
      (loadSavedUploadSessionMeta(workspaceId)?.fileName === file.name &&
        loadSavedUploadSessionMeta(workspaceId)?.fileSizeBytes === file.size &&
        loadSavedUploadSessionMeta(workspaceId)?.lastModified === file.lastModified))
  ) {
    try {
      const existing = await apiRequest<{ session: UploadSessionRecord }>(
        `/api/uploads/sessions/${encodeURIComponent(saved.sessionId)}`
      );
      if (
        existing.session &&
        existing.session.fileSizeBytes === file.size &&
        ['created', 'uploading', 'uploaded', 'failed'].includes(existing.session.status)
      ) {
        session = existing.session;
      }
    } catch {
      session = null;
    }
  }

  if (!session) {
    const contentHash = await computeClientSha256(file);
    const created = await apiRequest<{
      session: UploadSessionRecord | null;
      duplicateFound: boolean;
      duplicate: DuplicateMatchInfo | null;
    }>('/api/uploads/sessions', {
      method: 'POST',
      body: {
        projectId: params.projectId ?? null,
        title: params.title,
        fileName: file.name,
        mimeType: file.type || 'video/mp4',
        fileSizeBytes: file.size,
        contentHash,
        allowDuplicate: params.allowDuplicate,
        rightsConfirmed: Boolean(params.rightsConfirmed),
        discoveryConfig: params.discoveryConfig,
      },
    });

    if (created.duplicateFound && created.duplicate) {
      return { duplicateFound: true, duplicate: created.duplicate };
    }
    if (!created.session) {
      throw new Error('Could not initialize resumable upload session.');
    }
    session = created.session;
  }

  saveUploadSessionMeta(workspaceId, {
    sessionId: session.id,
    workspaceId: session.workspaceId,
    projectId: session.projectId,
    fileName: file.name,
    fileSizeBytes: file.size,
    lastModified: file.lastModified,
    updatedAt: new Date().toISOString(),
  });

  const uploadedSet = new Set<number>(session.uploadedChunks || []);
  const chunkSize = session.chunkSizeBytes;
  const totalChunks = session.totalChunks;

  const emitProgress = (s: UploadSessionRecord) => {
    const pct = Math.min(99, Math.round((s.bytesUploaded / Math.max(1, s.fileSizeBytes)) * 100));
    onState({
      stage: 'uploading',
      sessionId: s.id,
      fileName: file.name,
      fileSizeBytes: file.size,
      bytesUploaded: s.bytesUploaded,
      percent: pct,
      chunkProgressLabel: `Chunk ${s.uploadedChunks.length}/${totalChunks}`,
      errorMessage: null,
    });
  };

  emitProgress(session);

  for (let idx = 0; idx < totalChunks; idx++) {
    if (params.isPausedRef.current) {
      onState({
        stage: 'paused',
        sessionId: session.id,
        fileName: file.name,
        fileSizeBytes: file.size,
        bytesUploaded: session.bytesUploaded,
        percent: Math.min(99, Math.round((session.bytesUploaded / Math.max(1, file.size)) * 100)),
        chunkProgressLabel: `Paused at chunk ${session.uploadedChunks.length}/${totalChunks}`,
        errorMessage: null,
      });
      return { paused: true };
    }
    if (abortController.signal.aborted) {
      return { cancelled: true };
    }
    if (uploadedSet.has(idx)) continue;

    const start = idx * chunkSize;
    const end = Math.min(file.size, start + chunkSize);
    const blob = file.slice(start, end);

    try {
      session = await uploadSingleChunkWithRetry({
        sessionId: session.id,
        chunkIndex: idx,
        blob,
        signal: abortController.signal,
      });
      uploadedSet.add(idx);
      emitProgress(session);
    } catch (err: any) {
      if (params.isPausedRef.current) {
        onState({
          stage: 'paused',
          sessionId: session.id,
          fileName: file.name,
          fileSizeBytes: file.size,
          bytesUploaded: session.bytesUploaded,
          percent: Math.min(99, Math.round((session.bytesUploaded / Math.max(1, file.size)) * 100)),
          chunkProgressLabel: `Paused at chunk ${session.uploadedChunks.length}/${totalChunks}`,
          errorMessage: null,
        });
        return { paused: true };
      }
      if (err?.name === 'AbortError' || abortController.signal.aborted) {
        return { cancelled: true };
      }
      throw err;
    }
  }

  onState({
    stage: 'validating',
    sessionId: session.id,
    fileName: file.name,
    fileSizeBytes: file.size,
    bytesUploaded: file.size,
    percent: 100,
    chunkProgressLabel: 'Validating container, codecs & media signature...',
    errorMessage: null,
  });

  const completed = await apiRequest<{
    session: UploadSessionRecord;
    project: ProjectRecord;
    sourceVideo: SourceVideoRecord;
    transcriptionJobId: string | null;
    duplicateWarning: DuplicateMatchInfo | null;
  }>(`/api/uploads/sessions/${encodeURIComponent(session.id)}/complete`, {
    method: 'POST',
    body: {
      autoTranscribe: true,
      allowDuplicate: params.allowDuplicate,
      discoveryConfig: params.discoveryConfig,
    },
  });

  saveUploadSessionMeta(workspaceId, null);
  onState({
    stage: 'completed',
    sessionId: completed.session.id,
    fileName: file.name,
    fileSizeBytes: file.size,
    bytesUploaded: file.size,
    percent: 100,
    chunkProgressLabel: 'Queued for transcription',
    errorMessage: null,
  });

  return { completed };
}

export async function cancelResumableUploadSession(sessionId: string, workspaceId: string | null) {
  await apiRequest(`/api/uploads/sessions/${encodeURIComponent(sessionId)}/cancel`, { method: 'POST' });
  saveUploadSessionMeta(workspaceId, null);
}
