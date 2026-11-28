import crypto from 'node:crypto';
import { GoogleGenAI, Type } from '@google/genai';
import { getGeminiApiKey } from '../config/env.ts';
import { getDb } from '../db/sqlite.ts';
import { decryptToken, refreshSocialAccountToken } from './socialDistributionService.ts';
import type {
  AnalyticsOverviewPayload,
  MetricStatus,
  PlatformAnalyticsStatus,
  SocialPlatformKey,
  TrackedMetric,
} from '../../src/types/loop.ts';

function setPlatformSyncStatus(params: {
  workspaceId: string;
  platform: SocialPlatformKey;
  status: MetricStatus;
  errorMessage?: string | null;
  lastSyncedAt?: string | null;
}) {
  const db = getDb();
  const now = new Date().toISOString();
  db.prepare(
    `INSERT INTO analytics_sync_status (id, workspace_id, platform, status, error_message, last_synced_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(workspace_id, platform) DO UPDATE SET
       status = excluded.status,
       error_message = excluded.error_message,
       last_synced_at = COALESCE(excluded.last_synced_at, analytics_sync_status.last_synced_at),
       updated_at = excluded.updated_at`
  ).run(
    crypto.randomUUID(),
    params.workspaceId,
    params.platform,
    params.status,
    params.errorMessage ?? null,
    params.lastSyncedAt ?? null,
    now
  );
}

export function getWorkspaceAnalyticsOverview(workspaceId: string): AnalyticsOverviewPayload {
  const db = getDb();

  const workspaceCounts = db
    .prepare(
      `SELECT
         (SELECT COUNT(*) FROM source_videos WHERE workspace_id = ?) AS videos_processed,
         (SELECT COUNT(*) FROM clips WHERE workspace_id = ?) AS shorts_generated`
    )
    .get(workspaceId, workspaceId) as { videos_processed: number; shorts_generated: number };

  const publishedRows = db
    .prepare(
      `SELECT pp.*, c.title AS clip_title, c.aspect_ratio, c.caption_style, c.start_seconds, c.end_seconds, c.vitality_score
       FROM published_posts pp
       LEFT JOIN clips c ON c.id = pp.clip_id
       WHERE pp.workspace_id = ?
       ORDER BY pp.published_at DESC`
    )
    .all(workspaceId) as Array<Record<string, any>>;

  const scheduledRows = db
    .prepare(
      `SELECT status, platform, scheduled_for, created_at
       FROM scheduled_posts
       WHERE workspace_id = ?`
    )
    .all(workspaceId) as Array<{
    status: string;
    platform: string;
    scheduled_for: string;
    created_at: string;
  }>;

  let scheduledPostCount = 0;
  let draftPostCount = 0;
  let failedPostCount = 0;
  for (const r of scheduledRows) {
    if (r.status === 'scheduled' || r.status === 'publishing') scheduledPostCount += 1;
    else if (r.status === 'draft') draftPostCount += 1;
    else if (r.status === 'failed') failedPostCount += 1;
  }

  const eventRows = db
    .prepare(
      `SELECT published_post_id, platform, metric_type, metric_value, recorded_at
       FROM analytics_events
       WHERE workspace_id = ?`
    )
    .all(workspaceId) as Array<{
    published_post_id: string;
    platform: string;
    metric_type: string;
    metric_value: number;
    recorded_at: string;
  }>;

  const syncRows = db
    .prepare(`SELECT platform, status, error_message, last_synced_at FROM analytics_sync_status WHERE workspace_id = ?`)
    .all(workspaceId) as Array<{
    platform: string;
    status: MetricStatus;
    error_message: string | null;
    last_synced_at: string | null;
  }>;
  const syncByPlatform = new Map(syncRows.map((s) => [s.platform, s]));

  const accountRows = db
    .prepare(`SELECT platform, connection_status FROM social_accounts WHERE workspace_id = ?`)
    .all(workspaceId) as Array<{ platform: string; connection_status: string }>;
  const accountsByPlatform = new Map<string, string[]>();
  for (const a of accountRows) {
    if (!accountsByPlatform.has(a.platform)) accountsByPlatform.set(a.platform, []);
    accountsByPlatform.get(a.platform)!.push(a.connection_status);
  }

  const hasLiveMetrics = eventRows.length > 0;
  const metricsByPost = new Map<string, Record<string, number>>();
  const dailyTrendMap = new Map<string, { views: number; likes: number; comments: number; shares: number }>();

  let totalViews = 0;
  let totalLikes = 0;
  let totalComments = 0;
  let totalShares = 0;
  let totalSaves = 0;
  let hasSavesEvents = false;
  let totalWatchSeconds = 0;
  let retentionSum = 0;
  let retentionCount = 0;
  let latestSyncedAt: string | null = null;

  for (const ev of eventRows) {
    if (!latestSyncedAt || ev.recorded_at > latestSyncedAt) {
      latestSyncedAt = ev.recorded_at;
    }
    if (!metricsByPost.has(ev.published_post_id)) metricsByPost.set(ev.published_post_id, {});
    const bucket = metricsByPost.get(ev.published_post_id)!;
    bucket[ev.metric_type] = (bucket[ev.metric_type] || 0) + Number(ev.metric_value || 0);

    const dayKey = ev.recorded_at.slice(0, 10);
    if (!dailyTrendMap.has(dayKey)) {
      dailyTrendMap.set(dayKey, { views: 0, likes: 0, comments: 0, shares: 0 });
    }
    const dayBucket = dailyTrendMap.get(dayKey)!;

    if (ev.metric_type === 'views') {
      totalViews += Number(ev.metric_value || 0);
      dayBucket.views += Number(ev.metric_value || 0);
    }
    if (ev.metric_type === 'likes') {
      totalLikes += Number(ev.metric_value || 0);
      dayBucket.likes += Number(ev.metric_value || 0);
    }
    if (ev.metric_type === 'comments') {
      totalComments += Number(ev.metric_value || 0);
      dayBucket.comments += Number(ev.metric_value || 0);
    }
    if (ev.metric_type === 'shares') {
      totalShares += Number(ev.metric_value || 0);
      dayBucket.shares += Number(ev.metric_value || 0);
    }
    if (ev.metric_type === 'saves') {
      totalSaves += Number(ev.metric_value || 0);
      hasSavesEvents = true;
    }
    if (ev.metric_type === 'watch_time_seconds') totalWatchSeconds += Number(ev.metric_value || 0);
    if (ev.metric_type === 'retention_pct') {
      retentionSum += Number(ev.metric_value || 0);
      retentionCount += 1;
    }
  }

  const nowMs = Date.now();
  const STALE_MS = 48 * 60 * 60 * 1000;

  const resolvePlatformStatus = (platform: SocialPlatformKey): PlatformAnalyticsStatus => {
    const sync = syncByPlatform.get(platform);
    const pubCount = publishedRows.filter((p) => p.platform === platform).length;
    const platEvents = eventRows.filter((e) => e.platform === platform);
    const acctStatuses = accountsByPlatform.get(platform) || [];

    if (acctStatuses.includes('permission_denied') || sync?.status === 'permission_denied') {
      return {
        platform,
        status: 'permission_denied',
        lastSyncedAt: sync?.last_synced_at || null,
        errorMessage: sync?.error_message || 'Analytics scope permission was denied or revoked.',
      };
    }
    if (sync?.status === 'api_error') {
      return {
        platform,
        status: 'api_error',
        lastSyncedAt: sync.last_synced_at || null,
        errorMessage: sync.error_message || 'Platform analytics API returned an error.',
      };
    }
    if (platEvents.length > 0) {
      const refTime = sync?.last_synced_at || latestSyncedAt;
      const isExpired = refTime ? nowMs - new Date(refTime).getTime() > STALE_MS : false;
      return {
        platform,
        status: isExpired ? 'expired_data' : 'actual_zero',
        lastSyncedAt: refTime,
        errorMessage: isExpired ? 'Synced metrics are older than 48h. Run Sync to refresh.' : null,
      };
    }
    if (pubCount > 0) {
      return {
        platform,
        status: 'pending_sync',
        lastSyncedAt: sync?.last_synced_at || null,
        errorMessage: null,
      };
    }
    return {
      platform,
      status: 'unavailable',
      lastSyncedAt: null,
      errorMessage: null,
    };
  };

  const platforms: SocialPlatformKey[] = ['youtube', 'instagram', 'tiktok', 'linkedin', 'facebook'];
  const platformStatuses = platforms.map(resolvePlatformStatus);

  const platformBreakdown = platforms.map((platform) => {
    const pubForPlat = publishedRows.filter((p) => p.platform === platform);
    const schedForPlat = scheduledRows.filter((s) => s.platform === platform);
    const platStatus = platformStatuses.find((s) => s.platform === platform)!;

    let schedCnt = 0;
    let failCnt = 0;
    for (const s of schedForPlat) {
      if (s.status === 'scheduled' || s.status === 'publishing') schedCnt += 1;
      if (s.status === 'failed') failCnt += 1;
    }

    const platEvents = eventRows.filter((e) => e.platform === platform);
    const platHasMetrics = platEvents.length > 0;
    const platHasSaves = platEvents.some((e) => e.metric_type === 'saves');
    const sumMetric = (name: string) =>
      platEvents.filter((e) => e.metric_type === name).reduce((acc, e) => acc + Number(e.metric_value || 0), 0);

    const statusNote =
      platStatus.status === 'permission_denied'
        ? platStatus.errorMessage || 'Permission denied — reauthorize account'
        : platStatus.status === 'api_error'
          ? platStatus.errorMessage || 'API sync error — retry shortly'
          : platStatus.status === 'expired_data'
            ? 'Synced data stale (>48h) — refresh recommended'
            : platHasMetrics
              ? 'Synced from official platform API'
              : pubForPlat.length > 0
                ? 'Published — awaiting platform analytics sync'
                : 'Not connected / no published posts';

    return {
      platform,
      publishedCount: pubForPlat.length,
      scheduledCount: schedCnt,
      failedCount: failCnt,
      views: platHasMetrics ? sumMetric('views') : null,
      likes: platHasMetrics ? sumMetric('likes') : null,
      comments: platHasMetrics ? sumMetric('comments') : null,
      shares: platHasMetrics ? sumMetric('shares') : null,
      saves: platHasSaves ? sumMetric('saves') : null,
      metricStatus: platStatus.status,
      lastSyncedAt: platStatus.lastSyncedAt,
      statusNote,
    };
  });

  const clipPerformance = publishedRows.map((p) => {
    const m = metricsByPost.get(p.id);
    const platStatus = platformStatuses.find((s) => s.platform === p.platform);
    const rowStatus: MetricStatus = m
      ? platStatus?.status === 'expired_data'
        ? 'expired_data'
        : 'actual_zero'
      : platStatus?.status || 'pending_sync';

    return {
      clipId: p.clip_id,
      title: p.clip_title || 'Published clip',
      platform: p.platform,
      publishedAt: p.published_at,
      permalink: p.permalink || null,
      vitalityScore: Number(p.vitality_score || 0),
      views: m ? m.views ?? 0 : null,
      likes: m ? m.likes ?? 0 : null,
      comments: m ? m.comments ?? 0 : null,
      shares: m ? m.shares ?? 0 : null,
      saves: m && m.saves !== undefined ? m.saves : null,
      metricStatus: rowStatus,
    };
  });

  const bestPerformingContent = clipPerformance
    .filter((c) => typeof c.views === 'number')
    .sort((a, b) => (b.views || 0) - (a.views || 0))
    .slice(0, 5)
    .map((c) => ({
      clipId: c.clipId,
      title: c.title,
      platform: c.platform,
      views: c.views || 0,
      likes: c.likes || 0,
      vitalityScore: c.vitalityScore,
      permalink: c.permalink,
    }));

  // Publishing frequency across ISO week buckets
  const freqMap = new Map<string, { publishedCount: number; scheduledCount: number }>();
  const toWeekLabel = (iso: string) => {
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return 'Unknown';
    const day = d.getUTCDay();
    const diff = d.getUTCDate() - day + (day === 0 ? -6 : 1);
    const monday = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), diff));
    return monday.toISOString().slice(0, 10);
  };
  for (const p of publishedRows) {
    const wk = toWeekLabel(p.published_at);
    const cur = freqMap.get(wk) || { publishedCount: 0, scheduledCount: 0 };
    cur.publishedCount += 1;
    freqMap.set(wk, cur);
  }
  for (const s of scheduledRows) {
    if (s.status === 'scheduled') {
      const wk = toWeekLabel(s.scheduled_for);
      const cur = freqMap.get(wk) || { publishedCount: 0, scheduledCount: 0 };
      cur.scheduledCount += 1;
      freqMap.set(wk, cur);
    }
  }
  const publishingFrequency = Array.from(freqMap.entries())
    .sort(([a], [b]) => a.localeCompare(b))
    .slice(-8)
    .map(([weekLabel, counts]) => ({ weekLabel, ...counts }));

  const trends = Array.from(dailyTrendMap.entries())
    .sort(([a], [b]) => a.localeCompare(b))
    .slice(-14)
    .map(([date, vals]) => ({ date, ...vals }));

  // Vitality Score vs Real Performance correlation buckets
  const buckets = [
    { label: 'Low (<60)', min: 0, max: 59 },
    { label: 'Solid (60–79)', min: 60, max: 79 },
    { label: 'High (80–100)', min: 80, max: 100 },
  ];
  const vitalityCorrelation = buckets.map((b) => {
    const items = clipPerformance.filter((c) => c.vitalityScore >= b.min && c.vitalityScore <= b.max);
    const withViews = items.filter((c) => typeof c.views === 'number');
    const avgVitality = items.length
      ? Math.round(items.reduce((s, c) => s + c.vitalityScore, 0) / items.length)
      : 0;
    const avgViews = withViews.length
      ? Math.round(withViews.reduce((s, c) => s + (c.views || 0), 0) / withViews.length)
      : null;
    const avgEngagementRate = withViews.length
      ? Number(
          (
            withViews.reduce((s, c) => {
              const v = Math.max(1, c.views || 0);
              return s + (((c.likes || 0) + (c.comments || 0) + (c.shares || 0)) / v) * 100;
            }, 0) / withViews.length
          ).toFixed(2)
        )
      : null;
    return {
      bucketLabel: b.label,
      clipCount: items.length,
      avgVitalityScore: avgVitality,
      avgViews,
      avgEngagementRate,
    };
  });

  const globalFallbackStatus: MetricStatus = platformStatuses.some((s) => s.status === 'permission_denied')
    ? 'permission_denied'
    : platformStatuses.some((s) => s.status === 'api_error')
      ? 'api_error'
      : publishedRows.length > 0
        ? 'pending_sync'
        : 'unavailable';

  const makeTracked = (value: number | null, explicitlyAvailable = hasLiveMetrics): TrackedMetric => {
    if (explicitlyAvailable && value !== null) {
      const anyExpired = platformStatuses.some((s) => s.status === 'expired_data');
      return {
        value,
        status: anyExpired ? 'expired_data' : 'actual_zero',
        lastSyncedAt: latestSyncedAt,
      };
    }
    return {
      value: null,
      status: globalFallbackStatus,
      lastSyncedAt: latestSyncedAt,
    };
  };

  const avgViewsPerPost =
    hasLiveMetrics && publishedRows.length > 0
      ? Number((totalViews / publishedRows.length).toFixed(1))
      : null;
  const engagementRate =
    hasLiveMetrics && totalViews > 0
      ? Number((((totalLikes + totalComments + totalShares) / totalViews) * 100).toFixed(2))
      : null;
  const watchTimeMinutes = hasLiveMetrics ? Number((totalWatchSeconds / 60).toFixed(1)) : null;

  const trackedWithMetrics = publishedRows.filter((p) => metricsByPost.has(p.id)).length;
  const minimumRequiredPosts = 3;

  return {
    hasLiveMetrics,
    videosProcessedCount: Number(workspaceCounts.videos_processed || 0),
    shortsGeneratedCount: Number(workspaceCounts.shorts_generated || 0),
    publishedPostCount: publishedRows.length,
    scheduledPostCount,
    draftPostCount,
    failedPostCount,
    metrics: {
      views: hasLiveMetrics ? totalViews : null,
      likes: hasLiveMetrics ? totalLikes : null,
      comments: hasLiveMetrics ? totalComments : null,
      shares: hasLiveMetrics ? totalShares : null,
      saves: hasSavesEvents ? totalSaves : null,
      engagementRate,
      avgViewsPerPost,
      watchTimeMinutes,
      avgRetentionPct:
        hasLiveMetrics && retentionCount > 0 ? Number((retentionSum / retentionCount).toFixed(1)) : null,
    },
    metricStates: {
      views: makeTracked(hasLiveMetrics ? totalViews : null),
      likes: makeTracked(hasLiveMetrics ? totalLikes : null),
      comments: makeTracked(hasLiveMetrics ? totalComments : null),
      shares: makeTracked(hasLiveMetrics ? totalShares : null),
      saves: hasSavesEvents
        ? makeTracked(totalSaves, true)
        : {
            value: null,
            status: hasLiveMetrics ? 'unavailable' : globalFallbackStatus,
            lastSyncedAt: latestSyncedAt,
            note: 'Saves are not exposed by current YouTube Data API v3 stats endpoint.',
          },
      engagementRate: makeTracked(engagementRate),
      avgViewsPerPost: makeTracked(avgViewsPerPost),
      watchTimeMinutes: makeTracked(watchTimeMinutes),
    },
    platformStatuses,
    platformBreakdown,
    clipPerformance,
    bestPerformingContent,
    publishingFrequency,
    trends,
    vitalityCorrelation,
    learningLoop: {
      sufficientData: trackedWithMetrics >= minimumRequiredPosts,
      minimumRequiredPosts,
      trackedPosts: trackedWithMetrics,
      statusMessage:
        trackedWithMetrics >= minimumRequiredPosts
          ? `Ready to synthesize empirical patterns across ${trackedWithMetrics} published clips with verified platform metrics.`
          : `Insufficient real performance data (${trackedWithMetrics}/${minimumRequiredPosts} published clips with platform metrics). LOOP never invents performance insights before real distribution data is collected.`,
      insights: null,
    },
  };
}

export async function generateLearningLoopInsights(workspaceId: string) {
  const overview = getWorkspaceAnalyticsOverview(workspaceId);
  if (!overview.learningLoop.sufficientData) {
    return overview.learningLoop;
  }

  const apiKey = getGeminiApiKey();
  if (!apiKey) {
    const sorted = [...overview.clipPerformance]
      .filter((c) => typeof c.views === 'number')
      .sort((a, b) => (b.views || 0) - (a.views || 0));
    const top = sorted[0];
    return {
      ...overview.learningLoop,
      statusMessage: 'Synthesized deterministic insights from verified platform stats (add GEMINI_API_KEY for deeper AI synthesis).',
      insights: {
        strongestHooks: top ? [`Top performer "${top.title}" reached ${top.views} views on ${top.platform}.`] : [],
        effectiveCategories: Array.from(new Set(sorted.slice(0, 3).map((c) => c.platform))),
        bestDurations: ['Compare 20–45s cuts with Vitality Score >= 75 in Content Studio.'],
        editingStyleNotes: [
          overview.vitalityCorrelation
            .filter((b) => b.clipCount > 0 && b.avgViews !== null)
            .map((b) => `${b.bucketLabel}: ${b.avgViews} avg views`)
            .join(' | ') || 'Continue syncing metrics to expand bucket comparison.',
        ],
        publishingWindows: overview.publishingFrequency.map(
          (w) => `Week of ${w.weekLabel}: ${w.publishedCount} published`
        ),
      },
    };
  }

  const ai = new GoogleGenAI({
    apiKey,
    httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
  });

  const prompt = `
Analyze these REAL published short-form video metrics from the creator's workspace and identify genuine empirical patterns.
Never promise virality or guaranteed growth. Ground every observation in the numbers provided.

DATA:
${JSON.stringify(overview.clipPerformance.slice(0, 30), null, 2)}
`.trim();

  const res = await ai.models.generateContent({
    model: 'gemini-4-hydrogen',
    contents: prompt,
    config: {
      responseMimeType: 'application/json',
      responseSchema: {
        type: Type.OBJECT,
        properties: {
          strongestHooks: { type: Type.ARRAY, items: { type: Type.STRING } },
          effectiveCategories: { type: Type.ARRAY, items: { type: Type.STRING } },
          bestDurations: { type: Type.ARRAY, items: { type: Type.STRING } },
          editingStyleNotes: { type: Type.ARRAY, items: { type: Type.STRING } },
          publishingWindows: { type: Type.ARRAY, items: { type: Type.STRING } },
        },
        required: [
          'strongestHooks',
          'effectiveCategories',
          'bestDurations',
          'editingStyleNotes',
          'publishingWindows',
        ],
      },
    },
  });

  const insights = JSON.parse((res.text ?? '{}').trim());
  return {
    ...overview.learningLoop,
    insights,
  };
}

export function upsertPublishedPostAnalyticsSnapshot(params: {
  workspaceId: string;
  publishedPostId: string;
  platform: string;
  metrics: {
    views?: number | null;
    likes?: number | null;
    comments?: number | null;
    shares?: number | null;
    saves?: number | null;
  };
}) {
  const db = getDb();
  const now = new Date().toISOString();
  const entries: Array<[string, number]> = [];
  if (typeof params.metrics.views === 'number' && Number.isFinite(params.metrics.views)) {
    entries.push(['views', Math.max(0, Math.round(params.metrics.views))]);
  }
  if (typeof params.metrics.likes === 'number' && Number.isFinite(params.metrics.likes)) {
    entries.push(['likes', Math.max(0, Math.round(params.metrics.likes))]);
  }
  if (typeof params.metrics.comments === 'number' && Number.isFinite(params.metrics.comments)) {
    entries.push(['comments', Math.max(0, Math.round(params.metrics.comments))]);
  }
  if (typeof params.metrics.shares === 'number' && Number.isFinite(params.metrics.shares)) {
    entries.push(['shares', Math.max(0, Math.round(params.metrics.shares))]);
  }
  if (typeof params.metrics.saves === 'number' && Number.isFinite(params.metrics.saves)) {
    entries.push(['saves', Math.max(0, Math.round(params.metrics.saves))]);
  }
  if (entries.length === 0) return;

  db.exec('BEGIN');
  try {
    for (const [metricType, metricValue] of entries) {
      db.prepare(
        'DELETE FROM analytics_events WHERE workspace_id = ? AND published_post_id = ? AND metric_type = ?'
      ).run(params.workspaceId, params.publishedPostId, metricType);
      db.prepare(
        `INSERT INTO analytics_events (id, workspace_id, published_post_id, platform, metric_type, metric_value, recorded_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`
      ).run(
        crypto.randomUUID(),
        params.workspaceId,
        params.publishedPostId,
        params.platform,
        metricType,
        metricValue,
        now
      );
    }
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
}

export async function syncYouTubeAnalyticsForWorkspace(workspaceId: string): Promise<{
  syncedCount: number;
  skippedReason?: string;
}> {
  const db = getDb();
  const rows = db
    .prepare(
      `SELECT pp.id AS published_post_id, pp.external_post_id, pp.social_account_id,
              sa.user_id, sa.connection_status, sa.encrypted_access_token, sa.token_expires_at
       FROM published_posts pp
       JOIN social_accounts sa ON sa.id = pp.social_account_id
       WHERE pp.workspace_id = ? AND pp.platform = 'youtube' AND sa.connection_status = 'connected'`
    )
    .all(workspaceId) as Array<{
    published_post_id: string;
    external_post_id: string;
    social_account_id: string;
    user_id: string;
    connection_status: string;
    encrypted_access_token: string | null;
    token_expires_at: string | null;
  }>;

  if (rows.length === 0) {
    return { syncedCount: 0, skippedReason: 'No published YouTube Shorts with active OAuth connection.' };
  }

  const byAccount = new Map<string, typeof rows>();
  for (const r of rows) {
    if (!byAccount.has(r.social_account_id)) byAccount.set(r.social_account_id, []);
    byAccount.get(r.social_account_id)!.push(r);
  }

  let syncedCount = 0;
  const nowIso = new Date().toISOString();

  for (const [accountId, items] of byAccount.entries()) {
    const first = items[0];
    let accessToken = decryptToken(first.encrypted_access_token);
    if (!accessToken) {
      setPlatformSyncStatus({
        workspaceId,
        platform: 'youtube',
        status: 'permission_denied',
        errorMessage: 'Stored YouTube access token is unreadable. Reconnect channel.',
      });
      continue;
    }

    if (first.token_expires_at && first.token_expires_at < nowIso) {
      try {
        await refreshSocialAccountToken(accountId, workspaceId, first.user_id);
        const refreshed = db
          .prepare('SELECT encrypted_access_token FROM social_accounts WHERE id = ?')
          .get(accountId) as { encrypted_access_token: string } | undefined;
        accessToken = decryptToken(refreshed?.encrypted_access_token);
      } catch (err: any) {
        setPlatformSyncStatus({
          workspaceId,
          platform: 'youtube',
          status: 'permission_denied',
          errorMessage: err?.message || 'Token expired and refresh failed.',
        });
        continue;
      }
    }
    if (!accessToken) continue;

    for (let i = 0; i < items.length; i += 50) {
      const batch = items.slice(i, i + 50);
      const idsParam = batch.map((b) => b.external_post_id).join(',');
      try {
        const res = await fetch(
          `https://www.googleapis.com/youtube/v3/videos?part=statistics&id=${encodeURIComponent(idsParam)}`,
          { headers: { Authorization: `Bearer ${accessToken}` } }
        );
        if (res.status === 401 || res.status === 403) {
          db.prepare(
            `UPDATE social_accounts SET connection_status = 'permission_denied', last_error = ?, updated_at = ? WHERE id = ?`
          ).run(`YouTube API returned HTTP ${res.status} during analytics sync.`, new Date().toISOString(), accountId);
          setPlatformSyncStatus({
            workspaceId,
            platform: 'youtube',
            status: 'permission_denied',
            errorMessage: `YouTube API rejected analytics request (HTTP ${res.status}). Reauthorize YouTube read permissions.`,
          });
          continue;
        }
        if (!res.ok) {
          setPlatformSyncStatus({
            workspaceId,
            platform: 'youtube',
            status: 'api_error',
            errorMessage: `YouTube Data API error (${res.status}).`,
          });
          continue;
        }
        const json = (await res.json()) as {
          items?: Array<{
            id: string;
            statistics?: { viewCount?: string; likeCount?: string; commentCount?: string };
          }>;
        };
        const statsById = new Map((json.items || []).map((it) => [it.id, it.statistics]));
        for (const item of batch) {
          const st = statsById.get(item.external_post_id);
          if (!st) continue;
          upsertPublishedPostAnalyticsSnapshot({
            workspaceId,
            publishedPostId: item.published_post_id,
            platform: 'youtube',
            metrics: {
              views: st.viewCount !== undefined ? Number(st.viewCount) : null,
              likes: st.likeCount !== undefined ? Number(st.likeCount) : null,
              comments: st.commentCount !== undefined ? Number(st.commentCount) : null,
            },
          });
          syncedCount += 1;
        }
        setPlatformSyncStatus({
          workspaceId,
          platform: 'youtube',
          status: 'actual_zero',
          errorMessage: null,
          lastSyncedAt: new Date().toISOString(),
        });
      } catch (err: any) {
        setPlatformSyncStatus({
          workspaceId,
          platform: 'youtube',
          status: 'api_error',
          errorMessage: err instanceof Error ? err.message : 'Network error syncing YouTube analytics.',
        });
      }
    }
  }

  return { syncedCount };
}

export async function syncAllWorkspacesAnalytics(): Promise<void> {
  const db = getDb();
  const workspaces = db
    .prepare(
      `SELECT DISTINCT pp.workspace_id
       FROM published_posts pp
       JOIN social_accounts sa ON sa.id = pp.social_account_id
       WHERE pp.platform = 'youtube' AND sa.connection_status = 'connected'`
    )
    .all() as Array<{ workspace_id: string }>;

  for (const ws of workspaces) {
    await syncYouTubeAnalyticsForWorkspace(ws.workspace_id).catch(() => undefined);
  }
}

