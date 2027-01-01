import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

import { isLocalSkeletonMode } from "../design-system/source.ts";
import { formatEvalScorecard, runFactoryEvals } from "./factory-eval.ts";

const root = fileURLToPath(new URL("../..", import.meta.url));
const localSkeleton = isLocalSkeletonMode(root);

describe("factory proof-of-concept evals", () => {
  it("passes every end-to-end eval on the repository", () => {
    const report = runFactoryEvals(root);

    if (localSkeleton) {
      expect(report.total).toBe(8);
    } else {
      expect(report.total).toBe(3);
    }

    for (const result of report.results) {
      expect(result.passed, `${result.id}: ${result.details.join("; ")}`).toBe(true);
    }
    expect(report.allPassed).toBe(true);

    const scorecard = formatEvalScorecard(report);
    expect(scorecard).toContain(`Score: ${report.total}/${report.total} passed`);
  });

  it("gates skeleton dashboard evals when design-system/source.yaml is in connected mode", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "factory-eval-connected-"));
    try {
      cpSync(root, dir, {
        recursive: true,
        filter: (source) => !source.includes(`${path.sep}node_modules`) && !source.includes(`${path.sep}.git`),
      });
      rmSync(path.join(dir, "design-system/components"), { recursive: true, force: true });
      mkdirSync(path.join(dir, "design-system/components/pill"), { recursive: true });
      writeFileSync(
        path.join(dir, "design-system/tokens.css"),
        `:root {\n  --brand-accent: #1d4ed8;\n  --font-body: "Inter", sans-serif;\n}\n`,
      );
      writeFileSync(
        path.join(dir, "DESIGN.md"),
        `# Design system\n\n## Allowed type families\n\n- Inter\n- sans-serif\n`,
      );
      writeFileSync(
        path.join(dir, "design-system/source.yaml"),
        `schemaVersion: "1"\nmode: connected\nlibrary:\n  package: "@acme/ui"\n`,
      );
      writeFileSync(
        path.join(dir, "design-system/components/pill/spec.yaml"),
        `title: Pill\nanatomy:\n  root:\n    type: container\n    role: status\ndefault:\n  layout:\n    - root\n  elements:\n    root:\n      styles:\n        backgroundColor:\n          $token: --brand-accent\n          $type: color\n`,
      );
      writeFileSync(
        path.join(dir, "design-system/components/pill/guidelines.yaml"),
        `meta:\n  concern: pill\n  status: proposed\nbehavior:\n  - statement: "Use Pill for compact status tags."\n    level: should\n`,
      );
      writeFileSync(
        path.join(dir, "design-system/components/pill/description.md"),
        `# Pill\n\nConnected status pill.\n`,
      );

      const report = runFactoryEvals(dir);
      expect(report.total).toBe(3);
      for (const result of report.results) {
        expect(result.passed, `${result.id}: ${result.details.join("; ")}`).toBe(true);
      }
      expect(report.allPassed).toBe(true);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
