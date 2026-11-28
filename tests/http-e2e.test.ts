import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';

const TEST_ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'loop-http-e2e-'));
process.env.LOOP_DATA_DIR = path.join(TEST_ROOT, 'data');
process.env.LOOP_UPLOADS_DIR = path.join(TEST_ROOT, 'uploads');
process.env.LOOP_NO_LISTEN = '1';
process.env.SESSION_SECRET = 'e2e-session-secret-key-at-least-32-chars';
process.env.OAUTH_TOKEN_ENCRYPTION_KEY = 'e2e-oauth-encryption-key-at-least-32-chars';

const { createLoopApp } = await import('../server.ts');
const { isFfmpegAvailable } = await import('../server/config/env.ts');
const { stopAllWorkers } = await import('../server/services/workerQueue.ts');
const { stopDistributionScheduler } = await import('../server/services/socialDistributionService.ts');

const app = createLoopApp();
const server = http.createServer(app);

await new Promise<void>((resolve) => {
  server.listen(0, '127.0.0.1', () => resolve());
});
const addr = server.address();
if (!addr || typeof addr === 'string') {
  throw new Error('Failed to bind ephemeral E2E server port.');
}
const BASE_URL = `http://127.0.0.1:${addr.port}`;

after(async () => {
  stopDistributionScheduler();
  stopAllWorkers();
  await new Promise<void>((resolve) => server.close(() => resolve()));
  try {
    fs.rmSync(TEST_ROOT, { recursive: true, force: true });
  } catch {
    // ignore cleanup failures
  }
});

class CookieJar {
  private cookies = new Map<string, string>();

  capture(res: Response) {
    const getSetCookie = (res.headers as any).getSetCookie;
    const rawList: string[] =
      typeof getSetCookie === 'function'
        ? getSetCookie.call(res.headers)
        : res.headers.get('set-cookie')
          ? [res.headers.get('set-cookie')!]
          : [];

    for (const line of rawList) {
      const firstPart = line.split(';')[0] || '';
      const eqIdx = firstPart.indexOf('=');
      if (eqIdx <= 0) continue;
      const name = firstPart.slice(0, eqIdx).trim();
      const val = firstPart.slice(eqIdx + 1).trim();
      if (!val || line.toLowerCase().includes('max-age=0')) {
        this.cookies.delete(name);
      } else {
        this.cookies.set(name, val);
      }
    }
  }

  headerValue(): string {
    return Array.from(this.cookies.entries())
      .map(([k, v]) => `${k}=${v}`)
      .join('; ');
  }
}

async function apiFetch(
  jar: CookieJar | null,
  urlPath: string,
  options: {
    method?: string;
    body?: unknown;
    rawBody?: Uint8Array | Buffer;
    headers?: Record<string, string>;
    includeCsrf?: boolean;
  } = {}
): Promise<{ res: Response; json: any }> {
  const headers: Record<string, string> = { ...(options.headers || {}) };
  if (jar && jar.headerValue()) {
    headers['Cookie'] = jar.headerValue();
  }
  if (options.includeCsrf !== false) {
    headers['X-Requested-With'] = 'XMLHttpRequest';
  }

  let bodyInit: BodyInit | undefined;
  if (options.rawBody) {
    bodyInit = Buffer.from(options.rawBody);
  } else if (options.body !== undefined) {
    headers['Content-Type'] = 'application/json';
    bodyInit = JSON.stringify(options.body);
  }

  const res = await fetch(`${BASE_URL}${urlPath}`, {
    method: options.method || 'GET',
    headers,
    body: bodyInit,
  });
  jar?.capture(res);

  const contentType = res.headers.get('content-type') || '';
  const json = contentType.includes('application/json') ? await res.json().catch(() => null) : null;
  return { res, json };
}

test('E2E 1: Health probe, security headers, registration, CSRF enforcement & login rate limiting', async () => {
  const health = await apiFetch(null, '/api/health');
  assert.equal(health.res.status, 200);
  assert.equal(health.json?.status, 'ok');
  assert.equal(health.json?.database?.ok, true);
  assert.equal(health.res.headers.get('x-content-type-options'), 'nosniff');
  assert.equal(health.res.headers.get('cache-control'), 'no-store');
  assert.ok(health.res.headers.get('x-request-id'));

  const jar = new CookieJar();
  const reg = await apiFetch(jar, '/api/auth/register', {
    method: 'POST',
    body: {
      email: 'e2e@loop.studio',
      password: 'E2eStrongPassword123!',
      fullName: 'E2E Creator',
    },
  });
  assert.equal(reg.res.status, 201);
  assert.ok(reg.json?.workspace?.id);
  assert.ok(jar.headerValue().includes('loop_session='));

  // Cookie mutation without X-Requested-With must be rejected with 403 CSRF
  const noCsrf = await apiFetch(jar, '/api/projects', {
    method: 'POST',
    body: { title: 'Blocked CSRF Project' },
    includeCsrf: false,
  });
  assert.equal(noCsrf.res.status, 403);

  // Brute-force login protection triggers 429 with Retry-After after 5 failed attempts
  const attackJar = new CookieJar();
  for (let i = 0; i < 4; i++) {
    const attempt = await apiFetch(attackJar, '/api/auth/login', {
      method: 'POST',
      body: { email: 'e2e@loop.studio', password: 'WrongPassword!' },
    });
    assert.equal(attempt.res.status, 401);
  }
  const locked = await apiFetch(attackJar, '/api/auth/login', {
    method: 'POST',
    body: { email: 'e2e@loop.studio', password: 'WrongPassword!' },
  });
  assert.equal(locked.res.status, 429);
  assert.ok(Number(locked.res.headers.get('retry-after')) >= 1);
});

test('E2E 2: Active session management, upload rights confirmation, signed media stream ownership, variations, coach, ops & privacy lifecycle', async () => {
  const jar1 = new CookieJar();
  const reg = await apiFetch(jar1, '/api/auth/register', {
    method: 'POST',
    body: {
      email: 'e2e-flow@loop.studio',
      password: 'FlowStrongPassword123!',
      fullName: 'Flow Creator',
    },
  });
  assert.equal(reg.res.status, 201);

  const jar2 = new CookieJar();
  const login2 = await apiFetch(jar2, '/api/auth/login', {
    method: 'POST',
    body: {
      email: 'e2e-flow@loop.studio',
      password: 'FlowStrongPassword123!',
    },
  });
  assert.equal(login2.res.status, 200);

  // Sessions listing & revocation
  const sessRes = await apiFetch(jar1, '/api/auth/sessions');
  assert.equal(sessRes.res.status, 200);
  assert.ok(Array.isArray(sessRes.json?.sessions));
  assert.ok(sessRes.json.sessions.length >= 2);
  const otherSession = sessRes.json.sessions.find((s: any) => !s.isCurrent);
  assert.ok(otherSession);
  const revokeRes = await apiFetch(jar1, `/api/auth/sessions/${otherSession.id}`, {
    method: 'DELETE',
  });
  assert.equal(revokeRes.res.status, 200);

  // Upload session rejects when rightsConfirmed is omitted/false
  const rejectedUpload = await apiFetch(jar1, '/api/uploads/sessions', {
    method: 'POST',
    body: {
      title: 'Missing Rights',
      fileName: 'sample.mp4',
      mimeType: 'video/mp4',
      fileSizeBytes: 512000,
    },
  });
  assert.equal(rejectedUpload.res.status, 400);

  // Upload real MP4 when FFmpeg is available, then stream via signed URL & test delete-revocation
  let clipId = '';
  let signedStreamUrl: string | null = null;
  let projectId = '';

  if (isFfmpegAvailable()) {
    const tmpMp4 = path.join(TEST_ROOT, 'e2e-sample.mp4');
    execFileSync(
      'ffmpeg',
      [
        '-y',
        '-f',
        'lavfi',
        '-i',
        'color=c=0x173C58:s=640x360:d=4',
        '-f',
        'lavfi',
        '-i',
        'anullsrc=r=44100:cl=stereo',
        '-t',
        '4',
        '-c:v',
        'libx264',
        '-pix_fmt',
        'yuv420p',
        '-c:a',
        'aac',
        tmpMp4,
      ],
      { stdio: 'ignore' }
    );
    const mp4Buf = fs.readFileSync(tmpMp4);

    const upInit = await apiFetch(jar1, '/api/uploads/sessions', {
      method: 'POST',
      body: {
        title: 'E2E Studio Episode',
        fileName: 'e2e-sample.mp4',
        mimeType: 'video/mp4',
        fileSizeBytes: mp4Buf.length,
        chunkSizeBytes: mp4Buf.length + 1024,
        rightsConfirmed: true,
      },
    });
    assert.equal(upInit.res.status, 201);
    const uploadSessionId = upInit.json.session.id;

    const upChunk = await apiFetch(jar1, `/api/uploads/sessions/${uploadSessionId}/chunk?chunkIndex=0`, {
      method: 'PUT',
      rawBody: mp4Buf,
      headers: { 'Content-Type': 'application/octet-stream' },
    });
    assert.equal(upChunk.res.status, 200);

    const upComplete = await apiFetch(jar1, `/api/uploads/sessions/${uploadSessionId}/complete`, {
      method: 'POST',
      body: { autoTranscribe: false },
    });
    assert.equal(upComplete.res.status, 201);
    projectId = upComplete.json.project.id;
    signedStreamUrl = upComplete.json.sourceVideo.streamUrl;
    assert.ok(signedStreamUrl?.startsWith('/api/media/stream/'));

    const streamOk = await fetch(`${BASE_URL}${signedStreamUrl}`);
    assert.equal(streamOk.status, 200);
    await streamOk.arrayBuffer();

    // Analyze transcript & accept candidate to create clip
    const analyze = await apiFetch(jar1, `/api/projects/${projectId}/analyze`, {
      method: 'POST',
      body: {
        transcriptText:
          'Why do most creators burn out after episode ten? Because they manually edit every single format instead of building one repeatable production loop.',
        language: 'en',
      },
    });
    assert.equal(analyze.res.status, 202);

    // Wait briefly for candidate analysis job
    let candId = '';
    for (let i = 0; i < 40; i++) {
      const detail = await apiFetch(jar1, `/api/projects/${projectId}`);
      if (detail.json?.candidates?.length > 0) {
        candId = detail.json.candidates[0].id;
        break;
      }
      await new Promise((r) => setTimeout(r, 150));
    }
    assert.ok(candId, 'Expected analyzed clip candidate');

    const acc = await apiFetch(jar1, `/api/candidates/${candId}/accept`, { method: 'POST' });
    assert.equal(acc.res.status, 201);
    clipId = acc.json.clip.id;

    // Deleting source video immediately invalidates its signed media URL (404)
    const svDel = await apiFetch(jar1, `/api/source-videos/${upComplete.json.sourceVideo.id}`, {
      method: 'DELETE',
    });
    assert.equal(svDel.res.status, 200);
    const streamAfterDelete = await fetch(`${BASE_URL}${signedStreamUrl}`);
    assert.equal(streamAfterDelete.status, 404);
  } else {
    const pRes = await apiFetch(jar1, '/api/projects', {
      method: 'POST',
      body: { title: 'E2E Text Project' },
    });
    assert.equal(pRes.res.status, 201);
    projectId = pRes.json.project.id;
  }

  // Invoices endpoint (verifies async listWorkspaceInvoices fix)
  const invoicesRes = await apiFetch(jar1, '/api/billing/invoices');
  assert.equal(invoicesRes.res.status, 200);
  assert.ok(Array.isArray(invoicesRes.json?.invoices));

  // Creative Variations endpoints
  if (clipId) {
    const varGen = await apiFetch(jar1, `/api/clips/${clipId}/variations`, { method: 'POST' });
    assert.equal(varGen.res.status, 201);
    assert.equal(varGen.json.variations.length, 4);

    const varSelect = await apiFetch(
      jar1,
      `/api/clips/variations/${varGen.json.variations[0].id}/select`,
      { method: 'POST' }
    );
    assert.equal(varSelect.res.status, 200);
    assert.equal(varSelect.json.variation.isSelected, true);
  }

  // AI Content Coach endpoints
  const coachGen = await apiFetch(jar1, '/api/coach/recommendations/generate', { method: 'POST' });
  assert.equal(coachGen.res.status, 201);
  assert.equal(coachGen.json.recommendations.length, 7);

  const coachAct = await apiFetch(
    jar1,
    `/api/coach/recommendations/${coachGen.json.recommendations[0].id}/act`,
    { method: 'POST' }
  );
  assert.equal(coachAct.res.status, 201);
  assert.ok(coachAct.json.project?.id);

  // Notifications mark all read
  const readAll = await apiFetch(jar1, '/api/notifications/read-all', { method: 'POST' });
  assert.equal(readAll.res.status, 200);

  // Retention, Privacy Export, DMCA Takedown & Ops/Backup endpoints
  const retRes = await apiFetch(jar1, '/api/workspaces/retention', {
    method: 'PATCH',
    body: { retentionDays: 90 },
  });
  assert.equal(retRes.res.status, 200);
  assert.equal(retRes.json.dataRetentionDays, 90);

  const exportRes = await apiFetch(jar1, '/api/privacy/export');
  assert.equal(exportRes.res.status, 200);
  assert.equal(exportRes.json.schemaVersion, 'loop-privacy-export-v1');

  const dmcaRes = await apiFetch(null, '/api/legal/takedown', {
    method: 'POST',
    body: {
      reporterName: 'Studio Legal',
      reporterEmail: 'legal@example.org',
      targetUrlOrId: projectId || 'clip-e2e',
      workDescription: 'Authorized copyright verification test notice.',
      goodFaithAttested: true,
    },
  });
  assert.equal(dmcaRes.res.status, 201);

  const opsHealth = await apiFetch(jar1, '/api/ops/health');
  assert.equal(opsHealth.res.status, 200);
  assert.equal(opsHealth.json.status, 'healthy');

  const backupRes = await apiFetch(jar1, '/api/ops/backup-verify', { method: 'POST' });
  assert.equal(backupRes.res.status, 200);
  assert.equal(backupRes.json.integrityCheck, 'ok');

  // Account deletion clears cookie and invalidates session
  const delAcc = await apiFetch(jar1, '/api/auth/account', { method: 'DELETE' });
  assert.equal(delAcc.res.status, 200);
  const meAfterDelete = await apiFetch(jar1, '/api/auth/me');
  assert.equal(meAfterDelete.res.status, 401);
});
