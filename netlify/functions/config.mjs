// Public settings for the browser. Only values that are safe to expose.
import { env, json } from '../lib/core.mjs';
export default async () => {
  if (!env('SUPABASE_URL') || !env('SUPABASE_ANON_KEY')) return json(404, { error: 'not configured' });
  return json(200, { supabaseUrl: env('SUPABASE_URL'), supabaseAnonKey: env('SUPABASE_ANON_KEY'), razorpayKeyId: env('RAZORPAY_KEY_ID') || null, paymentsEnabled: env('PAYMENTS_ENABLED') === 'true', priceInr: PRICE_INR(), days: parseInt(env('PASS_DAYS', '15'), 10) });
};
const PRICE_INR = () => parseInt(env('PASS_PRICE_PAISE', '3000'), 10) / 100;
export const config = { path: '/api/config' };
