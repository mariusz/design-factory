# Base design system — components and layouts

The design agent and writer compose screens from these primitives rather than inventing one-off markup. Every component and layout consumes only tokens from [`tokens.css`](../tokens.css) via [`design-system.css`](../design-system.css).

## Base components ([`components.html`](components.html))

| Component | Classes | Rules |
| --- | --- | --- |
| Buttons | `.ds-btn`, `--primary`, `--ghost`, `--danger`, `[aria-pressed="true"]` | One filled `--primary` button per screen. Name the action (`Export CSV`, `Save changes`), never `Submit` or `OK`. |
| Status badges | `.ds-badge`, `--ok`, `--warn`, `--bad`, `--neutral` | Semantic states only; never decorative tags. |
| Form controls | `.ds-form`, `.ds-field`, `.ds-label`, `.ds-input`, `.ds-select`, `.ds-textarea`, `.ds-hint`, `.ds-error`, `.ds-form-footer` | Label above input, visible `:focus-visible` ring, helper/error text tied by `aria-describedby`. |
| Panels & KPIs | `.ds-panel`, `.ds-kpi-grid`, `.ds-kpi-label`, `.ds-kpi-value`, `.ds-kpi-meta`, `.ds-metric-strip`, `.ds-metric` | 1px `--border` hairlines on `--surface-raised`. Numbers use `tabular-nums`. No thick side stripes. |
| Data table | `.ds-table-wrap`, `.ds-table`, `.ds-num`, `tr[aria-selected="true"]` | Semantic `<thead>` + `<th scope="col">`. Right-align numeric columns with `.ds-num`. |
| Key-value list | `.ds-kv`, `.ds-kv-row` (`<dl>` / `<dt>` / `<dd>`) | Use inside detail inspectors and summary sidebars. |
| Stacked outcome bars | `.ds-bars`, `.ds-bar-row`, `.ds-bar-track`, `.ds-bar-fill--ok|--warn|--bad`, `.ds-legend` | Always pair bars with a legend and row count. |
| Inline notice | `.ds-notice`, `--warn`, `--bad` | Hairline border and soft semantic fill; never a colored left stripe. |
| Empty state | `.ds-empty-box` | One plain sentence plus one concrete action button. |
| Navigation & filters | `.ds-sidebar`, `.ds-nav`, `.ds-nav-link[aria-current="page"]`, `.ds-filter-group` | Keep active states on `--accent-soft`, not neon fills. |

## Base layouts (`design-system/layouts/`)

Pick distinct layouts across the 3–4 variants in a design round so variants differ in structure, not just color:

| Layout | File | When to use |
| --- | --- | --- |
| Dashboard split | [`layouts/dashboard-split.html`](layouts/dashboard-split.html) | Topbar + 4 KPI cards + 1.55fr / 1fr split (runs table + breakdown chart). |
| Sidebar workspace | [`layouts/sidebar-workspace.html`](layouts/sidebar-workspace.html) | Multi-section app with a 15rem left rail, metric strip, and main workspace table. |
| Settings form | [`layouts/settings-form.html`](layouts/settings-form.html) | Centered 44rem single-column form with grouped fields, inline notice, and footer actions. |
| Master-detail | [`layouts/detail-drawer.html`](layouts/detail-drawer.html) | Selectable list/table paired with a right-hand record inspector (`<dl class="ds-kv">`). |

## Preview locally

```sh
node --experimental-strip-types tools/serve-example.ts
```

Open:
- `http://127.0.0.1:4173/design-system/components.html`
- `http://127.0.0.1:4173/design-system/layouts/dashboard-split.html`
- `http://127.0.0.1:4173/design-system/layouts/sidebar-workspace.html`
- `http://127.0.0.1:4173/design-system/layouts/settings-form.html`
- `http://127.0.0.1:4173/design-system/layouts/detail-drawer.html`
