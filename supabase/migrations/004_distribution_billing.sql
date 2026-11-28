-- LOOP Distribution, Publishing Automation, Analytics & Stripe Billing Schema Extension

ALTER TABLE social_accounts ADD COLUMN IF NOT EXISTS encrypted_access_token TEXT;
ALTER TABLE social_accounts ADD COLUMN IF NOT EXISTS encrypted_refresh_token TEXT;
ALTER TABLE social_accounts ADD COLUMN IF NOT EXISTS scopes TEXT NOT NULL DEFAULT '';
ALTER TABLE social_accounts ADD COLUMN IF NOT EXISTS last_error TEXT;
ALTER TABLE social_accounts ADD COLUMN IF NOT EXISTS account_name TEXT NOT NULL DEFAULT '';

ALTER TABLE scheduled_posts ALTER COLUMN social_account_id DROP NOT NULL;
ALTER TABLE scheduled_posts ADD COLUMN IF NOT EXISTS user_id UUID REFERENCES users(id) ON DELETE SET NULL;
ALTER TABLE scheduled_posts ADD COLUMN IF NOT EXISTS platform TEXT NOT NULL DEFAULT '';
ALTER TABLE scheduled_posts ADD COLUMN IF NOT EXISTS title TEXT NOT NULL DEFAULT '';
ALTER TABLE scheduled_posts ADD COLUMN IF NOT EXISTS description TEXT NOT NULL DEFAULT '';
ALTER TABLE scheduled_posts ADD COLUMN IF NOT EXISTS hashtags TEXT NOT NULL DEFAULT '';
ALTER TABLE scheduled_posts ADD COLUMN IF NOT EXISTS thumbnail_key TEXT;
ALTER TABLE scheduled_posts ADD COLUMN IF NOT EXISTS idempotency_key TEXT UNIQUE;
ALTER TABLE scheduled_posts ADD COLUMN IF NOT EXISTS attempts INTEGER NOT NULL DEFAULT 0;
ALTER TABLE scheduled_posts ADD COLUMN IF NOT EXISTS max_attempts INTEGER NOT NULL DEFAULT 3;
ALTER TABLE scheduled_posts ADD COLUMN IF NOT EXISTS last_error TEXT;
ALTER TABLE scheduled_posts ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW();

ALTER TABLE subscriptions ADD COLUMN IF NOT EXISTS cancel_at_period_end BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE subscriptions ADD COLUMN IF NOT EXISTS grace_period_ends_at TIMESTAMPTZ;

CREATE TABLE IF NOT EXISTS stripe_webhook_events (
  id TEXT PRIMARY KEY,
  event_type TEXT NOT NULL,
  processed_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS autopilot_runs (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  workspace_id UUID NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  user_id UUID REFERENCES users(id) ON DELETE SET NULL,
  status TEXT NOT NULL DEFAULT 'completed',
  summary TEXT NOT NULL DEFAULT '',
  clips_prepared INTEGER NOT NULL DEFAULT 0,
  posts_queued INTEGER NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
