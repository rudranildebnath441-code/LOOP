import crypto from 'node:crypto';
import { getPublicAppUrl } from '../config/env.ts';
import { getDb } from '../db/sqlite.ts';
import { createNotification, recordAuditLog } from './auditService.ts';
import type { BillingInvoiceRecord, PlanTier } from '../../src/types/loop.ts';

function getStripePriceMap(): Record<Exclude<PlanTier, 'free'>, string | null> {
  return {
    creator: process.env.STRIPE_PRICE_CREATOR_MONTHLY?.trim() || null,
    pro: process.env.STRIPE_PRICE_PRO_MONTHLY?.trim() || null,
    agency: process.env.STRIPE_PRICE_AGENCY_MONTHLY?.trim() || null,
  };
}

function resolveTierFromPriceId(priceId: string | undefined): PlanTier | null {
  if (!priceId) return null;
  const map = getStripePriceMap();
  if (priceId === map.creator) return 'creator';
  if (priceId === map.pro) return 'pro';
  if (priceId === map.agency) return 'agency';
  return null;
}

async function stripeRequest(
  method: 'GET' | 'POST',
  endpoint: string,
  params?: Record<string, string>
): Promise<Record<string, any>> {
  const secretKey = process.env.STRIPE_SECRET_KEY?.trim();
  if (!secretKey) {
    throw new Error(
      'Stripe billing is not configured on this server. Set STRIPE_SECRET_KEY and STRIPE_PRICE_*_MONTHLY environment variables.'
    );
  }
  const init: RequestInit = {
    method,
    headers: {
      Authorization: `Bearer ${secretKey}`,
    },
  };
  if (method === 'POST' && params) {
    (init.headers as Record<string, string>)['Content-Type'] = 'application/x-www-form-urlencoded';
    init.body = new URLSearchParams(params);
  }
  const res = await fetch(`https://api.stripe.com/v1${endpoint}`, init);
  const json = (await res.json()) as Record<string, any>;
  if (!res.ok) {
    throw new Error(json?.error?.message || `Stripe API error (${res.status})`);
  }
  return json;
}

async function stripePostForm(endpoint: string, params: Record<string, string>) {
  return stripeRequest('POST', endpoint, params);
}

export async function createStripeCheckoutSession(params: {
  workspaceId: string;
  userId: string;
  userEmail: string;
  targetTier: Exclude<PlanTier, 'free'>;
}): Promise<{ checkoutUrl: string; url: string }> {
  const secretKey = process.env.STRIPE_SECRET_KEY?.trim();
  const priceMap = getStripePriceMap();
  const priceId = priceMap[params.targetTier];

  if (!secretKey) {
    throw new Error(
      'Stripe billing is not configured. Add STRIPE_SECRET_KEY, STRIPE_WEBHOOK_SECRET, and Stripe price IDs to enable live checkout.'
    );
  }
  if (!priceId) {
    throw new Error(
      `Stripe price ID for "${params.targetTier}" is not configured (set STRIPE_PRICE_${params.targetTier.toUpperCase()}_MONTHLY).`
    );
  }

  const db = getDb();
  const sub = db
    .prepare('SELECT stripe_customer_id FROM subscriptions WHERE workspace_id = ?')
    .get(params.workspaceId) as { stripe_customer_id: string | null } | undefined;

  const appUrl = getPublicAppUrl();
  const form: Record<string, string> = {
    mode: 'subscription',
    'line_items[0][price]': priceId,
    'line_items[0][quantity]': '1',
    success_url: `${appUrl}/app/billing?checkout=success&session_id={CHECKOUT_SESSION_ID}`,
    cancel_url: `${appUrl}/app/billing?checkout=canceled`,
    'metadata[workspaceId]': params.workspaceId,
    'metadata[userId]': params.userId,
    'metadata[targetTier]': params.targetTier,
    'subscription_data[metadata][workspaceId]': params.workspaceId,
    'subscription_data[metadata][targetTier]': params.targetTier,
  };

  if (sub?.stripe_customer_id) {
    form.customer = sub.stripe_customer_id;
  } else {
    form.customer_email = params.userEmail;
  }

  const session = await stripePostForm('/checkout/sessions', form);
  if (!session.url) {
    throw new Error('Stripe did not return a checkout URL.');
  }

  recordAuditLog({
    userId: params.userId,
    workspaceId: params.workspaceId,
    action: 'billing.checkout_initiated',
    resourceType: 'subscription',
    metadata: { targetTier: params.targetTier, sessionId: session.id },
  });

  const checkoutUrl = String(session.url);
  return { checkoutUrl, url: checkoutUrl };
}

export async function createStripePortalSession(
  workspaceId: string
): Promise<{ portalUrl: string; url: string }> {
  if (!process.env.STRIPE_SECRET_KEY?.trim()) {
    throw new Error('Stripe billing is not configured on this server.');
  }
  const db = getDb();
  const sub = db
    .prepare('SELECT stripe_customer_id FROM subscriptions WHERE workspace_id = ?')
    .get(workspaceId) as { stripe_customer_id: string | null } | undefined;

  if (!sub?.stripe_customer_id) {
    throw new Error('No Stripe customer record exists for this workspace yet. Upgrade to a paid plan first.');
  }

  const appUrl = getPublicAppUrl();
  const portal = await stripePostForm('/billing_portal/sessions', {
    customer: sub.stripe_customer_id,
    return_url: `${appUrl}/app/billing`,
  });

  const portalUrl = String(portal.url);
  return { portalUrl, url: portalUrl };
}

export async function cancelWorkspaceSubscription(workspaceId: string, userId: string): Promise<void> {
  if (!process.env.STRIPE_SECRET_KEY?.trim()) {
    throw new Error('Stripe billing is not configured on this server.');
  }
  const db = getDb();
  const sub = db
    .prepare('SELECT stripe_subscription_id FROM subscriptions WHERE workspace_id = ?')
    .get(workspaceId) as { stripe_subscription_id: string | null } | undefined;

  if (!sub?.stripe_subscription_id) {
    throw new Error('No active paid Stripe subscription is attached to this workspace.');
  }

  await stripePostForm(`/subscriptions/${encodeURIComponent(sub.stripe_subscription_id)}`, {
    cancel_at_period_end: 'true',
  });

  const now = new Date().toISOString();
  db.prepare('UPDATE subscriptions SET cancel_at_period_end = 1, updated_at = ? WHERE workspace_id = ?').run(
    now,
    workspaceId
  );

  recordAuditLog({
    userId,
    workspaceId,
    action: 'billing.cancel_scheduled',
    resourceType: 'subscription',
    resourceId: sub.stripe_subscription_id,
  });
}

export async function restoreWorkspaceSubscription(workspaceId: string, userId: string): Promise<void> {
  if (!process.env.STRIPE_SECRET_KEY?.trim()) {
    throw new Error('Stripe billing is not configured on this server.');
  }
  const db = getDb();
  const sub = db
    .prepare('SELECT stripe_subscription_id, cancel_at_period_end FROM subscriptions WHERE workspace_id = ?')
    .get(workspaceId) as { stripe_subscription_id: string | null; cancel_at_period_end: number } | undefined;

  if (!sub?.stripe_subscription_id) {
    throw new Error('No paid Stripe subscription exists to restore.');
  }

  await stripePostForm(`/subscriptions/${encodeURIComponent(sub.stripe_subscription_id)}`, {
    cancel_at_period_end: 'false',
  });

  const now = new Date().toISOString();
  db.prepare('UPDATE subscriptions SET cancel_at_period_end = 0, updated_at = ? WHERE workspace_id = ?').run(
    now,
    workspaceId
  );

  recordAuditLog({
    userId,
    workspaceId,
    action: 'billing.subscription_restored',
    resourceType: 'subscription',
    resourceId: sub.stripe_subscription_id,
  });
}

export async function changeWorkspacePlan(params: {
  workspaceId: string;
  userId: string;
  userEmail: string;
  targetTier: PlanTier;
}): Promise<{ mode: 'updated' | 'checkout' | 'downgraded_at_period_end'; checkoutUrl?: string }> {
  if (params.targetTier === 'free') {
    await cancelWorkspaceSubscription(params.workspaceId, params.userId);
    return { mode: 'downgraded_at_period_end' };
  }

  if (!process.env.STRIPE_SECRET_KEY?.trim()) {
    throw new Error('Stripe billing is not configured on this server.');
  }

  const db = getDb();
  const sub = db
    .prepare('SELECT stripe_subscription_id, status FROM subscriptions WHERE workspace_id = ?')
    .get(params.workspaceId) as { stripe_subscription_id: string | null; status: string } | undefined;

  if (!sub?.stripe_subscription_id || sub.status === 'canceled') {
    const checkout = await createStripeCheckoutSession({
      workspaceId: params.workspaceId,
      userId: params.userId,
      userEmail: params.userEmail,
      targetTier: params.targetTier,
    });
    return { mode: 'checkout', checkoutUrl: checkout.checkoutUrl };
  }

  const priceId = getStripePriceMap()[params.targetTier];
  if (!priceId) {
    throw new Error(`Stripe price ID for "${params.targetTier}" is not configured.`);
  }

  const remoteSub = await stripeRequest('GET', `/subscriptions/${encodeURIComponent(sub.stripe_subscription_id)}`);
  const itemId = remoteSub.items?.data?.[0]?.id;
  if (!itemId) {
    throw new Error('Could not locate existing Stripe subscription item.');
  }

  await stripePostForm(`/subscriptions/${encodeURIComponent(sub.stripe_subscription_id)}`, {
    'items[0][id]': String(itemId),
    'items[0][price]': priceId,
    cancel_at_period_end: 'false',
    proration_behavior: 'create_prorations',
    'metadata[targetTier]': params.targetTier,
  });

  const now = new Date().toISOString();
  db.exec('BEGIN');
  try {
    db.prepare(
      `UPDATE subscriptions SET plan_tier = ?, cancel_at_period_end = 0, updated_at = ? WHERE workspace_id = ?`
    ).run(params.targetTier, now, params.workspaceId);
    db.prepare('UPDATE workspaces SET plan_tier = ?, updated_at = ? WHERE id = ?').run(
      params.targetTier,
      now,
      params.workspaceId
    );
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }

  recordAuditLog({
    userId: params.userId,
    workspaceId: params.workspaceId,
    action: 'billing.plan_changed',
    resourceType: 'subscription',
    resourceId: sub.stripe_subscription_id,
    metadata: { targetTier: params.targetTier },
  });

  return { mode: 'updated' };
}

export async function reconcileCheckoutSession(params: {
  sessionId: string;
  workspaceId: string;
  userId: string;
}): Promise<{ reconciled: boolean; planTier: PlanTier }> {
  if (!process.env.STRIPE_SECRET_KEY?.trim()) {
    throw new Error('Stripe billing is not configured.');
  }

  const session = await stripeRequest(
    'GET',
    `/checkout/sessions/${encodeURIComponent(params.sessionId)}?expand[]=subscription`
  );

  if (session.metadata?.workspaceId && session.metadata.workspaceId !== params.workspaceId) {
    throw new Error('Checkout session does not belong to this workspace.');
  }
  if (session.status !== 'complete' && session.payment_status !== 'paid') {
    throw new Error('Stripe checkout session has not completed payment yet.');
  }

  const targetTier = (session.metadata?.targetTier as PlanTier | undefined) || 'creator';
  const subObj = typeof session.subscription === 'object' ? session.subscription : null;
  const periodStart = subObj?.current_period_start
    ? new Date(Number(subObj.current_period_start) * 1000).toISOString()
    : new Date().toISOString();
  const periodEnd = subObj?.current_period_end
    ? new Date(Number(subObj.current_period_end) * 1000).toISOString()
    : null;

  const db = getDb();
  const now = new Date().toISOString();
  db.exec('BEGIN');
  try {
    db.prepare(
      `UPDATE subscriptions
       SET stripe_customer_id = COALESCE(?, stripe_customer_id),
           stripe_subscription_id = COALESCE(?, stripe_subscription_id),
           plan_tier = ?,
           status = 'active',
           cancel_at_period_end = 0,
           current_period_start = ?,
           current_period_end = COALESCE(?, current_period_end),
           grace_period_ends_at = NULL,
           updated_at = ?
       WHERE workspace_id = ?`
    ).run(
      session.customer || null,
      subObj?.id || session.subscription || null,
      targetTier,
      periodStart,
      periodEnd,
      now,
      params.workspaceId
    );

    db.prepare('UPDATE workspaces SET plan_tier = ?, updated_at = ? WHERE id = ?').run(
      targetTier,
      now,
      params.workspaceId
    );
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }

  recordAuditLog({
    userId: params.userId,
    workspaceId: params.workspaceId,
    action: 'billing.checkout_reconciled',
    resourceType: 'subscription',
    resourceId: String(session.id),
    metadata: { targetTier },
  });

  return { reconciled: true, planTier: targetTier };
}

function upsertInvoiceRow(workspaceId: string, invoiceObj: Record<string, any>) {
  if (!invoiceObj?.id) return;
  const db = getDb();
  const now = invoiceObj.created
    ? new Date(Number(invoiceObj.created) * 1000).toISOString()
    : new Date().toISOString();
  const periodStart = invoiceObj.period_start
    ? new Date(Number(invoiceObj.period_start) * 1000).toISOString()
    : null;
  const periodEnd = invoiceObj.period_end
    ? new Date(Number(invoiceObj.period_end) * 1000).toISOString()
    : null;

  db.prepare(
    `INSERT INTO billing_invoices (
      id, workspace_id, stripe_invoice_id, status, amount_paid_cents, amount_due_cents,
      currency, invoice_pdf_url, hosted_invoice_url, period_start, period_end, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(stripe_invoice_id) DO UPDATE SET
      status = excluded.status,
      amount_paid_cents = excluded.amount_paid_cents,
      amount_due_cents = excluded.amount_due_cents,
      invoice_pdf_url = COALESCE(excluded.invoice_pdf_url, billing_invoices.invoice_pdf_url),
      hosted_invoice_url = COALESCE(excluded.hosted_invoice_url, billing_invoices.hosted_invoice_url)`
  ).run(
    crypto.randomUUID(),
    workspaceId,
    String(invoiceObj.id),
    String(invoiceObj.status || 'open'),
    Number(invoiceObj.amount_paid || 0),
    Number(invoiceObj.amount_due || 0),
    String(invoiceObj.currency || 'usd'),
    invoiceObj.invoice_pdf || null,
    invoiceObj.hosted_invoice_url || null,
    periodStart,
    periodEnd,
    now
  );
}

export async function listWorkspaceInvoices(workspaceId: string): Promise<BillingInvoiceRecord[]> {
  const db = getDb();
  const sub = db
    .prepare('SELECT stripe_customer_id FROM subscriptions WHERE workspace_id = ?')
    .get(workspaceId) as { stripe_customer_id: string | null } | undefined;

  if (sub?.stripe_customer_id && process.env.STRIPE_SECRET_KEY?.trim()) {
    try {
      const list = await stripeRequest(
        'GET',
        `/invoices?customer=${encodeURIComponent(sub.stripe_customer_id)}&limit=12`
      );
      if (Array.isArray(list.data)) {
        for (const inv of list.data) {
          upsertInvoiceRow(workspaceId, inv);
        }
      }
    } catch {
      // keep cached invoices on transient Stripe lookup failure
    }
  }

  const rows = db
    .prepare(
      `SELECT id, workspace_id, stripe_invoice_id, status, amount_paid_cents, amount_due_cents,
              currency, invoice_pdf_url, hosted_invoice_url, period_start, period_end, created_at
       FROM billing_invoices
       WHERE workspace_id = ?
       ORDER BY created_at DESC LIMIT 24`
    )
    .all(workspaceId) as Array<Record<string, any>>;

  return rows.map((r) => ({
    id: r.id,
    workspaceId: r.workspace_id,
    stripeInvoiceId: r.stripe_invoice_id,
    status: r.status,
    amountPaidCents: Number(r.amount_paid_cents || 0),
    amountDueCents: Number(r.amount_due_cents || 0),
    currency: r.currency || 'usd',
    invoicePdfUrl: r.invoice_pdf_url || null,
    hostedInvoiceUrl: r.hosted_invoice_url || null,
    periodStart: r.period_start || null,
    periodEnd: r.period_end || null,
    createdAt: r.created_at,
  }));
}

export function verifyStripeWebhookSignature(
  rawBody: Buffer,
  signatureHeader: string | undefined,
  webhookSecret: string
): boolean {
  if (!signatureHeader || !webhookSecret) return false;
  const parts = signatureHeader.split(',');
  let timestamp = '';
  const signatures: string[] = [];

  for (const part of parts) {
    const [k, v] = part.trim().split('=');
    if (k === 't' && v) timestamp = v;
    if (k === 'v1' && v) signatures.push(v);
  }

  if (!timestamp || signatures.length === 0) return false;
  const tsNum = Number(timestamp);
  if (!Number.isFinite(tsNum) || Math.abs(Date.now() / 1000 - tsNum) > 300) {
    return false;
  }

  const signedPayload = `${timestamp}.${rawBody.toString('utf8')}`;
  const expected = crypto.createHmac('sha256', webhookSecret).update(signedPayload).digest('hex');
  const expectedBuf = Buffer.from(expected, 'hex');

  return signatures.some((sig) => {
    try {
      const sigBuf = Buffer.from(sig, 'hex');
      return sigBuf.length === expectedBuf.length && crypto.timingSafeEqual(sigBuf, expectedBuf);
    } catch {
      return false;
    }
  });
}

export function processStripeWebhookEvent(event: {
  id: string;
  type: string;
  data: { object: Record<string, any> };
}): { deduplicated: boolean } {
  const db = getDb();
  const alreadyProcessed = db
    .prepare('SELECT id FROM stripe_webhook_events WHERE id = ?')
    .get(event.id) as { id: string } | undefined;

  if (alreadyProcessed) {
    return { deduplicated: true };
  }

  const now = new Date().toISOString();
  const obj = event.data?.object || {};

  const resolveWorkspaceId = (params: {
    workspaceId?: string;
    stripeSubscriptionId?: string;
    stripeCustomerId?: string;
  }): string | undefined => {
    let targetWsId = params.workspaceId;
    if (!targetWsId && params.stripeSubscriptionId) {
      const row = db
        .prepare('SELECT workspace_id FROM subscriptions WHERE stripe_subscription_id = ?')
        .get(params.stripeSubscriptionId) as { workspace_id: string } | undefined;
      targetWsId = row?.workspace_id;
    }
    if (!targetWsId && params.stripeCustomerId) {
      const row = db
        .prepare('SELECT workspace_id FROM subscriptions WHERE stripe_customer_id = ?')
        .get(params.stripeCustomerId) as { workspace_id: string } | undefined;
      targetWsId = row?.workspace_id;
    }
    return targetWsId;
  };

  const applySubscriptionSync = (params: {
    workspaceId?: string;
    stripeCustomerId?: string;
    stripeSubscriptionId?: string;
    planTier?: PlanTier;
    status: string;
    cancelAtPeriodEnd?: boolean;
    periodStart?: number;
    periodEnd?: number;
    gracePeriodEndsAt?: string | null;
  }) => {
    const targetWsId = resolveWorkspaceId(params);
    if (!targetWsId) return;

    const currentWs = db.prepare('SELECT owner_id, plan_tier FROM workspaces WHERE id = ?').get(targetWsId) as
      | { owner_id: string; plan_tier: PlanTier }
      | undefined;
    if (!currentWs) return;

    const nextTier = params.planTier || currentWs.plan_tier || 'free';
    const startIso = params.periodStart ? new Date(params.periodStart * 1000).toISOString() : now;
    const endIso = params.periodEnd ? new Date(params.periodEnd * 1000).toISOString() : null;

    db.prepare(
      `UPDATE subscriptions
       SET stripe_customer_id = COALESCE(?, stripe_customer_id),
           stripe_subscription_id = COALESCE(?, stripe_subscription_id),
           plan_tier = ?,
           status = ?,
           cancel_at_period_end = ?,
           current_period_start = ?,
           current_period_end = COALESCE(?, current_period_end),
           grace_period_ends_at = ?,
           updated_at = ?
       WHERE workspace_id = ?`
    ).run(
      params.stripeCustomerId ?? null,
      params.stripeSubscriptionId ?? null,
      nextTier,
      params.status,
      params.cancelAtPeriodEnd ? 1 : 0,
      startIso,
      endIso,
      params.gracePeriodEndsAt ?? null,
      now,
      targetWsId
    );

    const workspacePlan =
      params.status === 'canceled' || params.status === 'unpaid' ? 'free' : nextTier;
    db.prepare('UPDATE workspaces SET plan_tier = ?, updated_at = ? WHERE id = ?').run(
      workspacePlan,
      now,
      targetWsId
    );

    recordAuditLog({
      userId: currentWs.owner_id,
      workspaceId: targetWsId,
      action: `billing.${event.type}`,
      resourceType: 'subscription',
      resourceId: params.stripeSubscriptionId || targetWsId,
      metadata: { planTier: workspacePlan, status: params.status },
    });

    if (params.status === 'past_due') {
      createNotification({
        userId: currentWs.owner_id,
        workspaceId: targetWsId,
        title: 'Subscription payment past due',
        message: 'Your recent Stripe invoice failed. You retain a 5-day grace period to update your payment method.',
        category: 'billing',
      });
    }
  };

  db.exec('BEGIN');
  try {
    db.prepare('INSERT INTO stripe_webhook_events (id, event_type, processed_at) VALUES (?, ?, ?)').run(
      event.id,
      event.type,
      now
    );

    if (event.type === 'checkout.session.completed') {
      const targetTier = (obj.metadata?.targetTier as PlanTier | undefined) || 'creator';
      applySubscriptionSync({
        workspaceId: obj.metadata?.workspaceId,
        stripeCustomerId: obj.customer,
        stripeSubscriptionId: obj.subscription,
        planTier: targetTier,
        status: 'active',
        cancelAtPeriodEnd: false,
      });
    } else if (event.type === 'customer.subscription.updated') {
      const priceId = obj.items?.data?.[0]?.price?.id;
      const tierFromPrice = resolveTierFromPriceId(priceId);
      const tierFromMeta = obj.metadata?.targetTier as PlanTier | undefined;
      applySubscriptionSync({
        workspaceId: obj.metadata?.workspaceId,
        stripeCustomerId: obj.customer,
        stripeSubscriptionId: obj.id,
        planTier: tierFromPrice || tierFromMeta,
        status: String(obj.status || 'active'),
        cancelAtPeriodEnd: Boolean(obj.cancel_at_period_end),
        periodStart: obj.current_period_start,
        periodEnd: obj.current_period_end,
        gracePeriodEndsAt: null,
      });
    } else if (event.type === 'customer.subscription.deleted') {
      applySubscriptionSync({
        workspaceId: obj.metadata?.workspaceId,
        stripeCustomerId: obj.customer,
        stripeSubscriptionId: obj.id,
        planTier: 'free',
        status: 'canceled',
        cancelAtPeriodEnd: false,
      });
    } else if (event.type === 'invoice.payment_failed') {
      const targetWsId = resolveWorkspaceId({
        workspaceId: obj.metadata?.workspaceId,
        stripeCustomerId: obj.customer,
        stripeSubscriptionId: obj.subscription,
      });
      if (targetWsId) upsertInvoiceRow(targetWsId, obj);
      const graceIso = new Date(Date.now() + 1000 * 60 * 60 * 24 * 5).toISOString();
      applySubscriptionSync({
        workspaceId: obj.metadata?.workspaceId,
        stripeCustomerId: obj.customer,
        stripeSubscriptionId: obj.subscription,
        status: 'past_due',
        gracePeriodEndsAt: graceIso,
      });
    } else if (
      event.type === 'invoice.payment_succeeded' ||
      event.type === 'invoice.paid' ||
      event.type === 'invoice.finalized'
    ) {
      const targetWsId = resolveWorkspaceId({
        workspaceId: obj.metadata?.workspaceId,
        stripeCustomerId: obj.customer,
        stripeSubscriptionId: obj.subscription,
      });
      if (targetWsId) upsertInvoiceRow(targetWsId, obj);
      if (event.type !== 'invoice.finalized') {
        applySubscriptionSync({
          workspaceId: obj.metadata?.workspaceId,
          stripeCustomerId: obj.customer,
          stripeSubscriptionId: obj.subscription,
          status: 'active',
          gracePeriodEndsAt: null,
        });
      }
    }

    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }

  return { deduplicated: false };
}
