import type { TeamMember } from '@/components/ProfitEntryForm';

export type ProfitSplit = { branch_id: string; shabeer_pct: number };

const pct = (n: number) => `${n.toFixed(2)}%`;

/**
 * How each cafeteria's shared profit is divided: Shabeer, the team, and each
 * member's part of the whole. Information only — amounts entered are the
 * team's and exclude Shabeer's profit, so his rate is never applied to them.
 */
export default function ProfitSplitTable({
  branches,
  team,
  splits,
}: {
  branches: { id: string; name: string }[];
  team: TeamMember[];
  splits: ProfitSplit[];
}) {
  return (
    <div className="card">
      <h2 className="font-semibold">Profit split by cafeteria</h2>
      <p className="text-xs text-slate-500 mt-0.5 mb-3">
        Enter only the team&apos;s amount each month. Shabeer&apos;s part is kept separate.
      </p>
      <div className="overflow-x-auto">
        <table className="tbl">
          <thead>
            <tr>
              <th>Cafeteria</th>
              <th className="text-right">Shabeer</th>
              <th className="text-right">Team</th>
              <th>Team members (% of the whole)</th>
            </tr>
          </thead>
          <tbody>
            {branches.map((b) => {
              const split = splits.find((s) => s.branch_id === b.id);
              const members = team.filter((m) => m.branch_id === b.id);
              const weightTotal = members.reduce((a, m) => a + m.split_weight, 0);
              const teamPct = split ? 100 - split.shabeer_pct : null;
              return (
                <tr key={b.id}>
                  <td className="font-medium whitespace-nowrap">{b.name}</td>
                  {split && teamPct !== null ? (
                    <>
                      <td className="text-right tabular-nums font-medium">{pct(split.shabeer_pct)}</td>
                      <td className="text-right tabular-nums font-medium">{pct(teamPct)}</td>
                      <td className="wrap">
                        <div className="flex flex-wrap gap-2">
                          {members.map((m) => (
                            <span
                              key={m.shareholder_id}
                              className="inline-flex items-baseline gap-2 rounded-lg border border-slate-200 bg-white px-2.5 py-1 text-sm whitespace-nowrap"
                            >
                              {m.display_name}
                              <b className="tabular-nums">{pct((teamPct * m.split_weight) / weightTotal)}</b>
                            </span>
                          ))}
                        </div>
                      </td>
                    </>
                  ) : (
                    <td colSpan={3} className="text-slate-400">Split not set</td>
                  )}
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
}
