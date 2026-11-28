-- Migration 003: Enhanced AI Content Intelligence scoring, source thumbnails, studio configs, and workspace autopilot state

alter table public.source_videos add column if not exists thumbnail_key text;

alter table public.clip_candidates
  add column if not exists transcript_excerpt text not null default '',
  add column if not exists content_category text not null default 'General',
  add column if not exists clarity_score integer not null default 0,
  add column if not exists engagement_score integer not null default 0,
  add column if not exists quality_breakdown jsonb not null default '{}'::jsonb;

alter table public.clips
  add column if not exists studio_config jsonb not null default '{}'::jsonb;

alter table public.render_jobs
  add column if not exists stage_label text;

alter table public.workspaces
  add column if not exists autopilot_enabled boolean not null default false,
  add column if not exists autopilot_rules jsonb not null default '{}'::jsonb;
