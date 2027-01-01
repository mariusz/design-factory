import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, rmSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { z } from "zod";

import { runFactoryEvals } from "../evals/factory-eval.ts";
import { lintRepo } from "../lint.ts";
import { validateDesignSystemComponents } from "./components.ts";
import { loadDesignSystemSource } from "./source.ts";
import { createSkeletonWorkspace } from "./test-skeleton.ts";

const root = fileURLToPath(new URL("../..", import.meta.url));

function copyRepo(prefix: string) {
  return createSkeletonWorkspace(prefix, { includeRepoShell: true });
}

function runSetup(args: string[]) {
  return spawnSync(process.execPath, ["--experimental-strip-types", "tools/design-system/setup.ts", ...args], {
    cwd: root,
    encoding: "utf8",
  });
}

describe("setup-design-system CLI", () => {
  it("runs Figma dry-run (zero writes) then --apply and passes validation", () => {
    const dir = copyRepo("ds-cli-figma-");
    try {
      const dtcg = path.join(root, "tools/design-system/fixtures/figma/dtcg-tokens.json");
      const dry = runSetup(["--source", "figma", "--input", dtcg, "--root", dir]);
      expect(dry.status).toBe(0);
      expect(dry.stdout).toMatch(/dry-run/i);
      expect(existsSync(path.join(dir, "design-system/source.yaml"))).toBe(false);

      const applied = runSetup(["--source", "figma", "--input", dtcg, "--root", dir, "--apply"]);
      expect(applied.status).toBe(0);
      expect(existsSync(path.join(dir, "design-system/source.yaml"))).toBe(true);
      expect(validateDesignSystemComponents(dir)).toEqual([]);
      expect(lintRepo(dir)).toEqual([]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }, 20_000);

  it("supports Storybook, connected library (--json), split-source Figma refresh, idempotency, and eval pass", () => {
    const dir = copyRepo("ds-cli-multi-");
    try {
      const sbDir = path.join(root, "tools/design-system/fixtures/storybook");
      const sbApply = runSetup(["--source", "storybook", "--storybook-dir", sbDir, "--root", dir, "--apply"]);
      expect(sbApply.status).toBe(0);
      expect(existsSync(path.join(dir, "design-system/components/alert-banner/spec.yaml"))).toBe(true);

      const libApply = runSetup([
        "--source",
        "library",
        "--library-path",
        "tools/design-system/fixtures/library",
        "--root",
        dir,
        "--apply",
        "--json",
      ]);
      expect(libApply.status).toBe(0);
      const libJson = z
        .object({ ok: z.boolean(), applied: z.boolean(), mode: z.string() })
        .parse(JSON.parse(libApply.stdout));
      expect(libJson.ok).toBe(true);
      expect(libJson.applied).toBe(true);
      expect(libJson.mode).toBe("connected");

      // Idempotent second run
      const second = runSetup([
        "--source",
        "library",
        "--library-path",
        "tools/design-system/fixtures/library",
        "--root",
        dir,
        "--apply",
        "--json",
      ]);
      expect(second.status).toBe(0);
      const secondJson = z
        .object({ plan: z.object({ creates: z.array(z.string()), updates: z.array(z.string()) }) })
        .parse(JSON.parse(second.stdout));
      expect(secondJson.plan.creates).toEqual([]);
      expect(secondJson.plan.updates).toEqual([]);

      // Split-source Figma token refresh preserves connected mode & library bindings
      const dtcg = path.join(root, "tools/design-system/fixtures/figma/dtcg-tokens.json");
      const refresh = runSetup(["--source", "figma", "--input", dtcg, "--root", dir, "--apply"]);
      expect(refresh.status).toBe(0);

      const source = loadDesignSystemSource(dir);
      expect(source?.mode).toBe("connected");
      expect(source?.tokens?.kind).toBe("figma");
      expect(source?.library?.components?.["status-pill"]?.exportName).toBe("StatusPill");

      // Gated factory evals pass on the onboarded workspace
      const evalReport = runFactoryEvals(dir);
      expect(evalReport.allPassed).toBe(true);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }, 20_000);

  it("exits 2 on invalid CLI usage or missing required flags and 1 on malformed input with zero writes", () => {
    const badSource = runSetup(["--source", "invalid"]);
    expect(badSource.status).toBe(2);

    const missingFigmaFlag = runSetup(["--source", "figma"]);
    expect(missingFigmaFlag.status).toBe(2);

    const missingLibraryFlag = runSetup(["--source", "library"]);
    expect(missingLibraryFlag.status).toBe(2);

    const dir = copyRepo("ds-cli-bad-");
    try {
      const beforeTokens = readFileSync(path.join(dir, "design-system/tokens.css"), "utf8");
      const malformed = runSetup([
        "--source",
        "figma",
        "--input",
        path.join(root, "package.json"),
        "--root",
        dir,
        "--apply",
      ]);
      expect(malformed.status).toBe(1);
      expect(readFileSync(path.join(dir, "design-system/tokens.css"), "utf8")).toBe(beforeTokens);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
