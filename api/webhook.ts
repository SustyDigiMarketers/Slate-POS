export interface VercelRequest {
  method?: string;
  url?: string;
  headers: Record<string, string | string[] | undefined>;
  query?: Record<string, string | string[]>;
  body?: any;
  rawBody?: string | Buffer;
  [Symbol.asyncIterator]?: () => AsyncIterator<Buffer | string>;
}

export interface VercelResponse {
  status: (statusCode: number) => VercelResponse;
  json: (body: any) => VercelResponse;
  send: (body: number | string | object) => VercelResponse;
  setHeader: (name: string, value: string | string[]) => VercelResponse;
  end: () => void;
}

import {
  verifyWebhookSignature,
  getPrivilegedServerSupabase,
} from '../src/lib/subscriptionServer.js';

export const config = {
  api: {
    bodyParser: false,
  },
};

async function collectRawBody(req: VercelRequest): Promise<string> {
  if (typeof req.rawBody === 'string') return req.rawBody;
  if (Buffer.isBuffer(req.rawBody)) return req.rawBody.toString('utf8');
  if (typeof req.body === 'string') return req.body;
  if (Buffer.isBuffer(req.body)) return req.body.toString('utf8');

  if (typeof req[Symbol.asyncIterator] === 'function') {
    const chunks: Buffer[] = [];
    for await (const chunk of req as AsyncIterable<Buffer | string>) {
      chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk, 'utf8'));
    }
    return Buffer.concat(chunks).toString('utf8');
  }

  return req.body ? JSON.stringify(req.body) : '';
}

export default async function handler(req: VercelRequest, res: VercelResponse) {
  if (req.method !== 'POST') {
    return res.status(405).json({ error: 'Method Not Allowed' });
  }

  const signature = (req.headers['x-razorpay-signature'] || req.headers['X-Razorpay-Signature']) as string | undefined;
  const webhookSecret = process.env.RAZORPAY_WEBHOOK_SECRET;

  // 1. Fail Closed Security Check: Webhook secret must be explicitly configured
  if (!webhookSecret) {
    console.error('[SECURITY ALERT] RAZORPAY_WEBHOOK_SECRET is not configured on server. Failing closed.');
    return res.status(500).json({
      error: 'Security Configuration Error',
      message: 'Server webhook verification secret is unconfigured.',
    });
  }

  const rawBody = await collectRawBody(req);
  if (!rawBody) {
    return res.status(400).json({
      error: 'Empty Payload',
      message: 'Webhook request body is empty.',
    });
  }

  // 2. Timing-Safe HMAC-SHA256 Signature Verification on EXACT raw payload bytes
  const isValid = verifyWebhookSignature(rawBody, signature, webhookSecret);
  if (!isValid) {
    console.warn('[SECURITY] Rejected Razorpay webhook due to invalid HMAC-SHA256 signature.');
    return res.status(400).json({
      error: 'Invalid Signature',
      message: 'Webhook signature verification failed.',
    });
  }

  let event: any;
  try {
    event = JSON.parse(rawBody);
  } catch {
    return res.status(400).json({
      error: 'Invalid JSON',
      message: 'Webhook payload could not be parsed as valid JSON.',
    });
  }

  // 3. Extract Authoritative Gateway Event Identifiers strictly from event.id or X-Razorpay-Event-Id header (Never substitute payment or subscription IDs)
  const headerEventId = (req.headers['x-razorpay-event-id'] || req.headers['X-Razorpay-Event-Id']) as string | undefined;
  const eventId =
    (typeof headerEventId === 'string' && headerEventId.trim())
      ? headerEventId.trim()
      : (typeof event.id === 'string' && event.id.trim())
        ? event.id.trim()
        : null;

  if (!eventId) {
    return res.status(400).json({
      error: 'Missing Event Identifier',
      message: 'Webhook request missing authoritative gateway event identifier in event.id or X-Razorpay-Event-Id header.',
    });
  }

  const eventType = event.event;
  if (!eventType || typeof eventType !== 'string') {
    return res.status(400).json({
      error: 'Missing Event Type',
      message: 'Webhook payload does not contain an event type.',
    });
  }

  // 4. Currency and Authoritative Details
  const currency =
    event.payload?.payment?.entity?.currency ||
    event.payload?.order?.entity?.currency ||
    'INR';

  if (currency !== 'INR') {
    return res.status(400).json({
      error: 'Invalid Currency',
      message: `Unsupported currency: ${currency}. Only INR is supported.`,
    });
  }

  const orgId =
    event.payload?.payment?.entity?.notes?.organizationId ||
    event.payload?.subscription?.entity?.notes?.organizationId ||
    event.payload?.order?.entity?.notes?.organizationId;

  const planId =
    event.payload?.payment?.entity?.notes?.planId ||
    event.payload?.subscription?.entity?.plan_id;

  if (!orgId || !planId) {
    return res.status(400).json({
      error: 'Missing Checkout Metadata',
      message: 'Webhook payload is missing authoritative organizationId or planId in metadata/notes.',
    });
  }

  const amountPaisa =
    event.payload?.payment?.entity?.amount ||
    event.payload?.order?.entity?.amount ||
    0;

  if (!amountPaisa || amountPaisa <= 0) {
    return res.status(400).json({
      error: 'Invalid Amount',
      message: 'Webhook payload has invalid or zero payment amount.',
    });
  }

  const subId = event.payload?.subscription?.entity?.id || event.payload?.payment?.entity?.subscription_id || `sub_${eventId.slice(0, 16)}`;
  const periodDays = planId.includes('annual') ? 365 : 30;

  // 5. Require Privileged Server Supabase & Execute Atomic PostgreSQL RPC
  const supabase = getPrivilegedServerSupabase();
  if (!supabase) {
    console.error('[WEBHOOK ERROR] Privileged server Supabase client unavailable for webhook execution.');
    return res.status(503).json({
      error: 'Service Unavailable',
      message: 'Database server connection unavailable.',
    });
  }

  try {
    const { data: rpcData, error: rpcError } = await supabase.rpc('process_subscription_webhook_atomic', {
      p_event_id: eventId,
      p_event_type: eventType,
      p_org_id: orgId || '',
      p_plan_id: planId,
      p_provider_sub_id: subId,
      p_amount_paise: amountPaisa,
      p_period_days: periodDays,
      p_raw_payload: event,
    });

    if (rpcError) {
      console.error('[WEBHOOK RPC ERROR]', rpcError);
      return res.status(503).json({
        error: 'Database Error',
        message: rpcError.message || 'Atomic webhook transaction failed.',
      });
    }

    const resObj = Array.isArray(rpcData) ? rpcData[0] : rpcData;
    const status = resObj?.status || 'PROCESSED';

    if (status === 'ALREADY_PROCESSED' || status === 'PAYMENT_ALREADY_INVOICED') {
      return res.status(200).json({
        status: status.toLowerCase(),
        message: 'Event or payment was already recorded and processed.',
        eventId,
      });
    }

    if (status === 'IGNORED_UNKNOWN') {
      return res.status(200).json({
        status: 'ignored_unknown',
        message: 'Unknown event recorded safely without state mutation.',
        eventId,
        eventType,
      });
    }

    return res.status(200).json({
      status: status.toLowerCase(),
      received: true,
      eventId,
      eventType,
      subscriptionStatus: resObj?.subscriptionStatus || 'ACTIVE',
      result: resObj,
    });
  } catch (err: any) {
    console.error('[WEBHOOK EXCEPTION]', err);
    return res.status(503).json({
      error: 'Service Unavailable',
      message: err.message || 'Webhook processing failed due to database exception.',
    });
  }
}
