-- =====================================================================
-- Migration 0022 — Private links on the dashboard
--
-- A link belongs to one login and only that login can read it: other staff,
-- including other admins and Shabeer, do not see it. Added for Mukthar's
-- spreadsheet. The address itself is NOT in this file, because the
-- repository is public; the row is added directly in the database.
--
-- Idempotent.
-- =====================================================================

create table if not exists private_links (
  id          uuid primary key default gen_random_uuid(),
  profile_id  uuid not null references profiles(id) on delete cascade,
  title       text not null,
  url         text not null check (url like 'https://%'),
  created_at  timestamptz not null default now(),
  unique (profile_id, url)
);

alter table private_links enable row level security;
drop policy if exists private_links_own on private_links;
create policy private_links_own on private_links for all
  using (profile_id = auth.uid() and is_active_user())
  with check (profile_id = auth.uid() and is_active_user());

grant select, insert, update, delete on table private_links to authenticated, service_role;
