-- =====================================================================
-- CANCELLED 2026-12-14 — DO NOT RUN. Never applied to the live database.
--
-- The owner decided Shabeer's profit stays separate: declared amounts for
-- Ajman and Ummu Gaffa are the team's only and exclude his share. This file
-- would add him to the group and raise those amounts. Kept for history; the
-- block below stops it if it is run by mistake.
-- =====================================================================
do $$ begin
  raise exception 'Migration 0018 is cancelled: Shabeer''s profit is kept separate. Nothing was changed.';
end $$;

-- =====================================================================
-- Migration 0018 — Ajman: Shabeer joins the group; the group amount is his
--                  whole 14% pool
--
-- REQUIRES 0016 (equal member shares) and 0017 (payout_group_members with
-- split_weight).
--
-- WHY: Shabeer's Ajman sheet splits his 14% pool into Shabeer 42.86% and
-- "We" 57.14%, and "We" four ways. Until now this app recorded only the
-- "We" part, so Shabeer's own share appeared nowhere. The owner wants him on
-- the Ajman card as a member with his percentage.
--
-- The branch ownership already says it: Shabeer 6%, the four 2% each, so
-- within the pool the engine's split is 6 : 2 : 2 : 2 : 2 — 42.86% and
-- 14.29% each. Only Shabeer's Ajman row changes; his Ummu Gaffa and Ajwa
-- rows are left alone.
--
-- 1) Shabeer's Ajman row gets a handover profile (his own — he keeps his
--    share), which is what puts a member in payout_group_members().
--
-- 2) Dec 2025 – May 2026 (approved): every member's amount is unchanged.
--    Shabeer gets the sheet's figure — pool × 42.86%, the same formula
--    that gives the sheet's "We" column (Dec's 300.02 is on the sheet):
--
--     month     branch   pool (14%)  Shabeer  We (4 members)  new group total
--     Dec 2025   5,000      700.00    300.02      400.00           700.02
--     Jan 2026  26,200    3,668.00  1,572.10    2,095.88         3,667.98
--     Feb 2026  20,100    2,814.00  1,206.08    1,607.92         2,814.00
--     Mar 2026   6,000      840.00    360.02      479.96           839.98
--     Apr 2026   3,700      518.00    222.01      296.00           518.01
--     May 2026  12,526    1,753.64    751.61    1,002.04         1,753.65
--     total                         4,411.84    5,881.80        10,293.64
--
--    The four members' % becomes 14.29 (their share of the pool) and
--    Shabeer's 42.86 — what the engine records for a new run.
--
-- 3) Months declared after May with no distribution yet (Jun – Aug 2026)
--    were typed as the four members' amount. They become the pool: each
--    member keeps exactly what they had, Shabeer gets three members' worth
--    (6 : 2). E.g. Jun 966.00 → 1,690.50 (Shabeer 724.50, each 241.50).
--
-- From now on the Ajman figure to enter is the whole 14% pool.
--
-- SAFETY: refuses to run if any Ajman payout from Dec 2025 onward is marked
-- paid, or if a later month already has a run. Idempotent. Verifies and
-- rolls back on any mismatch.
-- =====================================================================

do $$
declare
  v_branch   uuid;
  v_shabeer  uuid;   -- his Ajman shareholder row
  v_profile  uuid;   -- his login
  v_paid     int;
  v_runs     int;
  r          record;
  v_mp       uuid;
  v_run      uuid;
  v_team     numeric(14,2);
  v_each     numeric(14,2);
  v_new      numeric(14,2);
  v_group    int;
  v_sh_total numeric(14,2);
  v_mem_min  numeric(14,2);
  v_mem_max  numeric(14,2);
  v_bad      int;
begin
  select id into v_branch from branches where name = 'Ajman - Al Hamidiya';
  if v_branch is null then raise exception 'Branch "Ajman - Al Hamidiya" not found'; end if;

  select id, profile_id into strict v_shabeer, v_profile
    from shareholders where branch_id = v_branch and display_name = 'SHABEER MOORKANAD';
  if v_profile is null then
    raise exception 'Shabeer''s Ajman row has no login linked';
  end if;

  -- Already applied? (Shabeer in the group and on the May 2026 run.)
  if exists (
    select 1 from distribution_items di
    join distribution_runs dr on dr.id = di.run_id
    where dr.branch_id = v_branch and dr.status <> 'void'
      and dr.period_start = '2026-05-01' and di.shareholder_id = v_shabeer
  ) then
    raise notice 'Shabeer is already in the Ajman group — nothing to do';
    return;
  end if;

  select count(*) into v_paid
  from distribution_items di
  join distribution_runs dr on dr.id = di.run_id
  where dr.branch_id = v_branch and dr.status <> 'void'
    and dr.period_start >= '2025-12-01'
    and di.paid_at is not null;
  if v_paid > 0 then
    raise exception
      'Refusing: % Ajman payout(s) from Dec 2025 on are already marked paid. Undo those on Payouts first, then run this again.',
      v_paid;
  end if;

  select count(*) into v_runs
  from distribution_runs
  where branch_id = v_branch and status <> 'void' and period_start > '2026-05-01';
  if v_runs > 0 then
    raise exception
      'Refusing: % Ajman run(s) after May 2026 exist. Void them first so they are recomputed with Shabeer.',
      v_runs;
  end if;

  -- 1) Shabeer joins the group, handing over to himself.
  update shareholders set payout_via_profile_id = v_profile where id = v_shabeer;

  -- 2) Approved months: add Shabeer's sheet figure; members' amounts unchanged.
  for r in
    select * from (values
      ('2025-12-01'::date,  300.02),
      ('2026-01-01'::date, 1572.10),
      ('2026-02-01'::date, 1206.08),
      ('2026-03-01'::date,  360.02),
      ('2026-04-01'::date,  222.01),
      ('2026-05-01'::date,  751.61)
    ) as t(month, shabeer)
  loop
    select id into strict v_mp
      from monthly_profits where branch_id = v_branch and period_month = r.month;
    select id, net_profit into strict v_run, v_team
      from distribution_runs where monthly_profit_id = v_mp and status <> 'void';

    v_new := v_team + r.shabeer;

    update monthly_profits set is_locked = false where id = v_mp;
    update monthly_profits set declared_amount = v_new where id = v_mp;
    update monthly_profits set is_locked = true where id = v_mp;

    update distribution_runs
      set net_profit = v_new,
          notes = 'Imported from Shabeer''s sheet (Ajman: Shabeer 42.86%, four members 14.29% each).'
      where id = v_run;

    update distribution_items set ownership_pct_snapshot = 14.29 where run_id = v_run;

    insert into distribution_items (run_id, shareholder_id, ownership_pct_snapshot, computed_amount, manual_adjustment)
    values (v_run, v_shabeer, 42.86, r.shabeer, 0);
  end loop;

  -- 3) Later months still waiting for a run: members' amount → the pool.
  for r in
    select id, period_month, declared_amount
    from monthly_profits
    where branch_id = v_branch and period_month > '2026-05-01' and not is_locked
  loop
    v_each := round(r.declared_amount / 4, 2);
    if v_each * 4 <> r.declared_amount then
      raise exception '% declared % does not split evenly four ways; enter it again by hand',
        r.period_month, r.declared_amount;
    end if;
    update monthly_profits
      set declared_amount = v_each * 7,
          notes = coalesce(notes || ' ', '') ||
                  format('Was the four members'' %s; Shabeer''s %s added (0018).',
                         to_char(r.declared_amount, 'FM999,990.00'),
                         to_char(v_each * 3, 'FM999,990.00'))
      where id = r.id;
  end loop;

  -- Verify: group is five with Shabeer at 6 : 2; history totals match the
  -- table above; members still 1,470.45 each; runs balance; nothing unlocked.
  select count(*) into v_group from payout_group_members(v_branch);

  select coalesce(sum(di.final_amount) filter (where di.shareholder_id = v_shabeer), 0)
    into v_sh_total
  from distribution_items di
  join distribution_runs dr on dr.id = di.run_id
  where dr.branch_id = v_branch and dr.status <> 'void'
    and dr.period_start between '2025-12-01' and '2026-05-01';

  select min(t.total), max(t.total) into v_mem_min, v_mem_max
  from (
    select di.shareholder_id, sum(di.final_amount) as total
    from distribution_items di
    join distribution_runs dr on dr.id = di.run_id
    where dr.branch_id = v_branch and dr.status <> 'void'
      and dr.period_start between '2025-12-01' and '2026-05-01'
      and di.shareholder_id <> v_shabeer
    group by di.shareholder_id
  ) t;

  select count(*) into v_bad
  from distribution_runs dr
  join monthly_profits mp on mp.id = dr.monthly_profit_id
  where dr.branch_id = v_branch and dr.status <> 'void'
    and dr.period_start between '2025-12-01' and '2026-05-01'
    and (not mp.is_locked
         or mp.declared_amount <> dr.net_profit
         or dr.net_profit <> (select sum(final_amount) from distribution_items where run_id = dr.id));

  if v_group <> 5 or v_sh_total <> 4411.84 or v_mem_min <> 1470.45 or v_mem_max <> 1470.45 or v_bad <> 0 then
    raise exception
      'Shabeer-in-group verification FAILED: group %, Shabeer %, members min % max %, bad months % (expected 5 / 4411.84 / 1470.45 / 1470.45 / 0). Rolled back.',
      v_group, v_sh_total, v_mem_min, v_mem_max, v_bad;
  end if;

  raise notice 'Ajman: Shabeer in the group — 4,411.84 over Dec 2025 – May 2026; members unchanged at 1,470.45 each';
end $$;
