# KPI panel

Raised surface container (`.ds-panel`) arranged in `.ds-kpi-grid` for top-of-screen metrics. Uses `Newsreader` (`--font-display`) at `--font-size-xl` with `font-variant-numeric: tabular-nums` so numbers align cleanly across cards.

- Keep 1px `--border` hairlines on all four sides — never add a thick colored left stripe.
- Cap at four cards per row; include one factual `.ds-kpi-meta` line instead of vague sparklines or percentage badges.
