import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Ban,
  Calendar as CalendarIcon,
  ChevronLeft,
  ChevronRight,
  Copy,
  Download,
  ExternalLink,
  Link2,
  Package,
  Plus,
  RefreshCw,
  Send,
  Trash2,
  Unlink,
} from 'lucide-react';
import { apiRequest } from '../../lib/api.ts';
import type { AppRoute } from '../../pages/MarketingPage.tsx';
import type {
  ClipRecord,
  PlatformCapabilitySpec,
  PublishedPostRecord,
  ScheduledPostRecord,
  SocialAccountRecord,
  SocialPlatformKey,
} from '../../types/loop.ts';
import {
  GlassButton,
  GlassInput,
  GlassModal,
  GlassSurface,
  GlassTextarea,
  StatusLabel,
} from '../ui/Glass.tsx';

interface PlatformMeta {
  key: SocialPlatformKey;
  displayName: string;
  apiName: string;
  configured: boolean;
  requiredEnvVars: string[];
  approvalNote: string;
  supportsDirectPublish: boolean;
  scopes: string[];
}

interface ExportKitPayload {
  clipId: string;
  title: string;
  description: string;
  suggestedHashtags: string;
  aspectRatio: string;
  mp4DownloadUrl: string | null;
}

const PLATFORM_LABELS: Record<SocialPlatformKey, string> = {
  youtube: 'YouTube Shorts',
  instagram: 'Instagram Reels',
  tiktok: 'TikTok',
  linkedin: 'LinkedIn',
  facebook: 'Facebook Reels',
};

const ALL_PLATFORMS: SocialPlatformKey[] = ['youtube', 'instagram', 'tiktok', 'linkedin', 'facebook'];

function toLocalDateKey(date: Date): string {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function defaultScheduleDateTime(): string {
  const d = new Date(Date.now() + 1000 * 60 * 60 * 3);
  d.setMinutes(0, 0, 0);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  const hh = String(d.getHours()).padStart(2, '0');
  const mm = String(d.getMinutes()).padStart(2, '0');
  return `${y}-${m}-${day}T${hh}:${mm}`;
}

export function PublishingAndAccountsView({
  view,
  clips,
  realtimeTick = 0,
  onRefresh,
  onNavigate,
  onError,
  onNotice,
}: {
  view: 'calendar' | 'accounts';
  clips: ClipRecord[];
  realtimeTick?: number;
  onRefresh: () => Promise<void>;
  onNavigate: (route: AppRoute) => void;
  onError: (msg: string | null) => void;
  onNotice: (msg: string | null) => void;
}) {
  const [platforms, setPlatforms] = useState<PlatformMeta[]>([]);
  const [capabilities, setCapabilities] = useState<PlatformCapabilitySpec[]>([]);
  const [accounts, setAccounts] = useState<SocialAccountRecord[]>([]);
  const [callbackBaseUrl, setCallbackBaseUrl] = useState<string>('');
  const [scheduledPosts, setScheduledPosts] = useState<ScheduledPostRecord[]>([]);
  const [publishedPosts, setPublishedPosts] = useState<PublishedPostRecord[]>([]);
  const [loading, setLoading] = useState(true);

  const [calendarMode, setCalendarMode] = useState<'week' | 'month'>('week');
  const [anchorDate, setAnchorDate] = useState<Date>(() => new Date());
  const [platformFilter, setPlatformFilter] = useState<string>('all');
  const [statusFilter, setStatusFilter] = useState<string>('all');

  const [composerOpen, setComposerOpen] = useState(false);
  const [editingPostId, setEditingPostId] = useState<string | null>(null);
  const [selectedClipId, setSelectedClipId] = useState<string>('');
  const [selectedPlatform, setSelectedPlatform] = useState<SocialPlatformKey>('youtube');
  const [selectedAccountId, setSelectedAccountId] = useState<string>('');
  const [postTitle, setPostTitle] = useState('');
  const [postDesc, setPostDesc] = useState('');
  const [postHashtags, setPostHashtags] = useState('#shorts #loop');
  const [postScheduledFor, setPostScheduledFor] = useState(defaultScheduleDateTime);
  const [submittingPost, setSubmittingPost] = useState(false);

  const [exportKitOpen, setExportKitOpen] = useState(false);
  const [exportKit, setExportKit] = useState<ExportKitPayload | null>(null);
  const [loadingExportKit, setLoadingExportKit] = useState(false);

  const [busyAccountId, setBusyAccountId] = useState<string | null>(null);
  const [confirmDeleteAccountId, setConfirmDeleteAccountId] = useState<string | null>(null);
  const [connectingPlatform, setConnectingPlatform] = useState<string | null>(null);

  const loadDistributionData = useCallback(async () => {
    try {
      const [platRes, postsRes] = await Promise.all([
        apiRequest<{
          platforms: PlatformMeta[];
          capabilities?: PlatformCapabilitySpec[];
          accounts: SocialAccountRecord[];
          callbackBaseUrl: string;
        }>('/api/social/platforms'),
        apiRequest<{
          scheduledPosts: ScheduledPostRecord[];
          publishedPosts: PublishedPostRecord[];
        }>('/api/distribution/posts'),
      ]);
      setPlatforms(platRes.platforms);
      setCapabilities(platRes.capabilities || []);
      setAccounts(platRes.accounts);
      setCallbackBaseUrl(platRes.callbackBaseUrl);
      setScheduledPosts(postsRes.scheduledPosts);
      setPublishedPosts(postsRes.publishedPosts);
    } catch (err: any) {
      onError(err.message || 'Unable to load social distribution state.');
    } finally {
      setLoading(false);
    }
  }, [onError]);

  useEffect(() => {
    void loadDistributionData();
  }, [loadDistributionData, realtimeTick]);

  useEffect(() => {
    if (!selectedClipId && clips.length > 0) {
      const firstRendered = clips.find((c) => c.status === 'rendered') || clips[0];
      setSelectedClipId(firstRendered.id);
      setPostTitle(firstRendered.title);
      setPostDesc(firstRendered.description || '');
    }
  }, [clips, selectedClipId]);

  const connectedAccountsForPlatform = useMemo(
    () => accounts.filter((a) => a.platform === selectedPlatform && a.connectionStatus === 'connected'),
    [accounts, selectedPlatform]
  );

  useEffect(() => {
    if (connectedAccountsForPlatform.length > 0) {
      setSelectedAccountId(connectedAccountsForPlatform[0].id);
    } else {
      setSelectedAccountId('');
    }
  }, [connectedAccountsForPlatform]);

  // Listen for 3P OAuth popup completion messages
  useEffect(() => {
    const handleMessage = (event: MessageEvent) => {
      if (
        event.origin !== window.location.origin &&
        !event.origin.includes('.run.app') &&
        !event.origin.includes('localhost')
      ) {
        return;
      }
      if (event.data?.type === 'OAUTH_AUTH_SUCCESS') {
        setConnectingPlatform(null);
        onNotice(`Connected ${PLATFORM_LABELS[event.data.platform as SocialPlatformKey] || event.data.platform} (${event.data.handle || 'authorized'}).`);
        void loadDistributionData();
        void onRefresh();
      } else if (event.data?.type === 'OAUTH_AUTH_ERROR') {
        setConnectingPlatform(null);
        onError(event.data.error || 'OAuth authorization was cancelled or failed.');
      }
    };
    window.addEventListener('message', handleMessage);
    return () => window.removeEventListener('message', handleMessage);
  }, [loadDistributionData, onError, onNotice, onRefresh]);

  const startOAuthConnection = async (platform: SocialPlatformKey) => {
    onError(null);
    onNotice(null);
    setConnectingPlatform(platform);
    try {
      const res = await apiRequest<{ url: string; callbackUrl: string }>(
        `/api/social/oauth/url/${encodeURIComponent(platform)}`
      );
      const popup = window.open(res.url, 'loop_oauth_popup', 'width=600,height=700,noopener=no');
      if (!popup) {
        setConnectingPlatform(null);
        onError('Popup window was blocked by your browser. Please allow popups for OAuth authorization.');
      }
    } catch (err: any) {
      setConnectingPlatform(null);
      onError(err.message || `Unable to initiate ${platform} OAuth.`);
    }
  };

  const handleDisconnect = async (accountId: string) => {
    setBusyAccountId(accountId);
    onError(null);
    try {
      await apiRequest(`/api/social/accounts/${accountId}/disconnect`, { method: 'POST' });
      onNotice('Social account disconnected and encrypted tokens cleared.');
      await loadDistributionData();
      await onRefresh();
    } catch (err: any) {
      onError(err.message);
    } finally {
      setBusyAccountId(null);
    }
  };

  const handleHardDeleteAccount = async (accountId: string) => {
    setBusyAccountId(accountId);
    onError(null);
    try {
      await apiRequest(`/api/social/accounts/${accountId}`, { method: 'DELETE' });
      setConfirmDeleteAccountId(null);
      onNotice('Connected social account record and tokens permanently deleted.');
      await loadDistributionData();
      await onRefresh();
    } catch (err: any) {
      onError(err?.message || 'Unable to delete social account.');
    } finally {
      setBusyAccountId(null);
    }
  };

  const handleRefreshToken = async (accountId: string) => {
    setBusyAccountId(accountId);
    onError(null);
    try {
      await apiRequest(`/api/social/accounts/${accountId}/refresh`, { method: 'POST' });
      onNotice('OAuth access token refreshed.');
      await loadDistributionData();
    } catch (err: any) {
      onError(err.message);
      await loadDistributionData();
    } finally {
      setBusyAccountId(null);
    }
  };

  const openNewComposer = (clip?: ClipRecord) => {
    setEditingPostId(null);
    const chosen = clip || clips.find((c) => c.status === 'rendered') || clips[0];
    if (chosen) {
      setSelectedClipId(chosen.id);
      setPostTitle(chosen.title);
      setPostDesc(chosen.description || '');
    }
    setPostHashtags('#shorts #loop');
    setPostScheduledFor(defaultScheduleDateTime());
    setComposerOpen(true);
  };

  const openEditPost = (post: ScheduledPostRecord) => {
    setEditingPostId(post.id);
    setSelectedClipId(post.clipId);
    setSelectedPlatform(post.platform);
    setSelectedAccountId(post.socialAccountId || '');
    setPostTitle(post.title);
    setPostDesc(post.description || '');
    setPostHashtags(post.hashtags || '');
    const d = new Date(post.scheduledFor);
    if (!Number.isNaN(d.getTime())) {
      const y = d.getFullYear();
      const m = String(d.getMonth() + 1).padStart(2, '0');
      const day = String(d.getDate()).padStart(2, '0');
      const hh = String(d.getHours()).padStart(2, '0');
      const mm = String(d.getMinutes()).padStart(2, '0');
      setPostScheduledFor(`${y}-${m}-${day}T${hh}:${mm}`);
    }
    setComposerOpen(true);
  };

  const handleSubmitPost = async (mode: 'draft' | 'schedule' | 'publish_now') => {
    if (!selectedClipId) {
      onError('Select a Studio clip first.');
      return;
    }
    if (!postTitle.trim()) {
      onError('Post title is required.');
      return;
    }
    setSubmittingPost(true);
    onError(null);
    try {
      const isoTime = new Date(postScheduledFor).toISOString();
      if (editingPostId && mode !== 'publish_now') {
        await apiRequest(`/api/distribution/posts/${editingPostId}`, {
          method: 'PATCH',
          body: {
            title: postTitle.trim(),
            description: postDesc,
            hashtags: postHashtags,
            scheduledFor: isoTime,
            status: mode === 'draft' ? 'draft' : 'scheduled',
          },
        });
        onNotice(mode === 'draft' ? 'Draft updated.' : 'Scheduled slot updated.');
      } else {
        const res = await apiRequest<{ post: ScheduledPostRecord }>('/api/distribution/posts', {
          method: 'POST',
          body: {
            clipId: selectedClipId,
            platform: selectedPlatform,
            socialAccountId: selectedAccountId || null,
            title: postTitle.trim(),
            description: postDesc,
            hashtags: postHashtags,
            scheduledFor: isoTime,
            mode,
          },
        });
        onNotice(
          mode === 'publish_now'
            ? `Publish job queued for "${res.post.title}".`
            : mode === 'schedule'
              ? `Post scheduled for ${new Date(res.post.scheduledFor).toLocaleString()}.`
              : `Draft "${res.post.title}" saved to Publishing Calendar.`
        );
      }
      setComposerOpen(false);
      await loadDistributionData();
      await onRefresh();
    } catch (err: any) {
      onError(err.message || 'Unable to save post.');
    } finally {
      setSubmittingPost(false);
    }
  };

  const handlePublishNow = async (postId: string) => {
    onError(null);
    try {
      await apiRequest(`/api/distribution/posts/${postId}/publish-now`, { method: 'POST' });
      onNotice('Publishing job queued with idempotency protection.');
      await loadDistributionData();
      await onRefresh();
    } catch (err: any) {
      onError(err.message || 'Unable to trigger publish.');
    }
  };

  const handleDeletePost = async (postId: string) => {
    onError(null);
    try {
      await apiRequest(`/api/distribution/posts/${postId}`, { method: 'DELETE' });
      onNotice('Post removed from Publishing Calendar.');
      await loadDistributionData();
      await onRefresh();
    } catch (err: any) {
      onError(err.message);
    }
  };

  const handleCancelScheduledPost = async (postId: string) => {
    onError(null);
    try {
      await apiRequest(`/api/distribution/posts/${postId}/cancel`, { method: 'POST' });
      onNotice('Scheduled post cancelled.');
      await loadDistributionData();
      await onRefresh();
    } catch (err: any) {
      onError(err.message || 'Unable to cancel scheduled post.');
    }
  };

  const handleOpenExportKit = async (clipId: string) => {
    setLoadingExportKit(true);
    setExportKitOpen(true);
    setExportKit(null);
    onError(null);
    try {
      const kit = await apiRequest<ExportKitPayload>(`/api/distribution/export-bundle/${clipId}`);
      setExportKit(kit);
    } catch (err: any) {
      setExportKitOpen(false);
      onError(err.message || 'Unable to generate Manual Export Kit.');
    } finally {
      setLoadingExportKit(false);
    }
  };

  const filteredScheduled = useMemo(() => {
    return scheduledPosts.filter((p) => {
      if (platformFilter !== 'all' && p.platform !== platformFilter) return false;
      if (statusFilter !== 'all' && p.status !== statusFilter) return false;
      return true;
    });
  }, [scheduledPosts, platformFilter, statusFilter]);

  const filteredPublished = useMemo(() => {
    if (statusFilter !== 'all' && statusFilter !== 'published') return [];
    return publishedPosts.filter((p) => platformFilter === 'all' || p.platform === platformFilter);
  }, [publishedPosts, platformFilter, statusFilter]);

  // Calendar grid computation
  const calendarDays = useMemo(() => {
    const start = new Date(anchorDate);
    start.setHours(0, 0, 0, 0);
    if (calendarMode === 'week') {
      const day = start.getDay();
      start.setDate(start.getDate() - day);
      return Array.from({ length: 7 }, (_, i) => {
        const d = new Date(start);
        d.setDate(start.getDate() + i);
        return d;
      });
    }
    const firstOfMonth = new Date(start.getFullYear(), start.getMonth(), 1);
    const offset = firstOfMonth.getDay();
    const gridStart = new Date(firstOfMonth);
    gridStart.setDate(firstOfMonth.getDate() - offset);
    return Array.from({ length: 35 }, (_, i) => {
      const d = new Date(gridStart);
      d.setDate(gridStart.getDate() + i);
      return d;
    });
  }, [anchorDate, calendarMode]);

  const postsByDate = useMemo(() => {
    const map = new Map<
      string,
      Array<{ id: string; title: string; platform: SocialPlatformKey; status: string; time: string }>
    >();
    for (const sp of filteredScheduled) {
      if (sp.status === 'published') continue;
      const d = new Date(sp.scheduledFor);
      if (Number.isNaN(d.getTime())) continue;
      const key = toLocalDateKey(d);
      const list = map.get(key) || [];
      list.push({
        id: sp.id,
        title: sp.title,
        platform: sp.platform,
        status: sp.status,
        time: d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
      });
      map.set(key, list);
    }
    for (const pp of filteredPublished) {
      const d = new Date(pp.publishedAt);
      if (Number.isNaN(d.getTime())) continue;
      const key = toLocalDateKey(d);
      const list = map.get(key) || [];
      list.push({
        id: pp.id,
        title: pp.clipTitle || 'Published clip',
        platform: pp.platform,
        status: 'published',
        time: d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
      });
      map.set(key, list);
    }
    return map;
  }, [filteredScheduled, filteredPublished]);

  if (view === 'accounts') {
    return (
      <div className="space-y-6">
        <GlassSurface className="p-6 flex flex-wrap items-center justify-between gap-4">
          <div className="space-y-1">
            <h2 className="font-display text-xl font-bold text-[#173C58]">Connected Social Accounts</h2>
            <p className="text-sm text-[#6F899D]">
              Official OAuth 2.0 integrations only. Tokens are encrypted with AES-256-GCM at rest. No
              unofficial scraping or browser automation is used.
            </p>
          </div>
          <GlassButton size="sm" variant="secondary" onClick={() => onNavigate('/app/calendar')}>
            Open Publishing Calendar
          </GlassButton>
        </GlassSurface>

        {/* Connected Accounts List */}
        {accounts.length > 0 && (
          <GlassSurface className="p-6 space-y-4">
            <h3 className="font-display text-base font-semibold text-[#173C58]">
              Workspace Channels ({accounts.length})
            </h3>
            <div className="divide-y divide-[#399FE2]/12">
              {accounts.map((acc) => (
                <div
                  key={acc.id}
                  className="py-4 flex flex-col sm:flex-row sm:items-center justify-between gap-4"
                >
                  <div className="space-y-1">
                    <div className="flex flex-wrap items-center gap-3">
                      <span className="font-display text-sm font-semibold text-[#173C58]">
                        {PLATFORM_LABELS[acc.platform]} · {acc.accountName || acc.accountHandle}
                      </span>
                      <StatusLabel status={acc.connectionStatus} />
                    </div>
                    <p className="font-mono-tabular text-xs text-[#6F899D]">
                      Handle: {acc.accountHandle}
                      {acc.tokenExpiresAt
                        ? ` · Token expires ${new Date(acc.tokenExpiresAt).toLocaleString()}`
                        : ''}
                    </p>
                    {acc.lastError && <p className="text-xs text-red-700">{acc.lastError}</p>}
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <GlassButton
                      size="sm"
                      variant="secondary"
                      loading={busyAccountId === acc.id}
                      onClick={() => handleRefreshToken(acc.id)}
                    >
                      <RefreshCw className="h-3.5 w-3.5" /> Refresh token
                    </GlassButton>
                    {(acc.connectionStatus === 'expired' ||
                      acc.connectionStatus === 'permission_denied' ||
                      acc.connectionStatus === 'disconnected') && (
                      <GlassButton
                        size="sm"
                        onClick={() => startOAuthConnection(acc.platform)}
                      >
                        Reauthorize
                      </GlassButton>
                    )}
                    <GlassButton
                      size="sm"
                      variant="ghost"
                      loading={busyAccountId === acc.id}
                      onClick={() => handleDisconnect(acc.id)}
                    >
                      <Unlink className="h-3.5 w-3.5" /> Disconnect
                    </GlassButton>
                    {confirmDeleteAccountId === acc.id ? (
                      <span className="inline-flex items-center gap-1.5 text-xs">
                        <GlassButton
                          size="sm"
                          variant="danger"
                          loading={busyAccountId === acc.id}
                          onClick={() => void handleHardDeleteAccount(acc.id)}
                        >
                          Confirm delete
                        </GlassButton>
                        <GlassButton
                          size="sm"
                          variant="ghost"
                          onClick={() => setConfirmDeleteAccountId(null)}
                        >
                          Cancel
                        </GlassButton>
                      </span>
                    ) : (
                      <GlassButton
                        size="sm"
                        variant="ghost"
                        aria-label={`Delete connected account ${acc.accountHandle}`}
                        onClick={() => setConfirmDeleteAccountId(acc.id)}
                      >
                        <Trash2 className="h-3.5 w-3.5 text-[#6F899D]" />
                      </GlassButton>
                    )}
                  </div>
                </div>
              ))}
            </div>
          </GlassSurface>
        )}

        {/* Platform OAuth Directory */}
        <div className="grid md:grid-cols-2 gap-4">
          {platforms.map((plat) => {
            const activeForPlatform = accounts.filter(
              (a) => a.platform === plat.key && a.connectionStatus === 'connected'
            );
            return (
              <GlassSurface key={plat.key} className="p-5 flex flex-col justify-between gap-4">
                <div className="space-y-2">
                  <div className="flex items-start justify-between gap-3">
                    <div>
                      <h3 className="font-display text-base font-semibold text-[#173C58]">
                        {plat.displayName}
                      </h3>
                      <p className="text-xs text-[#6F899D]">{plat.apiName}</p>
                    </div>
                    <StatusLabel
                      status={
                        activeForPlatform.length > 0
                          ? 'connected'
                          : plat.configured
                            ? 'ready'
                            : 'not_configured'
                      }
                      label={
                        activeForPlatform.length > 0
                          ? `${activeForPlatform.length} Connected`
                          : plat.configured
                            ? 'OAuth Ready'
                            : 'Needs Credentials'
                      }
                    />
                  </div>
                  <p className="text-xs text-[#6F899D] leading-relaxed">{plat.approvalNote}</p>
                  {(() => {
                    const spec = capabilities.find((c) => c.platform === plat.key);
                    if (!spec) return null;
                    return (
                      <div className="p-2.5 rounded-xl bg-[#F8FCFF] border border-[#399FE2]/12 text-[11px] text-[#6F899D] space-y-1">
                        <p className="font-mono-tabular text-[#173C58]">
                          Max {spec.maxDurationSeconds}s · Ratios: {spec.supportedAspectRatios.join(', ')} ·{' '}
                          {spec.pkceRequired ? 'PKCE S256' : 'OAuth 2.0'}
                        </p>
                        <p>{spec.notes}</p>
                      </div>
                    );
                  })()}
                  {callbackBaseUrl && (
                    <p className="font-mono-tabular text-[11px] text-[#6F899D] break-all">
                      Callback: {callbackBaseUrl}/{plat.key}
                    </p>
                  )}
                  {!plat.configured && (
                    <p className="font-mono-tabular text-[11px] text-[#173C58]">
                      Required env: {plat.requiredEnvVars.join(', ')}
                    </p>
                  )}
                </div>

                <div className="flex items-center justify-between gap-3 pt-2 border-t border-[#399FE2]/10">
                  <span className="text-xs text-[#6F899D]">
                    Scopes: {plat.scopes.length} requested
                  </span>
                  <GlassButton
                    size="sm"
                    variant={plat.configured ? 'primary' : 'secondary'}
                    loading={connectingPlatform === plat.key}
                    onClick={() => startOAuthConnection(plat.key)}
                  >
                    <Link2 className="h-3.5 w-3.5" />
                    {activeForPlatform.length > 0 ? 'Add another channel' : 'Connect via OAuth'}
                  </GlassButton>
                </div>
              </GlassSurface>
            );
          })}
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      {/* Header & Controls */}
      <GlassSurface className="p-6 flex flex-wrap items-center justify-between gap-4">
        <div>
          <h2 className="font-display text-xl font-bold text-[#173C58]">Publishing Calendar</h2>
          <p className="text-sm text-[#6F899D]">
            Schedule approved Studio clips, publish to authorized accounts, or export Manual Posting Kits.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2.5">
          <GlassButton size="sm" variant="secondary" onClick={() => onNavigate('/app/accounts')}>
            <Link2 className="h-3.5 w-3.5" /> Accounts ({accounts.filter((a) => a.connectionStatus === 'connected').length})
          </GlassButton>
          <GlassButton size="sm" onClick={() => openNewComposer()} disabled={clips.length === 0}>
            <Plus className="h-3.5 w-3.5" /> Schedule / Draft Post
          </GlassButton>
        </div>
      </GlassSurface>

      {/* Filters & Calendar View Switcher */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2">
          <div className="inline-flex p-1 rounded-xl bg-[#EDF8FF] border border-[#399FE2]/15">
            {(['week', 'month'] as const).map((m) => (
              <button
                key={m}
                type="button"
                onClick={() => setCalendarMode(m)}
                className={`px-3 py-1 rounded-lg text-xs font-medium capitalize cursor-pointer loop-transition ${
                  calendarMode === m ? 'bg-white text-[#173C58] shadow-sm' : 'text-[#6F899D]'
                }`}
              >
                {m}ly
              </button>
            ))}
          </div>

          <div className="inline-flex items-center gap-1">
            <GlassButton
              size="sm"
              variant="secondary"
              onClick={() => {
                const d = new Date(anchorDate);
                d.setDate(d.getDate() - (calendarMode === 'week' ? 7 : 30));
                setAnchorDate(d);
              }}
              aria-label="Previous period"
            >
              <ChevronLeft className="h-3.5 w-3.5" />
            </GlassButton>
            <GlassButton size="sm" variant="ghost" onClick={() => setAnchorDate(new Date())}>
              Today
            </GlassButton>
            <GlassButton
              size="sm"
              variant="secondary"
              onClick={() => {
                const d = new Date(anchorDate);
                d.setDate(d.getDate() + (calendarMode === 'week' ? 7 : 30));
                setAnchorDate(d);
              }}
              aria-label="Next period"
            >
              <ChevronRight className="h-3.5 w-3.5" />
            </GlassButton>
          </div>
          <span className="text-sm font-semibold text-[#173C58] ml-1">
            {anchorDate.toLocaleDateString([], { month: 'long', year: 'numeric' })}
          </span>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <select
            value={platformFilter}
            onChange={(e) => setPlatformFilter(e.target.value)}
            aria-label="Filter by platform"
            className="rounded-xl bg-white/85 px-3 py-1.5 text-xs font-medium text-[#173C58] border border-[#399FE2]/20"
          >
            <option value="all">All platforms</option>
            {ALL_PLATFORMS.map((p) => (
              <option key={p} value={p}>
                {PLATFORM_LABELS[p]}
              </option>
            ))}
          </select>

          <select
            value={statusFilter}
            onChange={(e) => setStatusFilter(e.target.value)}
            aria-label="Filter by status"
            className="rounded-xl bg-white/85 px-3 py-1.5 text-xs font-medium text-[#173C58] border border-[#399FE2]/20"
          >
            <option value="all">All statuses</option>
            <option value="scheduled">Scheduled</option>
            <option value="published">Published</option>
            <option value="draft">Draft</option>
            <option value="failed">Failed</option>
            <option value="cancelled">Cancelled</option>
          </select>
        </div>
      </div>

      {/* Weekly / Monthly Grid */}
      <GlassSurface className="p-4 overflow-x-auto">
        <div className="min-w-[680px] grid grid-cols-7 gap-2">
          {['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].map((dow) => (
            <div
              key={dow}
              className="px-2 py-1 text-[11px] font-semibold uppercase tracking-wider text-[#6F899D]"
            >
              {dow}
            </div>
          ))}
          {calendarDays.map((day) => {
            const key = toLocalDateKey(day);
            const items = postsByDate.get(key) || [];
            const isToday = key === toLocalDateKey(new Date());
            return (
              <div
                key={key}
                className={`min-h-[104px] p-2 rounded-xl border ${
                  isToday
                    ? 'bg-[#EDF8FF]/75 border-[#399FE2]/40'
                    : 'bg-white/65 border-[#399FE2]/12'
                } space-y-1.5`}
              >
                <div className="flex items-center justify-between text-xs">
                  <span className="font-mono-tabular font-semibold text-[#173C58]">
                    {day.getDate()}
                  </span>
                  {items.length > 0 && (
                    <span className="font-mono-tabular text-[11px] text-[#399FE2]">
                      {items.length}
                    </span>
                  )}
                </div>
                <div className="space-y-1">
                  {items.slice(0, 3).map((item) => (
                    <div
                      key={item.id}
                      className="px-1.5 py-1 rounded-lg bg-white border border-[#399FE2]/15 text-[11px] space-y-0.5"
                    >
                      <p className="font-medium text-[#173C58] truncate">{item.title}</p>
                      <p className="text-[10px] text-[#6F899D] truncate">
                        {item.platform} · {item.time} · {item.status}
                      </p>
                    </div>
                  ))}
                  {items.length > 3 && (
                    <p className="text-[10px] text-[#6F899D]">+{items.length - 3} more</p>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      </GlassSurface>

      {/* Post Queue & Published Log */}
      {loading ? (
        <GlassSurface className="p-8 text-center text-sm text-[#6F899D]">
          Loading workspace distribution queue...
        </GlassSurface>
      ) : filteredScheduled.length === 0 && filteredPublished.length === 0 ? (
        <GlassSurface className="p-10 text-center space-y-4">
          <div className="w-12 h-12 rounded-2xl bg-[#EDF8FF] border border-[#399FE2]/20 flex items-center justify-center text-[#399FE2] mx-auto">
            <CalendarIcon className="h-5 w-5" />
          </div>
          <h3 className="font-display text-lg font-semibold text-[#173C58]">
            No posts match this view yet
          </h3>
          <p className="text-sm text-[#6F899D] max-w-md mx-auto">
            {clips.length > 0
              ? 'Save a Draft post, schedule to an authorized OAuth channel, or generate a Manual Export Kit for any clip.'
              : 'Accept and render an AI clip in Content Studio first, then plan its release here.'}
          </p>
          <div className="flex flex-wrap justify-center gap-3">
            {clips.length > 0 ? (
              <GlassButton size="sm" onClick={() => openNewComposer()}>
                <Plus className="h-3.5 w-3.5" /> Create draft or scheduled post
              </GlassButton>
            ) : (
              <GlassButton size="sm" onClick={() => onNavigate('/app/studio')}>
                Open Content Studio
              </GlassButton>
            )}
            <GlassButton size="sm" variant="secondary" onClick={() => onNavigate('/app/accounts')}>
              Manage Connected Accounts
            </GlassButton>
          </div>
        </GlassSurface>
      ) : (
        <div className="space-y-4">
          {filteredScheduled.length > 0 && (
            <GlassSurface className="p-5 space-y-3">
              <h3 className="font-display text-base font-semibold text-[#173C58]">
                Scheduled, Draft &amp; Failed Posts ({filteredScheduled.length})
              </h3>
              <div className="divide-y divide-[#399FE2]/12">
                {filteredScheduled.map((post) => (
                  <div
                    key={post.id}
                    className="py-4 flex flex-col lg:flex-row lg:items-center justify-between gap-4"
                  >
                    <div className="space-y-1 min-w-0">
                      <div className="flex flex-wrap items-center gap-3">
                        <span className="font-display text-sm font-semibold text-[#173C58] truncate">
                          {post.title}
                        </span>
                        <StatusLabel status={post.status} />
                      </div>
                      <p className="font-mono-tabular text-xs text-[#6F899D]">
                        {PLATFORM_LABELS[post.platform]}
                        {post.accountHandle ? ` (${post.accountHandle})` : ' (No OAuth channel attached)'} ·{' '}
                        {new Date(post.scheduledFor).toLocaleString()} · Attempts {post.attempts}/{post.maxAttempts}
                      </p>
                      {post.lastError && (
                        <p className="text-xs text-red-700 leading-relaxed">{post.lastError}</p>
                      )}
                    </div>

                    <div className="flex flex-wrap items-center gap-2 shrink-0">
                      <GlassButton
                        size="sm"
                        variant="secondary"
                        onClick={() => handleOpenExportKit(post.clipId)}
                      >
                        <Package className="h-3.5 w-3.5" /> Export Kit
                      </GlassButton>
                      {post.status !== 'published' && (
                        <>
                          {post.status === 'scheduled' && (
                            <GlassButton
                              size="sm"
                              variant="ghost"
                              onClick={() => handleCancelScheduledPost(post.id)}
                            >
                              <Ban className="h-3.5 w-3.5" /> Cancel
                            </GlassButton>
                          )}
                          {post.status !== 'cancelled' && (
                            <>
                              <GlassButton
                                size="sm"
                                variant="secondary"
                                onClick={() => openEditPost(post)}
                              >
                                Edit
                              </GlassButton>
                              <GlassButton
                                size="sm"
                                onClick={() => handlePublishNow(post.id)}
                              >
                                <Send className="h-3.5 w-3.5" />
                                {post.status === 'failed' ? 'Retry publish' : 'Publish now'}
                              </GlassButton>
                            </>
                          )}
                          <GlassButton
                            size="sm"
                            variant="ghost"
                            onClick={() => handleDeletePost(post.id)}
                            aria-label="Delete post"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </GlassButton>
                        </>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            </GlassSurface>
          )}

          {filteredPublished.length > 0 && (
            <GlassSurface className="p-5 space-y-3">
              <h3 className="font-display text-base font-semibold text-[#173C58]">
                Verified Published Posts ({filteredPublished.length})
              </h3>
              <div className="divide-y divide-[#399FE2]/12">
                {filteredPublished.map((post) => (
                  <div
                    key={post.id}
                    className="py-3.5 flex flex-wrap items-center justify-between gap-4"
                  >
                    <div className="space-y-1">
                      <div className="flex items-center gap-3">
                        <span className="font-display text-sm font-semibold text-[#173C58]">
                          {post.clipTitle || 'Published clip'}
                        </span>
                        <StatusLabel status="completed" label="Published" />
                      </div>
                      <p className="font-mono-tabular text-xs text-[#6F899D]">
                        {PLATFORM_LABELS[post.platform]} · External ID {post.externalPostId} ·{' '}
                        {new Date(post.publishedAt).toLocaleString()}
                      </p>
                    </div>
                    {post.permalink && (
                      <a
                        href={post.permalink}
                        target="_blank"
                        rel="noreferrer"
                        className="inline-flex items-center gap-1.5 text-xs font-medium text-[#399FE2] hover:underline"
                      >
                        View live post <ExternalLink className="h-3.5 w-3.5" />
                      </a>
                    )}
                  </div>
                ))}
              </div>
            </GlassSurface>
          )}
        </div>
      )}

      {/* Composer Modal */}
      <GlassModal
        open={composerOpen}
        onClose={() => setComposerOpen(false)}
        title={editingPostId ? 'Edit Publishing Slot' : 'Prepare Clip Distribution'}
        description="Save as a Draft, schedule for automatic delivery, or publish directly through an authorized OAuth channel."
      >
        <div className="space-y-4">
          <label className="block space-y-1.5">
            <span className="block text-sm font-medium text-[#173C58]">Studio clip</span>
            <select
              value={selectedClipId}
              disabled={Boolean(editingPostId)}
              onChange={(e) => {
                const cid = e.target.value;
                setSelectedClipId(cid);
                const found = clips.find((c) => c.id === cid);
                if (found) {
                  setPostTitle(found.title);
                  setPostDesc(found.description || '');
                }
              }}
              className="w-full rounded-xl bg-white/85 px-3.5 py-2.5 text-sm text-[#173C58] border border-[#399FE2]/20"
            >
              {clips.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.title} ({c.aspectRatio} · {c.status})
                </option>
              ))}
            </select>
          </label>

          <div className="grid sm:grid-cols-2 gap-3">
            <label className="block space-y-1.5">
              <span className="block text-sm font-medium text-[#173C58]">Platform</span>
              <select
                value={selectedPlatform}
                disabled={Boolean(editingPostId)}
                onChange={(e) => setSelectedPlatform(e.target.value as SocialPlatformKey)}
                className="w-full rounded-xl bg-white/85 px-3.5 py-2.5 text-sm text-[#173C58] border border-[#399FE2]/20"
              >
                {ALL_PLATFORMS.map((p) => (
                  <option key={p} value={p}>
                    {PLATFORM_LABELS[p]}
                  </option>
                ))}
              </select>
            </label>

            <label className="block space-y-1.5">
              <span className="block text-sm font-medium text-[#173C58]">Connected account</span>
              <select
                value={selectedAccountId}
                disabled={Boolean(editingPostId)}
                onChange={(e) => setSelectedAccountId(e.target.value)}
                className="w-full rounded-xl bg-white/85 px-3.5 py-2.5 text-sm text-[#173C58] border border-[#399FE2]/20"
              >
                <option value="">None (Draft / Manual Export Kit)</option>
                {connectedAccountsForPlatform.map((acc) => (
                  <option key={acc.id} value={acc.id}>
                    {acc.accountName || acc.accountHandle}
                  </option>
                ))}
              </select>
            </label>
          </div>

          <GlassInput
            label="Post title"
            value={postTitle}
            onChange={(e) => setPostTitle(e.target.value)}
          />
          <GlassTextarea
            label="Caption / Description"
            rows={3}
            value={postDesc}
            onChange={(e) => setPostDesc(e.target.value)}
          />
          <div className="grid sm:grid-cols-2 gap-3">
            <GlassInput
              label="Hashtags"
              value={postHashtags}
              onChange={(e) => setPostHashtags(e.target.value)}
            />
            <GlassInput
              label="Scheduled time"
              type="datetime-local"
              value={postScheduledFor}
              onChange={(e) => setPostScheduledFor(e.target.value)}
            />
          </div>

          {(() => {
            const spec = capabilities.find((c) => c.platform === selectedPlatform);
            const clip = clips.find((c) => c.id === selectedClipId);
            const clipDuration = clip ? Math.max(0, clip.endSeconds - clip.startSeconds) : 0;
            const ratioUnsupported = Boolean(
              spec && clip && !spec.supportedAspectRatios.includes(clip.aspectRatio)
            );
            const durationExceeded = Boolean(spec && clip && clipDuration > spec.maxDurationSeconds);
            const directBlocked = Boolean(spec && !spec.publishSupported);
            const hardBlocked = directBlocked || ratioUnsupported || durationExceeded;

            return (
              <>
                {spec && (
                  <div className="p-3 rounded-xl bg-[#F8FCFF] border border-[#399FE2]/15 text-xs space-y-1">
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-semibold text-[#173C58]">
                        {spec.displayName} Capability Check
                      </span>
                      <StatusLabel
                        status={spec.approvalStatus === 'approved' ? 'active' : 'not_configured'}
                        label={
                          spec.approvalStatus === 'approved'
                            ? 'Publish API Approved'
                            : spec.approvalStatus === 'pending_app_review'
                              ? 'Pending Platform Review'
                              : 'OAuth Unconfigured'
                        }
                      />
                    </div>
                    <p className="font-mono-tabular text-[11px] text-[#6F899D]">
                      Max {spec.maxDurationSeconds}s · Supported ratios: {spec.supportedAspectRatios.join(', ')} · Title ≤ {spec.titleMaxChars} chars
                    </p>
                    {ratioUnsupported && (
                      <p className="text-amber-800">
                        Selected clip aspect ratio ({clip?.aspectRatio}) is outside {spec.displayName}&apos;s supported ratios ({spec.supportedAspectRatios.join(', ')}). Save Draft or update aspect ratio in Studio.
                      </p>
                    )}
                    {durationExceeded && (
                      <p className="text-amber-800">
                        Selected clip duration ({Math.round(clipDuration)}s) exceeds {spec.displayName}&apos;s {spec.maxDurationSeconds}s cap.
                      </p>
                    )}
                    {directBlocked && (
                      <p className="text-[#6F899D]">{spec.notes}</p>
                    )}
                  </div>
                )}

                {!selectedAccountId && (
                  <p className="text-xs text-[#6F899D]">
                    No connected {PLATFORM_LABELS[selectedPlatform]} account selected. You can save as a Draft
                    now and use Manual Export Kit, or connect an OAuth channel before scheduling.
                  </p>
                )}

                <div className="flex flex-wrap justify-end gap-2 pt-2">
                  <GlassButton
                    variant="secondary"
                    loading={submittingPost}
                    onClick={() => handleSubmitPost('draft')}
                  >
                    Save Draft
                  </GlassButton>
                  <GlassButton
                    variant="secondary"
                    loading={submittingPost}
                    disabled={!selectedAccountId || hardBlocked}
                    onClick={() => handleSubmitPost('schedule')}
                  >
                    Schedule
                  </GlassButton>
                  {!editingPostId && (
                    <GlassButton
                      loading={submittingPost}
                      disabled={!selectedAccountId || hardBlocked}
                      onClick={() => handleSubmitPost('publish_now')}
                    >
                      Publish Now
                    </GlassButton>
                  )}
                </div>
              </>
            );
          })()}
        </div>
      </GlassModal>

      {/* Manual Export Kit Modal */}
      <GlassModal
        open={exportKitOpen}
        onClose={() => setExportKitOpen(false)}
        title="Manual Export Kit"
        description="Ready-to-post metadata and direct 1080p MP4 download for platforms awaiting review or manual posting."
      >
        {loadingExportKit ? (
          <p className="text-sm text-[#6F899D] py-4">Preparing export package...</p>
        ) : exportKit ? (
          <div className="space-y-4">
            <div className="p-3.5 rounded-xl bg-[#F8FCFF] border border-[#399FE2]/15 space-y-2 text-xs">
              <p className="font-semibold text-[#173C58]">{exportKit.title}</p>
              <p className="text-[#6F899D] whitespace-pre-wrap">{exportKit.description || 'No description'}</p>
              <p className="font-mono-tabular text-[#399FE2]">{exportKit.suggestedHashtags}</p>
            </div>
            <div className="flex flex-wrap items-center justify-between gap-3">
              <GlassButton
                size="sm"
                variant="secondary"
                onClick={() => {
                  const bundleText = `${exportKit.title}\n\n${exportKit.description}\n\n${exportKit.suggestedHashtags}`.trim();
                  void navigator.clipboard?.writeText(bundleText);
                  onNotice('Title, caption, and hashtags copied to clipboard.');
                }}
              >
                <Copy className="h-3.5 w-3.5" /> Copy caption &amp; tags
              </GlassButton>
              {exportKit.mp4DownloadUrl ? (
                <a
                  href={`${exportKit.mp4DownloadUrl}?download=1`}
                  download={`${exportKit.title}.mp4`}
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-[#399FE2] text-white text-xs font-medium hover:bg-[#2D93D8]"
                >
                  <Download className="h-3.5 w-3.5" /> Download 1080p MP4
                </a>
              ) : (
                <span className="text-xs text-[#6F899D]">
                  Render this clip in Content Studio to download the MP4.
                </span>
              )}
            </div>
          </div>
        ) : null}
      </GlassModal>
    </div>
  );
}
