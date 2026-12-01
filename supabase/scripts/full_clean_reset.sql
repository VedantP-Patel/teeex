-- ==============================================================================
-- Teeex — Full Clean Reset for Test / Staging Supabase Databases
--
-- WARNING: DESTRUCTIVE! This script wipes ALL Teeex tables, triggers, RPCs,
-- policies, and ALL accounts in auth.users. Run ONLY when existing accounts
-- and projects are test-only data you want completely removed.
--
-- After running this script in the Supabase SQL Editor, execute the migrations
-- in supabase/migrations/ in numeric order (0000 through 0006).
-- ==============================================================================

begin;

-- 1. Drop triggers
drop trigger if exists on_auth_user_created on auth.users;
drop trigger if exists teeex_projects_pin_owner on public.projects;
drop trigger if exists teeex_profiles_guard_privileges on public.profiles;

-- 2. Drop tables (children first, cascade for safety)
drop table if exists public.project_audit_logs cascade;
drop table if exists public.project_branches cascade;
drop table if exists public.project_crdt_states cascade;
drop table if exists public.checkpoints cascade;
drop table if exists public.projects cascade;
drop table if exists public.profiles cascade;

-- 3. Drop functions & RPCs (all historical and hardened overloads)
drop function if exists public.insert_shared_checkpoint(text, text, text, text, text, text, jsonb, text, text, text, jsonb, text, boolean, timestamptz);
drop function if exists public.list_shared_checkpoints(text, text);
drop function if exists public.upsert_shared_crdt_state(text, text, text, text);
drop function if exists public.get_shared_crdt_state(text, text);
drop function if exists public.update_shared_project_by_token(text, text, text, jsonb, text[], text[]);
drop function if exists public.get_shared_project_by_token(text, text);
drop function if exists public.verify_share_edit_token(text, text);
drop function if exists public.teeex_resolve_capability_role(text, text);
drop function if exists public.compact_project_crdt_state(text, text, text, bigint);
drop function if exists public.approve_profile(uuid);
drop function if exists public.reject_profile(uuid);
drop function if exists public.handle_new_user();
drop function if exists public.teeex_guard_profile_privileges();
drop function if exists public.teeex_pin_project_owner();
drop function if exists public.teeex_verify_capability(text, text);
drop function if exists public.teeex_request_share_token();
drop function if exists public.teeex_is_caller_admin();
drop function if exists public.teeex_is_project_writer(jsonb, text);
drop function if exists public.teeex_is_project_member(jsonb, text);

-- 4. Remove all test accounts so stale pre-0001 sessions/admins do not survive
delete from auth.users;

commit;
