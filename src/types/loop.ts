export type JobStatus =
  | 'queued'
  | 'processing'
  | 'completed'
  | 'failed'
  | 'retrying'
  | 'cancelled'
  | 'dead_letter';

export type JobType = 'transcription' | 'ai_clip_analysis' | 'video_render' | 'social_publish';

export type PlanTier = 'free' | 'creator' | 'pro' | 'agency';

export type CreatorType =
  | 'YouTuber'
  | 'Podcaster'
  | 'Educator'
  | 'Influencer'
  | 'Business'
  | 'Content agency'
  | 'Other';

export type ContentCategory =
  | 'Education'
  | 'Entertainment'
  | 'Business'
  | 'Technology'
  | 'Gaming'
  | 'Lifestyle'
  | 'Fitness'
  | 'Finance'
  | 'Science'
  | 'News'
  | 'Other';

export type CreativeStyle =
  | 'Viral Podcast'
  | 'Educational'
  | 'Cinematic'
  | 'Minimal'
  | 'Energetic'
  | 'Storytelling';

export type SocialPlatform =
  | 'YouTube Shorts'
  | 'Instagram Reels'
  | 'TikTok'
  | 'LinkedIn'
  | 'Facebook Reels';

export type SocialPlatformKey = 'youtube' | 'instagram' | 'tiktok' | 'linkedin' | 'facebook';

export interface UserRecord {
  id: string;
  email: string;
  fullName: string;
  avatarUrl: string | null;
  authProvider: 'email' | 'google';
  emailVerified: boolean;
  createdAt: string;
}

export interface WorkspaceRecord {
  id: string;
  ownerId: string;
  name: string;
  slug: string;
  planTier: PlanTier;
  dataRetentionDays?: number;
}

export interface CreatorProfileRecord {
  id: string;
  userId: string;
  workspaceId: string;
  displayName: string;
  creatorType: string | null;
  onboardingStep: number;
  onboardingCompleted: boolean;
  onboardingCompletedAt: string | null;
}

export interface LearnedCreatorPreferences {
  learnedFromSignals: {
    acceptedCandidates: number;
    dismissedCandidates: number;
    usefulFeedbackCount: number;
    notUsefulFeedbackCount: number;
    studioEditsCount: number;
    trackedPostsCount: number;
  };
  preferredDurationRange: { minSeconds: number; maxSeconds: number } | null;
  preferredPresets: string[];
  preferredAspectRatios: string[];
  preferredCaptionStyles: string[];
  topPerformingCategories: string[];
  avoidedCategories: string[];
  hookNotes: string[];
  lastUpdatedAt: string | null;
}

export interface CreatorDnaRecord {
  id: string;
  userId: string;
  workspaceId: string;
  creatorType: string;
  contentCategories: string[];
  audienceDescription: string;
  targetAgeGroup: string;
  contentLanguage: string;
  targetCountries: string[];
  creativeStyle: string;
  targetPlatforms: string[];
  brandName: string;
  preferredColors: string[];
  captionStyle: string;
  typography: string;
  logoUrl: string | null;
  toneOfVoice: string;
  wordsToAvoid: string[];
  contentRestrictions: string;
  dnaVersion: number;
  preferredDuration?: string;
  publishingFrequency?: string;
  learnedPreferences?: LearnedCreatorPreferences | null;
  learnedAt?: string | null;
  updatedAt: string;
}

export interface AiDiscoveryConfig {
  durationPreset?: '15-30s' | '30-45s' | '45-60s' | '60-90s';
  maxClips?: number;
  contentCategory?: string;
  styleMode?: string;
  strictness?: 'strict' | 'exploratory';
  language?: string;
}

export type UploadSessionStatus =
  | 'created'
  | 'uploading'
  | 'uploaded'
  | 'validating'
  | 'queued'
  | 'processing'
  | 'completed'
  | 'failed'
  | 'cancelled'
  | 'expired';

export interface UploadSessionRecord {
  id: string;
  workspaceId: string;
  userId: string;
  projectId: string | null;
  title: string;
  fileName: string;
  mimeType: string;
  fileSizeBytes: number;
  chunkSizeBytes: number;
  totalChunks: number;
  uploadedChunks: number[];
  bytesUploaded: number;
  contentHash: string | null;
  storageKey: string | null;
  storageProvider: 'local' | 'r2';
  status: UploadSessionStatus;
  errorMessage: string | null;
  discoveryConfig: AiDiscoveryConfig;
  sourceVideoId: string | null;
  rightsConfirmed?: boolean;
  expiresAt: string;
  createdAt: string;
  updatedAt: string;
}

export interface ProjectRecord {
  id: string;
  workspaceId: string;
  userId: string;
  title: string;
  description: string;
  status: 'draft' | 'ingesting' | 'transcribing' | 'analyzing' | 'ready' | 'failed';
  thumbnailUrl?: string | null;
  durationSeconds?: number | null;
  discoveryConfig?: AiDiscoveryConfig;
  createdAt: string;
  updatedAt: string;
  sourceVideoCount?: number;
  clipCount?: number;
  candidateCount?: number;
}

export interface SourceVideoRecord {
  id: string;
  projectId: string;
  fileName: string;
  mimeType: string;
  fileSizeBytes: number;
  durationSeconds: number | null;
  width: number | null;
  height: number | null;
  fps?: number | null;
  videoCodec?: string | null;
  audioCodec?: string | null;
  contentHash?: string | null;
  ingestionState?: string;
  storageProvider?: 'local' | 'r2';
  status: 'uploaded' | 'transcribing' | 'ready' | 'failed';
  rightsConfirmed?: boolean;
  streamUrl: string | null;
  thumbnailUrl: string | null;
  createdAt: string;
}

export interface WordTiming {
  word: string;
  startSeconds: number;
  endSeconds: number;
  confidence?: number | null;
}

export interface TranscriptSegmentRecord {
  id: string;
  segmentIndex: number;
  startSeconds: number;
  endSeconds: number;
  speaker: string;
  text: string;
  confidence?: number | null;
  wordTimings?: WordTiming[] | null;
}

export interface TranscriptRecord {
  id: string;
  sourceVideoId: string | null;
  projectId: string;
  language: string;
  provider: string;
  fullText: string;
  wordCount: number;
  segments: TranscriptSegmentRecord[];
  createdAt: string;
}

export interface QualityBreakdown {
  openingStrength: number;
  curiosity: number;
  emotionalImpact: number;
  clarity: number;
  storyCompleteness: number;
  informationValue: number;
  standaloneContext: number;
  pacing: number;
}

export type VitalityMetricKey =
  | 'hookStrength'
  | 'curiosityGeneration'
  | 'emotionalImpact'
  | 'informationDensity'
  | 'standaloneClarity'
  | 'narrativeCompleteness'
  | 'pacing'
  | 'replayPotential'
  | 'audienceRelevance'
  | 'captionVisualQuality';

export interface VitalityMetricDetail {
  key: VitalityMetricKey;
  label: string;
  score: number;
  weight: number;
  weightedContribution: number;
  explanation: string;
}

export interface VitalityEvaluation {
  scoringVersion: string;
  analysisModality: 'transcript_only' | 'multimodal';
  confidenceLevel: 'high' | 'medium' | 'low';
  overallScore: number;
  metrics: VitalityMetricDetail[];
  strengths: string[];
  weaknesses: string[];
  improvements: string[];
  disclaimer: string;
}

export interface ClipCandidateRecord {
  id: string;
  projectId: string;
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
  speakerInfo?: string | null;
  silenceRatio?: number | null;
  replayPotential?: number | null;
  qualityBreakdown: QualityBreakdown;
  scoringVersion?: string;
  analysisModality?: 'transcript_only' | 'multimodal';
  confidenceLevel?: 'high' | 'medium' | 'low';
  vitalityEvaluation?: VitalityEvaluation;
  creatorFeedback?: 'useful' | 'not_useful' | null;
  creatorFeedbackNote?: string | null;
  creatorFeedbackAt?: string | null;
  status: 'suggested' | 'accepted' | 'dismissed';
  createdAt: string;
}

export type StudioPresetId =
  | 'clean_podcast'
  | 'dynamic_podcast'
  | 'educational'
  | 'documentary'
  | 'cinematic'
  | 'high_energy'
  | 'minimal'
  | 'talking_head'
  | 'viral_podcast';

export interface CaptionCue {
  id: string;
  startSeconds: number;
  endSeconds: number;
  text: string;
  highlightWords: string[];
  wordTimings?: WordTiming[];
}

export interface TextOverlayItem {
  id: string;
  text: string;
  startSeconds: number;
  endSeconds: number;
  position: 'top' | 'middle' | 'bottom';
  color: string;
  fontSize: number;
  bgStyle: 'clean' | 'pill' | 'outline';
}

export interface LicensedMusicTrack {
  id: string;
  title: string;
  mood: string;
  bpm: number;
  durationSeconds: number;
  storageKey: string;
  streamUrl: string;
}

export interface StudioEditConfig {
  preset: StudioPresetId;
  captionMode: 'word' | 'sentence';
  captionFont: string;
  captionSize: number;
  captionPosition: 'bottom' | 'middle' | 'top';
  captionBgStyle: 'clean' | 'pill' | 'outline';
  captionAnimation: 'pop' | 'slide' | 'fade' | 'none';
  brandColor: string;
  highlightColor: string;
  framingFocus: 'center' | 'left' | 'right' | 'auto';
  framingMode?: 'smart_crop' | 'blur_fit' | 'center' | 'left' | 'right';
  cropXOffset?: number;
  cropYOffset?: number;
  dynamicZoom: 'none' | 'subtle' | 'emphasis';
  fps?: 30 | 60;
  transitionStyle?: 'none' | 'fade' | 'punch_in';
  audioGainPercent: number;
  normalizeAudio: boolean;
  fadeAudio: boolean;
  removeSilence?: boolean;
  reduceNoise?: boolean;
  musicStorageKey?: string | null;
  musicFileName?: string | null;
  musicVolumePercent?: number;
  watermarkEnabled: boolean;
  watermarkText?: string;
  safeAreaOverlay?: boolean;
  textOverlays?: TextOverlayItem[];
  captions: CaptionCue[];
  brollSuggestions: Array<{
    timestampSeconds: number;
    durationSeconds: number;
    query: string;
    reason: string;
    attachedAssetName?: string | null;
    attachedStorageKey?: string | null;
  }>;
}

export interface ClipRecord {
  id: string;
  projectId: string;
  candidateId: string | null;
  sourceVideoId: string | null;
  sourceStreamUrl?: string | null;
  title: string;
  description: string;
  startSeconds: number;
  endSeconds: number;
  aspectRatio: '9:16' | '1:1' | '16:9' | '4:5';
  captionStyle: string;
  vitalityScore: number;
  studioConfig: StudioEditConfig;
  outputUrl: string | null;
  status: 'draft' | 'rendering' | 'rendered' | 'failed';
  createdAt: string;
  updatedAt: string;
}

export interface RenderJobRecord {
  id: string;
  workspaceId: string;
  projectId: string | null;
  clipId: string | null;
  jobType: JobType;
  stageLabel: string | null;
  status: JobStatus;
  progress: number;
  attempts: number;
  maxAttempts: number;
  priority?: number;
  idempotencyKey?: string | null;
  nextRunAt?: string | null;
  queuedAt?: string | null;
  waitMs?: number | null;
  processingMs?: number | null;
  workerId?: string | null;
  errorMessage: string | null;
  createdAt: string;
  updatedAt: string;
  completedAt: string | null;
}

export interface DeadLetterJobRecord {
  id: string;
  originalJobId: string;
  workspaceId: string;
  projectId: string | null;
  clipId: string | null;
  jobType: JobType;
  attempts: number;
  errorMessage: string;
  payload: string;
  failedAt: string;
  requeuedAt: string | null;
}

export interface PlatformCapabilitySpec {
  platform: SocialPlatformKey;
  displayName: string;
  oauthConfigured: boolean;
  approvalStatus: 'approved' | 'pending_app_review' | 'oauth_unconfigured';
  publishSupported: boolean;
  scheduledPublishSupported: boolean;
  customThumbnailSupported: boolean;
  pkceRequired: boolean;
  maxDurationSeconds: number;
  maxFileSizeBytes: number;
  supportedAspectRatios: Array<'9:16' | '1:1' | '16:9' | '4:5'>;
  titleMaxChars: number;
  descriptionMaxChars: number;
  hashtagLimit: number;
  notes: string;
}

export interface SocialAccountRecord {
  id: string;
  workspaceId: string;
  platform: SocialPlatformKey;
  accountHandle: string;
  accountName: string;
  externalAccountId: string;
  connectionStatus: 'connected' | 'expired' | 'permission_denied' | 'disconnected' | 'pending_approval';
  scopes: string[];
  tokenExpiresAt: string | null;
  lastError: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface ScheduledPostRecord {
  id: string;
  workspaceId: string;
  clipId: string;
  clipTitle?: string;
  socialAccountId: string;
  accountHandle?: string;
  platform: SocialPlatformKey;
  title: string;
  description: string;
  hashtags: string;
  caption: string;
  scheduledFor: string;
  status: 'draft' | 'scheduled' | 'publishing' | 'published' | 'failed' | 'manual_export' | 'cancelled';
  idempotencyKey: string | null;
  attempts: number;
  maxAttempts: number;
  lastError: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface PublishedPostRecord {
  id: string;
  workspaceId: string;
  scheduledPostId: string | null;
  clipId: string;
  clipTitle?: string;
  socialAccountId: string;
  platform: SocialPlatformKey;
  externalPostId: string;
  permalink: string | null;
  publishedAt: string;
}

export interface PlanEntitlementDefinition {
  tier: PlanTier;
  name: string;
  monthlyPriceUsd: number;
  sourceHoursPerMonth: number;
  aiCandidatesPerMonth: number;
  renderedClipsPerMonth: number;
  downloadedExportsPerMonth: number;
  maxConnectedAccounts: number;
  maxWorkspaces: number;
  storageQuotaBytes: number;
  maxFileSizeBytes: number;
  maxDurationSeconds: number;
  scheduledPublishingAllowed: boolean;
  autopilotAllowed: boolean;
  advancedAnalytics: boolean;
  priorityRendering: boolean;
  summary: string;
  features: string[];
}

export interface BillingInvoiceRecord {
  id: string;
  workspaceId: string;
  stripeInvoiceId: string;
  status: string;
  amountPaidCents: number;
  amountDueCents: number;
  currency: string;
  invoicePdfUrl: string | null;
  hostedInvoiceUrl: string | null;
  periodStart: string | null;
  periodEnd: string | null;
  createdAt: string;
}

export interface UsageLedgerEntry {
  id: string;
  workspaceId: string;
  userId: string;
  metricName: string;
  quantity: number;
  periodMonth: string;
  referenceId: string | null;
  description: string | null;
  createdAt: string;
}

export interface EntitlementStatePayload {
  plan: PlanEntitlementDefinition;
  subscription: {
    planTier: PlanTier;
    status: string;
    cancelAtPeriodEnd: boolean;
    currentPeriodStart: string | null;
    currentPeriodEnd: string | null;
    gracePeriodEndsAt: string | null;
    stripeCustomerId: string | null;
  };
  periodMonth: string;
  resetDate: string;
  stripeMode: 'test' | 'live' | 'unconfigured';
  usage: {
    sourceMinutes: number;
    sourceHours: number;
    aiCandidates: number;
    aiAnalyses: number;
    renderedClips: number;
    downloadedExports: number;
    connectedAccounts: number;
    workspacesCount: number;
    storageBytes: number;
    priorityRenders: number;
    autopilotRuns?: number;
  };
  warnings: Array<{
    metric: string;
    label: string;
    percent: number;
    reached: boolean;
  }>;
  allPlans: PlanEntitlementDefinition[];
  stripeConfigured: boolean;
}

export interface AutopilotRulesConfig {
  monthlyProcessingLimitMinutes: number;
  weeklyContentTarget: number;
  maxPostsPerDay: number;
  permittedDays: string[];
  timeWindowStart: string;
  timeWindowEnd: string;
  selectedPlatforms: SocialPlatformKey[];
  preferredPreset: StudioPresetId;
  excludedCategories: string[];
  excludedTopics: string[];
  minRelevanceScore: number;
  requireApproval: boolean;
}

export type MetricStatus =
  | 'actual_zero'
  | 'unavailable'
  | 'pending_sync'
  | 'permission_denied'
  | 'api_error'
  | 'expired_data';

export interface TrackedMetric {
  value: number | null;
  status: MetricStatus;
  lastSyncedAt: string | null;
  note?: string;
}

export interface PlatformAnalyticsStatus {
  platform: SocialPlatformKey;
  status: MetricStatus;
  lastSyncedAt: string | null;
  errorMessage: string | null;
}

export interface AnalyticsOverviewPayload {
  hasLiveMetrics: boolean;
  videosProcessedCount: number;
  shortsGeneratedCount: number;
  publishedPostCount: number;
  scheduledPostCount: number;
  draftPostCount: number;
  failedPostCount: number;
  metrics: {
    views: number | null;
    likes: number | null;
    comments: number | null;
    shares: number | null;
    saves: number | null;
    engagementRate: number | null;
    avgViewsPerPost: number | null;
    watchTimeMinutes: number | null;
    avgRetentionPct: number | null;
  };
  metricStates: {
    views: TrackedMetric;
    likes: TrackedMetric;
    comments: TrackedMetric;
    shares: TrackedMetric;
    saves: TrackedMetric;
    engagementRate: TrackedMetric;
    avgViewsPerPost: TrackedMetric;
    watchTimeMinutes: TrackedMetric;
  };
  platformStatuses: PlatformAnalyticsStatus[];
  platformBreakdown: Array<{
    platform: string;
    publishedCount: number;
    scheduledCount: number;
    failedCount: number;
    views: number | null;
    likes: number | null;
    comments: number | null;
    shares: number | null;
    saves: number | null;
    metricStatus: MetricStatus;
    lastSyncedAt: string | null;
    statusNote: string;
  }>;
  clipPerformance: Array<{
    clipId: string;
    title: string;
    platform: string;
    publishedAt: string;
    permalink: string | null;
    vitalityScore: number;
    views: number | null;
    likes: number | null;
    comments: number | null;
    shares: number | null;
    saves: number | null;
    metricStatus: MetricStatus;
  }>;
  bestPerformingContent: Array<{
    clipId: string;
    title: string;
    platform: string;
    views: number;
    likes: number;
    vitalityScore: number;
    permalink: string | null;
  }>;
  publishingFrequency: Array<{
    weekLabel: string;
    publishedCount: number;
    scheduledCount: number;
  }>;
  trends: Array<{
    date: string;
    views: number;
    likes: number;
    comments: number;
    shares: number;
  }>;
  vitalityCorrelation: Array<{
    bucketLabel: string;
    clipCount: number;
    avgVitalityScore: number;
    avgViews: number | null;
    avgEngagementRate: number | null;
  }>;
  learningLoop: {
    sufficientData: boolean;
    minimumRequiredPosts: number;
    trackedPosts: number;
    statusMessage: string;
    insights: {
      strongestHooks: string[];
      effectiveCategories: string[];
      bestDurations: string[];
      editingStyleNotes: string[];
      publishingWindows: string[];
    } | null;
  };
}

export interface NotificationRecord {
  id: string;
  title: string;
  message: string;
  category: 'system' | 'render' | 'ai' | 'distribution' | 'billing';
  readAt: string | null;
  createdAt: string;
}

export interface IntegrationCapability {
  key: string;
  name: string;
  category: 'ai' | 'media' | 'auth' | 'storage' | 'billing' | 'social' | 'email';
  configured: boolean;
  provider: string;
  statusLabel: string;
  detail: string;
  requiredEnvVars: string[];
}

export interface AuthSessionPayload {
  user: UserRecord;
  workspace: WorkspaceRecord;
  workspaces: WorkspaceRecord[];
  profile: CreatorProfileRecord;
  creatorDna: CreatorDnaRecord;
}

export interface SessionRecord {
  id: string;
  workspaceId: string;
  userAgent: string;
  ipAddress: string;
  isCurrent: boolean;
  expiresAt: string;
  createdAt: string;
}

export interface PrivacyExportBundle {
  exportedAt: string;
  schemaVersion: string;
  user: UserRecord;
  workspace: WorkspaceRecord & { dataRetentionDays: number };
  creatorProfile: CreatorProfileRecord | null;
  creatorDna: CreatorDnaRecord | null;
  projects: Array<Record<string, unknown>>;
  sourceVideos: Array<Record<string, unknown>>;
  clips: Array<Record<string, unknown>>;
  scheduledPosts: Array<Record<string, unknown>>;
  publishedPosts: Array<Record<string, unknown>>;
  connectedSocialAccounts: Array<{
    id: string;
    platform: string;
    accountHandle: string;
    accountName: string;
    connectionStatus: string;
    scopes: string;
    updatedAt: string;
  }>;
  notifications: NotificationRecord[];
  retentionPolicyNote: string;
}

export interface CopyrightComplaintRecord {
  id: string;
  reporterName: string;
  reporterEmail: string;
  targetUrlOrId: string;
  workDescription: string;
  goodFaithAttested: boolean;
  status: string;
  createdAt: string;
}

export interface ClipVariationRecord {
  id: string;
  clipId: string;
  workspaceId: string;
  projectId: string;
  versionLabel: string;
  hookLine: string;
  title: string;
  description: string;
  captionStyle: string;
  editingIntensity: 'clean' | 'balanced' | 'dynamic';
  targetPlatform: string;
  aspectRatio: '9:16' | '1:1' | '16:9' | '4:5';
  framingMode: 'smart_crop' | 'blur_fit' | 'center' | 'left' | 'right';
  highlightColor: string;
  studioConfig: StudioEditConfig;
  rationale: string;
  isSelected: boolean;
  createdAt: string;
}

export interface CoachRecommendationRecord {
  id: string;
  workspaceId: string;
  questionKey:
    | 'working_now'
    | 'make_next'
    | 'best_hooks'
    | 'ideal_duration'
    | 'best_platforms'
    | 'cadence'
    | 'dna_alignment';
  category: string;
  title: string;
  observedEvidence: string;
  aiHypothesis: string;
  dataBasis: string;
  recommendedAction: string;
  suggestedProjectTitle: string;
  suggestedDiscoveryConfig: AiDiscoveryConfig;
  status: 'active' | 'acted' | 'dismissed';
  createdProjectId: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface SystemAlertRecord {
  id: string;
  workspaceId: string | null;
  severity: 'info' | 'warning' | 'critical';
  category: string;
  title: string;
  message: string;
  resolvedAt: string | null;
  createdAt: string;
}

export interface AiUsageSummary {
  workspaceDailyCostUsd: number;
  workspaceDailyLimitUsd: number;
  workspaceTotalCostUsd: number;
  workspaceTotalCalls: number;
  recentLogs: Array<{
    id: string;
    operation: string;
    provider: string;
    model: string;
    inputTokens: number;
    outputTokens: number;
    estimatedCostUsd: number;
    durationMs: number;
    status: string;
    createdAt: string;
  }>;
}

export interface OpsHealthSnapshot {
  status: 'healthy' | 'degraded';
  checkedAt: string;
  uptimeSeconds: number;
  database: {
    ok: boolean;
    latencyMs: number;
  };
  queue: {
    queued: number;
    processing: number;
    retrying: number;
    deadLetter: number;
    activeWorkers: number;
    maxRenderConcurrency: number;
  };
  httpMetrics: {
    totalRequests: number;
    status4xx: number;
    status5xx: number;
    avgLatencyMs: number;
    p95LatencyMs: number;
  };
  failureCounters: Record<string, number>;
  storage: {
    uploadsBytes: number;
    backupsCount: number;
    lastBackupVerifiedAt: string | null;
    lastBackupIntegrityOk: boolean | null;
    lastBackupSizeBytes: number | null;
  };
  aiUsage: AiUsageSummary;
  alerts: SystemAlertRecord[];
}
