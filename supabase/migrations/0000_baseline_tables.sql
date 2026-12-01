-- ==============================================================================
-- Teeex — 0000: Baseline Schema Tables (No Permissive Policies)
--
-- Creates the core profiles, projects, and checkpoints tables with RLS enabled
-- and zero unconditional true policies. Safe and idempotent on both fresh installs
-- and already-migrated databases. Run 0001..0006 right after this file.
-- ==============================================================================

begin;

create extension if not exists "pgcrypto";

create table if not exists public.profiles (
  id uuid references auth.users(id) on delete cascade primary key,
  email text not null,
  full_name text default '',
  avatar_url text,
  avatar_color text default '#38bdf8',
  is_approved boolean default false,
  is_admin boolean default false,
  created_at timestamp with time zone default timezone('utc'::text, now()) not null,
  updated_at timestamp with time zone default timezone('utc'::text, now()) not null
);

alter table if exists public.profiles add column if not exists is_approved boolean default false;
alter table if exists public.profiles add column if not exists is_admin boolean default false;
alter table public.profiles enable row level security;

create table if not exists public.projects (
  id text primary key,
  title text not null,
  owner_id text not null,
  owner_email text not null,
  role text not null default 'owner',
  files jsonb not null default '[]'::jsonb,
  folders text[] default array['sections', 'figures']::text[],
  tags text[] default array[]::text[],
  members jsonb default '[]'::jsonb,
  is_archived boolean default false,
  created_at timestamp with time zone default timezone('utc'::text, now()) not null,
  updated_at timestamp with time zone default timezone('utc'::text, now()) not null
);

alter table if exists public.projects add column if not exists folders text[] default array['sections', 'figures']::text[];
alter table public.projects enable row level security;

create table if not exists public.checkpoints (
  id text primary key,
  project_id text references public.projects(id) on delete cascade,
  name text not null,
  timestamp text not null,
  author text not null,
  files jsonb not null,
  created_at timestamp with time zone default timezone('utc'::text, now()) not null
);

alter table public.checkpoints enable row level security;

do $$
begin
  if not exists (
    select 1
    from pg_publication_tables
    where pubname = 'supabase_realtime'
      and schemaname = 'public'
      and tablename = 'projects'
  ) then
    alter publication supabase_realtime add table public.projects;
  end if;
end $$;

commit;
