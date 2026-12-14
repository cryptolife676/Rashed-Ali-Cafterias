-- =====================================================================
-- Migration 0021 — Ajwa 42 / 58, and a profit split rate for every shop
--
-- REQUIRES 0017 (split_weight, payout_group_members). Does NOT need 0018 or
-- 0019, which are cancelled.
--
-- WHY: the owner set Ajwa's split: Shabeer 42%, the team 58%, and the team's
-- part halved between Ajmal and Naser (29% of the whole each). This replaces
-- 0017's 2 : 1 split by cash. The owner also wants each shop's dividing rate
-- shown to Mukthar and Shabeer.
--
--   shop         Shabeer    team      within the team
--   Ajwa          42.00%    58.00%    Ajmal 50 : Naser 50
--   Ajman         42.86%    57.14%    four members equally      (his sheet)
--   Ummu Gaffa    50.00%    50.00%    Naser 16 : Mukthar 10     (as agreed)
--
-- DISPLAY ONLY for Shabeer's side: amounts entered are the team's and exclude
-- his profit, so this rate is never applied to a declared figure. He does not
-- join any payout group. Only Ajwa's split between Ajmal and Naser affects
-- what is distributed, and Ajwa has no distributions yet.
--
-- Ownership percentages and investments are not changed.
-- Idempotent. Verifies and rolls back on any mismatch.
-- =====================================================================

create table if not exists branch_profit_splits (
  branch_id   uuid primary key references branches(id) on delete cascade,
  shabeer_pct numeric(7,4) not null check (shabeer_pct >= 0 and shabeer_pct <= 100)
);

comment on table branch_profit_splits is
  'Shabeer''s % of the profit shared between him and the team, per shop. Shown '
  'on the dashboard only; declared amounts already exclude his part.';

-- Staff only: Mukthar (super_admin) and Shabeer (accountant) see it, members
-- do not. Changing a rate is for admins.
alter table branch_profit_splits enable row level security;
drop policy if exists bps_staff_read on branch_profit_splits;
create policy bps_staff_read on branch_profit_splits for select using (is_staff());
drop policy if exists bps_admin_write on branch_profit_splits;
create policy bps_admin_write on branch_profit_splits for all
  using (is_admin()) with check (is_admin());
grant select, insert, update, delete on table branch_profit_splits to authenticated, service_role;

do $$
declare
  v_ajwa  uuid;
  v_n     int;
  v_count int;
  v_aj    numeric;
  v_na    numeric;
begin
  select id into strict v_ajwa from branches where name = 'Ajwa - Ras Al Khaima';

  if exists (select 1 from distribution_runs where branch_id = v_ajwa and status <> 'void') then
    raise notice 'Ajwa already has distributions; they keep the split they were made with';
  end if;

  -- 29% of the whole each, i.e. the team's 58% halved.
  update shareholders set split_weight = 29
    where branch_id = v_ajwa and display_name in ('AJMAL', 'NASER');

  -- Ajman: 6 of the 14% pool = 42.8571%.
  insert into branch_profit_splits (branch_id, shabeer_pct)
  select b.id, t.pct
  from (values
    ('Ajwa - Ras Al Khaima', 42.0000),
    ('Ajman - Al Hamidiya',  42.8571),
    ('Ummu Gaffa',           50.0000)
  ) as t(name, pct)
  join branches b on b.name = t.name
  on conflict (branch_id) do update set shabeer_pct = excluded.shabeer_pct;

  select count(*) into v_n from branch_profit_splits;

  select count(*),
         max(g.split_weight) filter (where g.display_name = 'AJMAL'),
         max(g.split_weight) filter (where g.display_name = 'NASER')
    into v_count, v_aj, v_na
  from payout_group_members(v_ajwa) g;

  if v_n <> 3 or v_count <> 2 or v_aj is distinct from 29 or v_na is distinct from 29 then
    raise exception
      'Split rate verification FAILED: shops %, Ajwa members %, Ajmal %, Naser % (expected 3 / 2 / 29 / 29). Rolled back.',
      v_n, v_count, v_aj, v_na;
  end if;

  raise notice 'Ajwa: Shabeer 42%%, Ajmal 29%%, Naser 29%%; split rates set for 3 shops';
end $$;
