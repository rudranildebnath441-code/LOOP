import crypto from 'node:crypto';
import { GoogleGenAI, Type } from '@google/genai';
import { getGeminiApiKey } from '../config/env.ts';
import { getDb } from '../db/sqlite.ts';
import { recordAuditLog } from './auditService.ts';
import { buildCreatorDnaPromptContext, getCreatorSessionBundle } from './creatorDnaService.ts';
import {
  assertWorkspaceAiBudget,
  incrementFailureCounter,
  logStructuredEvent,
  recordAiUsage,
} from './opsService.ts';
import { updateClipAndLogEdit } from './projectService.ts';
import type {
  ClipRecord,
  ClipVariationRecord,
  CreatorDnaRecord,
  StudioEditConfig,
} from '../../src/types/loop.ts';

interface VariationSeed {
  versionLabel: string;
  editingIntensity: 'clean' | 'balanced' | 'dynamic';
  targetPlatform: string;
  aspectRatio: '9:16' | '1:1' | '16:9' | '4:5';
  captionStyle: string;
  captionMode: 'word' | 'sentence';
  captionPosition: 'bottom' | 'middle' | 'top';
  captionBgStyle: 'clean' | 'pill' | 'outline';
  captionAnimation: 'pop' | 'slide' | 'fade' | 'none';
  framingMode: 'smart_crop' | 'blur_fit' | 'center' | 'left' | 'right';
  dynamicZoom: 'none' | 'subtle' | 'emphasis';
  highlightColor: string;
  hookPrefix: string;
  rationale: string;
}

function mapVariationRow(row: Record<string, any>): ClipVariationRecord {
  let studioConfig: StudioEditConfig;
  try {
    studioConfig = JSON.parse(row.studio_config || '{}') as StudioEditConfig;
  } catch {
    studioConfig = {} as StudioEditConfig;
  }
  return {
    id: row.id,
    clipId: row.clip_id,
    workspaceId: row.workspace_id,
    projectId: row.project_id,
    versionLabel: row.version_label,
    hookLine: row.hook_line || '',
    title: row.title,
    description: row.description || '',
    captionStyle: row.caption_style || 'Clean Kinetic',
    editingIntensity: (row.editing_intensity || 'balanced') as ClipVariationRecord['editingIntensity'],
    targetPlatform: row.target_platform || 'YouTube Shorts',
    aspectRatio: (row.aspect_ratio || '9:16') as ClipVariationRecord['aspectRatio'],
    framingMode: (row.framing_mode || 'smart_crop') as ClipVariationRecord['framingMode'],
    highlightColor: row.highlight_color || '#399FE2',
    studioConfig,
    rationale: row.rationale || '',
    isSelected: Boolean(row.is_selected),
    createdAt: row.created_at,
  };
}

export function listClipVariations(clipId: string, workspaceId: string): ClipVariationRecord[] {
  const db = getDb();
  const rows = db
    .prepare(
      `SELECT * FROM clip_variations
       WHERE clip_id = ? AND workspace_id = ?
       ORDER BY is_selected DESC, created_at ASC`
    )
    .all(clipId, workspaceId) as Array<Record<string, any>>;
  return rows.map(mapVariationRow);
}

function buildVariationSeeds(dna: CreatorDnaRecord | undefined, baseClipTitle: string): VariationSeed[] {
  const primaryColor = dna?.preferredColors?.[0] || '#399FE2';
  const accentColor = dna?.preferredColors?.[1] || '#173C58';
  const platforms = dna?.targetPlatforms?.length
    ? dna.targetPlatforms
    : ['YouTube Shorts', 'Instagram Reels', 'TikTok', 'LinkedIn'];

  return [
    {
      versionLabel: 'V1 · High-Retention Hook',
      editingIntensity: 'dynamic',
      targetPlatform: platforms[0] || 'YouTube Shorts',
      aspectRatio: '9:16',
      captionStyle: 'Bold Word-Pop Kinetic',
      captionMode: 'word',
      captionPosition: 'middle',
      captionBgStyle: 'pill',
      captionAnimation: 'pop',
      framingMode: 'smart_crop',
      dynamicZoom: 'emphasis',
      highlightColor: primaryColor,
      hookPrefix: 'Direct Contrarian Hook',
      rationale:
        'Pairs word-level highlighted captions with subtle punch-in framing for fast scroll-stop clarity while keeping every spoken word intact.',
    },
    {
      versionLabel: 'V2 · Clean Editorial Authority',
      editingIntensity: 'clean',
      targetPlatform: platforms.find((p) => /linkedin|youtube/i.test(p)) || 'LinkedIn',
      aspectRatio: '4:5',
      captionStyle: 'Clean Studio Lower-Third',
      captionMode: 'sentence',
      captionPosition: 'bottom',
      captionBgStyle: 'clean',
      captionAnimation: 'fade',
      framingMode: 'center',
      dynamicZoom: 'none',
      highlightColor: accentColor,
      hookPrefix: 'Insight-Led Framing',
      rationale:
        'Uncluttered 4:5 editorial framing with calm sentence captions suited to deeper educational or founder audiences.',
    },
    {
      versionLabel: 'V3 · Widescreen Blur-Fit Context',
      editingIntensity: 'balanced',
      targetPlatform: platforms.find((p) => /instagram|reels/i.test(p)) || 'Instagram Reels',
      aspectRatio: '9:16',
      captionStyle: 'Outlined Studio Subtitle',
      captionMode: 'sentence',
      captionPosition: 'bottom',
      captionBgStyle: 'outline',
      captionAnimation: 'slide',
      framingMode: 'blur_fit',
      dynamicZoom: 'subtle',
      highlightColor: primaryColor,
      hookPrefix: 'Context-First Teaser',
      rationale:
        `Preserves full horizontal visual context inside blurred ambient vertical margins so "${baseClipTitle}" never crops key screen details.`,
    },
    {
      versionLabel: 'V4 · Square Social Feed Cut',
      editingIntensity: 'balanced',
      targetPlatform: platforms[1] || 'TikTok',
      aspectRatio: '1:1',
      captionStyle: 'Balanced Pill Captions',
      captionMode: 'word',
      captionPosition: 'bottom',
      captionBgStyle: 'pill',
      captionAnimation: 'slide',
      framingMode: 'smart_crop',
      dynamicZoom: 'subtle',
      highlightColor: '#399FE2',
      hookPrefix: 'Curiosity Open Loop',
      rationale:
        'Balanced 1:1 feed ratio with rhythmic caption highlighting designed for cross-platform distribution.',
    },
  ];
}

export async function generateClipVariations(params: {
  clipId: string;
  workspaceId: string;
  userId: string;
}): Promise<ClipVariationRecord[]> {
  const db = getDb();
  const clipRow = db
    .prepare('SELECT * FROM clips WHERE id = ? AND workspace_id = ?')
    .get(params.clipId, params.workspaceId) as Record<string, any> | undefined;
  if (!clipRow) {
    throw new Error('Clip not found in this workspace.');
  }

  assertWorkspaceAiBudget(params.workspaceId);

  const bundle = getCreatorSessionBundle(params.userId, params.workspaceId);
  const dna = bundle?.creatorDna;

  let baseStudioConfig: StudioEditConfig;
  try {
    baseStudioConfig = JSON.parse(clipRow.studio_config || '{}') as StudioEditConfig;
  } catch {
    baseStudioConfig = {} as StudioEditConfig;
  }

  // Strictly preserve existing captions & exact footage timings
  const preservedCaptions = Array.isArray(baseStudioConfig.captions) ? baseStudioConfig.captions : [];
  const transcriptPreview = preservedCaptions.map((c) => c.text).join(' ').trim();

  const seeds = buildVariationSeeds(dna, clipRow.title);
  let copyByIndex: Array<{
    hookLine: string;
    title: string;
    description: string;
    rationale: string;
  }> = [];

  const apiKey = getGeminiApiKey();
  if (apiKey) {
    const startedAt = Date.now();
    try {
      const ai = new GoogleGenAI({
        apiKey,
        httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
      });

      const prompt = `
Generate exactly 4 creative presentation variations for an existing video clip without changing the spoken words or timestamps.

Clip Title: ${clipRow.title}
Clip Duration: ${(Number(clipRow.end_seconds) - Number(clipRow.start_seconds)).toFixed(1)}s
Clip Spoken Transcript: ${transcriptPreview || clipRow.description || clipRow.title}
${dna ? `Creator DNA:\n${buildCreatorDnaPromptContext(dna)}` : ''}

Angles to generate:
1. ${seeds[0].versionLabel} (${seeds[0].targetPlatform}, ${seeds[0].aspectRatio})
2. ${seeds[1].versionLabel} (${seeds[1].targetPlatform}, ${seeds[1].aspectRatio})
3. ${seeds[2].versionLabel} (${seeds[2].targetPlatform}, ${seeds[2].aspectRatio})
4. ${seeds[3].versionLabel} (${seeds[3].targetPlatform}, ${seeds[3].aspectRatio})

For each variation provide:
- hookLine: punchy visual title overlay / caption hook (do NOT claim fake stats)
- title: clear platform-tailored clip title
- description: concise social post caption with 2-3 relevant hashtags
- rationale: 1 sentence explaining why this framing & caption variation fits the target platform.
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
                hookLine: { type: Type.STRING },
                title: { type: Type.STRING },
                description: { type: Type.STRING },
                rationale: { type: Type.STRING },
              },
              required: ['hookLine', 'title', 'description', 'rationale'],
            },
          },
        },
      });

      const text = (resp.text || '[]').trim();
      const parsed = JSON.parse(text);
      if (Array.isArray(parsed)) {
        copyByIndex = parsed.slice(0, 4);
      }
      const usageMeta = (resp as any)?.usageMetadata;
      recordAiUsage({
        workspaceId: params.workspaceId,
        userId: params.userId,
        operation: 'creative_variations',
        provider: 'gemini',
        model: 'gemini-4-hydrogen',
        inputTokens: Number(usageMeta?.promptTokenCount || Math.round(prompt.length / 4)),
        outputTokens: Number(usageMeta?.candidatesTokenCount || Math.round(text.length / 4)),
        durationMs: Date.now() - startedAt,
        status: 'completed',
      });
    } catch (err: any) {
      incrementFailureCounter('ai');
      recordAiUsage({
        workspaceId: params.workspaceId,
        userId: params.userId,
        operation: 'creative_variations',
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
      operation: 'creative_variations',
      provider: 'deterministic',
      model: 'dna-variation-fallback',
      durationMs: 2,
      status: 'fallback',
    });
  }

  const now = new Date().toISOString();
  db.exec('BEGIN');
  try {
    db.prepare('DELETE FROM clip_variations WHERE clip_id = ? AND workspace_id = ?').run(
      params.clipId,
      params.workspaceId
    );

    const insertStmt = db.prepare(
      `INSERT INTO clip_variations (
        id, clip_id, workspace_id, project_id, version_label, hook_line, title, description,
        caption_style, editing_intensity, target_platform, aspect_ratio, framing_mode,
        highlight_color, studio_config, rationale, is_selected, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?)`
    );

    seeds.forEach((seed, idx) => {
      const aiCopy = copyByIndex[idx];
      const hookLine =
        aiCopy?.hookLine?.trim() ||
        `${seed.hookPrefix}: ${clipRow.title.slice(0, 56)}`;
      const title =
        aiCopy?.title?.trim() ||
        `${clipRow.title} (${seed.versionLabel.split('·')[0].trim()})`;
      const description =
        aiCopy?.description?.trim() ||
        `${clipRow.description || clipRow.title} #shorts #${(dna?.contentCategories?.[0] || 'creator').toLowerCase().replace(/\s+/g, '')}`;
      const rationale = aiCopy?.rationale?.trim() || seed.rationale;

      const variantStudioConfig: StudioEditConfig = {
        ...baseStudioConfig,
        preset:
          seed.editingIntensity === 'dynamic'
            ? 'high_energy'
            : seed.editingIntensity === 'clean'
              ? 'educational'
              : 'dynamic_podcast',
        captionMode: seed.captionMode,
        captionPosition: seed.captionPosition,
        captionBgStyle: seed.captionBgStyle,
        captionAnimation: seed.captionAnimation,
        framingMode: seed.framingMode,
        dynamicZoom: seed.dynamicZoom,
        highlightColor: seed.highlightColor,
        // Strictly preserve original captions array & word timings
        captions: preservedCaptions,
      };

      insertStmt.run(
        crypto.randomUUID(),
        params.clipId,
        params.workspaceId,
        clipRow.project_id,
        seed.versionLabel,
        hookLine,
        title,
        description,
        seed.captionStyle,
        seed.editingIntensity,
        seed.targetPlatform,
        seed.aspectRatio,
        seed.framingMode,
        seed.highlightColor,
        JSON.stringify(variantStudioConfig),
        rationale,
        now
      );
    });

    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }

  logStructuredEvent({
    event: 'ai.clip_variations_generated',
    workspaceId: params.workspaceId,
    userId: params.userId,
    projectId: clipRow.project_id,
    metadata: { clipId: params.clipId, count: seeds.length },
  });

  recordAuditLog({
    userId: params.userId,
    workspaceId: params.workspaceId,
    action: 'ai.clip_variations_generated',
    resourceType: 'clip',
    resourceId: params.clipId,
    metadata: { count: seeds.length },
  });

  return listClipVariations(params.clipId, params.workspaceId);
}

export function selectClipVariation(params: {
  variationId: string;
  workspaceId: string;
  userId: string;
}): { clip: ClipRecord; variation: ClipVariationRecord } {
  const db = getDb();
  const varRow = db
    .prepare('SELECT * FROM clip_variations WHERE id = ? AND workspace_id = ?')
    .get(params.variationId, params.workspaceId) as Record<string, any> | undefined;
  if (!varRow) {
    throw new Error('Clip variation not found.');
  }

  const clipRow = db
    .prepare('SELECT * FROM clips WHERE id = ? AND workspace_id = ?')
    .get(varRow.clip_id, params.workspaceId) as Record<string, any> | undefined;
  if (!clipRow) {
    throw new Error('Associated clip not found.');
  }

  const variation = mapVariationRow(varRow);
  let currentStudioConfig: StudioEditConfig;
  try {
    currentStudioConfig = JSON.parse(clipRow.studio_config || '{}') as StudioEditConfig;
  } catch {
    currentStudioConfig = {} as StudioEditConfig;
  }

  // Strictly preserve existing captions & exact timestamps
  const mergedStudioConfig: StudioEditConfig = {
    ...currentStudioConfig,
    ...variation.studioConfig,
    captions: Array.isArray(currentStudioConfig.captions)
      ? currentStudioConfig.captions
      : variation.studioConfig.captions || [],
  };

  db.exec('BEGIN');
  try {
    db.prepare('UPDATE clip_variations SET is_selected = 0 WHERE clip_id = ? AND workspace_id = ?').run(
      varRow.clip_id,
      params.workspaceId
    );
    db.prepare('UPDATE clip_variations SET is_selected = 1 WHERE id = ? AND workspace_id = ?').run(
      params.variationId,
      params.workspaceId
    );
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }

  const updatedClip = updateClipAndLogEdit({
    clipId: varRow.clip_id,
    workspaceId: params.workspaceId,
    userId: params.userId,
    title: variation.title,
    description: variation.description,
    aspectRatio: variation.aspectRatio,
    captionStyle: variation.captionStyle,
    studioConfig: mergedStudioConfig,
  });

  const refreshedVariation = mapVariationRow(
    db.prepare('SELECT * FROM clip_variations WHERE id = ?').get(params.variationId) as Record<string, any>
  );

  return {
    clip: updatedClip,
    variation: refreshedVariation,
  };
}
