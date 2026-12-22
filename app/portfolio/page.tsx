import Link from 'next/link';
import { requireShareholder } from '@/lib/auth/guards';
import { createClient } from '@/lib/supabase/server';
import { formatMoney, formatDate, formatMonth } from '@/lib/utils';
import { getOpenShares, withOpenShares, addOpenToSummaries } from '@/lib/open-shares';
import { sumBy, distributionTotals, sortDistributionItems } from '@/lib/totals';

export const dynamic = 'force-dynamic';

export default async function PortfolioPage() {
  const user = await requireShareholder();
  const supabase = await createClient();

  // A person can be a shareholder in multiple branches — fetch all rows
  const { data: shareholderRows } = await supabase
    .from('shareholders')
    .select('id, display_name, ownership_pct, branch_id, joined_at, branch:branches(name)')
    .eq('profile_id', user.id)
    .eq('is_active', true)
    .order('display_name');

  if (!shareholderRows || shareholderRows.length === 0) {
    return (
      <div className="min-h-screen grid place-items-center p-4">
        <div className="card max-w-md text-center">
          <div className="text-lg font-semibold">No shareholder profile</div>
          <p className="text-sm text-slate-500 mt-2">
            Your account isn&apos;t linked to a shareholder record yet. Please contact the admin.
          </p>
          <form action="/api/auth/signout" method="post" className="mt-4">
            <button className="btn-secondary text-xs">Sign out</button>
          </form>
        </div>
      </div>
    );
  }

  const shareholderIds = shareholderRows.map((s) => s.id);
  const displayName = shareholderRows[0].display_name;

  // Fetch all data across every branch this person is in
  const [{ data: summaryRows }, { data: investments }, { data: withdrawals }, { data: itemRows }, openShares] =
    await Promise.all([
      supabase
        .from('v_shareholder_summary')
        .select('*')
        .in('shareholder_id', shareholderIds),
      supabase
        .from('investments')
        .select('id, amount, invested_at, notes, shareholder_id')
        .in('shareholder_id', shareholderIds)
        .order('invested_at', { ascending: false }),
      supabase
        .from('withdrawals')
        .select('id, amount, withdrawn_at, source, notes, shareholder_id')
        .in('shareholder_id', shareholderIds)
        .order('withdrawn_at', { ascending: false }),
      supabase
        .from('distribution_items')
        .select(
          'id, computed_amount, manual_adjustment, final_amount, paid_at, shareholder_id, run:distribution_runs(period_start, period_end, status, branch_id, is_backfill)',
        )
        .in('shareholder_id', shareholderIds)
        .order('created_at', { ascending: false }),
      getOpenShares(supabase, shareholderIds),
    ]);
  const { items, open } = withOpenShares(itemRows ?? [], openShares);
  const summaries = addOpenToSummaries(summaryRows ?? [], open);

  // Aggregate totals across all branches
  const totalInvested = (summaries ?? []).reduce((a, s: any) => a + Number(s.total_invested ?? 0), 0);
  const totalEarned   = (summaries ?? []).reduce((a, s: any) => a + Number(s.total_profit_earned ?? 0), 0);
  const totalWithdrawn = (summaries ?? []).reduce((a, s: any) => a + Number(s.total_withdrawn ?? 0), 0);
  // Profit still to be paid. Capital is left out: it is tied up in the
  // cafeterias, so adding it made the figure look like cash owed.
  const profitDue = totalEarned - totalWithdrawn;

  // Map shareholder id → branch name for display
  const shBranch = new Map(
    shareholderRows.map((s) => [s.id, (s.branch as unknown as { name: string } | null)?.name ?? '—']),
  );

  // Newest month first; the query returns them in creation order, which put
  // the 2025 imports ahead of 2023.
  const sortedItems = sortDistributionItems(items, (it) => shBranch.get(it.shareholder_id) ?? '');

  return (
    <div className="min-h-screen bg-slate-50">
      <header className="sticky top-0 z-30 bg-white border-b border-slate-200 px-4 sm:px-6 py-3 sm:py-4 flex items-start justify-between gap-3">
        <div className="min-w-0">
          <div className="text-xs text-slate-500">Portfolio</div>
          <div className="font-semibold truncate">{displayName}</div>
          <div className="text-xs text-slate-400 flex flex-wrap gap-x-3">
            {shareholderRows.map((s) => (
              <span key={s.id}>
                {(s.branch as unknown as { name: string } | null)?.name ?? '—'}: {Number(s.ownership_pct).toFixed(2)}%
              </span>
            ))}
          </div>
        </div>
        <div className="flex items-center gap-2 shrink-0">
          <Link href="/account" className="btn-secondary text-xs whitespace-nowrap">
            <span className="hidden sm:inline">My account</span>
            <span className="sm:hidden">Account</span>
          </Link>
          <form action="/api/auth/signout" method="post">
            <button className="btn-secondary text-xs whitespace-nowrap">
              <span className="hidden sm:inline">Sign out</span>
              <span className="sm:hidden">Out</span>
            </button>
          </form>
        </div>
      </header>

      <main className="p-4 sm:p-6 space-y-6 max-w-5xl mx-auto">
        {/* Summary KPIs across all branches */}
        <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
          <div className="kpi"><span className="kpi-label">Total Invested</span><span className="kpi-value">{formatMoney(totalInvested)}</span></div>
          <div className="kpi"><span className="kpi-label">Profit Earned</span><span className="kpi-value">{formatMoney(totalEarned)}</span></div>
          <div className="kpi"><span className="kpi-label">Withdrawn</span><span className="kpi-value">{formatMoney(totalWithdrawn)}</span></div>
          <div className="kpi"><span className="kpi-label">Profit Due</span><span className="kpi-value">{formatMoney(profitDue)}</span></div>
        </div>

        {/* Per-branch ownership breakdown */}
        <div className="card">
          <h2 className="font-semibold mb-3">Ownership by branch</h2>
          <table className="tbl tbl-stack">
            <thead><tr><th>Branch</th><th className="text-right">Ownership %</th><th className="text-right">Invested</th><th className="text-right">Profit</th><th className="text-right">Withdrawn</th></tr></thead>
            <tbody>
              {shareholderRows.map((s) => {
                const sm = (summaries ?? []).find((x: any) => x.shareholder_id === s.id) as any;
                return (
                  <tr key={s.id}>
                    <td data-label="Branch">{(s.branch as unknown as { name: string } | null)?.name ?? '—'}</td>
                    <td data-label="Ownership" className="text-right tabular-nums">{Number(s.ownership_pct).toFixed(2)}%</td>
                    <td data-label="Invested" className="text-right tabular-nums">{formatMoney(sm?.total_invested ?? 0)}</td>
                    <td data-label="Profit" className="text-right tabular-nums">{formatMoney(sm?.total_profit_earned ?? 0)}</td>
                    <td data-label="Withdrawn" className="text-right tabular-nums">{formatMoney(sm?.total_withdrawn ?? 0)}</td>
                  </tr>
                );
              })}
            </tbody>
            {shareholderRows.length > 1 && (
              <tfoot>
                <tr>
                  <td colSpan={2}>Total</td>
                  <td data-label="Invested" className="text-right tabular-nums">{formatMoney(totalInvested)}</td>
                  <td data-label="Profit" className="text-right tabular-nums">{formatMoney(totalEarned)}</td>
                  <td data-label="Withdrawn" className="text-right tabular-nums">{formatMoney(totalWithdrawn)}</td>
                </tr>
              </tfoot>
            )}
          </table>
        </div>

        {/* Distributions */}
        <div className="card">
          <h2 className="font-semibold mb-3">Distributions</h2>
          <table className="tbl tbl-stack">
            <thead>
              <tr>
                <th>Branch</th><th>Month</th><th>Status</th>
                <th className="text-right">Computed</th><th className="text-right">Adjustment</th>
                <th className="text-right">Final</th><th>Forwarded on</th>
              </tr>
            </thead>
            <tbody>
              {sortedItems.map((it: any) => (
                <tr key={it.id}>
                  <td data-label="Branch" className="text-slate-500">{shBranch.get(it.shareholder_id) ?? '—'}</td>
                  <td data-label="Month">{it.run?.period_start ? formatMonth(it.run.period_start) : '—'}</td>
                  <td data-label="Status">
                    <span>
                      <span className={it.paid_at ? 'text-emerald-700' : 'text-amber-700'}>
                        {it.paid_at ? 'Forwarded' : 'Due'}
                      </span>
                      {it.run?.is_backfill && (
                        <span
                          className="ml-1 text-[10px] uppercase tracking-wide text-amber-700"
                          title="Imported from records that predate this system"
                        >
                          historical
                        </span>
                      )}
                    </span>
                  </td>
                  <td data-label="Computed" className="text-right tabular-nums">{formatMoney(it.computed_amount)}</td>
                  <td data-label="Adjustment" className="text-right tabular-nums">{formatMoney(it.manual_adjustment)}</td>
                  <td data-label="Final" className="text-right tabular-nums font-medium">{formatMoney(it.final_amount)}</td>
                  <td data-label="Forwarded on">{it.paid_at ? formatDate(it.paid_at) : '—'}</td>
                </tr>
              ))}
              {sortedItems.length === 0 && (
                <tr><td colSpan={7} className="text-slate-400 py-4 text-center">No distributions yet</td></tr>
              )}
            </tbody>
            {sortedItems.length > 0 && (() => {
              const t = distributionTotals(sortedItems);
              return (
                <tfoot>
                  <tr>
                    <td colSpan={3}>
                      Total
                    </td>
                    <td data-label="Computed" className="text-right tabular-nums">{formatMoney(t.computed)}</td>
                    <td data-label="Adjustment" className="text-right tabular-nums">{formatMoney(t.adjustment)}</td>
                    <td data-label="Final" className="text-right tabular-nums">{formatMoney(t.final)}</td>
                    <td data-label="Forwarded">
                      {formatMoney(t.paid)}
                    </td>
                  </tr>
                </tfoot>
              );
            })()}
          </table>
        </div>

        <div className="grid md:grid-cols-2 gap-6">
          <div className="card">
            <h2 className="font-semibold mb-3">Investments</h2>
            <table className="tbl tbl-stack">
              <thead><tr><th>Date</th><th>Branch</th><th className="text-right">Amount</th><th>Notes</th></tr></thead>
              <tbody>
                {(investments ?? []).map((i: any) => {
                  const branchLabel = shBranch.get(i.shareholder_id) ?? '—';
                  return (
                    <tr key={i.id}>
                      <td data-label="Date">{formatDate(i.invested_at)}</td>
                      <td data-label="Branch" className="text-slate-500">{branchLabel}</td>
                      <td data-label="Amount" className="text-right tabular-nums">{formatMoney(i.amount)}</td>
                      <td data-label="Notes" className="wrap text-slate-500">{i.notes ?? ''}</td>
                    </tr>
                  );
                })}
                {(investments ?? []).length === 0 && (
                  <tr><td colSpan={4} className="text-slate-400 py-4 text-center">None</td></tr>
                )}
              </tbody>
              {(investments ?? []).length > 0 && (
                <tfoot>
                  <tr>
                    <td colSpan={2}>Total</td>
                    <td data-label="Amount" className="text-right tabular-nums">{formatMoney(sumBy(investments ?? [], (i: any) => i.amount))}</td>
                    <td></td>
                  </tr>
                </tfoot>
              )}
            </table>
          </div>
          <div className="card">
            <h2 className="font-semibold mb-3">Withdrawals</h2>
            <table className="tbl tbl-stack">
              <thead><tr><th>Date</th><th>Branch</th><th>Source</th><th className="text-right">Amount</th></tr></thead>
              <tbody>
                {(withdrawals ?? []).map((w: any) => (
                  <tr key={w.id}>
                    <td data-label="Date">{formatDate(w.withdrawn_at)}</td>
                    <td data-label="Branch" className="text-slate-500">{shBranch.get(w.shareholder_id) ?? '—'}</td>
                    <td data-label="Source" className="text-slate-500">{w.source}</td>
                    <td data-label="Amount" className="text-right tabular-nums">{formatMoney(w.amount)}</td>
                  </tr>
                ))}
                {(withdrawals ?? []).length === 0 && (
                  <tr><td colSpan={4} className="text-slate-400 py-4 text-center">None</td></tr>
                )}
              </tbody>
              {(withdrawals ?? []).length > 0 && (
                <tfoot>
                  <tr>
                    <td colSpan={3}>Total</td>
                    <td data-label="Amount" className="text-right tabular-nums">{formatMoney(sumBy(withdrawals ?? [], (w: any) => w.amount))}</td>
                  </tr>
                </tfoot>
              )}
            </table>
          </div>
        </div>
      </main>
    </div>
  );
}
