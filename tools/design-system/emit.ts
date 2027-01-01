import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { stringify } from "yaml";

import { lintRepo, loadPrivatePatterns } from "../lint.ts";
import { validateDesignSystemComponents } from "./components.ts";
import type { DesignSystemIR, IRComponent } from "./ir.ts";
import {
  type DesignSystemSource,
  loadDesignSystemSource,
  SOURCE_MANIFEST_PATH,
} from "./source.ts";

const CSS_START = "/* design-system:managed:start */";
const CSS_END = "/* design-system:managed:end */";

const MD_START = "<!-- design-system:managed:start -->";
const MD_END = "<!-- design-system:managed:end -->";

const GENERIC_FAMILIES = [
  "sans-serif",
  "serif",
  "monospace",
  "system-ui",
  "ui-sans-serif",
  "ui-serif",
  "ui-monospace",
] as const;

export type EmitOptions = {
  readonly pruneOrphans?: boolean;
};

export type EmitPlan = {
  readonly creates: readonly string[];
  readonly updates: readonly string[];
  readonly preserves: readonly string[];
  readonly orphans: readonly string[];
  readonly removals: readonly string[];
  readonly conflicts: readonly string[];
  readonly notices: readonly string[];
  readonly writes: ReadonlyMap<string, string>;
  readonly deleteFiles: readonly string[];
  readonly deleteDirs: readonly string[];
};

export type EmitApplyResult = {
  readonly applied: boolean;
  readonly plan: EmitPlan;
  readonly findings: readonly string[];
};

function assertSafeRelativePath(root: string, relativePath: string): string {
  if (path.isAbsolute(relativePath) || relativePath.includes("..")) {
    throw new Error(`Unsafe target path: ${relativePath}`);
  }
  const resolvedRoot = path.resolve(root);
  const resolvedTarget = path.resolve(root, relativePath);
  if (resolvedTarget !== resolvedRoot && !resolvedTarget.startsWith(`${resolvedRoot}${path.sep}`)) {
    throw new Error(`Path escapes workspace root: ${relativePath}`);
  }
  return resolvedTarget;
}

function replaceManagedRegion(
  existing: string,
  managedBlock: string,
  startMarker: string,
  endMarker: string,
): string {
  const startIdx = existing.indexOf(startMarker);
  const endIdx = existing.indexOf(endMarker);

  if (startIdx !== -1 && endIdx !== -1 && endIdx > startIdx) {
    const before = existing.slice(0, startIdx);
    const after = existing.slice(endIdx + endMarker.length);
    return `${before}${startMarker}\n${managedBlock}\n${endMarker}${after}`;
  }

  const trimmed = existing.trimEnd();
  if (trimmed.length === 0) {
    return `${startMarker}\n${managedBlock}\n${endMarker}\n`;
  }
  return `${trimmed}\n\n${startMarker}\n${managedBlock}\n${endMarker}\n`;
}

export function mergeTokensCss(existingTokensCss: string, ir: DesignSystemIR): string {
  const tokenEntries = Object.entries(ir.tokens).sort(([a], [b]) => a.localeCompare(b));
  const modeEntries = Object.entries(ir.modes ?? {}).sort(([a], [b]) => a.localeCompare(b));

  if (tokenEntries.length === 0 && modeEntries.length === 0) {
    return existingTokensCss;
  }

  const blocks: string[] = [];

  if (tokenEntries.length > 0) {
    const lines = tokenEntries.map(([name, value]) => `  ${name}: ${value};`);
    blocks.push(`:root {\n${lines.join("\n")}\n}`);
  }

  for (const [modeName, modeTokens] of modeEntries) {
    const sorted = Object.entries(modeTokens).sort(([a], [b]) => a.localeCompare(b));
    if (sorted.length === 0) continue;
    const lines = sorted.map(([name, value]) => `  ${name}: ${value};`);
    blocks.push(`[data-theme="${modeName}"] {\n${lines.join("\n")}\n}`);
  }

  return replaceManagedRegion(existingTokensCss, blocks.join("\n\n"), CSS_START, CSS_END);
}

function paletteContainsHex(ir: DesignSystemIR, targetHex: "#000000" | "#ffffff"): boolean {
  const shortHex = targetHex === "#000000" ? "#000" : "#fff";
  const allValues = [
    ...Object.values(ir.tokens),
    ...Object.values(ir.modes ?? {}).flatMap((modeMap) => Object.values(modeMap)),
  ];

  return allValues.some((value) => {
    const normalized = value.trim().toLowerCase();
    return normalized === targetHex || normalized === shortHex;
  });
}

export function mergeDesignMd(
  existingDesignMd: string,
  ir: DesignSystemIR,
): { readonly content: string; readonly conflicts: string[] } {
  const conflicts: string[] = [];
  let next = existingDesignMd;

  const hasPureWhite = paletteContainsHex(ir, "#ffffff");
  const hasPureBlack = paletteContainsHex(ir, "#000000");

  if (hasPureWhite || hasPureBlack) {
    const lines = next.split("\n");
    const updatedLines = lines.map((line) => {
      const lower = line.toLowerCase();
      if (
        (hasPureWhite && lower.includes("#ffffff")) ||
        (hasPureBlack && lower.includes("#000000"))
      ) {
        if (/\b(?:never|no|avoid|reject(?:ed)?|forbid(?:den)?|disallow(?:ed)?|don't|do not)\b/i.test(line)) {
          conflicts.push(
            `Adjusted DESIGN.md guardrail because imported tokens use ${[
              hasPureBlack ? "#000000" : null,
              hasPureWhite ? "#ffffff" : null,
            ]
              .filter(Boolean)
              .join(" and ")}`,
          );
          return "- Paint grounds and surfaces using semantic tokens from `tokens.css` rather than raw hex literals.";
        }
      }
      return line;
    });
    next = updatedLines.join("\n");
  }

  if (ir.typeFamilies.length === 0) {
    return { content: next, conflicts };
  }

  const dedupedFamilies: string[] = [];
  const seen = new Set<string>();
  for (const family of [...ir.typeFamilies, ...GENERIC_FAMILIES]) {
    const key = family.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    dedupedFamilies.push(family);
  }

  const managedBullets = dedupedFamilies.map((family) => `- ${family}`).join("\n");
  const managedSection = `${MD_START}\n${managedBullets}\n${MD_END}`;

  const headingRegex = /^## Allowed type families\s*$/m;
  const headingMatch = headingRegex.exec(next);

  if (headingMatch === null) {
    const trimmed = next.trimEnd();
    return {
      content: `${trimmed}\n\n## Allowed type families\n\n${managedSection}\n`,
      conflicts,
    };
  }

  const sectionStart = headingMatch.index + headingMatch[0].length;
  const rest = next.slice(sectionStart);
  const nextHeadingMatch = /\n##\s+/.exec(rest);
  const sectionEnd = nextHeadingMatch === null ? next.length : sectionStart + nextHeadingMatch.index;
  const sectionBody = next.slice(sectionStart, sectionEnd);

  let updatedSectionBody: string;
  if (sectionBody.includes(MD_START) && sectionBody.includes(MD_END)) {
    updatedSectionBody = replaceManagedRegion(sectionBody, managedBullets, MD_START, MD_END);
  } else {
    const trailingProse = sectionBody
      .split("\n")
      .filter((line) => !/^\s*[-*]\s+/.test(line))
      .join("\n")
      .trim();
    updatedSectionBody =
      trailingProse.length > 0
        ? `\n\n${managedSection}\n\n${trailingProse}\n`
        : `\n\n${managedSection}\n`;
  }

  return {
    content: `${next.slice(0, sectionStart)}${updatedSectionBody}${next.slice(sectionEnd)}`,
    conflicts,
  };
}

export function mergeSourceManifest(
  existing: DesignSystemSource | null,
  ir: DesignSystemIR,
): DesignSystemSource {
  const hasIncomingTokens = Object.keys(ir.tokens).length > 0 || Object.keys(ir.modes ?? {}).length > 0;
  const hasIncomingComponents = ir.components.length > 0;
  const preserveExistingComponents = !hasIncomingComponents;
  const componentsOnlyImport = !hasIncomingTokens && hasIncomingComponents;

  const nextMode =
    preserveExistingComponents && existing?.mode === "connected"
      ? "connected"
      : ir.mode;

  const nextTokens = componentsOnlyImport
    ? existing?.tokens
    : (ir.source.tokens ?? existing?.tokens);

  const nextComponents = preserveExistingComponents
    ? existing?.components
    : (ir.source.components ?? existing?.components);

  const nextLibrary = preserveExistingComponents
    ? existing?.library
    : nextMode === "connected"
      ? (ir.source.library ?? existing?.library)
      : undefined;

  return {
    schemaVersion: "1",
    mode: nextMode,
    ...(nextTokens !== undefined ? { tokens: nextTokens } : {}),
    ...(nextComponents !== undefined ? { components: nextComponents } : {}),
    ...(nextLibrary !== undefined ? { library: nextLibrary } : {}),
  };
}

function buildComponentSpec(component: IRComponent): Record<string, unknown> {
  const styles: Record<string, unknown> = {
    layoutMode: "HORIZONTAL",
  };

  if (component.tokenRefs !== undefined) {
    for (const [propName, ref] of Object.entries(component.tokenRefs)) {
      styles[propName] = {
        $token: ref.token,
        $type: ref.type,
      };
    }
  }

  const rootAnatomy: Record<string, unknown> = {
    type: "container",
    ...(component.role !== undefined ? { role: component.role } : {}),
  };

  const spec: Record<string, unknown> = {
    title: component.title,
    anatomy: {
      root: rootAnatomy,
    },
    default: {
      layout: ["root"],
      elements: {
        root: {
          styles,
        },
      },
    },
  };

  if (component.variants !== undefined && component.variants.length > 0) {
    spec.props = {
      variant: {
        type: "string",
        default: component.variants[0],
        enum: [...new Set(component.variants)],
      },
    };
  }

  return spec;
}

function buildDefaultGuidelines(component: IRComponent): Record<string, unknown> {
  const statement =
    component.exportName !== undefined && component.importPath !== undefined
      ? `Import ${component.exportName} from ${component.importPath} instead of duplicating its markup.`
      : `Use ${component.title} consistently with the onboarded design system tokens and anatomy.`;

  return {
    meta: {
      concern: component.slug,
      status: "proposed",
    },
    behavior: [
      {
        statement,
        level: "should",
      },
    ],
  };
}

function buildDefaultDescription(component: IRComponent): string {
  const lines = [`# ${component.title}`, ""];

  if (component.description !== undefined) {
    lines.push(component.description, "");
  } else if (component.exportName !== undefined && component.importPath !== undefined) {
    lines.push(`Connected component exported as \`${component.exportName}\` from \`${component.importPath}\`.`, "");
  } else {
    lines.push(`Onboarded component contract for ${component.title}.`, "");
  }

  if (component.variants !== undefined && component.variants.length > 0) {
    lines.push("## Variants", "");
    for (const variant of component.variants) {
      lines.push(`- ${variant}`);
    }
    lines.push("");
  }

  return `${lines.join("\n").trimEnd()}\n`;
}

function escapeMarkdownCell(value: string): string {
  return value.replaceAll("|", "\\|");
}

function mergeDesignSystemReadme(
  existingReadme: string,
  componentRows: readonly { readonly slug: string; readonly title: string; readonly category: string }[],
): string {
  if (componentRows.length === 0) return existingReadme;

  const sorted = [...componentRows].sort((a, b) => a.slug.localeCompare(b.slug));
  const tableLines = [
    "| Component | Folder | Category |",
    "| --- | --- | --- |",
    ...sorted.map(
      (row) =>
        `| ${escapeMarkdownCell(row.title)} | [\`components/${row.slug}/\`](components/${row.slug}/description.md) | ${escapeMarkdownCell(row.category)} |`,
    ),
  ];

  return replaceManagedRegion(existingReadme, tableLines.join("\n"), MD_START, MD_END);
}

function listExistingComponentSlugs(root: string): string[] {
  const dir = path.join(root, "design-system/components");
  if (!existsSync(dir)) return [];

  return readdirSync(dir, { withFileTypes: true })
    .filter((entry) => !entry.name.startsWith(".") && !entry.isSymbolicLink() && entry.isDirectory())
    .map((entry) => entry.name)
    .sort();
}

export function planDesignSystemEmit(
  root: string,
  ir: DesignSystemIR,
  options: EmitOptions = {},
): EmitPlan {
  const creates: string[] = [];
  const updates: string[] = [];
  const preserves: string[] = [];
  const orphans: string[] = [];
  const removals: string[] = [];
  const conflicts: string[] = [];
  const notices: string[] = [...(ir.warnings ?? [])];
  const writes = new Map<string, string>();
  const deleteFiles: string[] = [];
  const deleteDirs: string[] = [];

  const recordWrite = (relPath: string, nextContent: string) => {
    const absPath = assertSafeRelativePath(root, relPath);
    if (!existsSync(absPath)) {
      creates.push(relPath);
      writes.set(relPath, nextContent);
      return;
    }
    const prev = readFileSync(absPath, "utf8");
    if (prev === nextContent) {
      preserves.push(relPath);
      return;
    }
    updates.push(relPath);
    writes.set(relPath, nextContent);
  };

  // 1. design-system/source.yaml
  const existingSource = loadDesignSystemSource(root);
  const nextSource = mergeSourceManifest(existingSource, ir);
  recordWrite(SOURCE_MANIFEST_PATH, stringify(nextSource));

  // 2. tokens.css
  const tokensPath = path.join(root, "tokens.css");
  const existingTokens = existsSync(tokensPath) ? readFileSync(tokensPath, "utf8") : "";
  const nextTokens = mergeTokensCss(existingTokens, ir);
  recordWrite("tokens.css", nextTokens);

  // 3. DESIGN.md
  const designMdPath = path.join(root, "DESIGN.md");
  const existingDesignMd = existsSync(designMdPath) ? readFileSync(designMdPath, "utf8") : "# Design system\n";
  const mergedDesign = mergeDesignMd(existingDesignMd, ir);
  conflicts.push(...mergedDesign.conflicts);
  recordWrite("DESIGN.md", mergedDesign.content);

  // 4. Component bundles
  const incomingSlugs = new Set(ir.components.map((c) => c.slug));
  const existingSlugs = listExistingComponentSlugs(root);

  for (const component of ir.components) {
    const base = `design-system/components/${component.slug}`;
    recordWrite(`${base}/spec.yaml`, stringify(buildComponentSpec(component)));

    const guidelinesRel = `${base}/guidelines.yaml`;
    if (existsSync(path.join(root, guidelinesRel))) {
      preserves.push(guidelinesRel);
    } else {
      recordWrite(guidelinesRel, stringify(buildDefaultGuidelines(component)));
    }

    const descRel = `${base}/description.md`;
    if (existsSync(path.join(root, descRel))) {
      preserves.push(descRel);
    } else {
      recordWrite(descRel, buildDefaultDescription(component));
    }

    if (ir.mode === "connected") {
      for (const staleName of ["component.html", "component.css"] as const) {
        const staleRel = `${base}/${staleName}`;
        if (existsSync(path.join(root, staleRel))) {
          deleteFiles.push(staleRel);
          removals.push(staleRel);
        }
      }
    } else {
      if (component.html !== undefined) {
        recordWrite(`${base}/component.html`, `${component.html.trimEnd()}\n`);
      }
      if (component.css !== undefined) {
        recordWrite(`${base}/component.css`, `${component.css.trimEnd()}\n`);
      }
    }
  }

  // 5. Orphan handling (only prune when incoming IR carries a components concern)
  if (ir.components.length === 0) {
    if (options.pruneOrphans) {
      notices.push(
        "Skipped --prune-orphans because this import carries tokens only and no components concern.",
      );
    }
  } else {
    for (const slug of existingSlugs) {
      if (incomingSlugs.has(slug)) continue;
      const relDir = `design-system/components/${slug}`;
      if (options.pruneOrphans) {
        deleteDirs.push(relDir);
        removals.push(relDir);
      } else {
        orphans.push(relDir);
      }
    }
  }

  // 6. design-system/README.md managed component index
  if (ir.components.length > 0) {
    const readmePath = path.join(root, "design-system/README.md");
    const existingReadme = existsSync(readmePath) ? readFileSync(readmePath, "utf8") : "# Design system\n";
    const rows = ir.components.map((c) => ({
      slug: c.slug,
      title: c.title,
      category: c.category ?? (ir.mode === "connected" ? "connected" : "imported"),
    }));
    recordWrite("design-system/README.md", mergeDesignSystemReadme(existingReadme, rows));
  }

  return {
    creates: creates.sort(),
    updates: updates.sort(),
    preserves: preserves.sort(),
    orphans: orphans.sort(),
    removals: removals.sort(),
    conflicts,
    notices,
    writes,
    deleteFiles: deleteFiles.sort(),
    deleteDirs: deleteDirs.sort(),
  };
}

function stageWorkspaceForValidation(root: string, plan: EmitPlan): string {
  const stagedRoot = mkdtempSync(path.join(tmpdir(), "ds-emit-stage-"));

  for (const rel of ["tokens.css", "DESIGN.md", "skills/unslop-ui/SKILL.md"] as const) {
    const src = path.join(root, rel);
    if (!existsSync(src)) continue;
    const dst = path.join(stagedRoot, rel);
    mkdirSync(path.dirname(dst), { recursive: true });
    cpSync(src, dst);
  }

  const dsDir = path.join(root, "design-system");
  if (existsSync(dsDir)) {
    cpSync(dsDir, path.join(stagedRoot, "design-system"), { recursive: true });
  }

  for (const relDir of plan.deleteDirs) {
    rmSync(assertSafeRelativePath(stagedRoot, relDir), { recursive: true, force: true });
  }
  for (const relFile of plan.deleteFiles) {
    rmSync(assertSafeRelativePath(stagedRoot, relFile), { force: true });
  }
  for (const [relPath, content] of plan.writes) {
    const target = assertSafeRelativePath(stagedRoot, relPath);
    mkdirSync(path.dirname(target), { recursive: true });
    writeFileSync(target, content, "utf8");
  }

  return stagedRoot;
}

export function applyDesignSystemEmit(
  root: string,
  ir: DesignSystemIR,
  options: EmitOptions = {},
): EmitApplyResult {
  const plan = planDesignSystemEmit(root, ir, options);
  const stagedRoot = stageWorkspaceForValidation(root, plan);

  try {
    const componentFindings = validateDesignSystemComponents(stagedRoot, { repoRoot: root });
    const privatePatterns = loadPrivatePatterns(root);
    const lintFindings = lintRepo(stagedRoot, {
      env: privatePatterns.length > 0 ? { PRIVATE_PATTERNS: privatePatterns.join(",") } : {},
    });

    const findings = [...componentFindings, ...lintFindings];
    if (findings.length > 0) {
      return { applied: false, plan, findings };
    }

    for (const relDir of plan.deleteDirs) {
      rmSync(assertSafeRelativePath(root, relDir), { recursive: true, force: true });
    }
    for (const relFile of plan.deleteFiles) {
      rmSync(assertSafeRelativePath(root, relFile), { force: true });
    }
    for (const [relPath, content] of plan.writes) {
      const target = assertSafeRelativePath(root, relPath);
      mkdirSync(path.dirname(target), { recursive: true });
      writeFileSync(target, content, "utf8");
    }

    return { applied: true, plan, findings: [] };
  } finally {
    rmSync(stagedRoot, { recursive: true, force: true });
  }
}
