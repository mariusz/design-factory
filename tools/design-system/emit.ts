import {
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { parse, stringify } from "yaml";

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

  // Reject any symlinked ancestor or target inside the workspace
  const segments = relativePath.split("/").filter((s) => s.length > 0);
  let cursor = resolvedRoot;
  for (const segment of segments) {
    cursor = path.join(cursor, segment);
    if (existsSync(cursor) && lstatSync(cursor).isSymbolicLink()) {
      throw new Error(`Refusing to traverse or write through symlink: ${relativePath}`);
    }
  }

  return resolvedTarget;
}

function assertNoSymlinksInTree(dirPath: string): void {
  if (!existsSync(dirPath)) return;
  if (lstatSync(dirPath).isSymbolicLink()) {
    throw new Error(`Refusing to stage symlinked path: ${dirPath}`);
  }
  for (const entry of readdirSync(dirPath, { withFileTypes: true })) {
    const full = path.join(dirPath, entry.name);
    if (entry.isSymbolicLink()) {
      throw new Error(`Refusing to stage symlinked path: ${full}`);
    }
    if (entry.isDirectory()) {
      assertNoSymlinksInTree(full);
    }
  }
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
    const guardrailsHeading = /^## Guardrails\s*$/m.exec(next);
    if (guardrailsHeading !== null) {
      const gStart = guardrailsHeading.index + guardrailsHeading[0].length;
      const gRest = next.slice(gStart);
      const gNext = /\n##\s+/.exec(gRest);
      const gEnd = gNext === null ? next.length : gStart + gNext.index;
      const gBody = next.slice(gStart, gEnd);

      const updatedBody = gBody
        .split("\n")
        .map((line) => {
          const lower = line.toLowerCase();
          const negative = /\b(?:never|no|avoid|reject(?:ed)?|forbid(?:den)?|disallow(?:ed)?|don't|do not)\b/i;
          if (!negative.test(line)) return line;

          const mentionsBlack = lower.includes("#000000");
          const mentionsWhite = lower.includes("#ffffff");

          if ((hasPureWhite && mentionsWhite) || (hasPureBlack && mentionsBlack)) {
            if (mentionsBlack && mentionsWhite && !(hasPureBlack && hasPureWhite)) {
              const kept = hasPureWhite ? "#000000" : "#ffffff";
              const allowed = hasPureWhite ? "#ffffff" : "#000000";
              conflicts.push(
                `Adjusted DESIGN.md guardrail to allow ${allowed} (present in imported tokens) while keeping ${kept} rejected`,
              );
              return `- Never use pure \`${kept}\`. Paint grounds with semantic tokens from \`tokens.css\`.`;
            }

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
          return line;
        })
        .join("\n");

      next = `${next.slice(0, gStart)}${updatedBody}${next.slice(gEnd)}`;
    }
  }

  for (const family of ir.typeFamilies) {
    if (family.toLowerCase() === "inter") {
      conflicts.push(
        "Imported type family \"Inter\" matches a default unslop-ui needle; DESIGN.md Allowed type families takes precedence in frame-lint.",
      );
    }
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

function buildComponentSpec(
  component: IRComponent,
  existingRawYaml?: string,
): Record<string, unknown> {
  if (existingRawYaml !== undefined) {
    try {
      const parsed = parse(existingRawYaml);
      if (parsed !== null && typeof parsed === "object" && !Array.isArray(parsed)) {
        const merged = structuredClone(parsed) as Record<string, unknown>;
        merged.title = component.title;

        if (component.tokenRefs !== undefined && Object.keys(component.tokenRefs).length > 0) {
          const def = (merged.default ?? {}) as Record<string, unknown>;
          const elements = (def.elements ?? {}) as Record<string, unknown>;
          const rootEl = (elements.root ?? {}) as Record<string, unknown>;
          const styles = (rootEl.styles ?? { layoutMode: "HORIZONTAL" }) as Record<string, unknown>;
          for (const [propName, ref] of Object.entries(component.tokenRefs)) {
            styles[propName] = { $token: ref.token, $type: ref.type };
          }
          rootEl.styles = styles;
          elements.root = rootEl;
          def.elements = elements;
          merged.default = def;
        }

        if (component.variants !== undefined && component.variants.length > 0) {
          const props = (merged.props ?? {}) as Record<string, unknown>;
          if (props.variant === undefined || typeof props.variant === "object") {
            props.variant = {
              type: "string",
              default: component.variants[0],
              enum: [...new Set(component.variants)],
            };
          }
          merged.props = props;
        }

        return merged;
      }
    } catch {
      // Fall through to fresh scaffold if existing YAML is unparseable
    }
  }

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
  const managedTable = tableLines.join("\n");

  if (existingReadme.includes(MD_START) && existingReadme.includes(MD_END)) {
    return replaceManagedRegion(existingReadme, managedTable, MD_START, MD_END);
  }

  // Replace the original skeleton table under "## Base component bundles" if present
  const tableMatch = /\| Component \| Folder \| Category \|\n\| --- \| --- \| --- \|\n(?:\|[^\n]+\n?)*/.exec(
    existingReadme,
  );
  if (tableMatch !== null) {
    const before = existingReadme.slice(0, tableMatch.index);
    const after = existingReadme.slice(tableMatch.index + tableMatch[0].length);
    return `${before}${MD_START}\n${managedTable}\n${MD_END}\n${after.replace(/^\n/, "")}`;
  }

  return replaceManagedRegion(existingReadme, managedTable, MD_START, MD_END);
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
    if (nextContent.includes("\0")) {
      throw new Error(`Generated content for ${relPath} contains a disallowed NUL byte`);
    }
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
    const specRel = `${base}/spec.yaml`;
    const existingSpecRaw = existsSync(path.join(root, specRel))
      ? readFileSync(path.join(root, specRel), "utf8")
      : undefined;
    recordWrite(specRel, stringify(buildComponentSpec(component, existingSpecRaw)));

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

  // 6. design-system/README.md managed component index (covers all surviving components)
  if (ir.components.length > 0) {
    const readmePath = path.join(root, "design-system/README.md");
    const existingReadme = existsSync(readmePath) ? readFileSync(readmePath, "utf8") : "# Design system\n";
    const rowMap = new Map<string, { readonly slug: string; readonly title: string; readonly category: string }>();

    for (const c of ir.components) {
      rowMap.set(c.slug, {
        slug: c.slug,
        title: c.title,
        category: c.category ?? (ir.mode === "connected" ? "connected" : "imported"),
      });
    }

    if (!options.pruneOrphans) {
      for (const slug of existingSlugs) {
        if (rowMap.has(slug)) continue;
        const specPath = path.join(root, "design-system/components", slug, "spec.yaml");
        let title = slug;
        if (existsSync(specPath)) {
          try {
            const parsed = parse(readFileSync(specPath, "utf8")) as { title?: unknown };
            if (typeof parsed?.title === "string" && parsed.title.trim().length > 0) {
              title = parsed.title.trim();
            }
          } catch {
            // Keep slug fallback
          }
        }
        rowMap.set(slug, { slug, title, category: "retained" });
      }
    }

    recordWrite("design-system/README.md", mergeDesignSystemReadme(existingReadme, [...rowMap.values()]));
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
    const src = assertSafeRelativePath(root, rel);
    if (!existsSync(src)) continue;
    const dst = path.join(stagedRoot, rel);
    mkdirSync(path.dirname(dst), { recursive: true });
    cpSync(src, dst, { dereference: false });
  }

  const dsDir = path.join(root, "design-system");
  if (existsSync(dsDir)) {
    assertNoSymlinksInTree(dsDir);
    cpSync(dsDir, path.join(stagedRoot, "design-system"), { recursive: true, dereference: false });
  }

  for (const relDir of plan.deleteDirs) {
    rmSync(assertSafeRelativePath(stagedRoot, relDir), { recursive: true, force: true });
  }
  for (const relFile of plan.deleteFiles) {
    rmSync(assertSafeRelativePath(stagedRoot, relFile), { force: true });
  }
  for (const [relPath, content] of plan.writes) {
    if (content.includes("\0")) {
      throw new Error(`Refusing to stage file containing NUL byte: ${relPath}`);
    }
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
  const backupRoot = mkdtempSync(path.join(tmpdir(), "ds-emit-backup-"));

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

    // Back up every target scheduled for deletion or overwrite so any mid-commit I/O error rolls back cleanly
    const backedUpDirs: string[] = [];
    const backedUpFiles: string[] = [];
    const createdFiles: string[] = [];

    for (const relDir of plan.deleteDirs) {
      const target = assertSafeRelativePath(root, relDir);
      if (existsSync(target)) {
        const backup = path.join(backupRoot, relDir);
        mkdirSync(path.dirname(backup), { recursive: true });
        cpSync(target, backup, { recursive: true, dereference: false });
        backedUpDirs.push(relDir);
      }
    }

    for (const relFile of [...plan.deleteFiles, ...plan.writes.keys()]) {
      const target = assertSafeRelativePath(root, relFile);
      if (existsSync(target) && !backedUpFiles.includes(relFile)) {
        const backup = path.join(backupRoot, relFile);
        mkdirSync(path.dirname(backup), { recursive: true });
        cpSync(target, backup, { dereference: false });
        backedUpFiles.push(relFile);
      }
    }

    try {
      for (const relDir of plan.deleteDirs) {
        rmSync(assertSafeRelativePath(root, relDir), { recursive: true, force: true });
      }
      for (const relFile of plan.deleteFiles) {
        rmSync(assertSafeRelativePath(root, relFile), { force: true });
      }
      for (const [relPath, content] of plan.writes) {
        const target = assertSafeRelativePath(root, relPath);
        const existed = existsSync(target);
        mkdirSync(path.dirname(target), { recursive: true });
        writeFileSync(target, content, "utf8");
        if (!existed) createdFiles.push(relPath);
      }
    } catch (commitError) {
      for (const relPath of createdFiles) {
        rmSync(path.join(root, relPath), { force: true });
      }
      for (const relDir of backedUpDirs) {
        const target = path.join(root, relDir);
        rmSync(target, { recursive: true, force: true });
        mkdirSync(path.dirname(target), { recursive: true });
        cpSync(path.join(backupRoot, relDir), target, { recursive: true, dereference: false });
      }
      for (const relFile of backedUpFiles) {
        const target = path.join(root, relFile);
        mkdirSync(path.dirname(target), { recursive: true });
        cpSync(path.join(backupRoot, relFile), target, { dereference: false });
      }
      throw commitError;
    }

    return { applied: true, plan, findings: [] };
  } finally {
    rmSync(stagedRoot, { recursive: true, force: true });
    rmSync(backupRoot, { recursive: true, force: true });
  }
}
