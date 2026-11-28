-- Migration 006: Align Supabase Postgres constraints with runtime states, add workspace-scoped Creator DNA uniqueness, and add missing indexes

ALTER TABLE public.creator_profiles DROP CONSTRAINT IF EXISTS creator_profiles_user_id_key;
ALTER TABLE public.creator_profiles ADD CONSTRAINT creator_profiles_workspace_id_key UNIQUE (workspace_id);

ALTER TABLE public.creator_dna DROP CONSTRAINT IF EXISTS creator_dna_user_id_key;
ALTER TABLE public.creator_dna ADD CONSTRAINT creator_dna_workspace_id_key UNIQUE (workspace_id);

ALTER TABLE public.workspaces DROP CONSTRAINT IF EXISTS workspaces_plan_tier_check;
ALTER TABLE public.workspaces ADD CONSTRAINT workspaces_plan_tier_check CHECK (plan_tier IN ('free', 'creator', 'pro', 'agency'));

ALTER TABLE public.subscriptions DROP CONSTRAINT IF EXISTS subscriptions_plan_tier_check;
ALTER TABLE public.subscriptions ADD CONSTRAINT subscriptions_plan_tier_check CHECK (plan_tier IN ('free', 'creator', 'pro', 'agency'));

ALTER TABLE public.projects DROP CONSTRAINT IF EXISTS projects_status_check;
ALTER TABLE public.projects ADD CONSTRAINT projects_status_check CHECK (status IN ('draft', 'ingesting', 'transcribing', 'analyzing', 'ready', 'failed'));

ALTER TABLE public.render_jobs DROP CONSTRAINT IF EXISTS render_jobs_job_type_check;
ALTER TABLE public.render_jobs ADD CONSTRAINT render_jobs_job_type_check CHECK (job_type IN ('transcription', 'ai_clip_analysis', 'video_render', 'social_publish'));

ALTER TABLE public.render_jobs DROP CONSTRAINT IF EXISTS render_jobs_status_check;
ALTER TABLE public.render_jobs ADD CONSTRAINT render_jobs_status_check CHECK (status IN ('queued', 'processing', 'completed', 'failed', 'retrying', 'cancelled'));

ALTER TABLE public.social_accounts DROP CONSTRAINT IF EXISTS social_accounts_platform_check;
ALTER TABLE public.social_accounts ADD CONSTRAINT social_accounts_platform_check CHECK (platform IN ('youtube', 'instagram', 'tiktok', 'linkedin', 'facebook', 'youtube_shorts', 'instagram_reels', 'facebook_reels'));

ALTER TABLE public.social_accounts DROP CONSTRAINT IF EXISTS social_accounts_connection_status_check;
ALTER TABLE public.social_accounts ADD CONSTRAINT social_accounts_connection_status_check CHECK (connection_status IN ('connected', 'expired', 'permission_denied', 'disconnected', 'pending_approval'));

ALTER TABLE public.scheduled_posts DROP CONSTRAINT IF EXISTS scheduled_posts_status_check;
ALTER TABLE public.scheduled_posts ADD CONSTRAINT scheduled_posts_status_check CHECK (status IN ('draft', 'scheduled', 'publishing', 'published', 'failed', 'cancelled', 'manual_export'));

ALTER TABLE public.usage_records DROP CONSTRAINT IF EXISTS usage_records_metric_name_check;
ALTER TABLE public.usage_records ADD CONSTRAINT usage_records_metric_name_check CHECK (metric_name IN ('source_minutes', 'ai_analyses', 'ai_candidates', 'rendered_clips', 'downloaded_exports', 'storage_bytes', 'priority_renders'));

ALTER TABLE public.analytics_events DROP CONSTRAINT IF EXISTS analytics_events_metric_type_check;
ALTER TABLE public.analytics_events ADD CONSTRAINT analytics_events_metric_type_check CHECK (metric_type IN ('views', 'watch_time_seconds', 'likes', 'comments', 'shares', 'saves', 'retention_pct'));

CREATE INDEX IF NOT EXISTS idx_clips_workspace_status ON public.clips(workspace_id, status);
CREATE INDEX IF NOT EXISTS idx_clip_candidates_project_status ON public.clip_candidates(project_id, status);
CREATE INDEX IF NOT EXISTS idx_scheduled_posts_due ON public.scheduled_posts(workspace_id, status, scheduled_for);
CREATE INDEX IF NOT EXISTS idx_usage_records_lookup ON public.usage_records(workspace_id, period_month, metric_name);
