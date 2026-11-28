import React, { useState } from 'react';
import { ArrowLeft, CheckCircle2, Info, Mail } from 'lucide-react';
import { useAuth } from '../context/AuthContext.tsx';
import { apiRequest } from '../lib/api.ts';
import type { AuthSessionPayload } from '../types/loop.ts';
import { GlassButton, GlassInput, GlassSurface, LoopWordmark } from '../components/ui/Glass.tsx';
import type { AppRoute } from './MarketingPage.tsx';

export function AuthPage({
  mode,
  onNavigate,
}: {
  mode: 'login' | 'register' | 'forgot-password' | 'reset-password' | 'verify';
  onNavigate: (route: AppRoute) => void;
}) {
  const { setSessionData, capabilities } = useAuth();
  const [fullName, setFullName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [token, setToken] = useState(() => {
    const params = new URLSearchParams(window.location.search);
    return params.get('token') || '';
  });
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(() => {
    const params = new URLSearchParams(window.location.search);
    const oauthErr = params.get('oauth_error');
    if (!oauthErr) return null;
    if (oauthErr === 'not_configured') {
      return 'Google Sign-In is not configured on this server (missing GOOGLE_CLIENT_ID / GOOGLE_CLIENT_SECRET).';
    }
    if (oauthErr === 'invalid_state') {
      return 'Google Sign-In session expired. Please try again.';
    }
    return `Google Sign-In could not complete (${oauthErr}).`;
  });
  const [notice, setNotice] = useState<string | null>(null);

  const googleCap = capabilities.find((c) => c.key === 'google_auth');

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setNotice(null);
    setSubmitting(true);

    try {
      if (mode === 'register') {
        const res = await apiRequest<AuthSessionPayload & { emailVerificationSent?: boolean }>(
          '/api/auth/register',
          {
            method: 'POST',
            body: { fullName, email, password },
          }
        );
        setSessionData(res);
        onNavigate('/onboarding');
      } else if (mode === 'login') {
        const res = await apiRequest<AuthSessionPayload>('/api/auth/login', {
          method: 'POST',
          body: { email, password },
        });
        setSessionData(res);
        onNavigate(res.profile.onboardingCompleted ? '/app' : '/onboarding');
      } else if (mode === 'forgot-password') {
        const res = await apiRequest<{ ok: boolean; message: string }>('/api/auth/forgot-password', {
          method: 'POST',
          body: { email },
        });
        setNotice(res.message);
      } else if (mode === 'reset-password') {
        await apiRequest('/api/auth/reset-password', {
          method: 'POST',
          body: { token, password },
        });
        setNotice('Password updated. You can now sign in with your new password.');
      } else if (mode === 'verify') {
        await apiRequest('/api/auth/verify-email', {
          method: 'POST',
          body: { token },
        });
        setNotice('Email verified successfully.');
      }
    } catch (err: any) {
      setError(err.message || 'Authentication request failed.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleGoogleSignIn = () => {
    setError(null);
    if (!googleCap?.configured) {
      setNotice(
        'Google Sign-In is currently unavailable because GOOGLE_CLIENT_ID / GOOGLE_CLIENT_SECRET are not configured on this server. Please sign in or register with email below.'
      );
      return;
    }
    window.location.href = '/api/auth/google';
  };

  return (
    <div className="min-h-screen flex flex-col justify-between p-6">
      <div className="max-w-[1200px] w-full mx-auto flex items-center justify-between">
        <LoopWordmark onClick={() => onNavigate('/')} />
        <button
          type="button"
          onClick={() => onNavigate('/')}
          className="inline-flex items-center gap-1.5 text-sm font-medium text-[#6F899D] hover:text-[#173C58] loop-transition cursor-pointer"
        >
          <ArrowLeft className="h-4 w-4" />
          Back to home
        </button>
      </div>

      <div className="w-full max-w-md mx-auto my-12">
        <GlassSurface variant="elevated" className="p-7 sm:p-8 space-y-6">
          <div className="space-y-1.5">
            <h1 className="font-display text-2xl font-bold text-[#173C58]">
              {mode === 'register'
                ? 'Create your LOOP workspace'
                : mode === 'login'
                  ? 'Welcome back to LOOP'
                  : mode === 'forgot-password'
                    ? 'Reset your password'
                    : mode === 'reset-password'
                      ? 'Set a new password'
                      : 'Verify your email'}
            </h1>
            <p className="text-sm text-[#6F899D]">
              {mode === 'register'
                ? 'Start building your Creator DNA and transforming long-form video.'
                : mode === 'login'
                  ? 'Sign in to access your Creator DNA, projects, and studio.'
                  : mode === 'forgot-password'
                    ? 'Enter your email address to request a password reset.'
                    : mode === 'reset-password'
                      ? 'Enter your reset token and choose a new password.'
                      : 'Paste the verification token sent to your email.'}
            </p>
          </div>

          {(mode === 'login' || mode === 'register') && (
            <>
              <GlassButton
                variant="secondary"
                className="w-full"
                onClick={handleGoogleSignIn}
              >
                <svg className="h-4 w-4" viewBox="0 0 24 24" aria-hidden="true">
                  <path
                    fill="#4285F4"
                    d="M21.35 11.1H12v3.2h5.35c-.25 1.4-1.05 2.55-2.25 3.35v2.75h3.6c2.1-1.95 3.35-4.8 3.35-8.15 0-.75-.05-1.45-.15-2.15h-.55z"
                  />
                  <path
                    fill="#34A853"
                    d="M12 22c3.05 0 5.6-1 7.45-2.75l-3.6-2.75c-1 .65-2.3 1.05-3.85 1.05-2.95 0-5.45-2-6.35-4.7H1.95v2.85C3.8 19.35 7.6 22 12 22z"
                  />
                  <path
                    fill="#FBBC05"
                    d="M5.65 12.85c-.25-.65-.35-1.35-.35-2.1s.1-1.45.35-2.1V5.8H1.95C1.2 7.3.75 9 .75 10.75s.45 3.45 1.2 4.95l3.7-2.85z"
                  />
                  <path
                    fill="#EA4335"
                    d="M12 4.45c1.65 0 3.15.55 4.3 1.7l3.25-3.25C17.6 1.1 15.05 0 12 0 7.6 0 3.8 2.65 1.95 6.3l3.7 2.85C6.55 6.45 9.05 4.45 12 4.45z"
                  />
                </svg>
                Continue with Google
                {!googleCap?.configured && (
                  <span className="text-xs text-[#6F899D]">(Not configured)</span>
                )}
              </GlassButton>

              <div className="relative flex items-center justify-center">
                <div className="w-full border-t border-[#399FE2]/15" />
                <span className="px-3 text-xs text-[#6F899D] bg-white/70 whitespace-nowrap">
                  or with email
                </span>
                <div className="w-full border-t border-[#399FE2]/15" />
              </div>
            </>
          )}

          {error && (
            <div className="p-3.5 rounded-xl bg-red-50/90 border border-red-200 text-xs text-red-700">
              {error}
            </div>
          )}

          {notice && (
            <div className="p-3.5 rounded-xl bg-[#EDF8FF] border border-[#399FE2]/25 text-xs text-[#173C58] flex items-start gap-2">
              <Info className="h-4 w-4 text-[#399FE2] shrink-0 mt-0.5" />
              <span>{notice}</span>
            </div>
          )}

          <form onSubmit={handleSubmit} className="space-y-4">
            {mode === 'register' && (
              <GlassInput
                label="Full name"
                type="text"
                required
                placeholder="Maya Lin"
                value={fullName}
                onChange={(e) => setFullName(e.target.value)}
              />
            )}

            {(mode === 'login' || mode === 'register' || mode === 'forgot-password') && (
              <GlassInput
                label="Email address"
                type="email"
                required
                placeholder="you@studio.com"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
              />
            )}

            {(mode === 'reset-password' || mode === 'verify') && (
              <GlassInput
                label="Verification token"
                type="text"
                required
                placeholder="Paste token"
                value={token}
                onChange={(e) => setToken(e.target.value)}
              />
            )}

            {(mode === 'login' || mode === 'register' || mode === 'reset-password') && (
              <GlassInput
                label={mode === 'reset-password' ? 'New password' : 'Password'}
                type="password"
                required
                minLength={8}
                placeholder="At least 8 characters"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
              />
            )}

            <GlassButton type="submit" className="w-full" loading={submitting}>
              {mode === 'register'
                ? 'Create account'
                : mode === 'login'
                  ? 'Sign in'
                  : mode === 'forgot-password'
                    ? 'Request password reset'
                    : mode === 'reset-password'
                      ? 'Update password'
                      : 'Verify email'}
            </GlassButton>
          </form>

          <div className="pt-2 border-t border-[#399FE2]/12 flex flex-wrap items-center justify-between gap-2 text-xs text-[#6F899D]">
            {mode === 'login' && (
              <>
                <button
                  type="button"
                  onClick={() => onNavigate('/auth/register')}
                  className="hover:text-[#173C58] cursor-pointer"
                >
                  Need an account? Sign up
                </button>
                <button
                  type="button"
                  onClick={() => onNavigate('/auth/forgot-password')}
                  className="hover:text-[#173C58] cursor-pointer"
                >
                  Forgot password?
                </button>
              </>
            )}

            {mode === 'register' && (
              <button
                type="button"
                onClick={() => onNavigate('/auth/login')}
                className="hover:text-[#173C58] cursor-pointer"
              >
                Already have an account? Sign in
              </button>
            )}

            {(mode === 'forgot-password' || mode === 'reset-password' || mode === 'verify') && (
              <button
                type="button"
                onClick={() => onNavigate('/auth/login')}
                className="inline-flex items-center gap-1 hover:text-[#173C58] cursor-pointer"
              >
                <Mail className="h-3.5 w-3.5" />
                Return to sign in
              </button>
            )}
          </div>
        </GlassSurface>
      </div>

      <div className="max-w-[1200px] w-full mx-auto flex flex-wrap items-center justify-center gap-4 text-xs text-[#6F899D]">
        <span className="inline-flex items-center gap-1.5">
          <CheckCircle2 className="h-3.5 w-3.5 text-[#399FE2]" />
          Session cookies are HttpOnly and server-verified
        </span>
        <span aria-hidden="true">·</span>
        <button
          type="button"
          onClick={() => onNavigate('/legal')}
          className="hover:text-[#173C58] underline cursor-pointer"
        >
          Privacy, AI &amp; Copyright Policy
        </button>
      </div>
    </div>
  );
}
