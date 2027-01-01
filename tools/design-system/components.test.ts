import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

import { loadDesignSystemComponents, validateDesignSystemComponents } from "./components.ts";
import { isLocalSkeletonMode } from "./source.ts";

const root = fileURLToPath(new URL("../..", import.meta.url));
const localSkeleton = isLocalSkeletonMode(root);

function copyRepo(prefix: string) {
  const dir = mkdtempSync(path.join(tmpdir(), prefix));
  cpSync(root, dir, {
    recursive: true,
    filter: (source) => !source.includes(`${path.sep}node_modules`) && !source.includes(`${path.sep}.git`),
  });
  return dir;
}

describe("design system component bundles", () => {
  it("loads and validates every committed component bundle", () => {
    const components = loadDesignSystemComponents(root);
    if (localSkeleton) {
      expect(components.length).toBe(8);
      expect(components.map((c) => c.slug)).toContain("button");
      expect(components.map((c) => c.slug)).toContain("data-table");
    } else {
      expect(components.length).toBeGreaterThan(0);
    }
    expect(validateDesignSystemComponents(root)).toEqual([]);
  });

  it.runIf(localSkeleton)("rejects a component missing description.md or containing legacy rules.yaml", () => {
    const dir = copyRepo("ds-comp-missing-");
    try {
      unlinkSync(path.join(dir, "design-system/components/button/description.md"));
      writeFileSync(path.join(dir, "design-system/components/badge/rules.yaml"), "name: badge\n");
      const output = validateDesignSystemComponents(dir).join("\n");
      expect(output).toMatch(/missing required file description\.md/);
      expect(output).toMatch(/legacy rules\.yaml/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it.runIf(localSkeleton)("rejects a Spectacular spec.yaml with an undefined token or DSPEC rule violation", () => {
    const dir = copyRepo("ds-comp-spec-");
    try {
      const specPath = path.join(dir, "design-system/components/badge/spec.yaml");
      const raw = readFileSync(specPath, "utf8");

      writeFileSync(specPath, raw.replace("$token: --muted", "$token: --not-in-tokens"));
      expect(validateDesignSystemComponents(dir).join("\n")).toMatch(/--not-in-tokens.*not defined/);

      writeFileSync(specPath, raw.replace("#/props/label", "#/props/missingProp"));
      expect(validateDesignSystemComponents(dir).join("\n")).toMatch(/DSPEC-02/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it.runIf(localSkeleton)("rejects a guidelines.yaml with schema errors, wrong concern, or missing check path", () => {
    const dir = copyRepo("ds-comp-guidelines-");
    try {
      const guidelinesPath = path.join(dir, "design-system/components/badge/guidelines.yaml");
      const raw = readFileSync(guidelinesPath, "utf8");

      writeFileSync(guidelinesPath, raw.replace("concern: badge", "concern: wrong-slug"));
      expect(validateDesignSystemComponents(dir).join("\n")).toMatch(/meta\.concern.*must match/);

      writeFileSync(guidelinesPath, raw.replace("level: must-not", "level: forbidden"));
      expect(validateDesignSystemComponents(dir).join("\n")).toMatch(/guidelines\.yaml: schema/);

      writeFileSync(
        guidelinesPath,
        raw.replace("tools/canvas/frame-lint.ts", "tools/does-not-exist.ts"),
      );
      expect(validateDesignSystemComponents(dir).join("\n")).toMatch(/does not exist/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it.runIf(localSkeleton)("rejects raw hex colors or undefined tokens in component.css and slop in component.html", () => {
    const dir = copyRepo("ds-comp-slop-");
    try {
      const cssPath = path.join(dir, "design-system/components/notice/component.css");
      const rawCss = readFileSync(cssPath, "utf8");
      writeFileSync(cssPath, `${rawCss}\n.ds-notice { color: #000000; border-color: var(--ghost-token); }\n`);
      const cssFindings = validateDesignSystemComponents(dir).join("\n");
      expect(cssFindings).toMatch(/raw hex color/);
      expect(cssFindings).toMatch(/--ghost-token.*not defined/);

      const htmlPath = path.join(dir, "design-system/components/button/component.html");
      writeFileSync(htmlPath, `<button class="ds-btn">Submit</button>\n`);
      expect(validateDesignSystemComponents(dir).join("\n")).toMatch(/frame-lint|Submit/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("validates custom type families and relaxed 3-file connected bundles while rejecting undefined tokens", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "ds-comp-connected-"));
    try {
      mkdirSync(path.join(dir, "skills/unslop-ui"), { recursive: true });
      mkdirSync(path.join(dir, "design-system/components/action-button"), { recursive: true });
      writeFileSync(
        path.join(dir, "skills/unslop-ui/SKILL.md"),
        readFileSync(path.join(root, "skills/unslop-ui/SKILL.md"), "utf8"),
      );
      writeFileSync(
        path.join(dir, "design-system/tokens.css"),
        `:root {\n  --brand-bg: #ffffff;\n  --brand-fg: #111827;\n  --font-body: "Geist", sans-serif;\n}\n`,
      );
      writeFileSync(
        path.join(dir, "DESIGN.md"),
        `# Design system\n\n## Allowed type families\n\n- Geist\n- IBM Plex Sans\n- sans-serif\n`,
      );
      writeFileSync(
        path.join(dir, "design-system/source.yaml"),
        `schemaVersion: "1"\nmode: connected\nlibrary:\n  package: "@acme/ui"\n`,
      );
      const specPath = path.join(dir, "design-system/components/action-button/spec.yaml");
      writeFileSync(
        specPath,
        `title: Action Button\nanatomy:\n  root:\n    type: container\n    role: button\n  label:\n    type: text\nprops:\n  label:\n    type: string\n    nullable: false\ndefault:\n  layout:\n    - root:\n        - label\n  elements:\n    root:\n      styles:\n        layoutMode: HORIZONTAL\n    label:\n      content:\n        $binding: "#/props/label"\n`,
      );
      writeFileSync(
        path.join(dir, "design-system/components/action-button/guidelines.yaml"),
        `meta:\n  concern: action-button\n  status: proposed\nbehavior:\n  - statement: "Use Action Button for explicit user actions."\n    level: should\n`,
      );
      writeFileSync(
        path.join(dir, "design-system/components/action-button/description.md"),
        `# Action Button\n\nConnected component from @acme/ui.\n`,
      );

      expect(validateDesignSystemComponents(dir)).toEqual([]);
      const loaded = loadDesignSystemComponents(dir);
      expect(loaded).toHaveLength(1);
      expect(loaded[0]?.html).toBeUndefined();
      expect(loaded[0]?.css).toBeUndefined();

      writeFileSync(
        specPath,
        `title: Action Button\nanatomy:\n  root:\n    type: container\n    role: button\ndefault:\n  layout:\n    - root\n  elements:\n    root:\n      styles:\n        backgroundColor:\n          $token: --missing-token\n          $type: color\n`,
      );
      expect(validateDesignSystemComponents(dir).join("\n")).toMatch(/--missing-token.*not defined/);

      // Path traversal in guidelines checks[].to is rejected
      writeFileSync(
        path.join(dir, "design-system/components/action-button/guidelines.yaml"),
        `meta:\n  concern: action-button\n  status: proposed\nbehavior:\n  - statement: "Escape test."\n    level: should\n    checks:\n      - to: "../../../../etc/passwd"\n`,
      );
      expect(validateDesignSystemComponents(dir).join("\n")).toMatch(/must stay inside the repository/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
