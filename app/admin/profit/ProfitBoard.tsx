'use client';

import { useId, useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import { Check, Lock } from 'lucide-react';
import { formatDate, formatMoney, formatMonth } from '@/lib/utils';
import { sumBy } from '@/lib/totals';
import { confirmMonth } from '@/server/actions/distributions';
import { payDistributionItems, savePayoutNote } from '@/server/actions/payouts';

export type ProfitItem = {
  id: string;
  member: string;
  amount: number;
  paidAt: string | null;
  note: string | null;
};

export type ProfitMonth = {
  key: string;
  profitId: string | null;
  declared: number;
  branch: string;
  month: string;
  /** Approved: the split is final, members can see it, and it can be ticked. */
  confirmed: boolean;
  historical: boolean;
  items: ProfitItem[];
};

type Status = 'all' | 'due' | 'forwarded';

export default function ProfitBoard({ months, today }: { months: ProfitMonth[]; today: string }) {
  const [branch, setBranch] = useState('');
  const [member, setMember] = useState('');
  const [status, setStatus] = useState<Status>('all');

  const branches = [...new Set(months.map((m) => m.branch))].sort();
  const members = [...new Set(months.flatMap((m) => m.items.map((i) => i.member)))].sort();

  // Totals follow the cafeteria and member filters but not the status one, so
  // Forwarded + Still due always equals Total profit.
  const scope = months
    .filter((m) => !branch || m.branch === branch)
    .map((m) => ({ ...m, items: m.items.filter((i) => !member || i.member === member) }))
    .filter((m) => m.items.length > 0 || !member);
  const items = scope.flatMap((m) => m.items);
  const total = sumBy(items, (i) => i.amount);
  const forwarded = sumBy(items.filter((i) => i.paidAt), (i) => i.amount);
  const unconfirmed = sumBy(
    scope.filter((m) => !m.confirmed).flatMap((m) => m.items),
    (i) => i.amount,
  );

  const visible = scope
    .map((m) => ({
      ...m,
      items: m.items.filter(
        (i) => status === 'all' || (status === 'forwarded' ? Boolean(i.paidAt) : !i.paidAt),
      ),
    }))
    .filter((m) => m.items.length > 0 || (status !== 'forwarded' && !m.confirmed));
  const current = visible.filter((m) => !m.historical);
  const historical = visible.filter((m) => m.historical);

  return (
    <div className="space-y-5">
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 sm:gap-4">
        <div className="kpi">
          <span className="kpi-label">Total profit</span>
          <span className="kpi-value">{formatMoney(total)}</span>
        </div>
        <div className="kpi">
          <span className="kpi-label">Forwarded</span>
          <span className="kpi-value text-emerald-700">{formatMoney(forwarded)}</span>
        </div>
        <div className="kpi">
          <span className="kpi-label">Still due</span>
          <span className="kpi-value text-amber-700">{formatMoney(total - forwarded)}</span>
          {unconfirmed > 0 && (
            <span className="text-xs text-slate-500">
              {formatMoney(unconfirmed)} of this is not confirmed yet
            </span>
          )}
        </div>
      </div>

      <div className="card grid grid-cols-1 sm:grid-cols-3 gap-3">
        <Select label="Cafeteria" value={branch} onChange={setBranch}
          options={[['', 'All cafeterias'], ...branches.map((b): [string, string] => [b, b])]} />
        <Select label="Member" value={member} onChange={setMember}
          options={[['', 'All members'], ...members.map((m): [string, string] => [m, m])]} />
        <Select label="Show" value={status} onChange={(v) => setStatus(v as Status)}
          options={[['all', 'All amounts'], ['due', 'Still due'], ['forwarded', 'Forwarded']]} />
      </div>

      {visible.length === 0 && (
        <div className="card text-center text-slate-500">No profit amounts match this view.</div>
      )}

      {current.map((m) => <MonthCard key={m.key} month={m} today={today} />)}

      {historical.length > 0 && (
        <details className="space-y-5">
          <summary className="card cursor-pointer font-semibold">
            Older months, imported ({historical.length})
          </summary>
          {historical.map((m) => <MonthCard key={m.key} month={m} today={today} />)}
        </details>
      )}
    </div>
  );
}

function MonthCard({ month: m, today }: { month: ProfitMonth; today: string }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [err, setErr] = useState<string | null>(null);

  function confirmSplit() {
    if (!m.profitId) return;
    const profitId = m.profitId;
    if (!confirm(
      `Confirm ${m.branch}, ${formatMonth(m.month)}: ${formatMoney(m.declared)}?\n\n` +
        'This locks the month and shows each member their amount.',
    )) return;
    setErr(null);
    start(async () => {
      const res = await confirmMonth(profitId, m.declared);
      if (!res.ok) setErr(res.error);
      router.refresh();
    });
  }

  const allForwarded = m.confirmed && m.items.every((i) => i.paidAt || i.amount <= 0);

  return (
    <section className="card" aria-label={`${m.branch}, ${formatMonth(m.month)}`}>
      <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-1">
        <div className="min-w-0">
          <h2 className="font-semibold">{formatMonth(m.month)}</h2>
          <p className="text-sm text-slate-500">{m.branch}</p>
        </div>
        <span className={!m.confirmed ? 'badge-slate' : allForwarded ? 'badge-green' : 'badge-amber'}>
          {!m.confirmed ? 'Not confirmed' : allForwarded ? 'Forwarded' : 'Due'}
        </span>
      </div>

      <ul className="mt-3 divide-y divide-slate-100">
        {m.items.map((it) => (
          <ItemRow key={it.id} item={it} confirmed={m.confirmed} today={today} />
        ))}
      </ul>

      {!m.confirmed && (
        <div className="mt-3 rounded-xl bg-slate-50 p-3 space-y-3">
          <p className="text-sm text-slate-600">
            {m.items.length === 0
              ? 'No members are set for this cafeteria, so there is nobody to divide this amount between.'
              : 'Members can’t see this month yet. Confirm the split to show it to them and start ticking.'}
          </p>
          {m.items.length > 0 && (
            <button className="btn-primary w-full sm:w-auto" disabled={pending} onClick={confirmSplit}>
              <Lock className="w-4 h-4 shrink-0" aria-hidden />
              {pending ? 'Confirming…' : 'Confirm and lock month'}
            </button>
          )}
        </div>
      )}
      {err && <p className="mt-2 text-sm text-red-600" role="alert">{err}</p>}
    </section>
  );
}

function ItemRow({ item, confirmed, today }: { item: ProfitItem; confirmed: boolean; today: string }) {
  const router = useRouter();
  const uid = useId();
  const [pending, start] = useTransition();
  const [open, setOpen] = useState<'forward' | 'note' | null>(null);
  const [paidOn, setPaidOn] = useState(today);
  const [note, setNote] = useState('');
  const [err, setErr] = useState<string | null>(null);

  const paid = Boolean(item.paidAt);
  const payable = confirmed && !paid && item.amount > 0;

  function show(which: 'forward' | 'note') {
    setErr(null);
    setNote(item.note ?? '');
    setOpen(open === which ? null : which);
  }

  function submit(e: React.FormEvent) {
    e.preventDefault();
    setErr(null);
    start(async () => {
      const res = open === 'forward'
        ? await payDistributionItems([item.id], { paidOn, remarks: note })
        : await savePayoutNote(item.id, note);
      if (!res.ok) { setErr(res.error); return; }
      setOpen(null);
      router.refresh();
    });
  }

  return (
    <li className="py-3">
      <div className="flex items-start gap-3">
        <button
          type="button"
          disabled={!payable || pending}
          onClick={() => show('forward')}
          aria-label={
            paid ? `${item.member}: forwarded and locked`
              : payable ? `Mark ${item.member} ${formatMoney(item.amount)} as forwarded`
                : `${item.member}: not ready to forward`
          }
          className={`w-11 h-11 shrink-0 rounded-xl border-2 grid place-items-center transition ${
            paid ? 'bg-emerald-600 border-emerald-600 text-white'
              : payable ? 'border-slate-400 text-slate-400 hover:border-emerald-600 hover:text-emerald-600'
                : 'border-slate-200 text-slate-200'
          }`}
        >
          <Check className="w-5 h-5" strokeWidth={3} aria-hidden />
        </button>

        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-baseline justify-between gap-x-3">
            <span className="font-medium min-w-0">{item.member}</span>
            <span className="font-semibold tabular-nums">{formatMoney(item.amount)}</span>
          </div>
          <div className="mt-0.5 flex flex-wrap items-center justify-between gap-x-3 gap-y-1 text-xs">
            {paid ? (
              <span className="inline-flex items-center gap-1 text-emerald-700">
                <Lock className="w-3 h-3 shrink-0" aria-hidden />
                Forwarded {formatDate(item.paidAt as string)}
              </span>
            ) : (
              <span className={payable ? 'text-amber-700' : 'text-slate-500'}>
                {payable ? 'Due' : confirmed ? 'Nothing to forward' : 'Not confirmed'}
              </span>
            )}
            {confirmed && (
              <button type="button" className="py-1 text-brand-700 hover:underline" onClick={() => show('note')}>
                {item.note ? 'Edit note' : 'Add note'}
              </button>
            )}
          </div>
          {item.note && open === null && (
            <p className="mt-1 text-sm text-slate-600 whitespace-pre-wrap">{item.note}</p>
          )}
        </div>
      </div>

      {open && (
        <form onSubmit={submit} className="mt-3 rounded-xl border border-slate-200 bg-slate-50 p-3 space-y-3">
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            {open === 'forward' && (
              <div className="min-w-0">
                <label className="label" htmlFor={`${uid}-date`}>Forwarded on</label>
                <input id={`${uid}-date`} className="input" type="date" required max={today}
                  value={paidOn} onChange={(e) => setPaidOn(e.target.value)} />
              </div>
            )}
            <div className={`min-w-0 ${open === 'forward' ? 'sm:col-span-2' : 'sm:col-span-3'}`}>
              <label className="label" htmlFor={`${uid}-note`}>Note (optional)</label>
              <input id={`${uid}-note`} className="input" maxLength={500}
                placeholder="e.g. cash, bank transfer"
                value={note} onChange={(e) => setNote(e.target.value)} />
            </div>
          </div>
          <div className="flex flex-wrap gap-2">
            <button className="btn-primary" disabled={pending}>
              {pending ? 'Saving…' : open === 'forward' ? 'Mark forwarded and lock' : 'Save note'}
            </button>
            <button type="button" className="btn-secondary" disabled={pending} onClick={() => setOpen(null)}>
              Cancel
            </button>
          </div>
          {err && <p className="text-sm text-red-600" role="alert">{err}</p>}
        </form>
      )}
    </li>
  );
}

function Select({ label, value, onChange, options }: {
  label: string;
  value: string;
  onChange: (v: string) => void;
  options: [string, string][];
}) {
  const id = useId();
  return (
    <div className="min-w-0">
      <label className="label" htmlFor={id}>{label}</label>
      <select id={id} className="input" value={value} onChange={(e) => onChange(e.target.value)}>
        {options.map(([v, text]) => <option key={v} value={v}>{text}</option>)}
      </select>
    </div>
  );
}
