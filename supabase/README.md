# Teeex Supabase Database Setup & Cleanup

All database migrations live under `supabase/migrations/`. The deprecated root `supabase_schema.sql` file has been removed.

## Option A — Full Clean Reset (Test / Staging Projects)

Use this when your existing Supabase project only has test profiles/projects and you want to wipe legacy schema residue cleanly from scratch:

1. Open the **Supabase SQL Editor** for your project.
2. Run [supabase/scripts/full_clean_reset.sql](./scripts/full_clean_reset.sql) to drop old tables, triggers, functions, and delete all test rows in `auth.users`.
3. Execute the migrations in strict numeric order:
   1. [0000_baseline_tables.sql](./migrations/0000_baseline_tables.sql)
   2. [0001_rls_ownership.sql](./migrations/0001_rls_ownership.sql)
   3. [0002_yjs_collaboration.sql](./migrations/0002_yjs_collaboration.sql)
   4. [0003_dashboard_operator_privileges.sql](./migrations/0003_dashboard_operator_privileges.sql)
   5. [0004_share_token_capabilities.sql](./migrations/0004_share_token_capabilities.sql)
   6. [0005_branches_audit_and_crdt_gc.sql](./migrations/0005_branches_audit_and_crdt_gc.sql)
   7. [0006_legacy_cleanup_and_hardening.sql](./migrations/0006_legacy_cleanup_and_hardening.sql)
4. Sign up your real user account in Teeex, then set `is_approved = true` and `is_admin = true` on that row in the Supabase Table Editor (`public.profiles`).

## Option B — Incremental Hardening (Existing DB Without Wipe)

If you already ran legacy `supabase_schema.sql` and `0001`–`0005` and want to preserve existing data:

1. Run [0006_legacy_cleanup_and_hardening.sql](./migrations/0006_legacy_cleanup_and_hardening.sql) in the Supabase SQL Editor.
2. Follow the audit and verification steps in [docs/security/rls-verification.md](../docs/security/rls-verification.md).
