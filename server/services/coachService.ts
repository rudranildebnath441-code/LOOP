import crypto from 'node:crypto';
import { GoogleGenAI, Type } from '@google/genai';
import { getGeminiApiKey } from '../config/env.ts';
import { getDb } from '../db/sqlite.ts';
import { getWorkspaceAnalyticsOverview } from './analyticsService.ts';
import { recordAuditLog } from './auditService.ts';
import { buildCreatorDnaPromptContext, getCreatorSessionBundle } from './creatorDnaService.ts';
import {
  assertWorkspaceAiBudget,
  incrementFailureCounter,
  logStructuredEvent,
  recordAiUsage,
} from './opsService.ts';
import { createProject } from './projectService.ts';
import type {
  AiDiscoveryConfig,
  CoachRecommendationRecord,
  ProjectRecord,
} from '../../src/types/loop.ts';

function mapCoachRow(row: Record<string, any>): CoachRecommendationRecord {
  let suggestedDiscoveryConfig: AiDiscoveryConfig = {};
  try {
    suggestedDiscoveryConfig = JSON.parse(row.suggested_discovery_config || '{}') as AiDiscoveryConfig;
  } catch {
    suggestedDiscoveryConfig = {};
  }
  return {
    id: row.id,
    workspaceId: row.workspace_id,
    questionKey: row.question_key as CoachRecommendationRecord['questionKey'],
    category: row.category,
    title: row.title,
    observedEvidence: row.observed_evidence,
    aiHypothesis: row.ai_hypothesis,
    dataBasis: row.data_basis || 'workspace_telemetry',
    recommendedAction: row.recommended_action,
    suggestedProjectTitle: row.suggested_project_title || '',
    suggestedDiscoveryConfig,
    status: (row.status || 'active') as CoachRecommendationRecord['status'],
    createdProjectId: row.created_project_id || null,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export function listCoachRecommendations(workspaceId: string): CoachRecommendationRecord[] {
  const db = getDb();
  const rows = db
    .prepare(
      `SELECT * FROM coach_recommendations
       WHERE workspace_id = ? AND status != 'dismissed'
       ORDER BY created_at DESC LIMIT 20`
    )
    .all(workspaceId) as Array<Record<string, any>>;
  return rows.map(mapCoachRow);
}

export async function generateContentCoachRecommendations(params: {
  workspaceId: string;
  userId: string;
}): Promise<CoachRecommendationRecord[]> {
  const db = getDb();
  assertWorkspaceAiBudget(params.workspaceId);

  const bundle = getCreatorSessionBundle(params.userId, params.workspaceId);
  const dna = bundle?.creatorDna;

  const projectRows = db
    .prepare('SELECT id, title, status, created_at FROM projects WHERE workspace_id = ? ORDER BY created_at DESC LIMIT 20')
    .all(params.workspaceId) as Array<{ id: string; title: string; status: string; created_at: string }>;

  const candRows = db
    .prepare(
      `SELECT title, content_category, start_seconds, end_seconds, vitality_score, status, creator_feedback
       FROM clip_candidates WHERE workspace_id = ?`
    )
    .all(params.workspaceId) as Array<{
    title: string;
    content_category: string;
    start_seconds: number;
    end_seconds: number;
    vitality_score: number;
    status: string;
    creator_feedback: string | null;
  }>;

  const clipRows = db
    .prepare(
      `SELECT title, start_seconds, end_seconds, vitality_score, aspect_ratio, status
       FROM clips WHERE workspace_id = ?`
    )
    .all(params.workspaceId) as Array<{
    title: string;
    start_seconds: number;
    end_seconds: number;
    vitality_score: number;
    aspect_ratio: string;
    status: string;
  }>;

  const publishedRows = db
    .prepare(`SELECT id, platform, published_at FROM published_posts WHERE workspace_id = ?`)
    .all(params.workspaceId) as Array<{
    id: string;
    platform: string;
    published_at: string;
  }>;

  const analyticsOverview = getWorkspaceAnalyticsOverview(params.workspaceId);
  const scheduledCountRow = db
    .prepare(`SELECT COUNT(*) AS cnt FROM scheduled_posts WHERE workspace_id = ? AND status = 'scheduled'`)
    .get(params.workspaceId) as { cnt: number };

  const trackedMetricsPosts = analyticsOverview.clipPerformance.filter((p) => p.views !== null);
  const totalSyncedViews = Number(analyticsOverview.metrics.views || 0);
  const avgClipVitality = clipRows.length
    ? Math.round(clipRows.reduce((s, c) => s + Number(c.vitality_score || 0), 0) / clipRows.length)
    : candRows.length
      ? Math.round(candRows.reduce((s, c) => s + Number(c.vitality_score || 0), 0) / candRows.length)
      : null;

  const avgDurationSec = clipRows.length
    ? Math.round(
        clipRows.reduce((s, c) => s + Math.max(1, Number(c.end_seconds) - Number(c.start_seconds)), 0) /
          clipRows.length
      )
    : null;

  const topCategories = Array.from(
    candRows.reduce((m, c) => {
      const k = c.content_category || 'General';
      m.set(k, (m.get(k) || 0) + 1);
      return m;
    }, new Map<string, number>())
  )
    .sort((a, b) => b[1] - a[1])
    .map(([k]) => k);

  const primaryCategory = topCategories[0] || dna?.contentCategories?.[0] || 'Education';
  const primaryPlatform = dna?.targetPlatforms?.[0] || 'YouTube Shorts';
  const targetDuration = (dna?.preferredDuration as AiDiscoveryConfig['durationPreset']) || '30-45s';
  const targetCadence = dna?.publishingFrequency || '3-5x/week';

  const hasLivePlatformMetrics = trackedMetricsPosts.length >= 1;
  const dataBasis = hasLivePlatformMetrics
    ? 'live_platform_analytics'
    : clipRows.length > 0 || projectRows.length > 0
      ? 'workspace_telemetry'
      : 'creator_dna_baseline';

  const defaultCoachItems: Array<{
    questionKey: CoachRecommendationRecord['questionKey'];
    category: string;
    title: string;
    observedEvidence: string;
    aiHypothesis: string;
    recommendedAction: string;
    suggestedProjectTitle: string;
    suggestedDiscoveryConfig: AiDiscoveryConfig;
  }> = [
    {
      questionKey: 'working_now',
      category: 'Momentum',
      title: "What's working in your workspace",
      observedEvidence: hasLivePlatformMetrics
        ? `${trackedMetricsPosts.length} published post(s) synced with ${totalSyncedViews.toLocaleString()} observed views; ${clipRows.length} clip(s) produced (avg Vitality ${avgClipVitality ?? 'N/A'}/100).`
        : `${projectRows.length} project(s) and ${clipRows.length} generated clip(s) recorded locally${avgClipVitality !== null ? ` with ${avgClipVitality}/100 average Vitality Score` : ''}. Zero external platform analytics synced yet.`,
      aiHypothesis:
        clipRows.length > 0
          ? `Your "${primaryCategory}" segments hold the highest structural hook clarity in Studio. Expanding them into repeatable series can build stronger viewer familiarity.`
          : 'Publishing your first Studio-rendered vertical clip with clean opening hooks will establish an empirical baseline.',
      recommendedAction: `Create a focused "${primaryCategory}" episode and test two hook openings in Creative Studio.`,
      suggestedProjectTitle: `${primaryCategory} Deep-Dive Episode`,
      suggestedDiscoveryConfig: {
        durationPreset: targetDuration,
        maxClips: 8,
        contentCategory: primaryCategory,
        strictness: 'strict',
      },
    },
    {
      questionKey: 'make_next',
      category: 'Next Topic',
      title: 'What episode or short to make next',
      observedEvidence: `Creator DNA targets "${dna?.audienceDescription || 'digital learners'}" in ${dna?.contentCategories?.join(', ') || primaryCategory}; ${projectRows.length} source project(s) exist so far.`,
      aiHypothesis: `A concise breakdown answering one counter-intuitive misconception in ${primaryCategory} aligns directly with your ${dna?.toneOfVoice || 'clear, practical'} voice.`,
      recommendedAction: 'Launch a new source project focused on a single myth-busting or framework walkthrough.',
      suggestedProjectTitle: `3 Mistakes in ${primaryCategory} (Myth Breakdown)`,
      suggestedDiscoveryConfig: {
        durationPreset: targetDuration,
        maxClips: 10,
        contentCategory: primaryCategory,
        strictness: 'exploratory',
      },
    },
    {
      questionKey: 'best_hooks',
      category: 'Hook Strategy',
      title: 'Which hooks fit your audience best',
      observedEvidence: `${candRows.filter((c) => c.creator_feedback === 'useful').length} candidate(s) marked Useful vs ${candRows.filter((c) => c.creator_feedback === 'not_useful').length} marked Not Useful across ${candRows.length} analyzed moments.`,
      aiHypothesis:
        'Openings that state a specific stakes-driven outcome within the first 2.5 seconds perform best when paired with bold highlight captions.',
      recommendedAction: 'Run AI Creative Variations on your top clip to compare Direct Contrarian vs Insight-Led hooks side by side.',
      suggestedProjectTitle: `High-Hook Q&A Compilation (${primaryCategory})`,
      suggestedDiscoveryConfig: {
        durationPreset: '15-30s',
        maxClips: 8,
        contentCategory: primaryCategory,
        strictness: 'strict',
      },
    },
    {
      questionKey: 'ideal_duration',
      category: 'Pacing & Length',
      title: 'Ideal short-form duration target',
      observedEvidence: avgDurationSec
        ? `Your edited clips average ${avgDurationSec}s, compared against your Creator DNA setting of ${targetDuration}.`
        : `No rendered clips measured yet; Creator DNA baseline targets ${targetDuration}.`,
      aiHypothesis: `Targeting ${targetDuration} preserves enough context for standalone clarity without drifting into slow mid-clip pacing.`,
      recommendedAction: `Set your next project discovery window to ${targetDuration} and trim intros shorter than 2 seconds.`,
      suggestedProjectTitle: `Tight ${targetDuration} Sprint Takeaways`,
      suggestedDiscoveryConfig: {
        durationPreset: targetDuration,
        maxClips: 6,
        contentCategory: primaryCategory,
        strictness: 'strict',
      },
    },
    {
      questionKey: 'best_platforms',
      category: 'Distribution',
      title: 'Platform prioritization & framing',
      observedEvidence: `Target platforms in Creator DNA: ${(dna?.targetPlatforms || [primaryPlatform]).join(', ')}. Published posts tracked: ${publishedRows.length}.`,
      aiHypothesis: `Prioritize ${primaryPlatform} 9:16 exports first, then repurpose high-density clips into 4:5 LinkedIn or Instagram feed cuts.`,
      recommendedAction: 'Use Creative Variations to render platform-tailored 9:16 and 4:5 versions from your highest-Vitality clip.',
      suggestedProjectTitle: `${primaryPlatform} Feature Cut Series`,
      suggestedDiscoveryConfig: {
        durationPreset: targetDuration,
        maxClips: 8,
        contentCategory: primaryCategory,
        strictness: 'strict',
      },
    },
    {
      questionKey: 'cadence',
      category: 'Workflow Cadence',
      title: 'Sustainable publishing schedule',
      observedEvidence: `Scheduled queue currently holds ${scheduledCountRow?.cnt || 0} post(s) against a Creator DNA cadence goal of ${targetCadence}.`,
      aiHypothesis: `Batch-recording one 20-minute source video yields 5–8 clean shorts—enough to sustain a ${targetCadence} schedule with approval review.`,
      recommendedAction: 'Batch upload your next long-form recording and schedule approval-ready drafts in Publishing Calendar.',
      suggestedProjectTitle: `Weekly Batch · ${primaryCategory} Insights`,
      suggestedDiscoveryConfig: {
        durationPreset: targetDuration,
        maxClips: 8,
        contentCategory: primaryCategory,
        strictness: 'strict',
      },
    },
    {
      questionKey: 'dna_alignment',
      category: 'DNA Alignment',
      title: 'Creator DNA consistency check',
      observedEvidence: `Brand style set to "${dna?.creativeStyle || 'Storytelling'}" (${dna?.captionStyle || 'Clean Kinetic'}); ${dna?.wordsToAvoid?.length || 0} restricted terms configured.`,
      aiHypothesis:
        'Keeping typography, brand highlight color, and caption readability consistent across clips strengthens channel recognition over time.',
      recommendedAction: 'Audit Studio presets against your Creator DNA palette before batch-rendering next week’s queue.',
      suggestedProjectTitle: `${dna?.brandName || 'Signature'} Editorial Series`,
      suggestedDiscoveryConfig: {
        durationPreset: targetDuration,
        maxClips: 6,
        contentCategory: primaryCategory,
        strictness: 'strict',
      },
    },
  ];

  // Optionally enrich aiHypothesis & suggestedProjectTitle via Gemini when configured
  const apiKey = getGeminiApiKey();
  if (apiKey) {
    const startedAt = Date.now();
    try {
      const ai = new GoogleGenAI({
        apiKey,
        httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
      });

      const prompt = `
You are LOOP's grounded AI Content Coach. Refine the editorial hypotheses and next-project titles below strictly using ONLY the observed evidence provided—never invent views, revenue, or fake external performance metrics.

${dna ? `Creator DNA:\n${buildCreatorDnaPromptContext(dna)}\n` : ''}
Observed Workspace Evidence Summary:
- Projects: ${projectRows.length}, Generated Clips: ${clipRows.length}, Candidates: ${candRows.length}
- Published Posts: ${publishedRows.length}, Synced Platform Posts: ${trackedMetricsPosts.length} (${totalSyncedViews} observed views)
- Average Vitality Score: ${avgClipVitality ?? 'None yet'}
- Scheduled Queue: ${scheduledCountRow?.cnt || 0}

For each of the 7 questionKeys (${defaultCoachItems.map((i) => i.questionKey).join(', ')}), return concise, specific:
- aiHypothesis (explicitly phrased as a hypothesis, never fake data)
- recommendedAction (1 concrete step inside LOOP)
- suggestedProjectTitle (fresh episode/project concept tailored to Creator DNA).
`.trim();

      const resp = await ai.models.generateContent({
        model: 'gemini-4-hydrogen',
        contents: prompt,
        config: {
          responseMimeType: 'application/json',
          responseSchema: {
            type: Type.ARRAY,
            items: {
              type: Type.OBJECT,
              properties: {
                questionKey: { type: Type.STRING },
                aiHypothesis: { type: Type.STRING },
                recommendedAction: { type: Type.STRING },
                suggestedProjectTitle: { type: Type.STRING },
              },
              required: ['questionKey', 'aiHypothesis', 'recommendedAction', 'suggestedProjectTitle'],
            },
          },
        },
      });

      const rawText = (resp.text || '[]').trim();
      const parsed = JSON.parse(rawText) as Array<{
        questionKey?: string;
        aiHypothesis?: string;
        recommendedAction?: string;
        suggestedProjectTitle?: string;
      }>;
      if (Array.isArray(parsed)) {
        for (const item of parsed) {
          const target = defaultCoachItems.find((d) => d.questionKey === item.questionKey);
          if (target) {
            if (item.aiHypothesis?.trim()) target.aiHypothesis = item.aiHypothesis.trim();
            if (item.recommendedAction?.trim()) target.recommendedAction = item.recommendedAction.trim();
            if (item.suggestedProjectTitle?.trim()) {
              target.suggestedProjectTitle = item.suggestedProjectTitle.trim();
            }
          }
        }
      }
      const usageMeta = (resp as any)?.usageMetadata;
      recordAiUsage({
        workspaceId: params.workspaceId,
        userId: params.userId,
        operation: 'content_coach',
        provider: 'gemini',
        model: 'gemini-4-hydrogen',
        inputTokens: Number(usageMeta?.promptTokenCount || Math.round(prompt.length / 4)),
        outputTokens: Number(usageMeta?.candidatesTokenCount || Math.round(rawText.length / 4)),
        durationMs: Date.now() - startedAt,
        status: 'completed',
      });
    } catch (err: any) {
      incrementFailureCounter('ai');
      recordAiUsage({
        workspaceId: params.workspaceId,
        userId: params.userId,
        operation: 'content_coach',
        provider: 'gemini',
        model: 'gemini-4-hydrogen',
        durationMs: Date.now() - startedAt,
        status: 'failed',
        errorCategory: err?.message || 'ai_error',
      });
    }
  } else {
    recordAiUsage({
      workspaceId: params.workspaceId,
      userId: params.userId,
      operation: 'content_coach',
      provider: 'deterministic',
      model: 'telemetry-coach-fallback',
      durationMs: 2,
      status: 'fallback',
    });
  }

  const now = new Date().toISOString();
  db.exec('BEGIN');
  try {
    db.prepare(`DELETE FROM coach_recommendations WHERE workspace_id = ? AND status = 'active'`).run(
      params.workspaceId
    );
    const insertStmt = db.prepare(
      `INSERT INTO coach_recommendations (
        id, workspace_id, user_id, question_key, category, title, observed_evidence,
        ai_hypothesis, data_basis, recommended_action, suggested_project_title,
        suggested_discovery_config, status, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'active', ?, ?)`
    );

    for (const item of defaultCoachItems) {
      insertStmt.run(
        crypto.randomUUID(),
        params.workspaceId,
        params.userId,
        item.questionKey,
        item.category,
        item.title,
        item.observedEvidence,
        item.aiHypothesis,
        dataBasis,
        item.recommendedAction,
        item.suggestedProjectTitle,
        JSON.stringify(item.suggestedDiscoveryConfig),
        now,
        now
      );
    }
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }

  logStructuredEvent({
    event: 'ai.content_coach_generated',
    workspaceId: params.workspaceId,
    userId: params.userId,
    metadata: { dataBasis, recommendationsCount: defaultCoachItems.length },
  });

  recordAuditLog({
    userId: params.userId,
    workspaceId: params.workspaceId,
    action: 'ai.content_coach_generated',
    resourceType: 'workspace',
    resourceId: params.workspaceId,
    metadata: { dataBasis },
  });

  return listCoachRecommendations(params.workspaceId);
}

export function actOnCoachRecommendation(params: {
  recommendationId: string;
  workspaceId: string;
  userId: string;
}): { recommendation: CoachRecommendationRecord; project: ProjectRecord } {
  const db = getDb();
  const row = db
    .prepare('SELECT * FROM coach_recommendations WHERE id = ? AND workspace_id = ?')
    .get(params.recommendationId, params.workspaceId) as Record<string, any> | undefined;
  if (!row) {
    throw new Error('Coach recommendation not found.');
  }

  let discoveryConfig: AiDiscoveryConfig = {};
  try {
    discoveryConfig = JSON.parse(row.suggested_discovery_config || '{}') as AiDiscoveryConfig;
  } catch {
    discoveryConfig = {};
  }

  const projectTitle = (row.suggested_project_title || row.title || 'Coach Concept').slice(0, 120);
  const project = createProject({
    workspaceId: params.workspaceId,
    userId: params.userId,
    title: projectTitle,
    description: `Seeded from AI Content Coach (${row.category}): ${row.recommended_action}`,
    discoveryConfig,
  });

  const now = new Date().toISOString();
  db.prepare(
    `UPDATE coach_recommendations
     SET status = 'acted', created_project_id = ?, updated_at = ?
     WHERE id = ? AND workspace_id = ?`
  ).run(project.id, now, params.recommendationId, params.workspaceId);

  recordAuditLog({
    userId: params.userId,
    workspaceId: params.workspaceId,
    action: 'ai.content_coach_acted',
    resourceType: 'project',
    resourceId: project.id,
    metadata: { recommendationId: params.recommendationId, questionKey: row.question_key },
  });

  const updated = mapCoachRow(
    db.prepare('SELECT * FROM coach_recommendations WHERE id = ?').get(params.recommendationId) as Record<string, any>
  );

  return { recommendation: updated, project };
}

export function dismissCoachRecommendation(params: {
  recommendationId: string;
  workspaceId: string;
  userId: string;
}): CoachRecommendationRecord {
  const db = getDb();
  const row = db
    .prepare('SELECT id FROM coach_recommendations WHERE id = ? AND workspace_id = ?')
    .get(params.recommendationId, params.workspaceId) as { id: string } | undefined;
  if (!row) {
    throw new Error('Coach recommendation not found.');
  }
  const now = new Date().toISOString();
  db.prepare(
    `UPDATE coach_recommendations SET status = 'dismissed', updated_at = ? WHERE id = ? AND workspace_id = ?`
  ).run(now, params.recommendationId, params.workspaceId);

  recordAuditLog({
    userId: params.userId,
    workspaceId: params.workspaceId,
    action: 'ai.content_coach_dismissed',
    resourceType: 'coach_recommendation',
    resourceId: params.recommendationId,
  });

  return mapCoachRow(
    db.prepare('SELECT * FROM coach_recommendations WHERE id = ?').get(params.recommendationId) as Record<string, any>
  );
}
