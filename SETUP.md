# Going live: accounts and payments

**Pilot mode:** while `PAYMENTS_ENABLED` is not `true`, accounts and history work but everything (downloads included) is free, and the landing page shows free-pilot wording. You can run the pilot with only the Supabase step and the two Supabase variables (`SUPABASE_URL`, `SUPABASE_ANON_KEY`); Razorpay is needed only when you switch payments on.

The editor works without any of this (everything unlocked). Once the steps below are done, the site gets
sign-up and login, document history, and the ₹30 / 15-day pass. Downloads and exports need an active pass;
opening and editing stay free.

## 1. Supabase (accounts and history)

1. Create a free project at https://supabase.com.
2. SQL Editor → New query → paste `supabase/schema.sql` → Run.
3. Authentication → URL Configuration: set **Site URL** to your Netlify address (for example `https://your-site.netlify.app`)
   and add `https://your-site.netlify.app/app/` under **Redirect URLs**.
4. Settings → API: copy the **Project URL**, the **anon public** key and the **service_role** key.

## 2. Razorpay (payments)

1. Sign up at https://razorpay.com and switch the dashboard to **Test mode**.
2. Account & Settings → API Keys → Generate test key. Copy the **Key ID** and **Key Secret**.
3. Account & Settings → Webhooks → Add: URL `https://your-site.netlify.app/api/razorpay-webhook`,
   events `payment.captured` and `order.paid`, and a secret you make up. Keep that secret.
4. For real money: complete Razorpay's KYC (business details, bank account, and the website's
   Terms, Privacy, Refunds and Contact pages, which are on the landing page), then generate **live**
   keys and replace the test ones in Netlify.

## 3. Netlify (environment variables)

Site configuration → Environment variables → add:

| Name | Value |
| --- | --- |
| `SUPABASE_URL` | Supabase Project URL |
| `SUPABASE_ANON_KEY` | Supabase anon public key |
| `SUPABASE_SERVICE_ROLE_KEY` | Supabase service_role key (secret) |
| `RAZORPAY_KEY_ID` | Razorpay Key ID |
| `RAZORPAY_KEY_SECRET` | Razorpay Key Secret (secret) |
| `RAZORPAY_WEBHOOK_SECRET` | the webhook secret you chose (secret) |
| `PAYMENTS_ENABLED` | leave unset for the free pilot; set to `true` to start charging |
| `PASS_PRICE_PAISE` | optional, default `3000` (₹30) |
| `PASS_DAYS` | optional, default `15` |

Then Deploys → Trigger deploy. Test with Razorpay's test UPI ID `success@razorpay` or a test card.

## 4. Your details on the landing page

In `src/landing.html`, set `CONTACT_EMAIL` and `BUSINESS` near the bottom, then run `python3 build.py`.
Razorpay checks that the Terms, Privacy, Refunds and Contact pages show your real contact details.

## How it fits together

- `site/index.html`: one-screen landing page that scrolls sideways (built from `src/landing.html`).
- `site/app/index.html`: the editor (built from `src/app.html`, `src/engine.js`, `src/account.js`).
- `netlify/functions`: `/api/config` (public settings), `/api/create-order`, `/api/verify-payment`,
  `/api/razorpay-webhook`. Passes are only ever written by these functions, never by the browser.
- PDFs never leave the browser. Supabase stores email, file names, page counts and dates.
  Optional copies of the last 12 files stay in the browser's own storage on that device.
