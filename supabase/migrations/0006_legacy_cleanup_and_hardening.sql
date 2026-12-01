-- ==============================================================================
-- Teeex — 0006: Legacy Residue Sweep, Anon Lockdown & Capability RPCs
--
-- Designed to run safely BOTH:
--   1. After full_clean_reset.sql + 0000..0005 on a rebuilt database, OR
--   2. On top of an existing database that previously executed supabase_schema.sql
--      and 0001..0005.
--
-- Fixes:
--   - Sweeps any legacy/permissive policies outside the hardened allowlist.
--   - Enforces `REVOKE ALL FROM anon` across all 6 tables (including CRDT state).
--   - Replaces broken `to public` 0004 direct-table policies (blocked by 0001's
--     `REVOKE ALL ... FROM anon`) with least-privilege SECURITY DEFINER RPCs.
--   - Adds missing Git branch & commit metadata columns on `public.checkpoints`.
-- ==============================================================================

begin;

-- 1. Drop any unexpected or legacy permissive policies across all Teeex tables,
--    along with the broken `*_via_capability` policies from 0004.
do $$
declare
  pol record;
  allowed boolean;
begin
  for pol in
    select schemaname, tablename, policyname
    from pg_policies
    where schemaname = 'public'
      and tablename in (
        'profiles',
        'projects',
        'checkpoints',
        'project_crdt_states',
        'project_branches',
        'project_audit_logs'
      )
  loop
    allowed := (
      (pol.tablename = 'profiles' and pol.policyname in (
        'profiles_select_self_or_admin',
        'profiles_insert_self',
        'profiles_update_self_or_admin',
        'profiles_delete_admin'
      ))
      or (pol.tablename = 'projects' and pol.policyname in (
        'projects_select_own_or_member',
        'projects_insert_own',
        'projects_update_own_or_writer',
        'projects_delete_own'
      ))
      or (pol.tablename = 'checkpoints' and pol.policyname in (
        'checkpoints_select_via_project',
        'checkpoints_insert_via_project',
        'checkpoints_update_via_project',
        'checkpoints_delete_via_project'
      ))
      or (pol.tablename = 'project_crdt_states' and pol.policyname in (
        'crdt_states_select_via_project',
        'crdt_states_insert_via_project',
        'crdt_states_update_via_project'
      ))
      or (pol.tablename = 'project_branches' and pol.policyname in (
        'project_branches_select_member',
        'project_branches_write_editor'
      ))
      or (pol.tablename = 'project_audit_logs' and pol.policyname in (
        'audit_logs_select_member',
        'audit_logs_insert_member'
      ))
    );

    if not allowed then
      execute format(
        'drop policy if exists %I on %I.%I',
        pol.policyname,
        pol.schemaname,
        pol.tablename
      );
    end if;
  end loop;
end $$;

-- 2. Lock down all 6 tables against direct `anon` PostgREST table access
revoke all on public.profiles from anon;
revoke all on public.projects from anon;
revoke all on public.checkpoints from anon;
revoke all on public.project_crdt_states from anon;
revoke all on public.project_branches from anon;
revoke all on public.project_audit_logs from anon;

-- 3. Case-insensitive/whitespace-tolerant `owner_uid` backfill for any rows
--    carried over from legacy schemas
update public.projects p
set owner_uid = pr.id
from public.profiles pr
where p.owner_uid is null
  and lower(trim(p.owner_email)) = lower(trim(pr.email));

-- 4. Add missing Git branch & commit metadata columns on `public.checkpoints`
alter table public.checkpoints
  add column if not exists branch text not null default 'main',
  add column if not exists short_sha text default '',
  add column if not exists description text default '',
  add column if not exists stats jsonb default '{}'::jsonb,
  add column if not exists parent_id text,
  add column if not exists is_auto_save boolean not null default false;

create index if not exists idx_checkpoints_project_branch
  on public.checkpoints (project_id, branch, created_at desc);

-- 5. Internal capability resolution helper (not directly callable by clients)
create or replace function public.teeex_resolve_capability_role(
  p_project_id text,
  p_token text
)
returns text
language plpgsql
stable
security definer
set search_path = public, extensions, pg_temp
as $$
declare
  v_edit_hash text;
  v_view_hash text;
  v_revoked boolean;
  v_expires_at timestamptz;
begin
  if p_project_id is null or p_token is null or length(trim(p_token)) = 0 then
    return null;
  end if;

  select
    p.edit_token_hash,
    p.view_token_hash,
    p.share_tokens_revoked,
    p.share_tokens_expires_at
  into
    v_edit_hash,
    v_view_hash,
    v_revoked,
    v_expires_at
  from public.projects p
  where p.id = p_project_id;

  if not found then
    return null;
  end if;

  if v_revoked is true then
    return null;
  end if;

  if v_expires_at is not null and v_expires_at <= now() then
    return null;
  end if;

  if public.teeex_verify_capability(p_token, v_edit_hash) then
    return 'editor';
  end if;

  if public.teeex_verify_capability(p_token, v_view_hash) then
    return 'viewer';
  end if;

  return null;
end;
$$;

revoke all on function public.teeex_resolve_capability_role(text, text) from public, anon, authenticated;

-- 6. SECURITY DEFINER Share Capability RPCs
--    Keep direct table REST endpoints closed (`401` to `anon`), while enabling
--    cryptographically verified guest link viewers and editors without exposing
--    `edit_token_hash`, `view_token_hash`, `members`, or `owner_email`.

create or replace function public.verify_share_edit_token(
  p_project_id text,
  p_token text
)
returns table(role text, expires_at timestamptz)
language plpgsql
stable
security definer
set search_path = public, extensions, pg_temp
as $$
declare
  v_role text;
begin
  v_role := public.teeex_resolve_capability_role(p_project_id, p_token);
  if v_role is null then
    return;
  end if;

  return query
  select v_role as role, p.share_tokens_expires_at as expires_at
  from public.projects p
  where p.id = p_project_id;
end;
$$;

create or replace function public.get_shared_project_by_token(
  p_project_id text,
  p_token text
)
returns table(
  id text,
  title text,
  files jsonb,
  folders text[],
  tags text[],
  role text,
  updated_at timestamptz,
  created_at timestamptz
)
language plpgsql
stable
security definer
set search_path = public, extensions, pg_temp
as $$
#variable_conflict use_column
declare
  v_role text;
begin
  v_role := public.teeex_resolve_capability_role(p_project_id, p_token);
  if v_role is null then
    return;
  end if;

  return query
  select
    p.id,
    p.title,
    p.files,
    p.folders,
    p.tags,
    v_role as role,
    p.updated_at,
    p.created_at
  from public.projects p
  where p.id = p_project_id;
end;
$$;

create or replace function public.update_shared_project_by_token(
  p_project_id text,
  p_token text,
  p_title text,
  p_files jsonb,
  p_folders text[],
  p_tags text[]
)
returns boolean
language plpgsql
security definer
set search_path = public, extensions, pg_temp
as $$
begin
  if public.teeex_resolve_capability_role(p_project_id, p_token) <> 'editor' then
    raise exception 'not authorised';
  end if;

  update public.projects
     set title = coalesce(p_title, title),
         files = coalesce(p_files, files),
         folders = coalesce(p_folders, folders),
         tags = coalesce(p_tags, tags),
         updated_at = now()
   where id = p_project_id;

  return found;
end;
$$;

create or replace function public.get_shared_crdt_state(
  p_project_id text,
  p_token text
)
returns table(
  snapshot text,
  state_vector text,
  state_version bigint
)
language plpgsql
stable
security definer
set search_path = public, extensions, pg_temp
as $$
#variable_conflict use_column
begin
  if public.teeex_resolve_capability_role(p_project_id, p_token) is null then
    return;
  end if;

  return query
  select
    cs.snapshot,
    cs.state_vector,
    cs.state_version
  from public.project_crdt_states cs
  where cs.project_id = p_project_id;
end;
$$;

create or replace function public.upsert_shared_crdt_state(
  p_project_id text,
  p_token text,
  p_snapshot text,
  p_state_vector text
)
returns bigint
language plpgsql
security definer
set search_path = public, extensions, pg_temp
as $$
declare
  v_version bigint;
begin
  if public.teeex_resolve_capability_role(p_project_id, p_token) <> 'editor' then
    raise exception 'not authorised';
  end if;

  insert into public.project_crdt_states (
    project_id,
    snapshot,
    state_vector,
    state_version,
    updated_at,
    updated_by
  )
  values (
    p_project_id,
    p_snapshot,
    p_state_vector,
    1,
    now(),
    auth.uid()
  )
  on conflict (project_id) do update
    set snapshot = excluded.snapshot,
        state_vector = excluded.state_vector,
        state_version = public.project_crdt_states.state_version + 1,
        updated_at = now(),
        updated_by = auth.uid()
  returning state_version into v_version;

  return v_version;
end;
$$;

create or replace function public.list_shared_checkpoints(
  p_project_id text,
  p_token text
)
returns table(
  id text,
  project_id text,
  name text,
  "timestamp" text,
  author text,
  files jsonb,
  branch text,
  short_sha text,
  description text,
  stats jsonb,
  parent_id text,
  is_auto_save boolean,
  created_at timestamptz
)
language plpgsql
stable
security definer
set search_path = public, extensions, pg_temp
as $$
#variable_conflict use_column
begin
  if public.teeex_resolve_capability_role(p_project_id, p_token) is null then
    return;
  end if;

  return query
  select
    cp.id,
    cp.project_id,
    cp.name,
    cp."timestamp",
    cp.author,
    cp.files,
    cp.branch,
    cp.short_sha,
    cp.description,
    cp.stats,
    cp.parent_id,
    cp.is_auto_save,
    cp.created_at
  from public.checkpoints cp
  where cp.project_id = p_project_id
  order by cp.created_at desc;
end;
$$;

create or replace function public.insert_shared_checkpoint(
  p_project_id text,
  p_token text,
  p_id text,
  p_name text,
  p_timestamp text,
  p_author text,
  p_files jsonb,
  p_branch text default 'main',
  p_short_sha text default '',
  p_description text default '',
  p_stats jsonb default '{}'::jsonb,
  p_parent_id text default null,
  p_is_auto_save boolean default false,
  p_created_at timestamptz default now()
)
returns boolean
language plpgsql
security definer
set search_path = public, extensions, pg_temp
as $$
begin
  if public.teeex_resolve_capability_role(p_project_id, p_token) <> 'editor' then
    raise exception 'not authorised';
  end if;

  insert into public.checkpoints (
    id,
    project_id,
    name,
    "timestamp",
    author,
    files,
    branch,
    short_sha,
    description,
    stats,
    parent_id,
    is_auto_save,
    created_at
  )
  values (
    p_id,
    p_project_id,
    p_name,
    p_timestamp,
    p_author,
    p_files,
    coalesce(nullif(p_branch, ''), 'main'),
    coalesce(p_short_sha, ''),
    coalesce(p_description, ''),
    coalesce(p_stats, '{}'::jsonb),
    p_parent_id,
    coalesce(p_is_auto_save, false),
    coalesce(p_created_at, now())
  )
  on conflict (id) do update
    set name = excluded.name,
        "timestamp" = excluded."timestamp",
        files = excluded.files,
        branch = excluded.branch,
        short_sha = excluded.short_sha,
        description = excluded.description,
        stats = excluded.stats,
        parent_id = excluded.parent_id,
        is_auto_save = excluded.is_auto_save
    where public.checkpoints.project_id = p_project_id;

  return true;
end;
$$;

revoke all on function public.verify_share_edit_token(text, text) from public;
grant execute on function public.verify_share_edit_token(text, text) to anon, authenticated;

revoke all on function public.get_shared_project_by_token(text, text) from public;
grant execute on function public.get_shared_project_by_token(text, text) to anon, authenticated;

revoke all on function public.update_shared_project_by_token(text, text, text, jsonb, text[], text[]) from public;
grant execute on function public.update_shared_project_by_token(text, text, text, jsonb, text[], text[]) to anon, authenticated;

revoke all on function public.get_shared_crdt_state(text, text) from public;
grant execute on function public.get_shared_crdt_state(text, text) to anon, authenticated;

revoke all on function public.upsert_shared_crdt_state(text, text, text, text) from public;
grant execute on function public.upsert_shared_crdt_state(text, text, text, text) to anon, authenticated;

revoke all on function public.list_shared_checkpoints(text, text) from public;
grant execute on function public.list_shared_checkpoints(text, text) to anon, authenticated;

revoke all on function public.insert_shared_checkpoint(text, text, text, text, text, text, jsonb, text, text, text, jsonb, text, boolean, timestamptz) from public;
grant execute on function public.insert_shared_checkpoint(text, text, text, text, text, text, jsonb, text, text, text, jsonb, text, boolean, timestamptz) to anon, authenticated;

commit;
