'use server';

import { z } from 'zod';
import { revalidatePath } from 'next/cache';
import { createClient } from '@/lib/supabase/server';
import { createAdminClient } from '@/lib/supabase/admin';
import { requireAdmin } from '@/lib/auth/guards';
import type { ActionResult } from './types';

const idSchema = z.string().uuid('Invalid ID');
const idsSchema = z
  .array(z.string().uuid('Invalid ID'))
  .min(1, 'Select at least one payout')
  .max(500, 'Too many payouts in one action');

// When the cash actually changed hands, and how. The future-date check lives
// in the database, against Dubai time, so it cannot disagree with the record.
const handoverSchema = z.object({
  paidOn: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Pick the date it was paid'),
  remarks: z.string().max(500, 'Remarks are too long').optional().nullable(),
});

function revalidate() {
  revalidatePath('/admin/profit');
  revalidatePath('/admin/payouts');
  revalidatePath('/admin/distributions');
  revalidatePath('/admin/portfolios');
  revalidatePath('/portfolio');
}

/**
 * Mark specific payouts as handed over, on the date it actually happened.
 *
 * Admin-only: marking a handover asserts that money changed hands, so it
 * carries the same weight as paying a run. `paid_by` records who said so.
 *
 * The RPC promotes the parent run to 'paid' only once nothing is left
 * outstanding on it, so a partial handover keeps the rest payable.
 */
export async function payDistributionItems(
  itemIds: string[],
  handover: { paidOn: string; remarks?: string | null },
): Promise<ActionResult<{ paid_count: number; total_amount: number }>> {
  const user = await requireAdmin();
  const parsed = idsSchema.safeParse(itemIds);
  if (!parsed.success) return { ok: false, error: parsed.error.issues[0].message };
  const h = handoverSchema.safeParse(handover);
  if (!h.success) return { ok: false, error: h.error.issues[0].message };

  const sb = createAdminClient();
  const remarks = h.data.remarks?.trim() || null;

  // The RPC overwrites the note with whatever it is given. With no remark
  // typed, keep any note already written: pay each distinct note separately.
  const groups = new Map<string | null, string[]>();
  if (remarks) {
    groups.set(remarks, parsed.data);
  } else {
    const { data: existing, error: readErr } = await sb
      .from('distribution_items')
      .select('id, payment_ref')
      .in('id', parsed.data);
    if (readErr) return { ok: false, error: readErr.message };
    for (const it of existing ?? []) {
      const key = (it.payment_ref as string | null) ?? null;
      groups.set(key, [...(groups.get(key) ?? []), it.id as string]);
    }
  }

  let paid_count = 0;
  let total_amount = 0;
  for (const [note, ids] of groups) {
    const { data, error } = await sb
      .rpc('pay_distribution_items', {
        p_item_ids: ids,
        p_actor: user.id,
        p_paid_on: h.data.paidOn,
        p_remarks: note,
      })
      .single<{ paid_count: number; total_amount: number }>();
    if (error) {
      revalidate();
      return { ok: false, error: error.message };
    }
    paid_count += Number(data?.paid_count ?? 0);
    total_amount += Number(data?.total_amount ?? 0);
  }

  revalidate();
  return { ok: true, data: { paid_count, total_amount } };
}

/**
 * Write, change or clear the note on one payout. Allowed after it is locked:
 * the amount and date stay fixed, only the remark changes.
 */
export async function savePayoutNote(itemId: string, note: string): Promise<ActionResult> {
  await requireAdmin();
  if (!idSchema.safeParse(itemId).success) return { ok: false, error: 'Invalid ID' };
  const parsed = z.string().trim().max(500, 'Note is too long').safeParse(note);
  if (!parsed.success) return { ok: false, error: parsed.error.issues[0].message };
  const text = parsed.data || null;

  const supabase = await createClient();
  const { data: item, error } = await supabase
    .from('distribution_items')
    .update({ payment_ref: text })
    .eq('id', itemId)
    .select('run_id')
    .maybeSingle<{ run_id: string }>();
  if (error) return { ok: false, error: error.message };
  if (!item) return { ok: false, error: 'Payout not found' };

  // The withdrawal carries a copy, in the format pay_distribution_items writes.
  const { error: wErr } = await supabase
    .from('withdrawals')
    .update({ notes: `${text ? `${text} — ` : ''}Distribution payout (run ${item.run_id})` })
    .eq('distribution_item_id', itemId)
    .eq('source', 'distribution');
  if (wErr) return { ok: false, error: wErr.message };

  revalidate();
  return { ok: true, data: null };
}

/**
 * Reverse a handover marked in error. Deletes the withdrawal so
 * total_withdrawn stays truthful, and drops the run back to 'approved'.
 */
export async function unpayDistributionItem(itemId: string): Promise<ActionResult> {
  const user = await requireAdmin();
  const parsed = idSchema.safeParse(itemId);
  if (!parsed.success) return { ok: false, error: 'Invalid ID' };

  const sb = createAdminClient();
  const { error } = await sb.rpc('unpay_distribution_item', {
    p_item_id: parsed.data,
    p_actor: user.id,
  });
  if (error) return { ok: false, error: error.message };

  revalidate();
  return { ok: true, data: null };
}
