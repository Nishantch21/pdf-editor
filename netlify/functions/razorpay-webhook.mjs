// Backup path: Razorpay tells us about captured payments even if the buyer closed the tab.
// In Razorpay Dashboard > Webhooks, add https://YOUR-SITE/api/razorpay-webhook with events payment.captured and order.paid.
import { env, json, fail, hmac, safeEqual, grantPass, db, PRICE } from '../lib/core.mjs';
export default async (req) => {
  if (req.method !== 'POST') return fail(405, 'Use POST.');
  const secret = env('RAZORPAY_WEBHOOK_SECRET'); if (!secret) return fail(503, 'Webhook secret not set.');
  const raw = await req.text();
  if (!safeEqual(hmac(secret, raw), req.headers.get('x-razorpay-signature') || '')) return fail(400, 'Bad signature.');
  const evt = JSON.parse(raw);
  const pay = evt.payload && evt.payload.payment && evt.payload.payment.entity;
  if (!pay || !['payment.captured', 'order.paid'].includes(evt.event)) return json(200, { ignored: true });
  const userId = pay.notes && pay.notes.user_id;
  let uid = userId;
  if (!uid && pay.order_id) { const rows = await db(`payments?order_id=eq.${encodeURIComponent(pay.order_id)}&select=user_id`).catch(() => []); uid = rows && rows[0] && rows[0].user_id; }
  if (!uid) return json(200, { ignored: 'no user' });
  if (pay.amount < PRICE() || pay.currency !== 'INR') return json(200, { ignored: 'amount' });
  try {
    await grantPass(uid, pay.id, pay.order_id, pay.amount);
    if (pay.order_id) await db(`payments?order_id=eq.${encodeURIComponent(pay.order_id)}`, { method: 'PATCH', body: { status: 'paid', payment_id: pay.id, paid_at: new Date().toISOString() } }).catch(() => { });
    return json(200, { ok: true });
  } catch (e) { console.error(e); return fail(500, 'retry'); }
};
export const config = { path: '/api/razorpay-webhook' };
