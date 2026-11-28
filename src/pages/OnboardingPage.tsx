import React, { useEffect, useState } from 'react';
import { motion } from 'motion/react';
import { ArrowLeft, ArrowRight, Check, Sparkles, Upload } from 'lucide-react';
import { useAuth } from '../context/AuthContext.tsx';
import { apiRequest } from '../lib/api.ts';
import type { AuthSessionPayload } from '../types/loop.ts';
import {
  GlassButton,
  GlassInput,
  GlassSurface,
  GlassTextarea,
  LoopWordmark,
} from '../components/ui/Glass.tsx';
import type { AppRoute } from './MarketingPage.tsx';

const CREATOR_TYPES = [
  'YouTuber',
  'Podcaster',
  'Educator',
  'Influencer',
  'Business',
  'Content agency',
  'Other',
];

const CONTENT_CATEGORIES = [
  'Education',
  'Entertainment',
  'Business',
  'Technology',
  'Gaming',
  'Lifestyle',
  'Fitness',
  'Finance',
  'Science',
  'News',
  'Other',
];

const AGE_GROUPS = ['13–17', '18–24', '25–34', '35–44', '45–54', '55+', 'All ages'];

const CREATIVE_STYLES = [
  { name: 'Viral Podcast', desc: 'Punchy hook openers, speaker rhythm cuts, and dynamic emphasis.' },
  { name: 'Educational', desc: 'Clear thesis statements, structured takeaways, and calm pacing.' },
  { name: 'Cinematic', desc: 'Breathing room, emotional arcs, and restrained typography.' },
  { name: 'Minimal', desc: 'Clean editorial framing with understated captions.' },
  { name: 'Energetic', desc: 'Fast-paced momentum with crisp rhythmic transitions.' },
  { name: 'Storytelling', desc: 'Narrative tension from setup to payoff.' },
];

const SOCIAL_PLATFORMS = [
  'YouTube Shorts',
  'Instagram Reels',
  'TikTok',
  'LinkedIn',
  'Facebook Reels',
];

const CAPTION_STYLES = ['Clean Kinetic', 'Editorial Lower Third', 'Minimal Whisper', 'Bold Highlight'];
const TYPOGRAPHY_OPTIONS = ['Plus Jakarta Sans', 'DM Sans', 'Outfit', 'Manrope', 'JetBrains Mono'];
const DURATION_OPTIONS = ['15-30s', '30-45s', '45-60s', '60-90s'];
const FREQUENCY_OPTIONS = ['Daily', '3-5x/week', '1-2x/week', 'Weekly'];

export function OnboardingPage({ onNavigate }: { onNavigate: (route: AppRoute) => void }) {
  const { session, setSessionData, logout } = useAuth();

  const [step, setStep] = useState<number>(session?.profile.onboardingStep || 1);
  const [creatorType, setCreatorType] = useState(session?.creatorDna.creatorType || '');
  const [categories, setCategories] = useState<string[]>(session?.creatorDna.contentCategories || []);
  const [audienceDescription, setAudienceDescription] = useState(
    session?.creatorDna.audienceDescription || ''
  );
  const [targetAgeGroup, setTargetAgeGroup] = useState(session?.creatorDna.targetAgeGroup || '25–34');
  const [contentLanguage, setContentLanguage] = useState(
    session?.creatorDna.contentLanguage || 'English'
  );
  const [targetCountriesText, setTargetCountriesText] = useState(
    (session?.creatorDna.targetCountries || ['United States', 'United Kingdom']).join(', ')
  );
  const [creativeStyle, setCreativeStyle] = useState(session?.creatorDna.creativeStyle || '');
  const [targetPlatforms, setTargetPlatforms] = useState<string[]>(
    session?.creatorDna.targetPlatforms || ['YouTube Shorts', 'Instagram Reels']
  );
  const [brandName, setBrandName] = useState(session?.creatorDna.brandName || '');
  const [primaryColor, setPrimaryColor] = useState(
    session?.creatorDna.preferredColors?.[0] || '#399FE2'
  );
  const [secondaryColor, setSecondaryColor] = useState(
    session?.creatorDna.preferredColors?.[1] || '#173C58'
  );
  const [captionStyle, setCaptionStyle] = useState(
    session?.creatorDna.captionStyle || 'Clean Kinetic'
  );
  const [typography, setTypography] = useState(
    session?.creatorDna.typography || 'Plus Jakarta Sans'
  );
  const [toneOfVoice, setToneOfVoice] = useState(session?.creatorDna.toneOfVoice || '');
  const [wordsToAvoidText, setWordsToAvoidText] = useState(
    (session?.creatorDna.wordsToAvoid || []).join(', ')
  );
  const [contentRestrictions, setContentRestrictions] = useState(
    session?.creatorDna.contentRestrictions || ''
  );
  const [preferredDuration, setPreferredDuration] = useState(
    session?.creatorDna.preferredDuration || '30-45s'
  );
  const [publishingFrequency, setPublishingFrequency] = useState(
    session?.creatorDna.publishingFrequency || '3-5x/week'
  );

  const [saving, setSaving] = useState(false);
  const [uploadingLogo, setUploadingLogo] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (session?.profile.onboardingStep && step === 1 && session.profile.onboardingStep > 1) {
      setStep(session.profile.onboardingStep);
    }
  }, [session?.profile.onboardingStep]);

  const toggleItem = (list: string[], value: string, setter: (next: string[]) => void) => {
    setter(list.includes(value) ? list.filter((x) => x !== value) : [...list, value]);
  };

  const persistStep = async (nextStep: number, complete = false) => {
    setError(null);
    setSaving(true);
    try {
      const targetCountries = targetCountriesText
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);
      const wordsToAvoid = wordsToAvoidText
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);

      const updated = await apiRequest<AuthSessionPayload>('/api/creator-dna', {
        method: 'PUT',
        body: {
          creatorType,
          contentCategories: categories,
          audienceDescription,
          targetAgeGroup,
          contentLanguage,
          targetCountries,
          creativeStyle,
          targetPlatforms,
          brandName,
          preferredColors: [primaryColor, secondaryColor],
          captionStyle,
          typography,
          toneOfVoice,
          wordsToAvoid,
          contentRestrictions,
          preferredDuration,
          publishingFrequency,
          onboardingStep: nextStep,
          onboardingCompleted: complete,
        },
      });
      setSessionData(updated);
      if (complete) {
        onNavigate('/app');
      } else {
        setStep(nextStep);
      }
    } catch (err: any) {
      setError(err.message || 'Unable to save onboarding progress.');
    } finally {
      setSaving(false);
    }
  };

  const handleLogoUpload = async (file: File) => {
    setUploadingLogo(true);
    setError(null);
    try {
      const formData = new FormData();
      formData.append('logo', file);
      const updated = await apiRequest<AuthSessionPayload>('/api/creator-dna/logo', {
        method: 'POST',
        formData,
      });
      setSessionData(updated);
    } catch (err: any) {
      setError(err.message || 'Logo upload failed.');
    } finally {
      setUploadingLogo(false);
    }
  };

  const progressPercent = Math.round((step / 8) * 100);

  return (
    <div className="min-h-screen flex flex-col p-6">
      <header className="max-w-[920px] w-full mx-auto flex items-center justify-between gap-4">
        <LoopWordmark />
        <div className="flex items-center gap-4">
          <span className="font-mono-tabular text-xs text-[#6F899D]">
            Step {step} of 8
          </span>
          <button
            type="button"
            onClick={() => logout().then(() => onNavigate('/'))}
            className="text-xs font-medium text-[#6F899D] hover:text-[#173C58] cursor-pointer"
          >
            Sign out
          </button>
        </div>
      </header>

      {/* Progress Bar */}
      <div className="max-w-[920px] w-full mx-auto mt-6">
        <div className="h-1.5 w-full rounded-full bg-[#EDF8FF] overflow-hidden border border-[#399FE2]/12">
          <div
            className="h-full bg-gradient-to-r from-[#70BDF0] to-[#399FE2] loop-transition"
            style={{ width: `${progressPercent}%` }}
          />
        </div>
      </div>

      <main className="flex-1 flex items-center justify-center py-10">
        <motion.div
          key={step}
          initial={{ opacity: 0, y: 10 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.28, ease: [0.16, 1, 0.3, 1] }}
          className="w-full max-w-[680px]"
        >
          <GlassSurface variant="elevated" className="p-7 sm:p-10 space-y-6">
            {error && (
              <div className="p-3.5 rounded-xl bg-red-50 border border-red-200 text-xs text-red-700">
                {error}
              </div>
            )}

            {/* Step 1: Introduction */}
            {step === 1 && (
              <div className="space-y-5">
                <p className="text-sm font-medium text-[#399FE2]">Welcome to LOOP</p>
                <h1 className="font-display text-3xl sm:text-4xl font-bold text-[#173C58]">
                  Let&apos;s make your content work harder.
                </h1>
                <p className="text-base leading-relaxed text-[#6F899D]">
                  Over the next few quick steps, we&apos;ll build your Creator DNA. Every AI hook
                  recommendation, clip boundary, caption style, and title suggestion will adapt to
                  your voice automatically.
                </p>
                <div className="pt-4 flex items-center justify-between">
                  <span className="text-xs text-[#6F899D]">Takes about 90 seconds · Progress saves automatically</span>
                  <GlassButton onClick={() => persistStep(2)} loading={saving}>
                    Continue
                    <ArrowRight className="h-4 w-4" />
                  </GlassButton>
                </div>
              </div>
            )}

            {/* Step 2: Creator Type */}
            {step === 2 && (
              <div className="space-y-6">
                <div>
                  <h2 className="font-display text-2xl font-bold text-[#173C58]">
                    What best describes you?
                  </h2>
                  <p className="mt-1 text-sm text-[#6F899D]">
                    Helps LOOP calibrate pacing and narrative structure.
                  </p>
                </div>
                <div className="grid sm:grid-cols-2 gap-3">
                  {CREATOR_TYPES.map((type) => {
                    const selected = creatorType === type;
                    return (
                      <button
                        key={type}
                        type="button"
                        onClick={() => setCreatorType(type)}
                        className={`p-4 rounded-xl text-left text-sm font-medium border loop-transition cursor-pointer flex items-center justify-between ${
                          selected
                            ? 'bg-[#EDF8FF] border-[#399FE2] text-[#173C58] shadow-sm'
                            : 'bg-white/75 border-[#399FE2]/15 text-[#6F899D] hover:border-[#399FE2]/40 hover:text-[#173C58]'
                        }`}
                      >
                        <span>{type}</span>
                        {selected && <Check className="h-4 w-4 text-[#399FE2]" />}
                      </button>
                    );
                  })}
                </div>
                <div className="pt-2 flex items-center justify-between gap-3">
                  <GlassButton variant="ghost" onClick={() => setStep(1)}>
                    <ArrowLeft className="h-4 w-4" /> Back
                  </GlassButton>
                  <div className="flex items-center gap-2">
                    <GlassButton variant="ghost" onClick={() => persistStep(3)} disabled={saving}>
                      Skip
                    </GlassButton>
                    <GlassButton onClick={() => persistStep(3)} loading={saving}>
                      Continue <ArrowRight className="h-4 w-4" />
                    </GlassButton>
                  </div>
                </div>
              </div>
            )}

            {/* Step 3: Content Category */}
            {step === 3 && (
              <div className="space-y-6">
                <div>
                  <h2 className="font-display text-2xl font-bold text-[#173C58]">
                    Which content categories do you cover?
                  </h2>
                  <p className="mt-1 text-sm text-[#6F899D]">Select one or more topics.</p>
                </div>
                <div className="grid grid-cols-2 sm:grid-cols-3 gap-2.5">
                  {CONTENT_CATEGORIES.map((cat) => {
                    const selected = categories.includes(cat);
                    return (
                      <button
                        key={cat}
                        type="button"
                        onClick={() => toggleItem(categories, cat, setCategories)}
                        className={`px-3.5 py-3 rounded-xl text-left text-sm font-medium border loop-transition cursor-pointer flex items-center justify-between ${
                          selected
                            ? 'bg-[#EDF8FF] border-[#399FE2] text-[#173C58]'
                            : 'bg-white/75 border-[#399FE2]/15 text-[#6F899D] hover:text-[#173C58]'
                        }`}
                      >
                        <span className="truncate">{cat}</span>
                        {selected && <Check className="h-3.5 w-3.5 text-[#399FE2] shrink-0" />}
                      </button>
                    );
                  })}
                </div>
                <div className="pt-2 flex items-center justify-between gap-3">
                  <GlassButton variant="ghost" onClick={() => setStep(2)}>
                    <ArrowLeft className="h-4 w-4" /> Back
                  </GlassButton>
                  <div className="flex items-center gap-2">
                    <GlassButton variant="ghost" onClick={() => persistStep(4)} disabled={saving}>
                      Skip
                    </GlassButton>
                    <GlassButton onClick={() => persistStep(4)} loading={saving}>
                      Continue <ArrowRight className="h-4 w-4" />
                    </GlassButton>
                  </div>
                </div>
              </div>
            )}

            {/* Step 4: Audience */}
            {step === 4 && (
              <div className="space-y-5">
                <div>
                  <h2 className="font-display text-2xl font-bold text-[#173C58]">
                    Who are you speaking to?
                  </h2>
                  <p className="mt-1 text-sm text-[#6F899D]">
                    Guides hook framing, cultural references, and caption language.
                  </p>
                </div>

                <GlassTextarea
                  label="Who is your audience?"
                  rows={2}
                  placeholder="e.g., Early-stage software founders, product designers, and indie builders"
                  value={audienceDescription}
                  onChange={(e) => setAudienceDescription(e.target.value)}
                />

                <div className="space-y-1.5">
                  <span className="block text-sm font-medium text-[#173C58]">Target age group</span>
                  <div className="flex flex-wrap gap-2">
                    {AGE_GROUPS.map((age) => (
                      <button
                        key={age}
                        type="button"
                        onClick={() => setTargetAgeGroup(age)}
                        className={`px-3 py-2 rounded-xl text-xs font-medium border loop-transition cursor-pointer ${
                          targetAgeGroup === age
                            ? 'bg-[#EDF8FF] border-[#399FE2] text-[#173C58]'
                            : 'bg-white/75 border-[#399FE2]/15 text-[#6F899D]'
                        }`}
                      >
                        {age}
                      </button>
                    ))}
                  </div>
                </div>

                <div className="grid sm:grid-cols-2 gap-4">
                  <GlassInput
                    label="Primary content language"
                    value={contentLanguage}
                    onChange={(e) => setContentLanguage(e.target.value)}
                    placeholder="English"
                  />
                  <GlassInput
                    label="Target countries (comma separated)"
                    value={targetCountriesText}
                    onChange={(e) => setTargetCountriesText(e.target.value)}
                    placeholder="United States, Canada, United Kingdom"
                  />
                </div>

                <div className="pt-2 flex items-center justify-between gap-3">
                  <GlassButton variant="ghost" onClick={() => setStep(3)}>
                    <ArrowLeft className="h-4 w-4" /> Back
                  </GlassButton>
                  <div className="flex items-center gap-2">
                    <GlassButton variant="ghost" onClick={() => persistStep(5)} disabled={saving}>
                      Skip
                    </GlassButton>
                    <GlassButton onClick={() => persistStep(5)} loading={saving}>
                      Continue <ArrowRight className="h-4 w-4" />
                    </GlassButton>
                  </div>
                </div>
              </div>
            )}

            {/* Step 5: Creative Style */}
            {step === 5 && (
              <div className="space-y-6">
                <div>
                  <h2 className="font-display text-2xl font-bold text-[#173C58]">
                    Choose your signature editing style
                  </h2>
                  <p className="mt-1 text-sm text-[#6F899D]">
                    Defines cut cadence, hook energy, and visual rhythm.
                  </p>
                </div>
                <div className="grid sm:grid-cols-2 gap-3">
                  {CREATIVE_STYLES.map((style) => {
                    const selected = creativeStyle === style.name;
                    return (
                      <button
                        key={style.name}
                        type="button"
                        onClick={() => setCreativeStyle(style.name)}
                        className={`p-4 rounded-xl text-left border loop-transition cursor-pointer space-y-1 ${
                          selected
                            ? 'bg-[#EDF8FF] border-[#399FE2] shadow-sm'
                            : 'bg-white/75 border-[#399FE2]/15 hover:border-[#399FE2]/40'
                        }`}
                      >
                        <div className="flex items-center justify-between">
                          <span className="font-display text-sm font-semibold text-[#173C58]">
                            {style.name}
                          </span>
                          {selected && <Check className="h-4 w-4 text-[#399FE2]" />}
                        </div>
                        <p className="text-xs text-[#6F899D] leading-relaxed">{style.desc}</p>
                      </button>
                    );
                  })}
                </div>
                <div className="pt-2 flex items-center justify-between gap-3">
                  <GlassButton variant="ghost" onClick={() => setStep(4)}>
                    <ArrowLeft className="h-4 w-4" /> Back
                  </GlassButton>
                  <div className="flex items-center gap-2">
                    <GlassButton variant="ghost" onClick={() => persistStep(6)} disabled={saving}>
                      Skip
                    </GlassButton>
                    <GlassButton onClick={() => persistStep(6)} loading={saving}>
                      Continue <ArrowRight className="h-4 w-4" />
                    </GlassButton>
                  </div>
                </div>
              </div>
            )}

            {/* Step 6: Social Platforms */}
            {step === 6 && (
              <div className="space-y-6">
                <div>
                  <h2 className="font-display text-2xl font-bold text-[#173C58]">
                    Where will your clips publish?
                  </h2>
                  <p className="mt-1 text-sm text-[#6F899D]">
                    Select your priority destinations. Accounts are only connected later via OAuth.
                  </p>
                </div>
                <div className="space-y-2.5">
                  {SOCIAL_PLATFORMS.map((platform) => {
                    const selected = targetPlatforms.includes(platform);
                    return (
                      <button
                        key={platform}
                        type="button"
                        onClick={() => toggleItem(targetPlatforms, platform, setTargetPlatforms)}
                        className={`w-full px-4 py-3.5 rounded-xl text-left text-sm font-medium border loop-transition cursor-pointer flex items-center justify-between ${
                          selected
                            ? 'bg-[#EDF8FF] border-[#399FE2] text-[#173C58]'
                            : 'bg-white/75 border-[#399FE2]/15 text-[#6F899D]'
                        }`}
                      >
                        <span>{platform}</span>
                        {selected && <Check className="h-4 w-4 text-[#399FE2]" />}
                      </button>
                    );
                  })}
                </div>
                <div className="grid sm:grid-cols-2 gap-4 pt-2">
                  <label className="block space-y-1.5">
                    <span className="block text-sm font-medium text-[#173C58]">Preferred clip duration</span>
                    <select
                      value={preferredDuration}
                      onChange={(e) => setPreferredDuration(e.target.value)}
                      className="w-full rounded-xl bg-white/85 px-3.5 py-2.5 text-sm text-[#173C58] border border-[#399FE2]/20"
                    >
                      {DURATION_OPTIONS.map((opt) => (
                        <option key={opt} value={opt}>
                          {opt}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label className="block space-y-1.5">
                    <span className="block text-sm font-medium text-[#173C58]">Publishing cadence</span>
                    <select
                      value={publishingFrequency}
                      onChange={(e) => setPublishingFrequency(e.target.value)}
                      className="w-full rounded-xl bg-white/85 px-3.5 py-2.5 text-sm text-[#173C58] border border-[#399FE2]/20"
                    >
                      {FREQUENCY_OPTIONS.map((opt) => (
                        <option key={opt} value={opt}>
                          {opt}
                        </option>
                      ))}
                    </select>
                  </label>
                </div>
                <div className="pt-2 flex items-center justify-between gap-3">
                  <GlassButton variant="ghost" onClick={() => setStep(5)}>
                    <ArrowLeft className="h-4 w-4" /> Back
                  </GlassButton>
                  <div className="flex items-center gap-2">
                    <GlassButton variant="ghost" onClick={() => persistStep(7)} disabled={saving}>
                      Skip
                    </GlassButton>
                    <GlassButton onClick={() => persistStep(7)} loading={saving}>
                      Continue <ArrowRight className="h-4 w-4" />
                    </GlassButton>
                  </div>
                </div>
              </div>
            )}

            {/* Step 7: Brand Personalization */}
            {step === 7 && (
              <div className="space-y-5">
                <div>
                  <h2 className="font-display text-2xl font-bold text-[#173C58]">
                    Brand personalization &amp; guardrails
                  </h2>
                  <p className="mt-1 text-sm text-[#6F899D]">
                    Optional visual and editorial rules applied across captions and AI titles.
                  </p>
                </div>

                <div className="grid sm:grid-cols-2 gap-4">
                  <GlassInput
                    label="Brand name"
                    value={brandName}
                    onChange={(e) => setBrandName(e.target.value)}
                    placeholder="Atelier Media"
                  />
                  <GlassInput
                    label="Tone of voice"
                    value={toneOfVoice}
                    onChange={(e) => setToneOfVoice(e.target.value)}
                    placeholder="Calm, analytical, zero hype"
                  />
                </div>

                <div className="grid sm:grid-cols-2 gap-4">
                  <label className="block space-y-1.5">
                    <span className="block text-sm font-medium text-[#173C58]">Caption style</span>
                    <select
                      value={captionStyle}
                      onChange={(e) => setCaptionStyle(e.target.value)}
                      className="w-full rounded-xl bg-white/85 px-3.5 py-2.5 text-sm text-[#173C58] border border-[#399FE2]/20"
                    >
                      {CAPTION_STYLES.map((c) => (
                        <option key={c} value={c}>
                          {c}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label className="block space-y-1.5">
                    <span className="block text-sm font-medium text-[#173C58]">Typography</span>
                    <select
                      value={typography}
                      onChange={(e) => setTypography(e.target.value)}
                      className="w-full rounded-xl bg-white/85 px-3.5 py-2.5 text-sm text-[#173C58] border border-[#399FE2]/20"
                    >
                      {TYPOGRAPHY_OPTIONS.map((t) => (
                        <option key={t} value={t}>
                          {t}
                        </option>
                      ))}
                    </select>
                  </label>
                </div>

                <div className="grid sm:grid-cols-3 gap-4 items-end">
                  <label className="block space-y-1.5">
                    <span className="block text-sm font-medium text-[#173C58]">Primary color</span>
                    <input
                      type="color"
                      value={primaryColor}
                      onChange={(e) => setPrimaryColor(e.target.value)}
                      className="h-10 w-full rounded-xl border border-[#399FE2]/20 bg-white p-1 cursor-pointer"
                    />
                  </label>
                  <label className="block space-y-1.5">
                    <span className="block text-sm font-medium text-[#173C58]">Secondary color</span>
                    <input
                      type="color"
                      value={secondaryColor}
                      onChange={(e) => setSecondaryColor(e.target.value)}
                      className="h-10 w-full rounded-xl border border-[#399FE2]/20 bg-white p-1 cursor-pointer"
                    />
                  </label>
                  <div>
                    <span className="block text-sm font-medium text-[#173C58] mb-1.5">Brand logo</span>
                    <label className="inline-flex items-center justify-center gap-2 w-full h-10 px-3 rounded-xl bg-white/85 border border-[#399FE2]/20 text-xs font-medium text-[#173C58] hover:bg-[#EDF8FF] cursor-pointer">
                      <Upload className="h-3.5 w-3.5 text-[#399FE2]" />
                      {uploadingLogo ? 'Uploading...' : session?.creatorDna.logoUrl ? 'Replace logo' : 'Upload PNG/JPG'}
                      <input
                        type="file"
                        accept="image/png,image/jpeg,image/webp"
                        className="sr-only"
                        onChange={(e) => {
                          const file = e.target.files?.[0];
                          if (file) void handleLogoUpload(file);
                        }}
                      />
                    </label>
                  </div>
                </div>

                {session?.creatorDna.logoUrl && (
                  <div className="flex items-center gap-3 p-3 rounded-xl bg-[#EDF8FF]/70 border border-[#399FE2]/15">
                    <img
                      src={session.creatorDna.logoUrl}
                      alt="Uploaded brand logo"
                      referrerPolicy="no-referrer"
                      className="h-10 w-10 rounded-lg object-contain bg-white p-1"
                    />
                    <span className="text-xs text-[#6F899D]">Brand logo saved to your Creator DNA</span>
                  </div>
                )}

                <GlassInput
                  label="Words to avoid (comma separated)"
                  value={wordsToAvoidText}
                  onChange={(e) => setWordsToAvoidText(e.target.value)}
                  placeholder="e.g., hack, insane, guaranteed"
                />

                <GlassTextarea
                  label="Content restrictions"
                  rows={2}
                  value={contentRestrictions}
                  onChange={(e) => setContentRestrictions(e.target.value)}
                  placeholder="e.g., No clickbait titles, no unverified financial claims"
                />

                <div className="pt-2 flex items-center justify-between gap-3">
                  <GlassButton variant="ghost" onClick={() => setStep(6)}>
                    <ArrowLeft className="h-4 w-4" /> Back
                  </GlassButton>
                  <div className="flex items-center gap-2">
                    <GlassButton variant="ghost" onClick={() => persistStep(8)} disabled={saving}>
                      Skip
                    </GlassButton>
                    <GlassButton onClick={() => persistStep(8)} loading={saving}>
                      Review DNA <ArrowRight className="h-4 w-4" />
                    </GlassButton>
                  </div>
                </div>
              </div>
            )}

            {/* Step 8: Finish */}
            {step === 8 && (
              <div className="space-y-6">
                <div className="inline-flex items-center gap-2 text-sm font-medium text-[#399FE2]">
                  <Sparkles className="h-4 w-4" />
                  Creator DNA Calibrated
                </div>
                <h2 className="font-display text-3xl font-bold text-[#173C58]">
                  {brandName || session?.user.fullName || 'Your studio'} is ready to create.
                </h2>
                <p className="text-sm leading-relaxed text-[#6F899D]">
                  Your Creator DNA is saved and versioned. LOOP will apply these preferences across
                  AI moment detection, hook titles, and studio exports.
                </p>

                <div className="grid sm:grid-cols-2 gap-3 text-sm">
                  <div className="p-4 rounded-xl bg-[#F8FCFF] border border-[#399FE2]/12">
                    <p className="text-xs text-[#6F899D]">Identity &amp; Style</p>
                    <p className="mt-1 font-medium text-[#173C58]">
                      {creatorType || 'Creator'} · {creativeStyle || 'Storytelling'}
                    </p>
                  </div>
                  <div className="p-4 rounded-xl bg-[#F8FCFF] border border-[#399FE2]/12">
                    <p className="text-xs text-[#6F899D]">Channels</p>
                    <p className="mt-1 font-medium text-[#173C58]">
                      {targetPlatforms.length ? targetPlatforms.join(', ') : 'All short-form channels'}
                    </p>
                  </div>
                  <div className="p-4 rounded-xl bg-[#F8FCFF] border border-[#399FE2]/12">
                    <p className="text-xs text-[#6F899D]">Caption System</p>
                    <p className="mt-1 font-medium text-[#173C58]">
                      {captionStyle} · {typography}
                    </p>
                  </div>
                  <div className="p-4 rounded-xl bg-[#F8FCFF] border border-[#399FE2]/12">
                    <p className="text-xs text-[#6F899D]">Language &amp; Cadence</p>
                    <p className="mt-1 font-medium text-[#173C58]">
                      {contentLanguage} · {preferredDuration} · {publishingFrequency}
                    </p>
                  </div>
                </div>

                <div className="pt-2 flex items-center justify-between gap-3">
                  <GlassButton variant="ghost" onClick={() => setStep(7)}>
                    <ArrowLeft className="h-4 w-4" /> Edit details
                  </GlassButton>
                  <GlassButton size="lg" onClick={() => persistStep(8, true)} loading={saving}>
                    Enter LOOP Studio
                    <ArrowRight className="h-4 w-4" />
                  </GlassButton>
                </div>
              </div>
            )}
          </GlassSurface>
        </motion.div>
      </main>
    </div>
  );
}
