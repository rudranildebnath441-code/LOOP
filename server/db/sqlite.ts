import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { DATA_DIR } from '../config/env.ts';

const DB_PATH = path.resolve(DATA_DIR, 'loop.sqlite');

declare global {
  var _loopSqliteDb: DatabaseSync | undefined;
}

export function getDb(): DatabaseSync {
  if (!global._loopSqliteDb) {
    const db = new DatabaseSync(DB_PATH);
    db.exec('PRAGMA journal_mode = WAL;');
    db.exec('PRAGMA foreign_keys = ON;');
    initializeSchema(db);
    global._loopSqliteDb = db;
  }
  return global._loopSqliteDb;
}

function initializeSchema(db: DatabaseSync) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS users (
      id TEXT PRIMARY KEY,
      email TEXT NOT NULL UNIQUE,
      password_hash TEXT,
      full_name TEXT NOT NULL DEFAULT '',
      avatar_url TEXT,
      auth_provider TEXT NOT NULL DEFAULT 'email',
      email_verified INTEGER NOT NULL DEFAULT 0,
      last_sign_in_at TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS sessions (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      token_hash TEXT NOT NULL UNIQUE,
      expires_at TEXT NOT NULL,
      user_agent TEXT,
      ip_address TEXT,
      created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions(user_id);

    CREATE TABLE IF NOT EXISTS auth_tokens (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      token_type TEXT NOT NULL CHECK (token_type IN ('email_verify', 'password_reset')),
      token_hash TEXT NOT NULL UNIQUE,
      expires_at TEXT NOT NULL,
      consumed_at TEXT,
      created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_auth_tokens_user ON auth_tokens(user_id, token_type);

    CREATE TABLE IF NOT EXISTS workspaces (
      id TEXT PRIMARY KEY,
      owner_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      name TEXT NOT NULL,
      slug TEXT NOT NULL UNIQUE,
      plan_tier TEXT NOT NULL DEFAULT 'free',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_workspaces_owner ON workspaces(owner_id);

    CREATE TABLE IF NOT EXISTS workspace_members (
      id TEXT PRIMARY KEY,
      workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      role TEXT NOT NULL DEFAULT 'owner',
      joined_at TEXT NOT NULL,
      UNIQUE(workspace_id, user_id)
    );
    CREATE INDEX IF NOT EXISTS idx_workspace_members_user ON workspace_members(user_id);

    CREATE TABLE IF NOT EXISTS creator_profiles (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      workspace_id TEXT NOT NULL UNIQUE REFERENCES workspaces(id) ON DELETE CASCADE,
      display_name TEXT NOT NULL DEFAULT '',
      creator_type TEXT,
      onboarding_step INTEGER NOT NULL DEFAULT 1,
      onboarding_completed INTEGER NOT NULL DEFAULT 0,
      onboarding_completed_at TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS creator_dna (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      workspace_id TEXT NOT NULL UNIQUE REFERENCES workspaces(id) ON DELETE CASCADE,
      creator_type TEXT NOT NULL DEFAULT '',
      content_categories TEXT NOT NULL DEFAULT '[]',
      audience_description TEXT NOT NULL DEFAULT '',
      target_age_group TEXT NOT NULL DEFAULT '',
      content_language TEXT NOT NULL DEFAULT 'English',
      target_countries TEXT NOT NULL DEFAULT '[]',
      creative_style TEXT NOT NULL DEFAULT '',
      target_platforms TEXT NOT NULL DEFAULT '[]',
      brand_name TEXT NOT NULL DEFAULT '',
      preferred_colors TEXT NOT NULL DEFAULT '["#399FE2","#173C58"]',
      caption_style TEXT NOT NULL DEFAULT 'Clean Kinetic',
      typography TEXT NOT NULL DEFAULT 'Plus Jakarta Sans',
      logo_url TEXT,
      tone_of_voice TEXT NOT NULL DEFAULT '',
      words_to_avoid TEXT NOT NULL DEFAULT '[]',
      content_restrictions TEXT NOT NULL DEFAULT '',
      dna_version INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS projects (
      id TEXT PRIMARY KEY,
      workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      title TEXT NOT NULL,
      description TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL DEFAULT 'draft',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_projects_workspace ON projects(workspace_id, created_at DESC);

    CREATE TABLE IF NOT EXISTS source_videos (
      id TEXT PRIMARY KEY,
      project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      file_name TEXT NOT NULL,
      storage_key TEXT NOT NULL,
      mime_type TEXT NOT NULL,
      file_size_bytes INTEGER NOT NULL DEFAULT 0,
      duration_seconds REAL,
      width INTEGER,
      height INTEGER,
      source_url TEXT,
      status TEXT NOT NULL DEFAULT 'uploaded',
      created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_source_videos_project ON source_videos(project_id);

    CREATE TABLE IF NOT EXISTS transcripts (
      id TEXT PRIMARY KEY,
      source_video_id TEXT REFERENCES source_videos(id) ON DELETE CASCADE,
      project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
      language TEXT NOT NULL DEFAULT 'en',
      provider TEXT NOT NULL DEFAULT 'manual',
      full_text TEXT NOT NULL,
      word_count INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_transcripts_project ON transcripts(project_id);

    CREATE TABLE IF NOT EXISTS transcript_segments (
      id TEXT PRIMARY KEY,
      transcript_id TEXT NOT NULL REFERENCES transcripts(id) ON DELETE CASCADE,
      segment_index INTEGER NOT NULL,
      start_seconds REAL NOT NULL,
      end_seconds REAL NOT NULL,
      speaker TEXT NOT NULL DEFAULT 'Speaker 1',
      text TEXT NOT NULL,
      confidence REAL
    );
    CREATE INDEX IF NOT EXISTS idx_transcript_segments_transcript ON transcript_segments(transcript_id, segment_index);

    CREATE TABLE IF NOT EXISTS clip_candidates (
      id TEXT PRIMARY KEY,
      project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
      transcript_id TEXT REFERENCES transcripts(id) ON DELETE SET NULL,
      title TEXT NOT NULL,
      hook_line TEXT NOT NULL,
      rationale TEXT NOT NULL,
      suggested_description TEXT NOT NULL DEFAULT '',
      target_platforms TEXT NOT NULL DEFAULT '[]',
      start_seconds REAL NOT NULL,
      end_seconds REAL NOT NULL,
      relevance_score INTEGER NOT NULL,
      status TEXT NOT NULL DEFAULT 'suggested',
      created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_clip_candidates_project ON clip_candidates(project_id);

    CREATE TABLE IF NOT EXISTS clips (
      id TEXT PRIMARY KEY,
      project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      candidate_id TEXT REFERENCES clip_candidates(id) ON DELETE SET NULL,
      source_video_id TEXT REFERENCES source_videos(id) ON DELETE SET NULL,
      title TEXT NOT NULL,
      description TEXT NOT NULL DEFAULT '',
      start_seconds REAL NOT NULL,
      end_seconds REAL NOT NULL,
      aspect_ratio TEXT NOT NULL DEFAULT '9:16',
      caption_style TEXT NOT NULL DEFAULT 'Clean Kinetic',
      output_storage_key TEXT,
      status TEXT NOT NULL DEFAULT 'draft',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_clips_project ON clips(project_id);

    CREATE TABLE IF NOT EXISTS clip_edits (
      id TEXT PRIMARY KEY,
      clip_id TEXT NOT NULL REFERENCES clips(id) ON DELETE CASCADE,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      edit_type TEXT NOT NULL,
      payload TEXT NOT NULL DEFAULT '{}',
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS render_jobs (
      id TEXT PRIMARY KEY,
      workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      project_id TEXT REFERENCES projects(id) ON DELETE CASCADE,
      clip_id TEXT REFERENCES clips(id) ON DELETE CASCADE,
      job_type TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'queued',
      progress INTEGER NOT NULL DEFAULT 0,
      attempts INTEGER NOT NULL DEFAULT 0,
      max_attempts INTEGER NOT NULL DEFAULT 3,
      payload TEXT NOT NULL DEFAULT '{}',
      result TEXT,
      error_message TEXT,
      started_at TEXT,
      completed_at TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_render_jobs_workspace ON render_jobs(workspace_id, status, created_at DESC);

    CREATE TABLE IF NOT EXISTS social_accounts (
      id TEXT PRIMARY KEY,
      workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      platform TEXT NOT NULL,
      account_handle TEXT NOT NULL,
      external_account_id TEXT NOT NULL,
      connection_status TEXT NOT NULL DEFAULT 'disconnected',
      token_expires_at TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      UNIQUE(workspace_id, platform, external_account_id)
    );

    CREATE TABLE IF NOT EXISTS scheduled_posts (
      id TEXT PRIMARY KEY,
      workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
      clip_id TEXT NOT NULL REFERENCES clips(id) ON DELETE CASCADE,
      social_account_id TEXT REFERENCES social_accounts(id) ON DELETE SET NULL,
      caption TEXT NOT NULL DEFAULT '',
      scheduled_for TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'scheduled',
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS published_posts (
      id TEXT PRIMARY KEY,
      workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
      scheduled_post_id TEXT REFERENCES scheduled_posts(id) ON DELETE SET NULL,
      clip_id TEXT NOT NULL REFERENCES clips(id) ON DELETE CASCADE,
      social_account_id TEXT NOT NULL REFERENCES social_accounts(id) ON DELETE CASCADE,
      platform TEXT NOT NULL,
      external_post_id TEXT NOT NULL,
      permalink TEXT,
      published_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS analytics_events (
      id TEXT PRIMARY KEY,
      workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
      published_post_id TEXT REFERENCES published_posts(id) ON DELETE CASCADE,
      platform TEXT NOT NULL,
      metric_type TEXT NOT NULL,
      metric_value INTEGER NOT NULL DEFAULT 0,
      recorded_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS subscriptions (
      id TEXT PRIMARY KEY,
      workspace_id TEXT NOT NULL UNIQUE REFERENCES workspaces(id) ON DELETE CASCADE,
      stripe_customer_id TEXT,
      stripe_subscription_id TEXT,
      plan_tier TEXT NOT NULL DEFAULT 'free',
      status TEXT NOT NULL DEFAULT 'active',
      current_period_start TEXT,
      current_period_end TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS usage_records (
      id TEXT PRIMARY KEY,
      workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      metric_name TEXT NOT NULL,
      quantity REAL NOT NULL DEFAULT 0,
      period_month TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS notifications (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
      title TEXT NOT NULL,
      message TEXT NOT NULL,
      category TEXT NOT NULL DEFAULT 'system',
      read_at TEXT,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS audit_logs (
      id TEXT PRIMARY KEY,
      user_id TEXT REFERENCES users(id) ON DELETE SET NULL,
      workspace_id TEXT REFERENCES workspaces(id) ON DELETE SET NULL,
      action TEXT NOT NULL,
      resource_type TEXT NOT NULL,
      resource_id TEXT,
      metadata TEXT NOT NULL DEFAULT '{}',
      ip_address TEXT,
      created_at TEXT NOT NULL
    );
  `);

  db.exec(`
    CREATE TABLE IF NOT EXISTS stripe_webhook_events (
      id TEXT PRIMARY KEY,
      event_type TEXT NOT NULL,
      processed_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS autopilot_runs (
      id TEXT PRIMARY KEY,
      workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
      user_id TEXT REFERENCES users(id) ON DELETE SET NULL,
      status TEXT NOT NULL DEFAULT 'completed',
      summary TEXT NOT NULL DEFAULT '',
      clips_prepared INTEGER NOT NULL DEFAULT 0,
      posts_queued INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL
    );
  `);

  ensureColumn(db, 'source_videos', 'thumbnail_key', 'TEXT');
  ensureColumn(db, 'clip_candidates', 'transcript_excerpt', "TEXT NOT NULL DEFAULT ''");
  ensureColumn(db, 'clip_candidates', 'content_category', "TEXT NOT NULL DEFAULT 'General'");
  ensureColumn(db, 'clip_candidates', 'clarity_score', 'INTEGER NOT NULL DEFAULT 0');
  ensureColumn(db, 'clip_candidates', 'engagement_score', 'INTEGER NOT NULL DEFAULT 0');
  ensureColumn(db, 'clip_candidates', 'vitality_score', 'INTEGER NOT NULL DEFAULT 0');
  ensureColumn(db, 'clip_candidates', 'quality_breakdown', "TEXT NOT NULL DEFAULT '{}'");
  ensureColumn(db, 'clips', 'vitality_score', 'INTEGER NOT NULL DEFAULT 0');
  ensureColumn(db, 'clips', 'studio_config', "TEXT NOT NULL DEFAULT '{}'");
  ensureColumn(db, 'render_jobs', 'stage_label', 'TEXT');
  ensureColumn(db, 'workspaces', 'autopilot_enabled', 'INTEGER NOT NULL DEFAULT 0');
  ensureColumn(db, 'workspaces', 'autopilot_rules', "TEXT NOT NULL DEFAULT '{}'");

  ensureColumn(db, 'social_accounts', 'encrypted_access_token', 'TEXT');
  ensureColumn(db, 'social_accounts', 'encrypted_refresh_token', 'TEXT');
  ensureColumn(db, 'social_accounts', 'scopes', "TEXT NOT NULL DEFAULT ''");
  ensureColumn(db, 'social_accounts', 'last_error', 'TEXT');
  ensureColumn(db, 'social_accounts', 'account_name', "TEXT NOT NULL DEFAULT ''");

  ensureColumn(db, 'scheduled_posts', 'user_id', 'TEXT');
  ensureColumn(db, 'scheduled_posts', 'platform', "TEXT NOT NULL DEFAULT ''");
  ensureColumn(db, 'scheduled_posts', 'title', "TEXT NOT NULL DEFAULT ''");
  ensureColumn(db, 'scheduled_posts', 'description', "TEXT NOT NULL DEFAULT ''");
  ensureColumn(db, 'scheduled_posts', 'hashtags', "TEXT NOT NULL DEFAULT ''");
  ensureColumn(db, 'scheduled_posts', 'thumbnail_key', 'TEXT');
  ensureColumn(db, 'scheduled_posts', 'idempotency_key', 'TEXT');
  ensureColumn(db, 'scheduled_posts', 'attempts', 'INTEGER NOT NULL DEFAULT 0');
  ensureColumn(db, 'scheduled_posts', 'max_attempts', 'INTEGER NOT NULL DEFAULT 3');
  ensureColumn(db, 'scheduled_posts', 'last_error', 'TEXT');
  ensureColumn(db, 'scheduled_posts', 'updated_at', 'TEXT');
  db.exec('CREATE UNIQUE INDEX IF NOT EXISTS idx_scheduled_posts_idempotency ON scheduled_posts(idempotency_key);');

  ensureColumn(db, 'subscriptions', 'cancel_at_period_end', 'INTEGER NOT NULL DEFAULT 0');
  ensureColumn(db, 'subscriptions', 'grace_period_ends_at', 'TEXT');

  // Phase 2 & 3 ingestion + AI intelligence columns
  ensureColumn(db, 'source_videos', 'content_hash', 'TEXT');
  ensureColumn(db, 'source_videos', 'ingestion_state', "TEXT NOT NULL DEFAULT 'completed'");
  ensureColumn(db, 'source_videos', 'fps', 'REAL');
  ensureColumn(db, 'source_videos', 'video_codec', 'TEXT');
  ensureColumn(db, 'source_videos', 'audio_codec', 'TEXT');
  ensureColumn(db, 'source_videos', 'storage_provider', "TEXT NOT NULL DEFAULT 'local'");

  ensureColumn(db, 'transcript_segments', 'word_timings', 'TEXT');
  ensureColumn(db, 'projects', 'discovery_config', "TEXT NOT NULL DEFAULT '{}'");
  ensureColumn(db, 'clip_candidates', 'speaker_info', 'TEXT');
  ensureColumn(db, 'clip_candidates', 'silence_ratio', 'REAL');
  ensureColumn(db, 'clip_candidates', 'replay_potential', 'INTEGER');

  // Pillar 1: Vitality Score v2.0 & Creator Feedback
  ensureColumn(db, 'clip_candidates', 'scoring_version', "TEXT NOT NULL DEFAULT 'vitality-v2.0'");
  ensureColumn(db, 'clip_candidates', 'analysis_modality', "TEXT NOT NULL DEFAULT 'transcript_only'");
  ensureColumn(db, 'clip_candidates', 'confidence_level', "TEXT NOT NULL DEFAULT 'medium'");
  ensureColumn(db, 'clip_candidates', 'vitality_explanation', "TEXT NOT NULL DEFAULT '{}'");
  ensureColumn(db, 'clip_candidates', 'creator_feedback', 'TEXT');
  ensureColumn(db, 'clip_candidates', 'creator_feedback_note', 'TEXT');
  ensureColumn(db, 'clip_candidates', 'creator_feedback_at', 'TEXT');

  // Pillar 3: Durable Queue priority, idempotency, backoff, telemetry & DLQ
  ensureColumn(db, 'render_jobs', 'priority', 'INTEGER NOT NULL DEFAULT 5');
  ensureColumn(db, 'render_jobs', 'idempotency_key', 'TEXT');
  ensureColumn(db, 'render_jobs', 'next_run_at', 'TEXT');
  ensureColumn(db, 'render_jobs', 'queued_at', 'TEXT');
  ensureColumn(db, 'render_jobs', 'wait_ms', 'INTEGER');
  ensureColumn(db, 'render_jobs', 'processing_ms', 'INTEGER');
  ensureColumn(db, 'render_jobs', 'worker_id', 'TEXT');
  db.exec(
    `CREATE UNIQUE INDEX IF NOT EXISTS idx_render_jobs_idempotency
     ON render_jobs(idempotency_key)
     WHERE idempotency_key IS NOT NULL AND status IN ('queued','processing','retrying','completed');`
  );
  db.exec(
    `CREATE INDEX IF NOT EXISTS idx_render_jobs_queue_order
     ON render_jobs(status, priority DESC, created_at ASC);`
  );

  // Pillar 5: Adaptive Creator DNA
  ensureColumn(db, 'creator_dna', 'learned_preferences', "TEXT NOT NULL DEFAULT '{}'");
  ensureColumn(db, 'creator_dna', 'learned_at', 'TEXT');

  // Pillar 6: Usage ledger auditability
  ensureColumn(db, 'usage_records', 'reference_id', 'TEXT');
  ensureColumn(db, 'usage_records', 'description', 'TEXT');

  db.exec(`
    CREATE TABLE IF NOT EXISTS upload_sessions (
      id TEXT PRIMARY KEY,
      workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      project_id TEXT REFERENCES projects(id) ON DELETE SET NULL,
      title TEXT NOT NULL,
      file_name TEXT NOT NULL,
      mime_type TEXT NOT NULL,
      file_size_bytes INTEGER NOT NULL,
      chunk_size_bytes INTEGER NOT NULL,
      total_chunks INTEGER NOT NULL,
      uploaded_chunks TEXT NOT NULL DEFAULT '[]',
      bytes_uploaded INTEGER NOT NULL DEFAULT 0,
      content_hash TEXT,
      storage_key TEXT,
      storage_provider TEXT NOT NULL DEFAULT 'local',
      status TEXT NOT NULL DEFAULT 'created',
      error_message TEXT,
      discovery_config TEXT NOT NULL DEFAULT '{}',
      source_video_id TEXT,
      expires_at TEXT NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_upload_sessions_workspace ON upload_sessions(workspace_id, status, created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_upload_sessions_expires ON upload_sessions(expires_at);
    CREATE INDEX IF NOT EXISTS idx_source_videos_hash ON source_videos(workspace_id, content_hash);

    CREATE TABLE IF NOT EXISTS dead_letter_jobs (
      id TEXT PRIMARY KEY,
      original_job_id TEXT NOT NULL,
      workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
      user_id TEXT,
      project_id TEXT REFERENCES projects(id) ON DELETE SET NULL,
      clip_id TEXT REFERENCES clips(id) ON DELETE SET NULL,
      job_type TEXT NOT NULL,
      attempts INTEGER NOT NULL DEFAULT 0,
      error_message TEXT NOT NULL,
      payload TEXT NOT NULL DEFAULT '{}',
      failed_at TEXT NOT NULL,
      requeued_at TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_dlq_workspace ON dead_letter_jobs(workspace_id, failed_at DESC);

    CREATE TABLE IF NOT EXISTS realtime_events (
      seq INTEGER PRIMARY KEY AUTOINCREMENT,
      event_id TEXT NOT NULL,
      workspace_id TEXT NOT NULL,
      event_type TEXT NOT NULL,
      payload TEXT NOT NULL DEFAULT '{}',
      created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_realtime_events_ws_seq ON realtime_events(workspace_id, seq);

    CREATE TABLE IF NOT EXISTS oauth_sessions (
      id TEXT PRIMARY KEY,
      state_token TEXT NOT NULL UNIQUE,
      workspace_id TEXT NOT NULL,
      user_id TEXT NOT NULL,
      platform TEXT NOT NULL,
      code_verifier TEXT,
      expires_at TEXT NOT NULL,
      created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_oauth_sessions_expires ON oauth_sessions(expires_at);

    CREATE TABLE IF NOT EXISTS analytics_sync_status (
      id TEXT PRIMARY KEY,
      workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
      platform TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'unavailable',
      error_message TEXT,
      last_synced_at TEXT,
      updated_at TEXT NOT NULL,
      UNIQUE(workspace_id, platform)
    );

    CREATE TABLE IF NOT EXISTS billing_invoices (
      id TEXT PRIMARY KEY,
      workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
      stripe_invoice_id TEXT NOT NULL UNIQUE,
      status TEXT NOT NULL,
      amount_paid_cents INTEGER NOT NULL DEFAULT 0,
      amount_due_cents INTEGER NOT NULL DEFAULT 0,
      currency TEXT NOT NULL DEFAULT 'usd',
      invoice_pdf_url TEXT,
      hosted_invoice_url TEXT,
      period_start TEXT,
      period_end TEXT,
      created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_billing_invoices_ws ON billing_invoices(workspace_id, created_at DESC);
  `);

  ensureColumn(db, 'dead_letter_jobs', 'user_id', 'TEXT');

  // Ensure scheduled_posts.social_account_id is nullable so drafts work before OAuth connection
  const spCols = db.prepare('PRAGMA table_info(scheduled_posts)').all() as Array<{ name: string; notnull: number }>;
  const acctCol = spCols.find((c) => c.name === 'social_account_id');
  if (acctCol && acctCol.notnull === 1) {
    db.exec('PRAGMA foreign_keys = OFF;');
    db.exec('BEGIN;');
    try {
      db.exec(`
        CREATE TABLE scheduled_posts_v2 (
          id TEXT PRIMARY KEY,
          workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
          clip_id TEXT NOT NULL REFERENCES clips(id) ON DELETE CASCADE,
          social_account_id TEXT REFERENCES social_accounts(id) ON DELETE SET NULL,
          caption TEXT NOT NULL DEFAULT '',
          scheduled_for TEXT NOT NULL,
          status TEXT NOT NULL DEFAULT 'scheduled',
          created_at TEXT NOT NULL,
          user_id TEXT,
          platform TEXT NOT NULL DEFAULT '',
          title TEXT NOT NULL DEFAULT '',
          description TEXT NOT NULL DEFAULT '',
          hashtags TEXT NOT NULL DEFAULT '',
          thumbnail_key TEXT,
          idempotency_key TEXT,
          attempts INTEGER NOT NULL DEFAULT 0,
          max_attempts INTEGER NOT NULL DEFAULT 3,
          last_error TEXT,
          updated_at TEXT
        );
        INSERT INTO scheduled_posts_v2 SELECT id, workspace_id, clip_id, social_account_id, caption, scheduled_for, status, created_at, user_id, platform, title, description, hashtags, thumbnail_key, idempotency_key, attempts, max_attempts, last_error, updated_at FROM scheduled_posts;
        DROP TABLE scheduled_posts;
        ALTER TABLE scheduled_posts_v2 RENAME TO scheduled_posts;
        CREATE UNIQUE INDEX IF NOT EXISTS idx_scheduled_posts_idempotency ON scheduled_posts(idempotency_key);
      `);
      db.exec('COMMIT;');
    } catch (err) {
      db.exec('ROLLBACK;');
      throw err;
    } finally {
      db.exec('PRAGMA foreign_keys = ON;');
    }
  }

  // Migrate existing creator_profiles / creator_dna from UNIQUE(user_id) to UNIQUE(workspace_id)
  const cpSqlRow = db
    .prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'creator_profiles'")
    .get() as { sql?: string } | undefined;
  if (cpSqlRow?.sql && /user_id\s+TEXT\s+NOT\s+NULL\s+UNIQUE/i.test(cpSqlRow.sql)) {
    db.exec('PRAGMA foreign_keys = OFF;');
    db.exec('BEGIN;');
    try {
      db.exec(`
        CREATE TABLE creator_profiles_v2 (
          id TEXT PRIMARY KEY,
          user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
          workspace_id TEXT NOT NULL UNIQUE REFERENCES workspaces(id) ON DELETE CASCADE,
          display_name TEXT NOT NULL DEFAULT '',
          creator_type TEXT,
          onboarding_step INTEGER NOT NULL DEFAULT 1,
          onboarding_completed INTEGER NOT NULL DEFAULT 0,
          onboarding_completed_at TEXT,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL
        );
        INSERT INTO creator_profiles_v2 SELECT id, user_id, workspace_id, display_name, creator_type, onboarding_step, onboarding_completed, onboarding_completed_at, created_at, updated_at FROM creator_profiles;
        DROP TABLE creator_profiles;
        ALTER TABLE creator_profiles_v2 RENAME TO creator_profiles;
      `);
      db.exec('COMMIT;');
    } catch (err) {
      db.exec('ROLLBACK;');
      throw err;
    } finally {
      db.exec('PRAGMA foreign_keys = ON;');
    }
  }

  const dnaSqlRow = db
    .prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'creator_dna'")
    .get() as { sql?: string } | undefined;
  if (dnaSqlRow?.sql && /user_id\s+TEXT\s+NOT\s+NULL\s+UNIQUE/i.test(dnaSqlRow.sql)) {
    db.exec('PRAGMA foreign_keys = OFF;');
    db.exec('BEGIN;');
    try {
      db.exec(`
        CREATE TABLE creator_dna_v2 (
          id TEXT PRIMARY KEY,
          user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
          workspace_id TEXT NOT NULL UNIQUE REFERENCES workspaces(id) ON DELETE CASCADE,
          creator_type TEXT NOT NULL DEFAULT '',
          content_categories TEXT NOT NULL DEFAULT '[]',
          audience_description TEXT NOT NULL DEFAULT '',
          target_age_group TEXT NOT NULL DEFAULT '',
          content_language TEXT NOT NULL DEFAULT 'English',
          target_countries TEXT NOT NULL DEFAULT '[]',
          creative_style TEXT NOT NULL DEFAULT '',
          target_platforms TEXT NOT NULL DEFAULT '[]',
          brand_name TEXT NOT NULL DEFAULT '',
          preferred_colors TEXT NOT NULL DEFAULT '["#399FE2","#173C58"]',
          caption_style TEXT NOT NULL DEFAULT 'Clean Kinetic',
          typography TEXT NOT NULL DEFAULT 'Plus Jakarta Sans',
          logo_url TEXT,
          tone_of_voice TEXT NOT NULL DEFAULT '',
          words_to_avoid TEXT NOT NULL DEFAULT '[]',
          content_restrictions TEXT NOT NULL DEFAULT '',
          dna_version INTEGER NOT NULL DEFAULT 1,
          learned_preferences TEXT NOT NULL DEFAULT '{}',
          learned_at TEXT,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL
        );
        INSERT INTO creator_dna_v2 SELECT id, user_id, workspace_id, creator_type, content_categories, audience_description, target_age_group, content_language, target_countries, creative_style, target_platforms, brand_name, preferred_colors, caption_style, typography, logo_url, tone_of_voice, words_to_avoid, content_restrictions, dna_version, '{}', NULL, created_at, updated_at FROM creator_dna;
        DROP TABLE creator_dna;
        ALTER TABLE creator_dna_v2 RENAME TO creator_dna;
      `);
      db.exec('COMMIT;');
    } catch (err) {
      db.exec('ROLLBACK;');
      throw err;
    } finally {
      db.exec('PRAGMA foreign_keys = ON;');
    }
  }

  // Production hardening & AI feature columns (run after table migrations)
  ensureColumn(db, 'creator_dna', 'preferred_duration', "TEXT NOT NULL DEFAULT '30-45s'");
  ensureColumn(db, 'creator_dna', 'publishing_frequency', "TEXT NOT NULL DEFAULT '3-5x/week'");
  ensureColumn(db, 'source_videos', 'rights_confirmed', 'INTEGER NOT NULL DEFAULT 0');
  ensureColumn(db, 'upload_sessions', 'rights_confirmed', 'INTEGER NOT NULL DEFAULT 0');
  ensureColumn(db, 'workspaces', 'data_retention_days', 'INTEGER NOT NULL DEFAULT 365');

  db.exec(`
    CREATE TABLE IF NOT EXISTS clip_variations (
      id TEXT PRIMARY KEY,
      clip_id TEXT NOT NULL REFERENCES clips(id) ON DELETE CASCADE,
      workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
      project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      version_label TEXT NOT NULL,
      hook_line TEXT NOT NULL DEFAULT '',
      title TEXT NOT NULL,
      description TEXT NOT NULL DEFAULT '',
      caption_style TEXT NOT NULL DEFAULT 'Clean Kinetic',
      editing_intensity TEXT NOT NULL DEFAULT 'balanced',
      target_platform TEXT NOT NULL DEFAULT 'YouTube Shorts',
      aspect_ratio TEXT NOT NULL DEFAULT '9:16',
      framing_mode TEXT NOT NULL DEFAULT 'smart_crop',
      highlight_color TEXT NOT NULL DEFAULT '#399FE2',
      studio_config TEXT NOT NULL DEFAULT '{}',
      rationale TEXT NOT NULL DEFAULT '',
      is_selected INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_clip_variations_clip_ws ON clip_variations(clip_id, workspace_id);

    CREATE TABLE IF NOT EXISTS coach_recommendations (
      id TEXT PRIMARY KEY,
      workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
      user_id TEXT REFERENCES users(id) ON DELETE SET NULL,
      question_key TEXT NOT NULL,
      category TEXT NOT NULL,
      title TEXT NOT NULL,
      observed_evidence TEXT NOT NULL,
      ai_hypothesis TEXT NOT NULL,
      data_basis TEXT NOT NULL DEFAULT 'workspace_telemetry',
      recommended_action TEXT NOT NULL,
      suggested_project_title TEXT NOT NULL DEFAULT '',
      suggested_discovery_config TEXT NOT NULL DEFAULT '{}',
      status TEXT NOT NULL DEFAULT 'active',
      created_project_id TEXT REFERENCES projects(id) ON DELETE SET NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_coach_recs_ws_status ON coach_recommendations(workspace_id, status, created_at DESC);

    CREATE TABLE IF NOT EXISTS ai_usage_logs (
      id TEXT PRIMARY KEY,
      workspace_id TEXT REFERENCES workspaces(id) ON DELETE CASCADE,
      user_id TEXT REFERENCES users(id) ON DELETE SET NULL,
      operation TEXT NOT NULL,
      provider TEXT NOT NULL DEFAULT 'gemini',
      model TEXT NOT NULL DEFAULT 'fallback',
      input_tokens INTEGER NOT NULL DEFAULT 0,
      output_tokens INTEGER NOT NULL DEFAULT 0,
      estimated_cost_usd REAL NOT NULL DEFAULT 0,
      duration_ms INTEGER NOT NULL DEFAULT 0,
      status TEXT NOT NULL DEFAULT 'completed',
      error_category TEXT,
      created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_ai_usage_ws_created ON ai_usage_logs(workspace_id, created_at DESC);

    CREATE TABLE IF NOT EXISTS copyright_complaints (
      id TEXT PRIMARY KEY,
      reporter_name TEXT NOT NULL,
      reporter_email TEXT NOT NULL,
      target_url_or_id TEXT NOT NULL,
      work_description TEXT NOT NULL,
      good_faith_attested INTEGER NOT NULL DEFAULT 0,
      status TEXT NOT NULL DEFAULT 'received',
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS system_alerts (
      id TEXT PRIMARY KEY,
      workspace_id TEXT REFERENCES workspaces(id) ON DELETE CASCADE,
      severity TEXT NOT NULL DEFAULT 'warning',
      category TEXT NOT NULL,
      title TEXT NOT NULL,
      message TEXT NOT NULL,
      resolved_at TEXT,
      created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_system_alerts_created ON system_alerts(created_at DESC);
  `);

  // High-traffic performance indexes
  db.exec(`
    CREATE INDEX IF NOT EXISTS idx_sessions_expires ON sessions(expires_at);
    CREATE INDEX IF NOT EXISTS idx_creator_profiles_workspace ON creator_profiles(workspace_id);
    CREATE INDEX IF NOT EXISTS idx_creator_dna_workspace ON creator_dna(workspace_id);
    CREATE INDEX IF NOT EXISTS idx_clips_workspace_status ON clips(workspace_id, status);
    CREATE INDEX IF NOT EXISTS idx_clip_candidates_project_status ON clip_candidates(project_id, status);
    CREATE INDEX IF NOT EXISTS idx_scheduled_posts_due ON scheduled_posts(workspace_id, status, scheduled_for);
    CREATE INDEX IF NOT EXISTS idx_published_posts_workspace ON published_posts(workspace_id, published_at DESC);
    CREATE INDEX IF NOT EXISTS idx_usage_records_lookup ON usage_records(workspace_id, period_month, metric_name);
    CREATE INDEX IF NOT EXISTS idx_notifications_user_created ON notifications(user_id, created_at DESC);
  `);
}

function ensureColumn(db: DatabaseSync, table: string, column: string, definition: string) {
  const cols = db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>;
  if (!cols.some((c) => c.name === column)) {
    db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition};`);
  }
}

