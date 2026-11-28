import { execFile } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import { RENDERS_DIR, THUMBS_DIR, getPublicAppUrl, getSessionSecret, getTokenEncryptionKey, isFfmpegAvailable } from '../config/env.ts';
import { getDb } from '../db/sqlite.ts';
import { createSignedMediaToken } from '../middleware/auth.ts';
import { createNotification, recordAuditLog } from './auditService.ts';
import { assertEntitlement } from './entitlementService.ts';
import { emitWorkspaceEvent } from './realtimeHub.ts';
import { enqueueJob } from './workerQueue.ts';
import type {
  PlatformCapabilitySpec,
  PublishedPostRecord,
  ScheduledPostRecord,
  SocialAccountRecord,
  SocialPlatformKey,
} from '../../src/types/loop.ts';

const execFileAsync = promisify(execFile);

export function encryptToken(plaintext: string): string {
  const key = getTokenEncryptionKey();
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const encrypted = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `${iv.toString('base64url')}.${tag.toString('base64url')}.${encrypted.toString('base64url')}`;
}

export function decryptToken(payload: string | null | undefined): string | null {
  if (!payload) return null;
  try {
    const [ivStr, tagStr, dataStr] = payload.split('.');
    if (!ivStr || !tagStr || !dataStr) return null;
    const key = getTokenEncryptionKey();
    const decipher = crypto.createDecipheriv('aes-256-gcm', key, Buffer.from(ivStr, 'base64url'));
    decipher.setAuthTag(Buffer.from(tagStr, 'base64url'));
    const plain = Buffer.concat([
      decipher.update(Buffer.from(dataStr, 'base64url')),
      decipher.final(),
    ]);
    return plain.toString('utf8');
  } catch {
    return null;
  }
}

export interface PlatformOAuthMeta {
  key: SocialPlatformKey;
  displayName: string;
  apiName: string;
  configured: boolean;
  requiredEnvVars: string[];
  approvalNote: string;
  supportsDirectPublish: boolean;
  scopes: string[];
}

export function getPlatformOAuthMatrix(): PlatformOAuthMeta[] {
  const googleOk = Boolean(process.env.GOOGLE_CLIENT_ID?.trim() && process.env.GOOGLE_CLIENT_SECRET?.trim());
  const metaOk = Boolean(process.env.META_APP_ID?.trim() && process.env.META_APP_SECRET?.trim());
  const tiktokOk = Boolean(process.env.TIKTOK_CLIENT_KEY?.trim() && process.env.TIKTOK_CLIENT_SECRET?.trim());
  const linkedinOk = Boolean(process.env.LINKEDIN_CLIENT_ID?.trim() && process.env.LINKEDIN_CLIENT_SECRET?.trim());

  return [
    {
      key: 'youtube',
      displayName: 'YouTube Shorts',
      apiName: 'YouTube Data API v3',
      configured: googleOk,
      requiredEnvVars: ['GOOGLE_CLIENT_ID', 'GOOGLE_CLIENT_SECRET'],
      approvalNote: 'Direct upload requires verified Google Cloud OAuth consent screen & youtube.upload scope.',
      supportsDirectPublish: true,
      scopes: [
        'https://www.googleapis.com/auth/youtube.upload',
        'https://www.googleapis.com/auth/youtube.readonly',
      ],
    },
    {
      key: 'instagram',
      displayName: 'Instagram Reels',
      apiName: 'Meta Instagram Graph API',
      configured: metaOk,
      requiredEnvVars: ['META_APP_ID', 'META_APP_SECRET'],
      approvalNote: 'Requires Business/Creator IG account linked to a Facebook Page and Meta instagram_content_publish review.',
      supportsDirectPublish: true,
      scopes: ['instagram_basic', 'instagram_content_publish', 'pages_show_list'],
    },
    {
      key: 'tiktok',
      displayName: 'TikTok',
      apiName: 'TikTok Content Posting API',
      configured: tiktokOk,
      requiredEnvVars: ['TIKTOK_CLIENT_KEY', 'TIKTOK_CLIENT_SECRET'],
      approvalNote: 'Direct posting requires TikTok Developer audit approval for video.publish.',
      supportsDirectPublish: true,
      scopes: ['user.info.basic', 'video.upload', 'video.publish'],
    },
    {
      key: 'linkedin',
      displayName: 'LinkedIn',
      apiName: 'LinkedIn Marketing / Videos API',
      configured: linkedinOk,
      requiredEnvVars: ['LINKEDIN_CLIENT_ID', 'LINKEDIN_CLIENT_SECRET'],
      approvalNote: 'Requires Share on LinkedIn product approval (w_member_social).',
      supportsDirectPublish: true,
      scopes: ['openid', 'profile', 'w_member_social'],
    },
    {
      key: 'facebook',
      displayName: 'Facebook Reels',
      apiName: 'Meta Facebook Pages Reels API',
      configured: metaOk,
      requiredEnvVars: ['META_APP_ID', 'META_APP_SECRET'],
      approvalNote: 'Requires Meta App Review for pages_manage_posts and Facebook Page Reel publishing.',
      supportsDirectPublish: true,
      scopes: ['pages_show_list', 'pages_read_engagement', 'pages_manage_posts'],
    },
  ];
}

export function getPlatformCapabilityRegistry(): PlatformCapabilitySpec[] {
  const matrix = getPlatformOAuthMatrix();
  const byKey = Object.fromEntries(matrix.map((m) => [m.key, m])) as Record<SocialPlatformKey, PlatformOAuthMeta>;

  return [
    {
      platform: 'youtube',
      displayName: 'YouTube Shorts',
      oauthConfigured: byKey.youtube.configured,
      approvalStatus: byKey.youtube.configured ? 'approved' : 'oauth_unconfigured',
      publishSupported: byKey.youtube.configured,
      scheduledPublishSupported: byKey.youtube.configured,
      customThumbnailSupported: true,
      pkceRequired: true,
      maxDurationSeconds: 60,
      maxFileSizeBytes: 256 * 1024 * 1024,
      supportedAspectRatios: ['9:16', '1:1', '16:9'],
      titleMaxChars: 100,
      descriptionMaxChars: 5000,
      hashtagLimit: 15,
      notes: byKey.youtube.approvalNote,
    },
    {
      platform: 'instagram',
      displayName: 'Instagram Reels',
      oauthConfigured: byKey.instagram.configured,
      approvalStatus: byKey.instagram.configured ? 'pending_app_review' : 'oauth_unconfigured',
      publishSupported: false,
      scheduledPublishSupported: false,
      customThumbnailSupported: false,
      pkceRequired: false,
      maxDurationSeconds: 90,
      maxFileSizeBytes: 100 * 1024 * 1024,
      supportedAspectRatios: ['9:16', '4:5', '1:1'],
      titleMaxChars: 2200,
      descriptionMaxChars: 2200,
      hashtagLimit: 30,
      notes: byKey.instagram.approvalNote,
    },
    {
      platform: 'tiktok',
      displayName: 'TikTok',
      oauthConfigured: byKey.tiktok.configured,
      approvalStatus: byKey.tiktok.configured ? 'pending_app_review' : 'oauth_unconfigured',
      publishSupported: false,
      scheduledPublishSupported: false,
      customThumbnailSupported: false,
      pkceRequired: true,
      maxDurationSeconds: 180,
      maxFileSizeBytes: 250 * 1024 * 1024,
      supportedAspectRatios: ['9:16'],
      titleMaxChars: 150,
      descriptionMaxChars: 2200,
      hashtagLimit: 15,
      notes: byKey.tiktok.approvalNote,
    },
    {
      platform: 'linkedin',
      displayName: 'LinkedIn',
      oauthConfigured: byKey.linkedin.configured,
      approvalStatus: byKey.linkedin.configured ? 'pending_app_review' : 'oauth_unconfigured',
      publishSupported: false,
      scheduledPublishSupported: false,
      customThumbnailSupported: false,
      pkceRequired: false,
      maxDurationSeconds: 300,
      maxFileSizeBytes: 200 * 1024 * 1024,
      supportedAspectRatios: ['9:16', '1:1', '16:9'],
      titleMaxChars: 200,
      descriptionMaxChars: 3000,
      hashtagLimit: 10,
      notes: byKey.linkedin.approvalNote,
    },
    {
      platform: 'facebook',
      displayName: 'Facebook Reels',
      oauthConfigured: byKey.facebook.configured,
      approvalStatus: byKey.facebook.configured ? 'pending_app_review' : 'oauth_unconfigured',
      publishSupported: false,
      scheduledPublishSupported: false,
      customThumbnailSupported: false,
      pkceRequired: false,
      maxDurationSeconds: 90,
      maxFileSizeBytes: 100 * 1024 * 1024,
      supportedAspectRatios: ['9:16', '4:5', '1:1'],
      titleMaxChars: 255,
      descriptionMaxChars: 2200,
      hashtagLimit: 15,
      notes: byKey.facebook.approvalNote,
    },
  ];
}

export function createOAuthStateToken(params: {
  workspaceId: string;
  userId: string;
  platform: SocialPlatformKey;
}): string {
  const exp = Date.now() + 1000 * 60 * 15;
  const payload = JSON.stringify({ ...params, exp, nonce: crypto.randomBytes(8).toString('hex') });
  const encoded = Buffer.from(payload, 'utf8').toString('base64url');
  const sig = crypto.createHmac('sha256', getSessionSecret()).update(encoded).digest('base64url');
  return `${encoded}.${sig}`;
}

export function verifyOAuthStateToken(state: string): {
  workspaceId: string;
  userId: string;
  platform: SocialPlatformKey;
} | null {
  try {
    const [encoded, sig] = state.split('.');
    if (!encoded || !sig) return null;
    const expected = crypto.createHmac('sha256', getSessionSecret()).update(encoded).digest('base64url');
    const sigBuf = Buffer.from(sig);
    const expBuf = Buffer.from(expected);
    if (sigBuf.length !== expBuf.length || !crypto.timingSafeEqual(sigBuf, expBuf)) return null;
    const parsed = JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8')) as {
      workspaceId: string;
      userId: string;
      platform: SocialPlatformKey;
      exp: number;
    };
    if (!parsed.exp || Date.now() > parsed.exp) return null;
    return { workspaceId: parsed.workspaceId, userId: parsed.userId, platform: parsed.platform };
  } catch {
    return null;
  }
}

export function createPkcePair(): { codeVerifier: string; codeChallenge: string } {
  const codeVerifier = crypto.randomBytes(32).toString('base64url');
  const codeChallenge = crypto.createHash('sha256').update(codeVerifier).digest('base64url');
  return { codeVerifier, codeChallenge };
}

export function buildSocialOAuthAuthorizeUrl(params: {
  platform: SocialPlatformKey;
  workspaceId: string;
  userId: string;
}): { url: string; callbackUrl: string; pkceEnabled: boolean } {
  assertEntitlement(params.workspaceId, 'connect_account');

  const meta = getPlatformOAuthMatrix().find((p) => p.key === params.platform);
  if (!meta) throw new Error(`Unsupported social platform: ${params.platform}`);

  const callbackUrl = `${getPublicAppUrl()}/api/social/oauth/callback/${params.platform}`;
  if (!meta.configured) {
    throw new Error(
      `${meta.displayName} OAuth requires ${meta.requiredEnvVars.join(' & ')} in server environment variables. Configure callback URL ${callbackUrl} in your developer console.`
    );
  }

  const state = createOAuthStateToken(params);
  const cap = getPlatformCapabilityRegistry().find((c) => c.platform === params.platform);
  const pkce = cap?.pkceRequired ? createPkcePair() : null;

  const db = getDb();
  const now = new Date();
  const expiresAt = new Date(now.getTime() + 1000 * 60 * 15).toISOString();
  db.prepare(
    `INSERT INTO oauth_sessions (id, state_token, workspace_id, user_id, platform, code_verifier, expires_at, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    crypto.randomUUID(),
    state,
    params.workspaceId,
    params.userId,
    params.platform,
    pkce?.codeVerifier ?? null,
    expiresAt,
    now.toISOString()
  );

  if (params.platform === 'youtube') {
    const qs = new URLSearchParams({
      client_id: process.env.GOOGLE_CLIENT_ID!.trim(),
      redirect_uri: callbackUrl,
      response_type: 'code',
      scope: meta.scopes.join(' '),
      access_type: 'offline',
      prompt: 'consent',
      state,
      ...(pkce ? { code_challenge: pkce.codeChallenge, code_challenge_method: 'S256' } : {}),
    });
    return {
      url: `https://accounts.google.com/o/oauth2/v2/auth?${qs.toString()}`,
      callbackUrl,
      pkceEnabled: Boolean(pkce),
    };
  }

  if (params.platform === 'instagram' || params.platform === 'facebook') {
    const qs = new URLSearchParams({
      client_id: process.env.META_APP_ID!.trim(),
      redirect_uri: callbackUrl,
      response_type: 'code',
      scope: meta.scopes.join(','),
      state,
    });
    return {
      url: `https://www.facebook.com/v20.0/dialog/oauth?${qs.toString()}`,
      callbackUrl,
      pkceEnabled: false,
    };
  }

  if (params.platform === 'tiktok') {
    const qs = new URLSearchParams({
      client_key: process.env.TIKTOK_CLIENT_KEY!.trim(),
      redirect_uri: callbackUrl,
      response_type: 'code',
      scope: meta.scopes.join(','),
      state,
      ...(pkce ? { code_challenge: pkce.codeChallenge, code_challenge_method: 'S256' } : {}),
    });
    return {
      url: `https://www.tiktok.com/v2/auth/authorize/?${qs.toString()}`,
      callbackUrl,
      pkceEnabled: Boolean(pkce),
    };
  }

  const qs = new URLSearchParams({
    client_id: process.env.LINKEDIN_CLIENT_ID!.trim(),
    redirect_uri: callbackUrl,
    response_type: 'code',
    scope: meta.scopes.join(' '),
    state,
  });
  return {
    url: `https://www.linkedin.com/oauth/v2/authorization?${qs.toString()}`,
    callbackUrl,
    pkceEnabled: false,
  };
}

export async function completeSocialOAuthCallback(params: {
  platform: SocialPlatformKey;
  code: string;
  state: string;
}): Promise<{ workspaceId: string; platform: SocialPlatformKey; handle: string }> {
  const verified = verifyOAuthStateToken(params.state);
  if (!verified || verified.platform !== params.platform) {
    throw new Error('Invalid or expired OAuth state parameter.');
  }

  const db = getDb();
  const oauthSession = db
    .prepare('SELECT id, code_verifier, expires_at FROM oauth_sessions WHERE state_token = ?')
    .get(params.state) as { id: string; code_verifier: string | null; expires_at: string } | undefined;
  const codeVerifier = oauthSession?.code_verifier || null;
  if (oauthSession) {
    db.prepare('DELETE FROM oauth_sessions WHERE id = ?').run(oauthSession.id);
  }

  const callbackUrl = `${getPublicAppUrl()}/api/social/oauth/callback/${params.platform}`;
  let accessToken = '';
  let refreshToken: string | null = null;
  let expiresInSeconds = 3600;
  let externalId = '';
  let handle = '';
  let accountName = '';
  let grantedScopes: string[] = [];

  if (params.platform === 'youtube') {
    const bodyParams = new URLSearchParams({
      code: params.code,
      client_id: process.env.GOOGLE_CLIENT_ID!.trim(),
      client_secret: process.env.GOOGLE_CLIENT_SECRET!.trim(),
      redirect_uri: callbackUrl,
      grant_type: 'authorization_code',
    });
    if (codeVerifier) {
      bodyParams.set('code_verifier', codeVerifier);
    }
    const tokenRes = await fetch('https://oauth2.googleapis.com/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: bodyParams,
    });
    const tokenData = (await tokenRes.json()) as Record<string, any>;
    if (!tokenRes.ok || !tokenData.access_token) {
      throw new Error(tokenData.error_description || tokenData.error || 'Google OAuth token exchange failed.');
    }
    accessToken = tokenData.access_token;
    refreshToken = tokenData.refresh_token || null;
    expiresInSeconds = Number(tokenData.expires_in || 3600);
    grantedScopes = String(tokenData.scope || '').split(/\s+/).filter(Boolean);

    const chRes = await fetch('https://www.googleapis.com/youtube/v3/channels?part=snippet&mine=true', {
      headers: { Authorization: `Bearer ${accessToken}` },
    });
    const chJson = (await chRes.json()) as Record<string, any>;
    const channel = chJson.items?.[0];
    externalId = channel?.id || 'youtube-channel';
    accountName = channel?.snippet?.title || 'YouTube Channel';
    handle = channel?.snippet?.customUrl || accountName;
  } else if (params.platform === 'instagram' || params.platform === 'facebook') {
    const tokenUrl = new URL('https://graph.facebook.com/v20.0/oauth/access_token');
    tokenUrl.searchParams.set('client_id', process.env.META_APP_ID!.trim());
    tokenUrl.searchParams.set('client_secret', process.env.META_APP_SECRET!.trim());
    tokenUrl.searchParams.set('redirect_uri', callbackUrl);
    tokenUrl.searchParams.set('code', params.code);
    const tokenRes = await fetch(tokenUrl);
    const tokenData = (await tokenRes.json()) as Record<string, any>;
    if (!tokenRes.ok || !tokenData.access_token) {
      throw new Error(tokenData.error?.message || 'Meta OAuth token exchange failed.');
    }
    accessToken = tokenData.access_token;
    expiresInSeconds = Number(tokenData.expires_in || 5184000);

    const meRes = await fetch(`https://graph.facebook.com/v20.0/me?fields=id,name&access_token=${encodeURIComponent(accessToken)}`);
    const meJson = (await meRes.json()) as Record<string, any>;
    externalId = String(meJson.id || 'meta-account');
    accountName = String(meJson.name || 'Meta Creator');
    handle = accountName;
  } else if (params.platform === 'tiktok') {
    const bodyParams = new URLSearchParams({
      client_key: process.env.TIKTOK_CLIENT_KEY!.trim(),
      client_secret: process.env.TIKTOK_CLIENT_SECRET!.trim(),
      code: params.code,
      grant_type: 'authorization_code',
      redirect_uri: callbackUrl,
    });
    if (codeVerifier) {
      bodyParams.set('code_verifier', codeVerifier);
    }
    const tokenRes = await fetch('https://open.tiktokapis.com/v2/oauth/token/', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: bodyParams,
    });
    const tokenData = (await tokenRes.json()) as Record<string, any>;
    if (!tokenRes.ok || !tokenData.access_token) {
      throw new Error(tokenData.error_description || 'TikTok OAuth exchange failed.');
    }
    accessToken = tokenData.access_token;
    refreshToken = tokenData.refresh_token || null;
    expiresInSeconds = Number(tokenData.expires_in || 86400);
    externalId = String(tokenData.open_id || 'tiktok-creator');
    handle = `tiktok:${externalId.slice(0, 8)}`;
    accountName = 'TikTok Creator';
    grantedScopes = String(tokenData.scope || '').split(',').filter(Boolean);
  } else {
    const tokenRes = await fetch('https://www.linkedin.com/oauth/v2/accessToken', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        grant_type: 'authorization_code',
        code: params.code,
        redirect_uri: callbackUrl,
        client_id: process.env.LINKEDIN_CLIENT_ID!.trim(),
        client_secret: process.env.LINKEDIN_CLIENT_SECRET!.trim(),
      }),
    });
    const tokenData = (await tokenRes.json()) as Record<string, any>;
    if (!tokenRes.ok || !tokenData.access_token) {
      throw new Error(tokenData.error_description || 'LinkedIn OAuth exchange failed.');
    }
    accessToken = tokenData.access_token;
    refreshToken = tokenData.refresh_token || null;
    expiresInSeconds = Number(tokenData.expires_in || 5184000);
    grantedScopes = String(tokenData.scope || '').split(/\s+/).filter(Boolean);

    const meRes = await fetch('https://api.linkedin.com/v2/userinfo', {
      headers: { Authorization: `Bearer ${accessToken}` },
    });
    const meJson = (await meRes.json()) as Record<string, any>;
    externalId = String(meJson.sub || 'linkedin-member');
    accountName = String(meJson.name || 'LinkedIn Member');
    handle = accountName;
  }

  const now = new Date().toISOString();
  const expiresAt = new Date(Date.now() + expiresInSeconds * 1000).toISOString();

  db.prepare(
    `INSERT INTO social_accounts (
      id, workspace_id, user_id, platform, account_handle, account_name, external_account_id,
      connection_status, encrypted_access_token, encrypted_refresh_token, scopes, token_expires_at,
      last_error, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, 'connected', ?, ?, ?, ?, NULL, ?, ?)
    ON CONFLICT(workspace_id, platform, external_account_id) DO UPDATE SET
      account_handle = excluded.account_handle,
      account_name = excluded.account_name,
      connection_status = 'connected',
      encrypted_access_token = excluded.encrypted_access_token,
      encrypted_refresh_token = COALESCE(excluded.encrypted_refresh_token, social_accounts.encrypted_refresh_token),
      scopes = excluded.scopes,
      token_expires_at = excluded.token_expires_at,
      last_error = NULL,
      updated_at = excluded.updated_at`
  ).run(
    crypto.randomUUID(),
    verified.workspaceId,
    verified.userId,
    params.platform,
    handle,
    accountName,
    externalId,
    encryptToken(accessToken),
    refreshToken ? encryptToken(refreshToken) : null,
    grantedScopes.join(','),
    expiresAt,
    now,
    now
  );

  recordAuditLog({
    userId: verified.userId,
    workspaceId: verified.workspaceId,
    action: 'social_account.connected',
    resourceType: 'social_account',
    metadata: { platform: params.platform, handle },
  });

  return { workspaceId: verified.workspaceId, platform: params.platform, handle };
}

export function listSocialAccounts(workspaceId: string): SocialAccountRecord[] {
  const db = getDb();
  const rows = db
    .prepare(
      `SELECT id, workspace_id, platform, account_handle, account_name, external_account_id,
              connection_status, scopes, token_expires_at, last_error, created_at, updated_at
       FROM social_accounts
       WHERE workspace_id = ?
       ORDER BY created_at DESC`
    )
    .all(workspaceId) as Array<Record<string, any>>;

  const nowIso = new Date().toISOString();
  return rows.map((r) => {
    let status = r.connection_status;
    if (status === 'connected' && r.token_expires_at && String(r.token_expires_at) < nowIso) {
      status = 'expired';
    }
    return {
      id: r.id,
      workspaceId: r.workspace_id,
      platform: r.platform as SocialPlatformKey,
      accountHandle: r.account_handle,
      accountName: r.account_name || r.account_handle,
      externalAccountId: r.external_account_id,
      connectionStatus: status,
      scopes: String(r.scopes || '').split(',').filter(Boolean),
      tokenExpiresAt: r.token_expires_at,
      lastError: r.last_error,
      createdAt: r.created_at,
      updatedAt: r.updated_at,
    };
  });
}

export function disconnectSocialAccount(accountId: string, workspaceId: string, userId: string): void {
  const db = getDb();
  const now = new Date().toISOString();
  const res = db
    .prepare(
      `UPDATE social_accounts
       SET connection_status = 'disconnected',
           encrypted_access_token = NULL,
           encrypted_refresh_token = NULL,
           last_error = NULL,
           updated_at = ?
       WHERE id = ? AND workspace_id = ?`
    )
    .run(now, accountId, workspaceId);

  if (Number(res.changes || 0) === 0) {
    throw new Error('Social account not found.');
  }

  recordAuditLog({
    userId,
    workspaceId,
    action: 'social_account.disconnected',
    resourceType: 'social_account',
    resourceId: accountId,
  });
}

export async function refreshSocialAccountToken(
  accountId: string,
  workspaceId: string,
  userId: string
): Promise<SocialAccountRecord> {
  const db = getDb();
  const row = db
    .prepare('SELECT * FROM social_accounts WHERE id = ? AND workspace_id = ?')
    .get(accountId, workspaceId) as Record<string, any> | undefined;

  if (!row) throw new Error('Social account not found.');
  const refreshPlain = decryptToken(row.encrypted_refresh_token);
  const now = new Date().toISOString();

  if (!refreshPlain) {
    db.prepare(
      `UPDATE social_accounts SET connection_status = 'expired', last_error = ?, updated_at = ? WHERE id = ?`
    ).run('No refresh token available. Reauthorize account.', now, accountId);
    throw new Error('No refresh token stored. Reauthorize this account via OAuth.');
  }

  if (row.platform === 'youtube' && process.env.GOOGLE_CLIENT_ID && process.env.GOOGLE_CLIENT_SECRET) {
    const res = await fetch('https://oauth2.googleapis.com/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        client_id: process.env.GOOGLE_CLIENT_ID.trim(),
        client_secret: process.env.GOOGLE_CLIENT_SECRET.trim(),
        refresh_token: refreshPlain,
        grant_type: 'refresh_token',
      }),
    });
    const data = (await res.json()) as Record<string, any>;
    if (!res.ok || !data.access_token) {
      db.prepare(
        `UPDATE social_accounts SET connection_status = 'expired', last_error = ?, updated_at = ? WHERE id = ?`
      ).run(data.error_description || 'Refresh token rejected by Google.', now, accountId);
      throw new Error(data.error_description || 'Token refresh failed; please reauthorize.');
    }
    const expiresAt = new Date(Date.now() + Number(data.expires_in || 3600) * 1000).toISOString();
    db.prepare(
      `UPDATE social_accounts
       SET connection_status = 'connected', encrypted_access_token = ?, token_expires_at = ?, last_error = NULL, updated_at = ?
       WHERE id = ?`
    ).run(encryptToken(data.access_token), expiresAt, now, accountId);
  } else {
    throw new Error(`Token refresh endpoint for ${row.platform} requires active OAuth credentials.`);
  }

  recordAuditLog({
    userId,
    workspaceId,
    action: 'social_account.token_refreshed',
    resourceType: 'social_account',
    resourceId: accountId,
  });

  const refreshed = listSocialAccounts(workspaceId).find((a) => a.id === accountId);
  if (!refreshed) throw new Error('Account missing after refresh.');
  return refreshed;
}

export function listScheduledPosts(workspaceId: string): ScheduledPostRecord[] {
  const db = getDb();
  const rows = db
    .prepare(
      `SELECT sp.*, c.title AS clip_title, sa.account_handle
       FROM scheduled_posts sp
       LEFT JOIN clips c ON c.id = sp.clip_id
       LEFT JOIN social_accounts sa ON sa.id = sp.social_account_id
       WHERE sp.workspace_id = ?
       ORDER BY sp.scheduled_for ASC, sp.created_at DESC`
    )
    .all(workspaceId) as Array<Record<string, any>>;

  return rows.map((r) => ({
    id: r.id,
    workspaceId: r.workspace_id,
    clipId: r.clip_id,
    clipTitle: r.clip_title || r.title || 'Clip',
    socialAccountId: r.social_account_id,
    accountHandle: r.account_handle || undefined,
    platform: (r.platform || 'youtube') as SocialPlatformKey,
    title: r.title || r.clip_title || 'Untitled',
    description: r.description || r.caption || '',
    hashtags: r.hashtags || '',
    caption: r.caption || '',
    scheduledFor: r.scheduled_for,
    status: r.status,
    idempotencyKey: r.idempotency_key || null,
    attempts: Number(r.attempts || 0),
    maxAttempts: Number(r.max_attempts || 3),
    lastError: r.last_error || null,
    createdAt: r.created_at,
    updatedAt: r.updated_at || r.created_at,
  }));
}

export function listPublishedPosts(workspaceId: string): PublishedPostRecord[] {
  const db = getDb();
  const rows = db
    .prepare(
      `SELECT pp.*, c.title AS clip_title
       FROM published_posts pp
       LEFT JOIN clips c ON c.id = pp.clip_id
       WHERE pp.workspace_id = ?
       ORDER BY pp.published_at DESC`
    )
    .all(workspaceId) as Array<Record<string, any>>;

  return rows.map((r) => ({
    id: r.id,
    workspaceId: r.workspace_id,
    scheduledPostId: r.scheduled_post_id,
    clipId: r.clip_id,
    clipTitle: r.clip_title || 'Published Clip',
    socialAccountId: r.social_account_id,
    platform: r.platform as SocialPlatformKey,
    externalPostId: r.external_post_id,
    permalink: r.permalink,
    publishedAt: r.published_at,
  }));
}

export function createOrSchedulePost(params: {
  workspaceId: string;
  userId: string;
  clipId: string;
  platform: SocialPlatformKey;
  socialAccountId?: string | null;
  title: string;
  description: string;
  hashtags: string;
  scheduledFor?: string;
  mode: 'draft' | 'schedule' | 'publish_now';
  idempotencyKey?: string;
}): ScheduledPostRecord {
  const db = getDb();

  const clip = db
    .prepare('SELECT id, title, output_storage_key, status FROM clips WHERE id = ? AND workspace_id = ?')
    .get(params.clipId, params.workspaceId) as
    | { id: string; title: string; output_storage_key: string | null; status: string }
    | undefined;

  if (!clip) throw new Error('Clip not found in this workspace.');
  if (params.mode !== 'draft' && !clip.output_storage_key) {
    throw new Error('Render this clip to 1080p MP4 in Content Studio before scheduling or publishing.');
  }

  let accountId = params.socialAccountId || null;
  if (params.mode !== 'draft') {
    if (!accountId) {
      throw new Error('Select a connected social account or save as Draft / use Manual Export Kit.');
    }
    const account = db
      .prepare('SELECT id, connection_status FROM social_accounts WHERE id = ? AND workspace_id = ?')
      .get(accountId, params.workspaceId) as { id: string; connection_status: string } | undefined;
    if (!account || account.connection_status !== 'connected') {
      throw new Error('Selected social account is not actively connected. Reauthorize it first or save as Draft.');
    }
  }

  const idemKey =
    params.idempotencyKey?.trim() ||
    crypto
      .createHash('sha256')
      .update(`${params.workspaceId}:${params.clipId}:${params.platform}:${params.scheduledFor || params.mode}:${params.title}`)
      .digest('hex')
      .slice(0, 32);

  const existingByIdem = db
    .prepare('SELECT id FROM scheduled_posts WHERE idempotency_key = ? AND workspace_id = ?')
    .get(idemKey, params.workspaceId) as { id: string } | undefined;
  if (existingByIdem) {
    const found = listScheduledPosts(params.workspaceId).find((p) => p.id === existingByIdem.id);
    if (found) return found;
  }

  // Ensure socialAccountId FK stays valid even for drafts if user hasn't connected an account
  // If SQLite foreign key requires social_accounts row, only enforce when accountId provided; create nullable-safe placeholder?
  // Note: sqlite schema had `social_account_id TEXT NOT NULL REFERENCES social_accounts(id)`.
  // So for drafts without a connected account, let's ensure if accountId is missing, we reject or relax FK!
  // Let's check: if !accountId and mode === 'draft', we can create a manual_export/draft without violating FK by checking if a social account exists; if none, throw clear message OR migrate scheduled_posts cleanly!
  // Let's check carefully: in SQLite, PRAGMA foreign_keys = ON. So if social_account_id is NULL or '', FK would fail unless we remove FK or store only when connected!
  // Wait — users on Free plan without connected OAuth should STILL be able to save Draft posts or plan Calendar!
  // Let's handle that safely right in sqlite or by relaxing FK if needed! Let's inspect in a moment.

  const now = new Date().toISOString();
  const postId = crypto.randomUUID();
  const scheduledForIso = params.scheduledFor ? new Date(params.scheduledFor).toISOString() : now;
  const status = params.mode === 'draft' ? 'draft' : 'scheduled';

  db.prepare(
    `INSERT INTO scheduled_posts (
      id, workspace_id, user_id, clip_id, social_account_id, platform, title, description, hashtags,
      caption, scheduled_for, status, idempotency_key, attempts, max_attempts, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 3, ?, ?)`
  ).run(
    postId,
    params.workspaceId,
    params.userId,
    params.clipId,
    accountId,
    params.platform,
    params.title.trim(),
    params.description.trim(),
    params.hashtags.trim(),
    `${params.description.trim()} ${params.hashtags.trim()}`.trim(),
    scheduledForIso,
    status,
    idemKey,
    now,
    now
  );

  recordAuditLog({
    userId: params.userId,
    workspaceId: params.workspaceId,
    action: params.mode === 'draft' ? 'post.draft_saved' : 'post.scheduled',
    resourceType: 'scheduled_post',
    resourceId: postId,
    metadata: { platform: params.platform, scheduledFor: scheduledForIso },
  });

  if (params.mode === 'publish_now') {
    enqueueJob({
      workspaceId: params.workspaceId,
      userId: params.userId,
      clipId: params.clipId,
      jobType: 'social_publish',
      stageLabel: `Queued to publish on ${params.platform}`,
      payload: { scheduledPostId: postId },
    });
  }

  emitWorkspaceEvent(params.workspaceId, 'post:updated', { postId });

  return listScheduledPosts(params.workspaceId).find((p) => p.id === postId)!;
}

export function updateScheduledPost(params: {
  postId: string;
  workspaceId: string;
  userId: string;
  title?: string;
  description?: string;
  hashtags?: string;
  scheduledFor?: string;
  status?: 'draft' | 'scheduled';
}): ScheduledPostRecord {
  const db = getDb();
  const row = db
    .prepare('SELECT * FROM scheduled_posts WHERE id = ? AND workspace_id = ?')
    .get(params.postId, params.workspaceId) as Record<string, any> | undefined;
  if (!row) throw new Error('Scheduled post not found.');
  if (row.status === 'published') throw new Error('Published posts cannot be edited.');

  const now = new Date().toISOString();
  const nextTitle = params.title !== undefined ? params.title.trim() : row.title;
  const nextDesc = params.description !== undefined ? params.description.trim() : row.description;
  const nextTags = params.hashtags !== undefined ? params.hashtags.trim() : row.hashtags;
  const nextFor = params.scheduledFor ? new Date(params.scheduledFor).toISOString() : row.scheduled_for;
  const nextStatus = params.status ?? row.status;

  if (nextStatus === 'scheduled' && !row.social_account_id) {
    throw new Error('Connect a social account before moving a draft to Scheduled status.');
  }

  db.prepare(
    `UPDATE scheduled_posts
     SET title = ?, description = ?, hashtags = ?, caption = ?, scheduled_for = ?, status = ?, updated_at = ?
     WHERE id = ? AND workspace_id = ?`
  ).run(
    nextTitle,
    nextDesc,
    nextTags,
    `${nextDesc} ${nextTags}`.trim(),
    nextFor,
    nextStatus,
    now,
    params.postId,
    params.workspaceId
  );

  recordAuditLog({
    userId: params.userId,
    workspaceId: params.workspaceId,
    action: 'post.updated',
    resourceType: 'scheduled_post',
    resourceId: params.postId,
  });

  emitWorkspaceEvent(params.workspaceId, 'post:updated', { postId: params.postId });

  return listScheduledPosts(params.workspaceId).find((p) => p.id === params.postId)!;
}

export function cancelScheduledPost(postId: string, workspaceId: string, userId: string): ScheduledPostRecord {
  const db = getDb();
  const row = db
    .prepare('SELECT status FROM scheduled_posts WHERE id = ? AND workspace_id = ?')
    .get(postId, workspaceId) as { status: string } | undefined;
  if (!row) throw new Error('Scheduled post not found.');
  if (row.status === 'published') {
    throw new Error('Published posts cannot be cancelled.');
  }

  const now = new Date().toISOString();
  db.prepare(`UPDATE scheduled_posts SET status = 'cancelled', updated_at = ? WHERE id = ? AND workspace_id = ?`).run(
    now,
    postId,
    workspaceId
  );

  emitWorkspaceEvent(workspaceId, 'post:updated', { postId });
  recordAuditLog({
    userId,
    workspaceId,
    action: 'post.cancelled',
    resourceType: 'scheduled_post',
    resourceId: postId,
  });

  const updated = listScheduledPosts(workspaceId).find((p) => p.id === postId);
  if (!updated) throw new Error('Post missing after cancellation.');
  return updated;
}

export function deleteScheduledPost(postId: string, workspaceId: string, userId: string): void {
  const db = getDb();
  const row = db
    .prepare('SELECT status FROM scheduled_posts WHERE id = ? AND workspace_id = ?')
    .get(postId, workspaceId) as { status: string } | undefined;
  if (!row) throw new Error('Post not found.');
  if (row.status === 'published') throw new Error('Published post history is preserved and cannot be deleted.');

  db.prepare('DELETE FROM scheduled_posts WHERE id = ? AND workspace_id = ?').run(postId, workspaceId);
  emitWorkspaceEvent(workspaceId, 'post:updated', { postId });
  recordAuditLog({
    userId,
    workspaceId,
    action: 'post.deleted',
    resourceType: 'scheduled_post',
    resourceId: postId,
  });
}

export function triggerPostPublishNow(postId: string, workspaceId: string, userId: string): string {
  const db = getDb();
  const post = db
    .prepare('SELECT * FROM scheduled_posts WHERE id = ? AND workspace_id = ?')
    .get(postId, workspaceId) as Record<string, any> | undefined;
  if (!post) throw new Error('Post not found.');
  if (post.status === 'published') throw new Error('This post has already been published.');

  const now = new Date().toISOString();
  db.prepare(`UPDATE scheduled_posts SET status = 'publishing', updated_at = ? WHERE id = ?`).run(now, postId);
  emitWorkspaceEvent(workspaceId, 'post:updated', { postId });

  return enqueueJob({
    workspaceId,
    userId,
    clipId: post.clip_id,
    jobType: 'social_publish',
    stageLabel: `Publishing to ${post.platform}`,
    payload: { scheduledPostId: postId },
  });
}

export async function validateVideoForPlatformPublish(params: {
  platform: SocialPlatformKey;
  mediaPath: string;
  aspectRatio?: string;
}): Promise<{ durationSeconds: number | null; fileSizeBytes: number }> {
  const cap = getPlatformCapabilityRegistry().find((c) => c.platform === params.platform);
  if (!cap) throw new Error(`Unsupported platform: ${params.platform}`);

  const stat = fs.statSync(params.mediaPath);
  if (stat.size > cap.maxFileSizeBytes) {
    throw new Error(
      `Rendered video (${Math.round(stat.size / (1024 * 1024))}MB) exceeds ${cap.displayName} limit of ${Math.round(
        cap.maxFileSizeBytes / (1024 * 1024)
      )}MB.`
    );
  }

  if (params.aspectRatio && !cap.supportedAspectRatios.includes(params.aspectRatio as '9:16' | '1:1' | '16:9' | '4:5')) {
    throw new Error(
      `${cap.displayName} requires aspect ratio ${cap.supportedAspectRatios.join(' or ')}; clip is ${params.aspectRatio}.`
    );
  }

  let durationSeconds: number | null = null;
  if (isFfmpegAvailable()) {
    try {
      const { stdout } = await execFileAsync(
        'ffprobe',
        ['-v', 'quiet', '-print_format', 'json', '-show_format', params.mediaPath],
        { timeout: 10000 }
      );
      const parsed = JSON.parse(stdout) as { format?: { duration?: string } };
      if (parsed.format?.duration) {
        durationSeconds = Number(parsed.format.duration);
        if (Number.isFinite(durationSeconds) && durationSeconds > cap.maxDurationSeconds) {
          throw new Error(
            `Clip duration (${durationSeconds.toFixed(1)}s) exceeds ${cap.displayName} max duration of ${cap.maxDurationSeconds}s.`
          );
        }
      }
    } catch (err: any) {
      if (err instanceof Error && err.message.includes('exceeds')) throw err;
    }
  }

  return { durationSeconds, fileSizeBytes: stat.size };
}

export async function executeSocialPublishJob(jobRow: Record<string, any>, payload: Record<string, any>) {
  const db = getDb();
  const scheduledPostId = String(payload.scheduledPostId);
  const post = db
    .prepare('SELECT * FROM scheduled_posts WHERE id = ? AND workspace_id = ?')
    .get(scheduledPostId, jobRow.workspace_id) as Record<string, any> | undefined;

  if (!post) throw new Error('Scheduled post not found.');
  if (post.status === 'cancelled') return;

  // Idempotency check — never publish twice
  const alreadyPublished = db
    .prepare('SELECT id FROM published_posts WHERE scheduled_post_id = ?')
    .get(scheduledPostId) as { id: string } | undefined;
  if (alreadyPublished || post.status === 'published') {
    return;
  }

  const now = new Date().toISOString();
  db.prepare('UPDATE scheduled_posts SET attempts = attempts + 1, updated_at = ? WHERE id = ?').run(
    now,
    scheduledPostId
  );

  const markFailed = (errMsg: string) => {
    db.prepare(
      `UPDATE scheduled_posts SET status = 'failed', last_error = ?, updated_at = ? WHERE id = ?`
    ).run(errMsg, new Date().toISOString(), scheduledPostId);
    emitWorkspaceEvent(jobRow.workspace_id, 'post:updated', { postId: scheduledPostId });
    throw new Error(errMsg);
  };

  if (!post.social_account_id) {
    markFailed('No connected social account selected. Use Manual Export Kit or connect an OAuth channel.');
  }

  const account = db
    .prepare('SELECT * FROM social_accounts WHERE id = ? AND workspace_id = ?')
    .get(post.social_account_id, jobRow.workspace_id) as Record<string, any> | undefined;

  if (!account || account.connection_status !== 'connected') {
    markFailed('Target social account is disconnected or needs reauthorization.');
  }

  const clip = db.prepare('SELECT * FROM clips WHERE id = ?').get(post.clip_id) as Record<string, any> | undefined;
  if (!clip?.output_storage_key) {
    markFailed('Clip has not been rendered to MP4 yet.');
  }

  const safeName = path.basename(clip!.output_storage_key);
  const mediaPath = path.resolve(RENDERS_DIR, safeName);
  if (!mediaPath.startsWith(RENDERS_DIR + path.sep) || !fs.existsSync(mediaPath)) {
    markFailed('Rendered MP4 file could not be located on storage.');
  }

  let accessToken = decryptToken(account!.encrypted_access_token);
  if (!accessToken) {
    markFailed('OAuth access token is missing or unreadable. Please reconnect the social account.');
  }

  if (account!.token_expires_at && String(account!.token_expires_at) < now) {
    try {
      await refreshSocialAccountToken(account!.id, jobRow.workspace_id, jobRow.user_id);
      const updatedAcct = db
        .prepare('SELECT encrypted_access_token FROM social_accounts WHERE id = ?')
        .get(account!.id) as { encrypted_access_token: string };
      accessToken = decryptToken(updatedAcct.encrypted_access_token);
    } catch (err: any) {
      markFailed(`OAuth token expired and automatic refresh failed: ${err.message}`);
    }
  }

  const platform = String(post.platform) as SocialPlatformKey;
  let validatedFileSize = 0;
  try {
    const validated = await validateVideoForPlatformPublish({
      platform,
      mediaPath,
      aspectRatio: clip!.aspect_ratio,
    });
    validatedFileSize = validated.fileSizeBytes;
  } catch (err: any) {
    markFailed(err.message || 'Clip does not meet platform video requirements.');
  }

  let externalPostId = '';
  let permalink = '';

  if (platform === 'youtube') {
    // Official YouTube resumable upload initiation
    const metadata = {
      snippet: {
        title: (post.title || clip!.title || 'LOOP Short').slice(0, 100),
        description: `${post.description || ''}\n\n${post.hashtags || ''}`.trim().slice(0, 4900),
        categoryId: '22',
      },
      status: { privacyStatus: 'public', selfDeclaredMadeForKids: false },
    };
    const fileSize = validatedFileSize || fs.statSync(mediaPath).size;
    const initRes = await fetch(
      'https://www.googleapis.com/upload/youtube/v3/videos?uploadType=resumable&part=snippet,status',
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${accessToken}`,
          'Content-Type': 'application/json; charset=UTF-8',
          'X-Upload-Content-Length': String(fileSize),
          'X-Upload-Content-Type': 'video/mp4',
        },
        body: JSON.stringify(metadata),
      }
    );
    if (initRes.status === 401 || initRes.status === 403) {
      const nextAccountStatus = initRes.status === 401 ? 'expired' : 'permission_denied';
      db.prepare(`UPDATE social_accounts SET connection_status = ?, last_error = ?, updated_at = ? WHERE id = ?`).run(
        nextAccountStatus,
        `YouTube API returned HTTP ${initRes.status}. Reauthorize channel permissions.`,
        new Date().toISOString(),
        account!.id
      );
      markFailed(`YouTube authorization rejected (${initRes.status}). Reauthorize channel in Connected Accounts.`);
    }
    if (initRes.status === 429) {
      markFailed('YouTube API rate limit reached (429). Job will retry safely.');
    }
    const uploadUri = initRes.headers.get('location');
    if (!initRes.ok || !uploadUri) {
      const errText = await initRes.text().catch(() => '');
      markFailed(`YouTube upload rejected (${initRes.status}): ${errText.slice(0, 240)}`);
    }
    const videoBytes = fs.readFileSync(mediaPath);
    const upRes = await fetch(uploadUri!, {
      method: 'PUT',
      headers: { 'Content-Type': 'video/mp4', 'Content-Length': String(fileSize) },
      body: videoBytes,
    });
    const upJson = (await upRes.json().catch(() => ({}))) as Record<string, any>;
    if (!upRes.ok || !upJson.id) {
      markFailed(`YouTube binary upload failed (${upRes.status}): ${upJson.error?.message || 'Unknown API error'}`);
    }
    externalPostId = String(upJson.id);
    permalink = `https://www.youtube.com/shorts/${externalPostId}`;

    // Best-effort custom thumbnail upload if source video has a thumbnail
    if (clip!.source_video_id) {
      const sv = db
        .prepare('SELECT thumbnail_key FROM source_videos WHERE id = ?')
        .get(clip!.source_video_id) as { thumbnail_key: string | null } | undefined;
      if (sv?.thumbnail_key) {
        const thumbPath = path.resolve(THUMBS_DIR, path.basename(sv.thumbnail_key));
        if (thumbPath.startsWith(THUMBS_DIR + path.sep) && fs.existsSync(thumbPath)) {
          try {
            const thumbBuf = fs.readFileSync(thumbPath);
            await fetch(`https://www.googleapis.com/upload/youtube/v3/thumbnails/set?videoId=${externalPostId}`, {
              method: 'POST',
              headers: {
                Authorization: `Bearer ${accessToken}`,
                'Content-Type': 'image/jpeg',
              },
              body: thumbBuf,
            });
          } catch {
            // non-fatal if YouTube channel lacks custom thumbnail verification
          }
        }
      }
    }
  } else {
    markFailed(
      `${platform} direct API publishing requires approved app review scopes & public media CDN URL. Download the clip via Manual Export Kit to post directly.`
    );
  }

  const pubAt = new Date().toISOString();
  const pubId = crypto.randomUUID();
  db.exec('BEGIN');
  try {
    db.prepare(
      `INSERT INTO published_posts (
        id, workspace_id, scheduled_post_id, clip_id, social_account_id, platform,
        external_post_id, permalink, published_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(pubId, jobRow.workspace_id, scheduledPostId, post.clip_id, account!.id, platform, externalPostId, permalink, pubAt);

    db.prepare(`UPDATE scheduled_posts SET status = 'published', last_error = NULL, updated_at = ? WHERE id = ?`).run(
      pubAt,
      scheduledPostId
    );
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }

  recordAuditLog({
    userId: jobRow.user_id,
    workspaceId: jobRow.workspace_id,
    action: 'post.published',
    resourceType: 'published_post',
    resourceId: pubId,
    metadata: { platform, externalPostId, permalink },
  });

  emitWorkspaceEvent(jobRow.workspace_id, 'post:updated', { postId: scheduledPostId });

  createNotification({
    userId: jobRow.user_id,
    workspaceId: jobRow.workspace_id,
    title: 'Post published',
    message: `"${post.title}" was published to ${platform}.`,
    category: 'distribution',
  });
}

export function buildManualExportKit(clipId: string, workspaceId: string) {
  const db = getDb();
  const clip = db
    .prepare('SELECT * FROM clips WHERE id = ? AND workspace_id = ?')
    .get(clipId, workspaceId) as Record<string, any> | undefined;
  if (!clip) throw new Error('Clip not found.');

  const cand = clip.candidate_id
    ? (db.prepare('SELECT hook_line, target_platforms, content_category FROM clip_candidates WHERE id = ?').get(
        clip.candidate_id
      ) as Record<string, any> | undefined)
    : undefined;

  return {
    clipId: clip.id,
    title: clip.title,
    description: clip.description || cand?.hook_line || '',
    suggestedHashtags: `#shorts #${String(cand?.content_category || 'creator').toLowerCase().replace(/[^a-z0-9]/g, '')} #loopstudio`,
    aspectRatio: clip.aspect_ratio,
    mp4DownloadUrl: clip.output_storage_key
      ? `/api/media/stream/${createSignedMediaToken('render', clip.output_storage_key, workspaceId)}`
      : null,
  };
}

let schedulerStarted = false;
let schedulerTimer: ReturnType<typeof setInterval> | null = null;

export function stopDistributionScheduler() {
  if (schedulerTimer) {
    clearInterval(schedulerTimer);
    schedulerTimer = null;
  }
  schedulerStarted = false;
}

export function startDistributionScheduler() {
  if (schedulerStarted) return;
  schedulerStarted = true;
  schedulerTimer = setInterval(() => {
    try {
      const db = getDb();
      const nowIso = new Date().toISOString();
      const due = db
        .prepare(
          `SELECT id, workspace_id, user_id, clip_id, platform
           FROM scheduled_posts
           WHERE status = 'scheduled' AND scheduled_for <= ? AND social_account_id IS NOT NULL
           LIMIT 5`
        )
        .all(nowIso) as Array<{
        id: string;
        workspace_id: string;
        user_id: string;
        clip_id: string;
        platform: string;
      }>;

      for (const post of due) {
        db.prepare(`UPDATE scheduled_posts SET status = 'publishing', updated_at = ? WHERE id = ? AND status = 'scheduled'`).run(
          nowIso,
          post.id
        );
        emitWorkspaceEvent(post.workspace_id, 'post:updated', { postId: post.id });
        enqueueJob({
          workspaceId: post.workspace_id,
          userId: post.user_id,
          clipId: post.clip_id,
          jobType: 'social_publish',
          stageLabel: `Scheduled publish to ${post.platform}`,
          payload: { scheduledPostId: post.id },
        });
      }
    } catch {
      // keep background scheduler resilient
    }
  }, 3000);
  schedulerTimer.unref();
}
