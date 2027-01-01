-- SHIV · B.Tech Semester 4 Portal — Supabase Postgres Schema
-- Run this entire script in your Supabase Dashboard -> SQL Editor -> New Query

create table if not exists public.user_progress (
  user_id uuid primary key references auth.users(id) on delete cascade,
  display_name text default '',
  tracker jsonb not null default '{}'::jsonb,
  learnt jsonb not null default '{}'::jsonb,
  theme text not null default 'light',
  updated_at timestamptz not null default now()
);

-- Enable Row Level Security so every user can ONLY access their own progress
alter table public.user_progress enable row level security;

drop policy if exists "Users can view own progress" on public.user_progress;
create policy "Users can view own progress"
  on public.user_progress for select
  using (auth.uid() = user_id);

drop policy if exists "Users can insert own progress" on public.user_progress;
create policy "Users can insert own progress"
  on public.user_progress for insert
  with check (auth.uid() = user_id);

drop policy if exists "Users can update own progress" on public.user_progress;
create policy "Users can update own progress"
  on public.user_progress for update
  using (auth.uid() = user_id)
  with check (auth.uid() = user_id);

drop policy if exists "Users can delete own progress" on public.user_progress;
create policy "Users can delete own progress"
  on public.user_progress for delete
  using (auth.uid() = user_id);

-- Automatically refresh updated_at on every update
create or replace function public.set_updated_at()
returns trigger
language plpgsql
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

-- Notification & Streak Alert Subscriptions (Email + Telegram Bot Opt-In)
create table if not exists public.alert_subscriptions (
  user_id uuid primary key references auth.users(id) on delete cascade,
  email text default '',
  email_enabled boolean not null default false,
  telegram_token text unique default '',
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
  todo_alert_hour_ist integer not null default 21,
  pending_todos_count integer not null default 0,
  last_notified jsonb not null default '{}'::jsonb,
  updated_at timestamptz not null default now()
);

alter table public.alert_subscriptions enable row level security;

drop policy if exists "Users can view own alerts" on public.alert_subscriptions;
create policy "Users can view own alerts"
  on public.alert_subscriptions for select
  using (auth.uid() = user_id);

drop policy if exists "Users can insert own alerts" on public.alert_subscriptions;
create policy "Users can insert own alerts"
  on public.alert_subscriptions for insert
  with check (auth.uid() = user_id);

drop policy if exists "Users can update own alerts" on public.alert_subscriptions;
create policy "Users can update own alerts"
  on public.alert_subscriptions for update
  using (auth.uid() = user_id)
  with check (auth.uid() = user_id);

drop policy if exists "Users can delete own alerts" on public.alert_subscriptions;
create policy "Users can delete own alerts"
  on public.alert_subscriptions for delete
  using (auth.uid() = user_id);

drop trigger if exists trg_alert_subscriptions_updated_at on public.alert_subscriptions;
create trigger trg_alert_subscriptions_updated_at
  before update on public.alert_subscriptions
  for each row execute function public.set_updated_at();
