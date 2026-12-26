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
