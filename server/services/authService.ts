import crypto from 'node:crypto';
import { getSessionSecret } from '../config/env.ts';
import { getDb } from '../db/sqlite.ts';
import { hashToken } from '../middleware/auth.ts';
import { createNotification, recordAuditLog } from './auditService.ts';
import { getCreatorSessionBundle } from './creatorDnaService.ts';
import type { AuthSessionPayload } from '../../src/types/loop.ts';

const SCRYPT_KEYLEN = 64;

function hashPassword(password: string): string {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(password, salt, SCRYPT_KEYLEN).toString('hex');
  return `${salt}:${derived}`;
}

function verifyPassword(password: string, storedHash: string): boolean {
  const [salt, keyHex] = storedHash.split(':');
  if (!salt || !keyHex) return false;
  const derived = crypto.scryptSync(password, salt, SCRYPT_KEYLEN);
  const storedBuf = Buffer.from(keyHex, 'hex');
  if (derived.length !== storedBuf.length) return false;
  return crypto.timingSafeEqual(derived, storedBuf);
}

function slugifyWorkspace(name: string): string {
  const base = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 32) || 'studio';
  return `${base}-${crypto.randomBytes(3).toString('hex')}`;
}

async function sendTransactionalEmail(params: {
  to: string;
  subject: string;
  html: string;
}): Promise<{ delivered: boolean; provider: string }> {
  const apiKey = process.env.RESEND_API_KEY?.trim();
  const from = process.env.EMAIL_FROM?.trim() || 'LOOP <no-reply@loop.studio>';
  if (!apiKey) {
    return { delivered: false, provider: 'not_configured' };
  }

  const response = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${apiKey}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      from,
      to: [params.to],
      subject: params.subject,
      html: params.html,
    }),
  });

  if (!response.ok) {
    const errText = await response.text().catch(() => 'Email provider error');
    throw new Error(`Email dispatch failed: ${errText}`);
  }
  return { delivered: true, provider: 'resend' };
}

export function createSessionForUser(params: {
  userId: string;
  userAgent?: string;
  ipAddress?: string;
}): string {
  const db = getDb();
  const rawToken = crypto.randomBytes(32).toString('base64url');
  const tokenHash = hashToken(rawToken);
  const now = new Date();
  const expires = new Date(now.getTime() + 1000 * 60 * 60 * 24 * 14); // 14 days
  db.prepare(
    `INSERT INTO sessions (id, user_id, token_hash, expires_at, user_agent, ip_address, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)`
  ).run(
    crypto.randomUUID(),
    params.userId,
    tokenHash,
    expires.toISOString(),
    params.userAgent ?? null,
    params.ipAddress ?? null,
    now.toISOString()
  );
  return rawToken;
}

export async function registerWithEmail(params: {
  email: string;
  password: string;
  fullName: string;
  ipAddress?: string;
  userAgent?: string;
}): Promise<{
  sessionToken: string;
  session: AuthSessionPayload;
  emailVerificationSent: boolean;
}> {
  const db = getDb();
  const normalizedEmail = params.email.trim().toLowerCase();
  const existing = db.prepare('SELECT id FROM users WHERE email = ?').get(normalizedEmail) as { id: string } | undefined;
  if (existing) {
    throw new Error('An account with this email already exists.');
  }

  const now = new Date().toISOString();
  const userId = crypto.randomUUID();
  const workspaceId = crypto.randomUUID();
  const profileId = crypto.randomUUID();
  const dnaId = crypto.randomUUID();
  const subscriptionId = crypto.randomUUID();
  const passwordHash = hashPassword(params.password);
  const displayName = params.fullName.trim() || normalizedEmail.split('@')[0];
  const workspaceName = `${displayName}'s Studio`;

  db.exec('BEGIN');
  try {
    db.prepare(
      `INSERT INTO users (id, email, password_hash, full_name, auth_provider, email_verified, last_sign_in_at, created_at, updated_at)
       VALUES (?, ?, ?, ?, 'email', 0, ?, ?, ?)`
    ).run(userId, normalizedEmail, passwordHash, displayName, now, now, now);

    db.prepare(
      `INSERT INTO workspaces (id, owner_id, name, slug, plan_tier, created_at, updated_at)
       VALUES (?, ?, ?, ?, 'free', ?, ?)`
    ).run(workspaceId, userId, workspaceName, slugifyWorkspace(workspaceName), now, now);

    db.prepare(
      `INSERT INTO workspace_members (id, workspace_id, user_id, role, joined_at)
       VALUES (?, ?, ?, 'owner', ?)`
    ).run(crypto.randomUUID(), workspaceId, userId, now);

    db.prepare(
      `INSERT INTO creator_profiles (id, user_id, workspace_id, display_name, onboarding_step, onboarding_completed, created_at, updated_at)
       VALUES (?, ?, ?, ?, 1, 0, ?, ?)`
    ).run(profileId, userId, workspaceId, displayName, now, now);

    db.prepare(
      `INSERT INTO creator_dna (id, user_id, workspace_id, brand_name, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?)`
    ).run(dnaId, userId, workspaceId, displayName, now, now);

    db.prepare(
      `INSERT INTO subscriptions (id, workspace_id, plan_tier, status, current_period_start, created_at, updated_at)
       VALUES (?, ?, 'free', 'active', ?, ?, ?)`
    ).run(subscriptionId, workspaceId, now, now, now);

    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }

  // Generate email verification token
  const rawVerifyToken = crypto.randomBytes(24).toString('base64url');
  const expiresAt = new Date(Date.now() + 1000 * 60 * 60 * 24).toISOString();
  db.prepare(
    `INSERT INTO auth_tokens (id, user_id, token_type, token_hash, expires_at, created_at)
     VALUES (?, ?, 'email_verify', ?, ?, ?)`
  ).run(crypto.randomUUID(), userId, hashToken(rawVerifyToken), expiresAt, now);

  let emailVerificationSent = false;
  const appUrl = process.env.APP_URL?.trim() || 'http://localhost:3000';
  try {
    const emailRes = await sendTransactionalEmail({
      to: normalizedEmail,
      subject: 'Verify your LOOP account',
      html: `<p>Welcome to LOOP, ${displayName}.</p><p>Verify your email: <a href="${appUrl}/auth/verify?token=${encodeURIComponent(rawVerifyToken)}">Confirm email address</a></p>`,
    });
    emailVerificationSent = emailRes.delivered;
  } catch {
    emailVerificationSent = false;
  }

  createNotification({
    userId,
    workspaceId,
    title: 'Welcome to LOOP',
    message: 'Complete your Creator DNA profile so AI clip selection matches your voice and style.',
    category: 'system',
  });

  recordAuditLog({
    userId,
    workspaceId,
    action: 'user.registered',
    resourceType: 'user',
    resourceId: userId,
    metadata: { authProvider: 'email' },
    ipAddress: params.ipAddress,
  });

  const sessionToken = createSessionForUser({
    userId,
    userAgent: params.userAgent,
    ipAddress: params.ipAddress,
  });

  const session = getCreatorSessionBundle(userId);
  if (!session) throw new Error('Failed to load newly created user profile.');

  return { sessionToken, session, emailVerificationSent };
}

export function loginWithEmail(params: {
  email: string;
  password: string;
  ipAddress?: string;
  userAgent?: string;
}): { sessionToken: string; session: AuthSessionPayload } {
  const db = getDb();
  const normalizedEmail = params.email.trim().toLowerCase();
  const user = db
    .prepare('SELECT id, password_hash, auth_provider FROM users WHERE email = ?')
    .get(normalizedEmail) as
    | { id: string; password_hash: string | null; auth_provider: string }
    | undefined;

  if (!user || !user.password_hash || !verifyPassword(params.password, user.password_hash)) {
    throw new Error('Invalid email or password.');
  }

  const now = new Date().toISOString();
  db.prepare('UPDATE users SET last_sign_in_at = ?, updated_at = ? WHERE id = ?').run(now, now, user.id);

  const session = getCreatorSessionBundle(user.id);
  if (!session) {
    throw new Error('Account workspace is unavailable.');
  }

  recordAuditLog({
    userId: user.id,
    workspaceId: session.workspace.id,
    action: 'user.signed_in',
    resourceType: 'session',
    ipAddress: params.ipAddress,
  });

  const sessionToken = createSessionForUser({
    userId: user.id,
    userAgent: params.userAgent,
    ipAddress: params.ipAddress,
  });

  return { sessionToken, session };
}

export function revokeSession(sessionId: string, userId: string, workspaceId: string) {
  const db = getDb();
  db.prepare('DELETE FROM sessions WHERE id = ? AND user_id = ?').run(sessionId, userId);
  recordAuditLog({
    userId,
    workspaceId,
    action: 'user.signed_out',
    resourceType: 'session',
    resourceId: sessionId,
  });
}

export async function requestPasswordReset(email: string): Promise<{ emailDelivered: boolean }> {
  const db = getDb();
  const normalizedEmail = email.trim().toLowerCase();
  const user = db.prepare('SELECT id, full_name FROM users WHERE email = ?').get(normalizedEmail) as
    | { id: string; full_name: string }
    | undefined;

  if (!user) {
    return { emailDelivered: Boolean(process.env.RESEND_API_KEY?.trim()) };
  }

  const rawResetToken = crypto.randomBytes(24).toString('base64url');
  const now = new Date().toISOString();
  const expiresAt = new Date(Date.now() + 1000 * 60 * 30).toISOString(); // 30 minutes
  db.prepare(
    `INSERT INTO auth_tokens (id, user_id, token_type, token_hash, expires_at, created_at)
     VALUES (?, ?, 'password_reset', ?, ?, ?)`
  ).run(crypto.randomUUID(), user.id, hashToken(rawResetToken), expiresAt, now);

  recordAuditLog({
    userId: user.id,
    action: 'auth.password_reset_requested',
    resourceType: 'user',
    resourceId: user.id,
  });

  const appUrl = process.env.APP_URL?.trim() || 'http://localhost:3000';
  try {
    const res = await sendTransactionalEmail({
      to: normalizedEmail,
      subject: 'Reset your LOOP password',
      html: `<p>Hi ${user.full_name || 'Creator'},</p><p>Use this link within 30 minutes to reset your password: <a href="${appUrl}/auth/reset-password?token=${encodeURIComponent(rawResetToken)}">Reset Password</a></p>`,
    });
    return { emailDelivered: res.delivered };
  } catch {
    return { emailDelivered: false };
  }
}

export function consumePasswordReset(token: string, newPassword: string) {
  const db = getDb();
  const tokenHash = hashToken(token);
  const now = new Date().toISOString();
  const row = db
    .prepare(
      `SELECT id, user_id, expires_at, consumed_at
       FROM auth_tokens
       WHERE token_hash = ? AND token_type = 'password_reset'
       LIMIT 1`
    )
    .get(tokenHash) as
    | { id: string; user_id: string; expires_at: string; consumed_at: string | null }
    | undefined;

  if (!row || row.consumed_at || row.expires_at <= now) {
    throw new Error('Password reset link is invalid or expired.');
  }

  const passwordHash = hashPassword(newPassword);
  db.exec('BEGIN');
  try {
    db.prepare('UPDATE users SET password_hash = ?, updated_at = ? WHERE id = ?').run(passwordHash, now, row.user_id);
    db.prepare('UPDATE auth_tokens SET consumed_at = ? WHERE id = ?').run(now, row.id);
    db.prepare('DELETE FROM sessions WHERE user_id = ?').run(row.user_id);
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }

  recordAuditLog({
    userId: row.user_id,
    action: 'auth.password_reset_completed',
    resourceType: 'user',
    resourceId: row.user_id,
  });
}

export function consumeEmailVerification(token: string): boolean {
  const db = getDb();
  const tokenHash = hashToken(token);
  const now = new Date().toISOString();
  const row = db
    .prepare(
      `SELECT id, user_id, expires_at, consumed_at
       FROM auth_tokens
       WHERE token_hash = ? AND token_type = 'email_verify'
       LIMIT 1`
    )
    .get(tokenHash) as
    | { id: string; user_id: string; expires_at: string; consumed_at: string | null }
    | undefined;

  if (!row || row.consumed_at || row.expires_at <= now) {
    throw new Error('Verification link is invalid or expired.');
  }

  db.exec('BEGIN');
  try {
    db.prepare('UPDATE users SET email_verified = 1, updated_at = ? WHERE id = ?').run(now, row.user_id);
    db.prepare('UPDATE auth_tokens SET consumed_at = ? WHERE id = ?').run(now, row.id);
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }

  recordAuditLog({
    userId: row.user_id,
    action: 'auth.email_verified',
    resourceType: 'user',
    resourceId: row.user_id,
  });

  return true;
}

export async function resendVerificationEmail(userId: string): Promise<{ emailDelivered: boolean }> {
  const db = getDb();
  const user = db
    .prepare('SELECT email, full_name, email_verified FROM users WHERE id = ?')
    .get(userId) as { email: string; full_name: string; email_verified: number } | undefined;

  if (!user) throw new Error('User not found.');
  if (user.email_verified) return { emailDelivered: false };

  const rawVerifyToken = crypto.randomBytes(24).toString('base64url');
  const now = new Date().toISOString();
  const expiresAt = new Date(Date.now() + 1000 * 60 * 60 * 24).toISOString();
  db.prepare(
    `INSERT INTO auth_tokens (id, user_id, token_type, token_hash, expires_at, created_at)
     VALUES (?, ?, 'email_verify', ?, ?, ?)`
  ).run(crypto.randomUUID(), userId, hashToken(rawVerifyToken), expiresAt, now);

  const appUrl = process.env.APP_URL?.trim() || 'http://localhost:3000';
  try {
    const res = await sendTransactionalEmail({
      to: user.email,
      subject: 'Verify your LOOP account',
      html: `<p>Hi ${user.full_name || 'Creator'},</p><p>Confirm your email: <a href="${appUrl}/auth/verify?token=${encodeURIComponent(rawVerifyToken)}">Verify Email</a></p>`,
    });
    return { emailDelivered: res.delivered };
  } catch {
    return { emailDelivered: false };
  }
}

export function createGoogleAuthStateToken(): string {
  const payload = JSON.stringify({
    purpose: 'google_signin',
    exp: Date.now() + 1000 * 60 * 10,
    nonce: crypto.randomBytes(12).toString('hex'),
  });
  const encoded = Buffer.from(payload, 'utf8').toString('base64url');
  const sig = crypto.createHmac('sha256', getSessionSecret()).update(encoded).digest('base64url');
  return `${encoded}.${sig}`;
}

export function verifyGoogleAuthStateToken(state: string): boolean {
  try {
    const [encoded, sig] = state.split('.');
    if (!encoded || !sig) return false;
    const expected = crypto.createHmac('sha256', getSessionSecret()).update(encoded).digest('base64url');
    const a = Buffer.from(sig);
    const b = Buffer.from(expected);
    if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return false;
    const parsed = JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8')) as {
      purpose?: string;
      exp?: number;
    };
    return parsed.purpose === 'google_signin' && Boolean(parsed.exp && Date.now() <= parsed.exp);
  } catch {
    return false;
  }
}

export function findOrCreateGoogleUser(params: {
  email: string;
  fullName?: string;
  avatarUrl?: string | null;
  ipAddress?: string;
  userAgent?: string;
}): { sessionToken: string; session: AuthSessionPayload; created: boolean } {
  const db = getDb();
  const normalizedEmail = params.email.trim().toLowerCase();
  if (!normalizedEmail) {
    throw new Error('Google account email is required.');
  }

  const now = new Date().toISOString();
  const existing = db
    .prepare('SELECT id, full_name FROM users WHERE email = ?')
    .get(normalizedEmail) as { id: string; full_name: string } | undefined;

  if (existing) {
    db.prepare(
      `UPDATE users
       SET avatar_url = COALESCE(?, avatar_url),
           email_verified = 1,
           last_sign_in_at = ?,
           updated_at = ?
       WHERE id = ?`
    ).run(params.avatarUrl ?? null, now, now, existing.id);

    const session = getCreatorSessionBundle(existing.id);
    if (!session) {
      throw new Error('Account workspace is unavailable.');
    }

    const sessionToken = createSessionForUser({
      userId: existing.id,
      userAgent: params.userAgent,
      ipAddress: params.ipAddress,
    });

    recordAuditLog({
      userId: existing.id,
      workspaceId: session.workspace.id,
      action: 'user.signed_in',
      resourceType: 'session',
      metadata: { authProvider: 'google' },
      ipAddress: params.ipAddress,
    });

    return { sessionToken, session, created: false };
  }

  const userId = crypto.randomUUID();
  const workspaceId = crypto.randomUUID();
  const profileId = crypto.randomUUID();
  const dnaId = crypto.randomUUID();
  const subscriptionId = crypto.randomUUID();
  const displayName = (params.fullName || '').trim() || normalizedEmail.split('@')[0];
  const workspaceName = `${displayName}'s Studio`;

  db.exec('BEGIN');
  try {
    db.prepare(
      `INSERT INTO users (id, email, password_hash, full_name, avatar_url, auth_provider, email_verified, last_sign_in_at, created_at, updated_at)
       VALUES (?, ?, NULL, ?, ?, 'google', 1, ?, ?, ?)`
    ).run(userId, normalizedEmail, displayName, params.avatarUrl ?? null, now, now, now);

    db.prepare(
      `INSERT INTO workspaces (id, owner_id, name, slug, plan_tier, created_at, updated_at)
       VALUES (?, ?, ?, ?, 'free', ?, ?)`
    ).run(workspaceId, userId, workspaceName, slugifyWorkspace(workspaceName), now, now);

    db.prepare(
      `INSERT INTO workspace_members (id, workspace_id, user_id, role, joined_at)
       VALUES (?, ?, ?, 'owner', ?)`
    ).run(crypto.randomUUID(), workspaceId, userId, now);

    db.prepare(
      `INSERT INTO creator_profiles (id, user_id, workspace_id, display_name, onboarding_step, onboarding_completed, created_at, updated_at)
       VALUES (?, ?, ?, ?, 1, 0, ?, ?)`
    ).run(profileId, userId, workspaceId, displayName, now, now);

    db.prepare(
      `INSERT INTO creator_dna (id, user_id, workspace_id, brand_name, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?)`
    ).run(dnaId, userId, workspaceId, displayName, now, now);

    db.prepare(
      `INSERT INTO subscriptions (id, workspace_id, plan_tier, status, current_period_start, created_at, updated_at)
       VALUES (?, ?, 'free', 'active', ?, ?, ?)`
    ).run(subscriptionId, workspaceId, now, now, now);

    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }

  createNotification({
    userId,
    workspaceId,
    title: 'Welcome to LOOP',
    message: 'Complete your Creator DNA profile so AI clip selection matches your voice and style.',
    category: 'system',
  });

  recordAuditLog({
    userId,
    workspaceId,
    action: 'user.registered',
    resourceType: 'user',
    resourceId: userId,
    metadata: { authProvider: 'google' },
    ipAddress: params.ipAddress,
  });

  const sessionToken = createSessionForUser({
    userId,
    userAgent: params.userAgent,
    ipAddress: params.ipAddress,
  });

  const session = getCreatorSessionBundle(userId);
  if (!session) throw new Error('Failed to load newly created Google account workspace.');

  return { sessionToken, session, created: true };
}

export function listUserSessions(
  userId: string,
  currentSessionId: string,
  workspaceId: string
): Array<{
  id: string;
  workspaceId: string;
  userAgent: string;
  ipAddress: string;
  isCurrent: boolean;
  expiresAt: string;
  createdAt: string;
}> {
  const db = getDb();
  const now = new Date().toISOString();
  const rows = db
    .prepare(
      `SELECT id, user_agent, ip_address, expires_at, created_at
       FROM sessions
       WHERE user_id = ? AND expires_at > ?
       ORDER BY created_at DESC`
    )
    .all(userId, now) as Array<{
    id: string;
    user_agent: string | null;
    ip_address: string | null;
    expires_at: string;
    created_at: string;
  }>;

  return rows.map((r) => ({
    id: r.id,
    workspaceId,
    userAgent: r.user_agent || 'Web browser session',
    ipAddress: r.ip_address ? r.ip_address.replace(/(\.\d+)\.\d+$/, '$1.xxx') : 'hidden',
    isCurrent: r.id === currentSessionId,
    expiresAt: r.expires_at,
    createdAt: r.created_at,
  }));
}

export function revokeSessionById(sessionId: string, userId: string, workspaceId: string): boolean {
  const db = getDb();
  const res = db.prepare('DELETE FROM sessions WHERE id = ? AND user_id = ?').run(sessionId, userId);
  if ((res.changes || 0) > 0) {
    recordAuditLog({
      userId,
      workspaceId,
      action: 'auth.session_revoked',
      resourceType: 'session',
      resourceId: sessionId,
    });
    return true;
  }
  return false;
}

export function revokeAllUserSessions(
  userId: string,
  workspaceId: string,
  exceptSessionId?: string
): number {
  const db = getDb();
  const res = exceptSessionId
    ? db.prepare('DELETE FROM sessions WHERE user_id = ? AND id != ?').run(userId, exceptSessionId)
    : db.prepare('DELETE FROM sessions WHERE user_id = ?').run(userId);
  const count = Number(res.changes || 0);
  recordAuditLog({
    userId,
    workspaceId,
    action: 'auth.sessions_revoked_all',
    resourceType: 'user',
    resourceId: userId,
    metadata: { revokedCount: count, keptCurrent: Boolean(exceptSessionId) },
  });
  return count;
}


