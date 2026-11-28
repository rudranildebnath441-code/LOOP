import crypto from 'node:crypto';
import type { Response } from 'express';
import { getDb } from '../db/sqlite.ts';

export type WorkspaceRealtimeEventType =
  | 'connected'
  | 'upload:progress'
  | 'export:progress'
  | 'job:updated'
  | 'project:updated'
  | 'transcript:ready'
  | 'candidates:ready'
  | 'shorts:queued'
  | 'clip:updated'
  | 'clip:rendered'
  | 'post:updated'
  | 'notification:created';

interface SubscriberEntry {
  res: Response;
  heartbeat: ReturnType<typeof setInterval>;
}

const workspaceSubscribers = new Map<string, Set<SubscriberEntry>>();
const eventObservers = new Set<(workspaceId: string, eventType: WorkspaceRealtimeEventType, payload: unknown) => void>();

export function subscribeWorkspaceEvents(
  workspaceId: string,
  res: Response,
  lastEventId?: string | number | null
): void {
  res.status(200);
  res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
  res.setHeader('Cache-Control', 'no-cache, no-transform');
  res.setHeader('Connection', 'keep-alive');
  res.setHeader('X-Accel-Buffering', 'no');
  res.flushHeaders?.();

  let room = workspaceSubscribers.get(workspaceId);
  if (!room) {
    room = new Set<SubscriberEntry>();
    workspaceSubscribers.set(workspaceId, room);
  }

  const sendRaw = (chunk: string) => {
    try {
      if (!res.writableEnded) {
        res.write(chunk);
      }
    } catch {
      // client disconnected
    }
  };

  sendRaw(
    `retry: 3000\nevent: connected\ndata: ${JSON.stringify({
      workspaceId,
      timestamp: new Date().toISOString(),
    })}\n\n`
  );

  // Replay missed persisted events when client reconnects with Last-Event-ID
  const parsedSeq = lastEventId !== undefined && lastEventId !== null ? Number(lastEventId) : NaN;
  if (Number.isInteger(parsedSeq) && parsedSeq >= 0) {
    try {
      const db = getDb();
      const missed = db
        .prepare(
          `SELECT seq, event_type, payload, created_at
           FROM realtime_events
           WHERE workspace_id = ? AND seq > ?
           ORDER BY seq ASC
           LIMIT 100`
        )
        .all(workspaceId, parsedSeq) as Array<{
        seq: number;
        event_type: string;
        payload: string;
        created_at: string;
      }>;

      for (const row of missed) {
        let parsedPayload: Record<string, unknown> = {};
        try {
          parsedPayload = JSON.parse(row.payload || '{}');
        } catch {
          parsedPayload = {};
        }
        sendRaw(
          `id: ${row.seq}\nevent: ${row.event_type}\ndata: ${JSON.stringify({
            workspaceId,
            seq: row.seq,
            replayed: true,
            timestamp: row.created_at,
            ...parsedPayload,
          })}\n\n`
        );
      }
    } catch {
      // ignore replay errors so live stream stays healthy
    }
  }

  const heartbeat = setInterval(() => {
    sendRaw(`: keepalive ${Date.now()}\n\n`);
  }, 20000);
  heartbeat.unref();

  const entry: SubscriberEntry = { res, heartbeat };
  room.add(entry);

  res.on('close', () => {
    clearInterval(heartbeat);
    const currentRoom = workspaceSubscribers.get(workspaceId);
    if (currentRoom) {
      currentRoom.delete(entry);
      if (currentRoom.size === 0) {
        workspaceSubscribers.delete(workspaceId);
      }
    }
  });
}

export function emitWorkspaceEvent(
  workspaceId: string | null | undefined,
  eventType: WorkspaceRealtimeEventType,
  payload: Record<string, unknown> = {}
): number | null {
  if (!workspaceId) return null;

  const timestamp = new Date().toISOString();
  let seq: number | null = null;

  try {
    const db = getDb();
    const res = db
      .prepare(
        `INSERT INTO realtime_events (event_id, workspace_id, event_type, payload, created_at)
         VALUES (?, ?, ?, ?, ?)`
      )
      .run(crypto.randomUUID(), workspaceId, eventType, JSON.stringify(payload), timestamp);
    seq = Number(res.lastInsertRowid);

    // Keep workspace event buffer bounded to latest 500 events
    if (seq % 50 === 0) {
      db.prepare(
        `DELETE FROM realtime_events
         WHERE workspace_id = ? AND seq NOT IN (
           SELECT seq FROM realtime_events WHERE workspace_id = ? ORDER BY seq DESC LIMIT 500
         )`
      ).run(workspaceId, workspaceId);
    }
  } catch {
    seq = null;
  }

  for (const observer of eventObservers) {
    try {
      observer(workspaceId, eventType, { seq, ...payload });
    } catch {
      // ignore observer errors
    }
  }

  const room = workspaceSubscribers.get(workspaceId);
  if (!room || room.size === 0) return seq;

  const idLine = seq !== null ? `id: ${seq}\n` : '';
  const frame = `${idLine}event: ${eventType}\ndata: ${JSON.stringify({
    workspaceId,
    seq,
    timestamp,
    ...payload,
  })}\n\n`;

  for (const entry of room) {
    try {
      if (!entry.res.writableEnded) {
        entry.res.write(frame);
      }
    } catch {
      clearInterval(entry.heartbeat);
      room.delete(entry);
    }
  }

  return seq;
}

export function registerRealtimeObserver(
  observer: (workspaceId: string, eventType: WorkspaceRealtimeEventType, payload: unknown) => void
): () => void {
  eventObservers.add(observer);
  return () => {
    eventObservers.delete(observer);
  };
}

export function getWorkspaceSubscriberCount(workspaceId: string): number {
  return workspaceSubscribers.get(workspaceId)?.size ?? 0;
}

export function getTotalRealtimeSubscriberCount(): number {
  let count = 0;
  for (const room of workspaceSubscribers.values()) {
    count += room.size;
  }
  return count;
}

export function closeAllRealtimeStreams(): void {
  for (const room of workspaceSubscribers.values()) {
    for (const entry of room) {
      clearInterval(entry.heartbeat);
      try {
        if (!entry.res.writableEnded && typeof entry.res.end === 'function') {
          entry.res.end();
        }
      } catch {
        // ignore close errors
      }
    }
  }
  workspaceSubscribers.clear();
}
