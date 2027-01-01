# Data table

Horizontal-scroll-safe table wrapped in `.ds-table-wrap`. Uses 1px `--border` row dividers, muted column headers (`<th scope="col">`), and right-aligned `.ds-num` cells with `tabular-nums`.

- Always pair `<thead>` and `<th scope="col">` for screen-reader navigation.
- Use `aria-selected="true"` on a `<tr>` inside master-detail views to highlight the active row with `--accent-soft`.
