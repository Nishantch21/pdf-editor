// Called by the editor after Razorpay Checkout succeeds. Checks the signature, then grants the pass.
import { env, json, fail, missing, userFrom, razorpay, db, hmac, safeEqual, grantPass, PRICE } from '../lib/core.mjs';
export default async (req) => {
  if (req.method !== 'POST') return fail(405, 'Use POST.');
  if (env('PAYMENTS_ENABLED') !== 'true') return fail(503, 'Payments are off during the pilot.');
  if (missing('SUPABASE_URL', 'SUPABASE_SERVICE_ROLE_KEY', 'RAZORPAY_KEY_SECRET').length) return fail(503, 'Payments aren’t set up yet.');
  const user = await userFrom(req);
  if (!user) return fail(401, 'Please log in again. Your payment is safe and the pass will be added.');
  const b = await req.json().catch(() => ({}));
  const { razorpay_order_id: orderId, razorpay_payment_id: paymentId, razorpay_signature: sig } = b;
  if (!orderId || !paymentId || !sig) return fail(400, 'The payment details were incomplete.');
  if (!safeEqual(hmac(env('RAZORPAY_KEY_SECRET'), orderId + '|' + paymentId), sig)) return fail(400, 'We couldn’t confirm that payment.');
  try {
    const order = await razorpay('orders/' + orderId);
    if (!order.notes || order.notes.user_id !== user.id) return fail(403, 'That payment belongs to a different account.');
    if (order.amount < PRICE()) return fail(400, 'The amount paid doesn’t match the pass price.');
    const pass = await grantPass(user.id, paymentId, orderId, order.amount);
    await db(`payments?order_id=eq.${encodeURIComponent(orderId)}`, { method: 'PATCH', body: { status: 'paid', payment_id: paymentId, paid_at: new Date().toISOString() } }).catch(() => { });
    return json(200, { validUntil: pass.valid_until });
  } catch (e) { console.error(e); return fail(502, 'We received your payment but couldn’t confirm it yet.'); }
};
export const config = { path: '/api/verify-payment' };
