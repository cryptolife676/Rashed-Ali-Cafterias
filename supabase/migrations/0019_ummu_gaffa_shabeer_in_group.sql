-- =====================================================================
-- CANCELLED 2026-12-14 — DO NOT RUN. Never applied to the live database.
--
-- The owner decided Shabeer's profit stays separate: declared amounts for
-- Ajman and Ummu Gaffa are the team's only and exclude his share. This file
-- would add him to the group and raise those amounts. Kept for history; the
-- block below stops it if it is run by mistake.
-- =====================================================================
do $$ begin
  raise exception 'Migration 0019 is cancelled: Shabeer''s profit is kept separate. Nothing was changed.';
end $$;

-- =====================================================================
-- Migration 0019 — Ummu Gaffa: Shabeer joins the group at 50%; Naser and
--                  Mukthar share the other 50%
--
-- REQUIRES 0017 (split_weight, payout_group_members returning it).
--
-- WHY: the owner wants Shabeer's percentage on the Ummu Gaffa card, as on
-- Ajman (0018). As the owner states it, the card's group is Shabeer 50% and
-- "my team" (Naser and Mukthar) 50%. The team's half stays split by cash,
-- 16,000 : 10,000 as before. Syd Mashud and Muthumol are not on the card.
--
--   member     split_weight   % of the group
--   SHABEER       26,000         50.00
--   NASER         16,000         30.77   (was 61.54 of the team's amount)
--   MUKTHAR       10,000         19.23   (was 38.46)
--
-- Weights, not ownership_pct, carry this: branch ownership (Shabeer 9.1722,
-- Naser 2.8966, Mukthar 1.8104) is the cap table and is not changed.
--
-- EVERY MONTH, Aug 2023 onward (the owner chose all months):
--   * Naser's and Mukthar's amounts, and whether they were paid, are
--     unchanged. Their % becomes their share of the whole group.
--   * Shabeer gets an item equal to the team's amount for the month (his
--     50% = their 50%). Where the team was paid, his item is recorded paid
--     on the same date with a withdrawal, like theirs; where they are still
--     owed (Mar – Jun 2026), so is he.
--   * The run's total and the month's declared figure double.
--   * Months declared but not distributed yet (Jul, Aug 2026) double too:
--     445 → 890, 1,151 → 2,302. NIL months stay 0.
--
-- From now on the Ummu Gaffa figure to enter is Shabeer's + the team's.
--
-- Idempotent. Verifies and rolls back on any mismatch.
-- =====================================================================

do $$
declare
  v_branch    uuid;
  v_shabeer   uuid;
  v_profile   uuid;
  v_naser     uuid;
  v_mukthar   uuid;
  r           record;
  v_item      uuid;
  v_paid_at   timestamptz;
  v_ref       text;
  v_team_tot  numeric(14,2);
  v_na_tot    numeric(14,2);
  v_mu_tot    numeric(14,2);
  v_runs      int;
  v_sh_tot    numeric(14,2);
  v_group     int;
  v_bad       int;
  v_after_na  numeric(14,2);
  v_after_mu  numeric(14,2);
begin
  select id into v_branch from branches where name = 'Ummu Gaffa';
  if v_branch is null then raise exception 'Branch "Ummu Gaffa" not found'; end if;

  select id, profile_id into strict v_shabeer, v_profile
    from shareholders where branch_id = v_branch and display_name = 'SHABEER MOORKANAD';
  if v_profile is null then raise exception 'Shabeer''s Ummu Gaffa row has no login linked'; end if;
  select id into strict v_naser   from shareholders where branch_id = v_branch and display_name = 'NASER';
  select id into strict v_mukthar from shareholders where branch_id = v_branch and display_name = 'MUKTHAR';

  if exists (
    select 1 from distribution_items di
    join distribution_runs dr on dr.id = di.run_id
    where dr.branch_id = v_branch and dr.status <> 'void' and di.shareholder_id = v_shabeer
  ) then
    raise notice 'Shabeer is already in the Ummu Gaffa group — nothing to do';
    return;
  end if;

  if exists (
    select 1 from distribution_runs dr
    where dr.branch_id = v_branch and dr.status = 'draft'
  ) then
    raise exception 'Refusing: Ummu Gaffa has a draft run. Approve or void it first.';
  end if;

  -- Totals before, to prove nothing about Naser and Mukthar moves.
  select count(*), coalesce(sum(net_profit), 0) into v_runs, v_team_tot
    from distribution_runs where branch_id = v_branch and status <> 'void';
  select coalesce(sum(di.final_amount) filter (where di.shareholder_id = v_naser), 0),
         coalesce(sum(di.final_amount) filter (where di.shareholder_id = v_mukthar), 0)
    into v_na_tot, v_mu_tot
  from distribution_items di
  join distribution_runs dr on dr.id = di.run_id
  where dr.branch_id = v_branch and dr.status <> 'void';

  -- 1) The group: Shabeer 26,000 : Naser 16,000 : Mukthar 10,000.
  update shareholders set payout_via_profile_id = v_profile, split_weight = 26000 where id = v_shabeer;
  update shareholders set split_weight = 16000 where id = v_naser;
  update shareholders set split_weight = 10000 where id = v_mukthar;

  -- 2) Every run so far.
  for r in
    select id, net_profit, monthly_profit_id, status
    from distribution_runs
    where branch_id = v_branch and status <> 'void'
    order by period_start
  loop
    -- Shabeer is paid exactly when the team was: take Naser's item as the record.
    select paid_at, payment_ref into v_paid_at, v_ref
      from distribution_items where run_id = r.id and shareholder_id = v_naser;

    update distribution_items set ownership_pct_snapshot = 30.77 where run_id = r.id and shareholder_id = v_naser;
    update distribution_items set ownership_pct_snapshot = 19.23 where run_id = r.id and shareholder_id = v_mukthar;

    insert into distribution_items (
      run_id, shareholder_id, ownership_pct_snapshot, computed_amount, manual_adjustment,
      paid_at, payment_ref
    ) values (r.id, v_shabeer, 50.00, r.net_profit, 0, v_paid_at, v_ref)
    returning id into v_item;

    if v_paid_at is not null then
      insert into withdrawals (shareholder_id, amount, withdrawn_at, source, distribution_item_id, notes)
      values (v_shabeer, r.net_profit, v_paid_at::date, 'distribution', v_item,
              'Distribution payout (run ' || r.id || '), Shabeer''s 50% added in 0019');
    end if;

    update distribution_runs set net_profit = r.net_profit * 2 where id = r.id;

    if r.monthly_profit_id is not null then
      update monthly_profits set is_locked = false where id = r.monthly_profit_id and is_locked;
      update monthly_profits set declared_amount = r.net_profit * 2 where id = r.monthly_profit_id;
      update monthly_profits set is_locked = true where id = r.monthly_profit_id;
    end if;
  end loop;

  -- 3) Declared months with no run yet: team amount → Shabeer's + the team's.
  update monthly_profits mp
    set declared_amount = mp.declared_amount * 2,
        notes = coalesce(mp.notes || ' ', '') ||
                format('Was the team''s %s; Shabeer''s equal 50%% added (0019).',
                       to_char(mp.declared_amount, 'FM999,990.00'))
    where mp.branch_id = v_branch
      and not mp.is_locked
      and mp.declared_amount > 0
      and not exists (
        select 1 from distribution_runs dr
        where dr.monthly_profit_id = mp.id and dr.status <> 'void'
      );

  -- Verify.
  select count(*) into v_group from payout_group_members(v_branch);

  select coalesce(sum(di.final_amount) filter (where di.shareholder_id = v_shabeer), 0),
         coalesce(sum(di.final_amount) filter (where di.shareholder_id = v_naser), 0),
         coalesce(sum(di.final_amount) filter (where di.shareholder_id = v_mukthar), 0)
    into v_sh_tot, v_after_na, v_after_mu
  from distribution_items di
  join distribution_runs dr on dr.id = di.run_id
  where dr.branch_id = v_branch and dr.status <> 'void';

  select count(*) into v_bad
  from distribution_runs dr
  left join monthly_profits mp on mp.id = dr.monthly_profit_id
  where dr.branch_id = v_branch and dr.status <> 'void'
    and (dr.net_profit <> (select sum(final_amount) from distribution_items where run_id = dr.id)
         or (mp.id is not null and (mp.declared_amount <> dr.net_profit or not mp.is_locked))
         or (dr.status = 'paid' and exists (
               select 1 from distribution_items di
               where di.run_id = dr.id and di.paid_at is null and di.final_amount > 0)));

  if v_group <> 3 or v_sh_tot <> v_team_tot
     or v_after_na <> v_na_tot or v_after_mu <> v_mu_tot or v_bad <> 0 then
    raise exception
      'Ummu Gaffa Shabeer-in-group verification FAILED: group % (3), Shabeer % (%), Naser % (%), Mukthar % (%), bad runs % (0). Rolled back.',
      v_group, v_sh_tot, v_team_tot, v_after_na, v_na_tot, v_after_mu, v_mu_tot, v_bad;
  end if;

  raise notice 'Ummu Gaffa: Shabeer 50%% on % runs, % in total; Naser % and Mukthar % unchanged',
    v_runs, v_sh_tot, v_na_tot, v_mu_tot;
end $$;
