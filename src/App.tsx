import React, { useCallback, useEffect, useState } from 'react';
import { AuthProvider, useAuth } from './context/AuthContext.tsx';
import { AuthPage } from './pages/AuthPage.tsx';
import { MarketingPage, type AppRoute } from './pages/MarketingPage.tsx';
import { OnboardingPage } from './pages/OnboardingPage.tsx';
import { WorkspaceApp } from './pages/WorkspaceApp.tsx';
import { LegalPage } from './pages/LegalPage.tsx';
import { LoopWordmark } from './components/ui/Glass.tsx';

const VALID_ROUTES = new Set<AppRoute>([
  '/',
  '/auth/login',
  '/auth/register',
  '/auth/forgot-password',
  '/auth/reset-password',
  '/auth/verify',
  '/onboarding',
  '/app',
  '/app/studio',
  '/app/calendar',
  '/app/analytics',
  '/app/media',
  '/app/creator-dna',
  '/app/accounts',
  '/app/autopilot',
  '/app/billing',
  '/app/settings',
  '/legal',
]);

function normalizePath(pathname: string): AppRoute {
  return VALID_ROUTES.has(pathname as AppRoute) ? (pathname as AppRoute) : '/';
}

function RouterShell() {
  const { session, loading } = useAuth();
  const [route, setRoute] = useState<AppRoute>(() => normalizePath(window.location.pathname));

  const navigate = useCallback((next: AppRoute) => {
    if (window.location.pathname !== next) {
      window.history.pushState({}, '', next);
    }
    setRoute(next);
    window.scrollTo({ top: 0 });
  }, []);

  useEffect(() => {
    const onPopState = () => {
      setRoute(normalizePath(window.location.pathname));
    };
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, []);

  // Protected route enforcement
  useEffect(() => {
    if (loading) return;
    const isProtected = route === '/onboarding' || route.startsWith('/app');
    const isAuthScreen = route.startsWith('/auth/');

    if (isProtected && !session) {
      navigate('/auth/login');
      return;
    }

    if (session && isAuthScreen && route !== '/auth/verify') {
      navigate(session.profile.onboardingCompleted ? '/app' : '/onboarding');
      return;
    }

    if (session && route.startsWith('/app') && !session.profile.onboardingCompleted) {
      navigate('/onboarding');
    }
  }, [loading, route, session, navigate]);

  if (loading && (route.startsWith('/app') || route === '/onboarding')) {
    return (
      <div className="min-h-screen flex flex-col items-center justify-center gap-4">
        <LoopWordmark />
        <p className="text-sm text-[#6F899D]">Restoring workspace session...</p>
      </div>
    );
  }

  if (route === '/') {
    return <MarketingPage onNavigate={navigate} />;
  }

  if (route === '/legal') {
    return <LegalPage onNavigate={navigate} />;
  }

  if (route === '/auth/login') return <AuthPage mode="login" onNavigate={navigate} />;
  if (route === '/auth/register') return <AuthPage mode="register" onNavigate={navigate} />;
  if (route === '/auth/forgot-password') return <AuthPage mode="forgot-password" onNavigate={navigate} />;
  if (route === '/auth/reset-password') return <AuthPage mode="reset-password" onNavigate={navigate} />;
  if (route === '/auth/verify') return <AuthPage mode="verify" onNavigate={navigate} />;

  if (route === '/onboarding') {
    return session ? <OnboardingPage onNavigate={navigate} /> : null;
  }

  return session ? <WorkspaceApp route={route} onNavigate={navigate} /> : null;
}

class LoopErrorBoundary extends React.Component<
  { children: React.ReactNode },
  { hasError: boolean; message: string }
> {
  constructor(props: { children: React.ReactNode }) {
    super(props);
    this.state = { hasError: false, message: '' };
  }

  static getDerivedStateFromError(error: unknown) {
    return {
      hasError: true,
      message: error instanceof Error ? error.message : 'An unexpected interface error occurred.',
    };
  }

  render() {
    if (this.state.hasError) {
      return (
        <div className="min-h-screen flex items-center justify-center p-6 bg-[#EDF8FF]">
          <div className="max-w-md w-full rounded-3xl bg-white/85 backdrop-blur-xl border border-[#399FE2]/25 shadow-xl p-8 text-center space-y-4">
            <div className="flex justify-center">
              <LoopWordmark />
            </div>
            <h1 className="font-display text-xl font-bold text-[#173C58]">Something interrupted this view</h1>
            <p className="text-sm text-[#6F899D]">{this.state.message}</p>
            <div className="flex items-center justify-center gap-3 pt-2">
              <button
                type="button"
                onClick={() => window.location.reload()}
                className="px-4 py-2 rounded-xl bg-[#399FE2] text-white text-sm font-medium hover:bg-[#2E8AC8] cursor-pointer"
              >
                Reload LOOP
              </button>
              <button
                type="button"
                onClick={() => {
                  window.location.href = '/';
                }}
                className="px-4 py-2 rounded-xl bg-white border border-[#399FE2]/25 text-[#173C58] text-sm font-medium hover:bg-[#EDF8FF] cursor-pointer"
              >
                Return home
              </button>
            </div>
          </div>
        </div>
      );
    }
    return this.props.children;
  }
}

export default function App() {
  return (
    <LoopErrorBoundary>
      <AuthProvider>
        <RouterShell />
      </AuthProvider>
    </LoopErrorBoundary>
  );
}

