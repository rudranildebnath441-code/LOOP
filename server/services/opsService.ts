import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { DATA_DIR, UPLOADS_DIR } from '../config/env.ts';
import { getDb } from '../db/sqlite.ts';
import { assertSafeExternalUrl } from '../utils/urlSecurity.ts';
import type { AiUsageSummary, OpsHealthSnapshot, SystemAlertRecord } from '../../src/types/loop.ts';

const SENSITIVE_KEY_PATTERN =
  /^(.*(?:token|password|secret|authorization|cookie|api[-_]?key|private[-_]?key|hash).*)$/i;

export function redactSensitiveData(value: unknown, depth = 0): unknown {
  if (depth > 6) return '[Truncated]';
  if (value === null || value === undefined) return value;

  if (typeof value === 'string') {
    let out = value;
    // Redact Bearer tokens and common key prefixes if present inside log strings
    out = out.replace(/Bearer\s+[A-Za-z0-9\-._~+/]+=*/gi, 'Bearer [REDACTED]');
    out = out.replace(/\b(sk_live|sk_test|whsec|AIza|dg_|re_|ghp_|xoxb-)[A-Za-z0-9_\-]{8,}\b/g, '$1[REDACTED]');
    return out;
  }

  if (Array.isArray(value)) {
    return value.map((item) => redactSensitiveData(item, depth + 1));
  }

  if (typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (SENSITIVE_KEY_PATTERN.test(k)) {
        out[k] = '[REDACTED]';
      } else {
        out[k] = redactSensitiveData(v, depth + 1);
      }
    }
    return out;
  }

  return value;
}

export function logStructuredEvent(input: {
  level?: 'info' | 'warn' | 'error';
  event: string;
  requestId?: string | null;
  workspaceId?: string | null;
  userId?: string | null;
  jobId?: string | null;
  projectId?: string | null;
  stage?: string | null;
  errorCategory?: string | null;
  durationMs?: number | null;
  metadata?: Record<string, unknown>;
}) {
  const payload = redactSensitiveData({
    ts: new Date().toISOString(),
    level: input.level || 'info',
    event: input.event,
    requestId: input.requestId || undefined,
    workspaceId: input.workspaceId || undefined,
    userId: input.userId || undefined,
    jobId: input.jobId || undefined,
    projectId: input.projectId || undefined,
    stage: input.stage || undefined,
    errorCategory: input.errorCategory || undefined,
    durationMs: typeof input.durationMs === 'number' ? Math.round(input.durationMs) : undefined,
    metadata: input.metadata || undefined,
  });

  const line = JSON.stringify(payload);
  if (input.level === 'error') {
    console.error(line);
  } else if (process.env.NODE_ENV !== 'test' || process.env.LOOP_VERBOSE_LOGS === '1') {
    console.log(line);
  }
}

const latencySamples: number[] = [];
const MAX_LATENCY_SAMPLES = 250;
let totalHttpRequests = 0;
let status4xxCount = 0;
let status5xxCount = 0;

const failureCounters: Record<
  'upload' | 'ai' | 'transcription' | 'ffmpeg' | 'sse' | 'publish' | 'stripe',
  number
> = {
  upload: 0,
  ai: 0,
  transcription: 0,
  ffmpeg: 0,
  sse: 0,
  publish: 0,
  stripe: 0,
};

let activeWorkersGauge = 0;
let lastBackupState: {
  verifiedAt: string | null;
  integrityOk: boolean | null;
  sizeBytes: number | null;
} = {
  verifiedAt: null,
  integrityOk: null,
  sizeBytes: null,
};

export function setActiveWorkersGauge(count: number) {
  activeWorkersGauge = Math.max(0, count);
}

export function recordHttpRequestMetric(status: number, durationMs: number) {
  totalHttpRequests += 1;
  if (status >= 400 && status < 500) status4xxCount += 1;
  if (status >= 500) status5xxCount += 1;

  if (Number.isFinite(durationMs) && durationMs >= 0) {
    latencySamples.push(Math.round(durationMs));
    if (latencySamples.length > MAX_LATENCY_SAMPLES) {
      latencySamples.shift();
    }
  }
}

export function incrementFailureCounter(
  category: 'upload' | 'ai' | 'transcription' | 'ffmpeg' | 'sse' | 'publish' | 'stripe'
) {
  failureCounters[category] += 1;
}

export function estimateGeminiCostUsd(model: string, inputTokens: number, outputTokens: number): number {
  const isPro = /pro/i.test(model);
  const inputRatePer1M = isPro ? 1.25 : 0.075;
  const outputRatePer1M = isPro ? 5.0 : 0.30;
  const cost = (inputTokens / 1_000_000) * inputRatePer1M + (outputTokens / 1_000_000) * outputRatePer1M;
  return Math.round(cost * 1_000_000) / 1_000_000;
}

export function getMaxDailyAiCostUsdPerWorkspace(): number {
  const parsed = Number(process.env.MAX_DAILY_AI_COST_USD_PER_WORKSPACE || '15');
  return Number.isFinite(parsed) && parsed > 0 ? parsed : 15;
}

export function assertWorkspaceAiBudget(workspaceId: string): {
  allowed: boolean;
  spentTodayUsd: number;
  limitUsd: number;
} {
  const db = getDb();
  const limitUsd = getMaxDailyAiCostUsdPerWorkspace();
  const since = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();
  const row = db
    .prepare(
      `SELECT COALESCE(SUM(estimated_cost_usd), 0) AS spent
       FROM ai_usage_logs
       WHERE workspace_id = ? AND created_at >= ? AND status = 'completed'`
    )
    .get(workspaceId, since) as { spent: number } | undefined;
  const spentTodayUsd = Number((row?.spent || 0).toFixed(6));

  if (spentTodayUsd >= limitUsd) {
    recordSystemAlert({
      workspaceId,
      severity: 'warning',
      category: 'ai_budget',
      title: 'Workspace daily AI cost cap reached',
      message: `Workspace spent $${spentTodayUsd.toFixed(4)} in the last 24h against the $${limitUsd.toFixed(
        2
      )} daily limit.`,
    });
    throw new Error(
      `Daily AI budget limit ($${limitUsd.toFixed(2)}) reached for this workspace. Try again tomorrow or adjust MAX_DAILY_AI_COST_USD_PER_WORKSPACE.`
    );
  }

  return { allowed: true, spentTodayUsd, limitUsd };
}

export function recordAiUsage(input: {
  workspaceId?: string | null;
  userId?: string | null;
  operation: string;
  provider: string;
  model: string;
  inputTokens?: number;
  outputTokens?: number;
  estimatedCostUsd?: number;
  durationMs: number;
  status: 'completed' | 'failed' | 'fallback';
  errorCategory?: string | null;
}) {
  try {
    const db = getDb();
    const inTokens = Math.max(0, Math.round(input.inputTokens || 0));
    const outTokens = Math.max(0, Math.round(input.outputTokens || 0));
    const cost =
      typeof input.estimatedCostUsd === 'number'
        ? input.estimatedCostUsd
        : input.provider === 'gemini'
          ? estimateGeminiCostUsd(input.model, inTokens, outTokens)
          : 0;

    db.prepare(
      `INSERT INTO ai_usage_logs (
        id, workspace_id, user_id, operation, provider, model, input_tokens, output_tokens,
        estimated_cost_usd, duration_ms, status, error_category, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      crypto.randomUUID(),
      input.workspaceId || null,
      input.userId || null,
      input.operation,
      input.provider,
      input.model,
      inTokens,
      outTokens,
      cost,
      Math.max(0, Math.round(input.durationMs)),
      input.status,
      input.errorCategory || null,
      new Date().toISOString()
    );
  } catch {
    // Non-fatal telemetry write
  }
}

export function getWorkspaceAiCostSummary(workspaceId?: string): AiUsageSummary {
  const db = getDb();
  const limitUsd = getMaxDailyAiCostUsdPerWorkspace();
  const since = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();

  const dailyRow = (
    workspaceId
      ? db
          .prepare(
            `SELECT COALESCE(SUM(estimated_cost_usd), 0) AS cost
             FROM ai_usage_logs
             WHERE workspace_id = ? AND created_at >= ?`
          )
          .get(workspaceId, since)
      : db
          .prepare(
            `SELECT COALESCE(SUM(estimated_cost_usd), 0) AS cost
             FROM ai_usage_logs
             WHERE created_at >= ?`
          )
          .get(since)
  ) as { cost: number } | undefined;

  const totalRow = (
    workspaceId
      ? db
          .prepare(
            `SELECT COALESCE(SUM(estimated_cost_usd), 0) AS cost, COUNT(*) AS cnt
             FROM ai_usage_logs
             WHERE workspace_id = ?`
          )
          .get(workspaceId)
      : db
          .prepare(
            `SELECT COALESCE(SUM(estimated_cost_usd), 0) AS cost, COUNT(*) AS cnt
             FROM ai_usage_logs`
          )
          .get()
  ) as { cost: number; cnt: number } | undefined;

  const logs = (
    workspaceId
      ? db
          .prepare(
            `SELECT id, operation, provider, model, input_tokens, output_tokens,
                    estimated_cost_usd, duration_ms, status, created_at
             FROM ai_usage_logs
             WHERE workspace_id = ?
             ORDER BY created_at DESC LIMIT 15`
          )
          .all(workspaceId)
      : db
          .prepare(
            `SELECT id, operation, provider, model, input_tokens, output_tokens,
                    estimated_cost_usd, duration_ms, status, created_at
             FROM ai_usage_logs
             ORDER BY created_at DESC LIMIT 15`
          )
          .all()
  ) as Array<Record<string, any>>;

  return {
    workspaceDailyCostUsd: Number((dailyRow?.cost || 0).toFixed(6)),
    workspaceDailyLimitUsd: limitUsd,
    workspaceTotalCostUsd: Number((totalRow?.cost || 0).toFixed(6)),
    workspaceTotalCalls: totalRow?.cnt || 0,
    recentLogs: logs.map((l) => ({
      id: l.id,
      operation: l.operation,
      provider: l.provider,
      model: l.model,
      inputTokens: l.input_tokens || 0,
      outputTokens: l.output_tokens || 0,
      estimatedCostUsd: Number((l.estimated_cost_usd || 0).toFixed(6)),
      durationMs: l.duration_ms || 0,
      status: l.status,
      createdAt: l.created_at,
    })),
  };
}

export function recordSystemAlert(input: {
  workspaceId?: string | null;
  severity: 'info' | 'warning' | 'critical';
  category: string;
  title: string;
  message: string;
}) {
  try {
    const db = getDb();
    const id = crypto.randomUUID();
    const now = new Date().toISOString();
    db.prepare(
      `INSERT INTO system_alerts (id, workspace_id, severity, category, title, message, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`
    ).run(id, input.workspaceId || null, input.severity, input.category, input.title, input.message, now);

    logStructuredEvent({
      level: input.severity === 'critical' ? 'error' : 'warn',
      event: `alert.${input.category}`,
      workspaceId: input.workspaceId,
      metadata: { title: input.title, message: input.message, severity: input.severity },
    });

    const webhookUrl = process.env.ALERT_WEBHOOK_URL?.trim();
    if (webhookUrl && input.severity === 'critical') {
      void dispatchWebhookAlert(webhookUrl, {
        id,
        severity: input.severity,
        category: input.category,
        title: input.title,
        message: input.message,
        createdAt: now,
      });
    }
  } catch {
    // Non-fatal alert storage failure
  }
}

async function dispatchWebhookAlert(rawUrl: string, payload: Record<string, unknown>) {
  try {
    const safeUrl = await assertSafeExternalUrl(rawUrl, { resolveDns: true, allowHttp: false });
    await fetch(safeUrl.toString(), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
  } catch {
    // Ignore webhook network errors
  }
}

export function listSystemAlerts(workspaceId?: string): SystemAlertRecord[] {
  const db = getDb();
  const rows = (
    workspaceId
      ? db
          .prepare(
            `SELECT * FROM system_alerts
             WHERE workspace_id IS NULL OR workspace_id = ?
             ORDER BY created_at DESC LIMIT 20`
          )
          .all(workspaceId)
      : db.prepare(`SELECT * FROM system_alerts ORDER BY created_at DESC LIMIT 20`).all()
  ) as Array<Record<string, any>>;

  return rows.map((r) => ({
    id: r.id,
    workspaceId: r.workspace_id || null,
    severity: r.severity || 'warning',
    category: r.category,
    title: r.title,
    message: r.message,
    resolvedAt: r.resolved_at || null,
    createdAt: r.created_at,
  }));
}

function getBackupsDir(): string {
  const dir = path.resolve(DATA_DIR, 'backups');
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
  return dir;
}

export function verifyAndCreateSqliteBackup(): {
  ok: boolean;
  backupFileName: string;
  sizeBytes: number;
  integrityCheck: string;
  verifiedAt: string;
} {
  const db = getDb();
  const backupsDir = getBackupsDir();
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const backupFileName = `loop-backup-${stamp}.sqlite`;
  const backupPath = path.resolve(backupsDir, backupFileName);
  if (!backupPath.startsWith(backupsDir + path.sep)) {
    throw new Error('Invalid backup path.');
  }

  if (fs.existsSync(backupPath)) {
    fs.unlinkSync(backupPath);
  }

  // Online SQLite consistent snapshot (safe with concurrent WAL reads/writes)
  const escapedPath = backupPath.replace(/'/g, "''");
  db.exec(`VACUUM INTO '${escapedPath}';`);

  // Verify snapshot integrity by opening it read-only and running PRAGMA integrity_check
  let integrityResult = 'failed';
  const verifyDb = new DatabaseSync(backupPath, { readOnly: true });
  try {
    const row = verifyDb.prepare('PRAGMA integrity_check;').get() as
      | { integrity_check?: string }
      | undefined;
    integrityResult = row?.integrity_check || 'unknown';
  } finally {
    verifyDb.close();
  }

  const stat = fs.statSync(backupPath);
  const ok = integrityResult === 'ok' && stat.size > 0;
  const verifiedAt = new Date().toISOString();
  lastBackupState = {
    verifiedAt,
    integrityOk: ok,
    sizeBytes: stat.size,
  };

  // Prune older backups, keeping the latest 5
  const existing = fs
    .readdirSync(backupsDir)
    .filter((f) => f.startsWith('loop-backup-') && f.endsWith('.sqlite'))
    .sort()
    .reverse();
  for (const oldFile of existing.slice(5)) {
    try {
      fs.unlinkSync(path.resolve(backupsDir, oldFile));
    } catch {
      // ignore prune cleanup errors
    }
  }

  return {
    ok,
    backupFileName,
    sizeBytes: stat.size,
    integrityCheck: integrityResult,
    verifiedAt,
  };
}

function getDirectorySizeBytes(dirPath: string): number {
  if (!fs.existsSync(dirPath)) return 0;
  let total = 0;
  const entries = fs.readdirSync(dirPath, { withFileTypes: true });
  for (const entry of entries) {
    const full = path.join(dirPath, entry.name);
    if (entry.isDirectory()) {
      total += getDirectorySizeBytes(full);
    } else if (entry.isFile()) {
      try {
        total += fs.statSync(full).size;
      } catch {
        // ignore transient file unlinks
      }
    }
  }
  return total;
}

export function checkDatabaseReady(): { ok: boolean; latencyMs: number } {
  const start = Date.now();
  try {
    const db = getDb();
    db.prepare('SELECT 1 AS ready').get();
    return { ok: true, latencyMs: Date.now() - start };
  } catch {
    return { ok: false, latencyMs: Date.now() - start };
  }
}

export function getOpsHealthSnapshot(workspaceId?: string): OpsHealthSnapshot {
  const dbCheck = checkDatabaseReady();
  const db = getDb();

  let queued = 0;
  let processing = 0;
  let retrying = 0;
  let deadLetter = 0;

  if (dbCheck.ok) {
    const counts = db
      .prepare(`SELECT status, COUNT(*) AS cnt FROM render_jobs GROUP BY status`)
      .all() as Array<{ status: string; cnt: number }>;
    for (const c of counts) {
      if (c.status === 'queued') queued = c.cnt;
      else if (c.status === 'processing') processing = c.cnt;
      else if (c.status === 'retrying') retrying = c.cnt;
    }
    const dlqRow = db
      .prepare(`SELECT COUNT(*) AS cnt FROM dead_letter_jobs WHERE requeued_at IS NULL`)
      .get() as { cnt: number } | undefined;
    deadLetter = dlqRow?.cnt || 0;
  }

  const sortedLatencies = [...latencySamples].sort((a, b) => a - b);
  const avgLatencyMs =
    sortedLatencies.length > 0
      ? Math.round(sortedLatencies.reduce((acc, v) => acc + v, 0) / sortedLatencies.length)
      : 0;
  const p95Idx = Math.max(0, Math.floor(sortedLatencies.length * 0.95) - 1);
  const p95LatencyMs = sortedLatencies.length > 0 ? sortedLatencies[p95Idx] : 0;

  const backupsDir = path.resolve(DATA_DIR, 'backups');
  const backupsCount = fs.existsSync(backupsDir)
    ? fs.readdirSync(backupsDir).filter((f) => f.endsWith('.sqlite')).length
    : 0;

  const maxConc = Number(process.env.MAX_RENDER_CONCURRENCY || '2') || 2;

  return {
    status: dbCheck.ok ? 'healthy' : 'degraded',
    checkedAt: new Date().toISOString(),
    uptimeSeconds: Math.round(process.uptime()),
    database: dbCheck,
    queue: {
      queued,
      processing,
      retrying,
      deadLetter,
      activeWorkers: activeWorkersGauge,
      maxRenderConcurrency: maxConc,
    },
    httpMetrics: {
      totalRequests: totalHttpRequests,
      status4xx: status4xxCount,
      status5xx: status5xxCount,
      avgLatencyMs,
      p95LatencyMs,
    },
    failureCounters: { ...failureCounters },
    storage: {
      uploadsBytes: getDirectorySizeBytes(UPLOADS_DIR),
      backupsCount,
      lastBackupVerifiedAt: lastBackupState.verifiedAt,
      lastBackupIntegrityOk: lastBackupState.integrityOk,
      lastBackupSizeBytes: lastBackupState.sizeBytes,
    },
    aiUsage: getWorkspaceAiCostSummary(workspaceId),
    alerts: listSystemAlerts(workspaceId),
  };
}
