# Base design system — components and layouts

The design agent, writer, and reviewer read these component bundles and layouts before drawing, building, or reviewing a screen. Every component is self-contained in `design-system/components/<name>/` with five files:

- `spec.yaml` — platform-neutral [Spectacular](https://spectacular.systems) component contract (`anatomy`, `props`, `default`, `variants`, token references)
- `guidelines.yaml` — [Spectacular](https://spectacular.systems) consumer usage rules with RFC 2119 obligation levels (`must`, `should`, `should-not`, `must-not`, `may`)
- `component.html` — canonical semantic HTML reference
- `component.css` — token-only CSS (zero raw hex values), imported by `design-system.css`
- `description.md` — concise usage, state, and accessibility summary

Validate every component bundle (Spectacular JSON Schema + `DSPEC` semantic rules, token coverage against `design-system/tokens.css`, and `frame-lint`) with:

```sh
npm run validate-components
```

To onboard an existing design system from Figma, Storybook, or a component library instead of editing these files by hand, follow [`skills/setup-design-system/SKILL.md`](../skills/setup-design-system/SKILL.md) or run `npm run setup-design-system -- --source <figma|storybook|library> ...`. When connected to an external library (`design-system/source.yaml` with `mode: connected`), each bundle only requires `spec.yaml`, `guidelines.yaml`, and `description.md` — no component implementation HTML/CSS is copied into this repository.

## Base component bundles (`design-system/components/`)

| Component | Folder | Category |
| --- | --- | --- |
| Button | [`components/button/`](components/button/description.md) | action |
| Status badge | [`components/badge/`](components/badge/description.md) | status |
| KPI panel | [`components/panel-kpi/`](components/panel-kpi/description.md) | data-display |
| Data table | [`components/data-table/`](components/data-table/description.md) | data-display |
| Form control | [`components/form-control/`](components/form-control/description.md) | input |
| Inline notice | [`components/notice/`](components/notice/description.md) | feedback |
| Empty state | [`components/empty-state/`](components/empty-state/description.md) | feedback |
| Stacked outcome bars | [`components/outcome-bars/`](components/outcome-bars/description.md) | data-display |

All components are also rendered together on the live specimen sheet: [`components.html`](components.html).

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
