import type { NextFunction, Request, Response } from 'express';

interface Bucket {
  count: number;
  resetAt: number;
}

const buckets = new Map<string, Bucket>();

const sweepTimer = setInterval(() => {
  const now = Date.now();
  for (const [key, bucket] of buckets.entries()) {
    if (now >= bucket.resetAt) {
      buckets.delete(key);
    }
  }
}, 60_000);
sweepTimer.unref();

export function createRateLimiter(options: {
  windowMs: number;
  maxRequests: number;
  keyPrefix: string;
}) {
  return (req: Request, res: Response, next: NextFunction) => {
    const ip = req.ip || req.socket.remoteAddress || 'unknown';
    const key = `${options.keyPrefix}:${ip}`;
    const now = Date.now();
    const current = buckets.get(key);

    if (!current || now >= current.resetAt) {
      if (buckets.size > 10_000) {
        for (const [k, b] of buckets.entries()) {
          if (now >= b.resetAt) buckets.delete(k);
        }
      }
      buckets.set(key, { count: 1, resetAt: now + options.windowMs });
      return next();
    }

    if (current.count >= options.maxRequests) {
      const retryAfterSeconds = Math.ceil((current.resetAt - now) / 1000);
      res.setHeader('Retry-After', String(retryAfterSeconds));
      return res.status(429).json({
        error: 'Too many requests. Please wait a moment and try again.',
        retryAfterSeconds,
      });
    }

    current.count += 1;
    return next();
  };
}

interface LoginAttemptBucket {
  failures: number;
  resetAt: number;
  lockedUntil: number;
}

const loginFailureBuckets = new Map<string, LoginAttemptBucket>();
const LOGIN_WINDOW_MS = 15 * 60 * 1000;
const LOGIN_MAX_FAILURES = 5;

const loginSweepTimer = setInterval(() => {
  const now = Date.now();
  for (const [key, b] of loginFailureBuckets.entries()) {
    if (now >= b.resetAt && now >= b.lockedUntil) {
      loginFailureBuckets.delete(key);
    }
  }
}, 60_000);
loginSweepTimer.unref();

function buildLoginKeys(email: string, ip: string): string[] {
  const cleanEmail = email.trim().toLowerCase();
  const cleanIp = (ip || 'unknown').trim();
  return [`acct:${cleanEmail}`, `ip:${cleanIp}:${cleanEmail}`];
}

export function checkLoginThrottle(email: string, ip: string): {
  allowed: boolean;
  retryAfterSeconds: number;
} {
  const now = Date.now();
  for (const key of buildLoginKeys(email, ip)) {
    const bucket = loginFailureBuckets.get(key);
    if (bucket && bucket.lockedUntil > now) {
      return {
        allowed: false,
        retryAfterSeconds: Math.max(1, Math.ceil((bucket.lockedUntil - now) / 1000)),
      };
    }
  }
  return { allowed: true, retryAfterSeconds: 0 };
}

export function recordFailedLoginAttempt(email: string, ip: string): {
  locked: boolean;
  retryAfterSeconds: number;
} {
  const now = Date.now();
  let locked = false;
  let retryAfterSeconds = 0;

  for (const key of buildLoginKeys(email, ip)) {
    const existing = loginFailureBuckets.get(key);
    if (!existing || now >= existing.resetAt) {
      loginFailureBuckets.set(key, {
        failures: 1,
        resetAt: now + LOGIN_WINDOW_MS,
        lockedUntil: 0,
      });
    } else {
      existing.failures += 1;
      if (existing.failures >= LOGIN_MAX_FAILURES) {
        existing.lockedUntil = now + LOGIN_WINDOW_MS;
        locked = true;
        retryAfterSeconds = Math.max(retryAfterSeconds, Math.ceil(LOGIN_WINDOW_MS / 1000));
      }
    }
  }

  return { locked, retryAfterSeconds };
}

export function clearFailedLoginAttempts(email: string, ip: string) {
  for (const key of buildLoginKeys(email, ip)) {
    loginFailureBuckets.delete(key);
  }
}

