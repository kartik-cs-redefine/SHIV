-- SHIV · Academic Excellence — Supabase Postgres Schema
-- Run this script (or the safe migration block at the bottom) in Supabase Dashboard -> SQL Editor

create table if not exists public.user_progress (
  user_id uuid primary key references auth.users(id) on delete cascade,
  display_name text default '',
  tracker jsonb not null default '{}'::jsonb,
  learnt jsonb not null default '{}'::jsonb,
  theme text not null default 'light' check (theme in ('light', 'dark')),
  updated_at timestamptz not null default now()
);

alter table public.user_progress enable row level security;

drop policy if exists "Users can view own progress" on public.user_progress;
create policy "Users can view own progress"
  on public.user_progress for select to authenticated
  using (auth.uid() = user_id);

drop policy if exists "Users can insert own progress" on public.user_progress;
create policy "Users can insert own progress"
  on public.user_progress for insert to authenticated
  with check (auth.uid() = user_id);

drop policy if exists "Users can update own progress" on public.user_progress;
create policy "Users can update own progress"
  on public.user_progress for update to authenticated
  using (auth.uid() = user_id)
  with check (auth.uid() = user_id);

drop policy if exists "Users can delete own progress" on public.user_progress;
create policy "Users can delete own progress"
  on public.user_progress for delete to authenticated
  using (auth.uid() = user_id);

create or replace function public.set_updated_at()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  new.updated_at = now();
  return new;
end;
$$;

drop trigger if exists trg_user_progress_updated_at on public.user_progress;
create trigger trg_user_progress_updated_at
  before update on public.user_progress
  for each row execute function public.set_updated_at();

create table if not exists public.alert_subscriptions (
  user_id uuid primary key references auth.users(id) on delete cascade,
  email text default '',
  email_enabled boolean not null default false,
  telegram_token text default null,
  telegram_chat_id text default '',
  telegram_username text default '',
  telegram_enabled boolean not null default false,
  github_handle text default '',
  leetcode_handle text default '',
  alert_gh_6h boolean not null default true,
  alert_gh_1h boolean not null default true,
  alert_lc_6h boolean not null default true,
  alert_lc_1h boolean not null default true,
  alert_todo_daily boolean not null default true,
  todo_alert_hour_ist integer not null default 20 check (todo_alert_hour_ist between 6 and 23),
  pending_todos_count integer not null default 0 check (pending_todos_count >= 0),
  last_notified jsonb not null default '{}'::jsonb,
  updated_at timestamptz not null default now()
);

alter table public.alert_subscriptions enable row level security;

drop policy if exists "Users can view own alerts" on public.alert_subscriptions;
create policy "Users can view own alerts"
  on public.alert_subscriptions for select to authenticated
  using (auth.uid() = user_id);

drop policy if exists "Users can insert own alerts" on public.alert_subscriptions;
create policy "Users can insert own alerts"
  on public.alert_subscriptions for insert to authenticated
  with check (auth.uid() = user_id);

drop policy if exists "Users can update own alerts" on public.alert_subscriptions;
create policy "Users can update own alerts"
  on public.alert_subscriptions for update to authenticated
  using (auth.uid() = user_id)
  with check (auth.uid() = user_id);

drop policy if exists "Users can delete own alerts" on public.alert_subscriptions;
create policy "Users can delete own alerts"
  on public.alert_subscriptions for delete to authenticated
  using (auth.uid() = user_id);

drop trigger if exists trg_alert_subscriptions_updated_at on public.alert_subscriptions;
create trigger trg_alert_subscriptions_updated_at
  before update on public.alert_subscriptions
  for each row execute function public.set_updated_at();

-- Safe idempotent migration for existing deployments (fixes unique empty-string collision & aligns defaults/indexes)
alter table public.alert_subscriptions drop constraint if exists alert_subscriptions_telegram_token_key;
alter table public.alert_subscriptions alter column telegram_token drop default;
alter table public.alert_subscriptions alter column todo_alert_hour_ist set default 20;
update public.alert_subscriptions set telegram_token = null where telegram_token = '';

create unique index if not exists idx_alert_subs_tg_token_unique
  on public.alert_subscriptions (telegram_token)
  where telegram_token is not null and telegram_token <> '';

create index if not exists idx_alert_subs_active
  on public.alert_subscriptions (user_id)
  where email_enabled = true or telegram_enabled = true;
