import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {
  BROLL_DIR,
  LOGOS_DIR,
  MUSIC_DIR,
  RENDERS_DIR,
  THUMBS_DIR,
  VIDEOS_DIR,
  getR2Config,
} from '../config/env.ts';
import { createSignedMediaToken, type SignedResourceType } from '../middleware/auth.ts';

function getLocalDir(resourceType: SignedResourceType): string {
  switch (resourceType) {
    case 'video':
      return VIDEOS_DIR;
    case 'render':
      return RENDERS_DIR;
    case 'thumb':
      return THUMBS_DIR;
    case 'broll':
      return BROLL_DIR;
    case 'music':
      return MUSIC_DIR;
    case 'logo':
    default:
      return LOGOS_DIR;
  }
}

export function resolveLocalMediaPath(resourceType: SignedResourceType, storageKey: string): string {
  const baseDir = getLocalDir(resourceType);
  const safeName = path.basename(storageKey);
  const resolved = path.resolve(baseDir, safeName);
  if (!resolved.startsWith(baseDir + path.sep)) {
    throw new Error('Invalid media storage path.');
  }
  return resolved;
}

export function isR2Configured(): boolean {
  return getR2Config().configured;
}

function r2ObjectKey(resourceType: SignedResourceType, storageKey: string): string {
  return `loop/${resourceType}/${path.basename(storageKey)}`;
}

function hmacSha256(key: Buffer | string, data: string): Buffer {
  return crypto.createHmac('sha256', key).update(data, 'utf8').digest();
}

function sha256Hex(data: Buffer | string): string {
  return crypto.createHash('sha256').update(data).digest('hex');
}

export function createPresignedR2Url(params: {
  method: 'GET' | 'PUT' | 'DELETE';
  resourceType: SignedResourceType;
  storageKey: string;
  expiresInSeconds?: number;
}): string | null {
  const cfg = getR2Config();
  if (!cfg.configured || !cfg.endpoint) return null;

  const url = new URL(cfg.endpoint);
  const key = r2ObjectKey(params.resourceType, params.storageKey);
  const objectPath = `/${encodeURIComponent(cfg.bucketName)}/${key
    .split('/')
    .map((p) => encodeURIComponent(p))
    .join('/')}`;

  const now = new Date();
  const amzDate = now.toISOString().replace(/[:-]|\.\d{3}/g, '');
  const dateStamp = amzDate.slice(0, 8);
  const region = 'auto';
  const service = 's3';
  const credentialScope = `${dateStamp}/${region}/${service}/aws4_request`;
  const expires = Math.max(60, Math.min(86400, params.expiresInSeconds ?? 3600));

  const queryParams = new URLSearchParams({
    'X-Amz-Algorithm': 'AWS4-HMAC-SHA256',
    'X-Amz-Credential': `${cfg.accessKeyId}/${credentialScope}`,
    'X-Amz-Date': amzDate,
    'X-Amz-Expires': String(expires),
    'X-Amz-SignedHeaders': 'host',
  });
  queryParams.sort();

  const canonicalRequest = [
    params.method,
    objectPath,
    queryParams.toString(),
    `host:${url.host}\n`,
    'host',
    'UNSIGNED-PAYLOAD',
  ].join('\n');

  const stringToSign = [
    'AWS4-HMAC-SHA256',
    amzDate,
    credentialScope,
    sha256Hex(canonicalRequest),
  ].join('\n');

  const kDate = hmacSha256(`AWS4${cfg.secretAccessKey}`, dateStamp);
  const kRegion = hmacSha256(kDate, region);
  const kService = hmacSha256(kRegion, service);
  const kSigning = hmacSha256(kService, 'aws4_request');
  const signature = crypto.createHmac('sha256', kSigning).update(stringToSign, 'utf8').digest('hex');

  queryParams.set('X-Amz-Signature', signature);
  return `${url.origin}${objectPath}?${queryParams.toString()}`;
}

export async function putObjectToR2FromFile(params: {
  resourceType: SignedResourceType;
  storageKey: string;
  localPath: string;
  contentType: string;
}): Promise<'r2' | 'local'> {
  const putUrl = createPresignedR2Url({
    method: 'PUT',
    resourceType: params.resourceType,
    storageKey: params.storageKey,
    expiresInSeconds: 1800,
  });
  if (!putUrl) return 'local';

  const fileStream = fs.readFileSync(params.localPath);
  const res = await fetch(putUrl, {
    method: 'PUT',
    headers: { 'Content-Type': params.contentType },
    body: fileStream,
  });
  if (!res.ok) {
    throw new Error(`Cloudflare R2 upload failed (${res.status}).`);
  }
  return 'r2';
}

export async function ensureLocalMediaFile(
  resourceType: SignedResourceType,
  storageKey: string
): Promise<string> {
  const localPath = resolveLocalMediaPath(resourceType, storageKey);
  if (fs.existsSync(localPath)) return localPath;

  const getUrl = createPresignedR2Url({
    method: 'GET',
    resourceType,
    storageKey,
    expiresInSeconds: 900,
  });
  if (!getUrl) {
    throw new Error('Media file not found on storage.');
  }
  const res = await fetch(getUrl);
  if (!res.ok) {
    throw new Error(`Unable to fetch media from R2 (${res.status}).`);
  }
  const buf = Buffer.from(await res.arrayBuffer());
  fs.writeFileSync(localPath, buf);
  return localPath;
}

export async function deleteStoredMedia(
  resourceType: SignedResourceType,
  storageKey: string
): Promise<void> {
  try {
    const localPath = resolveLocalMediaPath(resourceType, storageKey);
    if (fs.existsSync(localPath)) fs.unlinkSync(localPath);
  } catch {
    // ignore local unlink failure
  }
  const deleteUrl = createPresignedR2Url({
    method: 'DELETE',
    resourceType,
    storageKey,
    expiresInSeconds: 300,
  });
  if (deleteUrl) {
    await fetch(deleteUrl, { method: 'DELETE' }).catch(() => undefined);
  }
}

export function getSignedMediaAccessUrl(params: {
  resourceType: SignedResourceType;
  storageKey: string;
  workspaceId: string;
  storageProvider?: string | null;
}): string {
  // Always serve via workspace-authorized signed endpoint; backend can redirect or stream from R2
  const token = createSignedMediaToken(params.resourceType, params.storageKey, params.workspaceId);
  return `/api/media/stream/${token}`;
}
