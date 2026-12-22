'use server';

import { z } from 'zod';
import { revalidatePath } from 'next/cache';
import { createClient } from '@/lib/supabase/server';
import { createAdminClient } from '@/lib/supabase/admin';
import { requireAdmin } from '@/lib/auth/guards';
import {
  DistributionRunInput,
  AdjustItemInput,
} from '@/lib/validators/distribution';
import { todayDubai } from '@/lib/months';
import { allocateLargestRemainder, round2 } from '@/lib/accounting/distribution';
import { payDistributionItems } from './payouts';
import type { ActionResult } from './types';

const idSchema = z.string().uuid('Invalid ID');

type DeclaredAmount = {
  id: string;
  branch_id: string;
  period_month: string;
  declared_amount: number;
};

type GroupMember = {
  shareholder_id: string;
  display_name: string;
  ownership_pct: number;
  // Divides the team amount; null/absent means "use ownership" (and keeps this
  // working against a database without the column).
  split_weight?: number | null;
};

const weightOf = (m: GroupMember) => Number(m.split_weight ?? m.ownership_pct);

export async function createDistributionRun(input: unknown): Promise<ActionResult<{ run_id: string }>> {
  const user = await requireAdmin();
  const parsed = DistributionRunInput.safeParse(input);
  if (!parsed.success) return { ok: false, error: parsed.error.issues[0].message };
  const { branch_id, period_month, notes } = parsed.data;

  const supabase = await createClient();

  // 1) The month's declared figure: what the payout group is collectively
  //    owed for this branch. Not the branch's profit.
  const { data: declared, error: declaredErr } = await supabase
    .from('monthly_profits')
    .select('id, branch_id, period_month, declared_amount')
    .eq('branch_id', branch_id)
    .eq('period_month', period_month)
    .maybeSingle<DeclaredAmount>();
  if (declaredErr) return { ok: false, error: declaredErr.message };
  if (!declared) {
    return {
      ok: false,
      error: 'Nothing has been declared for this branch and month. Add it on the Monthly Profit page first.',
    };
  }

  const amount = round2(Number(declared.declared_amount));

  // 2) Reject zero/negative months explicitly — don't let admins approve a
  //    run where every member would silently receive 0.
  if (amount <= 0) {
    return {
      ok: false,
      error: `The declared amount for this month is ${amount.toFixed(2)} — there is nothing to distribute. Correct it on the Monthly Profit page, or skip this month.`,
    };
  }

  // 3) Refuse a second live run for the same month (also enforced by
  //    uq_runs_active_monthly_profit, checked here for a readable message).
  const { count: liveRuns } = await supabase
    .from('distribution_runs')
    .select('*', { count: 'exact', head: true })
    .eq('monthly_profit_id', declared.id)
    .neq('status', 'void');
  if ((liveRuns ?? 0) > 0) {
    return {
      ok: false,
      error: 'This month already has a distribution run. Void it before creating another.',
    };
  }

  // 4) The payout group for this branch — the members this app tracks,
  //    NOT every shareholder. The declared figure is their pool.
  const { data: group, error: groupErr } = await supabase.rpc('payout_group_members', {
    p_branch: branch_id,
  });
  if (groupErr) return { ok: false, error: groupErr.message };

  const eligible = (group ?? []) as GroupMember[];
  if (eligible.length === 0) {
    return {
      ok: false,
      error:
        'No payout-group members in this branch. Set "Payout handed over by" on the members this branch reports for, on the Shareholders page.',
    };
  }

  // 5) Largest-remainder allocation over the group's RELATIVE shares.
  //    allocateLargestRemainder normalises by the sum of the weights, so
  //    passing raw branch percentages yields each member's share of the
  //    group (Ummu Gaffa: 2.8966 and 1.8104 -> 61.5381% / 38.4619%), and
  //    the amounts sum to the declared figure exactly.
  const weights = eligible.map(weightOf);
  const weightTotal = weights.reduce((a, b) => a + b, 0);
  const amounts = allocateLargestRemainder(amount, weights);

  // 6) Atomic: insert run + items inside a single Postgres transaction via RPC.
  //    The RPC re-reads the declared figure and aborts if it moved since we
  //    allocated, so a run's items always sum to its recorded net_profit.
  //    ownership_pct_snapshot records the share OF THIS RUN, so that
  //    snapshot x net_profit = computed_amount stays internally consistent
  //    (matching the historical runs backfilled in 0009).
  const itemsJson = eligible.map((s, i) => ({
    shareholder_id: s.shareholder_id,
    ownership_pct_snapshot: round2((weightOf(s) / weightTotal) * 100),
    computed_amount: amounts[i],
  }));

  const sb = createAdminClient();
  const { data: runId, error: runErr } = await sb.rpc('create_distribution_run', {
    p_monthly_profit_id: declared.id,
    p_expected_amount: amount,
    p_notes: notes ?? null,
    p_created_by: user.id,
    p_items: itemsJson,
  });
  if (runErr) return { ok: false, error: runErr.message };

  revalidatePath('/admin/distributions');
  revalidatePath('/admin/monthly-profit');
  return { ok: true, data: { run_id: runId as string } };
}

export async function adjustDistributionItem(input: unknown): Promise<ActionResult> {
  await requireAdmin();
  const parsed = AdjustItemInput.safeParse(input);
  if (!parsed.success) return { ok: false, error: parsed.error.issues[0].message };
  const supabase = await createClient();

  // Confirm parent run is still draft
  const { data: item } = await supabase
    .from('distribution_items')
    .select('id, run_id, distribution_runs:run_id(status)')
    .eq('id', parsed.data.item_id)
    .single<{ id: string; run_id: string; distribution_runs: { status: string } | null }>();
  if (!item) return { ok: false, error: 'Item not found' };
  if (item.distribution_runs?.status !== 'draft') {
    return { ok: false, error: 'Cannot adjust items on a non-draft run.' };
  }

  const { error } = await supabase
    .from('distribution_items')
    .update({ manual_adjustment: parsed.data.manual_adjustment })
    .eq('id', parsed.data.item_id);
  if (error) return { ok: false, error: error.message };
  revalidatePath('/admin/distributions');
  return { ok: true, data: null };
}

export async function approveDistributionRun(run_id: string): Promise<ActionResult> {
  const idCheck = idSchema.safeParse(run_id);
  if (!idCheck.success) return { ok: false, error: 'Invalid run ID' };

  const user = await requireAdmin();
  const supabase = await createClient();

  const { data: run, error: rErr } = await supabase
    .from('distribution_runs')
    .select('id, status, branch_id, monthly_profit_id, period_start, period_end, net_profit')
    .eq('id', run_id)
    .single();
  if (rErr || !run) return { ok: false, error: rErr?.message ?? 'Run not found' };
  if (run.status !== 'draft') return { ok: false, error: `Run is ${run.status}, not draft.` };
  if (!run.monthly_profit_id) {
    return {
      ok: false,
      error: 'This run predates the monthly-profit model and can no longer be approved. Void it and create a new run.',
    };
  }

  // Re-read the declared figure and refuse if it drifted from the draft
  // snapshot. Prevents approving a run that no longer reflects what the
  // branch declared for the month.
  const { data: declared, error: declaredErr } = await supabase
    .from('monthly_profits')
    .select('id, declared_amount')
    .eq('id', run.monthly_profit_id)
    .maybeSingle<Pick<DeclaredAmount, 'id' | 'declared_amount'>>();
  if (declaredErr) return { ok: false, error: declaredErr.message };
  if (!declared) {
    return { ok: false, error: 'The declared figure for this run no longer exists. Void the run.' };
  }

  const current = round2(Number(declared.declared_amount));
  if (current !== Number(run.net_profit)) {
    return {
      ok: false,
      error: `The declared amount changed since this draft was created (was ${run.net_profit}, now ${current}). Discard and recreate the draft.`,
    };
  }

  const { error: uErr } = await supabase
    .from('distribution_runs')
    .update({ status: 'approved', approved_by: user.id, approved_at: new Date().toISOString() })
    .eq('id', run_id);
  if (uErr) return { ok: false, error: uErr.message };

  // Lock the declared month so the basis of an approved payout is immutable.
  const { error: lockErr } = await supabase
    .from('monthly_profits')
    .update({ is_locked: true })
    .eq('id', run.monthly_profit_id);
  if (lockErr) return { ok: false, error: lockErr.message };

  revalidatePath('/admin/distributions');
  revalidatePath('/admin/monthly-profit');
  return { ok: true, data: null };
}

/**
 * Fix a declared month: create the run if there isn't one, then approve it,
 * which locks the month. Members already see their shares before this.
 *
 * `expectedAmount` is the figure the admin was looking at. If it was changed
 * meanwhile, stop rather than lock an amount they never saw.
 */
async function confirmMonth(
  profitId: string,
  expectedAmount: number,
): Promise<ActionResult> {
  if (!idSchema.safeParse(profitId).success) return { ok: false, error: 'Invalid ID' };

  const supabase = await createClient();
  const { data: declared, error } = await supabase
    .from('monthly_profits')
    .select('id, branch_id, period_month, declared_amount')
    .eq('id', profitId)
    .maybeSingle<DeclaredAmount>();
  if (error) return { ok: false, error: error.message };
  if (!declared) return { ok: false, error: 'This month no longer exists.' };
  if (round2(Number(declared.declared_amount)) !== round2(expectedAmount)) {
    return { ok: false, error: 'The amount for this month has changed. Check the new figure and confirm again.' };
  }

  const { data: run, error: runErr } = await supabase
    .from('distribution_runs')
    .select('id, status')
    .eq('monthly_profit_id', profitId)
    .neq('status', 'void')
    .maybeSingle<{ id: string; status: string }>();
  if (runErr) return { ok: false, error: runErr.message };
  if (run && run.status !== 'draft') return { ok: true, data: null };

  let runId = run?.id;
  if (!runId) {
    const created = await createDistributionRun({
      branch_id: declared.branch_id,
      period_month: declared.period_month.slice(0, 7),
      notes: null,
    });
    if (!created.ok) return created;
    runId = created.data.run_id;
  }
  const res = await approveDistributionRun(runId);
  revalidatePath('/admin/profit');
  revalidatePath('/portfolio');
  return res;
}

/**
 * Mark one member's share forwarded in a month that isn't locked yet: fix the
 * month first, then pay that member's item.
 */
export async function forwardOpenShare(input: {
  profitId: string;
  shareholderId: string;
  expectedAmount: number;
  paidOn: string;
  remarks: string | null;
}): Promise<ActionResult> {
  await requireAdmin();
  if (!idSchema.safeParse(input.shareholderId).success) return { ok: false, error: 'Invalid ID' };
  // Check before locking anything; the payment step validates it fully.
  if (!/^\d{4}-\d{2}-\d{2}$/.test(input.paidOn) || input.paidOn > todayDubai()) {
    return { ok: false, error: 'Pick the date it was paid, today or earlier' };
  }

  const fixed = await confirmMonth(input.profitId, input.expectedAmount);
  if (!fixed.ok) return fixed;

  const supabase = await createClient();
  const { data: item, error } = await supabase
    .from('distribution_items')
    .select('id, run:distribution_runs!inner(monthly_profit_id, status)')
    .eq('shareholder_id', input.shareholderId)
    .eq('run.monthly_profit_id', input.profitId)
    .neq('run.status', 'void')
    .maybeSingle<{ id: string }>();
  if (error) return { ok: false, error: error.message };
  if (!item) return { ok: false, error: 'This member has no share in this month.' };

  return payDistributionItems([item.id], { paidOn: input.paidOn, remarks: input.remarks });
}

export async function payDistributionRun(run_id: string): Promise<ActionResult> {
  const idCheck = idSchema.safeParse(run_id);
  if (!idCheck.success) return { ok: false, error: 'Invalid run ID' };

  const user = await requireAdmin();
  const sb = createAdminClient();

  // All work done atomically inside a single Postgres function.
  // The partial unique index on withdrawals(distribution_item_id) where
  // source='distribution' makes the insert idempotent under concurrent calls.
  const { error } = await sb.rpc('pay_distribution_run', {
    p_run_id: run_id,
    p_actor: user.id,
  });
  if (error) return { ok: false, error: error.message };

  revalidatePath('/admin/distributions');
  return { ok: true, data: null };
}

export async function voidDistributionRun(run_id: string): Promise<ActionResult> {
  const idCheck = idSchema.safeParse(run_id);
  if (!idCheck.success) return { ok: false, error: 'Invalid run ID' };

  await requireAdmin();
  const supabase = await createClient();
  const { data: run } = await supabase
    .from('distribution_runs')
    .select('status, monthly_profit_id')
    .eq('id', run_id)
    .single<{ status: string; monthly_profit_id: string | null }>();
  if (!run) return { ok: false, error: 'Not found' };
  if (run.status === 'paid') return { ok: false, error: 'Cannot void a paid run.' };

  // A forwarded amount is locked. Voiding around it would drop it from the
  // member's profit while its withdrawal stayed.
  const { count: forwarded, error: fwdErr } = await supabase
    .from('distribution_items')
    .select('*', { count: 'exact', head: true })
    .eq('run_id', run_id)
    .not('paid_at', 'is', null);
  if (fwdErr) return { ok: false, error: fwdErr.message };
  if ((forwarded ?? 0) > 0) {
    return { ok: false, error: 'Some of this month has been forwarded. Undo those on Payouts first.' };
  }

  const { error } = await supabase
    .from('distribution_runs')
    .update({ status: 'void' })
    .eq('id', run_id);
  if (error) return { ok: false, error: error.message };

  // Voiding releases the month: an approved run had locked it, and the
  // figure must become editable again so a corrected run can be made.
  if (run.monthly_profit_id) {
    const { error: unlockErr } = await supabase
      .from('monthly_profits')
      .update({ is_locked: false })
      .eq('id', run.monthly_profit_id);
    if (unlockErr) return { ok: false, error: unlockErr.message };
  }

  revalidatePath('/admin/distributions');
  revalidatePath('/admin/monthly-profit');
  return { ok: true, data: null };
}
