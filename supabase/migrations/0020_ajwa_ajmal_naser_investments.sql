-- =====================================================================
-- Migration 0020 — Restore Ajmal's and Naser's Ajwa investments
--
-- REQUIRES 0017 (their Ajwa rows). Does NOT depend on 0018 or 0019.
--
-- WHY: Naser's 5,000 and Ajmal's 10,000 in Ajwa are missing from their
-- portfolios. The audit log shows where they went:
--
--   2026-04-28  seeded under Shabeer's Ajwa row, then deleted and re-entered
--               on Naser's Ummu Gaffa row and Ajmal's Ajman row, because
--               neither had an Ajwa row yet
--   2026-08-17  Naser's 5,000 deleted when Ummu Gaffa's investments were
--               rebuilt (0005)
--   2026-09-13  Ajmal's 10,000 deleted from Ajman (0015), to be re-created
--               on his Ajwa holding later
--
-- Both now have Ajwa rows, so each investment goes on its owner's own row.
-- Ajwa's recorded total goes 105,000 → 120,000. Shabeer's Ajwa row stays at
-- 15,000. Ownership percentages and split weights are not changed.
--
-- Idempotent. Verifies and rolls back on any mismatch.
-- =====================================================================

do $$
declare
  v_branch uuid;
  v_ajmal  uuid;
  v_naser  uuid;
  v_aj     numeric(14,2);
  v_na     numeric(14,2);
  v_sh     numeric(14,2);
  v_total  numeric(14,2);
  v_stray  int;
begin
  select id into v_branch from branches where name = 'Ajwa - Ras Al Khaima';
  if v_branch is null then raise exception 'Branch "Ajwa - Ras Al Khaima" not found'; end if;

  select id into strict v_ajmal
    from shareholders where branch_id = v_branch and display_name = 'AJMAL';
  select id into strict v_naser
    from shareholders where branch_id = v_branch and display_name = 'NASER';

  -- Refuse if either investment is still recorded on another row: adding it
  -- here as well would count the money twice.
  select count(*) into v_stray
  from investments i
  where i.shareholder_id not in (v_ajmal, v_naser)
    and (i.notes like 'Investment in Ajwa - Ras Al Khaima%'
         or (i.shareholder_id in (select id from shareholders where branch_id = v_branch)
             and (i.notes like 'AJMAL contribution%' or i.notes like 'NASER contribution%')));
  if v_stray > 0 then
    raise exception 'Refusing: % Ajwa investment row(s) for Ajmal/Naser still sit on another row', v_stray;
  end if;

  -- Same date as the original records; recorded_by is their handler (Mukthar),
  -- as it was originally.
  if not exists (select 1 from investments where shareholder_id = v_ajmal) then
    insert into investments (shareholder_id, amount, invested_at, notes, recorded_by)
    select id, 10000, '2024-01-01', 'Ajmal contribution — C/O Mukthar', payout_via_profile_id
    from shareholders where id = v_ajmal;
  end if;

  if not exists (select 1 from investments where shareholder_id = v_naser) then
    insert into investments (shareholder_id, amount, invested_at, notes, recorded_by)
    select id, 5000, '2024-01-01', 'Naser contribution — C/O Mukthar', payout_via_profile_id
    from shareholders where id = v_naser;
  end if;

  select coalesce(sum(i.amount) filter (where s.id = v_ajmal), 0),
         coalesce(sum(i.amount) filter (where s.id = v_naser), 0),
         coalesce(sum(i.amount) filter (where s.display_name = 'SHABEER MOORKANAD'), 0),
         coalesce(sum(i.amount), 0)
    into v_aj, v_na, v_sh, v_total
  from investments i
  join shareholders s on s.id = i.shareholder_id
  where s.branch_id = v_branch;

  if v_aj <> 10000 or v_na <> 5000 or v_sh <> 15000 or v_total <> 120000 then
    raise exception
      'Ajwa investments verification FAILED: Ajmal %, Naser %, Shabeer %, branch total % (expected 10000 / 5000 / 15000 / 120000). Rolled back.',
      v_aj, v_na, v_sh, v_total;
  end if;

  raise notice 'Ajwa investments OK: Ajmal 10,000, Naser 5,000, Shabeer 15,000; branch total 120,000';
end $$;
