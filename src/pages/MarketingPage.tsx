import React, { useState } from 'react';
import { motion } from 'motion/react';
import {
  ArrowRight,
  ChevronDown,
  Film,
  Layers,
  Play,
  Scissors,
  Sliders,
  Sparkles,
  TrendingUp,
  Upload,
} from 'lucide-react';
import { useAuth } from '../context/AuthContext.tsx';
import { GlassButton, GlassSurface, LoopWordmark } from '../components/ui/Glass.tsx';

export type AppRoute =
  | '/'
  | '/auth/login'
  | '/auth/register'
  | '/auth/forgot-password'
  | '/auth/reset-password'
  | '/auth/verify'
  | '/onboarding'
  | '/app'
  | '/app/studio'
  | '/app/calendar'
  | '/app/analytics'
  | '/app/media'
  | '/app/creator-dna'
  | '/app/accounts'
  | '/app/autopilot'
  | '/app/billing'
  | '/app/settings'
  | '/legal';

const PREVIEW_PRESETS = [
  {
    id: 'podcast',
    label: 'Viral Podcast',
    hook: 'Why 90% of creators burn out after episode 12',
    window: '04:18 — 05:02',
    aspect: '9:16 Vertical',
    caption: 'Clean Kinetic · Plus Jakarta Sans',
    platforms: 'YouTube Shorts · TikTok · Instagram Reels',
  },
  {
    id: 'educational',
    label: 'Educational',
    hook: 'Three compounding distribution loops explained in 40 seconds',
    window: '11:04 — 11:46',
    aspect: '9:16 Vertical',
    caption: 'Editorial Lower Third · DM Sans',
    platforms: 'LinkedIn · YouTube Shorts',
  },
  {
    id: 'cinematic',
    label: 'Cinematic',
    hook: 'Inside the sound design behind our documentary opening',
    window: '19:42 — 20:28',
    aspect: '4:5 Portrait',
    caption: 'Minimal Whisper · Plus Jakarta Sans',
    platforms: 'Instagram Reels · Facebook Reels',
  },
];

const FAQS = [
  {
    q: 'How does Creator DNA improve clip selection?',
    a: 'Every project analysis reads your Creator DNA—audience age, tone of voice, preferred editing style, caption typography, target channels, and restricted words—so LOOP selects moments that fit your voice rather than generic viral templates.',
  },
  {
    q: 'What happens during video processing?',
    a: 'Uploads are queued through LOOP’s background worker pipeline with explicit queued, processing, completed, failed, and retry states. FFmpeg trims and formats clips into 9:16, 1:1, 4:5, or 16:9 exports without blocking your workspace.',
  },
  {
    q: 'Does LOOP publish to my social accounts automatically without asking?',
    a: 'No. Social channels only connect after you complete official OAuth authorization, and every scheduled or automated post respects your workspace approval rules and configured credentials.',
  },
  {
    q: 'Can I update my Creator DNA or brand guidelines later?',
    a: 'Yes. Your Creator DNA is versioned in the database and can be updated anytime from the Creator DNA tab inside your workspace.',
  },
];

export function MarketingPage({ onNavigate }: { onNavigate: (route: AppRoute) => void }) {
  const { session } = useAuth();
  const [activePresetId, setActivePresetId] = useState(PREVIEW_PRESETS[0].id);
  const [billingCycle, setBillingCycle] = useState<'monthly' | 'annual'>('monthly');
  const [openFaq, setOpenFaq] = useState<number | null>(0);

  const activePreset = PREVIEW_PRESETS.find((p) => p.id === activePresetId) || PREVIEW_PRESETS[0];

  const primaryAction = () => {
    if (session) {
      onNavigate(session.profile.onboardingCompleted ? '/app' : '/onboarding');
    } else {
      onNavigate('/auth/register');
    }
  };

  return (
    <div className="min-h-screen text-[#173C58]">
      {/* Zone-locked 3-part Top Bar */}
      <header className="sticky top-0 z-40 glass-nav">
        <div className="max-w-[1200px] mx-auto px-6 h-16 flex items-center justify-between gap-8">
          <LoopWordmark onClick={() => onNavigate('/')} />

          <nav className="hidden md:flex items-center gap-7 text-sm font-medium text-[#6F899D]">
            <a href="#how-it-works" className="hover:text-[#173C58] loop-transition whitespace-nowrap shrink-0">
              How it works
            </a>
            <a href="#intelligence" className="hover:text-[#173C58] loop-transition whitespace-nowrap shrink-0">
              Intelligence
            </a>
            <a href="#studio" className="hover:text-[#173C58] loop-transition whitespace-nowrap shrink-0">
              Studio
            </a>
            <a href="#pricing" className="hover:text-[#173C58] loop-transition whitespace-nowrap shrink-0">
              Pricing
            </a>
          </nav>

          <div className="shrink-0">
            <GlassButton size="sm" onClick={primaryAction}>
              {session ? 'Open Studio' : 'Start for free'}
            </GlassButton>
          </div>
        </div>
      </header>

      <main>
        {/* Hero Section */}
        <section className="max-w-[1200px] mx-auto px-6 pt-16 pb-20 lg:pt-24 lg:pb-28">
          <div className="grid lg:grid-cols-12 gap-12 items-center">
            <motion.div
              initial={{ opacity: 0, y: 12 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ duration: 0.45, ease: [0.16, 1, 0.3, 1] }}
              className="lg:col-span-6 space-y-6"
            >
              <p className="text-sm font-medium text-[#399FE2]">
                LOOP · Create once. Stay everywhere.
              </p>
              <h1 className="font-display text-4xl sm:text-5xl lg:text-[3.5rem] font-bold tracking-tight leading-[1.08] text-[#173C58]">
                One video. Endless possibilities.
              </h1>
              <p className="text-base sm:text-lg leading-relaxed text-[#6F899D] max-w-xl">
                LOOP turns long-form recordings into platform-ready short-form videos guided by your
                Creator DNA—identifying compelling moments, styling captions, and preparing channels
                for calm, reliable distribution.
              </p>

              <div className="flex flex-wrap items-center gap-3 pt-2">
                <GlassButton size="lg" onClick={primaryAction}>
                  {session ? 'Go to Workspace' : 'Start for free'}
                  <ArrowRight className="h-4 w-4" />
                </GlassButton>
                <a
                  href="#how-it-works"
                  className="inline-flex items-center justify-center gap-2 px-5 py-3 text-sm font-medium text-[#173C58] rounded-xl bg-white/75 border border-[#399FE2]/20 hover:bg-[#EDF8FF] loop-transition whitespace-nowrap shrink-0"
                >
                  See how it works
                </a>
                {!session && (
                  <button
                    type="button"
                    onClick={() => onNavigate('/auth/login')}
                    className="px-3 py-2 text-sm font-medium text-[#6F899D] hover:text-[#173C58] loop-transition whitespace-nowrap"
                  >
                    Sign in
                  </button>
                )}
              </div>
            </motion.div>

            {/* Floating Product Interface Preview */}
            <motion.div
              initial={{ opacity: 0, y: 16 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ duration: 0.55, delay: 0.08, ease: [0.16, 1, 0.3, 1] }}
              className="lg:col-span-6"
            >
              <GlassSurface variant="elevated" className="p-4 sm:p-5">
                <div className="relative overflow-hidden rounded-xl aspect-[16/9] bg-[#EDF8FF] border border-[#399FE2]/15">
                  <img
                    src="/src/assets/images/hero_loop_studio_1795258675886.jpg"
                    alt="LOOP sunlit production studio workspace"
                    referrerPolicy="no-referrer"
                    className="w-full h-full object-cover"
                  />
                  <div className="absolute inset-0 bg-gradient-to-t from-[#173C58]/55 via-transparent to-transparent" />
                  <div className="absolute bottom-3 left-3 right-3 flex items-end justify-between gap-4 text-white">
                    <div>
                      <p className="text-xs text-white/80">Source Master · 42:18</p>
                      <p className="font-display text-sm font-semibold">Founders Episode 14 — Studio Cut</p>
                    </div>
                    <span className="inline-flex items-center gap-1.5 text-xs font-medium bg-white/20 backdrop-blur-md px-2.5 py-1 rounded-lg border border-white/30">
                      <Play className="h-3 w-3" />
                      9:16 Ready
                    </span>
                  </div>
                </div>

                {/* Interactive Creator DNA Style Switcher inside floating preview */}
                <div className="mt-4 space-y-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="text-xs font-medium text-[#6F899D]">
                      Preview Creator DNA preset
                    </span>
                    <div className="inline-flex items-center gap-1 p-1 rounded-xl bg-[#EDF8FF]/85 border border-[#399FE2]/15">
                      {PREVIEW_PRESETS.map((preset) => (
                        <button
                          key={preset.id}
                          type="button"
                          onClick={() => setActivePresetId(preset.id)}
                          className={`px-2.5 py-1 text-xs font-medium rounded-lg loop-transition whitespace-nowrap shrink-0 cursor-pointer ${
                            activePreset.id === preset.id
                              ? 'bg-white text-[#173C58] shadow-sm'
                              : 'text-[#6F899D] hover:text-[#173C58]'
                          }`}
                        >
                          {preset.label}
                        </button>
                      ))}
                    </div>
                  </div>

                  <div className="p-3.5 rounded-xl bg-white/80 border border-[#399FE2]/12 space-y-2">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-xs font-medium text-[#399FE2]">Selected Hook Candidate</span>
                      <span className="font-mono-tabular text-xs text-[#6F899D]">{activePreset.window}</span>
                    </div>
                    <p className="font-display text-sm font-semibold text-[#173C58]">
                      “{activePreset.hook}”
                    </p>
                    <div className="flex flex-wrap items-center gap-2 text-xs text-[#6F899D]">
                      <span>{activePreset.aspect}</span>
                      <span aria-hidden="true">·</span>
                      <span>{activePreset.caption}</span>
                      <span aria-hidden="true">·</span>
                      <span>{activePreset.platforms}</span>
                    </div>
                  </div>
                </div>
              </GlassSurface>
            </motion.div>
          </div>
        </section>

        {/* How LOOP Works */}
        <section id="how-it-works" className="max-w-[1200px] mx-auto px-6 py-20 border-t border-[#399FE2]/10">
          <div className="max-w-2xl mb-12">
            <p className="text-sm font-medium text-[#399FE2]">Workflow</p>
            <h2 className="mt-2 font-display text-3xl sm:text-4xl font-bold tracking-tight text-[#173C58]">
              From raw master to edited shorts in three calm steps.
            </h2>
          </div>

          <div className="grid md:grid-cols-3 gap-6">
            <GlassSurface className="p-6 space-y-4">
              <div className="w-10 h-10 rounded-xl bg-[#EDF8FF] border border-[#399FE2]/20 flex items-center justify-center text-[#399FE2]">
                <Upload className="h-5 w-5" />
              </div>
              <h3 className="font-display text-lg font-semibold text-[#173C58]">
                01. Ingest &amp; Transcribe
              </h3>
              <p className="text-sm leading-relaxed text-[#6F899D]">
                Upload long-form MP4, MOV, or WebM masters or attach your transcript. Media metadata
                is inspected automatically and queued asynchronously.
              </p>
            </GlassSurface>

            <GlassSurface className="p-6 space-y-4">
              <div className="w-10 h-10 rounded-xl bg-[#EDF8FF] border border-[#399FE2]/20 flex items-center justify-center text-[#399FE2]">
                <Sparkles className="h-5 w-5" />
              </div>
              <h3 className="font-display text-lg font-semibold text-[#173C58]">
                02. Creator DNA Intelligence
              </h3>
              <p className="text-sm leading-relaxed text-[#6F899D]">
                LOOP evaluates narrative arcs, opening hooks, and audience fit against your Creator
                DNA—respecting your tone, vocabulary rules, and target channels.
              </p>
            </GlassSurface>

            <GlassSurface className="p-6 space-y-4">
              <div className="w-10 h-10 rounded-xl bg-[#EDF8FF] border border-[#399FE2]/20 flex items-center justify-center text-[#399FE2]">
                <Scissors className="h-5 w-5" />
              </div>
              <h3 className="font-display text-lg font-semibold text-[#173C58]">
                03. Studio Render &amp; Distribute
              </h3>
              <p className="text-sm leading-relaxed text-[#6F899D]">
                Refine start/end timecodes and aspect ratios in Creative Studio, render via FFmpeg
                workers, and schedule to verified social accounts.
              </p>
            </GlassSurface>
          </div>
        </section>

        {/* AI Content Intelligence */}
        <section id="intelligence" className="max-w-[1200px] mx-auto px-6 py-20 border-t border-[#399FE2]/10">
          <div className="grid lg:grid-cols-12 gap-12 items-center">
            <div className="lg:col-span-6 space-y-5">
              <p className="text-sm font-medium text-[#399FE2]">AI Content Intelligence</p>
              <h2 className="font-display text-3xl sm:text-4xl font-bold tracking-tight text-[#173C58]">
                Editorial judgment trained on your Creator DNA.
              </h2>
              <p className="text-base leading-relaxed text-[#6F899D]">
                Instead of slicing clips at arbitrary intervals, LOOP pairs Gemini reasoning with
                your saved Creator DNA—tone of voice, audience demographic, banned phrases, and
                platform priorities—to surface moments worth publishing.
              </p>
              <div className="grid sm:grid-cols-2 gap-4 pt-2">
                <GlassSurface variant="icy" className="p-4 space-y-1">
                  <p className="font-display text-sm font-semibold text-[#173C58]">Hook &amp; Context Rationale</p>
                  <p className="text-xs leading-relaxed text-[#6F899D]">
                    Every candidate explains why the opening line earns retention for your audience.
                  </p>
                </GlassSurface>
                <GlassSurface variant="icy" className="p-4 space-y-1">
                  <p className="font-display text-sm font-semibold text-[#173C58]">Brand Guardrails</p>
                  <p className="text-xs leading-relaxed text-[#6F899D]">
                    Enforces words to avoid and content restrictions automatically across titles.
                  </p>
                </GlassSurface>
              </div>
            </div>

            <div className="lg:col-span-6">
              <GlassSurface className="p-3">
                <div className="overflow-hidden rounded-xl aspect-[4/3] bg-[#EDF8FF]">
                  <img
                    src="/src/assets/images/loop_ai_intelligence_1795258675729.jpg"
                    alt="Translucent optical glass prisms refracting sky-blue light"
                    referrerPolicy="no-referrer"
                    className="w-full h-full object-cover"
                  />
                </div>
              </GlassSurface>
            </div>
          </div>
        </section>

        {/* Creative Studio */}
        <section id="studio" className="max-w-[1200px] mx-auto px-6 py-20 border-t border-[#399FE2]/10">
          <div className="grid lg:grid-cols-12 gap-12 items-center">
            <div className="lg:col-span-6 order-2 lg:order-1">
              <GlassSurface className="p-3">
                <div className="overflow-hidden rounded-xl aspect-[4/3] bg-[#EDF8FF]">
                  <img
                    src="/src/assets/images/loop_creative_studio_1795258675388.jpg"
                    alt="Minimalist optical lenses and frosted glass plates"
                    referrerPolicy="no-referrer"
                    className="w-full h-full object-cover"
                  />
                </div>
              </GlassSurface>
            </div>

            <div className="lg:col-span-6 order-1 lg:order-2 space-y-5">
              <p className="text-sm font-medium text-[#399FE2]">Creative Studio</p>
              <h2 className="font-display text-3xl sm:text-4xl font-bold tracking-tight text-[#173C58]">
                Precision trimming, framing, and caption identity.
              </h2>
              <p className="text-base leading-relaxed text-[#6F899D]">
                Accept AI clip candidates directly into Creative Studio. Adjust trim boundaries to
                the tenth of a second, switch between 9:16, 1:1, 4:5, and 16:9 aspect ratios, apply
                your brand caption system, and render real MP4 exports via FFmpeg background jobs.
              </p>
              <div className="flex flex-wrap gap-6 pt-2 text-sm text-[#173C58]">
                <span className="inline-flex items-center gap-2">
                  <Film className="h-4 w-4 text-[#399FE2]" />
                  Real FFmpeg Worker Renders
                </span>
                <span className="inline-flex items-center gap-2">
                  <Sliders className="h-4 w-4 text-[#399FE2]" />
                  Versioned Clip Edit History
                </span>
              </div>
            </div>
          </div>
        </section>

        {/* Autonomous Distribution */}
        <section className="max-w-[1200px] mx-auto px-6 py-20 border-t border-[#399FE2]/10">
          <div className="grid lg:grid-cols-12 gap-12 items-center">
            <div className="lg:col-span-6 space-y-5">
              <p className="text-sm font-medium text-[#399FE2]">Autonomous Distribution</p>
              <h2 className="font-display text-3xl sm:text-4xl font-bold tracking-tight text-[#173C58]">
                Create once. Stay everywhere—only when you authorize it.
              </h2>
              <p className="text-base leading-relaxed text-[#6F899D]">
                Prepare platform-native titles and descriptions for YouTube Shorts, Instagram Reels,
                TikTok, LinkedIn, and Facebook Reels. Channels remain strictly disconnected until
                you complete real OAuth authorization.
              </p>
              <div className="flex items-center gap-3 text-sm text-[#6F899D]">
                <Layers className="h-4 w-4 text-[#399FE2] shrink-0" />
                <span>YouTube Shorts · Instagram Reels · TikTok · LinkedIn · Facebook Reels</span>
              </div>
            </div>

            <div className="lg:col-span-6">
              <GlassSurface className="p-3">
                <div className="overflow-hidden rounded-xl aspect-[4/3] bg-[#EDF8FF]">
                  <img
                    src="/src/assets/images/loop_distribution_network_1795258675691.jpg"
                    alt="Interlocking translucent sky-blue and white glass rings"
                    referrerPolicy="no-referrer"
                    className="w-full h-full object-cover"
                  />
                </div>
              </GlassSurface>
            </div>
          </div>
        </section>

        {/* Analytics Section */}
        <section className="max-w-[1200px] mx-auto px-6 py-20 border-t border-[#399FE2]/10">
          <div className="grid lg:grid-cols-12 gap-10 items-start">
            <div className="lg:col-span-5 space-y-4">
              <p className="text-sm font-medium text-[#399FE2]">Analytics &amp; Telemetry</p>
              <h2 className="font-display text-3xl font-bold tracking-tight text-[#173C58]">
                Real usage telemetry and post attribution.
              </h2>
              <p className="text-base leading-relaxed text-[#6F899D]">
                Track workspace AI analyses, rendered clips, and storage consumption in real time.
                Once social channels are connected via OAuth, published post performance feeds back
                into your Creator DNA loop.
              </p>
            </div>
            <div className="lg:col-span-7">
              <GlassSurface className="p-6">
                <div className="flex items-center justify-between pb-4 border-b border-[#399FE2]/12">
                  <div className="flex items-center gap-2">
                    <TrendingUp className="h-4 w-4 text-[#399FE2]" />
                    <span className="font-display text-sm font-semibold text-[#173C58]">
                      Workspace Telemetry Schema
                    </span>
                  </div>
                  <span className="text-xs text-[#6F899D]">Live Database Metrics</span>
                </div>
                <div className="divide-y divide-[#399FE2]/10 text-sm">
                  <div className="py-3.5 flex items-center justify-between">
                    <span className="text-[#173C58]">AI Clip Analyses</span>
                    <span className="font-mono-tabular text-[#6F899D]">Tracked per project · Creator DNA versioned</span>
                  </div>
                  <div className="py-3.5 flex items-center justify-between">
                    <span className="text-[#173C58]">Render Worker Queue</span>
                    <span className="font-mono-tabular text-[#6F899D]">Queued · Processing · Completed · Retry</span>
                  </div>
                  <div className="py-3.5 flex items-center justify-between">
                    <span className="text-[#173C58]">Social Attribution Events</span>
                    <span className="font-mono-tabular text-[#6F899D]">Populates after verified OAuth publish</span>
                  </div>
                </div>
              </GlassSurface>
            </div>
          </div>
        </section>

        {/* Pricing */}
        <section id="pricing" className="max-w-[1200px] mx-auto px-6 py-20 border-t border-[#399FE2]/10">
          <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-6 mb-12">
            <div>
              <p className="text-sm font-medium text-[#399FE2]">Pricing</p>
              <h2 className="mt-2 font-display text-3xl sm:text-4xl font-bold tracking-tight text-[#173C58]">
                Transparent capacity for every creator stage.
              </h2>
            </div>

            <div className="inline-flex items-center gap-1 p-1 rounded-xl bg-[#EDF8FF] border border-[#399FE2]/15 self-start">
              <button
                type="button"
                onClick={() => setBillingCycle('monthly')}
                className={`px-3.5 py-1.5 text-xs font-medium rounded-lg loop-transition cursor-pointer whitespace-nowrap ${
                  billingCycle === 'monthly' ? 'bg-white text-[#173C58] shadow-sm' : 'text-[#6F899D]'
                }`}
              >
                Monthly
              </button>
              <button
                type="button"
                onClick={() => setBillingCycle('annual')}
                className={`px-3.5 py-1.5 text-xs font-medium rounded-lg loop-transition cursor-pointer whitespace-nowrap ${
                  billingCycle === 'annual' ? 'bg-white text-[#173C58] shadow-sm' : 'text-[#6F899D]'
                }`}
              >
                Annual (Save 20%)
              </button>
            </div>
          </div>

          <div className="grid md:grid-cols-2 xl:grid-cols-4 gap-5">
            <GlassSurface className="p-6 flex flex-col justify-between space-y-6">
              <div className="space-y-3">
                <p className="text-xs font-medium text-[#6F899D]">Real baseline workflow</p>
                <h3 className="font-display text-xl font-bold text-[#173C58]">Free</h3>
                <p className="font-display text-3xl font-bold text-[#173C58] tabular-nums">
                  $0 <span className="text-sm font-normal text-[#6F899D]">/ month</span>
                </p>
                <ul className="pt-3 space-y-2 text-xs text-[#6F899D] border-t border-[#399FE2]/12">
                  <li>3 source-video hours / month</li>
                  <li>30 AI clip candidates / month</li>
                  <li>10 watermark-free 1080p renders</li>
                  <li>All 3 Studio presets &amp; 1 OAuth channel</li>
                </ul>
              </div>
              <GlassButton variant="secondary" className="w-full" onClick={primaryAction}>
                Start for free
              </GlassButton>
            </GlassSurface>

            <GlassSurface className="p-6 flex flex-col justify-between space-y-6">
              <div className="space-y-3">
                <p className="text-xs font-medium text-[#399FE2]">Consistent weekly creators</p>
                <h3 className="font-display text-xl font-bold text-[#173C58]">Creator</h3>
                <p className="font-display text-3xl font-bold text-[#173C58] tabular-nums">
                  ${billingCycle === 'monthly' ? '19' : '15'}{' '}
                  <span className="text-sm font-normal text-[#6F899D]">/ month</span>
                </p>
                <ul className="pt-3 space-y-2 text-xs text-[#6F899D] border-t border-[#399FE2]/12">
                  <li>10 source-video hours / month</li>
                  <li>100 finished 1080p clips / month</li>
                  <li>3 connected social accounts</li>
                  <li>Scheduled publishing &amp; Autopilot</li>
                </ul>
              </div>
              <GlassButton variant="secondary" className="w-full" onClick={primaryAction}>
                Choose Creator
              </GlassButton>
            </GlassSurface>

            <GlassSurface variant="elevated" className="p-6 flex flex-col justify-between space-y-6">
              <div className="space-y-3">
                <p className="text-xs font-medium text-[#399FE2]">High-volume multi-channel</p>
                <h3 className="font-display text-xl font-bold text-[#173C58]">Pro</h3>
                <p className="font-display text-3xl font-bold text-[#173C58] tabular-nums">
                  ${billingCycle === 'monthly' ? '49' : '39'}{' '}
                  <span className="text-sm font-normal text-[#6F899D]">/ month</span>
                </p>
                <ul className="pt-3 space-y-2 text-xs text-[#6F899D] border-t border-[#399FE2]/12">
                  <li>30 source-video hours / month</li>
                  <li>300 finished 1080p clips / month</li>
                  <li>10 accounts &amp; 3 workspaces</li>
                  <li>Priority FFmpeg &amp; Learning Loop</li>
                </ul>
              </div>
              <GlassButton className="w-full" onClick={primaryAction}>
                Get started with Pro
              </GlassButton>
            </GlassSurface>

            <GlassSurface className="p-6 flex flex-col justify-between space-y-6">
              <div className="space-y-3">
                <p className="text-xs font-medium text-[#6F899D]">Multi-show teams &amp; agencies</p>
                <h3 className="font-display text-xl font-bold text-[#173C58]">Agency</h3>
                <p className="font-display text-3xl font-bold text-[#173C58] tabular-nums">
                  ${billingCycle === 'monthly' ? '149' : '119'}{' '}
                  <span className="text-sm font-normal text-[#6F899D]">/ month</span>
                </p>
                <ul className="pt-3 space-y-2 text-xs text-[#6F899D] border-t border-[#399FE2]/12">
                  <li>100 source-video hours / month</li>
                  <li>1,000 finished 1080p clips / month</li>
                  <li>Up to 25 workspaces &amp; accounts</li>
                  <li>Dedicated client Brand DNA kits</li>
                </ul>
              </div>
              <GlassButton variant="secondary" className="w-full" onClick={primaryAction}>
                Create Agency account
              </GlassButton>
            </GlassSurface>
          </div>
        </section>

        {/* FAQ */}
        <section className="max-w-[900px] mx-auto px-6 py-20 border-t border-[#399FE2]/10">
          <div className="mb-10">
            <p className="text-sm font-medium text-[#399FE2]">FAQ</p>
            <h2 className="mt-2 font-display text-3xl font-bold tracking-tight text-[#173C58]">
              Common questions
            </h2>
          </div>

          <div className="space-y-3">
            {FAQS.map((item, idx) => {
              const isOpen = openFaq === idx;
              return (
                <GlassSurface key={item.q} className="overflow-hidden">
                  <button
                    type="button"
                    onClick={() => setOpenFaq(isOpen ? null : idx)}
                    className="w-full px-6 py-4 flex items-center justify-between gap-4 text-left cursor-pointer"
                  >
                    <span className="font-display text-sm sm:text-base font-semibold text-[#173C58]">
                      {item.q}
                    </span>
                    <ChevronDown
                      className={`h-4 w-4 text-[#6F899D] shrink-0 loop-transition ${
                        isOpen ? 'rotate-180 text-[#399FE2]' : ''
                      }`}
                    />
                  </button>
                  {isOpen && (
                    <div className="px-6 pb-5 text-sm leading-relaxed text-[#6F899D]">
                      {item.a}
                    </div>
                  )}
                </GlassSurface>
              );
            })}
          </div>
        </section>

        {/* Final CTA */}
        <section className="max-w-[1200px] mx-auto px-6 pb-24">
          <GlassSurface variant="icy" className="p-10 sm:p-14 text-center space-y-5">
            <h2 className="font-display text-3xl sm:text-4xl font-bold tracking-tight text-[#173C58]">
              Build your Creator DNA in two minutes.
            </h2>
            <p className="text-base text-[#6F899D] max-w-xl mx-auto">
              Configure your voice, audience, and style once—and let LOOP turn every long-form
              recording into cohesive short-form output.
            </p>
            <div className="pt-2">
              <GlassButton size="lg" onClick={primaryAction}>
                {session ? 'Enter LOOP Studio' : 'Start for free'}
                <ArrowRight className="h-4 w-4" />
              </GlassButton>
            </div>
          </GlassSurface>
        </section>
      </main>

      {/* Quiet Footer */}
      <footer className="border-t border-[#399FE2]/12 bg-white/60 backdrop-blur-md">
        <div className="max-w-[1200px] mx-auto px-6 py-10 flex flex-col sm:flex-row items-start sm:items-center justify-between gap-6">
          <div className="space-y-1">
            <LoopWordmark />
            <p className="text-xs text-[#6F899D]">Create once. Stay everywhere.</p>
          </div>
          <div className="flex flex-wrap items-center gap-6 text-xs text-[#6F899D]">
            <a href="#how-it-works" className="hover:text-[#173C58]">How it works</a>
            <a href="#intelligence" className="hover:text-[#173C58]">Intelligence</a>
            <a href="#studio" className="hover:text-[#173C58]">Studio</a>
            <a href="#pricing" className="hover:text-[#173C58]">Pricing</a>
            <button type="button" onClick={() => onNavigate('/legal')} className="hover:text-[#173C58] cursor-pointer">
              Privacy &amp; Legal
            </button>
            <button type="button" onClick={() => onNavigate('/auth/login')} className="hover:text-[#173C58] cursor-pointer">
              Sign in
            </button>
          </div>
        </div>
      </footer>
    </div>
  );
}
