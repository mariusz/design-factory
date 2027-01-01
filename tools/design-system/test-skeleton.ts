import { cpSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const REPO_ROOT = fileURLToPath(new URL("../..", import.meta.url));

const SKELETON_TOKENS_CSS = `:root {
  /* Surfaces & ink */
  --surface: #e7eef0;
  --surface-raised: #f4f8f8;
  --surface-sunken: #dce5e8;
  --foreground: #1a2428;
  --muted: #4d5c61;
  --border: #c5d2d6;
  --border-strong: #9fb1b7;

  /* Accent & semantic status */
  --accent: #1f6f6a;
  --accent-soft: #d7eae8;
  --accent-foreground: #f4f8f8;
  --status-ok: #246b4c;
  --status-ok-bg: #d9ede3;
  --status-warn: #8a5a14;
  --status-warn-bg: #f3e6cf;
  --status-bad: #9c2f2f;
  --status-bad-bg: #f5dddd;

  /* Typography (two families only) */
  --font-display: "Newsreader", serif;
  --font-body: "Public Sans", sans-serif;
  --font-size-xs: 0.75rem;
  --font-size-sm: 0.875rem;
  --font-size-base: 1rem;
  --font-size-lg: 1.25rem;
  --font-size-xl: 1.75rem;
  --font-size-display: 2.5rem;
  --line-height-tight: 1.2;
  --line-height-base: 1.5;

  /* Spacing & radii */
  --space-1: 0.25rem;
  --space-2: 0.5rem;
  --space-3: 0.75rem;
  --space-4: 1rem;
  --space-6: 1.5rem;
  --space-8: 2rem;
  --radius-sm: 0.25rem;
  --radius: 0.5rem;
  --radius-pill: 999px;
  --focus-ring-width: 2px;
  --focus-ring-offset: 2px;
  --bar-label-width: 3.5rem;
  --bar-value-width: 4.5rem;
}
`;

const SKELETON_DESIGN_MD = `# Design system

## Allowed type families

- Newsreader
- Public Sans
- serif
- sans-serif

## Guardrails

- Never use pure \`#000000\` or \`#ffffff\`. Paint grounds with \`--surface\`, \`--surface-raised\`, and \`--surface-sunken\`.
`;

const SKELETON_README = `# Base design system

| Component | Folder | Category |
| --- | --- | --- |
| Button | [\`components/button/\`](components/button/description.md) | action |
| Data table | [\`components/data-table/\`](components/data-table/description.md) | data-display |
`;

const SKELETON_BUTTON_HTML = `<div class="ds-actions">
  <button type="button" class="ds-btn ds-btn--primary">Save changes</button>
  <button type="button" class="ds-btn">Export CSV</button>
  <button type="button" class="ds-btn ds-btn--ghost">Cancel</button>
  <button type="button" class="ds-btn ds-btn--danger">Delete draft</button>
  <button type="button" class="ds-btn" aria-pressed="true">Shipped</button>
  <button type="button" class="ds-btn" disabled>Disabled</button>
</div>
`;

const SKELETON_BUTTON_CSS = `.ds-actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--space-2);
}

.ds-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: var(--space-2);
  padding: var(--space-2) var(--space-4);
  border-radius: var(--radius);
  border: 1px solid var(--border-strong);
  background: var(--surface-raised);
  color: var(--foreground);
  font-family: var(--font-body);
  font-size: var(--font-size-sm);
  font-weight: 500;
  text-decoration: none;
  cursor: pointer;
}

.ds-btn:hover {
  background: var(--surface-sunken);
}

.ds-btn:focus-visible {
  outline: var(--focus-ring-width) solid var(--accent);
  outline-offset: var(--focus-ring-offset);
}

.ds-btn:disabled {
  opacity: 0.55;
  cursor: not-allowed;
}

.ds-btn--primary {
  border-color: var(--accent);
  background: var(--accent);
  color: var(--accent-foreground);
}

.ds-btn--primary:hover {
  background: var(--foreground);
  border-color: var(--foreground);
}

.ds-btn--ghost {
  border-color: transparent;
  background: transparent;
  color: var(--muted);
}

.ds-btn--ghost:hover {
  background: var(--surface-sunken);
  color: var(--foreground);
}

.ds-btn--danger {
  border-color: var(--status-bad);
  background: var(--status-bad-bg);
  color: var(--status-bad);
}

.ds-btn--danger:hover {
  background: var(--status-bad);
  color: var(--surface-raised);
}

.ds-btn[aria-pressed="true"] {
  border-color: var(--accent);
  background: var(--accent-soft);
  color: var(--foreground);
}
`;

const SKELETON_TABLE_HTML = `<div class="ds-table-wrap">
  <table class="ds-table">
    <thead>
      <tr>
        <th scope="col">Run</th>
        <th scope="col">Screen</th>
        <th scope="col" class="ds-num">Repairs</th>
        <th scope="col" class="ds-num">Duration</th>
      </tr>
    </thead>
    <tbody>
      <tr aria-selected="true">
        <td>run-1042</td>
        <td>Factory run ledger</td>
        <td class="ds-num">0/1</td>
        <td class="ds-num">4m 18s</td>
      </tr>
      <tr>
        <td>run-1041</td>
        <td>Billing usage table</td>
        <td class="ds-num">1/1</td>
        <td class="ds-num">7m 04s</td>
      </tr>
    </tbody>
  </table>
</div>
`;

const SKELETON_TABLE_CSS = `.ds-table-wrap {
  overflow-x: auto;
}

.ds-table {
  width: 100%;
  border-collapse: collapse;
  font-size: var(--font-size-sm);
}

.ds-table th,
.ds-table td {
  padding: var(--space-3) var(--space-2);
  border-bottom: 1px solid var(--border);
  text-align: left;
  vertical-align: middle;
}

.ds-table th {
  color: var(--muted);
  font-weight: 600;
  font-size: var(--font-size-xs);
}

.ds-table tbody tr:last-child td {
  border-bottom: 0;
}

.ds-table tbody tr[aria-selected="true"] {
  background: var(--accent-soft);
}

.ds-num {
  text-align: right;
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}

.ds-table th.ds-num {
  text-align: right;
}
`;

const SKELETON_TABLE_SPEC = `title: Data table
anatomy:
  root:
    type: container
  headerRow:
    type: container
  headerCell:
    type: text
  numericHeaderCell:
    type: text
  bodyRow:
    type: container
  cell:
    type: text
  numericCell:
    type: text
props:
  selected:
    type: boolean
    default: false
  headerLabel:
    type: string
    examples:
      - Run
      - Screen
  numericHeaderLabel:
    type: string
    examples:
      - Repairs
      - Duration
  cellValue:
    type: string
    examples:
      - run-1042
      - Factory run ledger
  numericValue:
    type: string
    examples:
      - 0/1
      - 4m 18s
default:
  layout:
    - root:
        - headerRow:
            - headerCell
            - numericHeaderCell
        - bodyRow:
            - cell
            - numericCell
  elements:
    root:
      styles:
        layoutMode: VERTICAL
        layoutSizingHorizontal: FILL
        layoutSizingVertical: HUG
    headerRow:
      styles:
        layoutMode: HORIZONTAL
        crossAxisAlignment: CENTER
        layoutSizingHorizontal: FILL
        layoutSizingVertical: HUG
        strokes:
          $token: --border
          $type: color
        strokeWeight:
          bottom: 1
    headerCell:
      content:
        $binding: "#/props/headerLabel"
      styles:
        layoutSizingHorizontal: FILL
        padding:
          top:
            $token: --space-3
            $type: dimension
          bottom:
            $token: --space-3
            $type: dimension
          start:
            $token: --space-2
            $type: dimension
          end:
            $token: --space-2
            $type: dimension
        textColor:
          $token: --muted
          $type: color
        textAlignHorizontal: START
        typography:
          fontSize:
            $token: --font-size-xs
            $type: dimension
          fontStyle: SemiBold
    numericHeaderCell:
      content:
        $binding: "#/props/numericHeaderLabel"
      styles:
        layoutSizingHorizontal: HUG
        padding:
          top:
            $token: --space-3
            $type: dimension
          bottom:
            $token: --space-3
            $type: dimension
          start:
            $token: --space-2
            $type: dimension
          end:
            $token: --space-2
            $type: dimension
        textColor:
          $token: --muted
          $type: color
        textAlignHorizontal: END
        typography:
          fontSize:
            $token: --font-size-xs
            $type: dimension
          fontStyle: SemiBold
    bodyRow:
      styles:
        layoutMode: HORIZONTAL
        crossAxisAlignment: CENTER
        layoutSizingHorizontal: FILL
        layoutSizingVertical: HUG
        strokes:
          $token: --border
          $type: color
        strokeWeight:
          bottom: 1
    cell:
      content:
        $binding: "#/props/cellValue"
      styles:
        layoutSizingHorizontal: FILL
        padding:
          top:
            $token: --space-3
            $type: dimension
          bottom:
            $token: --space-3
            $type: dimension
          start:
            $token: --space-2
            $type: dimension
          end:
            $token: --space-2
            $type: dimension
        textAlignHorizontal: START
        typography:
          fontSize:
            $token: --font-size-sm
            $type: dimension
    numericCell:
      content:
        $binding: "#/props/numericValue"
      styles:
        layoutSizingHorizontal: HUG
        padding:
          top:
            $token: --space-3
            $type: dimension
          bottom:
            $token: --space-3
            $type: dimension
          start:
            $token: --space-2
            $type: dimension
          end:
            $token: --space-2
            $type: dimension
        textAlignHorizontal: END
        typography:
          fontSize:
            $token: --font-size-sm
            $type: dimension
variants:
  - configuration:
      selected: true
    elements:
      bodyRow:
        styles:
          backgroundColor:
            $token: --accent-soft
            $type: color
`;

const SKELETON_TABLE_GUIDELINES = `meta:
  concern: data-table
  status: ratified
behavior:
  - statement: "Use Data table when comparing structured records across shared columns (runs, invoices, logs, members)."
    level: should
  - statement: "Highlight the active row in master-detail views with selected state (aria-selected=\\"true\\" on web)."
    level: should
  - statement: "Use Data table to display key-value properties of a single record."
    level: must-not
    instead: "Use a key-value definition list (<dl class=\\"ds-kv\\"> on web) inside a detail inspector."
accessibility:
  - statement: "Render tables without column headers (<thead> and <th scope=\\"col\\"> on web)."
    level: must-not
styles:
  - statement: "Align numeric columns to the inline-end edge with tabular numerals (font-variant-numeric: tabular-nums on web)."
    level: must
layout:
  - statement: "Wrap tables in a horizontally scrollable container so narrow viewports never clip columns."
    level: must
`;

const SKELETON_TABLE_DESCRIPTION = `# Data table

Horizontal-scroll-safe table wrapped in \`.ds-table-wrap\`. Uses 1px \`--border\` row dividers, muted column headers (\`<th scope="col">\`), and right-aligned \`.ds-num\` cells with \`tabular-nums\`.

- Always pair \`<thead>\` and \`<th scope="col">\` for screen-reader navigation.
- Use \`aria-selected="true"\` on a \`<tr>\` inside master-detail views to highlight the active row with \`--accent-soft\`.
`;

const SKELETON_DASHBOARD_PICK = `# Pick record for the Factory run ledger dashboard proof-of-concept.
canvasId: poc-dashboard-canvas
frameId: dashboard-round-2b
frameVersion: "2"
approvalStatus: approved
spec: specs/pages/dashboard.md
tokens:
  - --surface
  - --surface-raised
  - --surface-sunken
  - --foreground
  - --muted
  - --border
  - --border-strong
  - --accent
  - --accent-soft
  - --accent-foreground
  - --status-ok
  - --status-ok-bg
  - --status-warn
  - --status-warn-bg
  - --status-bad
  - --status-bad-bg
  - --font-display
  - --font-body
  - --font-size-xs
  - --font-size-sm
  - --font-size-base
  - --font-size-lg
  - --font-size-xl
  - --font-size-display
  - --radius
  - --radius-pill
  - --space-2
  - --space-4
  - --space-6
pickedWords: "2B is clean and scannable. Keep the 4 KPI cards on top, split the runs table and 7-day outcome bars underneath, and drop any extra chrome."
`;

function writeFixedSkeletonFiles(dir: string, includePicks: boolean): void {
  mkdirSync(path.join(dir, "skills/unslop-ui"), { recursive: true });
  mkdirSync(path.join(dir, "design-system/components/button"), { recursive: true });
  mkdirSync(path.join(dir, "design-system/components/data-table"), { recursive: true });

  writeFileSync(
    path.join(dir, "skills/unslop-ui/SKILL.md"),
    readFileSync(path.join(REPO_ROOT, "skills/unslop-ui/SKILL.md"), "utf8"),
  );
  writeFileSync(path.join(dir, "tokens.css"), SKELETON_TOKENS_CSS);
  writeFileSync(path.join(dir, "DESIGN.md"), SKELETON_DESIGN_MD);
  writeFileSync(path.join(dir, "design-system/README.md"), SKELETON_README);

  const buttonBase = path.join(dir, "design-system/components/button");
  writeFileSync(
    path.join(buttonBase, "spec.yaml"),
    `title: Button\nanatomy:\n  root:\n    type: container\ndefault:\n  layout:\n    - root\n  elements:\n    root:\n      styles:\n        backgroundColor:\n          $token: --surface\n          $type: color\n`,
  );
  writeFileSync(
    path.join(buttonBase, "guidelines.yaml"),
    `meta:\n  concern: button\n  status: ratified\nbehavior:\n  - statement: "Use Button consistently."\n    level: should\n`,
  );
  writeFileSync(path.join(buttonBase, "description.md"), `# Button\n\nSkeleton Button.\n`);
  writeFileSync(path.join(buttonBase, "component.html"), SKELETON_BUTTON_HTML);
  writeFileSync(path.join(buttonBase, "component.css"), SKELETON_BUTTON_CSS);

  const tableBase = path.join(dir, "design-system/components/data-table");
  writeFileSync(path.join(tableBase, "spec.yaml"), SKELETON_TABLE_SPEC);
  writeFileSync(path.join(tableBase, "guidelines.yaml"), SKELETON_TABLE_GUIDELINES);
  writeFileSync(path.join(tableBase, "description.md"), SKELETON_TABLE_DESCRIPTION);
  writeFileSync(path.join(tableBase, "component.html"), SKELETON_TABLE_HTML);
  writeFileSync(path.join(tableBase, "component.css"), SKELETON_TABLE_CSS);

  if (includePicks) {
    mkdirSync(path.join(dir, "specs/design-picks"), { recursive: true });
    writeFileSync(path.join(dir, "specs/design-picks/dashboard.yaml"), SKELETON_DASHBOARD_PICK);
  }
}

export function createSkeletonWorkspace(
  prefix: string,
  options: { readonly includeRepoShell?: boolean; readonly includeLibraryFixture?: boolean } = {},
): string {
  const dir = mkdtempSync(path.join(tmpdir(), prefix));

  if (options.includeRepoShell) {
    cpSync(REPO_ROOT, dir, {
      recursive: true,
      filter: (source) => {
        const rel = path.relative(REPO_ROOT, source).split(path.sep).join("/");
        if (rel === "") return true;
        if (
          rel === "node_modules" ||
          rel.startsWith("node_modules/") ||
          rel === ".git" ||
          rel.startsWith(".git/") ||
          rel === "design-system" ||
          rel.startsWith("design-system/") ||
          rel === "specs/design-picks" ||
          rel.startsWith("specs/design-picks/") ||
          rel === "tokens.css" ||
          rel === "DESIGN.md"
        ) {
          return false;
        }
        return true;
      },
    });
  } else if (options.includeLibraryFixture) {
    const fixtureSrc = path.join(REPO_ROOT, "tools/design-system/fixtures/library");
    const fixtureDst = path.join(dir, "tools/design-system/fixtures/library");
    mkdirSync(path.dirname(fixtureDst), { recursive: true });
    cpSync(fixtureSrc, fixtureDst, { recursive: true });
  }

  writeFixedSkeletonFiles(dir, Boolean(options.includeRepoShell));
  return dir;
}
