import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { CHUNKS_DIR } from '../config/env.ts';
import { getDb } from '../db/sqlite.ts';
import { recordAuditLog } from './auditService.ts';
import { getCreatorSessionBundle } from './creatorDnaService.ts';
import { emitWorkspaceEvent } from './realtimeHub.ts';
import { deleteStoredMedia } from './storageService.ts';
import type { CopyrightComplaintRecord, PrivacyExportBundle } from '../../src/types/loop.ts';

function collectClipBrollKeys(studioConfigRaw: string | null | undefined): string[] {
  if (!studioConfigRaw) return [];
  try {
    const parsed = JSON.parse(studioConfigRaw) as {
      brollSuggestions?: Array<{ attachedStorageKey?: string | null }>;
    };
    return (parsed.brollSuggestions || [])
      .map((b) => b.attachedStorageKey)
      .filter((k): k is string => Boolean(k));
  } catch {
    return [];
  }
}

export async function deleteSourceVideo(
  sourceVideoId: string,
  workspaceId: string,
  userId: string
): Promise<{ deletedId: string; projectId: string }> {
  const db = getDb();
  const row = db
    .prepare('SELECT id, project_id, storage_key, thumbnail_key, file_name FROM source_videos WHERE id = ? AND workspace_id = ?')
    .get(sourceVideoId, workspaceId) as
    | { id: string; project_id: string; storage_key: string; thumbnail_key: string | null; file_name: string }
    | undefined;
  if (!row) {
    throw new Error('Source video not found in this workspace.');
  }

  const now = new Date().toISOString();
  db.exec('BEGIN');
  try {
    db.prepare(
      `UPDATE render_jobs
       SET status = 'cancelled', error_message = 'Source video deleted by user.', updated_at = ?
       WHERE project_id = ? AND workspace_id = ? AND status IN ('queued', 'processing', 'retrying')`
    ).run(now, row.project_id, workspaceId);

    db.prepare('DELETE FROM transcripts WHERE source_video_id = ? AND workspace_id = ?').run(
      sourceVideoId,
      workspaceId
    );
    db.prepare('DELETE FROM source_videos WHERE id = ? AND workspace_id = ?').run(sourceVideoId, workspaceId);
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }

  await deleteStoredMedia('video', row.storage_key);
  if (row.thumbnail_key) {
    await deleteStoredMedia('thumb', row.thumbnail_key);
  }

  recordAuditLog({
    userId,
    workspaceId,
    action: 'privacy.source_video_deleted',
    resourceType: 'source_video',
    resourceId: sourceVideoId,
    metadata: { fileName: row.file_name, projectId: row.project_id },
  });
  emitWorkspaceEvent(workspaceId, 'project:updated', { projectId: row.project_id });

  return { deletedId: sourceVideoId, projectId: row.project_id };
}

export async function deleteClip(
  clipId: string,
  workspaceId: string,
  userId: string
): Promise<{ deletedId: string; projectId: string }> {
  const db = getDb();
  const row = db
    .prepare('SELECT id, project_id, output_storage_key, title FROM clips WHERE id = ? AND workspace_id = ?')
    .get(clipId, workspaceId) as { id: string; project_id: string; output_storage_key: string | null; title: string } | undefined;
  if (!row) {
    throw new Error('Clip not found in this workspace.');
  }

  const now = new Date().toISOString();
  db.exec('BEGIN');
  try {
    db.prepare(
      `UPDATE render_jobs
       SET status = 'cancelled', error_message = 'Clip deleted by user.', updated_at = ?
       WHERE clip_id = ? AND workspace_id = ? AND status IN ('queued', 'processing', 'retrying')`
    ).run(now, clipId, workspaceId);
    db.prepare('DELETE FROM clips WHERE id = ? AND workspace_id = ?').run(clipId, workspaceId);
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }

  if (row.output_storage_key) {
    await deleteStoredMedia('render', row.output_storage_key);
  }

  recordAuditLog({
    userId,
    workspaceId,
    action: 'privacy.clip_deleted',
    resourceType: 'clip',
    resourceId: clipId,
    metadata: { title: row.title, projectId: row.project_id },
  });
  emitWorkspaceEvent(workspaceId, 'project:updated', { projectId: row.project_id });

  return { deletedId: clipId, projectId: row.project_id };
}

export async function deleteProject(
  projectId: string,
  workspaceId: string,
  userId: string
): Promise<{ deletedId: string }> {
  const db = getDb();
  const proj = db
    .prepare('SELECT id, title FROM projects WHERE id = ? AND workspace_id = ?')
    .get(projectId, workspaceId) as { id: string; title: string } | undefined;
  if (!proj) {
    throw new Error('Project not found in this workspace.');
  }

  const sourceVideos = db
    .prepare('SELECT storage_key, thumbnail_key FROM source_videos WHERE project_id = ? AND workspace_id = ?')
    .all(projectId, workspaceId) as Array<{ storage_key: string; thumbnail_key: string | null }>;
  const clips = db
    .prepare('SELECT output_storage_key, studio_config FROM clips WHERE project_id = ? AND workspace_id = ?')
    .all(projectId, workspaceId) as Array<{ output_storage_key: string | null; studio_config: string }>;
  const uploadSessions = db
    .prepare('SELECT id FROM upload_sessions WHERE project_id = ? AND workspace_id = ?')
    .all(projectId, workspaceId) as Array<{ id: string }>;

  const now = new Date().toISOString();
  db.exec('BEGIN');
  try {
    db.prepare(
      `UPDATE render_jobs
       SET status = 'cancelled', error_message = 'Project deleted by user.', updated_at = ?
       WHERE project_id = ? AND workspace_id = ? AND status IN ('queued', 'processing', 'retrying')`
    ).run(now, projectId, workspaceId);
    db.prepare('DELETE FROM projects WHERE id = ? AND workspace_id = ?').run(projectId, workspaceId);
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }

  for (const sv of sourceVideos) {
    await deleteStoredMedia('video', sv.storage_key);
    if (sv.thumbnail_key) await deleteStoredMedia('thumb', sv.thumbnail_key);
  }
  for (const cl of clips) {
    if (cl.output_storage_key) await deleteStoredMedia('render', cl.output_storage_key);
    for (const bk of collectClipBrollKeys(cl.studio_config)) {
      await deleteStoredMedia('broll', bk);
    }
  }
  for (const us of uploadSessions) {
    const chunkDir = path.resolve(CHUNKS_DIR, path.basename(us.id));
    if (chunkDir.startsWith(CHUNKS_DIR + path.sep) && fs.existsSync(chunkDir)) {
      fs.rmSync(chunkDir, { recursive: true, force: true });
    }
  }

  recordAuditLog({
    userId,
    workspaceId,
    action: 'privacy.project_deleted',
    resourceType: 'project',
    resourceId: projectId,
    metadata: { title: proj.title },
  });
  emitWorkspaceEvent(workspaceId, 'project:updated', { projectId, deleted: true });

  return { deletedId: projectId };
}

export function hardDeleteSocialAccount(
  accountId: string,
  workspaceId: string,
  userId: string
): { deletedId: string } {
  const db = getDb();
  const existing = db
    .prepare('SELECT id, platform, account_handle FROM social_accounts WHERE id = ? AND workspace_id = ?')
    .get(accountId, workspaceId) as { id: string; platform: string; account_handle: string } | undefined;
  if (!existing) {
    throw new Error('Connected account not found in this workspace.');
  }

  const now = new Date().toISOString();
  db.exec('BEGIN');
  try {
    db.prepare(
      `UPDATE scheduled_posts
       SET status = 'draft', social_account_id = NULL, last_error = 'Connected account was deleted by user.', updated_at = ?
       WHERE social_account_id = ? AND workspace_id = ? AND status = 'scheduled'`
    ).run(now, accountId, workspaceId);
    db.prepare(
      `UPDATE social_accounts
       SET encrypted_access_token = NULL, encrypted_refresh_token = NULL
       WHERE id = ? AND workspace_id = ?`
    ).run(accountId, workspaceId);
    db.prepare('DELETE FROM social_accounts WHERE id = ? AND workspace_id = ?').run(accountId, workspaceId);
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }

  recordAuditLog({
    userId,
    workspaceId,
    action: 'privacy.social_account_deleted',
    resourceType: 'social_account',
    resourceId: accountId,
    metadata: { platform: existing.platform, accountHandle: existing.account_handle },
  });

  return { deletedId: accountId };
}

export function updateWorkspaceRetention(
  workspaceId: string,
  userId: string,
  retentionDays: number
): { workspaceId: string; dataRetentionDays: number } {
  const clamped = Math.max(7, Math.min(3650, Math.round(Number(retentionDays) || 365)));
  const db = getDb();
  const now = new Date().toISOString();
  db.prepare('UPDATE workspaces SET data_retention_days = ?, updated_at = ? WHERE id = ?').run(
    clamped,
    now,
    workspaceId
  );

  recordAuditLog({
    userId,
    workspaceId,
    action: 'privacy.retention_updated',
    resourceType: 'workspace',
    resourceId: workspaceId,
    metadata: { dataRetentionDays: clamped },
  });

  return { workspaceId, dataRetentionDays: clamped };
}

export async function sweepExpiredRetentionData(): Promise<{ deletedAssets: number; expiredSessionsRemoved: number }> {
  const db = getDb();
  const nowIso = new Date().toISOString();
  let deletedAssets = 0;

  const expiredSessRes = db.prepare('DELETE FROM sessions WHERE expires_at <= ?').run(nowIso);
  const expiredSessionsRemoved = Number(expiredSessRes.changes || 0);

  const workspaces = db
    .prepare('SELECT id, data_retention_days FROM workspaces')
    .all() as Array<{ id: string; data_retention_days: number | null }>;

  for (const ws of workspaces) {
    const days = Math.max(7, Number(ws.data_retention_days || 365));
    const cutoffIso = new Date(Date.now() - days * 24 * 60 * 60 * 1000).toISOString();

    const oldVideos = db
      .prepare('SELECT id, storage_key, thumbnail_key FROM source_videos WHERE workspace_id = ? AND created_at < ?')
      .all(ws.id, cutoffIso) as Array<{ id: string; storage_key: string; thumbnail_key: string | null }>;

    for (const v of oldVideos) {
      await deleteStoredMedia('video', v.storage_key);
      if (v.thumbnail_key) await deleteStoredMedia('thumb', v.thumbnail_key);
      db.prepare('DELETE FROM source_videos WHERE id = ?').run(v.id);
      deletedAssets += 1;
    }

    const oldClips = db
      .prepare(
        "SELECT id, output_storage_key FROM clips WHERE workspace_id = ? AND created_at < ? AND output_storage_key IS NOT NULL AND status = 'rendered'"
      )
      .all(ws.id, cutoffIso) as Array<{ id: string; output_storage_key: string }>;

    for (const cl of oldClips) {
      await deleteStoredMedia('render', cl.output_storage_key);
      db.prepare("UPDATE clips SET output_storage_key = NULL, status = 'draft', updated_at = ? WHERE id = ?").run(
        nowIso,
        cl.id
      );
      deletedAssets += 1;
    }
  }

  return { deletedAssets, expiredSessionsRemoved };
}

async function purgeWorkspaceMediaAndRow(workspaceId: string) {
  const db = getDb();
  const sourceVideos = db
    .prepare('SELECT storage_key, thumbnail_key FROM source_videos WHERE workspace_id = ?')
    .all(workspaceId) as Array<{ storage_key: string; thumbnail_key: string | null }>;
  const clips = db
    .prepare('SELECT output_storage_key, studio_config FROM clips WHERE workspace_id = ?')
    .all(workspaceId) as Array<{ output_storage_key: string | null; studio_config: string }>;
  const dna = db
    .prepare('SELECT logo_url FROM creator_dna WHERE workspace_id = ?')
    .get(workspaceId) as { logo_url: string | null } | undefined;
  const uploadSessions = db
    .prepare('SELECT id FROM upload_sessions WHERE workspace_id = ?')
    .all(workspaceId) as Array<{ id: string }>;

  db.prepare('DELETE FROM workspaces WHERE id = ?').run(workspaceId);

  for (const sv of sourceVideos) {
    await deleteStoredMedia('video', sv.storage_key);
    if (sv.thumbnail_key) await deleteStoredMedia('thumb', sv.thumbnail_key);
  }
  for (const cl of clips) {
    if (cl.output_storage_key) await deleteStoredMedia('render', cl.output_storage_key);
    for (const bk of collectClipBrollKeys(cl.studio_config)) {
      await deleteStoredMedia('broll', bk);
    }
  }
  if (dna?.logo_url) {
    await deleteStoredMedia('logo', dna.logo_url);
  }
  for (const us of uploadSessions) {
    const chunkDir = path.resolve(CHUNKS_DIR, path.basename(us.id));
    if (chunkDir.startsWith(CHUNKS_DIR + path.sep) && fs.existsSync(chunkDir)) {
      fs.rmSync(chunkDir, { recursive: true, force: true });
    }
  }
}

export async function deleteWorkspace(
  workspaceId: string,
  ownerUserId: string
): Promise<{ deletedWorkspaceId: string; fallbackWorkspaceId: string }> {
  const db = getDb();
  const ws = db
    .prepare('SELECT id, owner_id, name FROM workspaces WHERE id = ?')
    .get(workspaceId) as { id: string; owner_id: string; name: string } | undefined;
  if (!ws) {
    throw new Error('Workspace not found.');
  }
  if (ws.owner_id !== ownerUserId) {
    throw new Error('Only the workspace owner can delete a workspace.');
  }

  const otherWorkspaces = db
    .prepare(
      `SELECT w.id
       FROM workspaces w
       JOIN workspace_members wm ON wm.workspace_id = w.id
       WHERE wm.user_id = ? AND w.id != ?
       ORDER BY wm.joined_at ASC`
    )
    .all(ownerUserId, workspaceId) as Array<{ id: string }>;

  if (otherWorkspaces.length === 0) {
    throw new Error(
      'Cannot delete your sole remaining workspace. Create another workspace first or use Delete Account to close your account.'
    );
  }

  await purgeWorkspaceMediaAndRow(workspaceId);

  recordAuditLog({
    userId: ownerUserId,
    workspaceId: otherWorkspaces[0].id,
    action: 'privacy.workspace_deleted',
    resourceType: 'workspace',
    resourceId: workspaceId,
    metadata: { deletedName: ws.name },
  });

  return {
    deletedWorkspaceId: workspaceId,
    fallbackWorkspaceId: otherWorkspaces[0].id,
  };
}

export async function deleteUserAccount(userId: string): Promise<{ deletedUserId: string; deletedWorkspaces: number }> {
  const db = getDb();
  const user = db.prepare('SELECT id, email FROM users WHERE id = ?').get(userId) as
    | { id: string; email: string }
    | undefined;
  if (!user) {
    throw new Error('User account not found.');
  }

  const ownedWorkspaces = db
    .prepare('SELECT id FROM workspaces WHERE owner_id = ?')
    .all(userId) as Array<{ id: string }>;

  for (const ws of ownedWorkspaces) {
    await purgeWorkspaceMediaAndRow(ws.id);
  }

  db.exec('BEGIN');
  try {
    db.prepare('DELETE FROM sessions WHERE user_id = ?').run(userId);
    db.prepare('DELETE FROM auth_tokens WHERE user_id = ?').run(userId);
    db.prepare('DELETE FROM notifications WHERE user_id = ?').run(userId);
    db.prepare('DELETE FROM workspace_members WHERE user_id = ?').run(userId);
    db.prepare('DELETE FROM users WHERE id = ?').run(userId);
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }

  recordAuditLog({
    action: 'privacy.account_deleted',
    resourceType: 'user',
    resourceId: userId,
    metadata: { ownedWorkspacesRemoved: ownedWorkspaces.length },
  });

  return {
    deletedUserId: userId,
    deletedWorkspaces: ownedWorkspaces.length,
  };
}

export function exportUserDataBundle(userId: string, workspaceId: string): PrivacyExportBundle {
  const db = getDb();
  const session = getCreatorSessionBundle(userId, workspaceId);
  if (!session) {
    throw new Error('Unable to load user workspace data for export.');
  }

  const projects = db
    .prepare('SELECT id, title, description, status, discovery_config, created_at, updated_at FROM projects WHERE workspace_id = ? ORDER BY created_at DESC')
    .all(workspaceId) as Array<Record<string, unknown>>;

  const sourceVideos = db
    .prepare(
      'SELECT id, project_id, file_name, mime_type, file_size_bytes, duration_seconds, width, height, fps, video_codec, audio_codec, storage_provider, rights_confirmed, status, created_at FROM source_videos WHERE workspace_id = ? ORDER BY created_at DESC'
    )
    .all(workspaceId) as Array<Record<string, unknown>>;

  const clips = db
    .prepare(
      'SELECT id, project_id, candidate_id, title, description, start_seconds, end_seconds, aspect_ratio, caption_style, vitality_score, status, created_at, updated_at FROM clips WHERE workspace_id = ? ORDER BY created_at DESC'
    )
    .all(workspaceId) as Array<Record<string, unknown>>;

  const scheduledPosts = db
    .prepare(
      'SELECT id, clip_id, platform, title, description, hashtags, scheduled_for, status, last_error, created_at, updated_at FROM scheduled_posts WHERE workspace_id = ? ORDER BY created_at DESC'
    )
    .all(workspaceId) as Array<Record<string, unknown>>;

  const publishedPosts = db
    .prepare(
      'SELECT id, clip_id, platform, external_post_id, permalink, published_at FROM published_posts WHERE workspace_id = ? ORDER BY published_at DESC'
    )
    .all(workspaceId) as Array<Record<string, unknown>>;

  // Explicitly exclude encrypted_access_token and encrypted_refresh_token
  const socialRows = db
    .prepare(
      'SELECT id, platform, account_handle, account_name, connection_status, scopes, updated_at FROM social_accounts WHERE workspace_id = ?'
    )
    .all(workspaceId) as Array<Record<string, any>>;

  const notificationRows = db
    .prepare('SELECT id, title, message, category, read_at, created_at FROM notifications WHERE user_id = ? ORDER BY created_at DESC LIMIT 100')
    .all(userId) as Array<Record<string, any>>;

  const retentionDays = session.workspace.dataRetentionDays ?? 365;

  recordAuditLog({
    userId,
    workspaceId,
    action: 'privacy.data_exported',
    resourceType: 'workspace',
    resourceId: workspaceId,
  });

  return {
    exportedAt: new Date().toISOString(),
    schemaVersion: 'loop-privacy-export-v1',
    user: session.user,
    workspace: {
      ...session.workspace,
      dataRetentionDays: retentionDays,
    },
    creatorProfile: session.profile,
    creatorDna: session.creatorDna,
    projects,
    sourceVideos,
    clips,
    scheduledPosts,
    publishedPosts,
    connectedSocialAccounts: socialRows.map((s) => ({
      id: s.id,
      platform: s.platform,
      accountHandle: s.account_handle,
      accountName: s.account_name || '',
      connectionStatus: s.connection_status,
      scopes: s.scopes || '',
      updatedAt: s.updated_at,
    })),
    notifications: notificationRows.map((n) => ({
      id: n.id,
      title: n.title,
      message: n.message,
      category: n.category,
      readAt: n.read_at || null,
      createdAt: n.created_at,
    })),
    retentionPolicyNote: `Media assets and derived renders in this workspace are governed by a configurable ${retentionDays}-day retention policy. Password hashes, session hashes, and encrypted OAuth tokens are excluded from data exports for security.`,
  };
}

export function submitCopyrightComplaint(input: {
  reporterName: string;
  reporterEmail: string;
  targetUrlOrId: string;
  workDescription: string;
  goodFaithAttested: boolean;
}): CopyrightComplaintRecord {
  if (!input.goodFaithAttested) {
    throw new Error('Good-faith copyright attestation is required to file a takedown notice.');
  }
  const db = getDb();
  const id = crypto.randomUUID();
  const now = new Date().toISOString();

  db.prepare(
    `INSERT INTO copyright_complaints (
      id, reporter_name, reporter_email, target_url_or_id, work_description, good_faith_attested, status, created_at
    ) VALUES (?, ?, ?, ?, ?, 1, 'received', ?)`
  ).run(
    id,
    input.reporterName.trim(),
    input.reporterEmail.trim().toLowerCase(),
    input.targetUrlOrId.trim(),
    input.workDescription.trim(),
    now
  );

  recordAuditLog({
    action: 'legal.copyright_complaint_received',
    resourceType: 'copyright_complaint',
    resourceId: id,
    metadata: { targetUrlOrId: input.targetUrlOrId.trim() },
  });

  return {
    id,
    reporterName: input.reporterName.trim(),
    reporterEmail: input.reporterEmail.trim().toLowerCase(),
    targetUrlOrId: input.targetUrlOrId.trim(),
    workDescription: input.workDescription.trim(),
    goodFaithAttested: true,
    status: 'received',
    createdAt: now,
  };
}
