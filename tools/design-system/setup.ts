#!/usr/bin/env node
import { realpathSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

import { loadFigmaDesignSystem } from "./adapters/figma.ts";
import { loadConnectedLibraryDesignSystem } from "./adapters/library.ts";
import { loadStorybookDesignSystem } from "./adapters/storybook.ts";
import { applyDesignSystemEmit, type EmitPlan, planDesignSystemEmit } from "./emit.ts";
import type { DesignSystemIR } from "./ir.ts";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");

type SourceKind = "figma" | "storybook" | "library";

function usage(): string {
  return [
    "Usage: node --experimental-strip-types tools/design-system/setup.ts --source <figma|storybook|library> [options]",
    "",
    "Sources:",
    "  --source figma      --input <dtcg-or-variables-or-ir.json> | --file-key <key> [--figma-mode <name>]",
    "  --source storybook  --storybook-dir <dir> | --storybook-url <url> [--tokens <css-or-json>]",
    "  --source library    --package <pkg> | --library-path <repo-rel-dir> [--tokens <css-or-json>] [--components A,B] [--components-only]",
    "",
    "Options:",
    "  --dry-run           Preview planned changes without writing files (default)",
    "  --apply             Stage, validate, and apply changes to the workspace",
    "  --prune-orphans     Remove unreferenced component directories when importing components",
    "  --root <dir>        Target workspace root (defaults to repository root)",
    "  --json              Emit machine-readable JSON output",
  ].join("\n");
}

function formatPlanText(plan: EmitPlan, applied: boolean): string {
  const lines: string[] = [
    applied ? "Design system onboarding applied." : "Design system onboarding dry-run (no files modified).",
  ];

  const section = (label: string, items: readonly string[]) => {
    if (items.length === 0) return;
    lines.push("", `${label} (${items.length}):`);
    for (const item of items) lines.push(`  - ${item}`);
  };

  section("Create", plan.creates);
  section("Update", plan.updates);
  section("Remove", plan.removals);
  section("Orphans (retained; pass --prune-orphans to remove)", plan.orphans);
  section("Preserve", plan.preserves);
  section("Guardrail adjustments / conflicts", plan.conflicts);
  section("Notices", plan.notices);

  if (!applied) {
    lines.push("", "Re-run with --apply to stage, validate, and write these changes.");
  }

  return lines.join("\n");
}

function serializePlan(plan: EmitPlan) {
  return {
    creates: plan.creates,
    updates: plan.updates,
    preserves: plan.preserves,
    orphans: plan.orphans,
    removals: plan.removals,
    conflicts: plan.conflicts,
    notices: plan.notices,
  };
}

async function main(): Promise<void> {
  let values: {
    source?: string;
    input?: string;
    "file-key"?: string;
    "figma-mode"?: string;
    mode?: string;
    "storybook-dir"?: string;
    "storybook-url"?: string;
    tokens?: string;
    package?: string;
    "library-path"?: string;
    components?: string;
    "components-only"?: boolean;
    root?: string;
    "dry-run"?: boolean;
    apply?: boolean;
    "prune-orphans"?: boolean;
    json?: boolean;
    help?: boolean;
  };

  try {
    const parsed = parseArgs({
      options: {
        source: { type: "string" },
        input: { type: "string" },
        "file-key": { type: "string" },
        "figma-mode": { type: "string" },
        mode: { type: "string" },
        "storybook-dir": { type: "string" },
        "storybook-url": { type: "string" },
        tokens: { type: "string" },
        package: { type: "string" },
        "library-path": { type: "string" },
        components: { type: "string" },
        "components-only": { type: "boolean" },
        root: { type: "string" },
        "dry-run": { type: "boolean" },
        apply: { type: "boolean" },
        "prune-orphans": { type: "boolean" },
        json: { type: "boolean" },
        help: { type: "boolean", short: "h" },
      },
      strict: true,
    });
    values = parsed.values;
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    console.error(usage());
    process.exit(2);
  }

  if (values.help) {
    console.log(usage());
    return;
  }

  const source = values.source as SourceKind | undefined;
  if (source !== "figma" && source !== "storybook" && source !== "library") {
    console.error(`Invalid or missing --source "${values.source ?? ""}". Expected figma, storybook, or library.`);
    console.error(usage());
    process.exit(2);
  }

  if (source === "figma" && values.input === undefined && values["file-key"] === undefined) {
    console.error("Figma source requires either --input <file.json> or --file-key <figmaFileKey>.");
    console.error(usage());
    process.exit(2);
  }
  if (source === "storybook" && values["storybook-dir"] === undefined && values["storybook-url"] === undefined) {
    console.error("Storybook source requires either --storybook-dir <dir> or --storybook-url <url>.");
    console.error(usage());
    process.exit(2);
  }
  if (source === "library" && values.package === undefined && values["library-path"] === undefined) {
    console.error("Library source requires either --package <name> or --library-path <repo-relative-dir>.");
    console.error(usage());
    process.exit(2);
  }

  const targetRoot = values.root !== undefined ? path.resolve(values.root) : ROOT;
  const shouldApply = values.apply === true && values["dry-run"] !== true;
  const pruneOrphans = values["prune-orphans"] === true;
  const jsonOutput = values.json === true;

  let ir: DesignSystemIR;
  try {
    if (source === "figma") {
      const figmaMode = values["figma-mode"] ?? values.mode;
      ir = await loadFigmaDesignSystem({
        ...(values.input !== undefined ? { inputPath: path.resolve(values.input) } : {}),
        ...(values["file-key"] !== undefined ? { fileKey: values["file-key"] } : {}),
        ...(figmaMode !== undefined ? { figmaMode } : {}),
        root: targetRoot,
      });
    } else if (source === "storybook") {
      ir = await loadStorybookDesignSystem({
        ...(values["storybook-dir"] !== undefined ? { storybookDir: path.resolve(values["storybook-dir"]) } : {}),
        ...(values["storybook-url"] !== undefined ? { storybookUrl: values["storybook-url"] } : {}),
        ...(values.tokens !== undefined ? { tokensPath: path.resolve(values.tokens) } : {}),
        root: targetRoot,
      });
    } else {
      const explicitComponents = values.components
        ?.split(",")
        .map((s) => s.trim())
        .filter((s) => s.length > 0);
      ir = loadConnectedLibraryDesignSystem({
        root: targetRoot,
        ...(values.package !== undefined ? { packageName: values.package } : {}),
        ...(values["library-path"] !== undefined ? { libraryPath: values["library-path"] } : {}),
        ...(values.tokens !== undefined ? { tokensPath: values.tokens } : {}),
        ...(explicitComponents !== undefined && explicitComponents.length > 0
          ? { components: explicitComponents }
          : {}),
        ...(values["components-only"] === true ? { componentsOnly: true } : {}),
      });
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (jsonOutput) {
      console.error(JSON.stringify({ ok: false, error: message }, null, 2));
    } else {
      console.error(`Error: ${message}`);
    }
    process.exit(1);
  }

  try {
    if (!shouldApply) {
      const plan = planDesignSystemEmit(targetRoot, ir, { pruneOrphans });
      if (jsonOutput) {
        console.log(JSON.stringify({ ok: true, applied: false, mode: plan.mode, plan: serializePlan(plan) }, null, 2));
      } else {
        console.log(formatPlanText(plan, false));
      }
      return;
    }

    const result = applyDesignSystemEmit(targetRoot, ir, { pruneOrphans });
    if (!result.applied) {
      if (jsonOutput) {
        console.error(
          JSON.stringify(
            { ok: false, applied: false, findings: result.findings, plan: serializePlan(result.plan) },
            null,
            2,
          ),
        );
      } else {
        console.error("Staged validation failed; zero workspace files were modified:");
        for (const finding of result.findings) {
          console.error(`  - ${finding}`);
        }
      }
      process.exit(1);
    }

    if (jsonOutput) {
      console.log(
        JSON.stringify({ ok: true, applied: true, mode: result.plan.mode, plan: serializePlan(result.plan) }, null, 2),
      );
    } else {
      console.log(formatPlanText(result.plan, true));
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (jsonOutput) {
      console.error(JSON.stringify({ ok: false, error: message }, null, 2));
    } else {
      console.error(`Error: ${message}`);
    }
    process.exit(1);
  }
}

const entry = process.argv[1];
const isMain =
  entry !== undefined && realpathSync(entry) === realpathSync(fileURLToPath(import.meta.url));

if (isMain) {
  await main();
}
