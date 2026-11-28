import crypto from 'node:crypto';
import { getDb } from '../db/sqlite.ts';
import { createNotification, recordAuditLog } from './auditService.ts';
import {
  assertEntitlement,
  getWorkspaceEntitlementState,
  recordUsageMetric,
} from './entitlementService.ts';
import { acceptCandidateAsClip, triggerClipRender } from './projectService.ts';
import { createOrSchedulePost } from './socialDistributionService.ts';
import type { AutopilotRulesConfig, SocialPlatformKey } from '../../src/types/loop.ts';

export const DEFAULT_AUTOPILOT_RULES: AutopilotRulesConfig = {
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
};

export function getAutopilotConfig(workspaceId: string): {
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
} {
  const db = getDb();
  const ws = db
    .prepare('SELECT autopilot_enabled, autopilot_rules FROM workspaces WHERE id = ?')
    .get(workspaceId) as { autopilot_enabled: number; autopilot_rules: string } | undefined;

  let parsed: Partial<AutopilotRulesConfig> = {};
  try {
    if (ws?.autopilot_rules) parsed = JSON.parse(ws.autopilot_rules);
  } catch {
    parsed = {};
  }

  const runs = db
    .prepare(
      `SELECT id, status, summary, clips_prepared, posts_queued, created_at
       FROM autopilot_runs
       WHERE workspace_id = ?
       ORDER BY created_at DESC LIMIT 10`
    )
    .all(workspaceId) as Array<Record<string, any>>;

  return {
    enabled: Boolean(ws?.autopilot_enabled),
    rules: { ...DEFAULT_AUTOPILOT_RULES, ...parsed },
    recentRuns: runs.map((r) => ({
      id: r.id,
      status: r.status,
      summary: r.summary,
      clipsPrepared: Number(r.clips_prepared || 0),
      postsQueued: Number(r.posts_queued || 0),
      createdAt: r.created_at,
    })),
  };
}

export function saveAutopilotConfig(params: {
  workspaceId: string;
  userId: string;
  enabled: boolean;
  rules: Partial<AutopilotRulesConfig>;
}) {
  if (params.enabled) {
    assertEntitlement(params.workspaceId, 'enable_autopilot');
  }

  const db = getDb();
  const current = getAutopilotConfig(params.workspaceId);
  const merged: AutopilotRulesConfig = {
    ...current.rules,
    ...params.rules,
  };

  if (params.enabled && !merged.requireApproval) {
    const connected = db
      .prepare(
        `SELECT COUNT(*) AS cnt FROM social_accounts
         WHERE workspace_id = ? AND connection_status = 'connected'`
      )
      .get(params.workspaceId) as { cnt: number };
    if (Number(connected.cnt || 0) === 0) {
      throw new Error(
        'Connect at least one authorized OAuth social account before turning off approval-gated draft mode.'
      );
    }
  }

  const now = new Date().toISOString();
  db.prepare('UPDATE workspaces SET autopilot_enabled = ?, autopilot_rules = ?, updated_at = ? WHERE id = ?').run(
    params.enabled ? 1 : 0,
    JSON.stringify(merged),
    now,
    params.workspaceId
  );

  recordAuditLog({
    userId: params.userId,
    workspaceId: params.workspaceId,
    action: params.enabled ? 'autopilot.enabled' : 'autopilot.paused',
    resourceType: 'workspace',
    resourceId: params.workspaceId,
    metadata: {
      maxPostsPerDay: merged.maxPostsPerDay,
      requireApproval: merged.requireApproval,
      minRelevanceScore: merged.minRelevanceScore,
    },
  });

  return getAutopilotConfig(params.workspaceId);
}

export function emergencyPauseAutopilot(workspaceId: string, userId: string) {
  const db = getDb();
  const now = new Date().toISOString();
  db.exec('BEGIN');
  try {
    db.prepare('UPDATE workspaces SET autopilot_enabled = 0, updated_at = ? WHERE id = ?').run(now, workspaceId);
    db.prepare(
      `UPDATE scheduled_posts SET status = 'draft', updated_at = ?
       WHERE workspace_id = ? AND status = 'scheduled'`
    ).run(now, workspaceId);
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }

  recordAuditLog({
    userId,
    workspaceId,
    action: 'autopilot.emergency_paused',
    resourceType: 'workspace',
    resourceId: workspaceId,
  });

  createNotification({
    userId,
    workspaceId,
    title: 'Autopilot Emergency Pause Activated',
    message: 'Autonomous publishing is paused and pending scheduled posts were moved back to Drafts.',
    category: 'distribution',
  });
}

export function runAutopilotPipeline(workspaceId: string, userId: string) {
  assertEntitlement(workspaceId, 'enable_autopilot');
  const config = getAutopilotConfig(workspaceId);
  if (!config.enabled) {
    throw new Error('Enable Autopilot before running the autonomous workflow.');
  }

  const entitlement = getWorkspaceEntitlementState(workspaceId);
  if (entitlement.usage.sourceMinutes >= config.rules.monthlyProcessingLimitMinutes) {
    throw new Error(
      `Autopilot safety limit reached (${entitlement.usage.sourceMinutes}m / ${config.rules.monthlyProcessingLimitMinutes}m monthly cap).`
    );
  }

  const db = getDb();
  // Step 1-3: Detect eligible candidates matching rules & exclusions
  const candidates = db
    .prepare(
      `SELECT cc.*
       FROM clip_candidates cc
       WHERE cc.workspace_id = ? AND cc.status = 'suggested' AND cc.relevance_score >= ?
       ORDER BY cc.relevance_score DESC
       LIMIT 10`
    )
    .all(workspaceId, config.rules.minRelevanceScore) as Array<Record<string, any>>;

  const excludedCats = new Set(config.rules.excludedCategories.map((s) => s.toLowerCase()));
  const excludedTopics = config.rules.excludedTopics.map((s) => s.toLowerCase()).filter(Boolean);

  const eligible = candidates.filter((c) => {
    const cat = String(c.content_category || '').toLowerCase();
    if (excludedCats.has(cat)) return false;
    const text = `${c.title} ${c.hook_line} ${c.transcript_excerpt}`.toLowerCase();
    return !excludedTopics.some((t) => text.includes(t));
  });

  let clipsPrepared = 0;
  let postsQueued = 0;
  const maxBatch = Math.min(config.rules.maxPostsPerDay || 2, 3);

  for (const cand of eligible.slice(0, maxBatch)) {
    try {
      const clip = acceptCandidateAsClip({
        candidateId: cand.id,
        workspaceId,
        userId,
      });
      clipsPrepared += 1;

      if (clip.sourceVideoId) {
        try {
          triggerClipRender(clip.id, workspaceId, userId);
        } catch {
          // quota reached or render failed gracefully
        }
      }

      const targetPlatform: SocialPlatformKey = config.rules.selectedPlatforms[0] || 'youtube';
      createOrSchedulePost({
        workspaceId,
        userId,
        clipId: clip.id,
        platform: targetPlatform,
        title: clip.title,
        description: cand.suggested_description || cand.hook_line,
        hashtags: `#${String(cand.content_category || 'shorts').toLowerCase().replace(/[^a-z0-9]/g, '')}`,
        mode: 'draft', // Always safely approval-gated on creation until user approves or connects active render
      });
      postsQueued += 1;
    } catch {
      break;
    }
  }

  const now = new Date().toISOString();
  const runId = crypto.randomUUID();
  const summary =
    clipsPrepared > 0
      ? `Prepared ${clipsPrepared} Studio clips and ${postsQueued} approval-gated drafts within workspace safety caps.`
      : 'No new qualifying candidates exceeded threshold or cleared topic exclusions.';

  db.prepare(
    `INSERT INTO autopilot_runs (id, workspace_id, user_id, status, summary, clips_prepared, posts_queued, created_at)
     VALUES (?, ?, ?, 'completed', ?, ?, ?, ?)`
  ).run(runId, workspaceId, userId, summary, clipsPrepared, postsQueued, now);

  recordUsageMetric({
    workspaceId,
    userId,
    metricName: 'autopilot_runs',
    quantity: 1,
    referenceId: runId,
    description: `Autopilot pipeline (${clipsPrepared} clips prepared, ${postsQueued} drafts queued)`,
  });

  recordAuditLog({
    userId,
    workspaceId,
    action: 'autopilot.run_completed',
    resourceType: 'autopilot_run',
    resourceId: runId,
    metadata: { clipsPrepared, postsQueued },
  });

  return { runId, summary, clipsPrepared, postsQueued };
}

const JS_DAY_TO_ABBR = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

export function isWithinAutopilotScheduleWindow(
  rules: Pick<AutopilotRulesConfig, 'permittedDays' | 'timeWindowStart' | 'timeWindowEnd'>,
  date: Date = new Date()
): boolean {
  const dayAbbr = JS_DAY_TO_ABBR[date.getUTCDay()];
  if (Array.isArray(rules.permittedDays) && rules.permittedDays.length > 0 && !rules.permittedDays.includes(dayAbbr)) {
    return false;
  }
  const startParts = String(rules.timeWindowStart || '00:00').split(':').map(Number);
  const endParts = String(rules.timeWindowEnd || '23:59').split(':').map(Number);
  const startMin = (startParts[0] || 0) * 60 + (startParts[1] || 0);
  const endMin = (endParts[0] || 23) * 60 + (endParts[1] || 59);
  const currentMin = date.getUTCHours() * 60 + date.getUTCMinutes();
  if (endMin >= startMin) {
    return currentMin >= startMin && currentMin <= endMin;
  }
  return currentMin >= startMin || currentMin <= endMin;
}

export function runScheduledAutopilotSweep(nowDate: Date = new Date()): number {
  const db = getDb();
  const enabledWorkspaces = db
    .prepare('SELECT id, owner_id FROM workspaces WHERE autopilot_enabled = 1')
    .all() as Array<{ id: string; owner_id: string }>;

  let triggered = 0;
  const todayPrefix = nowDate.toISOString().slice(0, 10);

  for (const ws of enabledWorkspaces) {
    try {
      const cfg = getAutopilotConfig(ws.id);
      if (!cfg.enabled) continue;
      if (!isWithinAutopilotScheduleWindow(cfg.rules, nowDate)) continue;

      const todayCountRow = db
        .prepare(
          `SELECT COUNT(*) AS cnt FROM scheduled_posts
           WHERE workspace_id = ? AND created_at >= ?`
        )
        .get(ws.id, `${todayPrefix}T00:00:00.000Z`) as { cnt: number };
      if (Number(todayCountRow?.cnt || 0) >= Math.max(1, cfg.rules.maxPostsPerDay || 2)) {
        continue;
      }

      const res = runAutopilotPipeline(ws.id, ws.owner_id);
      if (res.clipsPrepared > 0) triggered += 1;
    } catch {
      // keep autonomous sweep isolated per workspace
    }
  }
  return triggered;
}

