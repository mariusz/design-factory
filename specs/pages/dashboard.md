# Factory run ledger dashboard

Spec for the hands-off design factory operational dashboard.

- Top bar with a single `<h1>` naming the screen ("Factory run ledger"), one-line summary, and one primary action ("Export CSV").
- Four KPI cards with `tabular-nums`: runs this week, first-pass ship rate, repaired runs (`1/1`), and stopped runs.
- Two-column split below:
  - Left: filterable runs table (`Run`, `Screen`, `Stage`, `Repairs`, `Duration`, `Outcome`) with status filter buttons (`All`, `Shipped`, `Repaired`, `Stopped`) and semantic `<th scope="col">` headers.
  - Right: 7-day run outcome breakdown using stacked horizontal bars (`Shipped`, `Repaired`, `Stopped`) with a legend.
- Built strictly with tokens from `design-system/tokens.css` and primitives from `design-system/design-system.css`.
- No slop: no Inter/Lucide, no pure `#000000`/`#ffffff`, no gradient text, no thick side stripes, no uppercase eyebrows, and no vague button labels.
- Do not paste canvas HTML into the built screen.
