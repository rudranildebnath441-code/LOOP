import React, { useState } from 'react';
import { ArrowLeft, CheckCircle2, FileText, Scale, ShieldCheck } from 'lucide-react';
import { apiRequest } from '../lib/api.ts';
import type { CopyrightComplaintRecord } from '../types/loop.ts';
import { GlassButton, GlassInput, GlassSurface, GlassTextarea, LoopWordmark } from '../components/ui/Glass.tsx';
import type { AppRoute } from './MarketingPage.tsx';

export function LegalPage({ onNavigate }: { onNavigate: (route: AppRoute) => void }) {
  const [reporterName, setReporterName] = useState('');
  const [reporterEmail, setReporterEmail] = useState('');
  const [targetUrlOrId, setTargetUrlOrId] = useState('');
  const [workDescription, setWorkDescription] = useState('');
  const [goodFaithAttested, setGoodFaithAttested] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [ticket, setTicket] = useState<CopyrightComplaintRecord | null>(null);

  const handleSubmitComplaint = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setSubmitting(true);
    try {
      const res = await apiRequest<{ complaint: CopyrightComplaintRecord }>('/api/legal/takedown', {
        method: 'POST',
        body: {
          reporterName,
          reporterEmail,
          targetUrlOrId,
          workDescription,
          goodFaithAttested,
        },
      });
      setTicket(res.complaint);
      setReporterName('');
      setReporterEmail('');
      setTargetUrlOrId('');
      setWorkDescription('');
      setGoodFaithAttested(false);
    } catch (err: any) {
      setError(err?.message || 'Unable to submit notice.');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="min-h-screen text-[#173C58]">
      <header className="sticky top-0 z-40 glass-nav">
        <div className="max-w-[1100px] mx-auto px-6 h-16 flex items-center justify-between gap-8">
          <LoopWordmark onClick={() => onNavigate('/')} />
          <nav className="hidden md:flex items-center gap-6 text-sm font-medium text-[#6F899D]">
            <a href="#privacy" className="hover:text-[#173C58] whitespace-nowrap shrink-0">
              Privacy Policy
            </a>
            <a href="#third-party" className="hover:text-[#173C58] whitespace-nowrap shrink-0">
              Third-Party Processing
            </a>
            <a href="#copyright" className="hover:text-[#173C58] whitespace-nowrap shrink-0">
              Acceptable Use &amp; Copyright
            </a>
            <a href="#takedown" className="hover:text-[#173C58] whitespace-nowrap shrink-0">
              Copyright Takedown
            </a>
          </nav>
          <GlassButton size="sm" variant="secondary" onClick={() => onNavigate('/')}>
            <ArrowLeft className="h-3.5 w-3.5" /> Back to LOOP
          </GlassButton>
        </div>
      </header>

      <main className="max-w-[1000px] mx-auto px-6 py-12 space-y-10">
        <div className="space-y-3 max-w-2xl">
          <p className="text-xs font-medium text-[#399FE2]">LOOP Legal, Privacy &amp; Trust</p>
          <h1 className="font-display text-3xl sm:text-4xl font-bold tracking-tight text-[#173C58] text-balance">
            Privacy, Data Retention &amp; Copyright Governance
          </h1>
          <p className="text-sm sm:text-base leading-relaxed text-[#6F899D]">
            Effective immediately across all LOOP workspaces. Creators retain full ownership of
            uploaded source recordings, transcripts, and rendered exports.
          </p>
        </div>

        <section id="privacy" className="scroll-mt-20">
          <GlassSurface className="p-6 sm:p-8 space-y-4">
            <div className="flex items-center gap-2.5 text-[#399FE2]">
              <ShieldCheck className="h-5 w-5" />
              <h2 className="font-display text-xl font-bold text-[#173C58]">
                1. Privacy Policy &amp; Data Retention
              </h2>
            </div>
            <div className="space-y-3 text-sm leading-relaxed text-[#6F899D]">
              <p>
                <strong className="text-[#173C58]">Data We Store:</strong> Account identity (name,
                email, hashed password or Google OAuth subject), workspace Creator DNA preferences,
                uploaded source media, transcripts, rendered clip exports, encrypted OAuth tokens
                (AES-256-GCM at rest), publishing schedules, and operational audit trails.
              </p>
              <p>
                <strong className="text-[#173C58]">Configurable Retention:</strong> Workspace owners
                can configure automatic source-video and derived asset retention between 7 and 3,650
                days inside Settings (default: 365 days). Background cleanup permanently removes expired
                source files, rendered exports, and local/object-storage artifacts.
              </p>
              <p>
                <strong className="text-[#173C58]">Portability &amp; Erasure:</strong> From Settings,
                you can export a sanitized JSON copy of your workspace records, delete individual
                clips or source videos, delete a workspace, or permanently delete your entire account
                along with all associated media and credentials.
              </p>
            </div>
          </GlassSurface>
        </section>

        <section id="third-party" className="scroll-mt-20">
          <GlassSurface className="p-6 sm:p-8 space-y-4">
            <div className="flex items-center gap-2.5 text-[#399FE2]">
              <FileText className="h-5 w-5" />
              <h2 className="font-display text-xl font-bold text-[#173C58]">
                2. Third-Party Processing Disclosures
              </h2>
            </div>
            <div className="divide-y divide-[#399FE2]/12 text-sm text-[#6F899D]">
              <div className="py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                <span className="font-semibold text-[#173C58]">Google Gemini API</span>
                <span>Transcript analysis, Vitality scoring explanations, creative variations, and coaching (only when GEMINI_API_KEY is configured).</span>
              </div>
              <div className="py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                <span className="font-semibold text-[#173C58]">Deepgram Speech-to-Text</span>
                <span>Word-level speech transcription and speaker diarization (only when DEEPGRAM_API_KEY is configured).</span>
              </div>
              <div className="py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                <span className="font-semibold text-[#173C58]">Cloudflare R2 / Object Storage</span>
                <span>Encrypted server-side media storage and pre-signed streaming when R2 credentials are configured; otherwise sandbox local disk.</span>
              </div>
              <div className="py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                <span className="font-semibold text-[#173C58]">Stripe Billing &amp; Resend Email</span>
                <span>Subscription checkout, portal management, and transactional verification/reset emails when keys are active.</span>
              </div>
              <div className="py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                <span className="font-semibold text-[#173C58]">Social Platform OAuth APIs</span>
                <span>YouTube, Instagram, TikTok, LinkedIn, and Facebook publishing strictly via official user-authorized OAuth scopes.</span>
              </div>
            </div>
          </GlassSurface>
        </section>

        <section id="copyright" className="scroll-mt-20">
          <GlassSurface className="p-6 sm:p-8 space-y-4">
            <div className="flex items-center gap-2.5 text-[#399FE2]">
              <Scale className="h-5 w-5" />
              <h2 className="font-display text-xl font-bold text-[#173C58]">
                3. Acceptable Use &amp; Copyright Policy
              </h2>
            </div>
            <div className="space-y-3 text-sm leading-relaxed text-[#6F899D]">
              <p>
                <strong className="text-[#173C58]">Creator Rights Attestation:</strong> LOOP never
                represents or warrants that user-uploaded video, audio, or third-party footage is
                copyright-free or cleared for commercial redistribution. Every upload requires
                explicit confirmation that you own the rights or hold lawful written permission to
                edit and publish the material.
              </p>
              <p>
                <strong className="text-[#173C58]">Licensed Audio &amp; B-Roll:</strong> LOOP provides
                synthesized placeholder background audio beds inside Creative Studio; any custom
                music tracks or B-roll overlays you upload remain your sole licensing responsibility.
              </p>
              <p>
                <strong className="text-[#173C58]">Prohibited Conduct:</strong> Uploading unauthorized
                copyrighted broadcasts, attempting to scrape platforms without official OAuth, probing
                internal network endpoints, or automating spam distribution violates LOOP Acceptable
                Use and results in workspace termination.
              </p>
            </div>
          </GlassSurface>
        </section>

        <section id="takedown" className="scroll-mt-20">
          <GlassSurface variant="elevated" className="p-6 sm:p-8 space-y-5">
            <div>
              <h2 className="font-display text-xl font-bold text-[#173C58]">
                4. Submit a Copyright / DMCA Takedown Notice
              </h2>
              <p className="mt-1 text-sm text-[#6F899D]">
                Rights holders or authorized agents can file a formal takedown request below. Every
                submission is logged directly for compliance review.
              </p>
            </div>

            {error && (
              <div className="p-3.5 rounded-xl bg-red-50 border border-red-200 text-xs text-red-700">
                {error}
              </div>
            )}

            {ticket && (
              <div className="p-4 rounded-xl bg-[#EDF8FF] border border-[#399FE2]/30 text-xs text-[#173C58] space-y-1">
                <div className="flex items-center gap-2 font-semibold">
                  <CheckCircle2 className="h-4 w-4 text-[#399FE2]" />
                  <span>Notice Recorded · Reference ID {ticket.id}</span>
                </div>
                <p className="text-[#6F899D]">
                  Target: {ticket.targetUrlOrId} · Status: {ticket.status} · Recorded{' '}
                  {new Date(ticket.createdAt).toLocaleString()}
                </p>
              </div>
            )}

            <form onSubmit={handleSubmitComplaint} className="space-y-4">
              <div className="grid sm:grid-cols-2 gap-4">
                <GlassInput
                  label="Rights holder or agent name"
                  required
                  value={reporterName}
                  onChange={(e) => setReporterName(e.target.value)}
                  placeholder="Alex Rivera"
                />
                <GlassInput
                  label="Contact email"
                  type="email"
                  required
                  value={reporterEmail}
                  onChange={(e) => setReporterEmail(e.target.value)}
                  placeholder="legal@rightsholder.org"
                />
              </div>

              <GlassInput
                label="Target LOOP URL, Project ID, or Clip ID"
                required
                value={targetUrlOrId}
                onChange={(e) => setTargetUrlOrId(e.target.value)}
                placeholder="https://loop.studio/clips/... or clip ID"
              />

              <GlassTextarea
                label="Description of copyrighted work and claim details"
                rows={3}
                required
                value={workDescription}
                onChange={(e) => setWorkDescription(e.target.value)}
                placeholder="Identify the copyrighted recording, original publication URL, and unauthorized segments."
              />

              <label className="flex items-start gap-2.5 p-3.5 rounded-xl bg-[#F8FCFF] border border-[#399FE2]/15 text-xs text-[#173C58] cursor-pointer">
                <input
                  type="checkbox"
                  checked={goodFaithAttested}
                  onChange={(e) => setGoodFaithAttested(e.target.checked)}
                  className="mt-0.5 accent-[#399FE2]"
                />
                <span>
                  I state under good-faith belief that the disputed use is not authorized by the
                  copyright owner, its agent, or the law, and that this notice is accurate.
                </span>
              </label>

              <div className="flex justify-end">
                <GlassButton type="submit" loading={submitting} disabled={!goodFaithAttested}>
                  Submit Copyright Notice
                </GlassButton>
              </div>
            </form>
          </GlassSurface>
        </section>
      </main>
    </div>
  );
}
