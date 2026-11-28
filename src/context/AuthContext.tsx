import React, { createContext, useCallback, useContext, useEffect, useState } from 'react';
import { apiRequest, setActiveWorkspaceHeader } from '../lib/api.ts';
import type { AuthSessionPayload, IntegrationCapability } from '../types/loop.ts';

interface AuthContextValue {
  session: AuthSessionPayload | null;
  loading: boolean;
  capabilities: IntegrationCapability[];
  activeWorkspaceId: string | null;
  switchWorkspace: (workspaceId: string) => Promise<void>;
  refreshSession: () => Promise<AuthSessionPayload | null>;
  setSessionData: (data: AuthSessionPayload | null) => void;
  logout: () => Promise<void>;
}

const AuthContext = createContext<AuthContextValue | null>(null);

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const [session, setSession] = useState<AuthSessionPayload | null>(null);
  const [loading, setLoading] = useState(true);
  const [capabilities, setCapabilities] = useState<IntegrationCapability[]>([]);
  const [activeWorkspaceId, setActiveWorkspaceId] = useState<string | null>(null);

  const refreshSession = useCallback(async () => {
    try {
      const data = await apiRequest<AuthSessionPayload>('/api/auth/me');
      setSession(data);
      setActiveWorkspaceId(data.workspace.id);
      setActiveWorkspaceHeader(data.workspace.id);
      return data;
    } catch {
      setSession(null);
      setActiveWorkspaceId(null);
      setActiveWorkspaceHeader(null);
      return null;
    }
  }, []);

  const switchWorkspace = useCallback(async (workspaceId: string) => {
    setActiveWorkspaceHeader(workspaceId);
    setActiveWorkspaceId(workspaceId);
    const data = await apiRequest<AuthSessionPayload>('/api/auth/me');
    setSession(data);
  }, []);

  useEffect(() => {
    let active = true;
    Promise.all([
      apiRequest<AuthSessionPayload>('/api/auth/me').catch(() => null),
      apiRequest<{ capabilities: IntegrationCapability[] }>('/api/integrations/status').catch(() => ({
        capabilities: [],
      })),
    ]).then(([me, caps]) => {
      if (!active) return;
      setSession(me);
      if (me?.workspace?.id) {
        setActiveWorkspaceId(me.workspace.id);
        setActiveWorkspaceHeader(me.workspace.id);
      }
      setCapabilities(caps.capabilities || []);
      setLoading(false);
    });
    return () => {
      active = false;
    };
  }, []);

  const logout = useCallback(async () => {
    try {
      await apiRequest('/api/auth/logout', { method: 'POST' });
    } finally {
      setSession(null);
      setActiveWorkspaceId(null);
      setActiveWorkspaceHeader(null);
    }
  }, []);

  const setSessionData = useCallback((data: AuthSessionPayload | null) => {
    setSession(data);
    if (data?.workspace?.id) {
      setActiveWorkspaceId(data.workspace.id);
      setActiveWorkspaceHeader(data.workspace.id);
    } else {
      setActiveWorkspaceId(null);
      setActiveWorkspaceHeader(null);
    }
  }, []);

  return (
    <AuthContext.Provider
      value={{
        session,
        loading,
        capabilities,
        activeWorkspaceId,
        switchWorkspace,
        refreshSession,
        setSessionData,
        logout,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth() {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used inside AuthProvider');
  return ctx;
}
