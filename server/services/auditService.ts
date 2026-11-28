import crypto from 'node:crypto';
import { getDb } from '../db/sqlite.ts';
import { emitWorkspaceEvent } from './realtimeHub.ts';

export function recordAuditLog(params: {
  userId?: string | null;
  workspaceId?: string | null;
  action: string;
  resourceType: string;
  resourceId?: string | null;
  metadata?: Record<string, unknown>;
  ipAddress?: string | null;
}) {
  const db = getDb();
  const id = crypto.randomUUID();
  const now = new Date().toISOString();
  db.prepare(
    `INSERT INTO audit_logs (id, user_id, workspace_id, action, resource_type, resource_id, metadata, ip_address, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    id,
    params.userId ?? null,
    params.workspaceId ?? null,
    params.action,
    params.resourceType,
    params.resourceId ?? null,
    JSON.stringify(params.metadata ?? {}),
    params.ipAddress ?? null,
    now
  );
}

export function createNotification(params: {
  userId: string;
  workspaceId: string;
  title: string;
  message: string;
  category?: 'system' | 'render' | 'ai' | 'distribution' | 'billing';
}) {
  const db = getDb();
  const id = crypto.randomUUID();
  const now = new Date().toISOString();
  const category = params.category ?? 'system';
  db.prepare(
    `INSERT INTO notifications (id, user_id, workspace_id, title, message, category, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)`
  ).run(id, params.userId, params.workspaceId, params.title, params.message, category, now);

  emitWorkspaceEvent(params.workspaceId, 'notification:created', {
    notification: {
      id,
      title: params.title,
      message: params.message,
      category,
      readAt: null,
      createdAt: now,
    },
  });
}
