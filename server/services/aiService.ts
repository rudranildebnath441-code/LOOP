import { execFile } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import { GoogleGenAI, Type } from '@google/genai';
import { AUDIO_DIR, getGeminiApiKey, isFfmpegAvailable } from '../config/env.ts';
import { buildCreatorDnaPromptContext } from './creatorDnaService.ts';
import {
  assertWorkspaceAiBudget,
  incrementFailureCounter,
  logStructuredEvent,
  recordAiUsage,
} from './opsService.ts';
import type {
  AiDiscoveryConfig,
  CaptionCue,
  ClipRecord,
  CreatorDnaRecord,
  QualityBreakdown,
  StudioEditConfig,
  VitalityEvaluation,
  VitalityMetricDetail,
  VitalityMetricKey,
  WordTiming,
} from '../../src/types/loop.ts';

const execFileAsync = promisify(execFile);

function createGeminiClient() {
  const apiKey = getGeminiApiKey();
  if (!apiKey) {
    throw new Error('GEMINI_API_KEY is not configured on the server. Add it in Settings > Secrets to run AI tasks.');
  }
  return new GoogleGenAI({
    apiKey,
    httpOptions: {
      headers: {
        'User-Agent': 'aistudio-build',
      },
    },
  });
}

async function withRetry<T>(fn: () => Promise<T>, label: string, maxAttempts = 3): Promise<T> {
  let lastError: unknown;
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      return await fn();
    } catch (err: any) {
      lastError = err;
      const msg = String(err?.message || err || '');
      const status = Number(err?.status || err?.code || 0);
      const retryable =
        status === 429 ||
        status === 503 ||
        status === 502 ||
        status === 504 ||
        /429|503|rate limit|temporarily|timeout|ECONNRESET|ETIMEDOUT|fetch failed/i.test(msg);

      if (!retryable || attempt >= maxAttempts) {
        throw err;
      }
      const baseDelay = 700 * Math.pow(2, attempt - 1);
      const jitter = Math.floor(Math.random() * 400);
      await new Promise((r) => setTimeout(r, baseDelay + jitter));
    }
  }
  throw lastError instanceof Error ? lastError : new Error(`${label} failed after retries.`);
}

export interface SilenceInterval {
  startSeconds: number;
  endSeconds: number;
}

export async function getAudioSilenceIntervals(audioPath: string): Promise<SilenceInterval[]> {
  if (!isFfmpegAvailable() || !fs.existsSync(audioPath)) {
    return [];
  }
  try {
    const { stderr } = await execFileAsync(
      'ffmpeg',
      ['-i', audioPath, '-af', 'silencedetect=noise=-35dB:d=0.45', '-f', 'null', '-'],
      { timeout: 60000, maxBuffer: 4 * 1024 * 1024 }
    );
    const intervals: SilenceInterval[] = [];
    let currentStart: number | null = null;
    for (const line of stderr.split(/\r?\n/)) {
      const startMatch = /silence_start:\s*([0-9.]+)/.exec(line);
      if (startMatch) {
        currentStart = Number(startMatch[1]);
        continue;
      }
      const endMatch = /silence_end:\s*([0-9.]+)/.exec(line);
      if (endMatch && currentStart !== null) {
        const endSec = Number(endMatch[1]);
        if (Number.isFinite(endSec) && endSec > currentStart) {
          intervals.push({ startSeconds: currentStart, endSeconds: endSec });
        }
        currentStart = null;
      }
    }
    return intervals;
  } catch {
    return [];
  }
}

export function computeSilenceRatioForRange(
  intervals: SilenceInterval[],
  rangeStart: number,
  rangeEnd: number
): number {
  const dur = Math.max(0.1, rangeEnd - rangeStart);
  let silent = 0;
  for (const iv of intervals) {
    const overlap = Math.min(rangeEnd, iv.endSeconds) - Math.max(rangeStart, iv.startSeconds);
    if (overlap > 0) silent += overlap;
  }
  return Number(Math.max(0, Math.min(1, silent / dur)).toFixed(3));
}

export interface TranscribedSegment {
  startSeconds: number;
  endSeconds: number;
  speaker: string;
  text: string;
  confidence: number | null;
  wordTimings?: WordTiming[] | null;
}

export interface TranscriptionOutput {
  provider: string;
  language: string;
  fullText: string;
  segments: TranscribedSegment[];
}

export function estimateWordTimingsForSegment(
  text: string,
  startSeconds: number,
  endSeconds: number,
  confidence: number | null = null
): WordTiming[] {
  const words = text.trim().split(/\s+/).filter(Boolean);
  if (words.length === 0) return [];
  const totalDur = Math.max(0.2, endSeconds - startSeconds);
  const weights = words.map((w) => Math.max(2, w.replace(/[^a-zA-Z0-9]/g, '').length + 1));
  const totalWeight = weights.reduce((a, b) => a + b, 0) || words.length;

  let cursor = startSeconds;
  return words.map((word, idx) => {
    const sliceDur = (weights[idx] / totalWeight) * totalDur;
    const wStart = Number(cursor.toFixed(2));
    const wEnd = Number(Math.min(endSeconds, cursor + sliceDur).toFixed(2));
    cursor += sliceDur;
    return {
      word,
      startSeconds: wStart,
      endSeconds: Math.max(wStart + 0.05, wEnd),
      confidence,
    };
  });
}

async function splitAudioIntoSegments(
  audioPath: string,
  totalDurationSeconds: number,
  segmentSeconds = 600,
  overlapSeconds = 15
): Promise<Array<{ chunkPath: string; offsetSeconds: number; chunkDuration: number }>> {
  const step = Math.max(60, segmentSeconds - overlapSeconds);
  const batchId = crypto.randomUUID().slice(0, 8);
  const chunks: Array<{ chunkPath: string; offsetSeconds: number; chunkDuration: number }> = [];

  for (let offset = 0; offset < totalDurationSeconds; offset += step) {
    const dur = Math.min(segmentSeconds, totalDurationSeconds - offset);
    if (dur < 1) break;
    const chunkName = `chunk-${batchId}-${chunks.length}.mp3`;
    const chunkPath = path.resolve(AUDIO_DIR, chunkName);
    await execFileAsync(
      'ffmpeg',
      [
        '-y',
        '-ss',
        String(offset.toFixed(2)),
        '-t',
        String(dur.toFixed(2)),
        '-i',
        audioPath,
        '-acodec',
        'libmp3lame',
        '-ar',
        '16000',
        '-ac',
        '1',
        '-b:a',
        '64k',
        chunkPath,
      ],
      { timeout: 60000 }
    );
    if (fs.existsSync(chunkPath) && fs.statSync(chunkPath).size > 0) {
      chunks.push({ chunkPath, offsetSeconds: offset, chunkDuration: dur });
    }
    if (offset + dur >= totalDurationSeconds - 0.5) break;
  }

  return chunks;
}

async function transcribeSingleAudioWithGemini(params: {
  ai: ReturnType<typeof createGeminiClient>;
  audioBuffer: Buffer;
  durationSeconds: number;
  offsetSeconds: number;
  languageHint?: string;
}): Promise<{ text: string; segments: TranscribedSegment[] }> {
  const audioPart = {
    inlineData: {
      mimeType: 'audio/mp3',
      data: params.audioBuffer.toString('base64'),
    },
  };

  const response = await withRetry(
    () =>
      params.ai.models.generateContent({
        model: 'gemini-3.5-transcribe',
        contents: {
          parts: [
            audioPart,
            {
              text: `Transcribe this audio faithfully in ${
                params.languageHint || 'its spoken language'
              }. Do not invent words. Return only the accurate spoken transcript.`,
            },
          ],
        },
      }),
    'gemini-3.5-transcribe'
  );

  const fullText = (response.text ?? '').trim();
  if (!fullText) return { text: '', segments: [] };

  const sentences = fullText
    .split(/(?<=[.!?])\s+/)
    .map((s) => s.trim())
    .filter(Boolean);
  const effectiveDur =
    params.durationSeconds > 1 ? params.durationSeconds : Math.max(10, sentences.length * 3.5);
  const perSentence = sentences.length ? effectiveDur / sentences.length : effectiveDur;

  const segments: TranscribedSegment[] = sentences.map((sentence, idx) => {
    const startSeconds = Number((params.offsetSeconds + idx * perSentence).toFixed(2));
    const endSeconds = Number((params.offsetSeconds + (idx + 1) * perSentence).toFixed(2));
    return {
      startSeconds,
      endSeconds,
      speaker: 'Speaker 1',
      text: sentence,
      confidence: null,
      wordTimings: estimateWordTimingsForSegment(sentence, startSeconds, endSeconds, null),
    };
  });

  return { text: fullText, segments };
}

export async function transcribeAudioFile(params: {
  audioPath: string;
  durationSeconds?: number | null;
  languageHint?: string;
}): Promise<TranscriptionOutput> {
  const deepgramKey = process.env.DEEPGRAM_API_KEY?.trim();
  const audioStat = fs.statSync(params.audioPath);

  if (deepgramKey) {
    const audioBuffer = fs.readFileSync(params.audioPath);
    const response = await withRetry(
      () =>
        fetch(
          'https://api.deepgram.com/v1/listen?model=nova-2&smart_format=true&diarize=true&utterances=true&punctuate=true',
          {
            method: 'POST',
            headers: {
              Authorization: `Token ${deepgramKey}`,
              'Content-Type': 'audio/mpeg',
            },
            body: audioBuffer,
          }
        ),
      'deepgram-transcribe'
    );
    if (!response.ok) {
      const errText = await response.text().catch(() => 'Deepgram API error');
      throw new Error(`Deepgram transcription failed: ${errText}`);
    }
    const json = (await response.json()) as any;
    const alt = json?.results?.channels?.[0]?.alternatives?.[0];
    const fullText = String(alt?.transcript || '').trim();
    if (!fullText) {
      throw new Error('No speech was detected in the uploaded video audio.');
    }

    const allWords: WordTiming[] = Array.isArray(alt?.words)
      ? alt.words.map((w: any) => ({
          word: String(w.punctuated_word || w.word || ''),
          startSeconds: Number(Number(w.start || 0).toFixed(2)),
          endSeconds: Number(Number(w.end || 0).toFixed(2)),
          confidence: typeof w.confidence === 'number' ? Number(w.confidence.toFixed(2)) : null,
        }))
      : [];

    const utterances = Array.isArray(json?.results?.utterances) ? json.results.utterances : [];
    const segments: TranscribedSegment[] = utterances.length
      ? utterances.map((u: any) => {
          const uStart = Number(Number(u.start || 0).toFixed(2));
          const uEnd = Number(Number(u.end || 0).toFixed(2));
          const uttWords = allWords.filter((w) => w.endSeconds >= uStart - 0.05 && w.startSeconds <= uEnd + 0.05);
          const text = String(u.transcript || '').trim();
          return {
            startSeconds: uStart,
            endSeconds: uEnd,
            speaker: `Speaker ${Number(u.speaker ?? 0) + 1}`,
            text,
            confidence: typeof u.confidence === 'number' ? Number(u.confidence.toFixed(2)) : null,
            wordTimings: uttWords.length
              ? uttWords
              : estimateWordTimingsForSegment(text, uStart, uEnd, u.confidence ?? null),
          };
        })
      : [
          {
            startSeconds: 0,
            endSeconds: Number((params.durationSeconds || 30).toFixed(2)),
            speaker: 'Speaker 1',
            text: fullText,
            confidence: typeof alt?.confidence === 'number' ? Number(alt.confidence.toFixed(2)) : null,
            wordTimings: allWords.length
              ? allWords
              : estimateWordTimingsForSegment(fullText, 0, Number((params.durationSeconds || 30).toFixed(2))),
          },
        ];

    return {
      provider: 'deepgram',
      language: params.languageHint || 'en',
      fullText,
      segments,
    };
  }

  // Gemini audio transcription using gemini-3.5-transcribe (with FFmpeg chunking when > 18MB or > 10m)
  const ai = createGeminiClient();
  const estDuration =
    params.durationSeconds && params.durationSeconds > 1
      ? params.durationSeconds
      : Math.max(30, Math.round(audioStat.size / 8000));

  const needsChunking = audioStat.size > 17 * 1024 * 1024 || estDuration > 620;

  if (needsChunking && isFfmpegAvailable()) {
    const chunks = await splitAudioIntoSegments(params.audioPath, estDuration, 600, 15);
    const mergedSegments: TranscribedSegment[] = [];
    const texts: string[] = [];

    try {
      for (const ch of chunks) {
        const buf = fs.readFileSync(ch.chunkPath);
        if (buf.byteLength > 19 * 1024 * 1024) {
          throw new Error('Audio segment still exceeds inline size limit. Configure DEEPGRAM_API_KEY for extreme bitrates.');
        }
        const partRes = await transcribeSingleAudioWithGemini({
          ai,
          audioBuffer: buf,
          durationSeconds: ch.chunkDuration,
          offsetSeconds: ch.offsetSeconds,
          languageHint: params.languageHint,
        });
        if (!partRes.text) continue;

        // Avoid duplicate overlap sentences from preceding 15s overlap window
        const lastEnd = mergedSegments.length ? mergedSegments[mergedSegments.length - 1].endSeconds : -1;
        const freshSegments = partRes.segments.filter((s) => s.startSeconds >= lastEnd - 1.0);
        mergedSegments.push(...(freshSegments.length ? freshSegments : partRes.segments));
        texts.push(partRes.text);
      }
    } finally {
      for (const ch of chunks) {
        if (fs.existsSync(ch.chunkPath)) {
          try {
            fs.unlinkSync(ch.chunkPath);
          } catch {
            // ignore cleanup errors
          }
        }
      }
    }

    const fullText = texts.join(' ').trim();
    if (!fullText || mergedSegments.length === 0) {
      throw new Error('Transcription returned empty text. Ensure the video contains clear spoken audio.');
    }

    return {
      provider: 'gemini-3.5-transcribe-chunked',
      language: params.languageHint || 'en',
      fullText,
      segments: mergedSegments,
    };
  }

  const audioBuffer = fs.readFileSync(params.audioPath);
  if (audioBuffer.byteLength > 18 * 1024 * 1024) {
    throw new Error(
      'Audio file exceeds 18MB inline limit without FFmpeg chunking or DEEPGRAM_API_KEY configured.'
    );
  }

  const single = await transcribeSingleAudioWithGemini({
    ai,
    audioBuffer,
    durationSeconds: estDuration,
    offsetSeconds: 0,
    languageHint: params.languageHint,
  });

  if (!single.text) {
    throw new Error('Transcription returned empty text. Ensure the video contains clear spoken audio or paste a transcript.');
  }

  return {
    provider: 'gemini-3.5-transcribe',
    language: params.languageHint || 'en',
    fullText: single.text,
    segments: single.segments,
  };
}

export const VITALITY_SCORING_VERSION = 'vitality-v2.0';

export const VITALITY_WEIGHTS: Record<
  VitalityMetricKey,
  { weight: number; label: string }
> = {
  hookStrength: { weight: 0.16, label: 'Hook Strength' },
  curiosityGeneration: { weight: 0.12, label: 'Curiosity Generation' },
  emotionalImpact: { weight: 0.11, label: 'Emotional Impact' },
  informationDensity: { weight: 0.1, label: 'Information Density' },
  standaloneClarity: { weight: 0.12, label: 'Standalone Clarity' },
  narrativeCompleteness: { weight: 0.11, label: 'Narrative Completeness' },
  pacing: { weight: 0.1, label: 'Pacing & Dead-Air Control' },
  replayPotential: { weight: 0.08, label: 'Replay Potential' },
  audienceRelevance: { weight: 0.06, label: 'Audience & DNA Relevance' },
  captionVisualQuality: { weight: 0.04, label: 'Caption & Visual Readability' },
};

export interface GeneratedClipCandidate {
  title: string;
  hookLine: string;
  transcriptExcerpt: string;
  contentCategory: string;
  rationale: string;
  suggestedDescription: string;
  targetPlatforms: string[];
  startSeconds: number;
  endSeconds: number;
  vitalityScore: number;
  relevanceScore: number;
  clarityScore: number;
  engagementScore: number;
  speakerInfo: string | null;
  silenceRatio: number | null;
  replayPotential: number | null;
  qualityBreakdown: QualityBreakdown;
  scoringVersion: string;
  analysisModality: 'transcript_only' | 'multimodal';
  confidenceLevel: 'high' | 'medium' | 'low';
  vitalityEvaluation: VitalityEvaluation;
}

export function evaluateVitalityScoreV2(params: {
  title: string;
  hookLine: string;
  transcriptExcerpt: string;
  contentCategory: string;
  startSeconds: number;
  endSeconds: number;
  silenceRatio: number | null;
  replayPotential?: number | null;
  qualityBreakdown: QualityBreakdown;
  creatorDna?: CreatorDnaRecord | null;
}): VitalityEvaluation {
  const clamp = (n: number) => Math.max(0, Math.min(100, Math.round(n)));
  const qb = params.qualityBreakdown;
  const duration = Math.max(1, params.endSeconds - params.startSeconds);
  const words = params.transcriptExcerpt.trim().split(/\s+/).filter(Boolean);
  const wordCount = words.length;
  const wordsPerSec = wordCount / duration;
  const silenceRatio = params.silenceRatio;

  // Compute deterministic scores for all 10 metrics
  const hookScore = clamp(qb.openingStrength);
  const curiosityScore = clamp(qb.curiosity);
  const emotionalScore = clamp(qb.emotionalImpact);
  const infoScore = clamp(qb.informationValue);
  const standaloneScore = clamp(qb.standaloneContext);
  const narrativeScore = clamp(qb.storyCompleteness);

  // Pacing blends editorial pacing score with measured silence ratio & speaking rate
  let pacingScore = clamp(qb.pacing);
  if (silenceRatio !== null) {
    if (silenceRatio > 0.28) {
      pacingScore = clamp(pacingScore - (silenceRatio - 0.22) * 55);
    } else if (silenceRatio <= 0.12) {
      pacingScore = clamp(Math.max(pacingScore, 78));
    }
  }
  if (wordsPerSec < 1.2 && wordCount > 0) {
    pacingScore = clamp(pacingScore - 10);
  }

  const replayScore = clamp(
    params.replayPotential ?? Math.round((curiosityScore + narrativeScore + infoScore) / 3)
  );

  // Audience relevance checks alignment with Creator DNA categories/restrictions
  let audienceScore = clamp(
    Math.round((qb.clarity * 0.4 + qb.informationValue * 0.35 + qb.curiosity * 0.25))
  );
  if (params.creatorDna) {
    const dnaCats = (params.creatorDna.contentCategories || []).map((c) => c.toLowerCase());
    if (dnaCats.length > 0 && dnaCats.some((c) => params.contentCategory.toLowerCase().includes(c))) {
      audienceScore = clamp(audienceScore + 8);
    }
  }

  // Caption & visual readability heuristic (concise lines, clear punctuation, non-wall-of-text density)
  const avgWordLen = wordCount > 0 ? words.join('').length / wordCount : 5;
  let captionVisualScore = clamp(
    Math.round(qb.clarity * 0.75 + (wordsPerSec >= 1.8 && wordsPerSec <= 3.6 ? 22 : 12))
  );
  if (avgWordLen > 6.5 || wordsPerSec > 4.2) {
    captionVisualScore = clamp(captionVisualScore - 16);
  }

  const metricValues: Array<{
    key: VitalityMetricKey;
    score: number;
    explanation: string;
  }> = [
    {
      key: 'hookStrength',
      score: hookScore,
      explanation:
        hookScore >= 80
          ? 'Strong opening hook establishes tension or value immediately.'
          : 'Opening seconds build slowly and could trigger early viewer drop-off.',
    },
    {
      key: 'curiosityGeneration',
      score: curiosityScore,
      explanation:
        curiosityScore >= 78
          ? 'Creates a clear open loop or question that encourages continued watching.'
          : 'Premise resolves too predictably without a compelling open loop.',
    },
    {
      key: 'emotionalImpact',
      score: emotionalScore,
      explanation:
        emotionalScore >= 75
          ? 'Delivery and framing carry clear conviction, surprise, or relatability.'
          : 'Tone reads mostly neutral; stronger emotional stakes could lift retention.',
    },
    {
      key: 'informationDensity',
      score: infoScore,
      explanation:
        infoScore >= 75
          ? 'Delivers concentrated insight without excessive filler.'
          : 'Key takeaway takes too long to surface across this runtime.',
    },
    {
      key: 'standaloneClarity',
      score: standaloneScore,
      explanation:
        standaloneScore >= 78
          ? 'Understandable on its own without prior episode context.'
          : 'References earlier context that new short-form viewers may miss.',
    },
    {
      key: 'narrativeCompleteness',
      score: narrativeScore,
      explanation:
        narrativeScore >= 78
          ? 'Has a clear setup, turn, and satisfying resolution.'
          : 'Conclusion feels abrupt or stops before the core point lands.',
    },
    {
      key: 'pacing',
      score: pacingScore,
      explanation:
        silenceRatio !== null && silenceRatio > 0.25
          ? `Audio scan detected ${Math.round(silenceRatio * 100)}% dead-air silence across the cut.`
          : 'Cadence maintains steady forward momentum.',
    },
    {
      key: 'replayPotential',
      score: replayScore,
      explanation:
        replayScore >= 76
          ? 'Dense insight or memorable framing encourages rewatches or saves.'
          : 'One-pass explanation with limited loop/rewatch incentive.',
    },
    {
      key: 'audienceRelevance',
      score: audienceScore,
      explanation: params.creatorDna?.contentCategories?.length
        ? `Aligned with ${params.creatorDna.contentCategories.slice(0, 2).join(', ')} Creator DNA focus.`
        : 'Evaluated against general short-form audience clarity.',
    },
    {
      key: 'captionVisualQuality',
      score: captionVisualScore,
      explanation:
        captionVisualScore >= 75
          ? 'Phrase cadence maps cleanly into 2–4 word readable captions.'
          : 'Rapid word density or long terms may crowd vertical caption lines.',
    },
  ];

  const metrics: VitalityMetricDetail[] = metricValues.map((mv) => {
    const def = VITALITY_WEIGHTS[mv.key];
    return {
      key: mv.key,
      label: def.label,
      score: mv.score,
      weight: def.weight,
      weightedContribution: Number((mv.score * def.weight).toFixed(2)),
      explanation: mv.explanation,
    };
  });

  const overallScore = clamp(metrics.reduce((acc, m) => acc + m.score * m.weight, 0));

  const strengths: string[] = [];
  const weaknesses: string[] = [];
  const improvements: string[] = [];

  if (hookScore >= 82) {
    strengths.push('Immediate opening line anchors attention in the first 2 seconds.');
    improvements.push('Strong opening, keep this hook.');
  } else if (hookScore < 70) {
    weaknesses.push('Weak or slow opening reduces first-second retention.');
    improvements.push('Remove the first two seconds.');
  }

  if (standaloneScore >= 80) {
    strengths.push('Fully self-contained segment with no missing backstory.');
  } else if (standaloneScore < 72) {
    weaknesses.push('Relies on assumed prior conversation context.');
    improvements.push('The clip needs more context.');
  }

  if (narrativeScore >= 80) {
    strengths.push('Complete arc from premise to clear payoff.');
  } else if (narrativeScore < 72) {
    weaknesses.push('Payoff tapers off before resolving cleanly.');
    improvements.push('The ending feels incomplete.');
  }

  if (curiosityScore > hookScore + 12 && hookScore < 78) {
    improvements.push('The strongest moment occurs earlier.');
  }

  if (silenceRatio !== null && silenceRatio > 0.24) {
    weaknesses.push(`Excessive silence (${Math.round(silenceRatio * 100)}% dead air) slows momentum.`);
    improvements.push('The clip contains excessive silence.');
  } else if (pacingScore >= 80) {
    strengths.push('Tight conversational pacing keeps dead air low.');
  }

  if (captionVisualScore < 68 || wordsPerSec > 4.0) {
    weaknesses.push('Dense rapid phrasing may reduce caption readability on mobile.');
    improvements.push('The captions are difficult to read.');
  }

  if (strengths.length === 0) {
    const topMetric = [...metrics].sort((a, b) => b.score - a.score)[0];
    strengths.push(`${topMetric.label} leads this segment (${topMetric.score}/100).`);
  }
  if (weaknesses.length === 0 && overallScore < 85) {
    const lowMetric = [...metrics].sort((a, b) => a.score - b.score)[0];
    weaknesses.push(`${lowMetric.label} has room to tighten (${lowMetric.score}/100).`);
  }
  if (improvements.length === 0) {
    improvements.push('Trim tight around breath pauses and keep safe-area caption margins enabled.');
  }

  const analysisModality: 'transcript_only' | 'multimodal' =
    silenceRatio !== null && silenceRatio !== undefined ? 'multimodal' : 'transcript_only';
  const confidenceLevel: 'high' | 'medium' | 'low' =
    analysisModality === 'multimodal' && wordCount >= 15
      ? 'high'
      : wordCount >= 12
        ? 'medium'
        : 'low';

  return {
    scoringVersion: VITALITY_SCORING_VERSION,
    analysisModality,
    confidenceLevel,
    overallScore,
    metrics,
    strengths: Array.from(new Set(strengths)),
    weaknesses: Array.from(new Set(weaknesses)),
    improvements: Array.from(new Set(improvements)),
    disclaimer:
      'Content quality evaluation reflects editorial structure, pacing, and clarity—never predicted views, guaranteed virality, or a platform performance forecast.',
  };
}

function getDurationBoundsFromPreset(
  preset: AiDiscoveryConfig['durationPreset'],
  strictness: AiDiscoveryConfig['strictness'],
  totalMediaDuration: number
): { minSec: number; maxSec: number; label: string } {
  const isShortMedia = totalMediaDuration < 18;
  if (isShortMedia) {
    return {
      minSec: Math.max(1.5, Math.min(5, totalMediaDuration * 0.4)),
      maxSec: Math.max(10, totalMediaDuration),
      label: 'Adaptive for short source recording',
    };
  }
  const slack = strictness === 'exploratory' ? 8 : 3;
  switch (preset) {
    case '15-30s':
      return { minSec: Math.max(8, 15 - slack), maxSec: Math.min(90, 30 + slack), label: '15-30s punchy shorts' };
    case '30-45s':
      return { minSec: Math.max(12, 30 - slack), maxSec: Math.min(90, 45 + slack), label: '30-45s balanced shorts' };
    case '45-60s':
      return { minSec: Math.max(20, 45 - slack), maxSec: Math.min(90, 60 + slack), label: '45-60s deep insights' };
    case '60-90s':
      return { minSec: Math.max(30, 60 - slack), maxSec: Math.min(95, 90 + slack), label: '60-90s narrative shorts' };
    default:
      return { minSec: 8, maxSec: 90, label: '8-90s flexible standalone moments' };
  }
}

export function deduplicateOverlappingCandidates<
  T extends { startSeconds: number; endSeconds: number; vitalityScore: number; relevanceScore: number }
>(candidates: T[], overlapThreshold = 0.65): T[] {
  const sorted = [...candidates].sort(
    (a, b) => b.vitalityScore - a.vitalityScore || b.relevanceScore - a.relevanceScore
  );
  const kept: T[] = [];
  for (const cand of sorted) {
    const durA = Math.max(0.5, cand.endSeconds - cand.startSeconds);
    const overlapsExisting = kept.some((existing) => {
      const durB = Math.max(0.5, existing.endSeconds - existing.startSeconds);
      const overlap = Math.min(existing.endSeconds, cand.endSeconds) - Math.max(existing.startSeconds, cand.startSeconds);
      if (overlap <= 0) return false;
      const minDur = Math.min(durA, durB);
      return overlap / minDur > overlapThreshold;
    });
    if (!overlapsExisting) {
      kept.push(cand);
    }
  }
  return kept;
}

interface TranscriptAnalysisWindow {
  windowText: string;
  windowStart: number;
  windowEnd: number;
}

function buildAnalysisWindows(params: {
  transcriptText: string;
  segments?: Array<{ startSeconds: number; endSeconds: number; speaker: string; text: string }>;
  maxDuration: number;
}): TranscriptAnalysisWindow[] {
  const segs = params.segments || [];
  if (segs.length > 0) {
    // Group segments into overlapping ~12 minute (or max 150 segment) windows with 90s overlap
    const windowSpanSec = 720;
    const overlapSec = 90;
    const maxSegsPerWindow = 150;

    if (segs.length <= maxSegsPerWindow && (segs[segs.length - 1].endSeconds - segs[0].startSeconds) <= windowSpanSec) {
      return [
        {
          windowStart: 0,
          windowEnd: params.maxDuration,
          windowText: segs
            .map((s) => `[${s.startSeconds.toFixed(1)}s - ${s.endSeconds.toFixed(1)}s] ${s.speaker}: ${s.text}`)
            .join('\n'),
        },
      ];
    }

    const windows: TranscriptAnalysisWindow[] = [];
    let startIdx = 0;
    while (startIdx < segs.length) {
      const firstSegStart = segs[startIdx].startSeconds;
      const collected: typeof segs = [];
      let idx = startIdx;
      while (idx < segs.length && collected.length < maxSegsPerWindow) {
        const s = segs[idx];
        if (collected.length > 20 && s.endSeconds - firstSegStart > windowSpanSec) break;
        collected.push(s);
        idx++;
      }
      const wStart = collected[0].startSeconds;
      const wEnd = collected[collected.length - 1].endSeconds;
      windows.push({
        windowStart: wStart,
        windowEnd: Math.min(params.maxDuration, wEnd + 2),
        windowText: collected
          .map((s) => `[${s.startSeconds.toFixed(1)}s - ${s.endSeconds.toFixed(1)}s] ${s.speaker}: ${s.text}`)
          .join('\n'),
      });
      if (idx >= segs.length) break;
      // Step forward keeping ~90s overlap
      const targetNextTime = Math.max(firstSegStart + 60, wEnd - overlapSec);
      let nextIdx = idx;
      while (nextIdx > startIdx + 1 && segs[nextIdx - 1].startSeconds >= targetNextTime) {
        nextIdx--;
      }
      startIdx = nextIdx <= startIdx ? idx : nextIdx;
    }
    return windows;
  }

  // Fallback for raw pasted transcripts without segments: split into overlapping ~22,000-char chunks
  const full = params.transcriptText.trim();
  const chunkChars = 22000;
  const overlapChars = 2000;
  if (full.length <= chunkChars) {
    return [{ windowStart: 0, windowEnd: params.maxDuration, windowText: full }];
  }

  const windows: TranscriptAnalysisWindow[] = [];
  let pos = 0;
  while (pos < full.length) {
    const endPos = Math.min(full.length, pos + chunkChars);
    const wStart = Number(((pos / full.length) * params.maxDuration).toFixed(1));
    const wEnd = Number(((endPos / full.length) * params.maxDuration).toFixed(1));
    windows.push({
      windowStart: wStart,
      windowEnd: wEnd,
      windowText: full.slice(pos, endPos),
    });
    if (endPos >= full.length) break;
    pos = Math.max(pos + 1000, endPos - overlapChars);
  }
  return windows;
}

export async function analyzeTranscriptWithCreatorDna(params: {
  projectTitle: string;
  transcriptText: string;
  segments?: Array<{ startSeconds: number; endSeconds: number; speaker: string; text: string }>;
  durationSeconds?: number | null;
  creatorDna: CreatorDnaRecord;
  discoveryConfig?: AiDiscoveryConfig;
  silenceIntervals?: SilenceInterval[];
}): Promise<GeneratedClipCandidate[]> {
  assertWorkspaceAiBudget(params.creatorDna.workspaceId);
  const ai = createGeminiClient();
  const dnaContext = buildCreatorDnaPromptContext(params.creatorDna);
  const maxDuration = params.durationSeconds && params.durationSeconds > 5 ? params.durationSeconds : 600;
  const cfg = params.discoveryConfig || {};
  const maxClips = Math.max(1, Math.min(20, Number(cfg.maxClips) || 15));
  const strictness = cfg.strictness || 'strict';
  const durationBounds = getDurationBoundsFromPreset(cfg.durationPreset, strictness, maxDuration);

  const windows = buildAnalysisWindows({
    transcriptText: params.transcriptText,
    segments: params.segments,
    maxDuration,
  });

  const avoidSet = (params.creatorDna.wordsToAvoid || []).map((w) => w.trim().toLowerCase()).filter(Boolean);
  const clamp100 = (n: unknown) => Math.max(0, Math.min(100, Math.round(Number(n) || 70)));
  const rawCandidates: GeneratedClipCandidate[] = [];

  for (let wIdx = 0; wIdx < windows.length; wIdx++) {
    const win = windows[wIdx];
    const perWindowLimit = windows.length > 1 ? Math.max(4, Math.min(10, Math.ceil((maxClips * 1.4) / windows.length))) : maxClips;

    const prompt = `
You are LOOP's AI Content Intelligence Engine (${VITALITY_SCORING_VERSION}).
Analyze the following transcript window (${wIdx + 1}/${windows.length}) and select high-value, standalone short-form clip candidates tailored to the Creator DNA.

Project Title: ${params.projectTitle}
Actual Source Media Duration (seconds): ${maxDuration.toFixed(1)}
Current Window Range: ${win.windowStart.toFixed(1)}s – ${win.windowEnd.toFixed(1)}s
Target Duration Preference: ${durationBounds.label} (${durationBounds.minSec.toFixed(0)}s – ${durationBounds.maxSec.toFixed(0)}s)
Selection Strictness: ${strictness}
${cfg.contentCategory ? `Requested Category Focus: ${cfg.contentCategory}` : ''}
${cfg.styleMode ? `Requested Style Tone: ${cfg.styleMode}` : ''}
Target Clip Budget for this window: up to ${perWindowLimit} genuinely strong clips

CREATOR DNA PROFILE:
${dnaContext}

TIMESTAMPED TRANSCRIPT WINDOW:
${win.windowText}

INSTRUCTIONS & QUALITY RULES:
1. Identify ONLY genuinely strong, standalone moments (up to ${perWindowLimit}). Never pad or invent weak moments.
2. Analyze across: compelling hooks, strong opinions, counter-intuitive insights, emotional intensity, Q&A clarity, storytelling arcs, humor, and actionable takeaways.
3. CONTEXT VALIDATION — Reject any clip that:
   - starts mid-sentence or mid-thought,
   - ends abruptly before the point resolves,
   - depends heavily on unseen earlier context,
   - falls outside ${durationBounds.minSec.toFixed(1)}s to ${durationBounds.maxSec.toFixed(1)}s (unless the full source is shorter),
   - duplicates another moment in the same window.
4. TIMESTAMPS: All startSeconds and endSeconds MUST fall strictly within ${win.windowStart.toFixed(1)} and ${win.windowEnd.toFixed(1)}.
5. SCORING (0-100 integers):
   - Score all 8 qualityBreakdown dimensions: openingStrength, curiosity, emotionalImpact, clarity, storyCompleteness, informationValue, standaloneContext, pacing.
   - Provide clarityScore, engagementScore, replayPotential (0-100 likelihood viewers rewatch or share), and vitalityScore (0-100 content quality strength — never predict views or promise virality).
   - Provide speakerInfo (e.g., "Speaker 1" or "Host + Guest").
6. Never include words in "Strictly Avoid Words" (${avoidSet.join(', ') || 'none'}) and follow "Content Restrictions".
`.trim();

    const aiStartMs = Date.now();
    let response;
    try {
      response = await withRetry(
        () =>
          ai.models.generateContent({
            model: 'gemini-4-hydrogen',
            contents: prompt,
            config: {
              systemInstruction:
                'You are a precision editorial video intelligence system. Return strictly valid JSON matching the schema.',
              responseMimeType: 'application/json',
              responseSchema: {
                type: Type.ARRAY,
                items: {
                  type: Type.OBJECT,
                  properties: {
                    title: { type: Type.STRING },
                    hookLine: { type: Type.STRING },
                    transcriptExcerpt: { type: Type.STRING },
                    contentCategory: { type: Type.STRING },
                    rationale: { type: Type.STRING },
                    suggestedDescription: { type: Type.STRING },
                    speakerInfo: { type: Type.STRING },
                    targetPlatforms: {
                      type: Type.ARRAY,
                      items: { type: Type.STRING },
                    },
                    startSeconds: { type: Type.NUMBER },
                    endSeconds: { type: Type.NUMBER },
                    vitalityScore: { type: Type.INTEGER },
                    clarityScore: { type: Type.INTEGER },
                    engagementScore: { type: Type.INTEGER },
                    replayPotential: { type: Type.INTEGER },
                    qualityBreakdown: {
                      type: Type.OBJECT,
                      properties: {
                        openingStrength: { type: Type.INTEGER },
                        curiosity: { type: Type.INTEGER },
                        emotionalImpact: { type: Type.INTEGER },
                        clarity: { type: Type.INTEGER },
                        storyCompleteness: { type: Type.INTEGER },
                        informationValue: { type: Type.INTEGER },
                        standaloneContext: { type: Type.INTEGER },
                        pacing: { type: Type.INTEGER },
                      },
                      required: [
                        'openingStrength',
                        'curiosity',
                        'emotionalImpact',
                        'clarity',
                        'storyCompleteness',
                        'informationValue',
                        'standaloneContext',
                        'pacing',
                      ],
                    },
                  },
                  required: [
                    'title',
                    'hookLine',
                    'transcriptExcerpt',
                    'contentCategory',
                    'rationale',
                    'suggestedDescription',
                    'targetPlatforms',
                    'startSeconds',
                    'endSeconds',
                    'vitalityScore',
                    'clarityScore',
                    'engagementScore',
                    'qualityBreakdown',
                  ],
                },
              },
            },
          }),
        `gemini-4-hydrogen-window-${wIdx}`
      );
    } catch (aiErr: any) {
      incrementFailureCounter('ai');
      recordAiUsage({
        workspaceId: params.creatorDna.workspaceId,
        userId: params.creatorDna.userId,
        operation: 'clip_discovery',
        provider: 'gemini',
        model: 'gemini-4-hydrogen',
        durationMs: Date.now() - aiStartMs,
        status: 'failed',
        errorCategory: aiErr?.message || 'ai_error',
      });
      throw aiErr;
    }

    const rawText = (response.text ?? '[]').trim();
    const usageMeta = (response as any)?.usageMetadata;
    recordAiUsage({
      workspaceId: params.creatorDna.workspaceId,
      userId: params.creatorDna.userId,
      operation: 'clip_discovery',
      provider: 'gemini',
      model: 'gemini-4-hydrogen',
      inputTokens: Number(usageMeta?.promptTokenCount || Math.round(prompt.length / 4)),
      outputTokens: Number(usageMeta?.candidatesTokenCount || Math.round(rawText.length / 4)),
      durationMs: Date.now() - aiStartMs,
      status: 'completed',
    });
    logStructuredEvent({
      event: 'ai.clip_discovery_window',
      workspaceId: params.creatorDna.workspaceId,
      userId: params.creatorDna.userId,
      durationMs: Date.now() - aiStartMs,
      metadata: { windowIndex: wIdx },
    });

    let parsed: any[];
    try {
      parsed = JSON.parse(rawText);
    } catch {
      if (windows.length > 1) continue;
      incrementFailureCounter('ai');
      throw new Error('AI response could not be parsed as valid JSON. Retry analysis.');
    }
    if (!Array.isArray(parsed)) continue;

    for (const item of parsed) {
      const start = Math.max(0, Number(item.startSeconds) || 0);
      const end = Math.min(maxDuration, Number(item.endSeconds) || Math.min(maxDuration, start + 25));
      const clipLen = end - start;
      const minAllowed = maxDuration < 15 ? 1.5 : Math.max(3.5, durationBounds.minSec * 0.65);
      if (start >= maxDuration - 0.5 || clipLen < minAllowed) continue;

      const textCombined = `${item.title || ''} ${item.hookLine || ''} ${item.transcriptExcerpt || ''}`.toLowerCase();
      if (avoidSet.length > 0 && avoidSet.some((bad) => textCombined.includes(bad))) {
        continue;
      }

      const qb: QualityBreakdown = {
        openingStrength: clamp100(item.qualityBreakdown?.openingStrength),
        curiosity: clamp100(item.qualityBreakdown?.curiosity),
        emotionalImpact: clamp100(item.qualityBreakdown?.emotionalImpact),
        clarity: clamp100(item.qualityBreakdown?.clarity),
        storyCompleteness: clamp100(item.qualityBreakdown?.storyCompleteness),
        informationValue: clamp100(item.qualityBreakdown?.informationValue),
        standaloneContext: clamp100(item.qualityBreakdown?.standaloneContext),
        pacing: clamp100(item.qualityBreakdown?.pacing),
      };

      const avgScore = Math.round(
        (qb.openingStrength +
          qb.curiosity +
          qb.emotionalImpact +
          qb.clarity +
          qb.storyCompleteness +
          qb.informationValue +
          qb.standaloneContext +
          qb.pacing) /
          8
      );

      const silenceRatio =
        params.silenceIntervals && params.silenceIntervals.length > 0
          ? computeSilenceRatioForRange(params.silenceIntervals, start, end)
          : null;

      const replayPotential = clamp100(
        item.replayPotential ?? Math.round((qb.curiosity + qb.storyCompleteness + qb.informationValue) / 3)
      );

      const contentCategory = String(
        item.contentCategory || cfg.contentCategory || params.creatorDna.contentCategories[0] || 'General'
      ).slice(0, 60);

      const vitalityEvaluation = evaluateVitalityScoreV2({
        title: String(item.title || 'Untitled Moment').slice(0, 120),
        hookLine: String(item.hookLine || '').slice(0, 240),
        transcriptExcerpt: String(item.transcriptExcerpt || '').slice(0, 1200),
        contentCategory,
        startSeconds: Number(start.toFixed(1)),
        endSeconds: Number(end.toFixed(1)),
        silenceRatio,
        replayPotential,
        qualityBreakdown: qb,
        creatorDna: params.creatorDna,
      });

      rawCandidates.push({
        title: String(item.title || 'Untitled Moment').slice(0, 120),
        hookLine: String(item.hookLine || '').slice(0, 240),
        transcriptExcerpt: String(item.transcriptExcerpt || '').slice(0, 1200),
        contentCategory,
        rationale: String(item.rationale || '').slice(0, 600),
        suggestedDescription: String(item.suggestedDescription || '').slice(0, 600),
        targetPlatforms: Array.isArray(item.targetPlatforms)
          ? item.targetPlatforms.slice(0, 5).map(String)
          : params.creatorDna.targetPlatforms.slice(0, 3),
        startSeconds: Number(start.toFixed(1)),
        endSeconds: Number(end.toFixed(1)),
        vitalityScore: vitalityEvaluation.overallScore,
        relevanceScore: avgScore,
        clarityScore: clamp100(item.clarityScore ?? qb.clarity),
        engagementScore: clamp100(item.engagementScore ?? qb.curiosity),
        speakerInfo: item.speakerInfo ? String(item.speakerInfo).slice(0, 80) : null,
        silenceRatio,
        replayPotential,
        qualityBreakdown: qb,
        scoringVersion: vitalityEvaluation.scoringVersion,
        analysisModality: vitalityEvaluation.analysisModality,
        confidenceLevel: vitalityEvaluation.confidenceLevel,
        vitalityEvaluation,
      });
    }
  }

  const deduped = deduplicateOverlappingCandidates(rawCandidates, 0.65).slice(0, maxClips);
  if (deduped.length === 0) {
    throw new Error('AI found no valid standalone clip moments matching your Creator DNA criteria.');
  }

  return deduped;
}

export async function improveClipCandidateWithAi(params: {
  candidate: {
    title: string;
    hookLine: string;
    transcriptExcerpt: string;
    contentCategory: string;
    startSeconds: number;
    endSeconds: number;
    silenceRatio: number | null;
    qualityBreakdown: QualityBreakdown;
  };
  improvements: string[];
  segments: Array<{ startSeconds: number; endSeconds: number; text: string }>;
  creatorDna: CreatorDnaRecord;
  maxDurationSeconds: number;
}): Promise<{
  title: string;
  hookLine: string;
  startSeconds: number;
  endSeconds: number;
  qualityBreakdown: QualityBreakdown;
  vitalityEvaluation: VitalityEvaluation;
  appliedActions: string[];
}> {
  let nextStart = params.candidate.startSeconds;
  let nextEnd = params.candidate.endSeconds;
  let nextTitle = params.candidate.title;
  let nextHook = params.candidate.hookLine;
  const nextQb: QualityBreakdown = { ...params.candidate.qualityBreakdown };
  const appliedActions: string[] = [];

  let trimmedOpening = false;
  for (const imp of params.improvements) {
    const low = imp.toLowerCase();
    if (low.includes('first two seconds') && nextEnd - nextStart > 6) {
      nextStart = Number((nextStart + 2).toFixed(1));
      nextQb.openingStrength = Math.min(96, nextQb.openingStrength + 10);
      trimmedOpening = true;
      appliedActions.push('Trimmed slow opening 2.0s to tighten hook entry.');
    } else if (low.includes('more context')) {
      if (!trimmedOpening && nextStart >= 3) {
        nextStart = Number(Math.max(0, nextStart - 3).toFixed(1));
        nextQb.standaloneContext = Math.min(96, nextQb.standaloneContext + 10);
        appliedActions.push('Expanded lead-in by 3.0s for standalone context.');
      } else if (nextEnd + 3 <= params.maxDurationSeconds) {
        nextEnd = Number(Math.min(params.maxDurationSeconds, nextEnd + 3).toFixed(1));
        nextQb.standaloneContext = Math.min(96, nextQb.standaloneContext + 10);
        appliedActions.push('Extended outro by 3.0s for additional standalone context.');
      }
    } else if (low.includes('ending feels incomplete') && nextEnd + 3 <= params.maxDurationSeconds) {
      nextEnd = Number(Math.min(params.maxDurationSeconds, nextEnd + 3).toFixed(1));
      nextQb.storyCompleteness = Math.min(96, nextQb.storyCompleteness + 9);
      appliedActions.push('Extended outro by 3.0s so the closing thought resolves.');
    } else if (low.includes('strongest moment occurs earlier') && !trimmedOpening && nextStart >= 2) {
      nextStart = Number(Math.max(0, nextStart - 2).toFixed(1));
      nextQb.openingStrength = Math.min(95, nextQb.openingStrength + 8);
      appliedActions.push('Shifted clip start earlier to capture the primary hook.');
    } else if (low.includes('excessive silence')) {
      nextQb.pacing = Math.min(94, nextQb.pacing + 8);
      appliedActions.push('Flagged dead-air speech gating for Studio render.');
    }
  }

  const nearbySegs = params.segments.filter(
    (s) => s.endSeconds >= nextStart - 1 && s.startSeconds <= nextEnd + 1
  );
  const refinedExcerpt = nearbySegs.length
    ? nearbySegs.map((s) => s.text).join(' ').slice(0, 1200)
    : params.candidate.transcriptExcerpt;

  const apiKey = getGeminiApiKey();
  if (apiKey && nearbySegs.length > 0) {
    try {
      const ai = createGeminiClient();
      const res = await withRetry(
        () =>
          ai.models.generateContent({
            model: 'gemini-4-hydrogen',
            contents: `Refine this short-form clip's hookLine and title based on these editorial suggestions: ${params.improvements.join(
              '; '
            )}.
Clip transcript: ${refinedExcerpt}
Creator DNA: ${buildCreatorDnaPromptContext(params.creatorDna)}`,
            config: {
              responseMimeType: 'application/json',
              responseSchema: {
                type: Type.OBJECT,
                properties: {
                  title: { type: Type.STRING },
                  hookLine: { type: Type.STRING },
                },
                required: ['title', 'hookLine'],
              },
            },
          }),
        'gemini-improve-candidate'
      );
      const parsed = JSON.parse((res.text ?? '{}').trim()) as { title?: string; hookLine?: string };
      if (parsed.title) nextTitle = parsed.title.slice(0, 120);
      if (parsed.hookLine) nextHook = parsed.hookLine.slice(0, 240);
      appliedActions.push('Refined title and opening hook with Creator DNA.');
    } catch {
      // keep deterministic boundary refinement if Gemini call fails transiently
    }
  }

  if (appliedActions.length === 0) {
    nextQb.openingStrength = Math.min(95, nextQb.openingStrength + 5);
    appliedActions.push('Re-calibrated boundaries and Vitality breakdown.');
  }

  const vitalityEvaluation = evaluateVitalityScoreV2({
    title: nextTitle,
    hookLine: nextHook,
    transcriptExcerpt: refinedExcerpt,
    contentCategory: params.candidate.contentCategory,
    startSeconds: nextStart,
    endSeconds: nextEnd,
    silenceRatio: params.candidate.silenceRatio,
    qualityBreakdown: nextQb,
    creatorDna: params.creatorDna,
  });

  return {
    title: nextTitle,
    hookLine: nextHook,
    startSeconds: nextStart,
    endSeconds: nextEnd,
    qualityBreakdown: nextQb,
    vitalityEvaluation,
    appliedActions,
  };
}

export function buildSyncedCaptionCuesFromSegments(params: {
  segments: Array<{
    startSeconds: number;
    endSeconds: number;
    text: string;
    wordTimings?: WordTiming[] | null;
  }>;
  clipStartSeconds: number;
  clipEndSeconds: number;
  fallbackText?: string;
}): CaptionCue[] {
  const clipDuration = Math.max(1.5, params.clipEndSeconds - params.clipStartSeconds);
  const overlapping = params.segments
    .filter((s) => s.endSeconds > params.clipStartSeconds && s.startSeconds < params.clipEndSeconds && s.text.trim())
    .sort((a, b) => a.startSeconds - b.startSeconds);

  const cues: CaptionCue[] = [];
  const pickHighlight = (words: string[]) => {
    const candidate = words.find((w) => w.replace(/[^a-zA-Z0-9]/g, '').length >= 4) || words[0];
    return candidate ? [candidate.replace(/[^a-zA-Z0-9'-]/g, '')] : [];
  };

  // Prefer word-level timings when segments carry them
  const collectedWords: WordTiming[] = [];
  for (const seg of overlapping) {
    if (Array.isArray(seg.wordTimings) && seg.wordTimings.length > 0) {
      for (const wt of seg.wordTimings) {
        if (wt.endSeconds > params.clipStartSeconds && wt.startSeconds < params.clipEndSeconds && wt.word.trim()) {
          const relStart = Number(Math.max(0, wt.startSeconds - params.clipStartSeconds).toFixed(2));
          const relEnd = Number(Math.min(clipDuration, Math.max(relStart + 0.08, wt.endSeconds - params.clipStartSeconds)).toFixed(2));
          collectedWords.push({
            word: wt.word.trim(),
            startSeconds: relStart,
            endSeconds: relEnd,
            confidence: wt.confidence ?? null,
          });
        }
      }
    }
  }

  if (collectedWords.length > 0) {
    const chunkSize = 4;
    for (let i = 0; i < collectedWords.length; i += chunkSize) {
      const slice = collectedWords.slice(i, i + chunkSize);
      const start = slice[0].startSeconds;
      const end = Math.max(start + 0.25, slice[slice.length - 1].endSeconds);
      const wordsText = slice.map((w) => w.word);
      cues.push({
        id: crypto.randomUUID(),
        startSeconds: start,
        endSeconds: Number(Math.min(clipDuration, end).toFixed(2)),
        text: wordsText.join(' '),
        highlightWords: wordsText.length > 1 ? pickHighlight(wordsText) : [],
        wordTimings: slice,
      });
    }
    if (cues.length > 0) return cues;
  }

  if (overlapping.length > 0) {
    for (const seg of overlapping) {
      const relStart = Math.max(0, seg.startSeconds - params.clipStartSeconds);
      const relEnd = Math.min(clipDuration, seg.endSeconds - params.clipStartSeconds);
      const segDur = Math.max(0.5, relEnd - relStart);
      const words = seg.text.trim().split(/\s+/).filter(Boolean);
      if (!words.length) continue;

      const chunkSize = 4;
      const numChunks = Math.ceil(words.length / chunkSize);
      const chunkDur = segDur / numChunks;
      for (let i = 0; i < numChunks; i++) {
        const slice = words.slice(i * chunkSize, (i + 1) * chunkSize);
        const start = Number((relStart + i * chunkDur).toFixed(2));
        const end = Number(Math.min(clipDuration, relStart + (i + 1) * chunkDur).toFixed(2));
        if (end - start < 0.25) continue;
        cues.push({
          id: crypto.randomUUID(),
          startSeconds: start,
          endSeconds: end,
          text: slice.join(' '),
          highlightWords: slice.length > 1 ? pickHighlight(slice) : [],
          wordTimings: estimateWordTimingsForSegment(slice.join(' '), start, end),
        });
      }
    }
  }

  if (cues.length === 0 && params.fallbackText?.trim()) {
    const words = params.fallbackText.trim().split(/\s+/).filter(Boolean);
    const chunkSize = 4;
    const numChunks = Math.ceil(words.length / chunkSize);
    const step = clipDuration / Math.max(1, numChunks);
    for (let i = 0; i < numChunks; i++) {
      const slice = words.slice(i * chunkSize, (i + 1) * chunkSize);
      const start = Number((i * step).toFixed(2));
      const end = Number(Math.min(clipDuration, (i + 1) * step).toFixed(2));
      cues.push({
        id: crypto.randomUUID(),
        startSeconds: start,
        endSeconds: end,
        text: slice.join(' '),
        highlightWords: slice.length > 1 ? pickHighlight(slice) : [],
        wordTimings: estimateWordTimingsForSegment(slice.join(' '), start, end),
      });
    }
  }

  return cues;
}

export async function generateBrollSuggestionsForClip(params: {
  clip: ClipRecord;
  creatorDna: CreatorDnaRecord;
}): Promise<StudioEditConfig['brollSuggestions']> {
  const ai = createGeminiClient();
  const duration = Math.max(5, params.clip.endSeconds - params.clip.startSeconds);

  const response = await withRetry(
    () =>
      ai.models.generateContent({
        model: 'gemini-4-hydrogen',
        contents: `Suggest 2 to 4 contextual B-roll visual cutaway ideas for a ${duration.toFixed(
          1
        )}s short-form video clip.
Title: ${params.clip.title}
Description/Transcript: ${params.clip.description}
Creative Style: ${params.creatorDna.creativeStyle || 'Educational'}
Categories: ${params.creatorDna.contentCategories.join(', ') || 'General'}

Keep timestamps relative to the clip (0 to ${duration.toFixed(1)} seconds). Suggest real-world stock or user-filmed cutaways—never misleading footage.`,
        config: {
          responseMimeType: 'application/json',
          responseSchema: {
            type: Type.ARRAY,
            items: {
              type: Type.OBJECT,
              properties: {
                timestampSeconds: { type: Type.NUMBER },
                durationSeconds: { type: Type.NUMBER },
                query: { type: Type.STRING },
                reason: { type: Type.STRING },
              },
              required: ['timestampSeconds', 'durationSeconds', 'query', 'reason'],
            },
          },
        },
      }),
    'gemini-4-hydrogen-broll'
  );

  const parsed = JSON.parse((response.text ?? '[]').trim()) as Array<Record<string, any>>;
  return parsed.slice(0, 5).map((item) => ({
    timestampSeconds: Math.max(0, Math.min(duration - 1, Number(item.timestampSeconds) || 0)),
    durationSeconds: Math.max(1.5, Math.min(8, Number(item.durationSeconds) || 3)),
    query: String(item.query || 'Contextual studio visual').slice(0, 120),
    reason: String(item.reason || 'Supports spoken point visually').slice(0, 240),
    attachedAssetName: null,
  }));
}
