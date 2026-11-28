-- LOOP SaaS — Complete PostgreSQL / Supabase Schema Migration (21 Core Tables)
-- Run in Supabase SQL Editor or via Supabase CLI (`supabase db push`)

create extension if not exists "pgcrypto";

-- 1. users
create table if not exists public.users (
  id uuid primary key default gen_random_uuid(),
  email text not null unique,
  password_hash text,
  full_name text not null default '',
  avatar_url text,
  auth_provider text not null default 'email' check (auth_provider in ('email', 'google')),
  email_verified boolean not null default false,
  last_sign_in_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- 2. workspaces
create table if not exists public.workspaces (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null references public.users(id) on delete cascade,
  name text not null,
  slug text not null unique,
  plan_tier text not null default 'free' check (plan_tier in ('free', 'pro', 'agency')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists idx_workspaces_owner on public.workspaces(owner_id);

-- 3. workspace_members
create table if not exists public.workspace_members (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  user_id uuid not null references public.users(id) on delete cascade,
  role text not null default 'owner' check (role in ('owner', 'admin', 'editor', 'viewer')),
  joined_at timestamptz not null default now(),
  unique(workspace_id, user_id)
);
create index if not exists idx_workspace_members_user on public.workspace_members(user_id);

-- 4. creator_profiles
create table if not exists public.creator_profiles (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null unique references public.users(id) on delete cascade,
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  display_name text not null default '',
  creator_type text,
  onboarding_step integer not null default 1 check (onboarding_step >= 1 and onboarding_step <= 8),
  onboarding_completed boolean not null default false,
  onboarding_completed_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists idx_creator_profiles_workspace on public.creator_profiles(workspace_id);

-- 5. creator_dna
create table if not exists public.creator_dna (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null unique references public.users(id) on delete cascade,
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  creator_type text not null default '',
  content_categories jsonb not null default '[]'::jsonb,
  audience_description text not null default '',
  target_age_group text not null default '',
  content_language text not null default 'English',
  target_countries jsonb not null default '[]'::jsonb,
  creative_style text not null default '',
  target_platforms jsonb not null default '[]'::jsonb,
  brand_name text not null default '',
  preferred_colors jsonb not null default '["#399FE2","#173C58"]'::jsonb,
  caption_style text not null default 'Clean Kinetic',
  typography text not null default 'Plus Jakarta Sans',
  logo_url text,
  tone_of_voice text not null default '',
  words_to_avoid jsonb not null default '[]'::jsonb,
  content_restrictions text not null default '',
  dna_version integer not null default 1,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists idx_creator_dna_workspace on public.creator_dna(workspace_id);

-- 6. projects
create table if not exists public.projects (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  user_id uuid not null references public.users(id) on delete cascade,
  title text not null,
  description text not null default '',
  status text not null default 'draft' check (status in ('draft', 'ingesting', 'analyzing', 'ready', 'failed')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists idx_projects_workspace on public.projects(workspace_id, created_at desc);

-- 7. source_videos
create table if not exists public.source_videos (
  id uuid primary key default gen_random_uuid(),
  project_id uuid not null references public.projects(id) on delete cascade,
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  user_id uuid not null references public.users(id) on delete cascade,
  file_name text not null,
  storage_key text not null,
  mime_type text not null,
  file_size_bytes bigint not null default 0,
  duration_seconds double precision,
  width integer,
  height integer,
  source_url text,
  status text not null default 'uploaded' check (status in ('uploaded', 'transcribing', 'ready', 'failed')),
  created_at timestamptz not null default now()
);
create index if not exists idx_source_videos_project on public.source_videos(project_id);

-- 8. transcripts
create table if not exists public.transcripts (
  id uuid primary key default gen_random_uuid(),
  source_video_id uuid not null references public.source_videos(id) on delete cascade,
  project_id uuid not null references public.projects(id) on delete cascade,
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  language text not null default 'en',
  provider text not null default 'gemini',
  full_text text not null,
  word_count integer not null default 0,
  created_at timestamptz not null default now()
);
create index if not exists idx_transcripts_project on public.transcripts(project_id);

-- 9. transcript_segments
create table if not exists public.transcript_segments (
  id uuid primary key default gen_random_uuid(),
  transcript_id uuid not null references public.transcripts(id) on delete cascade,
  segment_index integer not null,
  start_seconds double precision not null,
  end_seconds double precision not null,
  speaker text not null default 'Speaker 1',
  text text not null,
  confidence double precision
);
create index if not exists idx_transcript_segments_transcript on public.transcript_segments(transcript_id, segment_index);

-- 10. clip_candidates
create table if not exists public.clip_candidates (
  id uuid primary key default gen_random_uuid(),
  project_id uuid not null references public.projects(id) on delete cascade,
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  transcript_id uuid references public.transcripts(id) on delete set null,
  title text not null,
  hook_line text not null,
  rationale text not null,
  suggested_description text not null default '',
  target_platforms jsonb not null default '[]'::jsonb,
  start_seconds double precision not null,
  end_seconds double precision not null,
  relevance_score integer not null check (relevance_score >= 0 and relevance_score <= 100),
  status text not null default 'suggested' check (status in ('suggested', 'accepted', 'dismissed')),
  created_at timestamptz not null default now()
);
create index if not exists idx_clip_candidates_project on public.clip_candidates(project_id);

-- 11. clips
create table if not exists public.clips (
  id uuid primary key default gen_random_uuid(),
  project_id uuid not null references public.projects(id) on delete cascade,
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  user_id uuid not null references public.users(id) on delete cascade,
  candidate_id uuid references public.clip_candidates(id) on delete set null,
  source_video_id uuid references public.source_videos(id) on delete set null,
  title text not null,
  description text not null default '',
  start_seconds double precision not null,
  end_seconds double precision not null,
  aspect_ratio text not null default '9:16' check (aspect_ratio in ('9:16', '1:1', '16:9', '4:5')),
  caption_style text not null default 'Clean Kinetic',
  output_storage_key text,
  status text not null default 'draft' check (status in ('draft', 'rendering', 'rendered', 'failed')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists idx_clips_project on public.clips(project_id);

-- 12. clip_edits
create table if not exists public.clip_edits (
  id uuid primary key default gen_random_uuid(),
  clip_id uuid not null references public.clips(id) on delete cascade,
  user_id uuid not null references public.users(id) on delete cascade,
  edit_type text not null,
  payload jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);
create index if not exists idx_clip_edits_clip on public.clip_edits(clip_id, created_at desc);

-- 13. render_jobs
create table if not exists public.render_jobs (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  user_id uuid not null references public.users(id) on delete cascade,
  project_id uuid references public.projects(id) on delete cascade,
  clip_id uuid references public.clips(id) on delete cascade,
  job_type text not null check (job_type in ('transcription', 'ai_clip_analysis', 'video_render')),
  status text not null default 'queued' check (status in ('queued', 'processing', 'completed', 'failed', 'retrying')),
  progress integer not null default 0 check (progress >= 0 and progress <= 100),
  attempts integer not null default 0,
  max_attempts integer not null default 3,
  payload jsonb not null default '{}'::jsonb,
  result jsonb,
  error_message text,
  started_at timestamptz,
  completed_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists idx_render_jobs_workspace_status on public.render_jobs(workspace_id, status, created_at desc);

-- 14. social_accounts
create table if not exists public.social_accounts (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  user_id uuid not null references public.users(id) on delete cascade,
  platform text not null check (platform in ('youtube_shorts', 'instagram_reels', 'tiktok', 'linkedin', 'facebook_reels')),
  account_handle text not null,
  external_account_id text not null,
  connection_status text not null default 'disconnected' check (connection_status in ('connected', 'expired', 'disconnected')),
  token_expires_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique(workspace_id, platform, external_account_id)
);
create index if not exists idx_social_accounts_workspace on public.social_accounts(workspace_id);

-- 15. scheduled_posts
create table if not exists public.scheduled_posts (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  clip_id uuid not null references public.clips(id) on delete cascade,
  social_account_id uuid not null references public.social_accounts(id) on delete cascade,
  caption text not null default '',
  scheduled_for timestamptz not null,
  status text not null default 'scheduled' check (status in ('scheduled', 'publishing', 'published', 'failed', 'cancelled')),
  created_at timestamptz not null default now()
);
create index if not exists idx_scheduled_posts_workspace on public.scheduled_posts(workspace_id, scheduled_for);

-- 16. published_posts
create table if not exists public.published_posts (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  scheduled_post_id uuid references public.scheduled_posts(id) on delete set null,
  clip_id uuid not null references public.clips(id) on delete cascade,
  social_account_id uuid not null references public.social_accounts(id) on delete cascade,
  platform text not null,
  external_post_id text not null,
  permalink text,
  published_at timestamptz not null default now()
);
create index if not exists idx_published_posts_workspace on public.published_posts(workspace_id, published_at desc);

-- 17. analytics_events
create table if not exists public.analytics_events (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  published_post_id uuid references public.published_posts(id) on delete cascade,
  platform text not null,
  metric_type text not null check (metric_type in ('views', 'watch_time_seconds', 'likes', 'comments', 'shares', 'saves')),
  metric_value bigint not null default 0,
  recorded_at timestamptz not null default now()
);
create index if not exists idx_analytics_events_workspace on public.analytics_events(workspace_id, recorded_at desc);

-- 18. subscriptions
create table if not exists public.subscriptions (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null unique references public.workspaces(id) on delete cascade,
  stripe_customer_id text,
  stripe_subscription_id text,
  plan_tier text not null default 'free' check (plan_tier in ('free', 'pro', 'agency')),
  status text not null default 'active' check (status in ('active', 'trialing', 'past_due', 'canceled', 'incomplete')),
  current_period_start timestamptz,
  current_period_end timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- 19. usage_records
create table if not exists public.usage_records (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  user_id uuid not null references public.users(id) on delete cascade,
  metric_name text not null check (metric_name in ('source_minutes', 'ai_analyses', 'rendered_clips', 'storage_bytes')),
  quantity double precision not null default 0,
  period_month text not null,
  created_at timestamptz not null default now()
);
create index if not exists idx_usage_records_workspace_period on public.usage_records(workspace_id, period_month);

-- 20. notifications
create table if not exists public.notifications (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.users(id) on delete cascade,
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  title text not null,
  message text not null,
  category text not null default 'system' check (category in ('system', 'render', 'ai', 'distribution', 'billing')),
  read_at timestamptz,
  created_at timestamptz not null default now()
);
create index if not exists idx_notifications_user on public.notifications(user_id, created_at desc);

-- 21. audit_logs
create table if not exists public.audit_logs (
  id uuid primary key default gen_random_uuid(),
  user_id uuid references public.users(id) on delete set null,
  workspace_id uuid references public.workspaces(id) on delete set null,
  action text not null,
  resource_type text not null,
  resource_id text,
  metadata jsonb not null default '{}'::jsonb,
  ip_address text,
  created_at timestamptz not null default now()
);
create index if not exists idx_audit_logs_workspace on public.audit_logs(workspace_id, created_at desc);
create index if not exists idx_audit_logs_user on public.audit_logs(user_id, created_at desc);
