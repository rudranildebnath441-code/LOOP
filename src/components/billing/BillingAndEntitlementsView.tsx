import React, { useCallback, useEffect, useState } from 'react';
import {
  AlertCircle,
  Check,
  CreditCard,
  ExternalLink,
  FileText,
  RotateCcw,
  ShieldCheck,
} from 'lucide-react';
import { apiRequest } from '../../lib/api.ts';
import type {
  BillingInvoiceRecord,
  EntitlementStatePayload,
  PlanTier,
  UsageLedgerEntry,
} from '../../types/loop.ts';
import { GlassButton, GlassSurface, StatusLabel } from '../ui/Glass.tsx';

function formatBytes(bytes: number): string {
  if (!bytes) return '0 MB';
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function BillingAndEntitlementsView({
  realtimeTick = 0,
  onRefresh,
  onError,
  onNotice,
}: {
  realtimeTick?: number;
  onRefresh: () => Promise<void>;
  onError: (msg: string | null) => void;
  onNotice: (msg: string | null) => void;
}) {
  const [state, setState] = useState<EntitlementStatePayload | null>(null);
  const [invoices, setInvoices] = useState<BillingInvoiceRecord[]>([]);
  const [ledger, setLedger] = useState<UsageLedgerEntry[]>([]);
  const [loading, setLoading] = useState(true);
  const [checkoutTier, setCheckoutTier] = useState<PlanTier | null>(null);
  const [openingPortal, setOpeningPortal] = useState(false);
  const [canceling, setCanceling] = useState(false);
  const [restoring, setRestoring] = useState(false);

  const loadEntitlements = useCallback(async () => {
    setLoading(true);
    try {
      const [data, invRes, ledRes] = await Promise.all([
        apiRequest<EntitlementStatePayload>('/api/billing/entitlements'),
        apiRequest<{ invoices: BillingInvoiceRecord[] }>('/api/billing/invoices'),
        apiRequest<{ ledger: UsageLedgerEntry[] }>('/api/billing/ledger'),
      ]);
      setState(data);
      setInvoices(invRes.invoices || []);
      setLedger(ledRes.ledger || []);
    } catch (err: any) {
      onError(err.message || 'Unable to load workspace billing entitlements.');
    } finally {
      setLoading(false);
    }
  }, [onError]);

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const checkoutFlag = params.get('checkout');
    const sessionId = params.get('session_id');
    if (checkoutFlag === 'success' && sessionId) {
      apiRequest<{ entitlement?: EntitlementStatePayload }>('/api/billing/reconcile', {
        method: 'POST',
        body: { sessionId },
      })
        .then((res) => {
          if (res.entitlement) setState(res.entitlement);
          onNotice('Stripe subscription verified and workspace entitlements updated.');
          window.history.replaceState({}, '', window.location.pathname);
          void loadEntitlements();
          void onRefresh();
        })
        .catch((err: any) => {
          onError(err.message || 'Unable to reconcile Stripe checkout session.');
        });
    } else {
      void loadEntitlements();
    }
  }, [loadEntitlements, onError, onNotice, onRefresh, realtimeTick]);

  const handleCheckout = async (targetTier: Exclude<PlanTier, 'free'>) => {
    setCheckoutTier(targetTier);
    onError(null);
    onNotice(null);
    try {
      const res = await apiRequest<{ url: string }>('/api/billing/checkout', {
        method: 'POST',
        body: { targetTier },
      });
      if (res.url) {
        window.location.assign(res.url);
      }
    } catch (err: any) {
      onError(err.message || 'Unable to create Stripe Checkout session.');
    } finally {
      setCheckoutTier(null);
    }
  };

  const handlePortal = async () => {
    setOpeningPortal(true);
    onError(null);
    try {
      const res = await apiRequest<{ url: string }>('/api/billing/portal', { method: 'POST' });
      if (res.url) {
        window.location.assign(res.url);
      }
    } catch (err: any) {
      onError(err.message || 'Unable to open Stripe Billing Portal.');
    } finally {
      setOpeningPortal(false);
    }
  };

  const handleCancelSubscription = async () => {
    setCanceling(true);
    onError(null);
    try {
      await apiRequest('/api/billing/cancel', { method: 'POST' });
      onNotice('Subscription scheduled for cancellation at period end.');
      await loadEntitlements();
      await onRefresh();
    } catch (err: any) {
      onError(err.message || 'Unable to cancel subscription.');
    } finally {
      setCanceling(false);
    }
  };

  const handleRestoreSubscription = async () => {
    setRestoring(true);
    onError(null);
    try {
      await apiRequest('/api/billing/restore', { method: 'POST' });
      onNotice('Subscription restored — automatic renewal is active again.');
      await loadEntitlements();
      await onRefresh();
    } catch (err: any) {
      onError(err.message || 'Unable to restore subscription.');
    } finally {
      setRestoring(false);
    }
  };

  const handleChangeOrCheckout = async (targetTier: Exclude<PlanTier, 'free'>) => {
    const hasActiveSub = Boolean(sub && sub.planTier !== 'free' && sub.status === 'active');
    if (hasActiveSub) {
      setCheckoutTier(targetTier);
      onError(null);
      try {
        await apiRequest('/api/billing/change-plan', {
          method: 'POST',
          body: { targetTier },
        });
        onNotice(`Plan switched to ${targetTier.toUpperCase()}.`);
        await loadEntitlements();
        await onRefresh();
      } catch (err: any) {
        onError(err.message || 'Unable to switch subscription plan.');
      } finally {
        setCheckoutTier(null);
      }
      return;
    }
    await handleCheckout(targetTier);
  };

  if (loading && !state) {
    return (
      <GlassSurface className="p-8 text-center text-sm text-[#6F899D]">
        Loading subscription tiers and monthly metering...
      </GlassSurface>
    );
  }

  const plan = state?.plan;
  const sub = state?.subscription;
  const usage = state?.usage;

  const meters = plan && usage
    ? [
        {
          label: 'Source Video Processing',
          usedDisplay: `${usage.sourceHours.toFixed(2)}h`,
          limitDisplay: `${plan.sourceHoursPerMonth}h`,
          pct: Math.min(100, Math.round((usage.sourceHours / Math.max(0.1, plan.sourceHoursPerMonth)) * 100)),
        },
        {
          label: 'AI Clip Candidates',
          usedDisplay: String(usage.aiCandidates),
          limitDisplay: String(plan.aiCandidatesPerMonth),
          pct: Math.min(100, Math.round((usage.aiCandidates / Math.max(1, plan.aiCandidatesPerMonth)) * 100)),
        },
        {
          label: '1080p Studio Renders',
          usedDisplay: String(usage.renderedClips),
          limitDisplay: String(plan.renderedClipsPerMonth),
          pct: Math.min(100, Math.round((usage.renderedClips / Math.max(1, plan.renderedClipsPerMonth)) * 100)),
        },
        {
          label: 'Downloaded Exports',
          usedDisplay: String(usage.downloadedExports),
          limitDisplay: String(plan.downloadedExportsPerMonth),
          pct: Math.min(100, Math.round((usage.downloadedExports / Math.max(1, plan.downloadedExportsPerMonth)) * 100)),
        },
        {
          label: 'Connected Accounts',
          usedDisplay: String(usage.connectedAccounts),
          limitDisplay: String(plan.maxConnectedAccounts),
          pct: Math.min(100, Math.round((usage.connectedAccounts / Math.max(1, plan.maxConnectedAccounts)) * 100)),
        },
        {
          label: 'Workspaces',
          usedDisplay: String(usage.workspacesCount),
          limitDisplay: String(plan.maxWorkspaces),
          pct: Math.min(100, Math.round((usage.workspacesCount / Math.max(1, plan.maxWorkspaces)) * 100)),
        },
      ]
    : [];

  return (
    <div className="space-y-6">
      {/* Current Subscription Summary */}
      <GlassSurface className="p-6 flex flex-wrap items-center justify-between gap-4">
        <div className="space-y-1">
          <div className="flex flex-wrap items-center gap-3">
            <CreditCard className="h-5 w-5 text-[#399FE2]" />
            <h2 className="font-display text-xl font-bold text-[#173C58]">
              Billing &amp; Workspace Entitlements
            </h2>
            {sub && <StatusLabel status={sub.status} label={`${plan?.name || sub.planTier} · ${sub.status}`} />}
          </div>
          <p className="text-sm text-[#6F899D]">
            Metering cycle: <span className="font-mono-tabular text-[#173C58]">{state?.periodMonth}</span> ·{' '}
            Resets: <span className="font-mono-tabular text-[#173C58]">{state?.resetDate ? new Date(state.resetDate).toLocaleDateString() : 'Next month'}</span> ·{' '}
            Stripe: <span className="font-mono-tabular text-[#173C58] capitalize">{state?.stripeMode || 'unconfigured'}</span> ·{' '}
            Storage: <span className="font-mono-tabular text-[#173C58]">{formatBytes(usage?.storageBytes || 0)}</span>
          </p>
          {sub?.cancelAtPeriodEnd && sub.currentPeriodEnd && (
            <p className="text-xs text-amber-700">
              Scheduled to cancel on {new Date(sub.currentPeriodEnd).toLocaleDateString()}.
            </p>
          )}
          {sub?.gracePeriodEndsAt && (
            <p className="text-xs text-red-700">
              Payment past due — 5-day grace period active until{' '}
              {new Date(sub.gracePeriodEndsAt).toLocaleDateString()}.
            </p>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          <GlassButton
            size="sm"
            variant="secondary"
            loading={openingPortal}
            onClick={handlePortal}
          >
            Stripe Billing Portal <ExternalLink className="h-3.5 w-3.5" />
          </GlassButton>
          {sub && sub.planTier !== 'free' && sub.cancelAtPeriodEnd && (
            <GlassButton
              size="sm"
              variant="secondary"
              loading={restoring}
              onClick={handleRestoreSubscription}
            >
              <RotateCcw className="h-3.5 w-3.5" /> Restore Subscription
            </GlassButton>
          )}
          {sub && sub.planTier !== 'free' && !sub.cancelAtPeriodEnd && (
            <GlassButton
              size="sm"
              variant="ghost"
              loading={canceling}
              onClick={handleCancelSubscription}
            >
              Cancel at period end
            </GlassButton>
          )}
        </div>
      </GlassSurface>

      {/* Usage Warnings (>= 80% or reached) */}
      {(state?.warnings || []).length > 0 && (
        <GlassSurface variant="icy" className="p-4 space-y-2">
          <div className="flex items-center gap-2 text-[#173C58] font-semibold text-sm">
            <AlertCircle className="h-4 w-4 text-[#399FE2]" />
            Usage Threshold Notice
          </div>
          <div className="space-y-1 text-xs text-[#6F899D]">
            {state!.warnings.map((w) => (
              <p key={w.metric}>
                · {w.label}: <span className="font-mono-tabular font-semibold text-[#173C58]">{w.percent}%</span>{' '}
                {w.reached ? '(Limit reached — existing projects and downloads stay accessible)' : '(Approaching monthly cap)'}
              </p>
            ))}
          </div>
        </GlassSurface>
      )}

      {!state?.stripeConfigured && (
        <GlassSurface className="p-4 flex items-start gap-3 text-xs text-[#6F899D]">
          <ShieldCheck className="h-4 w-4 text-[#399FE2] shrink-0 mt-0.5" />
          <span>
            Server notice: <span className="font-mono-tabular text-[#173C58]">STRIPE_SECRET_KEY</span> is not configured in this environment, so live Stripe Checkout &amp; Customer Portal redirects will return an honest configuration error until credentials are added.
          </span>
        </GlassSurface>
      )}

      {/* Metering Grid */}
      <div className="grid sm:grid-cols-2 lg:grid-cols-3 gap-4">
        {meters.map((m) => (
          <GlassSurface key={m.label} className="p-5 space-y-2.5">
            <div className="flex items-center justify-between text-xs">
              <span className="font-medium text-[#173C58]">{m.label}</span>
              <span className="font-mono-tabular text-[#6F899D]">
                {m.usedDisplay} / {m.limitDisplay}
              </span>
            </div>
            <div className="h-2 w-full rounded-full bg-white/85 border border-[#399FE2]/15 overflow-hidden">
              <div
                className={`h-full loop-transition ${m.pct >= 95 ? 'bg-amber-500' : 'bg-[#399FE2]'}`}
                style={{ width: `${m.pct}%` }}
              />
            </div>
            <p className="font-mono-tabular text-[11px] text-[#6F899D]">{m.pct}% of monthly allowance</p>
          </GlassSurface>
        ))}
      </div>

      {/* 4-Tier Plan Comparison */}
      <div className="grid md:grid-cols-2 xl:grid-cols-4 gap-5">
        {(state?.allPlans || []).map((tierDef) => {
          const isCurrent = plan?.tier === tierDef.tier;
          return (
            <GlassSurface
              key={tierDef.tier}
              variant={isCurrent ? 'elevated' : 'default'}
              className="p-6 flex flex-col justify-between gap-5"
            >
              <div className="space-y-3">
                <div className="flex items-center justify-between gap-2">
                  <h3 className="font-display text-lg font-bold text-[#173C58]">{tierDef.name}</h3>
                  {isCurrent && <StatusLabel status="active" label="Current" />}
                </div>
                <p className="font-display text-3xl font-bold text-[#399FE2] tabular-nums">
                  ${tierDef.monthlyPriceUsd}
                  <span className="text-xs font-normal text-[#6F899D]"> / month</span>
                </p>
                <p className="text-xs text-[#6F899D] leading-relaxed">{tierDef.summary}</p>
                <ul className="pt-3 border-t border-[#399FE2]/12 space-y-2 text-xs text-[#173C58]">
                  {tierDef.features.map((feat) => (
                    <li key={feat} className="flex items-start gap-2">
                      <Check className="h-3.5 w-3.5 text-[#399FE2] shrink-0 mt-0.5" />
                      <span>{feat}</span>
                    </li>
                  ))}
                </ul>
              </div>

              {tierDef.tier === 'free' ? (
                <GlassButton size="sm" variant="secondary" disabled>
                  {isCurrent ? 'Current Free tier' : 'Included baseline'}
                </GlassButton>
              ) : (
                <GlassButton
                  size="sm"
                  variant={isCurrent ? 'secondary' : 'primary'}
                  disabled={isCurrent}
                  loading={checkoutTier === tierDef.tier}
                  onClick={() => handleChangeOrCheckout(tierDef.tier as Exclude<PlanTier, 'free'>)}
                >
                  {isCurrent
                    ? 'Active plan'
                    : sub && sub.planTier !== 'free' && sub.status === 'active'
                      ? `Switch to ${tierDef.name}`
                      : `Upgrade to ${tierDef.name}`}
                </GlassButton>
              )}
            </GlassSurface>
          );
        })}
      </div>

      {/* Invoices History & Monthly Usage Ledger */}
      <div className="grid lg:grid-cols-2 gap-5">
        <GlassSurface className="p-6 space-y-3">
          <div className="flex items-center gap-2 text-[#173C58]">
            <FileText className="h-4 w-4 text-[#399FE2]" />
            <h3 className="font-display text-base font-semibold">Invoices History</h3>
          </div>
          {invoices.length === 0 ? (
            <p className="text-xs text-[#6F899D]">
              No Stripe invoices recorded for this workspace yet.
            </p>
          ) : (
            <div className="divide-y divide-[#399FE2]/10 text-xs">
              {invoices.map((inv) => (
                <div key={inv.id} className="py-2.5 flex items-center justify-between gap-3">
                  <div>
                    <p className="font-mono-tabular font-semibold text-[#173C58]">
                      {(inv.amountPaidCents / 100).toFixed(2)} {inv.currency.toUpperCase()} · {inv.status}
                    </p>
                    <p className="font-mono-tabular text-[11px] text-[#6F899D]">
                      {new Date(inv.createdAt).toLocaleDateString()} · {inv.stripeInvoiceId}
                    </p>
                  </div>
                  {(inv.hostedInvoiceUrl || inv.invoicePdfUrl) && (
                    <a
                      href={inv.hostedInvoiceUrl || inv.invoicePdfUrl || '#'}
                      target="_blank"
                      rel="noreferrer"
                      className="inline-flex items-center gap-1 text-[#399FE2] hover:underline"
                    >
                      Receipt <ExternalLink className="h-3 w-3" />
                    </a>
                  )}
                </div>
              ))}
            </div>
          )}
        </GlassSurface>

        <GlassSurface className="p-6 space-y-3">
          <h3 className="font-display text-base font-semibold text-[#173C58]">
            Monthly Usage Ledger ({state?.periodMonth})
          </h3>
          {ledger.length === 0 ? (
            <p className="text-xs text-[#6F899D]">No metered workspace actions logged this cycle.</p>
          ) : (
            <div className="divide-y divide-[#399FE2]/10 text-xs max-h-64 overflow-y-auto pr-1">
              {ledger.slice(0, 20).map((entry) => (
                <div key={entry.id} className="py-2 flex items-center justify-between gap-3">
                  <div className="min-w-0">
                    <p className="font-medium text-[#173C58] truncate">
                      {entry.description || entry.metricName.replace(/_/g, ' ')}
                    </p>
                    <p className="font-mono-tabular text-[11px] text-[#6F899D]">
                      {entry.metricName} · {new Date(entry.createdAt).toLocaleString()}
                    </p>
                  </div>
                  <span className="font-mono-tabular font-semibold text-[#399FE2] shrink-0">
                    +{entry.quantity}
                  </span>
                </div>
              ))}
            </div>
          )}
        </GlassSurface>
      </div>
    </div>
  );
}
