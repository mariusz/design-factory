#!/usr/bin/env node
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parse } from "yaml";

import { validateDesignPickFile } from "../canvas/design-pick.ts";
import { frameLintFindings, loadFrameLintSources, parseInspectFrame } from "../canvas/frame-lint.ts";
import { runDelivery } from "../delivery/budget.ts";
import { loadDesignSystemComponents, validateDesignSystemComponents } from "../design-system/components.ts";
import { isLocalSkeletonMode } from "../design-system/source.ts";
import { validateFactory } from "../factory/validate.ts";
import { lintRepo } from "../lint.ts";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");

export type EvalResult = {
  readonly id: string;
  readonly name: string;
  readonly passed: boolean;
  readonly summary: string;
  readonly details: readonly string[];
};

export type EvalSuiteReport = {
  readonly passed: number;
  readonly total: number;
  readonly allPassed: boolean;
  readonly results: readonly EvalResult[];
};

function read(root: string, relativePath: string): string {
  return readFileSync(path.join(root, relativePath), "utf8");
}

function loadResolvedDesignSystemCss(root: string): {
  readonly css: string;
  readonly missingImports: readonly string[];
} {
  const dsDir = path.join(root, "design-system");
  const entryCss = read(root, "design-system/design-system.css");
  const missingImports: string[] = [];
  const importPattern = /^\s*@import\s+(?:url\(\s*)?["']([^"']+)["']\s*\)?\s*;\s*$/gm;

  const css = entryCss.replace(importPattern, (_match, specifier: string) => {
    const resolved = path.resolve(dsDir, specifier);
    const relativeToDs = path.relative(dsDir, resolved);
    if (relativeToDs.startsWith("..") || path.isAbsolute(relativeToDs) || !existsSync(resolved)) {
      missingImports.push(specifier);
      return "";
    }
    return readFileSync(resolved, "utf8");
  });

  return { css, missingImports };
}

function evalSlopFilterRejectsRound1(root: string): EvalResult {
  const sources = loadFrameLintSources(root);
  const html = read(root, "tools/canvas/fixtures/dashboard/round-1-slop.html");
  const inspect = parseInspectFrame(
    read(root, "tools/canvas/fixtures/dashboard/round-1-slop.inspect.json"),
  );
  const findings = frameLintFindings({ html, inspect, sources });
  const combined = findings.map((item) => `${item.rule}: ${item.message}`).join("\n");

  const expectedChecks: readonly [string, RegExp][] = [
    ["Inter font", /\bInter\b/i],
    ["gradient / gradient text", /gradient/i],
    ["pure #000000", /#000000/i],
    ["pure #ffffff", /#ffffff/i],
    ["side stripe", /border-left|stripe/i],
    ["uppercase eyebrow", /uppercase|eyebrow/i],
    ["vague Submit button", /Submit/i],
    ["hype copy", /Supercharge/i],
    ["hard-coded token value", /--surface-raised|--radius|--accent/i],
  ];

  const missing = expectedChecks
    .filter(([, pattern]) => !pattern.test(combined))
    .map(([label]) => `missed expected slop signal: ${label}`);

  return {
    id: "slop-filter-rejects-round-1",
    name: "Slop filter rejects Round 1 dashboard frame",
    passed: findings.length > 0 && missing.length === 0,
    summary: `${findings.length} slop findings caught (${expectedChecks.length - missing.length}/${expectedChecks.length} expected signals)`,
    details: missing,
  };
}

function evalSlopFilterPassesRound2(root: string): EvalResult {
  const sources = loadFrameLintSources(root);
  const html = read(root, "tools/canvas/fixtures/dashboard/round-2-picked.html");
  const inspect = parseInspectFrame(
    read(root, "tools/canvas/fixtures/dashboard/round-2-picked.inspect.json"),
  );
  const findings = frameLintFindings({ html, inspect, sources });

  return {
    id: "slop-filter-passes-round-2",
    name: "Slop filter accepts clean Round 2B dashboard frame",
    passed: findings.length === 0,
    summary: findings.length === 0 ? "0 findings (clean pass)" : `${findings.length} unexpected findings`,
    details: findings.map((item) => `${item.rule}: ${item.message}`),
  };
}

function evalPickRecordContract(root: string): EvalResult {
  const tokensCss = read(root, "design-system/tokens.css");
  const pickPath = path.join(root, "specs/design-picks/dashboard.yaml");
  const validFindings = validateDesignPickFile(pickPath, { root, tokensCss });
  const details: string[] = [...validFindings];

  const tempDir = mkdtempSync(path.join(tmpdir(), "factory-eval-pick-"));
  try {
    const rawPick = readFileSync(pickPath, "utf8");
    const draftPath = path.join(tempDir, "dashboard.yaml");
    writeFileSync(draftPath, rawPick.replace("approvalStatus: approved", "approvalStatus: draft"));
    const draftFindings = validateDesignPickFile(draftPath, { root, tokensCss });
    if (draftFindings.length === 0) {
      details.push("mutated draft pick record unexpectedly passed validation");
    }

    const badTokenPath = path.join(tempDir, "dashboard-bad-token.yaml");
    writeFileSync(badTokenPath, rawPick.replace("- --accent", "- --undefined-token"));
    const badTokenFindings = validateDesignPickFile(badTokenPath, { root, tokensCss });
    if (badTokenFindings.length === 0) {
      details.push("mutated undefined-token pick record unexpectedly passed validation");
    }
  } finally {
    rmSync(tempDir, { recursive: true, force: true });
  }

  return {
    id: "pick-record-contract",
    name: "Pick record accepts approved dashboard & rejects mutations",
    passed: details.length === 0,
    summary: details.length === 0 ? "approved pick valid; draft & bad-token mutations rejected" : `${details.length} contract failures`,
    details,
  };
}

function evalBuiltScreenCompliance(root: string): EvalResult {
  const sources = loadFrameLintSources(root);
  const html = read(root, "example/dashboard.html");
  const { css: dsCss, missingImports } = loadResolvedDesignSystemCss(root);
  const pickYaml: unknown = parse(read(root, "specs/design-picks/dashboard.yaml"));
  const rawTokens =
    pickYaml !== null && typeof pickYaml === "object" && "tokens" in pickYaml
      ? pickYaml.tokens
      : undefined;
  const declaredTokens = Array.isArray(rawTokens)
    ? rawTokens.filter((item): item is string => typeof item === "string")
    : [];

  const details: string[] = missingImports.map(
    (specifier) => `design-system.css @import target not found: ${specifier}`,
  );

  // Lint built screen + design system CSS together against frame-lint rules
  const syntheticInspect = parseInspectFrame(
    JSON.stringify({
      design: {
        colors: [],
        backgrounds: [],
        fonts: [...sources.allowedFamilies],
        fontSizes: [],
        radii: [],
        shadows: [],
        cssVariables: {},
      },
    }),
  );

  const combinedForLint = `${html}\n<style>\n${dsCss}\n</style>`;
  const lintFindings = frameLintFindings({
    html: combinedForLint,
    inspect: syntheticInspect,
    sources,
  });
  for (const item of lintFindings) {
    details.push(`frame-lint ${item.rule}: ${item.message}`);
  }

  // Ensure design-system.css contains zero hard-coded hex colors
  const hexInDs = [...dsCss.matchAll(/#[0-9a-f]{3,8}\b/gi)].map((m) => m[0]);
  if (hexInDs.length > 0) {
    details.push(`design-system.css contains hard-coded hex colors: ${hexInDs.join(", ")}`);
  }

  // Verify every token declared in specs/design-picks/dashboard.yaml is actually consumed
  const combinedSource = `${html}\n${dsCss}`;
  const unusedTokens = declaredTokens.filter((token) => !combinedSource.includes(`var(${token})`));
  if (unusedTokens.length > 0) {
    details.push(`declared pick tokens not used in built screen/CSS: ${unusedTokens.join(", ")}`);
  }

  const usedCount = declaredTokens.length - unusedTokens.length;

  return {
    id: "built-screen-token-and-lint-compliance",
    name: "Built dashboard & design-system.css pass lint with 100% token coverage",
    passed: details.length === 0,
    summary:
      details.length === 0
        ? `0 lint findings, 0 raw hex in design-system.css, ${usedCount}/${declaredTokens.length} picked tokens used`
        : `${details.length} compliance failures`,
    details,
  };
}

function evalBuiltScreenSpecContract(root: string): EvalResult {
  const html = read(root, "example/dashboard.html");
  const { css: dsCss } = loadResolvedDesignSystemCss(root);
  const details: string[] = [];

  const h1Matches = [...html.matchAll(/<h1\b[^>]*>([\s\S]*?)<\/h1>/gi)];
  if (h1Matches.length !== 1) {
    details.push(`expected exactly 1 <h1>, found ${h1Matches.length}`);
  }
  if (!/<main\b/.test(html)) {
    details.push("missing <main> landmark");
  }
  if (!html.includes('href="../design-system/tokens.css"') || !html.includes('href="../design-system/design-system.css"')) {
    details.push("dashboard must link both ../design-system/tokens.css and ../design-system/design-system.css");
  }

  const kpiCount = [...html.matchAll(/class="ds-kpi-value"/g)].length;
  if (kpiCount !== 4) {
    details.push(`expected 4 KPI readouts per spec, found ${kpiCount}`);
  }

  const colHeaders = [...html.matchAll(/<th\b[^>]*scope="col"/g)].length;
  if (colHeaders < 6) {
    details.push(`expected 6 <th scope="col"> table headers, found ${colHeaders}`);
  }

  const filterButtons = [...html.matchAll(/data-filter="(all|shipped|repaired|stopped)"/g)].length;
  if (filterButtons !== 4) {
    details.push(`expected 4 status filter buttons (all/shipped/repaired/stopped), found ${filterButtons}`);
  }

  const barRows = [...html.matchAll(/class="ds-bar-row"/g)].length;
  if (barRows !== 7) {
    details.push(`expected 7 daily outcome bar rows, found ${barRows}`);
  }

  if (!html.includes("Export CSV")) {
    details.push("missing primary action button 'Export CSV'");
  }

  if (!dsCss.includes("font-variant-numeric: tabular-nums")) {
    details.push("design-system.css missing tabular-nums for numeric readouts");
  }

  return {
    id: "built-screen-spec-contract",
    name: "Built dashboard satisfies specs/pages/dashboard.md & a11y structure",
    passed: details.length === 0,
    summary:
      details.length === 0
        ? "1 h1, 4 KPIs, 6 col headers, 4 filters, 7-day bars, tabular-nums"
        : `${details.length} spec contract gaps`,
    details,
  };
}

function evalDeliveryGuardrails(): EvalResult {
  const details: string[] = [];

  const clean = runDelivery([
    { type: "human_pick" },
    { type: "review_ready" },
    { type: "verify_pass" },
    { type: "ship_done" },
  ]);
  if (clean.stage !== "shipped" || clean.repairsUsed !== 0) {
    details.push(`clean run failed: ${JSON.stringify(clean)}`);
  }

  const repaired = runDelivery([
    { type: "human_pick" },
    { type: "review_ready" },
    { type: "verify_fail", reason: "defect" },
    { type: "repair_done" },
    { type: "review_ready" },
    { type: "verify_pass" },
    { type: "ship_done" },
  ]);
  if (repaired.stage !== "shipped" || repaired.repairsUsed !== 1) {
    details.push(`single-repair recovery failed: ${JSON.stringify(repaired)}`);
  }

  const stopped = runDelivery([
    { type: "human_pick" },
    { type: "review_changes" },
    { type: "repair_done" },
    { type: "review_ready" },
    { type: "verify_fail", reason: "defect" },
  ]);
  if (stopped.stage !== "stopped" || stopped.repairsUsed !== 1) {
    details.push(`second-failure hard stop failed: ${JSON.stringify(stopped)}`);
  }

  const staleFrame = runDelivery([
    { type: "human_pick" },
    { type: "review_ready" },
    { type: "frame_changed_after_approval" },
  ]);
  if (staleFrame.stage !== "human-pick" || staleFrame.repairsUsed !== 0) {
    details.push(`post-approval frame edit routing failed: ${JSON.stringify(staleFrame)}`);
  }

  return {
    id: "delivery-guardrails",
    name: "One-repair delivery budget & stale-frame gate hold",
    passed: details.length === 0,
    summary:
      details.length === 0
        ? "4/4 delivery state-machine scenarios passed"
        : `${details.length} guardrail failures`,
    details,
  };
}

function evalFactoryAndPrivacyGate(root: string): EvalResult {
  const factoryFindings = validateFactory(root);
  const lintFindings = lintRepo(root);
  const details = [
    ...factoryFindings.map((item) => `factory: ${item}`),
    ...lintFindings.map((item) => `lint: ${item}`),
  ];

  return {
    id: "factory-blueprint-and-privacy-gate",
    name: "Open Factory schemas & repo privacy/vendor lint pass",
    passed: details.length === 0,
    summary: details.length === 0 ? "0 schema findings, 0 privacy/vendor findings" : `${details.length} gate failures`,
    details,
  };
}

function evalDesignSystemKit(root: string): EvalResult {
  const sources = loadFrameLintSources(root);
  const { css: dsCss, missingImports } = loadResolvedDesignSystemCss(root);
  const kitPages = [
    "design-system/components.html",
    "design-system/layouts/dashboard-split.html",
    "design-system/layouts/sidebar-workspace.html",
    "design-system/layouts/settings-form.html",
    "design-system/layouts/detail-drawer.html",
  ];
  const syntheticInspect = parseInspectFrame(
    JSON.stringify({
      design: {
        colors: [],
        backgrounds: [],
        fonts: [...sources.allowedFamilies],
        fontSizes: [],
        radii: [],
        shadows: [],
        cssVariables: {},
      },
    }),
  );

  const details: string[] = missingImports.map(
    (specifier) => `design-system.css @import target not found: ${specifier}`,
  );

  for (const pagePath of kitPages) {
    const html = read(root, pagePath);
    const findings = frameLintFindings({
      html: `${html}\n<style>\n${dsCss}\n</style>`,
      inspect: syntheticInspect,
      sources,
    });
    for (const item of findings) {
      details.push(`${pagePath} (${item.rule}): ${item.message}`);
    }
    const h1Count = [...html.matchAll(/<h1\b[^>]*>/gi)].length;
    if (h1Count !== 1) {
      details.push(`${pagePath}: expected 1 <h1>, found ${h1Count}`);
    }
    if (!/<main\b/.test(html)) {
      details.push(`${pagePath}: missing <main> landmark`);
    }
    if (!html.includes("tokens.css") || !html.includes("design-system.css")) {
      details.push(`${pagePath}: must link tokens.css and design-system.css`);
    }
  }

  const componentFindings = validateDesignSystemComponents(root);
  const componentCount = loadDesignSystemComponents(root).length;
  for (const item of componentFindings) {
    details.push(item);
  }

  return {
    id: "design-system-kit-compliance",
    name: "Base component bundles (Spectacular spec + guidelines, html, css, md) & 4 layouts pass checks",
    passed: details.length === 0,
    summary:
      details.length === 0
        ? `${componentCount} component bundles + ${kitPages.length} kit pages clean (0 lint/schema findings)`
        : `${details.length} kit compliance failures`,
    details,
  };
}

function evalActiveDesignSystemComponents(root: string): EvalResult {
  const details = validateDesignSystemComponents(root);
  const componentCount = details.length === 0 ? loadDesignSystemComponents(root).length : 0;

  return {
    id: "active-design-system-components",
    name: "Onboarded design system component bundles pass Spectacular & token validation",
    passed: details.length === 0,
    summary:
      details.length === 0
        ? `${componentCount} component bundles clean (0 lint/schema findings)`
        : `${details.length} component validation failures`,
    details,
  };
}

export function runFactoryEvals(root: string = ROOT): EvalSuiteReport {
  const results: EvalResult[] = isLocalSkeletonMode(root)
    ? [
        evalSlopFilterRejectsRound1(root),
        evalSlopFilterPassesRound2(root),
        evalPickRecordContract(root),
        evalBuiltScreenCompliance(root),
        evalBuiltScreenSpecContract(root),
        evalDesignSystemKit(root),
        evalDeliveryGuardrails(),
        evalFactoryAndPrivacyGate(root),
      ]
    : [
        evalActiveDesignSystemComponents(root),
        evalDeliveryGuardrails(),
        evalFactoryAndPrivacyGate(root),
      ];

  const passed = results.filter((item) => item.passed).length;
  return {
    passed,
    total: results.length,
    allPassed: passed === results.length,
    results,
  };
}

export function formatEvalScorecard(report: EvalSuiteReport): string {
  const lines: string[] = [
    "Open Design Factory — Proof-of-Concept Eval Scorecard",
    "=====================================================",
    "",
  ];

  for (const item of report.results) {
    const status = item.passed ? "PASS" : "FAIL";
    lines.push(`[${status}] ${item.name}`);
    lines.push(`       ${item.summary}`);
    for (const detail of item.details) {
      lines.push(`       - ${detail}`);
    }
  }

  lines.push("");
  lines.push(`Score: ${report.passed}/${report.total} passed`);
  return lines.join("\n");
}

function main() {
  const report = runFactoryEvals(ROOT);
  const output = formatEvalScorecard(report);

  if (report.allPassed) {
    console.log(output);
    return;
  }

  console.error(output);
  process.exit(1);
}

const entry = process.argv[1];
const isMain =
  entry !== undefined && realpathSync(entry) === realpathSync(fileURLToPath(import.meta.url));

if (isMain) {
  main();
}
