import 'server-only';
import type { createClient } from '@/lib/supabase/server';
import { allocateLargestRemainder } from '@/lib/accounting/allocate';
import { getTeamByBranch } from '@/lib/team';
import { runOf } from '@/lib/totals';

type ServerSupabase = Awaited<ReturnType<typeof createClient>>;

/** Shaped like a distribution_items row, so it can sit in the same lists. */
export type OpenShare = {
  id: string;
  shareholder_id: string;
  computed_amount: number;
  manual_adjustment: number;
  final_amount: number;
  paid_at: null;
  run: { period_start: string; status: 'approved'; is_backfill: false };
};

/**
 * Each member's share of every month that has an amount but isn't locked yet.
 *
 * Members see their share as soon as the amount is saved. It is calculated on
 * read rather than stored, so correcting the amount corrects every share. The
 * month is only fixed (run created, approved, locked) when the first share in
 * it is marked forwarded; from then on it comes from distribution_items.
 *
 * Works for every role: any active user can read monthly_profits, and the team
 * lookup is security definer. Callers must show members only their own rows.
 */
export async function getOpenShares(
  supabase: ServerSupabase,
  shareholderIds?: string[],
): Promise<OpenShare[]> {
  const { data, error } = await supabase
    .from('monthly_profits')
    .select('id, branch_id, period_month, declared_amount')
    .eq('is_locked', false)
    .gt('declared_amount', 0);
  if (error) throw new Error(error.message);
  const months = (data ?? []) as {
    id: string; branch_id: string; period_month: string; declared_amount: number;
  }[];

  const team = await getTeamByBranch(supabase, [...new Set(months.map((m) => m.branch_id))]);
  const wanted = shareholderIds && new Set(shareholderIds);

  return months.flatMap((m) => {
    const members = team.filter((t) => t.branch_id === m.branch_id);
    if (members.length === 0) return [];
    // Same allocator and order as the run, so the figure does not move later.
    const amounts = allocateLargestRemainder(
      Number(m.declared_amount),
      members.map((t) => t.split_weight),
    );
    return members
      .map((t, i): OpenShare => ({
        id: `${m.id}:${t.shareholder_id}`,
        shareholder_id: t.shareholder_id,
        computed_amount: amounts[i],
        manual_adjustment: 0,
        final_amount: amounts[i],
        paid_at: null,
        run: { period_start: m.period_month, status: 'approved', is_backfill: false },
      }))
      .filter((s) => !wanted || wanted.has(s.shareholder_id));
  });
}

/**
 * What a portfolio lists: approved and paid items plus open shares. Drafts and
 * voided runs are left out; their month is covered by the open share.
 */
export function withOpenShares(items: any[], open: OpenShare[]) {
  const live = items.filter((it) => ['approved', 'paid'].includes(runOf(it)?.status ?? ''));
  const key = (it: any) => `${it.shareholder_id} ${runOf(it)?.period_start?.slice(0, 7)}`;
  const seen = new Set(live.map(key));
  const extra = open.filter((o) => !seen.has(key(o)));
  return { items: [...live, ...extra], open: extra };
}

/** Add open shares to v_shareholder_summary rows, which only count runs. */
export function addOpenToSummaries<T extends { shareholder_id: string }>(
  summaries: T[],
  open: OpenShare[],
): T[] {
  return summaries.map((s) => ({
    ...s,
    total_profit_earned: open
      .filter((o) => o.shareholder_id === s.shareholder_id)
      .reduce((a, o) => a + o.final_amount, Number((s as any).total_profit_earned ?? 0)),
  }));
}
