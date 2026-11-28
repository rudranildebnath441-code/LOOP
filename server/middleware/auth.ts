import crypto from 'node:crypto';
import type { NextFunction, Request, Response } from 'express';
import { getSessionSecret } from '../config/env.ts';
import { getDb } from '../db/sqlite.ts';

export const SESSION_COOKIE_NAME = 'loop_session';

export interface AuthenticatedContext {
  userId: string;
  email: string;
  workspaceId: string;
  role: string;
  sessionId: string;
}

export interface AuthRequest extends Request {
  auth?: AuthenticatedContext;
}

export function hashToken(rawToken: string): string {
  return crypto
    .createHmac('sha256', getSessionSecret())
    .update(rawToken)
    .digest('hex');
}

export function parseCookies(cookieHeader: string | undefined): Record<string, string> {
  if (!cookieHeader) return {};
  const parsed: Record<string, string> = {};
  for (const part of cookieHeader.split(';')) {
    const idx = part.indexOf('=');
    if (idx === -1) continue;
    const key = part.slice(0, idx).trim();
    const val = part.slice(idx + 1).trim();
    if (key) {
      parsed[key] = decodeURIComponent(val);
    }
  }
  return parsed;
}

function isHttpsRequest(req?: Request): boolean {
  if (!req) return process.env.NODE_ENV === 'production';
  if (req.secure) return true;
  const forwardedProto = String(req.headers['x-forwarded-proto'] || '')
    .split(',')[0]
    .trim()
    .toLowerCase();
  return forwardedProto === 'https';
}

export function setSessionCookie(
  res: Response,
  rawSessionToken: string,
  maxAgeSeconds = 60 * 60 * 24 * 14,
  req?: Request
) {
  const https = isHttpsRequest(req);
  const cookieParts = [
    `${SESSION_COOKIE_NAME}=${encodeURIComponent(rawSessionToken)}`,
    'Path=/',
    'HttpOnly',
    ...(https ? ['Secure', 'SameSite=None', 'Partitioned'] : ['SameSite=Lax']),
    `Max-Age=${maxAgeSeconds}`,
  ];
  res.setHeader('Set-Cookie', cookieParts.join('; '));
}

export function clearSessionCookie(res: Response, req?: Request) {
  const https = isHttpsRequest(req);
  const cookieParts = [
    `${SESSION_COOKIE_NAME}=`,
    'Path=/',
    'HttpOnly',
    ...(https ? ['Secure', 'SameSite=None', 'Partitioned'] : ['SameSite=Lax']),
    'Max-Age=0',
  ];
  res.setHeader('Set-Cookie', cookieParts.join('; '));
}

export function extractSessionToken(req: Request): string | null {
  const authHeader = req.headers.authorization;
  if (authHeader && authHeader.startsWith('Bearer ')) {
    const bearer = authHeader.slice('Bearer '.length).trim();
    if (bearer) return bearer;
  }
  const cookies = parseCookies(req.headers.cookie);
  return cookies[SESSION_COOKIE_NAME] || null;
}

export function verifyCsrfForCookieMutation(req: Request, res: Response, next: NextFunction) {
  const method = req.method.toUpperCase();
  if (method === 'GET' || method === 'HEAD' || method === 'OPTIONS') {
    return next();
  }
  // Stripe server-to-server webhooks verify Stripe-Signature HMAC directly
  if (req.originalUrl === '/api/billing/webhook' || req.path === '/billing/webhook') {
    return next();
  }
  // If using Authorization Bearer header without cookie dependency, allow
  if (req.headers.authorization?.startsWith('Bearer ')) {
    return next();
  }
  const hasCustomHeader = req.headers['x-requested-with'] === 'LOOP-Client';
  const origin = req.headers.origin;
  const host = (req.headers['x-forwarded-host'] as string | undefined) || req.headers.host;

  if (hasCustomHeader) {
    return next();
  }

  if (origin && host) {
    try {
      const originHost = new URL(origin).host;
      if (originHost === host) {
        return next();
      }
    } catch {
      // fall through to reject
    }
  }

  return res.status(403).json({ error: 'Cross-origin mutation blocked.' });
}

export function requireAuth(req: AuthRequest, res: Response, next: NextFunction) {
  const rawToken = extractSessionToken(req);
  if (!rawToken) {
    return res.status(401).json({ error: 'Authentication required.' });
  }

  const db = getDb();
  const tokenHash = hashToken(rawToken);
  const nowIso = new Date().toISOString();

  const queryWorkspaceId = typeof req.query?.workspaceId === 'string' ? req.query.workspaceId : undefined;
  const headerWorkspaceId = typeof req.headers['x-workspace-id'] === 'string' ? req.headers['x-workspace-id'] : undefined;
  const requestedWorkspaceId = headerWorkspaceId?.trim() || queryWorkspaceId?.trim();
  if (requestedWorkspaceId) {
    const memberRow = db
      .prepare(
        `SELECT s.id AS session_id, s.user_id, u.email, wm.workspace_id, wm.role
         FROM sessions s
         JOIN users u ON u.id = s.user_id
         JOIN workspace_members wm ON wm.user_id = u.id
         WHERE s.token_hash = ? AND s.expires_at > ? AND wm.workspace_id = ?
         LIMIT 1`
      )
      .get(tokenHash, nowIso, requestedWorkspaceId.trim()) as
      | {
          session_id: string;
          user_id: string;
          email: string;
          workspace_id: string;
          role: string;
        }
      | undefined;

    if (memberRow) {
      req.auth = {
        userId: memberRow.user_id,
        email: memberRow.email,
        workspaceId: memberRow.workspace_id,
        role: memberRow.role,
        sessionId: memberRow.session_id,
      };
      return next();
    }
  }

  const row = db
    .prepare(
      `SELECT s.id AS session_id, s.user_id, s.expires_at, u.email, wm.workspace_id, wm.role
       FROM sessions s
       JOIN users u ON u.id = s.user_id
       JOIN workspace_members wm ON wm.user_id = u.id
       WHERE s.token_hash = ? AND s.expires_at > ?
       ORDER BY wm.joined_at ASC
       LIMIT 1`
    )
    .get(tokenHash, nowIso) as
    | {
        session_id: string;
        user_id: string;
        expires_at: string;
        email: string;
        workspace_id: string;
        role: string;
      }
    | undefined;

  if (!row) {
    return res.status(401).json({ error: 'Session expired or invalid.' });
  }

  req.auth = {
    userId: row.user_id,
    email: row.email,
    workspaceId: row.workspace_id,
    role: row.role,
    sessionId: row.session_id,
  };

  return next();
}

export function requireWorkspaceRole(allowedRoles: Array<'owner' | 'admin' | 'editor' | 'viewer'>) {
  return (req: AuthRequest, res: Response, next: NextFunction) => {
    if (!req.auth) {
      return res.status(401).json({ error: 'Authentication required.' });
    }
    if (!allowedRoles.includes(req.auth.role as any)) {
      return res.status(403).json({
        error: `Your workspace role (${req.auth.role}) does not have permission for this action.`,
      });
    }
    return next();
  };
}

export type SignedResourceType = 'video' | 'render' | 'logo' | 'thumb' | 'broll' | 'music';

export function createSignedMediaToken(
  resourceType: SignedResourceType,
  resourceId: string,
  workspaceId: string
): string {
  const expiresAt = Date.now() + 1000 * 60 * 60 * 4; // 4 hours
  const payload = `${resourceType}:${resourceId}:${workspaceId}:${expiresAt}`;
  const sig = crypto.createHmac('sha256', getSessionSecret()).update(payload).digest('hex');
  return Buffer.from(`${payload}:${sig}`).toString('base64url');
}

export function verifySignedMediaToken(token: string): {
  resourceType: SignedResourceType;
  resourceId: string;
  workspaceId: string;
} | null {
  try {
    const decoded = Buffer.from(token, 'base64url').toString('utf8');
    const parts = decoded.split(':');
    if (parts.length !== 5) return null;
    const [resourceType, resourceId, workspaceId, expiresStr, sig] = parts;
    const expiresAt = Number(expiresStr);
    if (!Number.isFinite(expiresAt) || Date.now() > expiresAt) return null;
    const payload = `${resourceType}:${resourceId}:${workspaceId}:${expiresStr}`;
    const expected = crypto.createHmac('sha256', getSessionSecret()).update(payload).digest('hex');
    const sigBuf = Buffer.from(sig);
    const expBuf = Buffer.from(expected);
    if (sigBuf.length !== expBuf.length || !crypto.timingSafeEqual(sigBuf, expBuf)) {
      return null;
    }
    if (
      resourceType !== 'video' &&
      resourceType !== 'render' &&
      resourceType !== 'logo' &&
      resourceType !== 'thumb' &&
      resourceType !== 'broll' &&
      resourceType !== 'music'
    ) {
      return null;
    }
    return { resourceType, resourceId, workspaceId };
  } catch {
    return null;
  }
}
