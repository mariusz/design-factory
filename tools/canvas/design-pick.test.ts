import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

import { validateDesignPickFile, validateDesignPickRecords } from "./design-pick.ts";
import { isLocalSkeletonMode } from "../design-system/source.ts";

const root = fileURLToPath(new URL("../..", import.meta.url));
const localSkeleton = isLocalSkeletonMode(root);

const tokensCss = readFileSync(path.join(root, "tokens.css"), "utf8");

const examplePath = path.join(root, "specs/design-picks/example.yaml");

describe("design pick records", () => {
  it.runIf(localSkeleton)("accepts the documented example", () => {
    expect(validateDesignPickFile(examplePath, { root, tokensCss })).toEqual([]);
  });

  it.runIf(localSkeleton)("accepts every committed pick record", () => {
    expect(validateDesignPickRecords(root, tokensCss)).toEqual([]);
  });

  it("rejects a malformed record", () => {
    const findings = validateDesignPickFile(
      path.join(root, "tools/canvas/fixtures/design-picks/malformed.yaml"),
      { root, tokensCss },
    );

    expect(findings.length).toBeGreaterThan(0);
    expect(findings.join("\n")).toMatch(/approvalStatus|draft/);
    expect(findings.join("\n")).toMatch(/spec/);
    expect(findings.join("\n")).toMatch(/token/);
    expect(findings.join("\n")).toMatch(/pickedWords/);
  });

  it("rejects a record whose file name is not the task slug", () => {
    const directory = mkdtempSync(path.join(tmpdir(), "design-pick-"));
    const badName = path.join(directory, "Example.yaml");

    writeFileSync(badName, readFileSync(examplePath, "utf8"));

    expect(validateDesignPickFile(badName, { root, tokensCss }).join("\n")).toMatch(/file name|slug/);
  });

  it("catches .yml files in specs/design-picks/ via validateDesignPickRecords", () => {
    const tempRoot = mkdtempSync(path.join(tmpdir(), "design-pick-root-"));
    const picksDir = path.join(tempRoot, "specs/design-picks");

    mkdirSync(picksDir, { recursive: true });
    writeFileSync(path.join(tempRoot, "specs/example.md"), "# Spec\n");
    writeFileSync(
      path.join(picksDir, "wrong-ext.yml"),
      readFileSync(examplePath, "utf8").replace("specs/pages/landing.md", "specs/example.md"),
    );

    const findings = validateDesignPickRecords(tempRoot, tokensCss);

    expect(findings.length).toBeGreaterThan(0);
    expect(findings.join("\n")).toMatch(/file name|yaml/i);
  });

  it("rejects spec paths outside specs/ or pointing to a directory", () => {
    const directory = mkdtempSync(path.join(tmpdir(), "design-pick-spec-"));
    const base = readFileSync(examplePath, "utf8");

    for (const badSpec of ["../package.json", "README.md", "specs/"]) {
      const filePath = path.join(directory, "example.yaml");

      writeFileSync(filePath, base.replace("specs/pages/landing.md", badSpec));
      const findings = validateDesignPickFile(filePath, { root, tokensCss });

      expect(findings.join("\n")).toMatch(/spec:/);
    }
  });

  it("rejects invalid token format without leading --", () => {
    const directory = mkdtempSync(path.join(tmpdir(), "design-pick-token-"));
    const filePath = path.join(directory, "example.yaml");
    const base = readFileSync(examplePath, "utf8");

    writeFileSync(filePath, base.replace("--surface", "surface"));
    const findings = validateDesignPickFile(filePath, { root, tokensCss });

    expect(findings.join("\n")).toMatch(/CSS custom property/);
  });
});
