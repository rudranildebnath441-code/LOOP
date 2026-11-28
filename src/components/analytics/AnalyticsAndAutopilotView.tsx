import React, { useCallback, useEffect, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  Bot,
  PauseCircle,
  Play,
  Sparkles,
  TrendingUp,
} from 'lucide-react';
import { apiRequest } from '../../lib/api.ts';
import type { AppRoute } from '../../pages/MarketingPage.tsx';
import type {
  AnalyticsOverviewPayload,
  AutopilotRulesConfig,
  CoachRecommendationRecord,
  EntitlementStatePayload,
  MetricStatus,
  SocialAccountRecord,
  SocialPlatformKey,
  StudioPresetId,
  TrackedMetric,
} from '../../types/loop.ts';
import { GlassButton, GlassInput, GlassSurface, StatusLabel } from '../ui/Glass.tsx';

interface AutopilotConfigPayload {
  enabled: boolean;
  rules: AutopilotRulesConfig;
  recentRuns: Array<{
    id: string;
    status: string;
    summary: string;
    clipsPrepared: number;
    postsQueued: number;
    createdAt: string;
  }>;
}

const WEEKDAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
const PLATFORM_OPTIONS: Array<{ key: SocialPlatformKey; label: string }> = [
  { key: 'youtube', label: 'YouTube Shorts' },
  { key: 'instagram', label: 'Instagram Reels' },
  { key: 'tiktok', label: 'TikTok' },
  { key: 'linkedin', label: 'LinkedIn' },
  { key: 'facebook', label: 'Facebook Reels' },
];

const PIPELINE_STEPS = [
  '1. Watch workspace uploads',
  '2. Check monthly cap',
  '3. Transcribe & extract DNA',
  '4. Score clip candidates',
  '5. Filter exclusions',
  '6. Apply Studio preset',
  '7. Burn captions & render',
  '8. Enforce daily post cap',
  '9. Queue approval / schedule',
  '10. Feed Learning Loop',
];

function formatBytes(bytes: number): string {
  if (!bytes) return '0 MB';
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function AnalyticsAndAutopilotView({
  view,
  telemetryUsage,
  telemetryOverview,
  realtimeTick = 0,
  onRefresh,
  onNavigate,
  onError,
  onNotice,
}: {
  view: 'analytics' | 'autopilot';
  telemetryUsage?: Record<string, any>;
  telemetryOverview?: { usedMinutes?: number; monthlyLimitMinutes?: number };
  realtimeTick?: number;
  onRefresh: () => Promise<void>;
  onNavigate: (route: AppRoute) => void;
  onError: (msg: string | null) => void;
  onNotice: (msg: string | null) => void;
}) {
  const [analytics, setAnalytics] = useState<AnalyticsOverviewPayload | null>(null);
  const [loadingAnalytics, setLoadingAnalytics] = useState(view === 'analytics');
  const [runningInsights, setRunningInsights] = useState(false);
  const [coachRecs, setCoachRecs] = useState<CoachRecommendationRecord[]>([]);
  const [loadingCoach, setLoadingCoach] = useState(false);
  const [coachBusyId, setCoachBusyId] = useState<string | null>(null);

  const [autopilot, setAutopilot] = useState<AutopilotConfigPayload | null>(null);
  const [entitlements, setEntitlements] = useState<EntitlementStatePayload | null>(null);
  const [accounts, setAccounts] = useState<SocialAccountRecord[]>([]);
  const [loadingAutopilot, setLoadingAutopilot] = useState(view === 'autopilot');
  const [savingAutopilot, setSavingAutopilot] = useState(false);
  const [runningPipeline, setRunningPipeline] = useState(false);

  const [enabled, setEnabled] = useState(false);
  const [rules, setRules] = useState<AutopilotRulesConfig>({
    monthlyProcessingLimitMinutes: 120,
    weeklyContentTarget: 5,
    maxPostsPerDay: 2,
    permittedDays: ['Mon', 'Tue', 'Wed', 'Thu', 'Fri'],
    timeWindowStart: '09:00',
    timeWindowEnd: '19:00',
    selectedPlatforms: ['youtube'],
    preferredPreset: 'viral_podcast',
    excludedCategories: [],
    excludedTopics: [],
    minRelevanceScore: 80,
    requireApproval: true,
  });
  const [excludedCatText, setExcludedCatText] = useState('');
  const [excludedTopicsText, setExcludedTopicsText] = useState('');

  const loadAnalytics = useCallback(async () => {
    setLoadingAnalytics(true);
    try {
      const [data, coachData] = await Promise.all([
        apiRequest<AnalyticsOverviewPayload>('/api/analytics/overview'),
        apiRequest<{ recommendations: CoachRecommendationRecord[] }>('/api/coach/recommendations').catch(() => ({
          recommendations: [],
        })),
      ]);
      setAnalytics(data);
      setCoachRecs(coachData.recommendations || []);
    } catch (err: any) {
      onError(err.message || 'Unable to load analytics.');
    } finally {
      setLoadingAnalytics(false);
    }
  }, [onError]);

  const handleSyncAndRefreshAnalytics = async () => {
    setLoadingAnalytics(true);
    onError(null);
    try {
      const res = await apiRequest<{
        sync: { syncedCount: number; skippedReason?: string };
        overview: AnalyticsOverviewPayload;
      }>('/api/analytics/sync', { method: 'POST' });
      setAnalytics(res.overview);
      if (res.sync.syncedCount > 0) {
        onNotice(`Synced real metrics for ${res.sync.syncedCount} published video(s).`);
      } else if (res.sync.skippedReason) {
        onNotice(res.sync.skippedReason);
      }
    } catch (err: any) {
      onError(err.message || 'Unable to sync platform metrics.');
    } finally {
      setLoadingAnalytics(false);
    }
  };

  const loadAutopilot = useCallback(async () => {
    setLoadingAutopilot(true);
    try {
      const [apRes, entRes, platRes] = await Promise.all([
        apiRequest<AutopilotConfigPayload>('/api/workspaces/autopilot'),
        apiRequest<EntitlementStatePayload>('/api/billing/entitlements'),
        apiRequest<{ accounts: SocialAccountRecord[] }>('/api/social/platforms'),
      ]);
      setAutopilot(apRes);
      setEntitlements(entRes);
      setAccounts(platRes.accounts);
      setEnabled(apRes.enabled);
      setRules(apRes.rules);
      setExcludedCatText((apRes.rules.excludedCategories || []).join(', '));
      setExcludedTopicsText((apRes.rules.excludedTopics || []).join(', '));
    } catch (err: any) {
      onError(err.message || 'Unable to load Autopilot settings.');
    } finally {
      setLoadingAutopilot(false);
    }
  }, [onError]);

  useEffect(() => {
    if (view === 'analytics') {
      void loadAnalytics();
    } else {
      void loadAutopilot();
    }
  }, [view, loadAnalytics, loadAutopilot, realtimeTick]);

  const handleRunInsights = async () => {
    setRunningInsights(true);
    onError(null);
    try {
      const learningLoop = await apiRequest<AnalyticsOverviewPayload['learningLoop']>(
        '/api/analytics/performance-insights',
        { method: 'POST' }
      );
      setAnalytics((prev) => (prev ? { ...prev, learningLoop } : prev));
      onNotice(learningLoop.statusMessage);
    } catch (err: any) {
      onError(err.message || 'Unable to run performance analysis.');
    } finally {
      setRunningInsights(false);
    }
  };

  const handleGenerateCoach = async () => {
    setLoadingCoach(true);
    onError(null);
    try {
      const res = await apiRequest<{ recommendations: CoachRecommendationRecord[] }>(
        '/api/coach/recommendations/generate',
        { method: 'POST' }
      );
      setCoachRecs(res.recommendations || []);
      onNotice('AI Content Coach refreshed across all 7 workspace strategy questions.');
    } catch (err: any) {
      onError(err?.message || 'Unable to generate Content Coach recommendations.');
    } finally {
      setLoadingCoach(false);
    }
  };

  const handleActOnCoach = async (recId: string) => {
    setCoachBusyId(recId);
    onError(null);
    try {
      const res = await apiRequest<{ recommendation: CoachRecommendationRecord; project: { title: string } }>(
        `/api/coach/recommendations/${recId}/act`,
        { method: 'POST' }
      );
      setCoachRecs((prev) => prev.map((r) => (r.id === recId ? res.recommendation : r)));
      await onRefresh();
      onNotice(`Created project "${res.project.title}" from Content Coach guidance.`);
    } catch (err: any) {
      onError(err?.message || 'Unable to convert recommendation into a project.');
    } finally {
      setCoachBusyId(null);
    }
  };

  const handleDismissCoach = async (recId: string) => {
    setCoachBusyId(recId);
    onError(null);
    try {
      const res = await apiRequest<{ recommendation: CoachRecommendationRecord }>(
        `/api/coach/recommendations/${recId}/dismiss`,
        { method: 'POST' }
      );
      setCoachRecs((prev) => prev.map((r) => (r.id === recId ? res.recommendation : r)));
    } catch (err: any) {
      onError(err?.message || 'Unable to dismiss recommendation.');
    } finally {
      setCoachBusyId(null);
    }
  };

  const handleSaveAutopilot = async (e: React.FormEvent) => {
    e.preventDefault();
    setSavingAutopilot(true);
    onError(null);
    onNotice(null);
    try {
      const payloadRules: AutopilotRulesConfig = {
        ...rules,
        excludedCategories: excludedCatText
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean),
        excludedTopics: excludedTopicsText
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean),
      };
      const updated = await apiRequest<AutopilotConfigPayload>('/api/workspaces/autopilot', {
        method: 'POST',
        body: { enabled, rules: payloadRules },
      });
      setAutopilot(updated);
      onNotice(updated.enabled ? 'Autopilot rules saved and active.' : 'Autopilot rules saved in paused state.');
      await onRefresh();
    } catch (err: any) {
      onError(err.message || 'Unable to save Autopilot rules.');
    } finally {
      setSavingAutopilot(false);
    }
  };

  const handleEmergencyPause = async () => {
    onError(null);
    try {
      const updated = await apiRequest<AutopilotConfigPayload>(
        '/api/workspaces/autopilot/emergency-pause',
        { method: 'POST' }
      );
      setAutopilot(updated);
      setEnabled(false);
      onNotice('Emergency Pause activated: Autopilot halted and pending scheduled posts returned to Drafts.');
      await onRefresh();
    } catch (err: any) {
      onError(err.message || 'Unable to trigger emergency pause.');
    }
  };

  const handleRunBatch = async () => {
    setRunningPipeline(true);
    onError(null);
    try {
      const res = await apiRequest<{ summary: string }>('/api/workspaces/autopilot/run', {
        method: 'POST',
      });
      onNotice(res.summary);
      await loadAutopilot();
      await onRefresh();
    } catch (err: any) {
      onError(err.message || 'Unable to run Autopilot batch.');
    } finally {
      setRunningPipeline(false);
    }
  };

  if (view === 'analytics') {
    const metrics = analytics?.metrics;
    const states = analytics?.metricStates;

    const statusBadgeText = (status: MetricStatus): string => {
      switch (status) {
        case 'actual_zero':
          return 'Verified 0';
        case 'pending_sync':
          return 'Pending sync';
        case 'permission_denied':
          return 'Permission denied';
        case 'api_error':
          return 'API sync error';
        case 'expired_data':
          return 'Data expired';
        default:
          return 'Unavailable';
      }
    };

    const renderTrackedMetric = (
      tracked: TrackedMetric | undefined,
      fallbackValue: number | null | undefined,
      suffix = ''
    ) => {
      const val = tracked ? tracked.value : fallbackValue;
      const status: MetricStatus = tracked?.status || (val === 0 ? 'actual_zero' : 'unavailable');
      if (val !== null && val !== undefined) {
        return (
          <div className="space-y-1">
            <span className="font-display text-2xl font-bold text-[#173C58] tabular-nums">
              {val.toLocaleString()}
              {suffix}
            </span>
            {tracked?.note && <p className="text-[11px] text-[#6F899D]">{tracked.note}</p>}
          </div>
        );
      }
      return (
        <div className="space-y-1">
          <span className="text-sm font-medium text-[#6F899D]">{statusBadgeText(status)}</span>
          <p className="text-[11px] text-[#6F899D]">
            {tracked?.note || 'Requires connected platform analytics scope'}
          </p>
        </div>
      );
    };

    return (
      <div className="space-y-6">
        <GlassSurface className="p-6 flex flex-wrap items-center justify-between gap-4">
          <div>
            <h2 className="font-display text-xl font-bold text-[#173C58]">
              Analytics &amp; Performance Intelligence
            </h2>
            <p className="text-sm text-[#6F899D]">
              Genuine database telemetry and official platform attribution—strictly distinguishing
              actual zero from unavailable, pending, permission-denied, or expired metrics.
            </p>
          </div>
          <GlassButton size="sm" variant="secondary" onClick={handleSyncAndRefreshAnalytics} loading={loadingAnalytics}>
            Refresh metrics
          </GlassButton>
        </GlassSurface>

        {/* Workspace Production Telemetry */}
        <div className="grid sm:grid-cols-2 lg:grid-cols-4 gap-4">
          <GlassSurface className="p-5 space-y-1">
            <p className="text-xs text-[#6F899D]">Videos Processed</p>
            <p className="font-display text-2xl font-bold text-[#173C58] tabular-nums">
              {analytics?.videosProcessedCount ?? 0}
            </p>
            <p className="font-mono-tabular text-[11px] text-[#6F899D]">
              {telemetryOverview?.usedMinutes ?? 0}m source audio analyzed
            </p>
          </GlassSurface>
          <GlassSurface className="p-5 space-y-1">
            <p className="text-xs text-[#6F899D]">Shorts Generated</p>
            <p className="font-display text-2xl font-bold text-[#173C58] tabular-nums">
              {analytics?.shortsGeneratedCount ?? telemetryUsage?.rendered_clips ?? 0}
            </p>
            <p className="font-mono-tabular text-[11px] text-[#6F899D]">
              {telemetryUsage?.ai_analyses ?? 0} AI discovery runs
            </p>
          </GlassSurface>
          <GlassSurface className="p-5 space-y-1">
            <p className="text-xs text-[#6F899D]">Rendered 1080p Exports</p>
            <p className="font-display text-2xl font-bold text-[#173C58] tabular-nums">
              {telemetryUsage?.rendered_clips ?? 0}
            </p>
          </GlassSurface>
          <GlassSurface className="p-5 space-y-1">
            <p className="text-xs text-[#6F899D]">Workspace Storage</p>
            <p className="font-display text-2xl font-bold text-[#173C58] tabular-nums">
              {formatBytes(telemetryUsage?.storage_bytes ?? 0)}
            </p>
          </GlassSurface>
        </div>

        {/* External Social Metrics with 6-state fidelity */}
        <div className="grid sm:grid-cols-2 lg:grid-cols-3 gap-4">
          <GlassSurface className="p-5 space-y-1.5">
            <p className="text-xs text-[#6F899D]">Total Views</p>
            {renderTrackedMetric(states?.views, metrics?.views)}
          </GlassSurface>
          <GlassSurface className="p-5 space-y-1.5">
            <p className="text-xs text-[#6F899D]">Likes</p>
            {renderTrackedMetric(states?.likes, metrics?.likes)}
          </GlassSurface>
          <GlassSurface className="p-5 space-y-1.5">
            <p className="text-xs text-[#6F899D]">Avg Views / Post</p>
            {renderTrackedMetric(states?.avgViewsPerPost, metrics?.avgViewsPerPost)}
          </GlassSurface>
          <GlassSurface className="p-5 space-y-1.5">
            <p className="text-xs text-[#6F899D]">Comments &amp; Shares</p>
            {renderTrackedMetric(
              states?.comments
                ? {
                    ...states.comments,
                    value:
                      metrics && metrics.comments !== null
                        ? (metrics.comments || 0) + (metrics.shares || 0)
                        : null,
                  }
                : undefined,
              metrics && metrics.comments !== null ? (metrics.comments || 0) + (metrics.shares || 0) : null
            )}
          </GlassSurface>
          <GlassSurface className="p-5 space-y-1.5">
            <p className="text-xs text-[#6F899D]">Saves</p>
            {renderTrackedMetric(states?.saves, metrics?.saves)}
          </GlassSurface>
          <GlassSurface className="p-5 space-y-1.5">
            <p className="text-xs text-[#6F899D]">Engagement Rate</p>
            {renderTrackedMetric(states?.engagementRate, metrics?.engagementRate, '%')}
          </GlassSurface>
        </div>

        {/* Platform Comparison */}
        <GlassSurface className="p-6 space-y-4">
          <div className="flex items-center justify-between">
            <h3 className="font-display text-base font-semibold text-[#173C58]">
              Platform Comparisons
            </h3>
            <span className="font-mono-tabular text-xs text-[#6F899D]">
              {analytics?.publishedPostCount ?? 0} published · {analytics?.scheduledPostCount ?? 0} scheduled ·{' '}
              {analytics?.draftPostCount ?? 0} drafts
            </span>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead>
                <tr className="border-b border-[#399FE2]/15 text-[#6F899D]">
                  <th className="py-2.5 pr-4 font-medium">Platform</th>
                  <th className="py-2.5 pr-4 font-medium">Published</th>
                  <th className="py-2.5 pr-4 font-medium">Scheduled</th>
                  <th className="py-2.5 pr-4 font-medium">Failed</th>
                  <th className="py-2.5 pr-4 font-medium">Views</th>
                  <th className="py-2.5 pr-4 font-medium">Likes</th>
                  <th className="py-2.5 font-medium">Attribution Status</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#399FE2]/10">
                {(analytics?.platformBreakdown || []).map((row) => (
                  <tr key={row.platform}>
                    <td className="py-3 pr-4 font-semibold text-[#173C58] capitalize">{row.platform}</td>
                    <td className="py-3 pr-4 font-mono-tabular">{row.publishedCount}</td>
                    <td className="py-3 pr-4 font-mono-tabular">{row.scheduledCount}</td>
                    <td className="py-3 pr-4 font-mono-tabular">{row.failedCount}</td>
                    <td className="py-3 pr-4 font-mono-tabular text-[#6F899D]">
                      {row.views === null ? 'Unavailable' : row.views.toLocaleString()}
                    </td>
                    <td className="py-3 pr-4 font-mono-tabular text-[#6F899D]">
                      {row.likes === null ? 'Unavailable' : row.likes.toLocaleString()}
                    </td>
                    <td className="py-3 text-[#6F899D]">{row.statusNote}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </GlassSurface>

        {/* Individual Clip Performance */}
        {analytics && analytics.clipPerformance.length > 0 && (
          <GlassSurface className="p-6 space-y-4">
            <h3 className="font-display text-base font-semibold text-[#173C58]">
              Published Clip Performance
            </h3>
            <div className="divide-y divide-[#399FE2]/10 text-xs">
              {analytics.clipPerformance.map((cp) => (
                <div
                  key={`${cp.clipId}-${cp.publishedAt}`}
                  className="py-3 flex flex-wrap items-center justify-between gap-4"
                >
                  <div>
                    <p className="font-semibold text-[#173C58]">{cp.title}</p>
                    <p className="font-mono-tabular text-[#6F899D]">
                      {cp.platform} · Vitality {cp.vitalityScore}/100 ·{' '}
                      {new Date(cp.publishedAt).toLocaleString()}
                    </p>
                  </div>
                  <div className="flex flex-wrap items-center gap-4 font-mono-tabular text-[#6F899D]">
                    <span>Views: {cp.views === null ? statusBadgeText(cp.metricStatus) : cp.views.toLocaleString()}</span>
                    <span>Likes: {cp.likes === null ? statusBadgeText(cp.metricStatus) : cp.likes.toLocaleString()}</span>
                    <span>Comments: {cp.comments === null ? statusBadgeText(cp.metricStatus) : cp.comments.toLocaleString()}</span>
                    <span>Saves: {cp.saves === null ? statusBadgeText(cp.metricStatus) : cp.saves.toLocaleString()}</span>
                  </div>
                </div>
              ))}
            </div>
          </GlassSurface>
        )}

        {/* Vitality Score vs Actual Performance Correlation */}
        {(analytics?.vitalityCorrelation || []).length > 0 && (
          <GlassSurface className="p-6 space-y-4">
            <div>
              <h3 className="font-display text-base font-semibold text-[#173C58]">
                Vitality Score vs. Actual Performance
              </h3>
              <p className="text-xs text-[#6F899D]">
                Tracks how editorial Vitality Score buckets compare against synced real-world views and engagement.
              </p>
            </div>
            <div className="grid sm:grid-cols-3 gap-3">
              {analytics!.vitalityCorrelation.map((bucket) => (
                <div
                  key={bucket.bucketLabel}
                  className="p-4 rounded-xl bg-[#F8FCFF] border border-[#399FE2]/15 space-y-1.5"
                >
                  <p className="text-xs font-semibold text-[#173C58]">{bucket.bucketLabel}</p>
                  <p className="font-mono-tabular text-xs text-[#6F899D]">
                    {bucket.clipCount} clips · Avg Vitality {bucket.avgVitalityScore}/100
                  </p>
                  <p className="font-mono-tabular text-sm font-bold text-[#399FE2]">
                    {bucket.avgViews === null
                      ? 'Views unavailable'
                      : `${bucket.avgViews.toLocaleString()} avg views`}
                  </p>
                  {bucket.avgEngagementRate !== null && (
                    <p className="font-mono-tabular text-[11px] text-[#6F899D]">
                      {bucket.avgEngagementRate}% avg engagement
                    </p>
                  )}
                </div>
              ))}
            </div>
          </GlassSurface>
        )}

        {/* Best Performing Content & Publishing Frequency */}
        {((analytics?.bestPerformingContent || []).length > 0 ||
          (analytics?.publishingFrequency || []).length > 0) && (
          <div className="grid lg:grid-cols-2 gap-5">
            {(analytics?.bestPerformingContent || []).length > 0 && (
              <GlassSurface className="p-6 space-y-3">
                <h3 className="font-display text-base font-semibold text-[#173C58]">
                  Top Performing Clips
                </h3>
                <div className="divide-y divide-[#399FE2]/10 text-xs">
                  {analytics!.bestPerformingContent.map((item) => (
                    <div key={`${item.clipId}-${item.platform}`} className="py-2.5 flex items-center justify-between gap-3">
                      <div className="min-w-0">
                        <p className="font-semibold text-[#173C58] truncate">{item.title}</p>
                        <p className="font-mono-tabular text-[#6F899D] capitalize">
                          {item.platform} · Vitality {item.vitalityScore}
                        </p>
                      </div>
                      <span className="font-mono-tabular font-semibold text-[#399FE2] shrink-0">
                        {item.views.toLocaleString()} views
                      </span>
                    </div>
                  ))}
                </div>
              </GlassSurface>
            )}
            {(analytics?.publishingFrequency || []).length > 0 && (
              <GlassSurface className="p-6 space-y-3">
                <h3 className="font-display text-base font-semibold text-[#173C58]">
                  Weekly Publishing Cadence
                </h3>
                <div className="divide-y divide-[#399FE2]/10 text-xs">
                  {analytics!.publishingFrequency.map((wk) => (
                    <div key={wk.weekLabel} className="py-2.5 flex items-center justify-between gap-3">
                      <span className="font-mono-tabular text-[#173C58]">{wk.weekLabel}</span>
                      <span className="font-mono-tabular text-[#6F899D]">
                        {wk.publishedCount} published · {wk.scheduledCount} scheduled
                      </span>
                    </div>
                  ))}
                </div>
              </GlassSurface>
            )}
          </div>
        )}

        {/* AI Learning Loop */}
        <GlassSurface className="p-6 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-4">
            <div className="flex items-center gap-2 text-[#399FE2]">
              <TrendingUp className="h-4 w-4" />
              <h3 className="font-display text-base font-semibold text-[#173C58]">
                Creator DNA Learning Loop
              </h3>
            </div>
            <GlassButton size="sm" onClick={handleRunInsights} loading={runningInsights}>
              <Sparkles className="h-3.5 w-3.5" /> Run Performance Analysis
            </GlassButton>
          </div>

          <p className="text-sm text-[#6F899D]">
            {analytics?.learningLoop.statusMessage ||
              'Publish clips and sync analytics metrics to unlock Gemini pattern intelligence.'}
          </p>
          <p className="font-mono-tabular text-xs text-[#6F899D]">
            Tracked posts with real metrics: {analytics?.learningLoop.trackedPosts ?? 0} /{' '}
            {analytics?.learningLoop.minimumRequiredPosts ?? 3} required
          </p>

          {analytics?.learningLoop.sufficientData && analytics.learningLoop.insights && (
            <div className="grid sm:grid-cols-2 lg:grid-cols-3 gap-4 pt-2">
              {[
                { label: 'Strongest Hooks', items: analytics.learningLoop.insights.strongestHooks },
                { label: 'Effective Categories', items: analytics.learningLoop.insights.effectiveCategories },
                { label: 'Best Durations', items: analytics.learningLoop.insights.bestDurations },
                { label: 'Editing Style Notes', items: analytics.learningLoop.insights.editingStyleNotes },
                { label: 'Publishing Windows', items: analytics.learningLoop.insights.publishingWindows },
              ].map((block) => (
                <div
                  key={block.label}
                  className="p-4 rounded-xl bg-[#F8FCFF] border border-[#399FE2]/15 space-y-2"
                >
                  <p className="text-xs font-semibold text-[#173C58]">{block.label}</p>
                  <ul className="space-y-1 text-xs text-[#6F899D]">
                    {block.items.map((it) => (
                      <li key={it}>· {it}</li>
                    ))}
                  </ul>
                </div>
              ))}
            </div>
          )}
        </GlassSurface>

        {/* AI Content Coach */}
        <GlassSurface className="p-6 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-4">
            <div>
              <h3 className="font-display text-base font-semibold text-[#173C58]">
                AI Content Coach
              </h3>
              <p className="text-xs text-[#6F899D]">
                Grounded guidance across your 7 core production questions—strictly separating observed workspace data from AI hypotheses.
              </p>
            </div>
            <GlassButton size="sm" onClick={handleGenerateCoach} loading={loadingCoach}>
              <Sparkles className="h-3.5 w-3.5" />
              {coachRecs.length > 0 ? 'Refresh Content Coach' : 'Generate Coach Brief'}
            </GlassButton>
          </div>

          {coachRecs.filter((r) => r.status !== 'dismissed').length === 0 ? (
            <p className="text-xs text-[#6F899D]">
              Click &ldquo;Generate Coach Brief&rdquo; to evaluate what is working now, what to make next, best hooks, ideal duration, platform focus, cadence, and Creator DNA alignment.
            </p>
          ) : (
            <div className="grid md:grid-cols-2 gap-4">
              {coachRecs
                .filter((r) => r.status !== 'dismissed')
                .map((rec) => (
                  <div
                    key={rec.id}
                    className="p-4 rounded-2xl bg-[#F8FCFF] border border-[#399FE2]/15 flex flex-col justify-between gap-3"
                  >
                    <div className="space-y-2.5">
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-[11px] font-medium text-[#399FE2]">{rec.category}</span>
                        <span className="font-mono-tabular text-[11px] text-[#6F899D] capitalize">
                          {rec.status}
                        </span>
                      </div>
                      <h4 className="font-display text-sm font-semibold text-[#173C58]">{rec.title}</h4>
                      <div className="space-y-1 text-xs">
                        <p className="text-[#173C58]">
                          <strong>Observed Data:</strong>{' '}
                          <span className="text-[#6F899D]">{rec.observedEvidence}</span>
                        </p>
                        <p className="text-[#173C58]">
                          <strong>AI Hypothesis:</strong>{' '}
                          <span className="text-[#6F899D]">{rec.aiHypothesis}</span>
                        </p>
                        <p className="text-[#173C58]">
                          <strong>Next Move:</strong>{' '}
                          <span className="text-[#6F899D]">{rec.recommendedAction}</span>
                        </p>
                      </div>
                    </div>

                    <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-[#399FE2]/10">
                      {rec.status === 'acted' ? (
                        <button
                          type="button"
                          onClick={() => onNavigate('/app')}
                          className="text-xs font-medium text-[#399FE2] hover:underline cursor-pointer"
                        >
                          Project created · View on Overview
                        </button>
                      ) : (
                        <GlassButton
                          size="sm"
                          variant="secondary"
                          loading={coachBusyId === rec.id}
                          onClick={() => void handleActOnCoach(rec.id)}
                        >
                          Turn into Project
                        </GlassButton>
                      )}
                      {rec.status === 'active' && (
                        <button
                          type="button"
                          disabled={coachBusyId === rec.id}
                          onClick={() => void handleDismissCoach(rec.id)}
                          className="text-xs text-[#6F899D] hover:text-[#173C58] cursor-pointer"
                        >
                          Dismiss
                        </button>
                      )}
                    </div>
                  </div>
                ))}
            </div>
          )}
        </GlassSurface>
      </div>
    );
  }

  const autopilotAllowed = entitlements?.plan.autopilotAllowed ?? false;
  const connectedCount = accounts.filter((a) => a.connectionStatus === 'connected').length;

  return (
    <div className="space-y-6">
      <GlassSurface className="p-6 flex flex-wrap items-center justify-between gap-4">
        <div className="space-y-1">
          <div className="flex items-center gap-3">
            <Bot className="h-5 w-5 text-[#399FE2]" />
            <h2 className="font-display text-xl font-bold text-[#173C58]">
              Autopilot Intelligence &amp; Safety Rules
            </h2>
            <StatusLabel
              status={enabled ? 'active' : 'paused'}
              label={enabled ? 'Active' : 'Paused'}
            />
          </div>
          <p className="text-sm text-[#6F899D]">
            Configure safety caps, topic exclusions, and approval gates for automated clip preparation.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          <GlassButton
            size="sm"
            variant="danger"
            onClick={handleEmergencyPause}
          >
            <PauseCircle className="h-3.5 w-3.5" /> Emergency Pause
          </GlassButton>
          <GlassButton
            size="sm"
            loading={runningPipeline}
            disabled={!enabled || !autopilotAllowed}
            onClick={handleRunBatch}
          >
            <Play className="h-3.5 w-3.5" /> Run Eligible Batch Now
          </GlassButton>
        </div>
      </GlassSurface>

      {!loadingAutopilot && !autopilotAllowed && (
        <GlassSurface variant="icy" className="p-5 flex flex-wrap items-center justify-between gap-4">
          <div className="flex items-start gap-3">
            <AlertTriangle className="h-5 w-5 text-[#399FE2] shrink-0 mt-0.5" />
            <div>
              <p className="text-sm font-semibold text-[#173C58]">
                Autopilot automation unlocks on Creator ($19/mo) and above
              </p>
              <p className="text-xs text-[#6F899D]">
                Your Free workspace supports full manual Studio editing, rendering, and exports. Upgrade to
                activate scheduled autonomous pipelines.
              </p>
            </div>
          </div>
          <GlassButton size="sm" onClick={() => onNavigate('/app/billing')}>
            View Upgrade Plans
          </GlassButton>
        </GlassSurface>
      )}

      {/* 10-step Autonomous Workflow Strip */}
      <GlassSurface className="p-5 space-y-3">
        <p className="text-xs font-semibold uppercase tracking-wider text-[#6F899D]">
          10-Step Autonomous Workflow
        </p>
        <div className="grid sm:grid-cols-2 lg:grid-cols-5 gap-2">
          {PIPELINE_STEPS.map((step) => (
            <div
              key={step}
              className="px-3 py-2 rounded-xl bg-[#F8FCFF] border border-[#399FE2]/12 text-xs text-[#173C58]"
            >
              {step}
            </div>
          ))}
        </div>
      </GlassSurface>

      <form onSubmit={handleSaveAutopilot} className="space-y-6">
        <GlassSurface className="p-6 space-y-5">
          <label className="flex items-center justify-between p-4 rounded-2xl bg-[#F8FCFF] border border-[#399FE2]/15 cursor-pointer">
            <div>
              <p className="text-sm font-semibold text-[#173C58]">Enable Autopilot workflow</p>
              <p className="text-xs text-[#6F899D]">
                Connected OAuth accounts in workspace: {connectedCount}. Approval-gated draft mode works safely even before connecting social channels.
              </p>
            </div>
            <input
              type="checkbox"
              checked={enabled}
              onChange={(e) => setEnabled(e.target.checked)}
              className="h-4 w-4 accent-[#399FE2]"
            />
          </label>

          <div className="grid sm:grid-cols-2 lg:grid-cols-4 gap-4">
            <GlassInput
              label="Monthly source cap (min)"
              type="number"
              min={10}
              max={6000}
              value={String(rules.monthlyProcessingLimitMinutes)}
              onChange={(e) =>
                setRules({ ...rules, monthlyProcessingLimitMinutes: Number(e.target.value) || 120 })
              }
            />
            <GlassInput
              label="Weekly content target"
              type="number"
              min={1}
              max={50}
              value={String(rules.weeklyContentTarget)}
              onChange={(e) =>
                setRules({ ...rules, weeklyContentTarget: Number(e.target.value) || 5 })
              }
            />
            <GlassInput
              label="Max posts / day"
              type="number"
              min={1}
              max={10}
              value={String(rules.maxPostsPerDay)}
              onChange={(e) => setRules({ ...rules, maxPostsPerDay: Number(e.target.value) || 2 })}
            />
            <label className="block space-y-1.5">
              <span className="block text-sm font-medium text-[#173C58]">Preferred Studio preset</span>
              <select
                value={rules.preferredPreset === 'viral_podcast' ? 'dynamic_podcast' : rules.preferredPreset}
                onChange={(e) =>
                  setRules({ ...rules, preferredPreset: e.target.value as StudioPresetId })
                }
                className="w-full rounded-xl bg-white/85 px-3.5 py-2.5 text-sm text-[#173C58] border border-[#399FE2]/20"
              >
                <option value="clean_podcast">Clean Podcast</option>
                <option value="dynamic_podcast">Dynamic Podcast</option>
                <option value="educational">Educational</option>
                <option value="documentary">Documentary</option>
                <option value="cinematic">Cinematic</option>
                <option value="high_energy">High Energy</option>
                <option value="minimal">Minimal</option>
                <option value="talking_head">Talking Head</option>
              </select>
            </label>
          </div>

          <div className="grid sm:grid-cols-2 gap-4">
            <GlassInput
              label="Time window start"
              type="time"
              value={rules.timeWindowStart}
              onChange={(e) => setRules({ ...rules, timeWindowStart: e.target.value })}
            />
            <GlassInput
              label="Time window end"
              type="time"
              value={rules.timeWindowEnd}
              onChange={(e) => setRules({ ...rules, timeWindowEnd: e.target.value })}
            />
          </div>

          <label className="block space-y-2 p-4 rounded-2xl bg-[#F8FCFF] border border-[#399FE2]/15">
            <div className="flex items-center justify-between text-sm">
              <span className="font-medium text-[#173C58]">Minimum AI relevance score</span>
              <span className="font-mono-tabular font-semibold text-[#399FE2]">
                {rules.minRelevanceScore}/100
              </span>
            </div>
            <input
              type="range"
              min={60}
              max={95}
              step={5}
              value={rules.minRelevanceScore}
              onChange={(e) => setRules({ ...rules, minRelevanceScore: Number(e.target.value) })}
              className="w-full accent-[#399FE2]"
            />
          </label>

          <div className="space-y-2">
            <p className="text-sm font-medium text-[#173C58]">Permitted publishing days</p>
            <div className="flex flex-wrap gap-3">
              {WEEKDAYS.map((day) => {
                const checked = rules.permittedDays.includes(day);
                return (
                  <label key={day} className="inline-flex items-center gap-1.5 text-xs text-[#173C58] cursor-pointer">
                    <input
                      type="checkbox"
                      checked={checked}
                      onChange={() => {
                        const next = checked
                          ? rules.permittedDays.filter((d) => d !== day)
                          : [...rules.permittedDays, day];
                        setRules({ ...rules, permittedDays: next });
                      }}
                      className="accent-[#399FE2]"
                    />
                    {day}
                  </label>
                );
              })}
            </div>
          </div>

          <div className="space-y-2">
            <p className="text-sm font-medium text-[#173C58]">Target publishing platforms</p>
            <div className="flex flex-wrap gap-4">
              {PLATFORM_OPTIONS.map((p) => {
                const checked = rules.selectedPlatforms.includes(p.key);
                return (
                  <label key={p.key} className="inline-flex items-center gap-1.5 text-xs text-[#173C58] cursor-pointer">
                    <input
                      type="checkbox"
                      checked={checked}
                      onChange={() => {
                        const next = checked
                          ? rules.selectedPlatforms.filter((k) => k !== p.key)
                          : [...rules.selectedPlatforms, p.key];
                        setRules({ ...rules, selectedPlatforms: next });
                      }}
                      className="accent-[#399FE2]"
                    />
                    {p.label}
                  </label>
                );
              })}
            </div>
          </div>

          <div className="grid sm:grid-cols-2 gap-4">
            <GlassInput
              label="Excluded categories (comma separated)"
              placeholder="Gaming, Politics"
              value={excludedCatText}
              onChange={(e) => setExcludedCatText(e.target.value)}
            />
            <GlassInput
              label="Excluded topics / keywords (comma separated)"
              placeholder="sponsor read, housekeeping"
              value={excludedTopicsText}
              onChange={(e) => setExcludedTopicsText(e.target.value)}
            />
          </div>

          <label className="flex items-center justify-between p-4 rounded-2xl bg-[#F8FCFF] border border-[#399FE2]/15 cursor-pointer">
            <div>
              <p className="text-sm font-semibold text-[#173C58]">
                Require creator approval before live publishing
              </p>
              <p className="text-xs text-[#6F899D]">
                When checked, Autopilot prepares Studio clips &amp; Draft posts for your one-click review.
              </p>
            </div>
            <input
              type="checkbox"
              checked={rules.requireApproval}
              onChange={(e) => setRules({ ...rules, requireApproval: e.target.checked })}
              className="h-4 w-4 accent-[#399FE2]"
            />
          </label>

          <div className="flex justify-end">
            <GlassButton type="submit" loading={savingAutopilot}>
              Save Autopilot Rules
            </GlassButton>
          </div>
        </GlassSurface>
      </form>

      {/* Recent Autopilot Runs */}
      <GlassSurface className="p-6 space-y-3">
        <div className="flex items-center gap-2 text-[#399FE2]">
          <Activity className="h-4 w-4" />
          <h3 className="font-display text-base font-semibold text-[#173C58]">
            Recent Autopilot Runs
          </h3>
        </div>
        {(autopilot?.recentRuns || []).length === 0 ? (
          <p className="text-xs text-[#6F899D]">No Autopilot runs triggered yet.</p>
        ) : (
          <div className="divide-y divide-[#399FE2]/10 text-xs">
            {(autopilot?.recentRuns || []).map((r) => (
              <div key={r.id} className="py-3 flex flex-wrap items-center justify-between gap-3">
                <div>
                  <p className="font-medium text-[#173C58]">{r.summary}</p>
                  <p className="font-mono-tabular text-[#6F899D]">
                    {r.clipsPrepared} clips prepared · {r.postsQueued} drafts queued ·{' '}
                    {new Date(r.createdAt).toLocaleString()}
                  </p>
                </div>
                <StatusLabel status={r.status} />
              </div>
            ))}
          </div>
        )}
      </GlassSurface>
    </div>
  );
}
