import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  ArrowRight,
  Bot,
  CalendarClock,
  Check,
  ChevronDown,
  ChevronUp,
  Clock,
  Download,
  Film,
  FolderPlus,
  Layers,
  Pause,
  Play,
  Plus,
  RefreshCw,
  Scissors,
  Sparkles,
  ThumbsDown,
  ThumbsUp,
  Trash2,
  Upload,
  Video,
  Wand2,
  XCircle,
  Youtube,
} from 'lucide-react';
import { apiRequest, getActiveWorkspaceHeader } from '../../lib/api.ts';
import {
  cancelResumableUploadSession,
  loadSavedUploadSessionMeta,
  runResumableVideoUpload,
  saveUploadSessionMeta,
  type DuplicateMatchInfo,
  type PersistedUploadMeta,
  type ResumableUploadState,
} from '../../lib/uploadManager.ts';
import type { AppRoute } from '../../pages/MarketingPage.tsx';
import type {
  AiDiscoveryConfig,
  ClipCandidateRecord,
  ClipRecord,
  CreatorDnaRecord,
  DeadLetterJobRecord,
  IntegrationCapability,
  ProjectRecord,
  QualityBreakdown,
  RenderJobRecord,
  SourceVideoRecord,
  TranscriptRecord,
  UploadSessionRecord,
} from '../../types/loop.ts';
import {
  GlassButton,
  GlassInput,
  GlassModal,
  GlassSurface,
  GlassTextarea,
  StatusLabel,
} from '../ui/Glass.tsx';

export interface ProjectDetailPayload {
  project: ProjectRecord;
  sourceVideos: SourceVideoRecord[];
  transcript: TranscriptRecord | null;
  candidates: ClipCandidateRecord[];
  clips: ClipRecord[];
  jobs: RenderJobRecord[];
}

export interface OverviewTelemetryPayload {
  usage: Record<string, number>;
  overviewStats: {
    sourceVideosProcessed: number;
    clipsGenerated: number;
    clipsPublished: number;
    scheduledClips: number;
    monthlyLimitMinutes: number;
    remainingMinutes: number;
    usedMinutes: number;
  };
  autopilot: {
    enabled: boolean;
    rules: {
      minRelevanceScore?: number;
      requireApproval?: boolean;
      targetPlatforms?: string[];
    };
  };
  aiRecommendations: Array<{
    title: string;
    detail: string;
    actionLabel: string;
    route: string;
  }>;
  auditLogs: Array<{
    id: string;
    action: string;
    resource_type: string;
    resource_id?: string;
    metadata?: string;
    created_at: string;
  }>;
  scheduledPosts: Array<{
    id: string;
    platform: string;
    scheduled_for: string;
    status: string;
    title?: string;
  }>;
  publishedPosts: Array<{
    id: string;
    platform: string;
    published_at: string;
    external_url?: string;
    title?: string;
  }>;
  socialAccounts: Array<{
    id: string;
    platform: string;
    account_handle: string;
    connection_status: string;
  }>;
}

function formatSeconds(sec: number | null | undefined): string {
  if (sec === null || sec === undefined || !Number.isFinite(sec)) return '00:00';
  const s = Math.max(0, Math.floor(sec));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const r = s % 60;
  if (h > 0) {
    return `${h}:${String(m).padStart(2, '0')}:${String(r).padStart(2, '0')}`;
  }
  return `${String(m).padStart(2, '0')}:${String(r).padStart(2, '0')}`;
}

function formatBytes(bytes: number): string {
  if (!bytes) return '0 MB';
  const mb = bytes / (1024 * 1024);
  return `${mb.toFixed(1)} MB`;
}

function formatDateShort(iso: string): string {
  try {
    return new Date(iso).toLocaleDateString(undefined, {
      month: 'short',
      day: 'numeric',
      year: 'numeric',
    });
  } catch {
    return iso.slice(0, 10);
  }
}

function formatAuditEventLabel(action: string): string {
  switch (action) {
    case 'upload.started':
      return 'Upload started';
    case 'transcription.completed':
      return 'Transcription completed';
    case 'clips.generated':
      return 'Clips generated';
    case 'rendering.completed':
      return 'Rendering completed';
    case 'post.scheduled':
      return 'Post scheduled';
    case 'post.published':
      return 'Post published';
    case 'processing.failed':
    case 'job.failed':
      return 'Processing failed';
    case 'project.created':
      return 'Project created';
    case 'autopilot.enabled':
      return 'Autopilot enabled';
    case 'autopilot.paused':
      return 'Autopilot paused';
    default:
      return action.replace(/[._]/g, ' ');
  }
}

const QUALITY_DIMENSION_LABELS: Array<{ key: keyof QualityBreakdown; label: string }> = [
  { key: 'openingStrength', label: 'Opening strength' },
  { key: 'curiosity', label: 'Curiosity' },
  { key: 'emotionalImpact', label: 'Emotional impact' },
  { key: 'clarity', label: 'Clarity' },
  { key: 'storyCompleteness', label: 'Story completeness' },
  { key: 'informationValue', label: 'Information value' },
  { key: 'standaloneContext', label: 'Standalone context' },
  { key: 'pacing', label: 'Pacing' },
];

export function OverviewAndIntelligenceView({
  creatorDna,
  projects,
  selectedProjectId,
  onSelectProject,
  projectDetail,
  jobs,
  telemetry,
  capabilities,
  loadingProjects,
  onOpenNewProjectModal,
  onRefreshAll,
  onSelectClipAndOpenStudio,
  onNavigate,
  onError,
  onNotice,
}: {
  creatorDna?: CreatorDnaRecord;
  projects: ProjectRecord[];
  selectedProjectId: string | null;
  onSelectProject: (id: string) => void;
  projectDetail: ProjectDetailPayload | null;
  jobs: RenderJobRecord[];
  telemetry: OverviewTelemetryPayload | null;
  capabilities: IntegrationCapability[];
  loadingProjects: boolean;
  onOpenNewProjectModal: () => void;
  onRefreshAll: () => Promise<void>;
  onSelectClipAndOpenStudio: (clipId: string) => void;
  onNavigate: (route: AppRoute) => void;
  onError: (msg: string | null) => void;
  onNotice: (msg: string | null) => void;
}) {
  const [dragOver, setDragOver] = useState(false);
  const [uploadState, setUploadState] = useState<ResumableUploadState | null>(null);
  const [savedResumeMeta, setSavedResumeMeta] = useState<PersistedUploadMeta | null>(null);
  const [duplicatePrompt, setDuplicatePrompt] = useState<{
    file: File;
    targetProjectId: string | null;
    duplicate: DuplicateMatchInfo;
  } | null>(null);

  const [youtubeOpen, setYoutubeOpen] = useState(false);
  const [youtubeUrl, setYoutubeUrl] = useState('');
  const [importingYoutube, setImportingYoutube] = useState(false);

  const [transcriptDraft, setTranscriptDraft] = useState('');
  const [analyzing, setAnalyzing] = useState(false);
  const [showDiscoveryControls, setShowDiscoveryControls] = useState(false);
  const [discoveryConfig, setDiscoveryConfig] = useState<AiDiscoveryConfig>({
    durationPreset: '30-45s',
    maxClips: 10,
    strictness: 'strict',
    contentCategory: '',
  });

  const [categoryFilter, setCategoryFilter] = useState<string>('All');
  const [candidateSort, setCandidateSort] = useState<'vitality' | 'relevance' | 'clarity' | 'engagement' | 'time'>('vitality');
  const [expandedBreakdownId, setExpandedBreakdownId] = useState<string | null>(null);
  const [showDismissed, setShowDismissed] = useState(false);
  const [improvingCandidateId, setImprovingCandidateId] = useState<string | null>(null);
  const [feedbackBusyId, setFeedbackBusyId] = useState<string | null>(null);
  const [deadLetterJobs, setDeadLetterJobs] = useState<DeadLetterJobRecord[]>([]);
  const [requeuingDlqId, setRequeuingDlqId] = useState<string | null>(null);
  const [rightsConfirmed, setRightsConfirmed] = useState(false);
  const [confirmDeleteProjectId, setConfirmDeleteProjectId] = useState<string | null>(null);
  const [deletingProjectId, setDeletingProjectId] = useState<string | null>(null);
  const [confirmDeleteSourceId, setConfirmDeleteSourceId] = useState<string | null>(null);
  const [deletingSourceId, setDeletingSourceId] = useState<string | null>(null);

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const resumeFileInputRef = useRef<HTMLInputElement | null>(null);
  const videoPlayerRef = useRef<HTMLVideoElement | null>(null);
  const inspectorRef = useRef<HTMLDivElement | null>(null);

  const activeFileRef = useRef<File | null>(null);
  const activeTargetProjectRef = useRef<string | null>(null);
  const abortControllerRef = useRef<AbortController | null>(null);
  const isPausedRef = useRef(false);

  // Check for incomplete resumable uploads persisted in localStorage across refresh/network loss
  useEffect(() => {
    const wsId = getActiveWorkspaceHeader();
    const meta = loadSavedUploadSessionMeta(wsId);
    if (!meta) {
      setSavedResumeMeta(null);
      return;
    }
    apiRequest<{ session: UploadSessionRecord }>(`/api/uploads/sessions/${encodeURIComponent(meta.sessionId)}`)
      .then((res) => {
        if (
          res.session &&
          ['created', 'uploading', 'uploaded', 'failed'].includes(res.session.status)
        ) {
          setSavedResumeMeta(meta);
        } else {
          saveUploadSessionMeta(wsId, null);
          setSavedResumeMeta(null);
        }
      })
      .catch(() => {
        setSavedResumeMeta(null);
      });
  }, [projects.length]);

  useEffect(() => {
    apiRequest<{ deadLetterJobs: DeadLetterJobRecord[] }>('/api/jobs/dead-letter')
      .then((res) => setDeadLetterJobs(res.deadLetterJobs || []))
      .catch(() => setDeadLetterJobs([]));
  }, [jobs.length, projects.length]);

  const startOrResumeChunkedUpload = async (
    file: File,
    options?: { projectId?: string | null; allowDuplicate?: boolean; resumeSessionId?: string | null }
  ) => {
    if (!rightsConfirmed && !options?.resumeSessionId) {
      onError('Confirm that you own or hold permission to edit and publish this video before uploading.');
      return;
    }
    const wsId = getActiveWorkspaceHeader();
    activeFileRef.current = file;
    activeTargetProjectRef.current = options?.projectId ?? null;
    isPausedRef.current = false;
    const controller = new AbortController();
    abortControllerRef.current = controller;

    onError(null);
    onNotice(null);

    try {
      const effectiveDiscoveryConfig: AiDiscoveryConfig = {
        ...discoveryConfig,
        language: creatorDna?.contentLanguage || 'English',
      };
      const result = await runResumableVideoUpload({
        file,
        workspaceId: wsId,
        projectId: options?.projectId ?? null,
        allowDuplicate: options?.allowDuplicate,
        rightsConfirmed: true,
        resumeSessionId: options?.resumeSessionId,
        discoveryConfig: effectiveDiscoveryConfig,
        abortController: controller,
        isPausedRef,
        onState: setUploadState,
      });

      if (result.duplicateFound && result.duplicate) {
        setUploadState(null);
        setDuplicatePrompt({
          file,
          targetProjectId: options?.projectId ?? null,
          duplicate: result.duplicate,
        });
        return;
      }

      if (result.paused || result.cancelled) {
        return;
      }

      if (result.completed) {
        setSavedResumeMeta(null);
        setUploadState(null);
        activeFileRef.current = null;
        onNotice(
          `Ingested "${file.name}" — validated ${result.completed.sourceVideo.videoCodec || 'video'} stream and queued transcription, Vitality scoring & 1080p Shorts rendering.`
        );
        await onRefreshAll();
        onSelectProject(result.completed.project.id);
      }
    } catch (err: any) {
      if (isPausedRef.current) return;
      const msg = err?.message || 'Video ingestion failed.';
      setUploadState((prev) =>
        prev ? { ...prev, stage: 'failed', errorMessage: msg } : null
      );
      onError(msg);
    }
  };

  const handlePauseUpload = () => {
    isPausedRef.current = true;
    abortControllerRef.current?.abort();
  };

  const handleResumeUpload = () => {
    if (activeFileRef.current) {
      void startOrResumeChunkedUpload(activeFileRef.current, {
        projectId: activeTargetProjectRef.current,
        resumeSessionId: uploadState?.sessionId || undefined,
      });
    } else if (savedResumeMeta) {
      resumeFileInputRef.current?.click();
    }
  };

  const handleCancelActiveUpload = async () => {
    const wsId = getActiveWorkspaceHeader();
    const sid = uploadState?.sessionId || savedResumeMeta?.sessionId;
    isPausedRef.current = false;
    abortControllerRef.current?.abort();
    if (sid) {
      await cancelResumableUploadSession(sid, wsId).catch(() => undefined);
    } else {
      saveUploadSessionMeta(wsId, null);
    }
    activeFileRef.current = null;
    setUploadState(null);
    setSavedResumeMeta(null);
  };

  const ingestUploading = Boolean(
    uploadState && ['hashing', 'uploading', 'validating'].includes(uploadState.stage)
  );

  const handleYoutubeImport = async (e: React.FormEvent) => {
    e.preventDefault();
    setImportingYoutube(true);
    onError(null);
    try {
      await apiRequest('/api/projects/import-youtube', {
        method: 'POST',
        body: { url: youtubeUrl },
      });
      setYoutubeOpen(false);
      setYoutubeUrl('');
      await onRefreshAll();
    } catch (err: any) {
      onError(err.message || 'YouTube import is not configured on this server.');
    } finally {
      setImportingYoutube(false);
    }
  };

  const handleAnalyzeManualTranscript = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedProjectId) return;
    setAnalyzing(true);
    onError(null);
    onNotice(null);
    try {
      await apiRequest(`/api/projects/${selectedProjectId}/analyze`, {
        method: 'POST',
        body: {
          transcriptText: transcriptDraft || projectDetail?.transcript?.fullText || '',
          language: creatorDna?.contentLanguage || 'English',
          discoveryConfig: {
            ...discoveryConfig,
            language: creatorDna?.contentLanguage || 'English',
          },
        },
      });
      onNotice('Queued AI Content Intelligence job calibrated to your Creator DNA.');
      await onRefreshAll();
    } catch (err: any) {
      onError(err.message || 'Unable to start AI analysis.');
    } finally {
      setAnalyzing(false);
    }
  };

  const handleAcceptCandidate = async (candidateId: string) => {
    onError(null);
    try {
      const res = await apiRequest<{ clip: ClipRecord }>(`/api/candidates/${candidateId}/accept`, {
        method: 'POST',
      });
      await onRefreshAll();
      onSelectClipAndOpenStudio(res.clip.id);
    } catch (err: any) {
      onError(err.message || 'Unable to promote candidate to Content Studio.');
    }
  };

  const handleDismissCandidate = async (candidateId: string) => {
    onError(null);
    try {
      await apiRequest(`/api/candidates/${candidateId}/dismiss`, { method: 'POST' });
      await onRefreshAll();
    } catch (err: any) {
      onError(err.message || 'Unable to dismiss candidate.');
    }
  };

  const handleRetryJob = async (jobId: string) => {
    onError(null);
    try {
      await apiRequest(`/api/jobs/${jobId}/retry`, { method: 'POST' });
      await onRefreshAll();
    } catch (err: any) {
      onError(err.message || 'Failed to retry job.');
    }
  };

  const handleCancelJob = async (jobId: string) => {
    onError(null);
    try {
      await apiRequest(`/api/jobs/${jobId}/cancel`, { method: 'POST' });
      await onRefreshAll();
    } catch (err: any) {
      onError(err.message || 'Failed to cancel job.');
    }
  };

  const handleCandidateFeedback = async (candidateId: string, feedback: 'useful' | 'not_useful') => {
    setFeedbackBusyId(candidateId);
    onError(null);
    try {
      await apiRequest(`/api/candidates/${candidateId}/feedback`, {
        method: 'POST',
        body: { feedback },
      });
      onNotice(
        feedback === 'useful'
          ? 'Marked clip helpful — Creator DNA will prioritize similar hooks and pacing.'
          : 'Feedback saved — future discovery will deprioritize this pattern.'
      );
      await onRefreshAll();
    } catch (err: any) {
      onError(err.message || 'Unable to save clip feedback.');
    } finally {
      setFeedbackBusyId(null);
    }
  };

  const handleImproveCandidate = async (candidateId: string) => {
    setImprovingCandidateId(candidateId);
    onError(null);
    try {
      const res = await apiRequest<{ appliedActions?: string[]; candidate: ClipCandidateRecord }>(
        `/api/candidates/${candidateId}/improve`,
        { method: 'POST' }
      );
      const summary = res.appliedActions?.length
        ? `Refined clip (${res.appliedActions.join('; ')}).`
        : 'Regenerated clip boundaries and re-evaluated Vitality Score.';
      onNotice(summary);
      setExpandedBreakdownId(candidateId);
      await onRefreshAll();
    } catch (err: any) {
      onError(err.message || 'Unable to improve clip from Vitality suggestions.');
    } finally {
      setImprovingCandidateId(null);
    }
  };

  const handleRequeueDlq = async (dlqId: string) => {
    setRequeuingDlqId(dlqId);
    onError(null);
    try {
      await apiRequest(`/api/jobs/dead-letter/${dlqId}/requeue`, { method: 'POST' });
      onNotice('Dead-letter job requeued for background processing.');
      const res = await apiRequest<{ deadLetterJobs: DeadLetterJobRecord[] }>('/api/jobs/dead-letter');
      setDeadLetterJobs(res.deadLetterJobs || []);
      await onRefreshAll();
    } catch (err: any) {
      onError(err.message || 'Unable to requeue dead-letter job.');
    } finally {
      setRequeuingDlqId(null);
    }
  };

  const handleDeleteProject = async (projectId: string) => {
    setDeletingProjectId(projectId);
    onError(null);
    try {
      await apiRequest(`/api/projects/${projectId}`, { method: 'DELETE' });
      setConfirmDeleteProjectId(null);
      onNotice('Project and associated source media deleted.');
      await onRefreshAll();
    } catch (err: any) {
      onError(err?.message || 'Unable to delete project.');
    } finally {
      setDeletingProjectId(null);
    }
  };

  const handleDeleteSourceVideo = async (sourceVideoId: string) => {
    setDeletingSourceId(sourceVideoId);
    onError(null);
    try {
      await apiRequest(`/api/source-videos/${sourceVideoId}`, { method: 'DELETE' });
      setConfirmDeleteSourceId(null);
      onNotice('Source video and derived stream removed from workspace.');
      await onRefreshAll();
    } catch (err: any) {
      onError(err?.message || 'Unable to delete source video.');
    } finally {
      setDeletingSourceId(null);
    }
  };

  const stats = telemetry?.overviewStats || {
    sourceVideosProcessed: 0,
    clipsGenerated: 0,
    clipsPublished: 0,
    scheduledClips: 0,
    monthlyLimitMinutes: 60,
    remainingMinutes: 60,
    usedMinutes: 0,
  };

  const activeJobs = useMemo(
    () => jobs.filter((j) => j.status === 'queued' || j.status === 'processing' || j.status === 'retrying'),
    [jobs]
  );

  const visibleJobs = useMemo(() => jobs.slice(0, 6), [jobs]);

  const candidateCategories = useMemo(() => {
    const set = new Set<string>(['All']);
    for (const c of projectDetail?.candidates || []) {
      if (c.contentCategory) set.add(c.contentCategory);
    }
    return Array.from(set);
  }, [projectDetail?.candidates]);

  const filteredCandidates = useMemo(() => {
    const raw = (projectDetail?.candidates || []).filter((c) => {
      if (!showDismissed && c.status === 'dismissed') return false;
      if (categoryFilter !== 'All' && c.contentCategory !== categoryFilter) return false;
      return true;
    });
    return [...raw].sort((a, b) => {
      if (candidateSort === 'vitality') return (b.vitalityScore ?? b.relevanceScore) - (a.vitalityScore ?? a.relevanceScore);
      if (candidateSort === 'clarity') return b.clarityScore - a.clarityScore;
      if (candidateSort === 'engagement') return b.engagementScore - a.engagementScore;
      if (candidateSort === 'time') return a.startSeconds - b.startSeconds;
      return b.relevanceScore - a.relevanceScore;
    });
  }, [projectDetail?.candidates, showDismissed, categoryFilter, candidateSort]);

  const googleOAuthConfigured = useMemo(
    () => Boolean(capabilities.find((c) => c.key === 'google_oauth')?.configured),
    [capabilities]
  );

  const recentPublishingItems = useMemo(() => {
    const scheduled = (telemetry?.scheduledPosts || []).map((s) => ({
      id: s.id,
      kind: 'Scheduled' as const,
      platform: s.platform,
      title: s.title || 'Scheduled clip',
      when: s.scheduled_for,
      status: s.status,
    }));
    const published = (telemetry?.publishedPosts || []).map((p) => ({
      id: p.id,
      kind: 'Published' as const,
      platform: p.platform,
      title: p.title || 'Published clip',
      when: p.published_at,
      status: 'completed',
    }));
    return [...published, ...scheduled].slice(0, 5);
  }, [telemetry?.scheduledPosts, telemetry?.publishedPosts]);

  return (
    <div className="space-y-6">
      {/* Welcome & Drag-and-Drop Primary Upload CTA */}
      <div className="grid xl:grid-cols-12 gap-5 items-stretch">
        <GlassSurface variant="elevated" className="xl:col-span-7 p-6 sm:p-7 flex flex-col justify-between gap-5">
          <div className="space-y-2">
            <p className="text-xs font-medium tracking-wide uppercase text-[#399FE2]">
              Creator Command Center
            </p>
            <h1 className="font-display text-2xl sm:text-3xl font-bold text-[#173C58] tracking-tight">
              Good morning. Let&apos;s keep your content moving.
            </h1>
            <p className="text-sm text-[#6F899D] max-w-2xl">
              Drop a long-form recording to extract speech, score standout moments against your{' '}
              {creatorDna?.brandName ? `${creatorDna.brandName} ` : ''}Creator DNA, and move straight into
              1080p Studio rendering.
            </p>
          </div>

          <div className="space-y-3">
            <label className="flex items-start gap-2.5 p-3 rounded-xl bg-[#F8FCFF] border border-[#399FE2]/18 text-xs text-[#173C58] cursor-pointer">
              <input
                type="checkbox"
                checked={rightsConfirmed}
                onChange={(e) => {
                  setRightsConfirmed(e.target.checked);
                  if (e.target.checked) onError(null);
                }}
                className="mt-0.5 accent-[#399FE2]"
              />
              <span>
                I confirm that I own or hold lawful permission to upload, edit, and publish this
                recording.
              </span>
            </label>

            <div className="flex flex-wrap items-center gap-3">
              <GlassButton
                onClick={() => {
                  if (!rightsConfirmed) {
                    onError('Confirm video ownership or publishing rights above before selecting a video.');
                    return;
                  }
                  fileInputRef.current?.click();
                }}
                loading={ingestUploading}
              >
                <Upload className="h-4 w-4" />
                Create clips from a video.
              </GlassButton>
              <GlassButton variant="secondary" onClick={onOpenNewProjectModal}>
                <FolderPlus className="h-4 w-4" />
                New empty project
              </GlassButton>
              <GlassButton variant="ghost" onClick={() => setYoutubeOpen(true)}>
                <Youtube className="h-4 w-4 text-[#399FE2]" />
                YouTube import
              </GlassButton>
            </div>
          </div>
        </GlassSurface>

        {/* Interactive Drag & Drop Zone with Resumable Chunked Upload */}
        <div
          onDragOver={(e) => {
            e.preventDefault();
            setDragOver(true);
          }}
          onDragLeave={() => setDragOver(false)}
          onDrop={(e) => {
            e.preventDefault();
            setDragOver(false);
            const file = e.dataTransfer.files?.[0];
            if (file) void startOrResumeChunkedUpload(file);
          }}
          onClick={() => {
            if (uploadState) return;
            if (!rightsConfirmed) {
              onError('Confirm video ownership or publishing rights before selecting a video.');
              return;
            }
            fileInputRef.current?.click();
          }}
          role="button"
          tabIndex={0}
          onKeyDown={(e) => {
            if ((e.key === 'Enter' || e.key === ' ') && !uploadState) {
              e.preventDefault();
              if (!rightsConfirmed) {
                onError('Confirm video ownership or publishing rights before selecting a video.');
                return;
              }
              fileInputRef.current?.click();
            }
          }}
          className={`xl:col-span-5 rounded-2xl p-6 flex flex-col items-center justify-center text-center gap-3 loop-transition border-2 border-dashed ${
            uploadState ? '' : 'cursor-pointer'
          } ${
            dragOver
              ? 'border-[#399FE2] bg-[#EDF8FF]/90 shadow-[0_18px_40px_-20px_rgba(57,159,226,0.45)]'
              : 'border-[#399FE2]/30 bg-white/75 backdrop-blur-xl hover:border-[#399FE2]/60 hover:bg-[#F8FCFF]'
          }`}
        >
          <input
            ref={fileInputRef}
            type="file"
            accept="video/mp4,video/quicktime,video/webm,video/x-m4v,video/x-matroska"
            className="sr-only"
            onChange={(e) => {
              const file = e.target.files?.[0];
              if (file) void startOrResumeChunkedUpload(file);
              e.target.value = '';
            }}
          />
          <input
            ref={resumeFileInputRef}
            type="file"
            accept="video/mp4,video/quicktime,video/webm,video/x-m4v,video/x-matroska"
            className="sr-only"
            onChange={(e) => {
              const file = e.target.files?.[0];
              if (file && savedResumeMeta) {
                void startOrResumeChunkedUpload(file, {
                  projectId: savedResumeMeta.projectId,
                  resumeSessionId: savedResumeMeta.sessionId,
                });
              }
              e.target.value = '';
            }}
          />

          <div className="w-12 h-12 rounded-2xl bg-[#EDF8FF] border border-[#399FE2]/25 flex items-center justify-center text-[#399FE2]">
            <Film className="h-5 w-5" />
          </div>

          {uploadState ? (
            <div className="w-full max-w-xs space-y-2.5" onClick={(e) => e.stopPropagation()}>
              <div className="space-y-0.5">
                <p className="text-sm font-semibold text-[#173C58] truncate">
                  {uploadState.stage === 'paused'
                    ? `Paused · ${uploadState.fileName}`
                    : uploadState.stage === 'failed'
                      ? `Upload paused on error · ${uploadState.fileName}`
                      : uploadState.stage === 'validating'
                        ? `Validating ${uploadState.fileName}...`
                        : `Uploading ${uploadState.fileName}...`}
                </p>
                <p className="text-[11px] text-[#6F899D]">{uploadState.chunkProgressLabel}</p>
              </div>
              <div className="h-2 w-full rounded-full bg-[#EDF8FF] overflow-hidden border border-[#399FE2]/20">
                <div
                  className={`h-full loop-transition ${uploadState.stage === 'failed' ? 'bg-red-500' : 'bg-[#399FE2]'}`}
                  style={{ width: `${uploadState.percent}%` }}
                />
              </div>
              <p className="font-mono-tabular text-xs text-[#6F899D]">
                {uploadState.percent}% · {formatBytes(uploadState.bytesUploaded)} / {formatBytes(uploadState.fileSizeBytes)}
              </p>
              {uploadState.errorMessage && (
                <p className="text-[11px] text-red-700 leading-snug">{uploadState.errorMessage}</p>
              )}
              <div className="flex items-center justify-center gap-2 pt-1">
                {uploadState.stage === 'uploading' && (
                  <GlassButton size="sm" variant="secondary" onClick={handlePauseUpload}>
                    <Pause className="h-3.5 w-3.5" /> Pause
                  </GlassButton>
                )}
                {(uploadState.stage === 'paused' || uploadState.stage === 'failed') && (
                  <GlassButton size="sm" onClick={handleResumeUpload}>
                    <RefreshCw className="h-3.5 w-3.5" /> {uploadState.stage === 'failed' ? 'Retry' : 'Resume'}
                  </GlassButton>
                )}
                {uploadState.stage !== 'validating' && (
                  <GlassButton size="sm" variant="ghost" onClick={() => void handleCancelActiveUpload()}>
                    Cancel
                  </GlassButton>
                )}
              </div>
            </div>
          ) : savedResumeMeta ? (
            <div className="space-y-2" onClick={(e) => e.stopPropagation()}>
              <p className="font-display text-sm font-semibold text-[#173C58]">
                Resume unfinished upload?
              </p>
              <p className="text-xs text-[#6F899D] truncate max-w-xs">
                {savedResumeMeta.fileName} ({formatBytes(savedResumeMeta.fileSizeBytes)})
              </p>
              <div className="flex items-center justify-center gap-2 pt-1">
                <GlassButton size="sm" onClick={() => resumeFileInputRef.current?.click()}>
                  <RefreshCw className="h-3.5 w-3.5" /> Select file to resume
                </GlassButton>
                <GlassButton size="sm" variant="ghost" onClick={() => void handleCancelActiveUpload()}>
                  Discard
                </GlassButton>
              </div>
            </div>
          ) : (
            <div className="space-y-1">
              <p className="font-display text-base font-semibold text-[#173C58]">
                Create clips from a video.
              </p>
              <p className="text-xs text-[#6F899D]">
                Resumable upload · MP4, MOV, M4V, WebM, MKV · auto-recovers on drop
              </p>
            </div>
          )}
        </div>
      </div>

      {/* 5 Core Workspace Metrics (Real DB Queries, Zero Fake Numbers) */}
      <div className="grid grid-cols-2 md:grid-cols-5 gap-4">
        <GlassSurface className="p-4 space-y-1">
          <p className="text-xs text-[#6F899D]">Source videos processed</p>
          <p className="font-display text-2xl font-bold text-[#173C58] tabular-nums">
            {stats.sourceVideosProcessed}
          </p>
        </GlassSurface>
        <GlassSurface className="p-4 space-y-1">
          <p className="text-xs text-[#6F899D]">Clips generated</p>
          <p className="font-display text-2xl font-bold text-[#173C58] tabular-nums">
            {stats.clipsGenerated}
          </p>
        </GlassSurface>
        <GlassSurface className="p-4 space-y-1">
          <p className="text-xs text-[#6F899D]">Clips published</p>
          <p className="font-display text-2xl font-bold text-[#173C58] tabular-nums">
            {stats.clipsPublished}
          </p>
        </GlassSurface>
        <GlassSurface className="p-4 space-y-1">
          <p className="text-xs text-[#6F899D]">Scheduled clips</p>
          <p className="font-display text-2xl font-bold text-[#173C58] tabular-nums">
            {stats.scheduledClips}
          </p>
        </GlassSurface>
        <GlassSurface className="p-4 space-y-1 col-span-2 md:col-span-1">
          <p className="text-xs text-[#6F899D]">Remaining monthly usage</p>
          <p className="font-display text-2xl font-bold text-[#399FE2] tabular-nums">
            {stats.remainingMinutes}m
          </p>
          <p className="text-[11px] text-[#6F899D] tabular-nums">
            {stats.usedMinutes}m / {stats.monthlyLimitMinutes}m used
          </p>
        </GlassSurface>
      </div>

      {/* Creator Decision Brief: 3 Essential Answers */}
      <div className="grid md:grid-cols-3 gap-4">
        <GlassSurface className="p-4 space-y-1.5">
          <p className="text-xs font-medium text-[#399FE2]">What is happening?</p>
          <p className="text-sm font-semibold text-[#173C58]">
            {activeJobs.length > 0
              ? `${activeJobs.length} background job${activeJobs.length > 1 ? 's' : ''} running (${activeJobs[0]?.stageLabel || activeJobs[0]?.status})`
              : stats.scheduledClips > 0
                ? `${stats.scheduledClips} post${stats.scheduledClips > 1 ? 's' : ''} queued on calendar`
                : 'Workspace idle and ready'}
          </p>
          <p className="text-xs text-[#6F899D]">
            {telemetry?.autopilot.enabled ? 'Autopilot active' : 'Manual approval mode'} ·{' '}
            {telemetry?.socialAccounts.filter((a) => a.connection_status === 'connected').length ?? 0} connected channels
          </p>
        </GlassSurface>

        <GlassSurface className="p-4 space-y-1.5">
          <p className="text-xs font-medium text-[#399FE2]">What should I do next?</p>
          <p className="text-sm font-semibold text-[#173C58]">
            {telemetry?.aiRecommendations?.[0]?.title ||
              (projects.length === 0
                ? 'Upload your first long-form recording'
                : 'Review scored candidates in Content Studio')}
          </p>
          <button
            type="button"
            onClick={() => {
              const firstRec = telemetry?.aiRecommendations?.[0];
              if (firstRec?.route) {
                onNavigate(firstRec.route as AppRoute);
              } else {
                onNavigate(projects.length === 0 ? '/app' : '/app/studio');
              }
            }}
            className="inline-flex items-center gap-1 text-xs font-medium text-[#399FE2] hover:underline cursor-pointer"
          >
            {telemetry?.aiRecommendations?.[0]?.actionLabel || 'Open next step'}
            <ArrowRight className="h-3 w-3" />
          </button>
        </GlassSurface>

        <GlassSurface className="p-4 space-y-1.5">
          <p className="text-xs font-medium text-[#399FE2]">How is my content performing?</p>
          <p className="text-sm font-semibold text-[#173C58]">
            {stats.clipsPublished > 0
              ? `${stats.clipsPublished} published · view platform attribution`
              : `${stats.clipsGenerated} studio clips prepared`}
          </p>
          <button
            type="button"
            onClick={() => onNavigate('/app/analytics')}
            className="inline-flex items-center gap-1 text-xs font-medium text-[#399FE2] hover:underline cursor-pointer"
          >
            Open Analytics &amp; Content Coach
            <ArrowRight className="h-3 w-3" />
          </button>
        </GlassSurface>
      </div>

      {/* Recent Projects Grid + Right Intelligence Rail */}
      <div className="grid lg:grid-cols-12 gap-6 items-start">
        {/* Left 7 Cols: Recent Projects & Active Project AI Intelligence Engine */}
        <div className="lg:col-span-8 space-y-6">
          {/* Recent Projects */}
          <GlassSurface className="p-6 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <h2 className="font-display text-lg font-semibold text-[#173C58]">Recent Projects</h2>
                <p className="text-xs text-[#6F899D]">
                  Select any project to inspect transcripts, scored candidates, and worker runs.
                </p>
              </div>
              <span className="font-mono-tabular text-xs text-[#6F899D]">{projects.length} total</span>
            </div>

            {loadingProjects ? (
              <p className="text-sm text-[#6F899D] py-4">Loading workspace projects...</p>
            ) : projects.length === 0 ? (
              <div className="rounded-2xl bg-[#F8FCFF] border border-[#399FE2]/15 p-8 text-center space-y-3">
                <div className="w-11 h-11 rounded-2xl bg-[#EDF8FF] border border-[#399FE2]/20 flex items-center justify-center text-[#399FE2] mx-auto">
                  <Video className="h-5 w-5" />
                </div>
                <h3 className="font-display text-base font-semibold text-[#173C58]">
                  No projects in this workspace yet
                </h3>
                <p className="text-sm text-[#6F899D] max-w-md mx-auto">
                  Upload a source video using the dropzone above or create a project to analyze an
                  existing recording transcript.
                </p>
                <div className="flex justify-center gap-2 pt-1">
                  <GlassButton size="sm" onClick={() => fileInputRef.current?.click()}>
                    <Upload className="h-3.5 w-3.5" /> Create clips from a video
                  </GlassButton>
                  <GlassButton size="sm" variant="secondary" onClick={onOpenNewProjectModal}>
                    <Plus className="h-3.5 w-3.5" /> New project
                  </GlassButton>
                </div>
              </div>
            ) : (
              <div className="grid sm:grid-cols-2 gap-3.5">
                {projects.map((p) => {
                  const isSelected = p.id === selectedProjectId;
                  return (
                    <div
                      key={p.id}
                      onClick={() => {
                        onSelectProject(p.id);
                        setTranscriptDraft('');
                        setTimeout(() => {
                          inspectorRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
                        }, 60);
                      }}
                      role="button"
                      tabIndex={0}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' || e.key === ' ') {
                          e.preventDefault();
                          onSelectProject(p.id);
                          setTranscriptDraft('');
                        }
                      }}
                      className={`group rounded-2xl p-3.5 border loop-transition cursor-pointer space-y-3 ${
                        isSelected
                          ? 'bg-[#EDF8FF]/85 border-[#399FE2] shadow-sm'
                          : 'bg-white/80 border-[#399FE2]/15 hover:border-[#399FE2]/40'
                      }`}
                    >
                      <div className="flex gap-3 items-start">
                        {/* Thumbnail with resilient CSS fallback */}
                        <div className="w-24 h-16 rounded-xl overflow-hidden bg-gradient-to-br from-[#173C58] to-[#399FE2] shrink-0 relative flex items-center justify-center text-white/90">
                          {p.thumbnailUrl ? (
                            <img
                              src={p.thumbnailUrl}
                              alt={`${p.title} thumbnail`}
                              referrerPolicy="no-referrer"
                              className="w-full h-full object-cover"
                            />
                          ) : (
                            <Film className="h-5 w-5 text-white/80" />
                          )}
                          {p.durationSeconds ? (
                            <span className="absolute bottom-1 right-1 px-1.5 py-0.5 rounded bg-[#173C58]/80 text-[10px] font-mono-tabular text-white">
                              {formatSeconds(p.durationSeconds)}
                            </span>
                          ) : null}
                        </div>

                        <div className="min-w-0 flex-1 space-y-1">
                          <div className="flex items-start justify-between gap-2">
                            <h3 className="font-display text-sm font-semibold text-[#173C58] truncate">
                              {p.title}
                            </h3>
                          </div>
                          <StatusLabel status={p.status} />
                          <p className="text-[11px] text-[#6F899D] tabular-nums">
                            {formatDateShort(p.createdAt)} · {p.clipCount || 0} studio clips ·{' '}
                            {p.candidateCount || 0} candidates
                          </p>
                        </div>
                      </div>

                      <div className="flex items-center justify-between pt-1 border-t border-[#399FE2]/10 text-xs">
                        <span className="text-[#399FE2] font-medium inline-flex items-center gap-1">
                          {isSelected ? 'Inspecting project' : 'Inspect AI intelligence'}
                          <ArrowRight className="h-3 w-3" />
                        </span>
                        <div className="flex items-center gap-2.5" onClick={(e) => e.stopPropagation()}>
                          {(p.clipCount || 0) > 0 && (
                            <button
                              type="button"
                              onClick={() => onNavigate('/app/studio')}
                              className="text-[#173C58] hover:text-[#399FE2] font-medium cursor-pointer"
                            >
                              Open Studio
                            </button>
                          )}
                          {confirmDeleteProjectId === p.id ? (
                            <span className="inline-flex items-center gap-1.5">
                              <button
                                type="button"
                                disabled={deletingProjectId === p.id}
                                onClick={() => void handleDeleteProject(p.id)}
                                className="text-red-700 font-semibold hover:underline cursor-pointer"
                              >
                                {deletingProjectId === p.id ? 'Deleting...' : 'Confirm'}
                              </button>
                              <button
                                type="button"
                                onClick={() => setConfirmDeleteProjectId(null)}
                                className="text-[#6F899D] hover:underline cursor-pointer"
                              >
                                Cancel
                              </button>
                            </span>
                          ) : (
                            <button
                              type="button"
                              aria-label={`Delete project ${p.title}`}
                              onClick={() => setConfirmDeleteProjectId(p.id)}
                              className="text-[#6F899D] hover:text-red-700 cursor-pointer"
                            >
                              <Trash2 className="h-3.5 w-3.5" />
                            </button>
                          )}
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </GlassSurface>

          {/* AI Content Intelligence Engine Inspector for Selected Project */}
          {projectDetail && (
            <div ref={inspectorRef} className="space-y-6">
              <GlassSurface variant="elevated" className="p-6 space-y-5">
                <div className="flex flex-wrap items-center justify-between gap-3 pb-4 border-b border-[#399FE2]/12">
                  <div>
                    <p className="text-xs font-medium text-[#399FE2]">AI Content Intelligence Inspector</p>
                    <h2 className="font-display text-xl font-bold text-[#173C58]">
                      {projectDetail.project.title}
                    </h2>
                  </div>
                  <div className="flex items-center gap-3">
                    <StatusLabel status={projectDetail.project.status} />
                    <label
                      onClick={(e) => {
                        if (!rightsConfirmed) {
                          e.preventDefault();
                          onError('Confirm video ownership or publishing rights in the upload box above first.');
                        }
                      }}
                      className="inline-flex items-center gap-2 px-3.5 py-2 rounded-xl bg-white/85 border border-[#399FE2]/25 text-xs font-medium text-[#173C58] hover:bg-[#EDF8FF] cursor-pointer"
                    >
                      <Upload className="h-3.5 w-3.5 text-[#399FE2]" />
                      {ingestUploading ? `Uploading ${uploadState?.percent || 0}%` : 'Attach source video'}
                      <input
                        type="file"
                        accept="video/mp4,video/quicktime,video/webm,video/x-m4v,video/x-matroska"
                        className="sr-only"
                        onChange={(e) => {
                          const file = e.target.files?.[0];
                          if (file && selectedProjectId) {
                            void startOrResumeChunkedUpload(file, { projectId: selectedProjectId });
                          }
                          e.target.value = '';
                        }}
                      />
                    </label>
                  </div>
                </div>

                {/* Live Real-Time Shorts Production Pipeline Strip */}
                {(() => {
                  const projectActiveJobs = jobs.filter(
                    (j) =>
                      j.projectId === projectDetail.project.id &&
                      (j.status === 'queued' || j.status === 'processing' || j.status === 'retrying')
                  );
                  if (
                    projectActiveJobs.length === 0 &&
                    projectDetail.project.status !== 'transcribing' &&
                    projectDetail.project.status !== 'analyzing' &&
                    projectDetail.project.status !== 'ingesting'
                  ) {
                    return null;
                  }
                  const primaryJob = projectActiveJobs[0];
                  const hasTranscript = Boolean(projectDetail.transcript);
                  const hasCandidates = projectDetail.candidates.length > 0;
                  const hasRendering = projectActiveJobs.some((j) => j.jobType === 'video_render');
                  const hasRendered = projectDetail.clips.some((c) => c.status === 'rendered');
                  const stages = [
                    { label: '1. Speech Transcript', done: hasTranscript, active: !hasTranscript },
                    {
                      label: '2. Vitality Scoring',
                      done: hasCandidates,
                      active: hasTranscript && !hasCandidates,
                    },
                    {
                      label: '3. Auto-Edit & Captions',
                      done: hasRendered || (hasCandidates && projectDetail.clips.length > 0),
                      active: hasRendering,
                    },
                    { label: '4. 1080p MP4 Ready', done: hasRendered, active: false },
                  ];
                  return (
                    <div className="p-4 rounded-2xl bg-[#EDF8FF]/80 border border-[#399FE2]/25 space-y-3">
                      <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                        <span className="font-semibold text-[#173C58]">
                          Live Auto-Shorts Pipeline · {primaryJob?.stageLabel || 'Processing media...'}
                        </span>
                        <span className="font-mono-tabular font-semibold text-[#399FE2]">
                          {primaryJob ? `${primaryJob.progress}%` : 'Active'}
                        </span>
                      </div>
                      <div className="h-1.5 w-full rounded-full bg-white overflow-hidden">
                        <div
                          className="h-full bg-[#399FE2] loop-transition"
                          style={{ width: `${primaryJob?.progress ?? 20}%` }}
                        />
                      </div>
                      <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-[11px]">
                        {stages.map((st) => (
                          <div
                            key={st.label}
                            className={`px-2.5 py-1.5 rounded-lg border ${
                              st.done
                                ? 'bg-white border-emerald-200 text-emerald-700 font-medium'
                                : st.active
                                  ? 'bg-white border-[#399FE2]/40 text-[#399FE2] font-semibold'
                                  : 'bg-white/60 border-[#399FE2]/10 text-[#6F899D]'
                            }`}
                          >
                            {st.label}
                          </div>
                        ))}
                      </div>
                    </div>
                  );
                })()}

                {/* Source Videos */}
                {projectDetail.sourceVideos.length > 0 && (
                  <div className="space-y-3">
                    {projectDetail.sourceVideos.map((vid) => (
                      <div
                        key={vid.id}
                        className="p-4 rounded-2xl bg-[#F8FCFF] border border-[#399FE2]/15 space-y-3"
                      >
                        <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                          <span className="font-semibold text-[#173C58]">{vid.fileName}</span>
                          <div className="flex items-center gap-3">
                            <span className="font-mono-tabular text-[#6F899D]">
                              {formatBytes(vid.fileSizeBytes)}
                              {vid.durationSeconds ? ` · ${formatSeconds(vid.durationSeconds)}` : ''}
                              {vid.width && vid.height ? ` · ${vid.width}×${vid.height}` : ''}
                              {vid.fps ? ` · ${vid.fps} fps` : ''}
                              {vid.videoCodec ? ` · ${vid.videoCodec.toUpperCase()}` : ''}
                            </span>
                            {confirmDeleteSourceId === vid.id ? (
                              <span className="inline-flex items-center gap-1.5">
                                <button
                                  type="button"
                                  disabled={deletingSourceId === vid.id}
                                  onClick={() => void handleDeleteSourceVideo(vid.id)}
                                  className="text-red-700 font-semibold hover:underline cursor-pointer"
                                >
                                  {deletingSourceId === vid.id ? 'Removing...' : 'Confirm delete'}
                                </button>
                                <button
                                  type="button"
                                  onClick={() => setConfirmDeleteSourceId(null)}
                                  className="text-[#6F899D] hover:underline cursor-pointer"
                                >
                                  Cancel
                                </button>
                              </span>
                            ) : (
                              <button
                                type="button"
                                aria-label={`Delete source video ${vid.fileName}`}
                                onClick={() => setConfirmDeleteSourceId(vid.id)}
                                className="inline-flex items-center gap-1 text-[#6F899D] hover:text-red-700 cursor-pointer"
                              >
                                <Trash2 className="h-3.5 w-3.5" /> Delete
                              </button>
                            )}
                          </div>
                        </div>
                        {vid.streamUrl && (
                          <video
                            ref={videoPlayerRef}
                            controls
                            preload="metadata"
                            poster={vid.thumbnailUrl || undefined}
                            src={vid.streamUrl}
                            className="w-full max-h-72 rounded-xl bg-[#173C58]/5"
                          />
                        )}
                      </div>
                    ))}
                  </div>
                )}

                {/* Timestamped Transcript & Manual/Re-Run Form */}
                <div className="space-y-4 pt-1">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <h3 className="font-display text-base font-semibold text-[#173C58]">
                      Timestamped Transcript &amp; Creator DNA Analysis
                    </h3>
                    {projectDetail.transcript && (
                      <span className="font-mono-tabular text-xs text-[#6F899D]">
                        {projectDetail.transcript.wordCount} words · Provider: {projectDetail.transcript.provider}
                      </span>
                    )}
                  </div>

                  {projectDetail.transcript && projectDetail.transcript.segments.length > 0 && (
                    <div className="max-h-56 overflow-y-auto rounded-2xl bg-[#F8FCFF] border border-[#399FE2]/15 divide-y divide-[#399FE2]/10">
                      {projectDetail.transcript.segments.map((seg) => (
                        <button
                          key={seg.id}
                          type="button"
                          onClick={() => {
                            if (videoPlayerRef.current) {
                              videoPlayerRef.current.currentTime = seg.startSeconds;
                              void videoPlayerRef.current.play().catch(() => undefined);
                            }
                          }}
                          className="w-full text-left px-4 py-2.5 hover:bg-[#EDF8FF]/70 flex items-start gap-3 cursor-pointer loop-transition"
                        >
                          <span className="font-mono-tabular text-xs font-medium text-[#399FE2] shrink-0 pt-0.5">
                            {formatSeconds(seg.startSeconds)}
                          </span>
                          <div className="min-w-0 flex-1">
                            <span className="text-[11px] font-semibold text-[#173C58] mr-2">
                              {seg.speaker}
                            </span>
                            <span className="text-xs text-[#6F899D] leading-relaxed">{seg.text}</span>
                          </div>
                        </button>
                      ))}
                    </div>
                  )}

                  <form onSubmit={handleAnalyzeManualTranscript} className="space-y-3">
                    <GlassTextarea
                      rows={4}
                      required
                      placeholder={
                        projectDetail.transcript?.fullText
                          ? 'Edit or paste an updated transcript to re-run Creator DNA moment discovery...'
                          : 'Or paste a transcript directly (minimum 30 characters) to run AI clip discovery without waiting for video transcription...'
                      }
                      value={transcriptDraft || projectDetail.transcript?.fullText || ''}
                      onChange={(e) => setTranscriptDraft(e.target.value)}
                    />

                    {/* Collapsible AI Discovery Calibration Controls */}
                    <div className="rounded-xl bg-[#F8FCFF] border border-[#399FE2]/15 px-3.5 py-2.5 space-y-3">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="text-xs text-[#6F899D]">
                          Calibrated to {creatorDna?.creativeStyle || 'Default'} style · DNA v
                          {creatorDna?.dnaVersion || 1} · {discoveryConfig.durationPreset || '30-45s'} ·{' '}
                          {discoveryConfig.strictness || 'strict'}
                        </span>
                        <button
                          type="button"
                          onClick={() => setShowDiscoveryControls((v) => !v)}
                          className="inline-flex items-center gap-1 text-xs font-medium text-[#399FE2] hover:underline cursor-pointer"
                        >
                          {showDiscoveryControls ? 'Hide clip rules' : 'Tune clip rules'}
                          {showDiscoveryControls ? (
                            <ChevronUp className="h-3.5 w-3.5" />
                          ) : (
                            <ChevronDown className="h-3.5 w-3.5" />
                          )}
                        </button>
                      </div>

                      {showDiscoveryControls && (
                        <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5 pt-2 border-t border-[#399FE2]/10">
                          <label className="block space-y-1">
                            <span className="text-[11px] font-medium text-[#173C58]">Target Duration</span>
                            <select
                              value={discoveryConfig.durationPreset || '30-45s'}
                              onChange={(e) =>
                                setDiscoveryConfig({
                                  ...discoveryConfig,
                                  durationPreset: e.target.value as AiDiscoveryConfig['durationPreset'],
                                })
                              }
                              className="w-full rounded-lg bg-white px-2.5 py-1.5 text-xs text-[#173C58] border border-[#399FE2]/20"
                            >
                              <option value="15-30s">15–30s Punchy</option>
                              <option value="30-45s">30–45s Balanced</option>
                              <option value="45-60s">45–60s Deep</option>
                              <option value="60-90s">60–90s Narrative</option>
                            </select>
                          </label>
                          <label className="block space-y-1">
                            <span className="text-[11px] font-medium text-[#173C58]">Max Clips</span>
                            <select
                              value={String(discoveryConfig.maxClips || 10)}
                              onChange={(e) =>
                                setDiscoveryConfig({
                                  ...discoveryConfig,
                                  maxClips: Number(e.target.value) || 10,
                                })
                              }
                              className="w-full rounded-lg bg-white px-2.5 py-1.5 text-xs text-[#173C58] border border-[#399FE2]/20"
                            >
                              <option value="5">Up to 5 clips</option>
                              <option value="10">Up to 10 clips</option>
                              <option value="15">Up to 15 clips</option>
                            </select>
                          </label>
                          <label className="block space-y-1">
                            <span className="text-[11px] font-medium text-[#173C58]">Strictness</span>
                            <select
                              value={discoveryConfig.strictness || 'strict'}
                              onChange={(e) =>
                                setDiscoveryConfig({
                                  ...discoveryConfig,
                                  strictness: e.target.value as 'strict' | 'exploratory',
                                })
                              }
                              className="w-full rounded-lg bg-white px-2.5 py-1.5 text-xs text-[#173C58] border border-[#399FE2]/20"
                            >
                              <option value="strict">Strict Standalone</option>
                              <option value="exploratory">Exploratory</option>
                            </select>
                          </label>
                          <label className="block space-y-1">
                            <span className="text-[11px] font-medium text-[#173C58]">Topic Focus</span>
                            <input
                              type="text"
                              placeholder="Optional topic..."
                              value={discoveryConfig.contentCategory || ''}
                              onChange={(e) =>
                                setDiscoveryConfig({
                                  ...discoveryConfig,
                                  contentCategory: e.target.value,
                                })
                              }
                              className="w-full rounded-lg bg-white px-2.5 py-1.5 text-xs text-[#173C58] border border-[#399FE2]/20"
                            />
                          </label>
                        </div>
                      )}
                    </div>

                    <div className="flex flex-wrap items-center justify-end gap-3">
                      <GlassButton type="submit" loading={analyzing}>
                        <Sparkles className="h-4 w-4" />
                        Discover &amp; Score Clips
                      </GlassButton>
                    </div>
                  </form>
                </div>
              </GlassSurface>

              {/* Auto-Generated Shorts Gallery (Edited, Synced Captions & Vitality Score) */}
              {projectDetail.clips.length > 0 && (
                <GlassSurface className="p-6 space-y-4">
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <div>
                      <h3 className="font-display text-lg font-semibold text-[#173C58]">
                        Generated Shorts (Edited &amp; Captioned)
                      </h3>
                      <p className="text-xs text-[#6F899D]">
                        Automatically reframed to 9:16 with synced captions, audio normalization, and Vitality Score.
                      </p>
                    </div>
                    <GlassButton size="sm" variant="secondary" onClick={() => onNavigate('/app/studio')}>
                      <Scissors className="h-3.5 w-3.5" /> Open Content Studio
                    </GlassButton>
                  </div>

                  <div className="grid sm:grid-cols-2 lg:grid-cols-3 gap-4">
                    {projectDetail.clips.map((clip) => {
                      const clipJob = jobs.find((j) => j.clipId === clip.id && j.jobType === 'video_render');
                      const isRendering = clip.status === 'rendering' || clipJob?.status === 'processing' || clipJob?.status === 'queued';
                      return (
                        <div
                          key={clip.id}
                          className="rounded-2xl bg-white/85 border border-[#399FE2]/18 p-4 flex flex-col justify-between gap-3"
                        >
                          <div className="space-y-3">
                            <div className="flex items-start justify-between gap-2">
                              <div className="min-w-0">
                                <h4 className="font-display text-sm font-semibold text-[#173C58] truncate">
                                  {clip.title}
                                </h4>
                                <p className="font-mono-tabular text-[11px] text-[#6F899D]">
                                  {clip.aspectRatio} · {Math.round(Math.max(1, clip.endSeconds - clip.startSeconds))}s ·{' '}
                                  {clip.studioConfig.captions.length} caption cues
                                </p>
                              </div>
                              <div className="text-right shrink-0">
                                <p className="text-[10px] uppercase tracking-wider text-[#6F899D]">Vitality</p>
                                <p className="font-mono-tabular text-sm font-bold text-[#399FE2]">
                                  {clip.vitalityScore || 0}
                                </p>
                              </div>
                            </div>

                            {clip.outputUrl && clip.status === 'rendered' ? (
                              <video
                                controls
                                preload="metadata"
                                src={clip.outputUrl}
                                className="w-full aspect-[9/16] max-h-64 rounded-xl bg-[#173C58] object-cover"
                              />
                            ) : (
                              <div className="w-full aspect-[9/16] max-h-64 rounded-xl bg-[#F8FCFF] border border-[#399FE2]/15 flex flex-col items-center justify-center p-4 text-center gap-2">
                                <Film className="h-5 w-5 text-[#399FE2]" />
                                <StatusLabel status={clipJob?.status || clip.status} />
                                {isRendering && (
                                  <div className="w-full max-w-[180px] space-y-1.5">
                                    <div className="h-1.5 w-full rounded-full bg-white overflow-hidden border border-[#399FE2]/15">
                                      <div
                                        className="h-full bg-[#399FE2] loop-transition"
                                        style={{ width: `${clipJob?.progress ?? 15}%` }}
                                      />
                                    </div>
                                    <p className="font-mono-tabular text-[11px] text-[#6F899D]">
                                      {clipJob?.stageLabel || 'Rendering'} · {clipJob?.progress ?? 15}%
                                    </p>
                                  </div>
                                )}
                                {clipJob?.errorMessage && (
                                  <p className="text-[11px] text-red-700">{clipJob.errorMessage}</p>
                                )}
                              </div>
                            )}
                          </div>

                          <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-[#399FE2]/10">
                            <button
                              type="button"
                              onClick={() => onSelectClipAndOpenStudio(clip.id)}
                              className="text-xs font-medium text-[#399FE2] hover:underline cursor-pointer"
                            >
                              Edit captions &amp; trim
                            </button>
                            <div className="flex items-center gap-2.5">
                              {clip.outputUrl && (
                                <a
                                  href={`${clip.outputUrl}?download=1`}
                                  download={`${clip.title}.mp4`}
                                  className="inline-flex items-center gap-1 text-xs font-medium text-[#173C58] hover:text-[#399FE2]"
                                >
                                  <Download className="h-3.5 w-3.5" /> MP4
                                </a>
                              )}
                              <button
                                type="button"
                                onClick={() => onNavigate('/app/calendar')}
                                className="text-xs font-medium text-[#173C58] hover:text-[#399FE2] cursor-pointer"
                              >
                                Schedule
                              </button>
                            </div>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </GlassSurface>
              )}

              {/* Candidate Gallery (5–15 Candidates + 8-Dimension Scoring) */}
              <GlassSurface className="p-6 space-y-5">
                <div className="flex flex-wrap items-start justify-between gap-4">
                  <div>
                    <h3 className="font-display text-lg font-semibold text-[#173C58]">
                      AI Candidate Gallery
                    </h3>
                    <p className="text-xs text-[#6F899D] mt-0.5">
                      Vitality Score blends hook strength, emotional punch, pacing, and standalone replay appeal.
                    </p>
                  </div>

                  <div className="flex flex-wrap items-center gap-2">
                    <select
                      value={categoryFilter}
                      onChange={(e) => setCategoryFilter(e.target.value)}
                      aria-label="Filter candidates by category"
                      className="rounded-xl bg-white/85 px-3 py-1.5 text-xs text-[#173C58] border border-[#399FE2]/20"
                    >
                      {candidateCategories.map((cat) => (
                        <option key={cat} value={cat}>
                          {cat}
                        </option>
                      ))}
                    </select>
                    <select
                      value={candidateSort}
                      onChange={(e) => setCandidateSort(e.target.value as any)}
                      aria-label="Sort candidates"
                      className="rounded-xl bg-white/85 px-3 py-1.5 text-xs text-[#173C58] border border-[#399FE2]/20"
                    >
                      <option value="vitality">Sort: Vitality Score</option>
                      <option value="relevance">Sort: Overall Score</option>
                      <option value="clarity">Sort: Clarity</option>
                      <option value="engagement">Sort: Engagement Potential</option>
                      <option value="time">Sort: Timeline Order</option>
                    </select>
                    <button
                      type="button"
                      onClick={() => setShowDismissed((v) => !v)}
                      className="text-xs text-[#6F899D] hover:text-[#173C58] px-2 py-1 cursor-pointer"
                    >
                      {showDismissed ? 'Hide dismissed' : 'Show dismissed'}
                    </button>
                  </div>
                </div>

                {filteredCandidates.length === 0 ? (
                  <div className="rounded-2xl bg-[#F8FCFF] border border-[#399FE2]/15 p-6 text-center space-y-2">
                    <p className="font-display text-sm font-semibold text-[#173C58]">
                      No candidate clips displayed yet
                    </p>
                    <p className="text-xs text-[#6F899D] max-w-md mx-auto">
                      Upload a video or submit a transcript above. LOOP selects up to 15 high-clarity
                      moments only when the source recording supports them.
                    </p>
                  </div>
                ) : (
                  <div className="space-y-3.5">
                    {filteredCandidates.map((cand) => {
                      const breakdownOpen = expandedBreakdownId === cand.id;
                      const clipLen = Math.max(1, cand.endSeconds - cand.startSeconds);
                      return (
                        <div
                          key={cand.id}
                          className="p-4 sm:p-5 rounded-2xl bg-white/85 border border-[#399FE2]/18 space-y-3"
                        >
                          <div className="flex flex-wrap items-start justify-between gap-3">
                            <div className="space-y-1 min-w-0 flex-1">
                              <div className="flex flex-wrap items-center gap-2 text-xs text-[#6F899D]">
                                <span className="font-medium text-[#399FE2]">{cand.contentCategory}</span>
                                <span aria-hidden="true">·</span>
                                <span className="font-mono-tabular">
                                  {formatSeconds(cand.startSeconds)} – {formatSeconds(cand.endSeconds)} (
                                  {Math.round(clipLen)}s)
                                </span>
                                {cand.speakerInfo && (
                                  <>
                                    <span aria-hidden="true">·</span>
                                    <span>{cand.speakerInfo}</span>
                                  </>
                                )}
                                {cand.replayPotential !== null && cand.replayPotential !== undefined && (
                                  <>
                                    <span aria-hidden="true">·</span>
                                    <span className="font-mono-tabular">Replay {cand.replayPotential}</span>
                                  </>
                                )}
                                {cand.silenceRatio !== null && cand.silenceRatio !== undefined && (
                                  <>
                                    <span aria-hidden="true">·</span>
                                    <span className="font-mono-tabular">
                                      Silence {Math.round(cand.silenceRatio * 100)}%
                                    </span>
                                  </>
                                )}
                              </div>
                              <h4 className="font-display text-base font-semibold text-[#173C58]">
                                {cand.title}
                              </h4>
                              <p className="text-xs font-medium text-[#399FE2]">
                                Hook: &ldquo;{cand.hookLine}&rdquo;
                              </p>
                            </div>

                            <div className="flex items-center gap-4 text-right shrink-0">
                              <div>
                                <p className="text-[11px] text-[#399FE2] font-medium">Vitality</p>
                                <p className="font-mono-tabular text-base font-bold text-[#399FE2]">
                                  {cand.vitalityScore ?? cand.relevanceScore}
                                </p>
                              </div>
                              <div>
                                <p className="text-[11px] text-[#6F899D]">Overall</p>
                                <p className="font-mono-tabular text-sm font-bold text-[#173C58]">
                                  {cand.relevanceScore}
                                </p>
                              </div>
                              <div>
                                <p className="text-[11px] text-[#6F899D]">Clarity</p>
                                <p className="font-mono-tabular text-sm font-semibold text-[#173C58]">
                                  {cand.clarityScore}
                                </p>
                              </div>
                              <div>
                                <p className="text-[11px] text-[#6F899D]">Engagement</p>
                                <p className="font-mono-tabular text-sm font-semibold text-[#173C58]">
                                  {cand.engagementScore}
                                </p>
                              </div>
                            </div>
                          </div>

                          {cand.transcriptExcerpt && (
                            <p className="text-xs text-[#173C58]/85 bg-[#F8FCFF] border border-[#399FE2]/12 rounded-xl p-3 leading-relaxed">
                              &ldquo;{cand.transcriptExcerpt}&rdquo;
                            </p>
                          )}

                          <p className="text-xs text-[#6F899D] leading-relaxed">{cand.rationale}</p>

                          {breakdownOpen && (
                            <div className="space-y-4 pt-3 border-t border-[#399FE2]/12">
                              {cand.vitalityEvaluation ? (
                                <>
                                  <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-[#6F899D]">
                                    <div className="flex flex-wrap items-center gap-3">
                                      <span className="font-mono-tabular font-semibold text-[#173C58]">
                                        {cand.vitalityEvaluation.scoringVersion}
                                      </span>
                                      <span>
                                        Modality:{' '}
                                        <strong className="text-[#173C58]">
                                          {cand.vitalityEvaluation.analysisModality === 'multimodal'
                                            ? 'Multimodal (Transcript + Audio/Visual)'
                                            : 'Transcript only'}
                                        </strong>
                                      </span>
                                      <span>
                                        Confidence:{' '}
                                        <strong className="text-[#173C58] capitalize">
                                          {cand.vitalityEvaluation.confidenceLevel}
                                        </strong>
                                      </span>
                                    </div>
                                    <GlassButton
                                      size="sm"
                                      variant="secondary"
                                      loading={improvingCandidateId === cand.id}
                                      onClick={() => handleImproveCandidate(cand.id)}
                                    >
                                      <Wand2 className="h-3.5 w-3.5" /> Improve from Suggestions
                                    </GlassButton>
                                  </div>

                                  <div className="grid sm:grid-cols-2 gap-2.5">
                                    {cand.vitalityEvaluation.metrics.map((m) => (
                                      <div
                                        key={m.key}
                                        className="p-3 rounded-xl bg-[#F8FCFF] border border-[#399FE2]/12 space-y-1.5"
                                      >
                                        <div className="flex items-center justify-between gap-2 text-xs">
                                          <span className="font-medium text-[#173C58]">{m.label}</span>
                                          <span className="font-mono-tabular text-[#6F899D]">
                                            <strong className="text-[#173C58]">{m.score}</strong>/100 ·{' '}
                                            {Math.round(m.weight * 100)}% wt
                                          </span>
                                        </div>
                                        <div className="h-1.5 w-full rounded-sm bg-white border border-[#399FE2]/12 overflow-hidden">
                                          <div
                                            className="h-full bg-[#399FE2] loop-transition"
                                            style={{ width: `${Math.min(100, Math.max(0, m.score))}%` }}
                                          />
                                        </div>
                                        <p className="text-[11px] text-[#6F899D] leading-snug">
                                          {m.explanation}
                                        </p>
                                      </div>
                                    ))}
                                  </div>

                                  <div className="grid sm:grid-cols-3 gap-3 text-xs">
                                    <div className="p-3 rounded-xl bg-[#F8FCFF] border border-[#399FE2]/12 space-y-1">
                                      <p className="font-semibold text-[#173C58]">Strengths</p>
                                      <ul className="space-y-1 text-[11px] text-[#6F899D]">
                                        {cand.vitalityEvaluation.strengths.map((s, i) => (
                                          <li key={i}>· {s}</li>
                                        ))}
                                      </ul>
                                    </div>
                                    <div className="p-3 rounded-xl bg-[#F8FCFF] border border-[#399FE2]/12 space-y-1">
                                      <p className="font-semibold text-[#173C58]">Weaknesses</p>
                                      <ul className="space-y-1 text-[11px] text-[#6F899D]">
                                        {cand.vitalityEvaluation.weaknesses.length > 0 ? (
                                          cand.vitalityEvaluation.weaknesses.map((w, i) => (
                                            <li key={i}>· {w}</li>
                                          ))
                                        ) : (
                                          <li>· No major structural gaps detected.</li>
                                        )}
                                      </ul>
                                    </div>
                                    <div className="p-3 rounded-xl bg-[#F8FCFF] border border-[#399FE2]/12 space-y-1">
                                      <p className="font-semibold text-[#173C58]">Suggested Improvements</p>
                                      <ul className="space-y-1 text-[11px] text-[#6F899D]">
                                        {cand.vitalityEvaluation.improvements.map((imp, i) => (
                                          <li key={i}>· {imp}</li>
                                        ))}
                                      </ul>
                                    </div>
                                  </div>

                                  <p className="text-[11px] text-[#6F899D] bg-white/70 border border-[#399FE2]/12 rounded-xl px-3 py-2 leading-relaxed">
                                    {cand.vitalityEvaluation.disclaimer}
                                  </p>
                                </>
                              ) : (
                                <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
                                  {QUALITY_DIMENSION_LABELS.map((dim) => (
                                    <div
                                      key={dim.key}
                                      className="p-2.5 rounded-xl bg-[#F8FCFF] border border-[#399FE2]/12"
                                    >
                                      <p className="text-[11px] text-[#6F899D]">{dim.label}</p>
                                      <p className="font-mono-tabular text-sm font-semibold text-[#173C58]">
                                        {cand.qualityBreakdown?.[dim.key] ?? cand.relevanceScore}/100
                                      </p>
                                    </div>
                                  ))}
                                </div>
                              )}
                            </div>
                          )}

                          <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
                            <div className="flex flex-wrap items-center gap-3 text-xs text-[#6F899D]">
                              <span>{cand.targetPlatforms.join(' · ')}</span>
                              <button
                                type="button"
                                onClick={() =>
                                  setExpandedBreakdownId(breakdownOpen ? null : cand.id)
                                }
                                className="inline-flex items-center gap-1 text-[#399FE2] font-medium hover:underline cursor-pointer"
                              >
                                {breakdownOpen ? (
                                  <>
                                    Hide Vitality breakdown <ChevronUp className="h-3.5 w-3.5" />
                                  </>
                                ) : (
                                  <>
                                    Explainable Vitality ({cand.vitalityEvaluation?.metrics.length ?? 8} metrics){' '}
                                    <ChevronDown className="h-3.5 w-3.5" />
                                  </>
                                )}
                              </button>
                              <div className="inline-flex items-center gap-1.5">
                                <button
                                  type="button"
                                  disabled={feedbackBusyId === cand.id}
                                  onClick={() => handleCandidateFeedback(cand.id, 'useful')}
                                  className={`inline-flex items-center gap-1 px-2 py-1 rounded-lg border text-[11px] cursor-pointer loop-transition ${
                                    cand.creatorFeedback === 'useful'
                                      ? 'bg-[#EDF8FF] border-[#399FE2] text-[#173C58] font-medium'
                                      : 'bg-white border-[#399FE2]/15 text-[#6F899D] hover:text-[#173C58]'
                                  }`}
                                >
                                  <ThumbsUp className="h-3 w-3" /> Useful
                                </button>
                                <button
                                  type="button"
                                  disabled={feedbackBusyId === cand.id}
                                  onClick={() => handleCandidateFeedback(cand.id, 'not_useful')}
                                  className={`inline-flex items-center gap-1 px-2 py-1 rounded-lg border text-[11px] cursor-pointer loop-transition ${
                                    cand.creatorFeedback === 'not_useful'
                                      ? 'bg-red-50 border-red-300 text-red-700 font-medium'
                                      : 'bg-white border-[#399FE2]/15 text-[#6F899D] hover:text-[#173C58]'
                                  }`}
                                >
                                  <ThumbsDown className="h-3 w-3" /> Not Useful
                                </button>
                              </div>
                            </div>

                            <div className="flex items-center gap-2">
                              {projectDetail.sourceVideos[0]?.streamUrl && (
                                <GlassButton
                                  size="sm"
                                  variant="ghost"
                                  onClick={() => {
                                    if (videoPlayerRef.current) {
                                      videoPlayerRef.current.currentTime = cand.startSeconds;
                                      void videoPlayerRef.current.play().catch(() => undefined);
                                    }
                                  }}
                                >
                                  <Play className="h-3.5 w-3.5" /> Preview
                                </GlassButton>
                              )}

                              {cand.status !== 'dismissed' && (
                                <GlassButton
                                  size="sm"
                                  variant="ghost"
                                  onClick={() => handleDismissCandidate(cand.id)}
                                  title="Dismiss candidate"
                                >
                                  <Trash2 className="h-3.5 w-3.5 text-[#6F899D]" />
                                </GlassButton>
                              )}

                              {cand.status === 'accepted' ? (
                                <GlassButton
                                  size="sm"
                                  variant="secondary"
                                  onClick={() => onNavigate('/app/studio')}
                                >
                                  <Check className="h-3.5 w-3.5 text-emerald-600" /> In Studio
                                </GlassButton>
                              ) : (
                                <GlassButton size="sm" onClick={() => handleAcceptCandidate(cand.id)}>
                                  <Scissors className="h-3.5 w-3.5" /> Open in Studio
                                </GlassButton>
                              )}
                            </div>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </GlassSurface>
            </div>
          )}
        </div>

        {/* Right 4 Cols: Current Processing Jobs, AI Recommendations, Autopilot Status, Publishing Activity & System Log */}
        <div className="lg:col-span-4 space-y-5">
          {/* Current Processing Jobs */}
          <GlassSurface className="p-5 space-y-3.5">
            <div className="flex items-center justify-between">
              <h3 className="font-display text-sm font-semibold text-[#173C58]">
                Current Processing Jobs
              </h3>
              <span className="font-mono-tabular text-xs text-[#6F899D]">
                {activeJobs.length} active
              </span>
            </div>

            {visibleJobs.length === 0 ? (
              <p className="text-xs text-[#6F899D]">
                No background transcription, AI analysis, or render jobs have run yet.
              </p>
            ) : (
              <div className="space-y-2.5">
                {visibleJobs.map((job) => (
                  <div
                    key={job.id}
                    className="p-3 rounded-xl bg-[#F8FCFF] border border-[#399FE2]/12 space-y-2"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-xs font-semibold text-[#173C58] capitalize">
                        {job.jobType.replace(/_/g, ' ')}
                      </span>
                      <StatusLabel status={job.status} />
                    </div>
                    <p className="font-mono-tabular text-[11px] text-[#6F899D]">
                      {job.stageLabel || job.status} · {job.progress}% · Attempt {job.attempts}/{job.maxAttempts}
                      {job.priority !== undefined ? ` · P${job.priority}` : ''}
                      {job.processingMs ? ` · ${(job.processingMs / 1000).toFixed(1)}s` : ''}
                    </p>
                    {(job.status === 'queued' || job.status === 'processing' || job.status === 'retrying') && (
                      <div className="h-1.5 w-full rounded-sm bg-white overflow-hidden">
                        <div
                          className="h-full bg-[#399FE2] loop-transition"
                          style={{ width: `${job.progress}%` }}
                        />
                      </div>
                    )}
                    {job.errorMessage && (
                      <p className="text-[11px] text-red-700 leading-snug">{job.errorMessage}</p>
                    )}
                    {(job.status === 'queued' || job.status === 'processing' || job.status === 'failed') && (
                      <div className="flex items-center gap-2 pt-0.5">
                        {(job.status === 'queued' || job.status === 'processing') && (
                          <button
                            type="button"
                            onClick={() => handleCancelJob(job.id)}
                            className="inline-flex items-center gap-1 text-[11px] text-[#6F899D] hover:text-red-700 cursor-pointer"
                          >
                            <XCircle className="h-3 w-3" /> Cancel
                          </button>
                        )}
                        {job.status === 'failed' && (
                          <button
                            type="button"
                            onClick={() => handleRetryJob(job.id)}
                            className="inline-flex items-center gap-1 text-[11px] text-[#399FE2] font-medium hover:underline cursor-pointer"
                          >
                            <RefreshCw className="h-3 w-3" /> Retry job
                          </button>
                        )}
                      </div>
                    )}
                  </div>
                ))}
              </div>
            )}

            {deadLetterJobs.length > 0 && (
              <div className="pt-3 border-t border-[#399FE2]/12 space-y-2.5">
                <div className="flex items-center justify-between text-xs">
                  <span className="inline-flex items-center gap-1.5 font-semibold text-amber-800">
                    <AlertTriangle className="h-3.5 w-3.5" /> Dead-Letter Queue
                  </span>
                  <span className="font-mono-tabular text-[#6F899D]">{deadLetterJobs.length}</span>
                </div>
                {deadLetterJobs.slice(0, 4).map((dlq) => (
                  <div
                    key={dlq.id}
                    className="p-3 rounded-xl bg-amber-50/75 border border-amber-200 space-y-1.5"
                  >
                    <div className="flex items-center justify-between gap-2 text-xs">
                      <span className="font-semibold text-[#173C58] capitalize">
                        {dlq.jobType.replace(/_/g, ' ')}
                      </span>
                      <span className="font-mono-tabular text-[11px] text-[#6F899D]">
                        {dlq.attempts} attempts
                      </span>
                    </div>
                    <p className="text-[11px] text-amber-900 leading-snug">{dlq.errorMessage}</p>
                    <GlassButton
                      size="sm"
                      variant="secondary"
                      loading={requeuingDlqId === dlq.id}
                      onClick={() => handleRequeueDlq(dlq.id)}
                    >
                      <RefreshCw className="h-3 w-3" /> Requeue
                    </GlassButton>
                  </div>
                ))}
              </div>
            )}
          </GlassSurface>

          {/* AI Recommendations */}
          <GlassSurface className="p-5 space-y-3">
            <div className="flex items-center gap-2">
              <Sparkles className="h-4 w-4 text-[#399FE2]" />
              <h3 className="font-display text-sm font-semibold text-[#173C58]">AI Recommendations</h3>
            </div>
            <div className="space-y-2.5">
              {(telemetry?.aiRecommendations || []).map((rec, idx) => (
                <div
                  key={`${rec.title}-${idx}`}
                  className="p-3.5 rounded-xl bg-[#F8FCFF] border border-[#399FE2]/15 space-y-2"
                >
                  <p className="text-xs font-semibold text-[#173C58]">{rec.title}</p>
                  <p className="text-xs text-[#6F899D] leading-relaxed">{rec.detail}</p>
                  <button
                    type="button"
                    onClick={() => {
                      if (rec.route === '/app' && projects.length === 0) {
                        fileInputRef.current?.click();
                      } else {
                        onNavigate(rec.route as AppRoute);
                      }
                    }}
                    className="inline-flex items-center gap-1 text-xs font-medium text-[#399FE2] hover:underline cursor-pointer"
                  >
                    {rec.actionLabel} <ArrowRight className="h-3 w-3" />
                  </button>
                </div>
              ))}
            </div>
          </GlassSurface>

          {/* Autopilot Status */}
          <GlassSurface className="p-5 space-y-3">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <Bot className="h-4 w-4 text-[#399FE2]" />
                <h3 className="font-display text-sm font-semibold text-[#173C58]">Autopilot Status</h3>
              </div>
              <StatusLabel
                status={telemetry?.autopilot.enabled ? 'active' : 'paused'}
                label={telemetry?.autopilot.enabled ? 'Active' : 'Paused'}
              />
            </div>
            <p className="text-xs text-[#6F899D] leading-relaxed">
              {telemetry?.autopilot.enabled
                ? `Auto-queuing clips scoring ${telemetry.autopilot.rules.minRelevanceScore || 80}+ (${
                    telemetry.autopilot.rules.requireApproval ? 'approval gated' : 'auto-schedule'
                  }).`
                : 'Autopilot is paused until you connect an authorized social account and activate publishing rules.'}
            </p>
            <GlassButton size="sm" variant="secondary" className="w-full" onClick={() => onNavigate('/app/autopilot')}>
              Configure Autopilot
            </GlassButton>
          </GlassSurface>

          {/* Recent Publishing Activity */}
          <GlassSurface className="p-5 space-y-3">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <CalendarClock className="h-4 w-4 text-[#399FE2]" />
                <h3 className="font-display text-sm font-semibold text-[#173C58]">
                  Recent Publishing Activity
                </h3>
              </div>
              <button
                type="button"
                onClick={() => onNavigate('/app/calendar')}
                className="text-xs text-[#399FE2] hover:underline cursor-pointer"
              >
                Calendar
              </button>
            </div>
            {recentPublishingItems.length === 0 ? (
              <p className="text-xs text-[#6F899D] leading-relaxed">
                No posts scheduled or published yet. Connect an official social account to schedule rendered clips.
              </p>
            ) : (
              <div className="space-y-2">
                {recentPublishingItems.map((item) => (
                  <div
                    key={item.id}
                    className="p-2.5 rounded-xl bg-[#F8FCFF] border border-[#399FE2]/12 flex items-center justify-between gap-2 text-xs"
                  >
                    <div className="min-w-0">
                      <p className="font-medium text-[#173C58] truncate">{item.title}</p>
                      <p className="text-[11px] text-[#6F899D]">
                        {item.kind} · {item.platform} · {formatDateShort(item.when)}
                      </p>
                    </div>
                    <StatusLabel status={item.status} />
                  </div>
                ))}
              </div>
            )}
          </GlassSurface>

          {/* Real System Event Activity Log */}
          <GlassSurface className="p-5 space-y-3">
            <div className="flex items-center gap-2">
              <Activity className="h-4 w-4 text-[#399FE2]" />
              <h3 className="font-display text-sm font-semibold text-[#173C58]">System Activity</h3>
            </div>
            {(telemetry?.auditLogs || []).length === 0 ? (
              <p className="text-xs text-[#6F899D]">System events will stream here as jobs run.</p>
            ) : (
              <div className="space-y-2 max-h-60 overflow-y-auto pr-1">
                {(telemetry?.auditLogs || []).slice(0, 10).map((log) => (
                  <div
                    key={log.id}
                    className="flex items-start justify-between gap-2 text-xs py-1.5 border-b border-[#399FE2]/10 last:border-b-0"
                  >
                    <div className="min-w-0">
                      <p className="font-medium text-[#173C58]">{formatAuditEventLabel(log.action)}</p>
                      <p className="text-[11px] text-[#6F899D] capitalize">{log.resource_type.replace(/_/g, ' ')}</p>
                    </div>
                    <span className="font-mono-tabular text-[11px] text-[#6F899D] shrink-0">
                      {new Date(log.created_at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                    </span>
                  </div>
                ))}
              </div>
            )}
          </GlassSurface>
        </div>
      </div>

      {/* Authorized YouTube Import Modal */}
      <GlassModal
        open={youtubeOpen}
        onClose={() => setYoutubeOpen(false)}
        title="Authorized YouTube Video Import"
        description="Import long-form videos from channels where you hold official Google OAuth authorization."
      >
        <form onSubmit={handleYoutubeImport} className="space-y-4">
          <div className="p-3.5 rounded-xl bg-[#F8FCFF] border border-[#399FE2]/15 text-xs text-[#6F899D] space-y-1">
            <p className="font-semibold text-[#173C58]">
              Server OAuth Status:{' '}
              {googleOAuthConfigured ? 'Configured' : 'GOOGLE_CLIENT_ID / GOOGLE_CLIENT_SECRET not configured'}
            </p>
            <p>
              LOOP never scrapes unauthorized videos. Only videos belonging to your connected OAuth channel
              can be imported when server OAuth credentials are active.
            </p>
          </div>
          <GlassInput
            label="YouTube video URL"
            placeholder="https://www.youtube.com/watch?v=..."
            value={youtubeUrl}
            onChange={(e) => setYoutubeUrl(e.target.value)}
            required
          />
          <div className="flex justify-end gap-2">
            <GlassButton variant="ghost" onClick={() => setYoutubeOpen(false)}>
              Cancel
            </GlassButton>
            <GlassButton type="submit" loading={importingYoutube}>
              <Layers className="h-4 w-4" /> Verify &amp; Import
            </GlassButton>
          </div>
        </form>
      </GlassModal>

      {/* Duplicate Video Content Confirmation Modal */}
      <GlassModal
        open={Boolean(duplicatePrompt)}
        onClose={() => setDuplicatePrompt(null)}
        title="Identical Video Already Uploaded"
        description="SHA-256 content verification detected an identical recording already in this workspace."
      >
        {duplicatePrompt && (
          <div className="space-y-4">
            <div className="p-4 rounded-xl bg-[#F8FCFF] border border-[#399FE2]/15 text-xs text-[#6F899D] space-y-1">
              <p className="font-semibold text-[#173C58]">
                Existing project: {duplicatePrompt.duplicate.projectTitle}
              </p>
              <p>
                File: {duplicatePrompt.duplicate.fileName} · Uploaded{' '}
                {formatDateShort(duplicatePrompt.duplicate.createdAt)}
              </p>
            </div>
            <div className="flex flex-wrap justify-end gap-2">
              <GlassButton
                variant="secondary"
                onClick={() => {
                  const existingProjId = duplicatePrompt.duplicate.projectId;
                  setDuplicatePrompt(null);
                  onSelectProject(existingProjId);
                }}
              >
                Open existing project
              </GlassButton>
              <GlassButton
                onClick={() => {
                  const { file, targetProjectId } = duplicatePrompt;
                  setDuplicatePrompt(null);
                  void startOrResumeChunkedUpload(file, {
                    projectId: targetProjectId,
                    allowDuplicate: true,
                  });
                }}
              >
                Upload copy anyway
              </GlassButton>
            </div>
          </div>
        )}
      </GlassModal>
    </div>
  );
}
