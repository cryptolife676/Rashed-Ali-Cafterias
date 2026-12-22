# Rashed Ali Cafeterias

Next.js (App Router) + Supabase. Check with `npm run typecheck` and `npm run build`.

## Layout rule (owner's standing instruction)

No number or word may ever run outside its box, on any screen size. For every UI change:

- Check it at 320, 390, 768 and 1280 px wide with long names and amounts such as
  `AED 1,234,567.00`. The page itself must never scroll sideways.
- Money tiles use `.kpi` / `.kpi-value`: the figure shrinks to fit its tile. Don't set a fixed size.
- Tables use `table.tbl`, which scrolls inside its own box below 1024 px. For pages members open
  on phones add `tbl-stack` and a `data-label` on each `td`: rows become label/value lines.
- Flex and grid children holding text need `min-w-0`. Don't use fixed widths for text.
- Tap targets are at least 44 px.

These styles live in `app/globals.css`. Its component classes come after Tailwind's utilities, so a
utility cannot override a property the component class already sets.

## Profit flow

Members see their share as soon as a month's amount is saved (`monthly_profits`); there is no
confirm step (owner's decision). Until a month is locked its shares are calculated on read by
`lib/open-shares.ts`. Ticking the first share on `/admin/profit` creates and approves the
distribution run, which locks the month, then marks that share forwarded and writes a withdrawal.
Any page showing profit totals must include open shares: `v_shareholder_summary` leaves them out.
