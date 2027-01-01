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

function writeFixedSkeletonFiles(dir: string): void {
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

  const bundles = [
    { slug: "button", title: "Button", html: SKELETON_BUTTON_HTML, css: SKELETON_BUTTON_CSS },
    { slug: "data-table", title: "Data Table", html: SKELETON_TABLE_HTML, css: SKELETON_TABLE_CSS },
  ] as const;

  for (const bundle of bundles) {
    const base = path.join(dir, "design-system/components", bundle.slug);
    writeFileSync(
      path.join(base, "spec.yaml"),
      `title: ${bundle.title}\nanatomy:\n  root:\n    type: container\ndefault:\n  layout:\n    - root\n  elements:\n    root:\n      styles:\n        backgroundColor:\n          $token: --surface\n          $type: color\n`,
    );
    writeFileSync(
      path.join(base, "guidelines.yaml"),
      `meta:\n  concern: ${bundle.slug}\n  status: ratified\nbehavior:\n  - statement: "Use ${bundle.title} consistently."\n    level: should\n`,
    );
    writeFileSync(path.join(base, "description.md"), `# ${bundle.title}\n\nSkeleton ${bundle.title}.\n`);
    writeFileSync(path.join(base, "component.html"), bundle.html);
    writeFileSync(path.join(base, "component.css"), bundle.css);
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

  writeFixedSkeletonFiles(dir);
  return dir;
}
