import crypto from 'node:crypto';
import { getDb } from '../db/sqlite.ts';
import { createSignedMediaToken } from '../middleware/auth.ts';
import { recordAuditLog } from './auditService.ts';
import type {
  AuthSessionPayload,
  CreatorDnaRecord,
  CreatorProfileRecord,
  LearnedCreatorPreferences,
  UserRecord,
  WorkspaceRecord,
} from '../../src/types/loop.ts';

function parseJsonArray(raw: string | null | undefined, fallback: string[] = []): string[] {
  if (!raw) return fallback;
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter((item): item is string => typeof item === 'string') : fallback;
  } catch {
    return fallback;
  }
}

function parseLearnedPreferences(raw: string | null | undefined): LearnedCreatorPreferences | null {
  if (!raw || raw === '{}') return null;
  try {
    const parsed = JSON.parse(raw) as Partial<LearnedCreatorPreferences>;
    if (!parsed || typeof parsed !== 'object' || !parsed.learnedFromSignals) return null;
    return parsed as LearnedCreatorPreferences;
  } catch {
    return null;
  }
}

export function getCreatorSessionBundle(
  userId: string,
  preferredWorkspaceId?: string
): AuthSessionPayload | null {
  const db = getDb();

  const userRow = db
    .prepare(
      `SELECT id, email, full_name, avatar_url, auth_provider, email_verified, created_at
       FROM users WHERE id = ?`
    )
    .get(userId) as
    | {
        id: string;
        email: string;
        full_name: string;
        avatar_url: string | null;
        auth_provider: 'email' | 'google';
        email_verified: number;
        created_at: string;
      }
    | undefined;

  if (!userRow) return null;

  let workspaceRow = preferredWorkspaceId
    ? (db
        .prepare(
          `SELECT w.id, w.owner_id, w.name, w.slug, w.plan_tier, w.data_retention_days
           FROM workspaces w
           JOIN workspace_members wm ON wm.workspace_id = w.id
           WHERE wm.user_id = ? AND w.id = ?
           LIMIT 1`
        )
        .get(userId, preferredWorkspaceId) as
        | {
            id: string;
            owner_id: string;
            name: string;
            slug: string;
            plan_tier: 'free' | 'creator' | 'pro' | 'agency';
            data_retention_days?: number;
          }
        | undefined)
    : undefined;

  if (!workspaceRow) {
    workspaceRow = db
      .prepare(
        `SELECT w.id, w.owner_id, w.name, w.slug, w.plan_tier, w.data_retention_days
         FROM workspaces w
         JOIN workspace_members wm ON wm.workspace_id = w.id
         WHERE wm.user_id = ?
         ORDER BY wm.joined_at ASC
         LIMIT 1`
      )
      .get(userId) as
      | {
          id: string;
          owner_id: string;
          name: string;
          slug: string;
          plan_tier: 'free' | 'creator' | 'pro' | 'agency';
          data_retention_days?: number;
        }
      | undefined;
  }

  if (!workspaceRow) return null;

  let profileRow = db
    .prepare(
      `SELECT id, user_id, workspace_id, display_name, creator_type, onboarding_step, onboarding_completed, onboarding_completed_at
       FROM creator_profiles WHERE workspace_id = ?`
    )
    .get(workspaceRow.id) as
    | {
        id: string;
        user_id: string;
        workspace_id: string;
        display_name: string;
        creator_type: string | null;
        onboarding_step: number;
        onboarding_completed: number;
        onboarding_completed_at: string | null;
      }
    | undefined;

  let dnaRow = db
    .prepare(
      `SELECT id, user_id, workspace_id, creator_type, content_categories, audience_description, target_age_group,
              content_language, target_countries, creative_style, target_platforms, brand_name, preferred_colors,
              caption_style, typography, logo_url, tone_of_voice, words_to_avoid, content_restrictions, dna_version,
              preferred_duration, publishing_frequency, learned_preferences, learned_at, updated_at
       FROM creator_dna WHERE workspace_id = ?`
    )
    .get(workspaceRow.id) as Record<string, any> | undefined;

  if (!profileRow) {
    const fallbackProfile = db
      .prepare('SELECT * FROM creator_profiles WHERE user_id = ? ORDER BY created_at ASC LIMIT 1')
      .get(userId) as Record<string, any> | undefined;
    if (fallbackProfile) {
      const now = new Date().toISOString();
      const newProfileId = crypto.randomUUID();
      db.prepare(
        `INSERT INTO creator_profiles (id, user_id, workspace_id, display_name, creator_type, onboarding_step, onboarding_completed, onboarding_completed_at, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      ).run(
        newProfileId,
        userId,
        workspaceRow.id,
        fallbackProfile.display_name || userRow.full_name,
        fallbackProfile.creator_type || null,
        fallbackProfile.onboarding_step || 8,
        fallbackProfile.onboarding_completed || 1,
        fallbackProfile.onboarding_completed_at || now,
        now,
        now
      );
      profileRow = db
        .prepare(
          `SELECT id, user_id, workspace_id, display_name, creator_type, onboarding_step, onboarding_completed, onboarding_completed_at
           FROM creator_profiles WHERE id = ?`
        )
        .get(newProfileId) as typeof profileRow;
    }
  }

  if (!dnaRow) {
    const now = new Date().toISOString();
    const newDnaId = crypto.randomUUID();
    db.prepare(
      `INSERT INTO creator_dna (id, user_id, workspace_id, brand_name, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?)`
    ).run(newDnaId, userId, workspaceRow.id, workspaceRow.name, now, now);
    dnaRow = db
      .prepare(
        `SELECT id, user_id, workspace_id, creator_type, content_categories, audience_description, target_age_group,
                content_language, target_countries, creative_style, target_platforms, brand_name, preferred_colors,
                caption_style, typography, logo_url, tone_of_voice, words_to_avoid, content_restrictions, dna_version,
                preferred_duration, publishing_frequency, learned_preferences, learned_at, updated_at
         FROM creator_dna WHERE id = ?`
      )
      .get(newDnaId) as Record<string, any> | undefined;
  }

  if (!profileRow || !dnaRow) return null;

  const user: UserRecord = {
    id: userRow.id,
    email: userRow.email,
    fullName: userRow.full_name,
    avatarUrl: userRow.avatar_url,
    authProvider: userRow.auth_provider,
    emailVerified: Boolean(userRow.email_verified),
    createdAt: userRow.created_at,
  };

  const workspace: WorkspaceRecord = {
    id: workspaceRow.id,
    ownerId: workspaceRow.owner_id,
    name: workspaceRow.name,
    slug: workspaceRow.slug,
    planTier: workspaceRow.plan_tier,
    dataRetentionDays: Number(workspaceRow.data_retention_days || 365),
  };

  const profile: CreatorProfileRecord = {
    id: profileRow.id,
    userId: profileRow.user_id,
    workspaceId: profileRow.workspace_id,
    displayName: profileRow.display_name,
    creatorType: profileRow.creator_type,
    onboardingStep: profileRow.onboarding_step,
    onboardingCompleted: Boolean(profileRow.onboarding_completed),
    onboardingCompletedAt: profileRow.onboarding_completed_at,
  };

  let signedLogoUrl: string | null = null;
  if (dnaRow.logo_url) {
    const token = createSignedMediaToken('logo', dnaRow.logo_url, workspaceRow.id);
    signedLogoUrl = `/api/media/stream/${token}`;
  }

  const creatorDna: CreatorDnaRecord = {
    id: dnaRow.id,
    userId: dnaRow.user_id,
    workspaceId: dnaRow.workspace_id,
    creatorType: dnaRow.creator_type,
    contentCategories: parseJsonArray(dnaRow.content_categories),
    audienceDescription: dnaRow.audience_description,
    targetAgeGroup: dnaRow.target_age_group,
    contentLanguage: dnaRow.content_language,
    targetCountries: parseJsonArray(dnaRow.target_countries),
    creativeStyle: dnaRow.creative_style,
    targetPlatforms: parseJsonArray(dnaRow.target_platforms),
    brandName: dnaRow.brand_name,
    preferredColors: parseJsonArray(dnaRow.preferred_colors, ['#399FE2', '#173C58']),
    captionStyle: dnaRow.caption_style,
    typography: dnaRow.typography,
    logoUrl: signedLogoUrl,
    toneOfVoice: dnaRow.tone_of_voice,
    wordsToAvoid: parseJsonArray(dnaRow.words_to_avoid),
    contentRestrictions: dnaRow.content_restrictions,
    dnaVersion: dnaRow.dna_version,
    preferredDuration: dnaRow.preferred_duration || '30-45s',
    publishingFrequency: dnaRow.publishing_frequency || '3-5x/week',
    learnedPreferences: parseLearnedPreferences(dnaRow.learned_preferences),
    learnedAt: dnaRow.learned_at || null,
    updatedAt: dnaRow.updated_at,
  };

  const allWorkspaces = db
    .prepare(
      `SELECT w.id, w.owner_id, w.name, w.slug, w.plan_tier, w.data_retention_days
       FROM workspaces w
       JOIN workspace_members wm ON wm.workspace_id = w.id
       WHERE wm.user_id = ?
       ORDER BY wm.joined_at ASC`
    )
    .all(userId) as Array<{
    id: string;
    owner_id: string;
    name: string;
    slug: string;
    plan_tier: 'free' | 'creator' | 'pro' | 'agency';
    data_retention_days?: number;
  }>;

  const workspaces: WorkspaceRecord[] = allWorkspaces.map((w) => ({
    id: w.id,
    ownerId: w.owner_id,
    name: w.name,
    slug: w.slug,
    planTier: w.plan_tier,
    dataRetentionDays: Number(w.data_retention_days || 365),
  }));

  return { user, workspace, workspaces, profile, creatorDna };
}

export interface CreatorDnaPatch {
  creatorType?: string;
  contentCategories?: string[];
  audienceDescription?: string;
  targetAgeGroup?: string;
  contentLanguage?: string;
  targetCountries?: string[];
  creativeStyle?: string;
  targetPlatforms?: string[];
  brandName?: string;
  preferredColors?: string[];
  captionStyle?: string;
  typography?: string;
  logoStorageKey?: string | null;
  toneOfVoice?: string;
  wordsToAvoid?: string[];
  contentRestrictions?: string;
  preferredDuration?: string;
  publishingFrequency?: string;
  onboardingStep?: number;
  onboardingCompleted?: boolean;
}

export function updateCreatorDnaAndOnboarding(
  userId: string,
  workspaceId: string,
  patch: CreatorDnaPatch
): AuthSessionPayload {
  const db = getDb();
  const now = new Date().toISOString();

  const currentDna = db.prepare('SELECT * FROM creator_dna WHERE workspace_id = ?').get(workspaceId) as
    | Record<string, any>
    | undefined;
  const currentProfile = db.prepare('SELECT * FROM creator_profiles WHERE workspace_id = ?').get(workspaceId) as
    | Record<string, any>
    | undefined;

  if (!currentDna || !currentProfile) {
    throw new Error('Creator profile not found for this workspace.');
  }

  const nextCreatorType = patch.creatorType ?? currentDna.creator_type;
  const nextCategories =
    patch.contentCategories !== undefined
      ? JSON.stringify(patch.contentCategories)
      : currentDna.content_categories;
  const nextAudience = patch.audienceDescription ?? currentDna.audience_description;
  const nextAgeGroup = patch.targetAgeGroup ?? currentDna.target_age_group;
  const nextLanguage = patch.contentLanguage ?? currentDna.content_language;
  const nextCountries =
    patch.targetCountries !== undefined
      ? JSON.stringify(patch.targetCountries)
      : currentDna.target_countries;
  const nextStyle = patch.creativeStyle ?? currentDna.creative_style;
  const nextPlatforms =
    patch.targetPlatforms !== undefined
      ? JSON.stringify(patch.targetPlatforms)
      : currentDna.target_platforms;
  const nextBrandName = patch.brandName ?? currentDna.brand_name;
  const nextColors =
    patch.preferredColors !== undefined
      ? JSON.stringify(patch.preferredColors)
      : currentDna.preferred_colors;
  const nextCaptionStyle = patch.captionStyle ?? currentDna.caption_style;
  const nextTypography = patch.typography ?? currentDna.typography;
  const nextLogoUrl = patch.logoStorageKey !== undefined ? patch.logoStorageKey : currentDna.logo_url;
  const nextTone = patch.toneOfVoice ?? currentDna.tone_of_voice;
  const nextWordsToAvoid =
    patch.wordsToAvoid !== undefined
      ? JSON.stringify(patch.wordsToAvoid)
      : currentDna.words_to_avoid;
  const nextRestrictions = patch.contentRestrictions ?? currentDna.content_restrictions;
  const nextPreferredDuration = patch.preferredDuration ?? (currentDna.preferred_duration || '30-45s');
  const nextPublishingFrequency = patch.publishingFrequency ?? (currentDna.publishing_frequency || '3-5x/week');
  const nextDnaVersion = Number(currentDna.dna_version || 1) + 1;

  const nextStep =
    patch.onboardingStep !== undefined
      ? Math.max(1, Math.min(8, patch.onboardingStep))
      : currentProfile.onboarding_step;
  const nextCompleted =
    patch.onboardingCompleted !== undefined
      ? patch.onboardingCompleted
        ? 1
        : 0
      : currentProfile.onboarding_completed;
  const nextCompletedAt =
    patch.onboardingCompleted && !currentProfile.onboarding_completed_at
      ? now
      : currentProfile.onboarding_completed_at;

  db.exec('BEGIN');
  try {
    db.prepare(
      `UPDATE creator_dna
       SET creator_type = ?, content_categories = ?, audience_description = ?, target_age_group = ?,
           content_language = ?, target_countries = ?, creative_style = ?, target_platforms = ?,
           brand_name = ?, preferred_colors = ?, caption_style = ?, typography = ?, logo_url = ?,
           tone_of_voice = ?, words_to_avoid = ?, content_restrictions = ?, preferred_duration = ?,
           publishing_frequency = ?, dna_version = ?, updated_at = ?
       WHERE workspace_id = ?`
    ).run(
      nextCreatorType,
      nextCategories,
      nextAudience,
      nextAgeGroup,
      nextLanguage,
      nextCountries,
      nextStyle,
      nextPlatforms,
      nextBrandName,
      nextColors,
      nextCaptionStyle,
      nextTypography,
      nextLogoUrl,
      nextTone,
      nextWordsToAvoid,
      nextRestrictions,
      nextPreferredDuration,
      nextPublishingFrequency,
      nextDnaVersion,
      now,
      workspaceId
    );

    db.prepare(
      `UPDATE creator_profiles
       SET creator_type = ?, onboarding_step = ?, onboarding_completed = ?, onboarding_completed_at = ?, updated_at = ?
       WHERE workspace_id = ?`
    ).run(nextCreatorType || currentProfile.creator_type, nextStep, nextCompleted, nextCompletedAt, now, workspaceId);

    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }

  recordAuditLog({
    userId,
    workspaceId,
    action: patch.onboardingCompleted ? 'onboarding.completed' : 'creator_dna.updated',
    resourceType: 'creator_dna',
    resourceId: currentDna.id,
    metadata: { dnaVersion: nextDnaVersion, step: nextStep },
  });

  const bundle = getCreatorSessionBundle(userId, workspaceId);
  if (!bundle) throw new Error('Failed to refresh Creator DNA bundle.');
  return bundle;
}

export function learnAdaptiveCreatorDna(workspaceId: string, userId: string): AuthSessionPayload {
  const db = getDb();

  const candRows = db
    .prepare(
      `SELECT content_category, start_seconds, end_seconds, status, creator_feedback, hook_line
       FROM clip_candidates
       WHERE workspace_id = ?`
    )
    .all(workspaceId) as Array<{
    content_category: string;
    start_seconds: number;
    end_seconds: number;
    status: string;
    creator_feedback: string | null;
    hook_line: string;
  }>;

  const clipRows = db
    .prepare(
      `SELECT start_seconds, end_seconds, aspect_ratio, caption_style, studio_config
       FROM clips
       WHERE workspace_id = ?`
    )
    .all(workspaceId) as Array<{
    start_seconds: number;
    end_seconds: number;
    aspect_ratio: string;
    caption_style: string;
    studio_config: string;
  }>;

  const editsCountRow = db
    .prepare(
      `SELECT COUNT(*) AS cnt
       FROM clip_edits ce
       JOIN clips c ON c.id = ce.clip_id
       WHERE c.workspace_id = ?`
    )
    .get(workspaceId) as { cnt: number };

  const trackedPostsRow = db
    .prepare(
      `SELECT COUNT(DISTINCT published_post_id) AS cnt
       FROM analytics_events
       WHERE workspace_id = ?`
    )
    .get(workspaceId) as { cnt: number };

  const accepted = candRows.filter((c) => c.status === 'accepted' || c.creator_feedback === 'useful');
  const dismissed = candRows.filter((c) => c.status === 'dismissed' || c.creator_feedback === 'not_useful');
  const usefulCount = candRows.filter((c) => c.creator_feedback === 'useful').length;
  const notUsefulCount = candRows.filter((c) => c.creator_feedback === 'not_useful').length;

  const countMap = (items: string[]) => {
    const counts = new Map<string, number>();
    for (const it of items.filter(Boolean)) {
      counts.set(it, (counts.get(it) || 0) + 1);
    }
    return Array.from(counts.entries())
      .sort((a, b) => b[1] - a[1])
      .map(([k]) => k);
  };

  const acceptedDurations = [
    ...accepted.map((c) => Math.max(1, Number(c.end_seconds) - Number(c.start_seconds))),
    ...clipRows.map((c) => Math.max(1, Number(c.end_seconds) - Number(c.start_seconds))),
  ];
  const preferredDurationRange =
    acceptedDurations.length >= 2
      ? {
          minSeconds: Math.max(5, Math.round(Math.min(...acceptedDurations))),
          maxSeconds: Math.min(180, Math.round(Math.max(...acceptedDurations))),
        }
      : null;

  const presets: string[] = [];
  for (const cl of clipRows) {
    try {
      const cfg = JSON.parse(cl.studio_config || '{}') as { preset?: string };
      if (cfg.preset) presets.push(cfg.preset);
    } catch {
      // ignore
    }
  }

  const topPerformingCategories = countMap(accepted.map((c) => c.content_category)).slice(0, 4);
  const avoidedCategories = countMap(dismissed.map((c) => c.content_category))
    .filter((cat) => !topPerformingCategories.includes(cat))
    .slice(0, 3);

  const hookNotes: string[] = [];
  if (accepted.length > 0) {
    const avgWords =
      accepted.reduce((sum, c) => sum + c.hook_line.split(/\s+/).filter(Boolean).length, 0) / accepted.length;
    hookNotes.push(`Preferred hook opening averages ~${Math.round(avgWords)} words.`);
  }
  if (usefulCount > 0) {
    hookNotes.push(`${usefulCount} candidate(s) marked Useful by creator.`);
  }

  const now = new Date().toISOString();
  const learned: LearnedCreatorPreferences = {
    learnedFromSignals: {
      acceptedCandidates: accepted.length,
      dismissedCandidates: dismissed.length,
      usefulFeedbackCount: usefulCount,
      notUsefulFeedbackCount: notUsefulCount,
      studioEditsCount: Number(editsCountRow?.cnt || 0),
      trackedPostsCount: Number(trackedPostsRow?.cnt || 0),
    },
    preferredDurationRange,
    preferredPresets: countMap(presets).slice(0, 3),
    preferredAspectRatios: countMap(clipRows.map((c) => c.aspect_ratio)).slice(0, 2),
    preferredCaptionStyles: countMap(clipRows.map((c) => c.caption_style)).slice(0, 2),
    topPerformingCategories,
    avoidedCategories,
    hookNotes,
    lastUpdatedAt: now,
  };

  db.prepare(
    `UPDATE creator_dna
     SET learned_preferences = ?, learned_at = ?, dna_version = dna_version + 1, updated_at = ?
     WHERE workspace_id = ?`
  ).run(JSON.stringify(learned), now, now, workspaceId);

  recordAuditLog({
    userId,
    workspaceId,
    action: 'creator_dna.learned_updated',
    resourceType: 'creator_dna',
    metadata: learned.learnedFromSignals,
  });

  const bundle = getCreatorSessionBundle(userId, workspaceId);
  if (!bundle) throw new Error('Failed to load updated Creator DNA.');
  return bundle;
}

export function resetLearnedCreatorDna(workspaceId: string, userId: string): AuthSessionPayload {
  const db = getDb();
  const now = new Date().toISOString();
  db.prepare(
    `UPDATE creator_dna
     SET learned_preferences = '{}', learned_at = NULL, dna_version = dna_version + 1, updated_at = ?
     WHERE workspace_id = ?`
  ).run(now, workspaceId);

  recordAuditLog({
    userId,
    workspaceId,
    action: 'creator_dna.learned_reset',
    resourceType: 'creator_dna',
  });

  const bundle = getCreatorSessionBundle(userId, workspaceId);
  if (!bundle) throw new Error('Failed to load Creator DNA.');
  return bundle;
}

export function buildCreatorDnaPromptContext(dna: CreatorDnaRecord): string {
  const lp = dna.learnedPreferences;
  const learnedLines: string[] = [];
  if (lp && (lp.topPerformingCategories.length || lp.preferredDurationRange || lp.avoidedCategories.length)) {
    learnedLines.push(
      `Adaptive Learned Preferences (${lp.learnedFromSignals.acceptedCandidates} accepted, ${lp.learnedFromSignals.dismissedCandidates} dismissed):`,
      lp.preferredDurationRange
        ? `- Empirically preferred duration: ${lp.preferredDurationRange.minSeconds}s–${lp.preferredDurationRange.maxSeconds}s`
        : '',
      lp.topPerformingCategories.length
        ? `- Favored categories: ${lp.topPerformingCategories.join(', ')}`
        : '',
      lp.avoidedCategories.length ? `- De-prioritize dismissed categories: ${lp.avoidedCategories.join(', ')}` : '',
      lp.hookNotes.length ? `- Hook feedback: ${lp.hookNotes.join(' ')}` : ''
    );
  }

  return [
    `Creator Type: ${dna.creatorType || 'General Creator'}`,
    `Categories: ${dna.contentCategories.length ? dna.contentCategories.join(', ') : 'General'}`,
    `Target Audience: ${dna.audienceDescription || 'Broad digital audience'} (Age: ${dna.targetAgeGroup || 'All ages'})`,
    `Language: ${dna.contentLanguage || 'English'}`,
    `Target Countries: ${dna.targetCountries.length ? dna.targetCountries.join(', ') : 'Global'}`,
    `Preferred Creative Style: ${dna.creativeStyle || 'Storytelling'}`,
    `Target Platforms: ${dna.targetPlatforms.length ? dna.targetPlatforms.join(', ') : 'YouTube Shorts, Instagram Reels, TikTok'}`,
    `Brand Name: ${dna.brandName || 'Creator Studio'}`,
    `Caption Style: ${dna.captionStyle} | Typography: ${dna.typography}`,
    `Preferred Short Duration: ${dna.preferredDuration || '30-45s'} | Publishing Cadence: ${dna.publishingFrequency || '3-5x/week'}`,
    `Tone of Voice: ${dna.toneOfVoice || 'Clear, insightful, engaging'}`,
    dna.wordsToAvoid.length ? `Strictly Avoid Words: ${dna.wordsToAvoid.join(', ')}` : '',
    dna.contentRestrictions ? `Content Restrictions: ${dna.contentRestrictions}` : '',
    ...learnedLines,
  ]
    .filter(Boolean)
    .join('\n');
}
