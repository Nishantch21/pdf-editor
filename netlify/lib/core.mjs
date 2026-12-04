// Shared helpers for the Netlify functions. No dependencies: Supabase and Razorpay are called over their REST APIs.
import crypto from 'node:crypto';

// Public defaults for this site's Supabase project (safe to publish: the anon key only allows what row-level security permits).
// Netlify environment variables override them.
const PUBLIC_DEFAULTS = {
  SUPABASE_URL: 'https://vxsrtdwohbvzpijduvqv.supabase.co',
  SUPABASE_ANON_KEY: 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6InZ4c3J0ZHdvaGJ2enBpamR1dnF2Iiwicm9sZSI6ImFub24iLCJpYXQiOjE3OTYzNjk2NTksImV4cCI6MjExMTk0NTY1OX0.ICK3kCDmnplfA9ZdnEaEfD-FieU2I8kpL4Ah22yP1PI',
};
export const env = (k, d) => process.env[k] || PUBLIC_DEFAULTS[k] || d;
export const PRICE = () => parseInt(env('PASS_PRICE_PAISE', '3000'), 10); // ₹30
export const DAYS = () => parseInt(env('PASS_DAYS', '15'), 10);

export const json = (status, body) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', 'cache-control': 'no-store' } });
export const fail = (status, error) => json(status, { error });

export function missing(...keys) { return keys.filter((k) => !env(k)); }

// Who is calling? Checks the Supabase access token sent by the editor.
export async function userFrom(req) {
  const auth = req.headers.get('authorization') || '';
  const token = auth.startsWith('Bearer ') ? auth.slice(7) : '';
  if (!token || token === 'undefined') return null;
  const r = await fetch(env('SUPABASE_URL') + '/auth/v1/user', { headers: { apikey: env('SUPABASE_ANON_KEY'), authorization: 'Bearer ' + token } });
  if (!r.ok) return null;
  const u = await r.json();
  return u && u.id ? u : null;
}

// Supabase REST with the service role (server only; bypasses row-level security).
export async function db(path, { method = 'GET', body, prefer } = {}) {
  const key = env('SUPABASE_SERVICE_ROLE_KEY');
  const r = await fetch(env('SUPABASE_URL') + '/rest/v1/' + path, {
    method, body: body ? JSON.stringify(body) : undefined,
    headers: { apikey: key, authorization: 'Bearer ' + key, 'content-type': 'application/json', ...(prefer ? { prefer } : {}) },
  });
  const text = await r.text();
  if (!r.ok) { const e = new Error('db ' + r.status + ' ' + text); e.status = r.status; e.body = text; throw e; }
  return text ? JSON.parse(text) : null;
}

export async function razorpay(path, { method = 'GET', body } = {}) {
  const basic = Buffer.from(env('RAZORPAY_KEY_ID') + ':' + env('RAZORPAY_KEY_SECRET')).toString('base64');
  const r = await fetch('https://api.razorpay.com/v1/' + path, { method, body: body ? JSON.stringify(body) : undefined, headers: { authorization: 'Basic ' + basic, 'content-type': 'application/json' } });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) { const e = new Error('razorpay ' + r.status + ' ' + JSON.stringify(j)); e.status = r.status; throw e; }
  return j;
}

export const hmac = (secret, data) => crypto.createHmac('sha256', secret).update(data).digest('hex');
export function safeEqual(a, b) { const x = Buffer.from(String(a)), y = Buffer.from(String(b)); return x.length === y.length && crypto.timingSafeEqual(x, y); }

// Give a user 15 days, stacked on any time they still have. Idempotent per payment id.
export async function grantPass(userId, paymentId, orderId, amount) {
  const existing = await db(`passes?payment_id=eq.${encodeURIComponent(paymentId)}&select=valid_until`);
  if (existing && existing[0]) return existing[0];
  const latest = await db(`passes?user_id=eq.${userId}&select=valid_until&order=valid_until.desc&limit=1`);
  const now = Date.now();
  const from = latest && latest[0] ? Math.max(now, Date.parse(latest[0].valid_until)) : now;
  const validUntil = new Date(from + DAYS() * 86400000).toISOString();
  try {
    const rows = await db('passes', { method: 'POST', prefer: 'return=representation', body: { user_id: userId, payment_id: paymentId, order_id: orderId, amount_paise: amount, valid_until: validUntil } });
    return rows[0];
  } catch (e) {
    if (e.status === 409) { const again = await db(`passes?payment_id=eq.${encodeURIComponent(paymentId)}&select=valid_until`); if (again && again[0]) return again[0]; }
    throw e;
  }
}
