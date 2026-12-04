-- Run this once in Supabase: Dashboard > SQL Editor > New query > paste > Run.

-- History: names, page counts and dates only. The PDF files never leave the user's device.
create table if not exists public.documents (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade default auth.uid(),
  name text not null,
  pages int,
  size_bytes bigint,
  last_action text,
  downloaded_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists documents_user_updated on public.documents (user_id, updated_at desc);
alter table public.documents enable row level security;
drop policy if exists "own documents" on public.documents;
create policy "own documents" on public.documents for all
  using (auth.uid() = user_id) with check (auth.uid() = user_id);

-- Passes: one row per successful payment. Written only by the server (service role).
create table if not exists public.passes (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  payment_id text not null unique,
  order_id text,
  amount_paise int not null,
  valid_until timestamptz not null,
  created_at timestamptz not null default now()
);
create index if not exists passes_user_valid on public.passes (user_id, valid_until desc);
alter table public.passes enable row level security;
drop policy if exists "read own passes" on public.passes;
create policy "read own passes" on public.passes for select using (auth.uid() = user_id);

-- Payment log for support and reconciliation. No browser access at all.
create table if not exists public.payments (
  order_id text primary key,
  user_id uuid references auth.users(id) on delete set null,
  amount_paise int,
  status text not null default 'created',
  payment_id text,
  created_at timestamptz not null default now(),
  paid_at timestamptz
);
alter table public.payments enable row level security;
