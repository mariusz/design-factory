# Design system

This is a small example system for the factory skeleton. Replace it with your own tokens, type families, and rejected looks. The frame lint reads this file, `design-system/tokens.css`, and `skills/unslop-ui/SKILL.md` at runtime.

## North star

A quiet workshop page: cool gray-green ground, one accent, type that names the work. Structure and spacing do the job. Decoration has to earn its place.

## Decision order

Factual meaning and accessibility, then reading hierarchy, then brand, then optional effects.

## Allowed type families

- Newsreader
- Public Sans
- sans-serif
- serif
- system-ui
- ui-sans-serif

Two families only: Newsreader for display, Public Sans for body. Do not add Inter, Lucide, or a third family.

## Guardrails

- Never use pure `#000000` or `#ffffff`. Paint grounds with `--surface`, `--surface-raised`, and `--surface-sunken`.
- Use `--status-ok`, `--status-warn`, and `--status-bad` (with their `-bg` pairs) for semantic states, never raw hex colors.
- Set numeric readouts and table columns with `font-variant-numeric: tabular-nums`.
- No gradient text.
- No thick side stripes on cards or rows.
- No uppercase eyebrows (`01 //`).
- Corners use `--radius`, `--radius-sm`, or `--radius-pill`. Borders are 1px hairlines with `--border` or `--border-strong`.
- Hard-coded colors, sizes, and radii that already have a token must use the token.
- Reusable screen primitives live in `design-system/design-system.css` and consume only tokens from `design-system/tokens.css`.
- Each base component lives in `design-system/components/<name>/` as `spec.yaml` (platform-neutral Spectacular component contract), `guidelines.yaml` (Spectacular usage rules), `component.html`, `component.css`, and `description.md`. Read `design-system/README.md` and the component `spec.yaml` / `guidelines.yaml` files before drawing or building.

## Rejected looks

- Generic cream page, serif headings, and a terracotta button
- Gradient text, glows, and colored shadows
- Identical card grids with a colored left stripe
- Default generator type and icons (Inter, Lucide)
