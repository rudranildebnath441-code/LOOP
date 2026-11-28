-- LOOP Migration 007: Resumable Video Ingestion & AI Intelligence Schema Extensions

ALTER TABLE source_videos
  ADD COLUMN IF NOT EXISTS content_hash TEXT,
  ADD COLUMN IF NOT EXISTS ingestion_state TEXT NOT NULL DEFAULT 'completed',
  ADD COLUMN IF NOT EXISTS fps DOUBLE PRECISION,
  ADD COLUMN IF NOT EXISTS video_codec TEXT,
  ADD COLUMN IF NOT EXISTS audio_codec TEXT,
  ADD COLUMN IF NOT EXISTS storage_provider TEXT NOT NULL DEFAULT 'local';

CREATE INDEX IF NOT EXISTS idx_source_videos_hash ON source_videos(workspace_id, content_hash);

ALTER TABLE transcript_segments
  ADD COLUMN IF NOT EXISTS word_timings JSONB;

ALTER TABLE projects
  ADD COLUMN IF NOT EXISTS discovery_config JSONB NOT NULL DEFAULT '{}'::jsonb;

ALTER TABLE clip_candidates
  ADD COLUMN IF NOT EXISTS speaker_info TEXT,
  ADD COLUMN IF NOT EXISTS silence_ratio DOUBLE PRECISION,
  ADD COLUMN IF NOT EXISTS replay_potential INTEGER;

CREATE TABLE IF NOT EXISTS upload_sessions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id UUID NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  project_id UUID REFERENCES projects(id) ON DELETE SET NULL,
  title TEXT NOT NULL,
  file_name TEXT NOT NULL,
  mime_type TEXT NOT NULL,
  file_size_bytes BIGINT NOT NULL,
  chunk_size_bytes BIGINT NOT NULL,
  total_chunks INTEGER NOT NULL,
  uploaded_chunks JSONB NOT NULL DEFAULT '[]'::jsonb,
  bytes_uploaded BIGINT NOT NULL DEFAULT 0,
  content_hash TEXT,
  storage_key TEXT,
  storage_provider TEXT NOT NULL DEFAULT 'local',
  status TEXT NOT NULL DEFAULT 'created'
    CHECK (status IN ('created', 'uploading', 'uploaded', 'validating', 'queued', 'processing', 'completed', 'failed', 'cancelled', 'expired')),
  error_message TEXT,
  discovery_config JSONB NOT NULL DEFAULT '{}'::jsonb,
  source_video_id UUID REFERENCES source_videos(id) ON DELETE SET NULL,
  expires_at TIMESTAMPTZ NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_upload_sessions_workspace ON upload_sessions(workspace_id, status, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_upload_sessions_expires ON upload_sessions(expires_at);
