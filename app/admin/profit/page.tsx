import { createClient } from '@/lib/supabase/server';
import { requireAdmin } from '@/lib/auth/guards';
import { getTeamByBranch } from '@/lib/team';
import { allocateLargestRemainder } from '@/lib/accounting/allocate';
import { todayDubai } from '@/lib/months';
import ProfitBoard, { type ProfitMonth } from './ProfitBoard';

export const dynamic = 'force-dynamic';

type RunRow = {
  id: string;
  status: 'draft' | 'approved' | 'paid';
  period_start: string;
  branch_id: string;
  is_backfill: boolean;
  monthly_profit_id: string | null;
  items: {
    id: string;
    final_amount: number;
    shareholder_id: string;
    paid_at: string | null;
    payment_ref: string | null;
    shareholder: { display_name: string } | null;
  }[] | null;
};

type DeclaredRow = {
  id: string;
  branch_id: string;
  period_month: string;
  declared_amount: number;
};

/**
 * Every profit amount in one place: due and forwarded.
 *
 * Built from the declared months as well as the runs, because a month with no
 * run has no payouts and would otherwise be missing without explanation.
 */
export default async function ProfitPage() {
  await requireAdmin();
  const supabase = await createClient();

  const [declaredRes, runsRes, branchesRes] = await Promise.all([
    supabase
      .from('monthly_profits')
      .select('id, branch_id, period_month, declared_amount')
      .order('period_month', { ascending: false }),
    supabase
      .from('distribution_runs')
      .select(
        'id, status, period_start, branch_id, is_backfill, monthly_profit_id, ' +
          'items:distribution_items(id, shareholder_id, final_amount, paid_at, payment_ref, shareholder:shareholders(display_name))',
      )
      .neq('status', 'void')
      .order('period_start', { ascending: false }),
    supabase.from('branches').select('id, name').order('name'),
  ]);
  // Money must never look like "nothing here" because a read failed.
  const failed = declaredRes.error ?? runsRes.error ?? branchesRes.error;
  if (failed) throw new Error(failed.message);

  const declared = (declaredRes.data ?? []) as DeclaredRow[];
  const runs = (runsRes.data ?? []) as unknown as RunRow[];
  const branchName = new Map((branchesRes.data ?? []).map((b) => [b.id as string, b.name as string]));

  const runByProfit = new Map(
    runs.filter((r) => r.monthly_profit_id).map((r) => [r.monthly_profit_id as string, r]),
  );
  const waiting = declared.filter((d) => !runByProfit.has(d.id) && Number(d.declared_amount) > 0);
  const team = await getTeamByBranch(supabase, [...new Set(waiting.map((d) => d.branch_id))]);
  const declaredById = new Map(declared.map((d) => [d.id, d]));

  const months: ProfitMonth[] = [
    ...waiting.map((d): ProfitMonth => {
      const members = team.filter((m) => m.branch_id === d.branch_id);
      const amounts = members.length
        ? allocateLargestRemainder(Number(d.declared_amount), members.map((m) => m.split_weight))
        : [];
      return {
        key: d.id,
        profitId: d.id,
        declared: Number(d.declared_amount),
        branch: branchName.get(d.branch_id) ?? '—',
        month: d.period_month,
        locked: false,
        historical: false,
        items: members.map((m, i) => ({
          id: m.shareholder_id,
          shareholderId: m.shareholder_id,
          member: m.display_name,
          amount: amounts[i],
          paidAt: null,
          note: null,
        })),
      };
    }),
    // A draft that predates the monthly-profit model can't be approved.
    ...runs
      .filter((r) => r.status !== 'draft' || r.monthly_profit_id)
      .map((r): ProfitMonth => {
        const items = (r.items ?? []).map((it) => ({
          id: it.id,
          shareholderId: it.shareholder_id,
          member: it.shareholder?.display_name ?? '—',
          amount: Number(it.final_amount),
          paidAt: it.paid_at,
          note: it.payment_ref,
        }));
        const d = r.monthly_profit_id ? declaredById.get(r.monthly_profit_id) : undefined;
        return {
          key: r.id,
          profitId: r.monthly_profit_id,
          declared: d ? Number(d.declared_amount) : items.reduce((a, i) => a + i.amount, 0),
          branch: branchName.get(r.branch_id) ?? '—',
          month: r.period_start,
          locked: r.status !== 'draft',
          historical: r.is_backfill,
          items: items.sort((a, b) => a.member.localeCompare(b.member)),
        };
      }),
  ].sort((a, b) => b.month.localeCompare(a.month) || a.branch.localeCompare(b.branch));

  return (
    <div className="space-y-6 max-w-5xl mx-auto">
      <div>
        <h1 className="text-2xl font-semibold">Profit</h1>
        <p className="text-sm text-slate-500 mt-1">
          Members see their share as soon as a month&apos;s amount is saved. Tick a share once you
          have forwarded it; it is then locked.
        </p>
      </div>
      <ProfitBoard months={months} today={todayDubai()} />
    </div>
  );
}
