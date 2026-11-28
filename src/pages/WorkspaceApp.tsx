import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Activity,
  ArrowUpRight,
  BarChart3,
  Bell,
  Bot,
  CalendarDays,
  CreditCard,
  Dna,
  Download,
  Film,
  FolderOpen,
  HardDrive,
  KeyRound,
  LayoutDashboard,
  Link2,
  LogOut,
  Menu,
  Plus,
  RefreshCw,
  Scissors,
  Settings,
  ShieldCheck,
  Trash2,
  X,
} from 'lucide-react';
import {
  OverviewAndIntelligenceView,
  type OverviewTelemetryPayload,
  type ProjectDetailPayload,
} from '../components/dashboard/OverviewAndIntelligenceView.tsx';
import { CreativeStudioView } from '../components/studio/CreativeStudioView.tsx';
import { PublishingAndAccountsView } from '../components/distribution/PublishingAndAccountsView.tsx';
import { AnalyticsAndAutopilotView } from '../components/analytics/AnalyticsAndAutopilotView.tsx';
import { BillingAndEntitlementsView } from '../components/billing/BillingAndEntitlementsView.tsx';
import {
  GlassButton,
  GlassInput,
  GlassModal,
  GlassSurface,
  GlassTextarea,
  LoopWordmark,
  StatusLabel,
} from '../components/ui/Glass.tsx';
import { useAuth } from '../context/AuthContext.tsx';
import { apiRequest } from '../lib/api.ts';
import type {
  AuthSessionPayload,
  ClipRecord,
  NotificationRecord,
  OpsHealthSnapshot,
  PrivacyExportBundle,
  ProjectRecord,
  RenderJobRecord,
  SessionRecord,
  SourceVideoRecord,
  WorkspaceRecord,
} from '../types/loop.ts';
import type { AppRoute } from './MarketingPage.tsx';

interface TelemetryPayload extends OverviewTelemetryPayload {
  notifications: NotificationRecord[];
  sourceVideos: SourceVideoRecord[];
  subscription: { plan_tier: string; status: string };
}

function formatSeconds(sec: number | null | undefined): string {
  if (!sec || !Number.isFinite(sec)) return '00:00';
  const s = Math.max(0, Math.floor(sec));
  const m = Math.floor(s / 60);
  const r = s % 60;
  return `${String(m).padStart(2, '0')}:${String(r).padStart(2, '0')}`;
}

function formatBytes(bytes: number): string {
  if (!bytes) return '0 MB';
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function WorkspaceApp({
  route,
  onNavigate,
}: {
  route: AppRoute;
  onNavigate: (route: AppRoute) => void;
}) {
  const {
    session,
    capabilities,
    activeWorkspaceId,
    switchWorkspace,
    refreshSession,
    setSessionData,
    logout,
  } = useAuth();

  const [projects, setProjects] = useState<ProjectRecord[]>([]);
  const [selectedProjectId, setSelectedProjectId] = useState<string | null>(null);
  const [projectDetail, setProjectDetail] = useState<ProjectDetailPayload | null>(null);
  const [clips, setClips] = useState<ClipRecord[]>([]);
  const [jobs, setJobs] = useState<RenderJobRecord[]>([]);
  const [telemetry, setTelemetry] = useState<TelemetryPayload | null>(null);
  const [selectedClipId, setSelectedClipId] = useState<string | null>(null);

  const [loadingProjects, setLoadingProjects] = useState(true);
  const [mobileNavOpen, setMobileNavOpen] = useState(false);
  const [notifOpen, setNotifOpen] = useState(false);
  const [markingAllRead, setMarkingAllRead] = useState(false);

  const [newProjectOpen, setNewProjectOpen] = useState(false);
  const [newProjectTitle, setNewProjectTitle] = useState('');
  const [newProjectDesc, setNewProjectDesc] = useState('');
  const [creatingProject, setCreatingProject] = useState(false);

  const [newWorkspaceOpen, setNewWorkspaceOpen] = useState(false);
  const [newWorkspaceName, setNewWorkspaceName] = useState('');
  const [creatingWorkspace, setCreatingWorkspace] = useState(false);

  const [mediaTab, setMediaTab] = useState<'sources' | 'renders'>('sources');
  const [confirmDeleteMediaId, setConfirmDeleteMediaId] = useState<string | null>(null);
  const [deletingMediaId, setDeletingMediaId] = useState<string | null>(null);

  const [sessionsList, setSessionsList] = useState<SessionRecord[]>([]);
  const [revokingSessionId, setRevokingSessionId] = useState<string | null>(null);
  const [signingOutSessions, setSigningOutSessions] = useState(false);

  const [opsHealth, setOpsHealth] = useState<OpsHealthSnapshot | null>(null);
  const [loadingOps, setLoadingOps] = useState(false);
  const [backingUp, setBackingUp] = useState(false);
  const [backupResult, setBackupResult] = useState<{
    ok: boolean;
    backupFileName: string;
    sizeBytes: number;
    integrityCheck: string;
    verifiedAt: string;
  } | null>(null);

  const [retentionDays, setRetentionDays] = useState<number>(session?.workspace.dataRetentionDays || 365);
  const [savingRetention, setSavingRetention] = useState(false);
  const [exportingPrivacy, setExportingPrivacy] = useState(false);
  const [confirmDeleteWorkspace, setConfirmDeleteWorkspace] = useState(false);
  const [deletingWorkspace, setDeletingWorkspace] = useState(false);
  const [confirmDeleteAccountOpen, setConfirmDeleteAccountOpen] = useState(false);
  const [deleteAccountInput, setDeleteAccountInput] = useState('');
  const [deletingAccount, setDeletingAccount] = useState(false);

  const [actionError, setActionError] = useState<string | null>(null);
  const [actionNotice, setActionNotice] = useState<string | null>(null);

  const [dnaForm, setDnaForm] = useState({
    creatorType: session?.creatorDna.creatorType || '',
    contentCategories: (session?.creatorDna.contentCategories || []).join(', '),
    audienceDescription: session?.creatorDna.audienceDescription || '',
    targetAgeGroup: session?.creatorDna.targetAgeGroup || '',
    contentLanguage: session?.creatorDna.contentLanguage || 'English',
    targetCountries: (session?.creatorDna.targetCountries || []).join(', '),
    creativeStyle: session?.creatorDna.creativeStyle || '',
    targetPlatforms: (session?.creatorDna.targetPlatforms || []).join(', '),
    brandName: session?.creatorDna.brandName || '',
    captionStyle: session?.creatorDna.captionStyle || 'Clean Kinetic',
    typography: session?.creatorDna.typography || 'Plus Jakarta Sans',
    toneOfVoice: session?.creatorDna.toneOfVoice || '',
    wordsToAvoid: (session?.creatorDna.wordsToAvoid || []).join(', '),
    contentRestrictions: session?.creatorDna.contentRestrictions || '',
    preferredDuration: session?.creatorDna.preferredDuration || '30-45s',
    publishingFrequency: session?.creatorDna.publishingFrequency || '3-5x/week',
  });
  const [savingDna, setSavingDna] = useState(false);
  const [learningDna, setLearningDna] = useState(false);
  const [resettingDna, setResettingDna] = useState(false);

  useEffect(() => {
    if (!session?.creatorDna) return;
    setDnaForm({
      creatorType: session.creatorDna.creatorType || '',
      contentCategories: (session.creatorDna.contentCategories || []).join(', '),
      audienceDescription: session.creatorDna.audienceDescription || '',
      targetAgeGroup: session.creatorDna.targetAgeGroup || '',
      contentLanguage: session.creatorDna.contentLanguage || 'English',
      targetCountries: (session.creatorDna.targetCountries || []).join(', '),
      creativeStyle: session.creatorDna.creativeStyle || '',
      targetPlatforms: (session.creatorDna.targetPlatforms || []).join(', '),
      brandName: session.creatorDna.brandName || '',
      captionStyle: session.creatorDna.captionStyle || 'Clean Kinetic',
      typography: session.creatorDna.typography || 'Plus Jakarta Sans',
      toneOfVoice: session.creatorDna.toneOfVoice || '',
      wordsToAvoid: (session.creatorDna.wordsToAvoid || []).join(', '),
      contentRestrictions: session.creatorDna.contentRestrictions || '',
      preferredDuration: session.creatorDna.preferredDuration || '30-45s',
      publishingFrequency: session.creatorDna.publishingFrequency || '3-5x/week',
    });
  }, [session?.creatorDna]);

  useEffect(() => {
    if (typeof session?.workspace.dataRetentionDays === 'number') {
      setRetentionDays(session.workspace.dataRetentionDays);
    }
  }, [session?.workspace.dataRetentionDays]);

  const loadWorkspaceData = useCallback(async () => {
    try {
      const [projRes, clipsRes, jobsRes, telRes] = await Promise.all([
        apiRequest<{ projects: ProjectRecord[] }>('/api/projects'),
        apiRequest<{ clips: ClipRecord[] }>('/api/clips'),
        apiRequest<{ jobs: RenderJobRecord[] }>('/api/jobs'),
        apiRequest<TelemetryPayload>('/api/workspace/telemetry'),
      ]);
      setProjects(projRes.projects);
      setClips(clipsRes.clips);
      setJobs(jobsRes.jobs);
      setTelemetry(telRes);

      setSelectedProjectId((prev) =>
        prev && projRes.projects.some((p) => p.id === prev) ? prev : projRes.projects[0]?.id || null
      );
      setSelectedClipId((prev) =>
        prev && clipsRes.clips.some((c) => c.id === prev) ? prev : clipsRes.clips[0]?.id || null
      );
    } catch (err: any) {
      setActionError(err.message || 'Unable to load workspace data.');
    } finally {
      setLoadingProjects(false);
    }
  }, []);

  const loadProjectDetail = useCallback(async (projectId: string) => {
    try {
      const detail = await apiRequest<ProjectDetailPayload>(`/api/projects/${projectId}`);
      setProjectDetail(detail);
    } catch (err: any) {
      setActionError(err.message || 'Unable to load project.');
    }
  }, []);

  useEffect(() => {
    setLoadingProjects(true);
    setSelectedProjectId(null);
    setProjectDetail(null);
    setSelectedClipId(null);
    void loadWorkspaceData();
  }, [activeWorkspaceId, loadWorkspaceData]);

  useEffect(() => {
    if (selectedProjectId) {
      void loadProjectDetail(selectedProjectId);
    } else {
      setProjectDetail(null);
    }
  }, [selectedProjectId, loadProjectDetail]);

  const [realtimeTick, setRealtimeTick] = useState(0);
  const [sseConnected, setSseConnected] = useState(false);

  const refreshAll = useCallback(async () => {
    await loadWorkspaceData();
    if (selectedProjectId) {
      await loadProjectDetail(selectedProjectId);
    }
  }, [loadWorkspaceData, loadProjectDetail, selectedProjectId]);

  const loadSettingsPanels = useCallback(async () => {
    setLoadingOps(true);
    try {
      const [sessRes, opsRes] = await Promise.all([
        apiRequest<{ sessions: SessionRecord[] }>('/api/auth/sessions').catch(() => ({ sessions: [] })),
        apiRequest<OpsHealthSnapshot>('/api/ops/health').catch(() => null),
      ]);
      setSessionsList(sessRes.sessions || []);
      setOpsHealth(opsRes);
    } finally {
      setLoadingOps(false);
    }
  }, []);

  useEffect(() => {
    if (route === '/app/settings') {
      void loadSettingsPanels();
    }
  }, [route, activeWorkspaceId, loadSettingsPanels]);

  const hasActiveJobs = useMemo(
    () => jobs.some((j) => j.status === 'queued' || j.status === 'processing' || j.status === 'retrying'),
    [jobs]
  );

  // Real-time Server-Sent Events subscription isolated per active workspace
  useEffect(() => {
    const wsId = activeWorkspaceId || session?.workspace.id;
    if (!wsId) return;

    let refreshTimer: ReturnType<typeof setTimeout> | null = null;
    const scheduleRefresh = () => {
      setRealtimeTick((t) => t + 1);
      if (refreshTimer) clearTimeout(refreshTimer);
      refreshTimer = setTimeout(() => {
        void refreshAll();
      }, 180);
    };

    const url = `/api/realtime/events?workspaceId=${encodeURIComponent(wsId)}`;
    const es = new EventSource(url, { withCredentials: true });

    es.addEventListener('connected', () => {
      setSseConnected(true);
      void refreshAll();
    });

    es.addEventListener('job:updated', (ev) => {
      try {
        const data = JSON.parse((ev as MessageEvent).data) as { job?: RenderJobRecord };
        const incoming = data.job;
        if (!incoming) return;
        setJobs((prev) => {
          const exists = prev.some((j) => j.id === incoming.id);
          if (exists) {
            return prev.map((j) => (j.id === incoming.id ? incoming : j));
          }
          return [incoming, ...prev].slice(0, 30);
        });
        setProjectDetail((prev) => {
          if (!prev || (incoming.projectId && prev.project.id !== incoming.projectId)) return prev;
          const exists = prev.jobs.some((j) => j.id === incoming.id);
          return {
            ...prev,
            jobs: exists
              ? prev.jobs.map((j) => (j.id === incoming.id ? incoming : j))
              : [incoming, ...prev.jobs].slice(0, 20),
          };
        });
        if (incoming.status === 'completed' || incoming.status === 'failed' || incoming.status === 'cancelled') {
          scheduleRefresh();
        }
      } catch {
        scheduleRefresh();
      }
    });

    es.addEventListener('export:progress', (ev) => {
      try {
        const data = JSON.parse((ev as MessageEvent).data) as {
          jobId?: string;
          clipId?: string;
          progress?: number;
          stageLabel?: string;
        };
        if (!data.jobId) return;
        setJobs((prev) =>
          prev.map((j) =>
            j.id === data.jobId
              ? {
                  ...j,
                  progress: typeof data.progress === 'number' ? data.progress : j.progress,
                  stageLabel: data.stageLabel || j.stageLabel,
                }
              : j
          )
        );
      } catch {
        // ignore malformed progress event
      }
    });

    es.addEventListener('upload:progress', () => {
      setRealtimeTick((t) => t + 1);
    });

    const syncEvents = [
      'project:updated',
      'transcript:ready',
      'candidates:ready',
      'shorts:queued',
      'clip:updated',
      'clip:rendered',
      'post:updated',
      'notification:created',
    ];
    for (const evName of syncEvents) {
      es.addEventListener(evName, scheduleRefresh);
    }

    es.onerror = () => {
      setSseConnected(false);
    };

    return () => {
      setSseConnected(false);
      if (refreshTimer) clearTimeout(refreshTimer);
      es.close();
    };
  }, [activeWorkspaceId, session?.workspace.id, refreshAll]);

  // Low-frequency fallback sync only if SSE is temporarily disconnected during active jobs
  useEffect(() => {
    if (!hasActiveJobs || sseConnected) return;
    const timer = setInterval(() => {
      void refreshAll();
    }, 6000);
    return () => clearInterval(timer);
  }, [hasActiveJobs, sseConnected, refreshAll]);

  const handleCreateProject = async (e: React.FormEvent) => {
    e.preventDefault();
    setCreatingProject(true);
    setActionError(null);
    try {
      const res = await apiRequest<{ project: ProjectRecord }>('/api/projects', {
        method: 'POST',
        body: { title: newProjectTitle, description: newProjectDesc },
      });
      setNewProjectTitle('');
      setNewProjectDesc('');
      setNewProjectOpen(false);
      await loadWorkspaceData();
      setSelectedProjectId(res.project.id);
      onNavigate('/app');
    } catch (err: any) {
      setActionError(err.message || 'Could not create project.');
    } finally {
      setCreatingProject(false);
    }
  };

  const handleCreateWorkspace = async (e: React.FormEvent) => {
    e.preventDefault();
    setCreatingWorkspace(true);
    setActionError(null);
    try {
      const res = await apiRequest<{ workspace: WorkspaceRecord }>('/api/workspaces', {
        method: 'POST',
        body: { name: newWorkspaceName },
      });
      setNewWorkspaceName('');
      setNewWorkspaceOpen(false);
      await switchWorkspace(res.workspace.id);
      setActionNotice(`Switched to workspace "${res.workspace.name}".`);
    } catch (err: any) {
      setActionError(err.message || 'Unable to create workspace.');
    } finally {
      setCreatingWorkspace(false);
    }
  };

  const handleSaveDna = async (e: React.FormEvent) => {
    e.preventDefault();
    setSavingDna(true);
    setActionError(null);
    setActionNotice(null);
    try {
      const updated = await apiRequest<AuthSessionPayload>('/api/creator-dna', {
        method: 'PUT',
        body: {
          creatorType: dnaForm.creatorType,
          contentCategories: dnaForm.contentCategories.split(',').map((s) => s.trim()).filter(Boolean),
          audienceDescription: dnaForm.audienceDescription,
          targetAgeGroup: dnaForm.targetAgeGroup,
          contentLanguage: dnaForm.contentLanguage,
          targetCountries: dnaForm.targetCountries.split(',').map((s) => s.trim()).filter(Boolean),
          creativeStyle: dnaForm.creativeStyle,
          targetPlatforms: dnaForm.targetPlatforms.split(',').map((s) => s.trim()).filter(Boolean),
          brandName: dnaForm.brandName,
          captionStyle: dnaForm.captionStyle,
          typography: dnaForm.typography,
          toneOfVoice: dnaForm.toneOfVoice,
          wordsToAvoid: dnaForm.wordsToAvoid.split(',').map((s) => s.trim()).filter(Boolean),
          contentRestrictions: dnaForm.contentRestrictions,
          preferredDuration: dnaForm.preferredDuration,
          publishingFrequency: dnaForm.publishingFrequency,
        },
      });
      setSessionData(updated);
      setActionNotice(`Creator DNA updated (v${updated.creatorDna.dnaVersion}).`);
    } catch (err: any) {
      setActionError(err.message || 'Failed to update Creator DNA.');
    } finally {
      setSavingDna(false);
    }
  };

  const handleLearnDna = async () => {
    setLearningDna(true);
    setActionError(null);
    setActionNotice(null);
    try {
      const updated = await apiRequest<AuthSessionPayload>('/api/creator-dna/learn', {
        method: 'POST',
      });
      setSessionData(updated);
      setActionNotice(
        `Adaptive Creator DNA refreshed from workspace activity (v${updated.creatorDna.dnaVersion}).`
      );
    } catch (err: any) {
      setActionError(err.message || 'Unable to learn adaptive Creator DNA.');
    } finally {
      setLearningDna(false);
    }
  };

  const handleResetLearnedDna = async () => {
    setResettingDna(true);
    setActionError(null);
    setActionNotice(null);
    try {
      const res = await apiRequest<{ creatorDna: AuthSessionPayload }>('/api/creator-dna/reset-learned', {
        method: 'POST',
      });
      if (res.creatorDna) {
        setSessionData(res.creatorDna);
      }
      setActionNotice('Adaptive learned Creator DNA preferences reset to manual settings.');
    } catch (err: any) {
      setActionError(err.message || 'Unable to reset learned Creator DNA.');
    } finally {
      setResettingDna(false);
    }
  };

  const handleMarkAllRead = async () => {
    setMarkingAllRead(true);
    try {
      await apiRequest('/api/notifications/read-all', { method: 'POST' });
      await loadWorkspaceData();
    } catch (err: any) {
      setActionError(err.message || 'Unable to mark notifications read.');
    } finally {
      setMarkingAllRead(false);
    }
  };

  const handleDeleteSourceVideo = async (sourceVideoId: string) => {
    setDeletingMediaId(sourceVideoId);
    setActionError(null);
    try {
      await apiRequest(`/api/source-videos/${sourceVideoId}`, { method: 'DELETE' });
      setConfirmDeleteMediaId(null);
      setActionNotice('Source video and associated transcripts permanently deleted.');
      await refreshAll();
    } catch (err: any) {
      setActionError(err.message || 'Unable to delete source video.');
    } finally {
      setDeletingMediaId(null);
    }
  };

  const handleDeleteClip = async (clipId: string) => {
    setDeletingMediaId(clipId);
    setActionError(null);
    try {
      await apiRequest(`/api/clips/${clipId}`, { method: 'DELETE' });
      setConfirmDeleteMediaId(null);
      setActionNotice('Clip and rendered MP4 permanently deleted.');
      await refreshAll();
    } catch (err: any) {
      setActionError(err.message || 'Unable to delete clip.');
    } finally {
      setDeletingMediaId(null);
    }
  };

  const handleRevokeSession = async (sessionId: string) => {
    setRevokingSessionId(sessionId);
    setActionError(null);
    try {
      await apiRequest(`/api/auth/sessions/${sessionId}`, { method: 'DELETE' });
      setActionNotice('Session revoked.');
      await loadSettingsPanels();
    } catch (err: any) {
      setActionError(err.message || 'Unable to revoke session.');
    } finally {
      setRevokingSessionId(null);
    }
  };

  const handleSignOutAllSessions = async (keepCurrent: boolean) => {
    setSigningOutSessions(true);
    setActionError(null);
    try {
      const res = await apiRequest<{ ok: boolean; revokedCount: number }>('/api/auth/logout-all', {
        method: 'POST',
        body: { keepCurrent },
      });
      if (!keepCurrent) {
        setSessionData(null);
        onNavigate('/auth/login');
        return;
      }
      setActionNotice(`Signed out ${res.revokedCount} other session(s).`);
      await loadSettingsPanels();
    } catch (err: any) {
      setActionError(err.message || 'Unable to revoke sessions.');
    } finally {
      setSigningOutSessions(false);
    }
  };

  const handleSaveRetention = async () => {
    setSavingRetention(true);
    setActionError(null);
    try {
      const res = await apiRequest<{ workspaceId: string; dataRetentionDays: number }>(
        '/api/workspaces/retention',
        { method: 'PATCH', body: { retentionDays } }
      );
      setRetentionDays(res.dataRetentionDays);
      await refreshSession();
      setActionNotice(`Workspace retention policy set to ${res.dataRetentionDays} days.`);
    } catch (err: any) {
      setActionError(err.message || 'Unable to save retention period.');
    } finally {
      setSavingRetention(false);
    }
  };

  const handleExportPrivacyBundle = async () => {
    setExportingPrivacy(true);
    setActionError(null);
    try {
      const bundle = await apiRequest<PrivacyExportBundle>('/api/privacy/export');
      const blob = new Blob([JSON.stringify(bundle, null, 2)], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `loop-privacy-export-${(session?.workspace.slug || 'workspace')}.json`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
      setActionNotice('Sanitized workspace JSON export downloaded.');
    } catch (err: any) {
      setActionError(err.message || 'Unable to export workspace data.');
    } finally {
      setExportingPrivacy(false);
    }
  };

  const handleDeleteWorkspace = async () => {
    setDeletingWorkspace(true);
    setActionError(null);
    try {
      const res = await apiRequest<{ deletedWorkspaceId: string; fallbackWorkspaceId: string }>(
        '/api/workspaces/current',
        { method: 'DELETE' }
      );
      setConfirmDeleteWorkspace(false);
      await switchWorkspace(res.fallbackWorkspaceId);
      setActionNotice('Workspace and all derived assets permanently deleted.');
    } catch (err: any) {
      setActionError(err.message || 'Unable to delete workspace.');
    } finally {
      setDeletingWorkspace(false);
    }
  };

  const handleDeleteAccount = async (e: React.FormEvent) => {
    e.preventDefault();
    if (deleteAccountInput.trim() !== 'DELETE') {
      setActionError('Type DELETE to confirm permanent account removal.');
      return;
    }
    setDeletingAccount(true);
    setActionError(null);
    try {
      await apiRequest('/api/auth/account', { method: 'DELETE' });
      setConfirmDeleteAccountOpen(false);
      setSessionData(null);
      onNavigate('/');
    } catch (err: any) {
      setActionError(err.message || 'Unable to delete account.');
    } finally {
      setDeletingAccount(false);
    }
  };

  const handleBackupVerify = async () => {
    setBackingUp(true);
    setActionError(null);
    try {
      const res = await apiRequest<{
        ok: boolean;
        backupFileName: string;
        sizeBytes: number;
        integrityCheck: string;
        verifiedAt: string;
      }>('/api/ops/backup-verify', { method: 'POST' });
      setBackupResult(res);
      setActionNotice(
        `SQLite backup ${res.backupFileName} verified (${res.integrityCheck}, ${formatBytes(res.sizeBytes)}).`
      );
      await loadSettingsPanels();
    } catch (err: any) {
      setActionError(err.message || 'Backup verification failed.');
    } finally {
      setBackingUp(false);
    }
  };

  const unreadCount = useMemo(
    () => (telemetry?.notifications || []).filter((n) => !n.readAt).length,
    [telemetry]
  );

  const primaryNav: Array<{ route: AppRoute; label: string; icon: React.ReactNode }> = [
    { route: '/app', label: 'Overview', icon: <LayoutDashboard className="h-4 w-4" /> },
    { route: '/app/studio', label: 'Content Studio', icon: <Scissors className="h-4 w-4" /> },
    { route: '/app/calendar', label: 'Publishing Calendar', icon: <CalendarDays className="h-4 w-4" /> },
    { route: '/app/analytics', label: 'Analytics', icon: <BarChart3 className="h-4 w-4" /> },
    { route: '/app/media', label: 'Media Library', icon: <FolderOpen className="h-4 w-4" /> },
  ];

  const managementNav: Array<{ route: AppRoute; label: string; icon: React.ReactNode }> = [
    { route: '/app/creator-dna', label: 'Creator DNA', icon: <Dna className="h-4 w-4" /> },
    { route: '/app/accounts', label: 'Connected Accounts', icon: <Link2 className="h-4 w-4" /> },
    { route: '/app/autopilot', label: 'Autopilot', icon: <Bot className="h-4 w-4" /> },
    { route: '/app/billing', label: 'Billing', icon: <CreditCard className="h-4 w-4" /> },
    { route: '/app/settings', label: 'Settings', icon: <Settings className="h-4 w-4" /> },
  ];

  const allNav = [...primaryNav, ...managementNav];

  const usedMinutes = telemetry?.overviewStats.usedMinutes ?? 0;
  const limitMinutes = telemetry?.overviewStats.monthlyLimitMinutes ?? 180;
  const usagePct = Math.min(100, Math.round((usedMinutes / Math.max(1, limitMinutes)) * 100));

  const renderSidebarBody = (closeMobile?: () => void) => (
    <div className="flex flex-col h-full justify-between gap-6">
      <div className="space-y-5">
        {/* LOOP Logo & Plan Tier */}
        <div className="flex items-center justify-between px-1">
          <LoopWordmark onClick={() => onNavigate('/')} />
          <span className="font-mono-tabular text-[11px] font-medium text-[#399FE2] capitalize">
            {session?.workspace.planTier || 'free'}
          </span>
        </div>

        {/* Workspace Selector */}
        <div className="space-y-1.5">
          <div className="flex items-center justify-between px-1">
            <span className="text-[11px] font-medium uppercase tracking-wider text-[#6F899D]">
              Workspace
            </span>
            <button
              type="button"
              onClick={() => setNewWorkspaceOpen(true)}
              className="text-[11px] font-medium text-[#399FE2] hover:underline cursor-pointer"
            >
              + New
            </button>
          </div>
          <select
            value={activeWorkspaceId || session?.workspace.id || ''}
            onChange={(e) => {
              if (e.target.value) void switchWorkspace(e.target.value);
            }}
            aria-label="Select workspace"
            className="w-full rounded-xl bg-white/85 px-3 py-2 text-xs font-medium text-[#173C58] border border-[#399FE2]/20 focus:outline-none focus:border-[#399FE2]"
          >
            {(session?.workspaces || [session?.workspace].filter(Boolean)).map((ws) => (
              <option key={ws!.id} value={ws!.id}>
                {ws!.name} ({ws!.planTier})
              </option>
            ))}
          </select>
        </div>

        {/* Primary Group */}
        <div className="space-y-1">
          <p className="px-2 pb-1 text-[11px] font-medium uppercase tracking-wider text-[#6F899D]">
            Primary
          </p>
          {primaryNav.map((item) => {
            const active = route === item.route;
            return (
              <button
                key={item.route}
                type="button"
                onClick={() => {
                  onNavigate(item.route);
                  closeMobile?.();
                }}
                className={`w-full flex items-center gap-2.5 px-3 py-2 rounded-xl text-sm font-medium loop-transition cursor-pointer ${
                  active
                    ? 'bg-[#EDF8FF] text-[#173C58] border border-[#399FE2]/30 shadow-sm'
                    : 'text-[#6F899D] hover:text-[#173C58] hover:bg-white/65 border border-transparent'
                }`}
              >
                <span className={active ? 'text-[#399FE2]' : ''}>{item.icon}</span>
                <span className="truncate">{item.label}</span>
              </button>
            );
          })}
        </div>

        {/* Management Group */}
        <div className="space-y-1">
          <p className="px-2 pb-1 text-[11px] font-medium uppercase tracking-wider text-[#6F899D]">
            Management
          </p>
          {managementNav.map((item) => {
            const active = route === item.route;
            return (
              <button
                key={item.route}
                type="button"
                onClick={() => {
                  onNavigate(item.route);
                  closeMobile?.();
                }}
                className={`w-full flex items-center gap-2.5 px-3 py-2 rounded-xl text-sm font-medium loop-transition cursor-pointer ${
                  active
                    ? 'bg-[#EDF8FF] text-[#173C58] border border-[#399FE2]/30 shadow-sm'
                    : 'text-[#6F899D] hover:text-[#173C58] hover:bg-white/65 border border-transparent'
                }`}
              >
                <span className={active ? 'text-[#399FE2]' : ''}>{item.icon}</span>
                <span className="truncate">{item.label}</span>
              </button>
            );
          })}
        </div>
      </div>

      {/* Bottom Usage Indicator, Upgrade CTA & User Profile */}
      <div className="space-y-3 pt-4 border-t border-[#399FE2]/12">
        <div className="p-3 rounded-2xl bg-[#F8FCFF] border border-[#399FE2]/15 space-y-2">
          <div className="flex items-center justify-between text-xs">
            <span className="font-medium text-[#173C58]">Monthly source usage</span>
            <span className="font-mono-tabular text-[#6F899D]">
              {usedMinutes}m / {limitMinutes}m
            </span>
          </div>
          <div className="h-1.5 w-full rounded-full bg-white overflow-hidden border border-[#399FE2]/15">
            <div className="h-full bg-[#399FE2] loop-transition" style={{ width: `${usagePct}%` }} />
          </div>
          <GlassButton
            size="sm"
            variant="secondary"
            className="w-full"
            onClick={() => {
              onNavigate('/app/billing');
              closeMobile?.();
            }}
          >
            Upgrade plan <ArrowUpRight className="h-3.5 w-3.5" />
          </GlassButton>
        </div>

        <div className="flex items-center justify-between gap-2 px-1">
          <div className="min-w-0">
            <p className="text-xs font-semibold text-[#173C58] truncate">{session?.user.fullName}</p>
            <p className="text-[11px] text-[#6F899D] truncate">{session?.user.email}</p>
          </div>
          <button
            type="button"
            onClick={() => logout().then(() => onNavigate('/'))}
            aria-label="Sign out"
            title="Sign out"
            className="p-2 rounded-xl text-[#6F899D] hover:text-[#173C58] hover:bg-[#EDF8FF] cursor-pointer"
          >
            <LogOut className="h-4 w-4" />
          </button>
        </div>
      </div>
    </div>
  );

  return (
    <div className="min-h-screen flex flex-col lg:flex-row text-[#173C58]">
      {/* Floating Liquid Glass Sidebar (Desktop) */}
      <aside className="hidden lg:block lg:w-72 lg:shrink-0 p-4 pr-0">
        <div className="sticky top-4 h-[calc(100vh-2rem)] overflow-y-auto rounded-3xl glass-surface-elevated p-5">
          {renderSidebarBody()}
        </div>
      </aside>

      {/* Mobile Navigation Drawer */}
      {mobileNavOpen && (
        <div
          className="fixed inset-0 z-50 lg:hidden bg-[#173C58]/25 backdrop-blur-sm flex"
          onClick={() => setMobileNavOpen(false)}
        >
          <div
            className="w-72 max-w-[85vw] h-full glass-surface-elevated p-5 overflow-y-auto"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex justify-end mb-2">
              <button
                type="button"
                onClick={() => setMobileNavOpen(false)}
                aria-label="Close navigation"
                className="p-1.5 rounded-lg text-[#6F899D] hover:text-[#173C58]"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            {renderSidebarBody(() => setMobileNavOpen(false))}
          </div>
        </div>
      )}

      {/* Main Content Area */}
      <div className="flex-1 min-w-0 flex flex-col">
        <header className="h-16 px-4 sm:px-6 flex items-center justify-between gap-4 border-b border-[#399FE2]/10 bg-white/55 backdrop-blur-md sticky top-0 z-20">
          <div className="flex items-center gap-3 min-w-0">
            <button
              type="button"
              onClick={() => setMobileNavOpen(true)}
              aria-label="Open navigation menu"
              className="lg:hidden p-2 rounded-xl bg-white/80 border border-[#399FE2]/15 text-[#173C58]"
            >
              <Menu className="h-4 w-4" />
            </button>
            <div className="flex items-center gap-2 text-sm truncate">
              <span className="text-[#6F899D] truncate">{session?.workspace.name}</span>
              <span className="text-[#6F899D]">/</span>
              <span className="font-semibold text-[#173C58] truncate">
                {allNav.find((n) => n.route === route)?.label || 'Overview'}
              </span>
            </div>
          </div>

          <div className="flex items-center gap-2.5 relative">
            <button
              type="button"
              onClick={() => setNotifOpen((v) => !v)}
              aria-label="Workspace notifications"
              className="relative p-2 rounded-xl bg-white/80 border border-[#399FE2]/15 text-[#173C58] hover:bg-[#EDF8FF] cursor-pointer"
            >
              <Bell className="h-4 w-4" />
              {unreadCount > 0 && (
                <span className="absolute -top-1 -right-1 h-4 min-w-[16px] px-1 rounded-full bg-[#399FE2] text-white text-[10px] font-medium flex items-center justify-center tabular-nums">
                  {unreadCount}
                </span>
              )}
            </button>

            <GlassButton size="sm" onClick={() => setNewProjectOpen(true)}>
              <Plus className="h-4 w-4" />
              <span className="hidden sm:inline">New project</span>
            </GlassButton>

            {notifOpen && (
              <div className="absolute right-0 top-12 w-80 z-30 glass-surface-elevated rounded-2xl p-4 space-y-3">
                <div className="flex items-center justify-between pb-2 border-b border-[#399FE2]/12">
                  <span className="font-display text-sm font-semibold text-[#173C58]">Notifications</span>
                  <div className="flex items-center gap-3">
                    {unreadCount > 0 && (
                      <button
                        type="button"
                        disabled={markingAllRead}
                        onClick={() => void handleMarkAllRead()}
                        className="text-xs font-medium text-[#399FE2] hover:underline cursor-pointer disabled:opacity-50"
                      >
                        {markingAllRead ? 'Marking...' : 'Mark all read'}
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => setNotifOpen(false)}
                      className="text-xs text-[#6F899D] hover:text-[#173C58] cursor-pointer"
                    >
                      Close
                    </button>
                  </div>
                </div>
                <div className="max-h-64 overflow-y-auto space-y-2">
                  {(telemetry?.notifications || []).length === 0 && (
                    <p className="text-xs text-[#6F899D]">No notifications yet.</p>
                  )}
                  {(telemetry?.notifications || []).map((n) => (
                    <div
                      key={n.id}
                      className="p-2.5 rounded-xl bg-white/75 border border-[#399FE2]/12 space-y-1"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-xs font-semibold text-[#173C58]">{n.title}</span>
                        {!n.readAt && (
                          <button
                            type="button"
                            onClick={async () => {
                              await apiRequest(`/api/notifications/${n.id}/read`, { method: 'POST' });
                              await loadWorkspaceData();
                            }}
                            className="text-[11px] text-[#399FE2] hover:underline cursor-pointer"
                          >
                            Mark read
                          </button>
                        )}
                      </div>
                      <p className="text-xs text-[#6F899D] leading-relaxed">{n.message}</p>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>
        </header>

        <main className="flex-1 p-4 sm:p-6 max-w-[1320px] w-full mx-auto space-y-6">
          {actionError && (
            <div className="p-4 rounded-xl bg-red-50/90 border border-red-200 text-sm text-red-700 flex items-center justify-between gap-4">
              <span>{actionError}</span>
              <button
                type="button"
                onClick={() => setActionError(null)}
                className="text-xs underline shrink-0 cursor-pointer"
              >
                Dismiss
              </button>
            </div>
          )}

          {actionNotice && (
            <div className="p-4 rounded-xl bg-[#EDF8FF] border border-[#399FE2]/25 text-sm text-[#173C58] flex items-center justify-between gap-4">
              <span>{actionNotice}</span>
              <button
                type="button"
                onClick={() => setActionNotice(null)}
                className="text-xs text-[#399FE2] underline shrink-0 cursor-pointer"
              >
                Dismiss
              </button>
            </div>
          )}

          {/* ROUTE 1: OVERVIEW & AI CONTENT INTELLIGENCE */}
          {route === '/app' && (
            <OverviewAndIntelligenceView
              creatorDna={session?.creatorDna}
              projects={projects}
              selectedProjectId={selectedProjectId}
              onSelectProject={setSelectedProjectId}
              projectDetail={projectDetail}
              jobs={jobs}
              telemetry={telemetry}
              capabilities={capabilities}
              loadingProjects={loadingProjects}
              onOpenNewProjectModal={() => setNewProjectOpen(true)}
              onRefreshAll={refreshAll}
              onSelectClipAndOpenStudio={(clipId) => {
                setSelectedClipId(clipId);
                onNavigate('/app/studio');
              }}
              onNavigate={onNavigate}
              onError={setActionError}
              onNotice={setActionNotice}
            />
          )}

          {/* ROUTE 2: CONTENT STUDIO */}
          {route === '/app/studio' && (
            <CreativeStudioView
              clips={clips}
              jobs={jobs}
              creatorDna={session?.creatorDna}
              selectedClipId={selectedClipId}
              onSelectClip={setSelectedClipId}
              onRefresh={refreshAll}
              onNavigate={onNavigate}
              onError={setActionError}
              onNotice={setActionNotice}
            />
          )}

          {/* ROUTE 3: PUBLISHING CALENDAR */}
          {route === '/app/calendar' && (
            <PublishingAndAccountsView
              view="calendar"
              clips={clips}
              realtimeTick={realtimeTick}
              onRefresh={refreshAll}
              onNavigate={onNavigate}
              onError={setActionError}
              onNotice={setActionNotice}
            />
          )}

          {/* ROUTE 4: ANALYTICS */}
          {route === '/app/analytics' && (
            <AnalyticsAndAutopilotView
              view="analytics"
              telemetryUsage={telemetry?.usage}
              telemetryOverview={telemetry?.overviewStats}
              realtimeTick={realtimeTick}
              onRefresh={refreshAll}
              onNavigate={onNavigate}
              onError={setActionError}
              onNotice={setActionNotice}
            />
          )}

          {/* ROUTE 5: MEDIA LIBRARY */}
          {route === '/app/media' && (
            <div className="space-y-6">
              <div className="flex flex-wrap items-center justify-between gap-4">
                <div>
                  <h2 className="font-display text-xl font-bold text-[#173C58]">Media Library</h2>
                  <p className="text-sm text-[#6F899D]">
                    All workspace source videos and rendered 1080p MP4 exports served via signed URLs.
                  </p>
                </div>
                <div className="inline-flex p-1 rounded-xl bg-[#EDF8FF] border border-[#399FE2]/15">
                  <button
                    type="button"
                    onClick={() => setMediaTab('sources')}
                    className={`px-3.5 py-1.5 rounded-lg text-xs font-medium cursor-pointer loop-transition ${
                      mediaTab === 'sources' ? 'bg-white text-[#173C58] shadow-sm' : 'text-[#6F899D]'
                    }`}
                  >
                    Source Videos ({telemetry?.sourceVideos.length || 0})
                  </button>
                  <button
                    type="button"
                    onClick={() => setMediaTab('renders')}
                    className={`px-3.5 py-1.5 rounded-lg text-xs font-medium cursor-pointer loop-transition ${
                      mediaTab === 'renders' ? 'bg-white text-[#173C58] shadow-sm' : 'text-[#6F899D]'
                    }`}
                  >
                    Rendered Clips ({clips.filter((c) => c.outputUrl).length})
                  </button>
                </div>
              </div>

              {mediaTab === 'sources' ? (
                (telemetry?.sourceVideos.length || 0) === 0 ? (
                  <GlassSurface className="p-10 text-center space-y-3">
                    <p className="font-display text-base font-semibold text-[#173C58]">
                      No source videos uploaded yet
                    </p>
                    <p className="text-sm text-[#6F899D]">
                      Upload your first recording from Overview to inspect media streams here.
                    </p>
                    <GlassButton size="sm" onClick={() => onNavigate('/app')}>
                      Upload a video
                    </GlassButton>
                  </GlassSurface>
                ) : (
                  <div className="grid md:grid-cols-2 lg:grid-cols-3 gap-4">
                    {(telemetry?.sourceVideos || []).map((vid) => (
                      <GlassSurface key={vid.id} className="p-4 space-y-3">
                        <div className="aspect-video rounded-xl overflow-hidden bg-gradient-to-br from-[#173C58] to-[#399FE2] relative flex items-center justify-center">
                          {vid.thumbnailUrl ? (
                            <img
                              src={vid.thumbnailUrl}
                              alt={vid.fileName}
                              referrerPolicy="no-referrer"
                              className="w-full h-full object-cover"
                            />
                          ) : (
                            <Film className="h-6 w-6 text-white/80" />
                          )}
                          {vid.durationSeconds ? (
                            <span className="absolute bottom-2 right-2 px-1.5 py-0.5 rounded bg-[#173C58]/80 text-[11px] font-mono-tabular text-white">
                              {formatSeconds(vid.durationSeconds)}
                            </span>
                          ) : null}
                        </div>
                        <div className="space-y-1">
                          <p className="font-display text-sm font-semibold text-[#173C58] truncate">
                            {vid.fileName}
                          </p>
                          <p className="font-mono-tabular text-xs text-[#6F899D]">
                            {formatBytes(vid.fileSizeBytes)}
                            {vid.width && vid.height ? ` · ${vid.width}×${vid.height}` : ''}
                          </p>
                        </div>
                        <div className="flex items-center justify-between gap-2 pt-1">
                          <StatusLabel status={vid.status} />
                          <div className="flex items-center gap-3">
                            {vid.streamUrl && (
                              <a
                                href={vid.streamUrl}
                                download={vid.fileName}
                                className="inline-flex items-center gap-1 text-xs font-medium text-[#399FE2] hover:underline"
                              >
                                <Download className="h-3.5 w-3.5" /> Download
                              </a>
                            )}
                            {confirmDeleteMediaId === vid.id ? (
                              <span className="inline-flex items-center gap-1.5 text-[11px]">
                                <button
                                  type="button"
                                  disabled={deletingMediaId === vid.id}
                                  onClick={() => void handleDeleteSourceVideo(vid.id)}
                                  className="font-semibold text-red-600 hover:underline cursor-pointer"
                                >
                                  {deletingMediaId === vid.id ? 'Deleting...' : 'Confirm'}
                                </button>
                                <button
                                  type="button"
                                  onClick={() => setConfirmDeleteMediaId(null)}
                                  className="text-[#6F899D] hover:underline cursor-pointer"
                                >
                                  Cancel
                                </button>
                              </span>
                            ) : (
                              <button
                                type="button"
                                onClick={() => setConfirmDeleteMediaId(vid.id)}
                                aria-label={`Delete ${vid.fileName}`}
                                className="inline-flex items-center gap-1 text-xs text-red-600 hover:underline cursor-pointer"
                              >
                                <Trash2 className="h-3.5 w-3.5" /> Delete
                              </button>
                            )}
                          </div>
                        </div>
                      </GlassSurface>
                    ))}
                  </div>
                )
              ) : clips.filter((c) => c.outputUrl).length === 0 ? (
                <GlassSurface className="p-10 text-center space-y-3">
                  <p className="font-display text-base font-semibold text-[#173C58]">
                    No rendered clips exported yet
                  </p>
                  <p className="text-sm text-[#6F899D]">
                    Render any accepted clip in Content Studio to produce a 1080p H.264 MP4 export.
                  </p>
                  <GlassButton size="sm" onClick={() => onNavigate('/app/studio')}>
                    Go to Content Studio
                  </GlassButton>
                </GlassSurface>
              ) : (
                <div className="grid md:grid-cols-2 lg:grid-cols-3 gap-4">
                  {clips
                    .filter((c) => c.outputUrl)
                    .map((clip) => (
                      <GlassSurface key={clip.id} className="p-4 space-y-3">
                        <video
                          controls
                          preload="metadata"
                          src={clip.outputUrl!}
                          className="w-full aspect-video rounded-xl bg-black/5"
                        />
                        <div className="space-y-1">
                          <p className="font-display text-sm font-semibold text-[#173C58] truncate">
                            {clip.title}
                          </p>
                          <p className="font-mono-tabular text-xs text-[#6F899D]">
                            {clip.aspectRatio} · {formatSeconds(clip.endSeconds - clip.startSeconds)}
                          </p>
                        </div>
                        <div className="flex items-center justify-between gap-2 pt-1">
                          <button
                            type="button"
                            onClick={() => {
                              setSelectedClipId(clip.id);
                              onNavigate('/app/studio');
                            }}
                            className="text-xs font-medium text-[#399FE2] hover:underline cursor-pointer"
                          >
                            Edit in Studio
                          </button>
                          <div className="flex items-center gap-3">
                            <a
                              href={`${clip.outputUrl!}?download=1`}
                              download={`${clip.title}.mp4`}
                              className="inline-flex items-center gap-1 text-xs font-medium text-[#173C58] hover:text-[#399FE2]"
                            >
                              <Download className="h-3.5 w-3.5" /> MP4
                            </a>
                            {confirmDeleteMediaId === clip.id ? (
                              <span className="inline-flex items-center gap-1.5 text-[11px]">
                                <button
                                  type="button"
                                  disabled={deletingMediaId === clip.id}
                                  onClick={() => void handleDeleteClip(clip.id)}
                                  className="font-semibold text-red-600 hover:underline cursor-pointer"
                                >
                                  {deletingMediaId === clip.id ? 'Deleting...' : 'Confirm'}
                                </button>
                                <button
                                  type="button"
                                  onClick={() => setConfirmDeleteMediaId(null)}
                                  className="text-[#6F899D] hover:underline cursor-pointer"
                                >
                                  Cancel
                                </button>
                              </span>
                            ) : (
                              <button
                                type="button"
                                onClick={() => setConfirmDeleteMediaId(clip.id)}
                                aria-label={`Delete ${clip.title}`}
                                className="inline-flex items-center gap-1 text-xs text-red-600 hover:underline cursor-pointer"
                              >
                                <Trash2 className="h-3.5 w-3.5" /> Delete
                              </button>
                            )}
                          </div>
                        </div>
                      </GlassSurface>
                    ))}
                </div>
              )}
            </div>
          )}

          {/* ROUTE 6: CREATOR DNA */}
          {route === '/app/creator-dna' && (
            <GlassSurface className="p-6 sm:p-8 space-y-6">
              <div className="flex flex-wrap items-center justify-between gap-4 pb-4 border-b border-[#399FE2]/12">
                <div>
                  <h2 className="font-display text-xl font-bold text-[#173C58]">Creator DNA</h2>
                  <p className="text-sm text-[#6F899D]">
                    Updates are versioned and immediately calibrate AI Content Intelligence &amp; Studio presets.
                  </p>
                </div>
                <span className="font-mono-tabular text-xs text-[#399FE2]">
                  Version {session?.creatorDna.dnaVersion || 1}
                </span>
              </div>

              <form onSubmit={handleSaveDna} className="space-y-4">
                <div className="grid sm:grid-cols-2 gap-4">
                  <GlassInput
                    label="Creator type"
                    value={dnaForm.creatorType}
                    onChange={(e) => setDnaForm({ ...dnaForm, creatorType: e.target.value })}
                  />
                  <GlassInput
                    label="Creative style"
                    value={dnaForm.creativeStyle}
                    onChange={(e) => setDnaForm({ ...dnaForm, creativeStyle: e.target.value })}
                  />
                </div>
                <GlassInput
                  label="Content categories (comma separated)"
                  value={dnaForm.contentCategories}
                  onChange={(e) => setDnaForm({ ...dnaForm, contentCategories: e.target.value })}
                />
                <GlassTextarea
                  label="Target audience description"
                  rows={2}
                  value={dnaForm.audienceDescription}
                  onChange={(e) => setDnaForm({ ...dnaForm, audienceDescription: e.target.value })}
                />
                <div className="grid sm:grid-cols-3 gap-4">
                  <GlassInput
                    label="Target age group"
                    value={dnaForm.targetAgeGroup}
                    onChange={(e) => setDnaForm({ ...dnaForm, targetAgeGroup: e.target.value })}
                  />
                  <GlassInput
                    label="Language"
                    value={dnaForm.contentLanguage}
                    onChange={(e) => setDnaForm({ ...dnaForm, contentLanguage: e.target.value })}
                  />
                  <GlassInput
                    label="Target countries"
                    value={dnaForm.targetCountries}
                    onChange={(e) => setDnaForm({ ...dnaForm, targetCountries: e.target.value })}
                  />
                </div>
                <div className="grid sm:grid-cols-3 gap-4">
                  <GlassInput
                    label="Brand name"
                    value={dnaForm.brandName}
                    onChange={(e) => setDnaForm({ ...dnaForm, brandName: e.target.value })}
                  />
                  <GlassInput
                    label="Caption style"
                    value={dnaForm.captionStyle}
                    onChange={(e) => setDnaForm({ ...dnaForm, captionStyle: e.target.value })}
                  />
                  <GlassInput
                    label="Typography"
                    value={dnaForm.typography}
                    onChange={(e) => setDnaForm({ ...dnaForm, typography: e.target.value })}
                  />
                </div>
                <GlassInput
                  label="Target platforms (comma separated)"
                  value={dnaForm.targetPlatforms}
                  onChange={(e) => setDnaForm({ ...dnaForm, targetPlatforms: e.target.value })}
                />
                <div className="grid sm:grid-cols-2 gap-4">
                  <GlassInput
                    label="Tone of voice"
                    value={dnaForm.toneOfVoice}
                    onChange={(e) => setDnaForm({ ...dnaForm, toneOfVoice: e.target.value })}
                  />
                  <GlassInput
                    label="Words to avoid (comma separated)"
                    value={dnaForm.wordsToAvoid}
                    onChange={(e) => setDnaForm({ ...dnaForm, wordsToAvoid: e.target.value })}
                  />
                </div>
                <div className="grid sm:grid-cols-2 gap-4">
                  <div className="space-y-1.5">
                    <label className="block text-xs font-medium text-[#173C58]">
                      Preferred short duration
                    </label>
                    <select
                      value={dnaForm.preferredDuration}
                      onChange={(e) => setDnaForm({ ...dnaForm, preferredDuration: e.target.value })}
                      className="w-full rounded-xl bg-white/85 px-3.5 py-2.5 text-sm text-[#173C58] border border-[#399FE2]/20 focus:outline-none focus:border-[#399FE2]"
                    >
                      <option value="15-30s">15–30 seconds</option>
                      <option value="30-45s">30–45 seconds</option>
                      <option value="45-60s">45–60 seconds</option>
                      <option value="60-90s">60–90 seconds</option>
                    </select>
                  </div>
                  <div className="space-y-1.5">
                    <label className="block text-xs font-medium text-[#173C58]">
                      Publishing cadence target
                    </label>
                    <select
                      value={dnaForm.publishingFrequency}
                      onChange={(e) => setDnaForm({ ...dnaForm, publishingFrequency: e.target.value })}
                      className="w-full rounded-xl bg-white/85 px-3.5 py-2.5 text-sm text-[#173C58] border border-[#399FE2]/20 focus:outline-none focus:border-[#399FE2]"
                    >
                      <option value="Daily">Daily</option>
                      <option value="3-5x/week">3–5x / week</option>
                      <option value="1-2x/week">1–2x / week</option>
                      <option value="Weekly">Weekly</option>
                    </select>
                  </div>
                </div>
                <GlassTextarea
                  label="Content restrictions"
                  rows={2}
                  value={dnaForm.contentRestrictions}
                  onChange={(e) => setDnaForm({ ...dnaForm, contentRestrictions: e.target.value })}
                />
                <div className="pt-2 flex justify-end">
                  <GlassButton type="submit" loading={savingDna}>
                    Save Creator DNA
                  </GlassButton>
                </div>
              </form>

              {/* Adaptive Creator DNA Memory */}
              <div className="pt-6 border-t border-[#399FE2]/12 space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div>
                    <h3 className="font-display text-base font-semibold text-[#173C58]">
                      Adaptive Creator DNA Memory
                    </h3>
                    <p className="text-xs text-[#6F899D]">
                      Learns from accepted clips, dismissed moments, creator feedback, Studio edits, and published analytics.
                    </p>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <GlassButton
                      size="sm"
                      variant="secondary"
                      loading={learningDna}
                      onClick={handleLearnDna}
                    >
                      Learn from Workspace Activity
                    </GlassButton>
                    {session?.creatorDna.learnedPreferences && (
                      <GlassButton
                        size="sm"
                        variant="ghost"
                        loading={resettingDna}
                        onClick={handleResetLearnedDna}
                      >
                        Reset Learned Preferences
                      </GlassButton>
                    )}
                  </div>
                </div>

                {session?.creatorDna.learnedPreferences ? (
                  <div className="grid sm:grid-cols-2 lg:grid-cols-4 gap-3 text-xs">
                    <div className="p-3 rounded-xl bg-[#F8FCFF] border border-[#399FE2]/12 space-y-1">
                      <p className="font-semibold text-[#173C58]">Observed Signals</p>
                      <p className="font-mono-tabular text-[#6F899D]">
                        {session.creatorDna.learnedPreferences.learnedFromSignals.acceptedCandidates} accepted ·{' '}
                        {session.creatorDna.learnedPreferences.learnedFromSignals.dismissedCandidates} dismissed ·{' '}
                        {session.creatorDna.learnedPreferences.learnedFromSignals.usefulFeedbackCount} useful
                      </p>
                    </div>
                    <div className="p-3 rounded-xl bg-[#F8FCFF] border border-[#399FE2]/12 space-y-1">
                      <p className="font-semibold text-[#173C58]">Preferred Categories</p>
                      <p className="text-[#6F899D]">
                        {session.creatorDna.learnedPreferences.topPerformingCategories.length > 0
                          ? session.creatorDna.learnedPreferences.topPerformingCategories.join(', ')
                          : 'No category bias yet'}
                      </p>
                    </div>
                    <div className="p-3 rounded-xl bg-[#F8FCFF] border border-[#399FE2]/12 space-y-1">
                      <p className="font-semibold text-[#173C58]">Preferred Duration &amp; Presets</p>
                      <p className="font-mono-tabular text-[#6F899D]">
                        {session.creatorDna.learnedPreferences.preferredDurationRange
                          ? `${session.creatorDna.learnedPreferences.preferredDurationRange.minSeconds}–${session.creatorDna.learnedPreferences.preferredDurationRange.maxSeconds}s`
                          : 'Default window'}
                        {session.creatorDna.learnedPreferences.preferredPresets.length > 0
                          ? ` · ${session.creatorDna.learnedPreferences.preferredPresets.join(', ')}`
                          : ''}
                      </p>
                    </div>
                    <div className="p-3 rounded-xl bg-[#F8FCFF] border border-[#399FE2]/12 space-y-1">
                      <p className="font-semibold text-[#173C58]">Hook Notes</p>
                      <p className="text-[#6F899D]">
                        {session.creatorDna.learnedPreferences.hookNotes.length > 0
                          ? session.creatorDna.learnedPreferences.hookNotes.join(' ')
                          : 'Waiting for feedback signals'}
                      </p>
                    </div>
                  </div>
                ) : (
                  <p className="text-xs text-[#6F899D]">
                    No adaptive patterns learned yet. Accept or rate candidate clips, then click &ldquo;Learn from Workspace Activity&rdquo;.
                  </p>
                )}
              </div>
            </GlassSurface>
          )}

          {/* ROUTE 7: CONNECTED ACCOUNTS */}
          {route === '/app/accounts' && (
            <PublishingAndAccountsView
              view="accounts"
              clips={clips}
              realtimeTick={realtimeTick}
              onRefresh={refreshAll}
              onNavigate={onNavigate}
              onError={setActionError}
              onNotice={setActionNotice}
            />
          )}

          {/* ROUTE 8: AUTOPILOT */}
          {route === '/app/autopilot' && (
            <AnalyticsAndAutopilotView
              view="autopilot"
              telemetryUsage={telemetry?.usage}
              telemetryOverview={telemetry?.overviewStats}
              realtimeTick={realtimeTick}
              onRefresh={refreshAll}
              onNavigate={onNavigate}
              onError={setActionError}
              onNotice={setActionNotice}
            />
          )}

          {/* ROUTE 9: BILLING */}
          {route === '/app/billing' && (
            <BillingAndEntitlementsView
              realtimeTick={realtimeTick}
              onRefresh={refreshAll}
              onError={setActionError}
              onNotice={setActionNotice}
            />
          )}

          {/* ROUTE 10: SETTINGS */}
          {route === '/app/settings' && (
            <div className="space-y-6">
              <div className="grid md:grid-cols-2 gap-6">
                <GlassSurface className="p-6 space-y-4">
                  <h3 className="font-display text-base font-semibold text-[#173C58]">
                    Account &amp; Verification
                  </h3>
                  <div className="space-y-2 text-sm">
                    <div className="flex justify-between">
                      <span className="text-[#6F899D]">Email</span>
                      <span className="text-[#173C58] font-medium">{session?.user.email}</span>
                    </div>
                    <div className="flex justify-between">
                      <span className="text-[#6F899D]">Verification status</span>
                      <StatusLabel
                        status={session?.user.emailVerified ? 'completed' : 'queued'}
                        label={session?.user.emailVerified ? 'Verified' : 'Pending verification'}
                      />
                    </div>
                  </div>
                  {!session?.user.emailVerified && (
                    <GlassButton
                      size="sm"
                      variant="secondary"
                      onClick={async () => {
                        try {
                          const res = await apiRequest<{ message: string }>(
                            '/api/auth/resend-verification',
                            { method: 'POST' }
                          );
                          setActionNotice(res.message);
                        } catch (err: any) {
                          setActionError(err.message);
                        }
                      }}
                    >
                      Resend verification email
                    </GlassButton>
                  )}
                </GlassSurface>

                <GlassSurface className="p-6 space-y-4">
                  <h3 className="font-display text-base font-semibold text-[#173C58]">
                    Active Workspace
                  </h3>
                  <div className="space-y-2 text-sm">
                    <div className="flex justify-between">
                      <span className="text-[#6F899D]">Workspace name</span>
                      <span className="font-medium text-[#173C58]">{session?.workspace.name}</span>
                    </div>
                    <div className="flex justify-between">
                      <span className="text-[#6F899D]">Plan tier</span>
                      <span className="font-medium text-[#173C58] capitalize">
                        {telemetry?.subscription.plan_tier || 'free'}
                      </span>
                    </div>
                  </div>
                  <GlassButton size="sm" variant="secondary" onClick={() => setNewWorkspaceOpen(true)}>
                    <Plus className="h-3.5 w-3.5" /> Create workspace
                  </GlassButton>
                </GlassSurface>
              </div>

              {/* Active Sessions & Security */}
              <GlassSurface className="p-6 space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div>
                    <h3 className="font-display text-base font-semibold text-[#173C58] flex items-center gap-2">
                      <KeyRound className="h-4 w-4 text-[#399FE2]" /> Active Sessions &amp; Security
                    </h3>
                    <p className="text-xs text-[#6F899D]">
                      HttpOnly cookie sessions scoped to your account. Revoke individual devices or sign out everywhere.
                    </p>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <GlassButton
                      size="sm"
                      variant="secondary"
                      loading={signingOutSessions}
                      onClick={() => void handleSignOutAllSessions(true)}
                    >
                      Sign out other devices
                    </GlassButton>
                    <GlassButton
                      size="sm"
                      variant="ghost"
                      loading={signingOutSessions}
                      onClick={() => void handleSignOutAllSessions(false)}
                    >
                      Sign out everywhere
                    </GlassButton>
                  </div>
                </div>
                <div className="divide-y divide-[#399FE2]/10 text-xs">
                  {sessionsList.length === 0 ? (
                    <p className="py-3 text-[#6F899D]">No active sessions loaded.</p>
                  ) : (
                    sessionsList.map((sess) => (
                      <div key={sess.id} className="py-3 flex flex-wrap items-center justify-between gap-3">
                        <div className="space-y-0.5 min-w-0">
                          <p className="font-medium text-[#173C58] truncate">
                            {sess.userAgent || 'Browser / API Client'}
                            {sess.isCurrent ? ' · Current session' : ''}
                          </p>
                          <p className="font-mono-tabular text-[#6F899D]">
                            IP: {sess.ipAddress || 'unknown'} · Expires {new Date(sess.expiresAt).toLocaleDateString()}
                          </p>
                        </div>
                        {!sess.isCurrent && (
                          <GlassButton
                            size="sm"
                            variant="ghost"
                            loading={revokingSessionId === sess.id}
                            onClick={() => void handleRevokeSession(sess.id)}
                          >
                            Revoke
                          </GlassButton>
                        )}
                      </div>
                    ))
                  )}
                </div>
              </GlassSurface>

              {/* Privacy, Retention & Data Portability */}
              <GlassSurface className="p-6 space-y-5">
                <div className="flex flex-wrap items-center justify-between gap-3 pb-3 border-b border-[#399FE2]/12">
                  <div>
                    <h3 className="font-display text-base font-semibold text-[#173C58] flex items-center gap-2">
                      <ShieldCheck className="h-4 w-4 text-[#399FE2]" /> Privacy, Retention &amp; Data Rights
                    </h3>
                    <p className="text-xs text-[#6F899D]">
                      Configure media retention windows, export workspace data (excluding secrets/tokens), or permanently delete records.
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => onNavigate('/legal')}
                    className="text-xs font-medium text-[#399FE2] hover:underline cursor-pointer"
                  >
                    Privacy Policy &amp; DMCA Notice
                  </button>
                </div>

                <div className="grid md:grid-cols-2 gap-6">
                  <div className="space-y-3">
                    <label className="block text-xs font-semibold text-[#173C58]">
                      Automated source &amp; render retention period
                    </label>
                    <div className="flex items-center gap-2">
                      <select
                        value={retentionDays}
                        onChange={(e) => setRetentionDays(Number(e.target.value))}
                        aria-label="Data retention period"
                        className="rounded-xl bg-white/85 px-3 py-2 text-xs font-medium text-[#173C58] border border-[#399FE2]/20 focus:outline-none focus:border-[#399FE2]"
                      >
                        <option value={7}>7 days</option>
                        <option value={30}>30 days</option>
                        <option value={90}>90 days</option>
                        <option value={180}>180 days</option>
                        <option value={365}>365 days (1 year)</option>
                        <option value={730}>730 days (2 years)</option>
                      </select>
                      <GlassButton
                        size="sm"
                        variant="secondary"
                        loading={savingRetention}
                        onClick={() => void handleSaveRetention()}
                      >
                        Save retention
                      </GlassButton>
                    </div>
                  </div>

                  <div className="space-y-3">
                    <p className="text-xs font-semibold text-[#173C58]">Data portability</p>
                    <GlassButton
                      size="sm"
                      variant="secondary"
                      loading={exportingPrivacy}
                      onClick={() => void handleExportPrivacyBundle()}
                    >
                      <Download className="h-3.5 w-3.5" /> Export Workspace Data (JSON)
                    </GlassButton>
                  </div>
                </div>

                <div className="pt-4 border-t border-red-200/70 flex flex-wrap items-center justify-between gap-4">
                  <div className="space-y-2">
                    <p className="text-xs font-semibold text-red-700">Danger zone</p>
                    <p className="text-xs text-[#6F899D]">
                      Workspace deletion removes all projects, videos, clips, and derived files. Account deletion removes all owned workspaces and credentials.
                    </p>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    {confirmDeleteWorkspace ? (
                      <div className="flex items-center gap-2 p-2 rounded-xl bg-red-50 border border-red-200">
                        <span className="text-xs font-medium text-red-700">Delete workspace?</span>
                        <GlassButton
                          size="sm"
                          variant="danger"
                          loading={deletingWorkspace}
                          onClick={() => void handleDeleteWorkspace()}
                        >
                          Confirm
                        </GlassButton>
                        <GlassButton
                          size="sm"
                          variant="ghost"
                          onClick={() => setConfirmDeleteWorkspace(false)}
                        >
                          Cancel
                        </GlassButton>
                      </div>
                    ) : (
                      <GlassButton
                        size="sm"
                        variant="ghost"
                        className="text-red-600 hover:bg-red-50"
                        onClick={() => setConfirmDeleteWorkspace(true)}
                      >
                        <Trash2 className="h-3.5 w-3.5" /> Delete Current Workspace
                      </GlassButton>
                    )}

                    <GlassButton
                      size="sm"
                      variant="danger"
                      onClick={() => {
                        setDeleteAccountInput('');
                        setConfirmDeleteAccountOpen(true);
                      }}
                    >
                      <Trash2 className="h-3.5 w-3.5" /> Delete Account Permanently
                    </GlassButton>
                  </div>
                </div>
              </GlassSurface>

              {/* System Operations & Backup Verification */}
              {opsHealth && (
                <GlassSurface className="p-6 space-y-4">
                  <div className="flex flex-wrap items-center justify-between gap-3 pb-3 border-b border-[#399FE2]/12">
                    <div>
                      <h3 className="font-display text-base font-semibold text-[#173C58] flex items-center gap-2">
                        <HardDrive className="h-4 w-4 text-[#399FE2]" /> System Operations &amp; Backup Verification
                      </h3>
                      <p className="text-xs text-[#6F899D]">
                        Database readiness, render concurrency, HTTP latency metrics, workspace AI cost cap, and SQLite backup checks.
                      </p>
                    </div>
                    <div className="flex items-center gap-2">
                      <GlassButton
                        size="sm"
                        variant="ghost"
                        loading={loadingOps}
                        onClick={() => void loadSettingsPanels()}
                      >
                        <RefreshCw className="h-3.5 w-3.5" /> Refresh
                      </GlassButton>
                      <GlassButton
                        size="sm"
                        variant="secondary"
                        loading={backingUp}
                        onClick={() => void handleBackupVerify()}
                      >
                        Create &amp; Verify SQLite Backup
                      </GlassButton>
                    </div>
                  </div>

                  <div className="grid sm:grid-cols-2 lg:grid-cols-4 gap-3 text-xs">
                    <div className="p-3 rounded-xl bg-[#F8FCFF] border border-[#399FE2]/12 space-y-1">
                      <p className="font-semibold text-[#173C58]">Database &amp; Readiness</p>
                      <p className="font-mono-tabular text-[#6F899D]">
                        {opsHealth.database.ok ? 'OK' : 'DEGRADED'} · {opsHealth.database.latencyMs}ms · Uptime{' '}
                        {opsHealth.uptimeSeconds}s
                      </p>
                    </div>
                    <div className="p-3 rounded-xl bg-[#F8FCFF] border border-[#399FE2]/12 space-y-1">
                      <p className="font-semibold text-[#173C58]">Worker Queue</p>
                      <p className="font-mono-tabular text-[#6F899D]">
                        {opsHealth.queue.activeWorkers}/{opsHealth.queue.maxRenderConcurrency} active ·{' '}
                        {opsHealth.queue.queued} queued · {opsHealth.queue.deadLetter} DLQ
                      </p>
                    </div>
                    <div className="p-3 rounded-xl bg-[#F8FCFF] border border-[#399FE2]/12 space-y-1">
                      <p className="font-semibold text-[#173C58]">HTTP &amp; Latency</p>
                      <p className="font-mono-tabular text-[#6F899D]">
                        {opsHealth.httpMetrics.totalRequests} reqs · p95 {opsHealth.httpMetrics.p95LatencyMs}ms ·{' '}
                        {opsHealth.httpMetrics.status5xx} 5xx
                      </p>
                    </div>
                    <div className="p-3 rounded-xl bg-[#F8FCFF] border border-[#399FE2]/12 space-y-1">
                      <p className="font-semibold text-[#173C58]">Daily AI Budget</p>
                      <p className="font-mono-tabular text-[#6F899D]">
                        ${opsHealth.aiUsage.workspaceDailyCostUsd.toFixed(4)} / $
                        {opsHealth.aiUsage.workspaceDailyLimitUsd.toFixed(2)} ({opsHealth.aiUsage.workspaceTotalCalls}{' '}
                        calls)
                      </p>
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center justify-between gap-3 text-xs text-[#6F899D]">
                    <span className="font-mono-tabular">
                      Uploads disk usage: {formatBytes(opsHealth.storage.uploadsBytes)} · Verified backups:{' '}
                      {opsHealth.storage.backupsCount}
                      {opsHealth.storage.lastBackupVerifiedAt
                        ? ` (last check: ${opsHealth.storage.lastBackupIntegrityOk ? 'integrity ok' : 'failed'} at ${new Date(
                            opsHealth.storage.lastBackupVerifiedAt
                          ).toLocaleTimeString()})`
                        : ''}
                    </span>
                    {backupResult && (
                      <span className="font-mono-tabular text-[#173C58]">
                        Snapshot: {backupResult.backupFileName} ({backupResult.integrityCheck})
                      </span>
                    )}
                  </div>

                  {opsHealth.alerts.length > 0 && (
                    <div className="pt-2 border-t border-[#399FE2]/12 space-y-1.5 text-xs">
                      <p className="font-semibold text-[#173C58]">Recent System Alerts</p>
                      {opsHealth.alerts.slice(0, 5).map((al) => (
                        <div key={al.id} className="flex items-center justify-between gap-2 text-[#6F899D]">
                          <span>
                            [{al.severity.toUpperCase()}] {al.title} — {al.message}
                          </span>
                          <span className="font-mono-tabular shrink-0">
                            {new Date(al.createdAt).toLocaleTimeString()}
                          </span>
                        </div>
                      ))}
                    </div>
                  )}
                </GlassSurface>
              )}

              <GlassSurface className="p-6 space-y-4">
                <h3 className="font-display text-base font-semibold text-[#173C58]">
                  External Integration Status
                </h3>
                <div className="divide-y divide-[#399FE2]/10">
                  {capabilities.map((cap) => (
                    <div
                      key={cap.key}
                      className="py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-sm"
                    >
                      <div>
                        <p className="font-medium text-[#173C58]">{cap.name}</p>
                        <p className="text-xs text-[#6F899D]">{cap.detail}</p>
                      </div>
                      <StatusLabel
                        status={cap.configured ? 'active' : 'not_configured'}
                        label={cap.statusLabel}
                      />
                    </div>
                  ))}
                </div>
              </GlassSurface>

              <GlassSurface className="p-6 space-y-3">
                <h3 className="font-display text-base font-semibold text-[#173C58]">
                  Workspace Audit Log
                </h3>
                <div className="divide-y divide-[#399FE2]/10 text-xs">
                  {(telemetry?.auditLogs || []).map((log) => (
                    <div key={log.id} className="py-2.5 flex items-center justify-between gap-4">
                      <span className="font-mono-tabular text-[#173C58]">{log.action}</span>
                      <span className="font-mono-tabular text-[#6F899D]">
                        {new Date(log.created_at).toLocaleString()}
                      </span>
                    </div>
                  ))}
                </div>
              </GlassSurface>
            </div>
          )}
        </main>
      </div>

      {/* Create Project Modal */}
      <GlassModal
        open={newProjectOpen}
        onClose={() => setNewProjectOpen(false)}
        title="Create new project"
        description="Start a workspace for a long-form recording, podcast episode, or lecture."
      >
        <form onSubmit={handleCreateProject} className="space-y-4">
          <GlassInput
            label="Project title"
            required
            placeholder="Episode 42 — Building Calm Products"
            value={newProjectTitle}
            onChange={(e) => setNewProjectTitle(e.target.value)}
          />
          <GlassTextarea
            label="Notes (optional)"
            rows={2}
            placeholder="Target campaign or episode context"
            value={newProjectDesc}
            onChange={(e) => setNewProjectDesc(e.target.value)}
          />
          <div className="flex justify-end gap-2 pt-2">
            <GlassButton variant="ghost" onClick={() => setNewProjectOpen(false)}>
              Cancel
            </GlassButton>
            <GlassButton type="submit" loading={creatingProject}>
              Create project
            </GlassButton>
          </div>
        </form>
      </GlassModal>

      {/* Create Workspace Modal */}
      <GlassModal
        open={newWorkspaceOpen}
        onClose={() => setNewWorkspaceOpen(false)}
        title="Create new workspace"
        description="Separate brand shows, client podcasts, or agency channels into dedicated workspaces."
      >
        <form onSubmit={handleCreateWorkspace} className="space-y-4">
          <GlassInput
            label="Workspace name"
            required
            placeholder="Founders Podcast Studio"
            value={newWorkspaceName}
            onChange={(e) => setNewWorkspaceName(e.target.value)}
          />
          <div className="flex justify-end gap-2 pt-2">
            <GlassButton variant="ghost" onClick={() => setNewWorkspaceOpen(false)}>
              Cancel
            </GlassButton>
            <GlassButton type="submit" loading={creatingWorkspace}>
              Create workspace
            </GlassButton>
          </div>
        </form>
      </GlassModal>
      {/* Delete Account Confirmation Modal */}
      <GlassModal
        open={confirmDeleteAccountOpen}
        onClose={() => setConfirmDeleteAccountOpen(false)}
        title="Delete account permanently"
        description="This permanently removes your account, owned workspaces, source videos, rendered clips, and OAuth credentials."
      >
        <form onSubmit={handleDeleteAccount} className="space-y-4">
          <GlassInput
            label="Type DELETE to confirm"
            required
            placeholder="DELETE"
            value={deleteAccountInput}
            onChange={(e) => setDeleteAccountInput(e.target.value)}
          />
          <div className="flex justify-end gap-2 pt-2">
            <GlassButton variant="ghost" onClick={() => setConfirmDeleteAccountOpen(false)}>
              Cancel
            </GlassButton>
            <GlassButton
              type="submit"
              variant="danger"
              loading={deletingAccount}
              disabled={deleteAccountInput.trim() !== 'DELETE'}
            >
              Delete Account Permanently
            </GlassButton>
          </div>
        </form>
      </GlassModal>
    </div>
  );
}
