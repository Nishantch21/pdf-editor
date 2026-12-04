// Starts a ₹30 payment: creates a Razorpay order tied to the logged-in user.
import { env, json, fail, missing, userFrom, razorpay, db, PRICE } from '../lib/core.mjs';
export default async (req) => {
  if (req.method !== 'POST') return fail(405, 'Use POST.');
  if (env('PAYMENTS_ENABLED') !== 'true') return fail(503, 'Payments are off during the pilot. Everything is free for now.');
  const miss = missing('SUPABASE_URL', 'SUPABASE_ANON_KEY', 'SUPABASE_SERVICE_ROLE_KEY', 'RAZORPAY_KEY_ID', 'RAZORPAY_KEY_SECRET');
  if (miss.length) { console.error('missing env', miss); return fail(503, 'Payments aren’t set up yet. Please try again later.'); }
  const user = await userFrom(req);
  if (!user) return fail(401, 'Please log in again, then retry.');
  try {
    const amount = PRICE();
    const order = await razorpay('orders', { method: 'POST', body: { amount, currency: 'INR', receipt: ('pass_' + user.id).slice(0, 40), notes: { user_id: user.id, product: 'pass_15d' } } });
    await db('payments', { method: 'POST', body: { order_id: order.id, user_id: user.id, amount_paise: amount, status: 'created' } }).catch((e) => console.warn('payments log', e.message));
    return json(200, { orderId: order.id, amount, currency: 'INR', keyId: env('RAZORPAY_KEY_ID') });
  } catch (e) { console.error(e); return fail(502, 'We couldn’t start the payment. Please try again in a minute.'); }
};
export const config = { path: '/api/create-order' };
