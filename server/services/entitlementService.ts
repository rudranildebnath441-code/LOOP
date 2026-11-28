import crypto from 'node:crypto';
import { getDb } from '../db/sqlite.ts';
import type {
  EntitlementStatePayload,
  PlanEntitlementDefinition,
  PlanTier,
  UsageLedgerEntry,
} from '../../src/types/loop.ts';

const DEFAULT_PLANS: Record<PlanTier, PlanEntitlementDefinition> = {
  free: {
    tier: 'free',
    name: 'Free',
    monthlyPriceUsd: 0,
    sourceHoursPerMonth: 3,
    aiCandidatesPerMonth: 30,
    renderedClipsPerMonth: 10,
    downloadedExportsPerMonth: 10,
    maxConnectedAccounts: 1,
    maxWorkspaces: 1,
    storageQuotaBytes: 2 * 1024 * 1024 * 1024, // 2 GB
    maxFileSizeBytes: 500 * 1024 * 1024, // 500 MB
    maxDurationSeconds: 45 * 60, // 45 min
    scheduledPublishingAllowed: true,
    autopilotAllowed: false,
    advancedAnalytics: false,
    priorityRendering: false,
    summary: 'Real production workflow with 1080p watermark-free exports and Creator DNA.',
    features: [
      '3 source-video processing hours / month',
      '30 AI-generated clip candidates / month',
      '10 downloadable 1080p finished clips / month',
      'Full transcription & AI highlight detection',
      'All Creator Studio presets & no mandatory watermark',
      '1 connected social account & basic calendar',
    ],
  },
  creator: {
    tier: 'creator',
    name: 'Creator',
    monthlyPriceUsd: 19,
    sourceHoursPerMonth: 10,
    aiCandidatesPerMonth: 300,
    renderedClipsPerMonth: 100,
    downloadedExportsPerMonth: 100,
    maxConnectedAccounts: 3,
    maxWorkspaces: 1,
    storageQuotaBytes: 20 * 1024 * 1024 * 1024, // 20 GB
    maxFileSizeBytes: 2 * 1024 * 1024 * 1024, // 2 GB
    maxDurationSeconds: 120 * 60, // 120 min
    scheduledPublishingAllowed: true,
    autopilotAllowed: true,
    advancedAnalytics: true,
    priorityRendering: false,
    summary: 'Built for consistent weekly creators with scheduled publishing and Autopilot.',
    features: [
      '10 source-video hours / month',
      '100 finished 1080p clips / month',
      '3 connected social accounts',
      'Scheduled publishing & Autopilot rules',
      'Expanded clip analytics & insights',
    ],
  },
  pro: {
    tier: 'pro',
    name: 'Pro',
    monthlyPriceUsd: 49,
    sourceHoursPerMonth: 30,
    aiCandidatesPerMonth: 1000,
    renderedClipsPerMonth: 300,
    downloadedExportsPerMonth: 300,
    maxConnectedAccounts: 10,
    maxWorkspaces: 3,
    storageQuotaBytes: 100 * 1024 * 1024 * 1024, // 100 GB
    maxFileSizeBytes: 5 * 1024 * 1024 * 1024, // 5 GB
    maxDurationSeconds: 240 * 60, // 240 min
    scheduledPublishingAllowed: true,
    autopilotAllowed: true,
    advancedAnalytics: true,
    priorityRendering: true,
    summary: 'High-volume multi-platform distribution, priority FFmpeg queue, and Learning Loop.',
    features: [
      '30 source-video hours / month',
      '300 finished 1080p clips / month',
      'Up to 10 connected accounts & 3 workspaces',
      'Multi-platform publishing & priority rendering',
      'AI Performance Intelligence & Learning Loop',
    ],
  },
  agency: {
    tier: 'agency',
    name: 'Agency',
    monthlyPriceUsd: 149,
    sourceHoursPerMonth: 100,
    aiCandidatesPerMonth: 5000,
    renderedClipsPerMonth: 1000,
    downloadedExportsPerMonth: 1000,
    maxConnectedAccounts: 25,
    maxWorkspaces: 25,
    storageQuotaBytes: 500 * 1024 * 1024 * 1024, // 500 GB
    maxFileSizeBytes: 10 * 1024 * 1024 * 1024, // 10 GB
    maxDurationSeconds: 360 * 60, // 360 min
    scheduledPublishingAllowed: true,
    autopilotAllowed: true,
    advancedAnalytics: true,
    priorityRendering: true,
    summary: 'Multi-client workspaces, dedicated Creator DNA profiles, and studio scale.',
    features: [
      '100 source-video hours / month',
      '1,000 finished 1080p clips / month',
      'Up to 25 client workspaces & team collaboration',
      'Client-specific brand Creator DNA kits',
      'Priority rendering & advanced reporting',
    ],
  },
};

export type UsageMetricName =
  | 'source_minutes'
  | 'ai_analyses'
  | 'ai_candidates'
  | 'rendered_clips'
  | 'downloaded_exports'
  | 'storage_bytes'
  | 'priority_renders'
  | 'autopilot_runs';

export type EntitlementAction =
  | 'upload_source'
  | 'storage_bytes'
  | 'ai_candidates'
  | 'render_clip'
  | 'download_export'
  | 'connect_account'
  | 'create_workspace'
  | 'enable_autopilot';

export class EntitlementError extends Error {
  status: number;
  code: string;
  metric: string;
  currentUsage: number;
  limit: number;
  recommendedPlan: PlanTier;

  constructor(params: {
    message: string;
    metric: string;
    currentUsage: number;
    limit: number;
    recommendedPlan: PlanTier;
    status?: number;
  }) {
    super(params.message);
    this.status = params.status ?? 402;
    this.code = 'LIMIT_REACHED';
    this.metric = params.metric;
    this.currentUsage = params.currentUsage;
    this.limit = params.limit;
    this.recommendedPlan = params.recommendedPlan;
  }
}

export function getStripeMode(): 'test' | 'live' | 'unconfigured' {
  const key = process.env.STRIPE_SECRET_KEY?.trim() || '';
  if (!key) return 'unconfigured';
  if (key.startsWith('sk_live_') || key.startsWith('rk_live_')) return 'live';
  return 'test';
}

export function getNextMonthlyResetDate(periodMonth = new Date().toISOString().slice(0, 7)): string {
  const [yStr, mStr] = periodMonth.split('-');
  const y = Number(yStr);
  const m = Number(mStr);
  if (!Number.isInteger(y) || !Number.isInteger(m)) {
    const now = new Date();
    return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1)).toISOString();
  }
  return new Date(Date.UTC(y, m, 1)).toISOString();
}

export function getConfigurablePlans(): Record<PlanTier, PlanEntitlementDefinition> {
  const overrideRaw = process.env.LOOP_PLAN_CONFIG_JSON?.trim();
  if (!overrideRaw) return DEFAULT_PLANS;

  try {
    const parsed = JSON.parse(overrideRaw) as Partial<Record<PlanTier, Partial<PlanEntitlementDefinition>>>;
    const merged: Record<PlanTier, PlanEntitlementDefinition> = {
      free: { ...DEFAULT_PLANS.free, ...(parsed.free || {}) },
      creator: { ...DEFAULT_PLANS.creator, ...(parsed.creator || {}) },
      pro: { ...DEFAULT_PLANS.pro, ...(parsed.pro || {}) },
      agency: { ...DEFAULT_PLANS.agency, ...(parsed.agency || {}) },
    };
    return merged;
  } catch {
    return DEFAULT_PLANS;
  }
}

export function getRecommendedUpgradeTier(current: PlanTier): PlanTier {
  if (current === 'free') return 'creator';
  if (current === 'creator') return 'pro';
  if (current === 'pro') return 'agency';
  return 'agency';
}

export function resolveEffectivePlanTier(workspaceId: string): {
  effectiveTier: PlanTier;
  subscription: EntitlementStatePayload['subscription'];
} {
  const db = getDb();
  const ws = db.prepare('SELECT plan_tier FROM workspaces WHERE id = ?').get(workspaceId) as
    | { plan_tier: string }
    | undefined;
  const sub = db
    .prepare(
      `SELECT plan_tier, status, cancel_at_period_end, current_period_start, current_period_end,
              grace_period_ends_at, stripe_customer_id
       FROM subscriptions WHERE workspace_id = ? LIMIT 1`
    )
    .get(workspaceId) as Record<string, any> | undefined;

  const rawTier = ((sub?.plan_tier || ws?.plan_tier || 'free') as string).toLowerCase();
  const validTier: PlanTier =
    rawTier === 'creator' || rawTier === 'pro' || rawTier === 'agency' ? rawTier : 'free';

  const status = String(sub?.status || 'active');
  const nowIso = new Date().toISOString();

  let effectiveTier: PlanTier = validTier;
  if (status === 'canceled' || status === 'incomplete_expired' || status === 'unpaid') {
    effectiveTier = 'free';
  } else if (status === 'past_due') {
    const graceEnd = sub?.grace_period_ends_at ? String(sub.grace_period_ends_at) : null;
    if (graceEnd && nowIso > graceEnd) {
      effectiveTier = 'free';
    }
  }

  return {
    effectiveTier,
    subscription: {
      planTier: effectiveTier,
      status,
      cancelAtPeriodEnd: Boolean(sub?.cancel_at_period_end),
      currentPeriodStart: sub?.current_period_start || null,
      currentPeriodEnd: sub?.current_period_end || null,
      gracePeriodEndsAt: sub?.grace_period_ends_at || null,
      stripeCustomerId: sub?.stripe_customer_id || null,
    },
  };
}

export function getWorkspacePeriodUsage(workspaceId: string, periodMonth = new Date().toISOString().slice(0, 7)) {
  const db = getDb();
  const rows = db
    .prepare(
      `SELECT metric_name, SUM(quantity) AS total
       FROM usage_records
       WHERE workspace_id = ? AND period_month = ?
       GROUP BY metric_name`
    )
    .all(workspaceId, periodMonth) as Array<{ metric_name: string; total: number }>;

  const map: Record<string, number> = {};
  for (const r of rows) {
    map[r.metric_name] = Number(r.total || 0);
  }

  const acctCountRow = db
    .prepare(
      `SELECT COUNT(*) AS cnt FROM social_accounts
       WHERE workspace_id = ? AND connection_status != 'disconnected'`
    )
    .get(workspaceId) as { cnt: number };

  const wsOwner = db.prepare('SELECT owner_id FROM workspaces WHERE id = ?').get(workspaceId) as
    | { owner_id: string }
    | undefined;
  const wsCountRow = wsOwner
    ? (db.prepare('SELECT COUNT(*) AS cnt FROM workspaces WHERE owner_id = ?').get(wsOwner.owner_id) as {
        cnt: number;
      })
    : { cnt: 1 };

  const svStorageRow = db
    .prepare('SELECT COALESCE(SUM(file_size_bytes), 0) AS total FROM source_videos WHERE workspace_id = ?')
    .get(workspaceId) as { total: number };

  const sourceMinutes = Number((map.source_minutes || 0).toFixed(2));
  return {
    periodMonth,
    sourceMinutes,
    sourceHours: Number((sourceMinutes / 60).toFixed(2)),
    aiCandidates: Math.round(map.ai_candidates || 0),
    aiAnalyses: Math.round(map.ai_analyses || 0),
    renderedClips: Math.round(map.rendered_clips || 0),
    downloadedExports: Math.round(map.downloaded_exports || 0),
    storageBytes: Math.max(Number(svStorageRow.total || 0), Math.round(map.storage_bytes || 0)),
    priorityRenders: Math.round(map.priority_renders || 0),
    autopilotRuns: Math.round(map.autopilot_runs || 0),
    connectedAccounts: Number(acctCountRow.cnt || 0),
    workspacesCount: Number(wsCountRow.cnt || 1),
  };
}

export function getWorkspaceEntitlementState(
  workspaceId: string,
  periodMonth = new Date().toISOString().slice(0, 7)
): EntitlementStatePayload {
  const plans = getConfigurablePlans();
  const { effectiveTier, subscription } = resolveEffectivePlanTier(workspaceId);
  const plan = plans[effectiveTier];
  const usage = getWorkspacePeriodUsage(workspaceId, periodMonth);

  const checks = [
    {
      metric: 'source_hours',
      label: 'Source video hours',
      current: usage.sourceHours,
      limit: plan.sourceHoursPerMonth,
    },
    {
      metric: 'ai_candidates',
      label: 'AI clip candidates',
      current: usage.aiCandidates,
      limit: plan.aiCandidatesPerMonth,
    },
    {
      metric: 'rendered_clips',
      label: 'Finished renders',
      current: usage.renderedClips,
      limit: plan.renderedClipsPerMonth,
    },
    {
      metric: 'downloaded_exports',
      label: 'Downloaded exports',
      current: usage.downloadedExports,
      limit: plan.downloadedExportsPerMonth,
    },
  ];

  const warnings = checks
    .map((c) => {
      const percent = Math.min(100, Math.round((c.current / Math.max(1, c.limit)) * 100));
      return {
        metric: c.metric,
        label: c.label,
        percent,
        reached: c.current >= c.limit,
      };
    })
    .filter((w) => w.percent >= 80);

  return {
    plan,
    subscription,
    periodMonth,
    resetDate: subscription.currentPeriodEnd || getNextMonthlyResetDate(periodMonth),
    stripeMode: getStripeMode(),
    usage: {
      sourceMinutes: usage.sourceMinutes,
      sourceHours: usage.sourceHours,
      aiCandidates: usage.aiCandidates,
      aiAnalyses: usage.aiAnalyses,
      renderedClips: usage.renderedClips,
      downloadedExports: usage.downloadedExports,
      connectedAccounts: usage.connectedAccounts,
      workspacesCount: usage.workspacesCount,
      storageBytes: usage.storageBytes,
      priorityRenders: usage.priorityRenders,
      autopilotRuns: usage.autopilotRuns,
    },
    warnings,
    allPlans: [plans.free, plans.creator, plans.pro, plans.agency],
    stripeConfigured: Boolean(process.env.STRIPE_SECRET_KEY?.trim()),
  };
}

export function recordUsageMetric(params: {
  workspaceId: string;
  userId: string;
  metricName: UsageMetricName;
  quantity: number;
  periodMonth?: string;
  referenceId?: string | null;
  description?: string | null;
}) {
  if (!Number.isFinite(params.quantity) || params.quantity <= 0) return;
  const db = getDb();
  const now = new Date().toISOString();
  const periodMonth = params.periodMonth || now.slice(0, 7);
  db.prepare(
    `INSERT INTO usage_records (id, workspace_id, user_id, metric_name, quantity, period_month, reference_id, description, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    crypto.randomUUID(),
    params.workspaceId,
    params.userId,
    params.metricName,
    params.quantity,
    periodMonth,
    params.referenceId ?? null,
    params.description ?? null,
    now
  );
}

export function getWorkspaceUsageLedger(
  workspaceId: string,
  periodMonth?: string,
  limit = 60
): UsageLedgerEntry[] {
  const db = getDb();
  const safeLimit = Math.max(1, Math.min(200, limit));
  const rows = (periodMonth
    ? db
        .prepare(
          `SELECT id, workspace_id, user_id, metric_name, quantity, period_month, reference_id, description, created_at
           FROM usage_records
           WHERE workspace_id = ? AND period_month = ?
           ORDER BY created_at DESC LIMIT ?`
        )
        .all(workspaceId, periodMonth, safeLimit)
    : db
        .prepare(
          `SELECT id, workspace_id, user_id, metric_name, quantity, period_month, reference_id, description, created_at
           FROM usage_records
           WHERE workspace_id = ?
           ORDER BY created_at DESC LIMIT ?`
        )
        .all(workspaceId, safeLimit)) as Array<Record<string, any>>;

  return rows.map((r) => ({
    id: r.id,
    workspaceId: r.workspace_id,
    userId: r.user_id,
    metricName: r.metric_name,
    quantity: Number(r.quantity || 0),
    periodMonth: r.period_month,
    referenceId: r.reference_id || null,
    description: r.description || null,
    createdAt: r.created_at,
  }));
}

export function assertEntitlement(
  workspaceId: string,
  action: EntitlementAction,
  additionalAmount = 0
): EntitlementStatePayload {
  const state = getWorkspaceEntitlementState(workspaceId);
  const { plan, usage } = state;
  const upgradeTo = getRecommendedUpgradeTier(plan.tier);

  if (action === 'upload_source') {
    const limitMin = plan.sourceHoursPerMonth * 60;
    if (usage.sourceMinutes + additionalAmount > limitMin) {
      throw new EntitlementError({
        message: `Monthly source-video limit reached (${usage.sourceHours}/${plan.sourceHoursPerMonth} hrs on ${plan.name}). Upgrade to ${DEFAULT_PLANS[upgradeTo].name} for higher capacity—your existing projects remain safely preserved.`,
        metric: 'source_hours',
        currentUsage: usage.sourceHours,
        limit: plan.sourceHoursPerMonth,
        recommendedPlan: upgradeTo,
      });
    }
  } else if (action === 'storage_bytes') {
    if (usage.storageBytes + additionalAmount > plan.storageQuotaBytes) {
      const usedGb = Number((usage.storageBytes / (1024 * 1024 * 1024)).toFixed(2));
      const limitGb = Number((plan.storageQuotaBytes / (1024 * 1024 * 1024)).toFixed(1));
      throw new EntitlementError({
        message: `Workspace storage quota reached (${usedGb}/${limitGb} GB on ${plan.name}). Upgrade to ${DEFAULT_PLANS[upgradeTo].name} for more media storage.`,
        metric: 'storage_bytes',
        currentUsage: usage.storageBytes,
        limit: plan.storageQuotaBytes,
        recommendedPlan: upgradeTo,
      });
    }
  } else if (action === 'ai_candidates') {
    if (usage.aiCandidates + additionalAmount > plan.aiCandidatesPerMonth) {
      throw new EntitlementError({
        message: `Monthly AI candidate quota reached (${usage.aiCandidates}/${plan.aiCandidatesPerMonth} on ${plan.name}). Upgrade to ${DEFAULT_PLANS[upgradeTo].name} to discover more clips.`,
        metric: 'ai_candidates',
        currentUsage: usage.aiCandidates,
        limit: plan.aiCandidatesPerMonth,
        recommendedPlan: upgradeTo,
      });
    }
  } else if (action === 'render_clip') {
    if (usage.renderedClips + additionalAmount > plan.renderedClipsPerMonth) {
      throw new EntitlementError({
        message: `Monthly finished clip render limit reached (${usage.renderedClips}/${plan.renderedClipsPerMonth} on ${plan.name}). Your draft edits are saved—upgrade to ${DEFAULT_PLANS[upgradeTo].name} to render additional clips.`,
        metric: 'rendered_clips',
        currentUsage: usage.renderedClips,
        limit: plan.renderedClipsPerMonth,
        recommendedPlan: upgradeTo,
      });
    }
  } else if (action === 'download_export') {
    if (usage.downloadedExports + additionalAmount > plan.downloadedExportsPerMonth) {
      throw new EntitlementError({
        message: `Monthly export download limit reached (${usage.downloadedExports}/${plan.downloadedExportsPerMonth} on ${plan.name}). Upgrade to ${DEFAULT_PLANS[upgradeTo].name} to continue downloading.`,
        metric: 'downloaded_exports',
        currentUsage: usage.downloadedExports,
        limit: plan.downloadedExportsPerMonth,
        recommendedPlan: upgradeTo,
      });
    }
  } else if (action === 'connect_account') {
    if (usage.connectedAccounts >= plan.maxConnectedAccounts) {
      throw new EntitlementError({
        message: `Connected social account limit reached (${usage.connectedAccounts}/${plan.maxConnectedAccounts} on ${plan.name}). Upgrade to ${DEFAULT_PLANS[upgradeTo].name} to link more channels.`,
        metric: 'connected_accounts',
        currentUsage: usage.connectedAccounts,
        limit: plan.maxConnectedAccounts,
        recommendedPlan: upgradeTo,
      });
    }
  } else if (action === 'create_workspace') {
    if (usage.workspacesCount >= plan.maxWorkspaces) {
      throw new EntitlementError({
        message: `Workspace limit reached (${usage.workspacesCount}/${plan.maxWorkspaces} on ${plan.name}). Upgrade to Pro or Agency for multi-workspace client separation.`,
        metric: 'workspaces',
        currentUsage: usage.workspacesCount,
        limit: plan.maxWorkspaces,
        recommendedPlan: plan.tier === 'pro' ? 'agency' : 'pro',
      });
    }
  } else if (action === 'enable_autopilot') {
    if (!plan.autopilotAllowed) {
      throw new EntitlementError({
        message: `Autopilot publishing requires Creator ($19/mo) or higher. Your Free plan includes manual calendar scheduling and all Studio editing features.`,
        metric: 'autopilot',
        currentUsage: 0,
        limit: 0,
        recommendedPlan: 'creator',
        status: 403,
      });
    }
  }

  return state;
}

/**
 * Atomically verifies entitlement and reserves quota inside a SQLite BEGIN IMMEDIATE
 * write lock so concurrent requests cannot race past monthly caps.
 */
export function reserveEntitlementAndRecordUsage(params: {
  workspaceId: string;
  userId: string;
  action: EntitlementAction;
  metricName: UsageMetricName;
  quantity?: number;
  requestedQuantity?: number;
  referenceId?: string | null;
  description?: string | null;
}): EntitlementStatePayload {
  const qty = Number(params.quantity ?? params.requestedQuantity ?? 0);
  if (!Number.isFinite(qty) || qty <= 0) {
    throw new Error('Usage reservation quantity must be a positive finite number.');
  }

  const db = getDb();
  db.exec('BEGIN IMMEDIATE;');
  try {
    const checkAmount =
      params.action === 'render_clip' || params.action === 'download_export' || params.action === 'ai_candidates'
        ? Math.max(1, qty)
        : qty;

    const state = assertEntitlement(params.workspaceId, params.action, checkAmount);
    recordUsageMetric({
      workspaceId: params.workspaceId,
      userId: params.userId,
      metricName: params.metricName,
      quantity: qty,
      referenceId: params.referenceId,
      description: params.description,
    });
    db.exec('COMMIT;');
    return state;
  } catch (err) {
    db.exec('ROLLBACK;');
    throw err;
  }
}
