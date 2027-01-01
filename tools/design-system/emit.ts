import { createHash, randomBytes } from "node:crypto";
import {
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmdirSync,
  rmSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { parse, stringify } from "yaml";

import { validateDesignPickRecords } from "../canvas/design-pick.ts";
import { designRejectsHex } from "../canvas/frame-lint.ts";
import { lintRepo, loadPrivatePatterns } from "../lint.ts";
import { validateDesignSystemComponents } from "./components.ts";
import { type DesignSystemIR, type IRComponent, isRecord } from "./ir.ts";
import {
  type DesignSystemSource,
  loadDesignSystemSource,
  SOURCE_MANIFEST_PATH,
} from "./source.ts";
import {
  extractRootTokenMap,
  validateAssetUrls,
  validateCssTokenReferences,
} from "./tokens.ts";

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
  readonly mode: "local" | "imported" | "connected";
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

const BUNDLE_FILE_NAMES = new Set([
  "spec.yaml",
  "guidelines.yaml",
  "description.md",
  "component.html",
  "component.css",
]);

const SKELETON_BUNDLE_FILE_HASHES: Readonly<Record<string, string>> = {
  "design-system/components/badge/spec.yaml": "1b6f26f7e6db37c501667402065630b551e0e3bf6ac21e4bfc25f99fe3777a73",
  "design-system/components/badge/guidelines.yaml": "a4dc4e375790e8dce7a34a866a5b525b9e26aac5ef57d44d8d00a5bad57a18e6",
  "design-system/components/badge/description.md": "fb60e111ae6b4f1d74a5c77b64aee02777b709d06af3a01fbc6f516e7f22335d",
  "design-system/components/badge/component.html": "7cceeb33aa7480233391b6806f0e150c7acb50ab9f9c8688830b4d2c0b4490bd",
  "design-system/components/badge/component.css": "181c4f4d446ae6412a87ad94821c270e4d69724f6fab3168fa19062d755f2ab6",
  "design-system/components/button/spec.yaml": "5eea3ba798625f4811959881e41a5f30aba366036c5c6c5959018c95fc4c0bc4",
  "design-system/components/button/guidelines.yaml": "c139acb016f3d2b4fd94cee023db59d88c42d8218d400e8b14cc2c70c4eab3e0",
  "design-system/components/button/description.md": "ce258e279c0e0cfa0879da41f2b64f2589fb0ae28c2621680963109935a9edda",
  "design-system/components/button/component.html": "24d46f0b7b6338eda189690ca142c6a9f24b0fa18da2e62e8b3642039c48e23a",
  "design-system/components/button/component.css": "949430c0b2a03461594f4299f0f8d251c55e2cd1e85b53f2be453eb02a1ce335",
  "design-system/components/data-table/spec.yaml": "4f8abbe9462b3b1442181488ccc44457c13891191d6946a8a88b94cb00895a47",
  "design-system/components/data-table/guidelines.yaml": "037a4803c3acf2d80011720397392870d3035eab4231261bdca1c010a175322d",
  "design-system/components/data-table/description.md": "d34fa6e7aa5927b79153f4aa8c1c84bbf68b2866af03feb1959e70a87d120710",
  "design-system/components/data-table/component.html": "9dd91ed2cac74cf30a15984df445f43f406868cfb0762fd873be05774a1ec9fb",
  "design-system/components/data-table/component.css": "6a9c349bc130e568ee856817c3dab54ef1e1404587e0aaab2e35454c8b4b782c",
  "design-system/components/empty-state/spec.yaml": "5fcb9863ced391a6886fa9e2eb92cecb2648d3de20518b6268b2708e88a48ad1",
  "design-system/components/empty-state/guidelines.yaml": "6010a691c1864628137b3801caa40663368efdf5b8a36040abc8bc67e397ea2a",
  "design-system/components/empty-state/description.md": "7bd1c670ae9ddd9eb8cf57ae1e89a8b10116964a7312046ea688afb121c89358",
  "design-system/components/empty-state/component.html": "274aaf4eaad41767a534cb60019f53f7e13ecd74d85f8b9bc464b8bd6d00b60b",
  "design-system/components/empty-state/component.css": "5007fa970ca5cd35deba183d51dca742a0d117a01c33514653df2e958354b6b7",
  "design-system/components/form-control/spec.yaml": "64f340bc8e3c264f4b8230292d7e39760b651622cc4d37d314ae3685b0c24f12",
  "design-system/components/form-control/guidelines.yaml": "e4d474b3d211177c909f91519b4885c741b3da248ba2c32986d6c951d6b460fa",
  "design-system/components/form-control/description.md": "3732f5a887bd71553aa400e5e032f3adca671565b9a84fb7a023482b6af4972b",
  "design-system/components/form-control/component.html": "64bfe643aad5061a28c9da8384c2551fbe5e7f5052f4b4925e4bbd915d60a233",
  "design-system/components/form-control/component.css": "abfce2d80fbfd1d4689eb5b8dc905adceccab47fb054a0c96fdfa9c44eb92b9e",
  "design-system/components/notice/spec.yaml": "19e505cff4ffdf6d4c4b7e475968b1e71b55e20a83a8798465f9af1432114c8f",
  "design-system/components/notice/guidelines.yaml": "6d7f848d3512d82f3a3e8fa5b160016fb344fc2c8a331349eea39485ffa2c1cf",
  "design-system/components/notice/description.md": "b50e2280e28341f1ec579ce9530a6588a2a31f63829cbfa586bb3f5d8f777bd5",
  "design-system/components/notice/component.html": "d6b2a0244475ec8d9793372dd474e39005acabc7207addbad09bad2cb82cbe11",
  "design-system/components/notice/component.css": "f1658000adc9327b770548b2f66f4df670d71339185a6daa03aa497eba938529",
  "design-system/components/outcome-bars/spec.yaml": "795cf560755bf8b3d2fb722cfd2b028a78641b05b18f066ee23ae0c5423c196f",
  "design-system/components/outcome-bars/guidelines.yaml": "48a14dc8433fecd6edba64b26b31162f287b19da69fe63c749bb8986cf3e4acc",
  "design-system/components/outcome-bars/description.md": "af9dcace9dd6588d936567ceeaeea6666b7b6805382ad54cf0ec5a5c07014e36",
  "design-system/components/outcome-bars/component.html": "fd9ba7b9017fbecc7236b2589c4ee0083780871957326c1c343571cb744055a0",
  "design-system/components/outcome-bars/component.css": "443fd6d26936b23d957944150ca66a40dd8b492f13d55372e36ff3e26a88d56f",
  "design-system/components/panel-kpi/spec.yaml": "b06b511293680800f8883cfe5e734045723f12f86a0cd51ef15db6c84bc6e65f",
  "design-system/components/panel-kpi/guidelines.yaml": "a57af2d6785429620f4331fa9dbdee7b592bb97f04d0886b621bbf8c2863f311",
  "design-system/components/panel-kpi/description.md": "b171514e7f555ac067042e9979da03b386d4f799d001249b555a53248b566ebf",
  "design-system/components/panel-kpi/component.html": "c97f8737b5ae06868c212ce74b325b7334ac23cc78e584ac3f09f301d528bb1f",
  "design-system/components/panel-kpi/component.css": "5cf577a4ff590d597431fbe2e18a2bff27b278f9ebe152767707448c65088953",
};

function sha256Hex(content: string): string {
  return createHash("sha256").update(content, "utf8").digest("hex");
}

function isUnmodifiedSkeletonFile(relPath: string, content: string): boolean {
  const expectedHash = SKELETON_BUNDLE_FILE_HASHES[relPath];
  if (expectedHash === undefined) return false;
  return sha256Hex(content) === expectedHash;
}

function hasActualTokenValues(ir: DesignSystemIR): boolean {
  return (
    Object.keys(ir.tokens).length > 0 ||
    Object.values(ir.modes ?? {}).some((modeMap) => Object.keys(modeMap).length > 0)
  );
}

function validateTokenReferenceGraph(
  baseTokens: ReadonlyMap<string, string>,
  modeTokens: Readonly<Record<string, Readonly<Record<string, string>>>>,
): void {
  validateCssTokenReferences(baseTokens, ":root");
  for (const [modeName, overrides] of Object.entries(modeTokens)) {
    if (Object.keys(overrides).length === 0) continue;
    const mergedMode = new Map(baseTokens);
    for (const [k, v] of Object.entries(overrides)) {
      mergedMode.set(k, v);
    }
    validateCssTokenReferences(mergedMode, `mode "${modeName}"`);
  }
}

function lstatOrNull(targetPath: string) {
  return lstatSync(targetPath, { throwIfNoEntry: false }) ?? null;
}

function assertSafeRelativePath(root: string, relativePath: string): string {
  if (path.isAbsolute(relativePath) || relativePath.includes("..")) {
    throw new Error(`Unsafe target path: ${relativePath}`);
  }
  const resolvedRoot = path.resolve(root);
  const resolvedTarget = path.resolve(root, relativePath);
  if (resolvedTarget !== resolvedRoot && !resolvedTarget.startsWith(`${resolvedRoot}${path.sep}`)) {
    throw new Error(`Path escapes workspace root: ${relativePath}`);
  }

  // Reject any symlinked ancestor or target (including dangling symlinks)
  const segments = relativePath.split("/").filter((s) => s.length > 0);
  let cursor = resolvedRoot;
  for (const segment of segments) {
    cursor = path.join(cursor, segment);
    const stat = lstatOrNull(cursor);
    if (stat !== null && stat.isSymbolicLink()) {
      throw new Error(`Refusing to traverse or write through symlink: ${relativePath}`);
    }
  }

  return resolvedTarget;
}

function assertNoSymlinksInTree(dirPath: string): void {
  const stat = lstatOrNull(dirPath);
  if (stat === null) return;
  if (stat.isSymbolicLink()) {
    throw new Error(`Refusing to stage symlinked path: ${dirPath}`);
  }
  if (!stat.isDirectory()) return;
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

function assertOwnedBundleDirForPruning(
  root: string,
  relDir: string,
  existingSource: DesignSystemSource | null,
): void {
  const absDir = assertSafeRelativePath(root, relDir);
  const stat = lstatOrNull(absDir);
  if (stat === null || !stat.isDirectory()) return;

  for (const entry of readdirSync(absDir, { withFileTypes: true })) {
    if (entry.isSymbolicLink() || entry.isDirectory() || !BUNDLE_FILE_NAMES.has(entry.name)) {
      throw new Error(
        `Refusing to prune "${relDir}" because it contains unmanaged entry "${entry.name}". Remove it manually if intended.`,
      );
    }

    const fileRel = `${relDir}/${entry.name}`;
    const content = readFileSync(path.join(absDir, entry.name), "utf8");
    const hash = sha256Hex(content);
    const ownedSkeleton = isUnmodifiedSkeletonFile(fileRel, content);
    const ownedGenerated =
      entry.name === "component.html" || entry.name === "component.css"
        ? existingSource?.managedImplHashes?.[fileRel] === hash
        : existingSource?.managedScaffoldHashes?.[fileRel] === hash;

    if (!ownedSkeleton && !ownedGenerated) {
      throw new Error(
        `Refusing to prune "${relDir}" because "${entry.name}" is hand-authored or locally modified. Remove it manually if intended.`,
      );
    }
  }
}

function countOccurrences(haystack: string, needle: string): number {
  let count = 0;
  let pos = 0;
  while (true) {
    const idx = haystack.indexOf(needle, pos);
    if (idx === -1) break;
    count += 1;
    pos = idx + needle.length;
  }
  return count;
}

function replaceManagedRegion(
  existing: string,
  managedBlock: string,
  startMarker: string,
  endMarker: string,
): string {
  const startCount = countOccurrences(existing, startMarker);
  const endCount = countOccurrences(existing, endMarker);

  if (startCount === 0 && endCount === 0) {
    const trimmed = existing.trimEnd();
    if (trimmed.length === 0) {
      return `${startMarker}\n${managedBlock}\n${endMarker}\n`;
    }
    return `${trimmed}\n\n${startMarker}\n${managedBlock}\n${endMarker}\n`;
  }

  const startIdx = existing.indexOf(startMarker);
  const endIdx = existing.indexOf(endMarker);
  if (startCount !== 1 || endCount !== 1 || endIdx <= startIdx) {
    throw new Error(
      `Malformed managed markers (${startMarker} / ${endMarker}): expected either zero markers or one ordered start/end pair`,
    );
  }

  const before = existing.slice(0, startIdx);
  const after = existing.slice(endIdx + endMarker.length);
  return `${before}${startMarker}\n${managedBlock}\n${endMarker}${after}`;
}

export function mergeTokensCss(existingTokensCss: string, ir: DesignSystemIR): string {
  const tokenEntries = Object.entries(ir.tokens).sort(([a], [b]) => a.localeCompare(b));
  const modeEntries = Object.entries(ir.modes ?? {})
    .filter(([, modeTokens]) => Object.keys(modeTokens).length > 0)
    .sort(([a], [b]) => a.localeCompare(b));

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

      const recognizedSkeletonRule =
        /^\s*-\s+Never use pure\s+`?#(?:000000|ffffff)`?(?:\s+or\s+`?#(?:000000|ffffff)`?)?\.?\s*(?:Paint grounds with (?:semantic tokens(?:\s+from\s+`tokens\.css`)?|`--surface`,\s*`--surface-raised`,\s*and\s*`--surface-sunken`)\.)?\s*$/i;

      const updatedBody = gBody
        .split("\n")
        .map((line) => {
          const lower = line.toLowerCase();
          const negative = /\b(?:never|no|avoid|reject(?:ed)?|forbid(?:den)?|disallow(?:ed)?|don't|do not)\b/i;
          if (!negative.test(line)) return line;

          const mentionsBlack = lower.includes("#000000");
          const mentionsWhite = lower.includes("#ffffff");

          if ((hasPureWhite && mentionsWhite) || (hasPureBlack && mentionsBlack)) {
            if (!recognizedSkeletonRule.test(line)) {
              conflicts.push(
                `Custom DESIGN.md guardrail conflicts with imported pure ${[
                  hasPureBlack && mentionsBlack ? "#000000" : null,
                  hasPureWhite && mentionsWhite ? "#ffffff" : null,
                ]
                  .filter(Boolean)
                  .join(" and ")} token(s); left untouched for manual review: "${line.trim()}"`,
              );
              return line;
            }

            if (mentionsBlack && mentionsWhite && !(hasPureBlack && hasPureWhite)) {
              const kept = hasPureWhite ? "#000000" : "#ffffff";
              const allowed = hasPureWhite ? "#ffffff" : "#000000";
              conflicts.push(
                `Adjusted DESIGN.md guardrail to allow ${allowed} (present in imported tokens) while keeping ${kept} rejected`,
              );
              return `- Never use pure \`${kept}\`. Paint grounds with semantic tokens from \`design-system/tokens.css\`.`;
            }

            conflicts.push(
              `Adjusted DESIGN.md guardrail because imported tokens use ${[
                hasPureBlack ? "#000000" : null,
                hasPureWhite ? "#ffffff" : null,
              ]
                .filter(Boolean)
                .join(" and ")}`,
            );
            return "- Paint grounds and surfaces using semantic tokens from `design-system/tokens.css` rather than raw hex literals.";
          }
          return line;
        })
        .join("\n");

      next = `${next.slice(0, gStart)}${updatedBody}${next.slice(gEnd)}`;
    }

    // Also report any remaining active rejection (e.g. under ## Rejected looks) without editing custom prose
    if (hasPureWhite && designRejectsHex(next, "#ffffff")) {
      const alreadyNoted = conflicts.some((c) => c.includes("#ffffff") && c.includes("left untouched"));
      if (!alreadyNoted) {
        conflicts.push(
          "DESIGN.md still rejects pure #ffffff (for example under ## Rejected looks) while imported tokens use #ffffff; left custom prose untouched for manual review.",
        );
      }
    }
    if (hasPureBlack && designRejectsHex(next, "#000000")) {
      const alreadyNoted = conflicts.some((c) => c.includes("#000000") && c.includes("left untouched"));
      if (!alreadyNoted) {
        conflicts.push(
          "DESIGN.md still rejects pure #000000 (for example under ## Rejected looks) while imported tokens use #000000; left custom prose untouched for manual review.",
        );
      }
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
  if (sectionBody.includes(MD_START) || sectionBody.includes(MD_END)) {
    updatedSectionBody = replaceManagedRegion(sectionBody, managedBullets, MD_START, MD_END);
  } else {
    const trimmedBody = sectionBody.trim();
    updatedSectionBody =
      trimmedBody.length > 0
        ? `\n\n${trimmedBody}\n\n${managedSection}\n`
        : `\n\n${managedSection}\n`;
  }

  return {
    content: `${next.slice(0, sectionStart)}${updatedSectionBody}${next.slice(sectionEnd)}`,
    conflicts,
  };
}

export function isComponentSourceReplacement(
  existing: DesignSystemSource | null,
  ir: DesignSystemIR,
): boolean {
  if (ir.components.length === 0) return false;
  return (
    ir.mode === "connected" ||
    (existing?.components?.kind !== undefined &&
      ir.source.components?.kind !== undefined &&
      (existing.components.kind !== ir.source.components.kind ||
        (existing.components.ref !== undefined &&
          ir.source.components.ref !== undefined &&
          existing.components.ref !== ir.source.components.ref)))
  );
}

function mergeSourceManifest(
  existing: DesignSystemSource | null,
  ir: DesignSystemIR,
  options: {
    readonly prunedSlugs?: readonly string[];
    readonly preservedSpecSlugs?: ReadonlySet<string>;
    readonly deletedFiles?: readonly string[];
    readonly nextImplHashes?: Readonly<Record<string, string>>;
    readonly nextScaffoldHashes?: Readonly<Record<string, string>>;
  } = {},
): DesignSystemSource {
  const hasIncomingTokens = hasActualTokenValues(ir);
  const hasIncomingComponents = ir.components.length > 0;
  const preserveExistingComponents = !hasIncomingComponents;
  const isSourceReplacement = isComponentSourceReplacement(existing, ir);

  const nextMode =
    preserveExistingComponents && existing?.mode === "connected"
      ? "connected"
      : ir.mode;

  const nextTokens = !hasIncomingTokens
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

  const preservedSpecs = options.preservedSpecSlugs ?? new Set<string>();
  const nextManagedTokenRefs: Record<string, string[]> = {};
  const prunedSet = new Set(options.prunedSlugs ?? []);
  for (const [slug, keys] of Object.entries(existing?.managedTokenRefs ?? {})) {
    if (!prunedSet.has(slug) && keys.length > 0) {
      nextManagedTokenRefs[slug] = [...keys];
    }
  }
  for (const component of ir.components) {
    if (preservedSpecs.has(component.slug)) continue;
    if (component.tokenRefs !== undefined) {
      const keys = Object.keys(component.tokenRefs).sort();
      if (keys.length > 0) {
        nextManagedTokenRefs[component.slug] = keys;
      } else {
        delete nextManagedTokenRefs[component.slug];
      }
    } else if (isSourceReplacement) {
      delete nextManagedTokenRefs[component.slug];
    }
  }

  const nextManagedVariants: Record<string, string[]> = {};
  for (const [slug, variants] of Object.entries(existing?.managedVariants ?? {})) {
    if (!prunedSet.has(slug) && variants.length > 0) {
      nextManagedVariants[slug] = [...variants];
    }
  }
  for (const component of ir.components) {
    if (preservedSpecs.has(component.slug)) continue;
    if (component.variants !== undefined && component.variants.length > 0) {
      nextManagedVariants[component.slug] = [...new Set(component.variants)];
    } else if (component.variants !== undefined || isSourceReplacement) {
      delete nextManagedVariants[component.slug];
    }
  }

  const incomingStorybookSlugs = ir.source.storybookSlugs ?? {};
  const incomingSlugTargets = new Set(Object.values(incomingStorybookSlugs));
  const nextStorybookSlugs: Record<string, string> = {};
  for (const [titleKey, slug] of Object.entries(existing?.storybookSlugs ?? {})) {
    if (prunedSet.has(slug)) continue;
    // Retire legacy migrated keys that point to a slug now owned by a canonical incoming key
    if (incomingSlugTargets.has(slug) && !Object.hasOwn(incomingStorybookSlugs, titleKey)) {
      continue;
    }
    nextStorybookSlugs[titleKey] = slug;
  }
  for (const [titleKey, slug] of Object.entries(incomingStorybookSlugs)) {
    nextStorybookSlugs[titleKey] = slug;
  }

  const deletedFileSet = new Set(options.deletedFiles ?? []);
  const filterPrunedPaths = (map: Readonly<Record<string, string>>): Record<string, string> => {
    const out: Record<string, string> = {};
    for (const [relPath, hash] of Object.entries(map)) {
      if (deletedFileSet.has(relPath)) continue;
      const slugMatch = /^design-system\/components\/([^/]+)\//.exec(relPath);
      if (slugMatch?.[1] !== undefined && prunedSet.has(slugMatch[1])) continue;
      out[relPath] = hash;
    }
    return out;
  };

  const nextImplHashes = filterPrunedPaths({
    ...(existing?.managedImplHashes ?? {}),
    ...(options.nextImplHashes ?? {}),
  });
  const nextScaffoldHashes = filterPrunedPaths({
    ...(existing?.managedScaffoldHashes ?? {}),
    ...(options.nextScaffoldHashes ?? {}),
  });

  return {
    schemaVersion: "1",
    mode: nextMode,
    ...(nextTokens !== undefined ? { tokens: nextTokens } : {}),
    ...(nextComponents !== undefined ? { components: nextComponents } : {}),
    ...(nextLibrary !== undefined ? { library: nextLibrary } : {}),
    ...(Object.keys(nextManagedTokenRefs).length > 0
      ? { managedTokenRefs: nextManagedTokenRefs }
      : {}),
    ...(Object.keys(nextManagedVariants).length > 0
      ? { managedVariants: nextManagedVariants }
      : {}),
    ...(Object.keys(nextStorybookSlugs).length > 0
      ? { storybookSlugs: nextStorybookSlugs }
      : {}),
    ...(Object.keys(nextImplHashes).length > 0
      ? { managedImplHashes: nextImplHashes }
      : {}),
    ...(Object.keys(nextScaffoldHashes).length > 0
      ? { managedScaffoldHashes: nextScaffoldHashes }
      : {}),
  };
}

function asMutableRecord(value: unknown, fallback: Record<string, unknown> = {}): Record<string, unknown> {
  return isRecord(value) ? value : fallback;
}

function buildComponentSpec(
  component: IRComponent,
  existingRawYaml?: string,
  previouslyManagedTokenKeys?: readonly string[],
  clearManagedOnSourceChange = false,
  previouslyManagedVariants?: readonly string[],
): Record<string, unknown> {
  if (existingRawYaml !== undefined) {
    const parsed: unknown = parse(existingRawYaml);
    if (!isRecord(parsed)) {
      throw new Error(`Existing spec.yaml for "${component.slug}" is malformed and cannot be safely merged`);
    }
    const merged = parsed;
    merged["title"] = component.title;

    const anatomy = asMutableRecord(merged["anatomy"]);
    const rootAnatomy = asMutableRecord(anatomy["root"], { type: "container" });
    if (component.role !== undefined) {
      rootAnatomy["role"] = component.role;
    }
    anatomy["root"] = rootAnatomy;
    merged["anatomy"] = anatomy;

    if (
      component.tokenRefs !== undefined ||
      (clearManagedOnSourceChange && (previouslyManagedTokenKeys?.length ?? 0) > 0)
    ) {
      const def = asMutableRecord(merged["default"]);
      const elements = asMutableRecord(def["elements"]);
      const rootEl = asMutableRecord(elements["root"]);
      const styles = asMutableRecord(rootEl["styles"], { layoutMode: "HORIZONTAL" });
      const incomingRefs = component.tokenRefs ?? {};
      for (const oldKey of previouslyManagedTokenKeys ?? []) {
        if (!(oldKey in incomingRefs)) {
          delete styles[oldKey];
        }
      }
      for (const [propName, ref] of Object.entries(incomingRefs)) {
        styles[propName] = { $token: ref.token, $type: ref.type };
      }
      rootEl["styles"] = styles;
      elements["root"] = rootEl;
      def["elements"] = elements;
      merged["default"] = def;
    }

    if (component.variants !== undefined && component.variants.length > 0) {
      const props = asMutableRecord(merged["props"]);
      const existingVariant = asMutableRecord(props["variant"]);
      props["variant"] = {
        ...existingVariant,
        type: "string",
        default: component.variants[0],
        enum: [...new Set(component.variants)],
      };
      merged["props"] = props;
    } else if (
      (component.variants !== undefined || clearManagedOnSourceChange) &&
      previouslyManagedVariants !== undefined &&
      previouslyManagedVariants.length > 0 &&
      isRecord(merged["props"])
    ) {
      const props = merged["props"];
      const existingVariant = props["variant"];
      if (isRecord(existingVariant)) {
        const currentEnum = existingVariant["enum"];
        if (
          Array.isArray(currentEnum) &&
          currentEnum.length === previouslyManagedVariants.length &&
          currentEnum.every((v, i) => v === previouslyManagedVariants[i])
        ) {
          delete props["variant"];
          if (Object.keys(props).length === 0) {
            delete merged["props"];
          }
        }
      }
    }

    return merged;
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
    spec["props"] = {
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
      ? `Import ${component.exportName} from ${component.importPath} (see design-system/source.yaml for the active library binding) instead of duplicating its markup.`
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
    lines.push(
      `Connected component exported as \`${component.exportName}\` from \`${component.importPath}\` (active binding tracked in \`design-system/source.yaml\`).`,
      "",
    );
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

const PRISTINE_SKELETON_README_ROWS = new Set([
  "| Button | [`components/button/`](components/button/description.md) | action |",
  "| Status badge | [`components/badge/`](components/badge/description.md) | status |",
  "| KPI panel | [`components/panel-kpi/`](components/panel-kpi/description.md) | data-display |",
  "| Data table | [`components/data-table/`](components/data-table/description.md) | data-display |",
  "| Form control | [`components/form-control/`](components/form-control/description.md) | input |",
  "| Inline notice | [`components/notice/`](components/notice/description.md) | feedback |",
  "| Empty state | [`components/empty-state/`](components/empty-state/description.md) | feedback |",
  "| Stacked outcome bars | [`components/outcome-bars/`](components/outcome-bars/description.md) | data-display |",
]);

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

  if (existingReadme.includes(MD_START) || existingReadme.includes(MD_END)) {
    return replaceManagedRegion(existingReadme, managedTable, MD_START, MD_END);
  }

  // Replace the original skeleton table under "## Base component bundles" only if pristine
  const sectionHeading = /^## Base component bundles(?:\s*\([^)]*\))?\s*$/m.exec(existingReadme);
  if (sectionHeading !== null) {
    const sectionStart = sectionHeading.index + sectionHeading[0].length;
    const sectionRest = existingReadme.slice(sectionStart);
    const nextHeading = /\n##\s+/.exec(sectionRest);
    const sectionEnd = nextHeading === null ? existingReadme.length : sectionStart + nextHeading.index;
    const sectionBody = existingReadme.slice(sectionStart, sectionEnd);
    const tableMatch = /\| Component \| Folder \| Category \|\n\| --- \| --- \| --- \|\n(?:\|[^\n]+\n?)*/.exec(
      sectionBody,
    );
    if (tableMatch !== null) {
      const dataRows = tableMatch[0]
        .trim()
        .split("\n")
        .slice(2);
      const allSkeletonRows =
        dataRows.length > 0 &&
        dataRows.every((row) => PRISTINE_SKELETON_README_ROWS.has(row.trim()));
      if (allSkeletonRows) {
        const absStart = sectionStart + tableMatch.index;
        const absEnd = absStart + tableMatch[0].length;
        const before = existingReadme.slice(0, absStart);
        const after = existingReadme.slice(absEnd);
        return `${before}${MD_START}\n${managedTable}\n${MD_END}\n${after.replace(/^\n/, "")}`;
      }
    }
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

function planDesignSystemEmitInternal(
  root: string,
  ir: DesignSystemIR,
  options: EmitOptions = {},
): { readonly plan: EmitPlan; readonly readSnapshot: Map<string, string | null> } {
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
  const readSnapshot = new Map<string, string | null>();

  const readTracked = (relPath: string): string | undefined => {
    const absPath = assertSafeRelativePath(root, relPath);
    if (!existsSync(absPath)) {
      if (!readSnapshot.has(relPath)) readSnapshot.set(relPath, null);
      return undefined;
    }
    const content = readFileSync(absPath, "utf8");
    if (!readSnapshot.has(relPath)) readSnapshot.set(relPath, sha256Hex(content));
    return content;
  };

  const recordWrite = (relPath: string, nextContent: string) => {
    if (nextContent.includes("\0")) {
      throw new Error(`Generated content for ${relPath} contains a disallowed NUL byte`);
    }
    const prev = readTracked(relPath);
    if (prev === undefined) {
      creates.push(relPath);
      writes.set(relPath, nextContent);
      return;
    }
    if (prev === nextContent) {
      preserves.push(relPath);
      return;
    }
    updates.push(relPath);
    writes.set(relPath, nextContent);
  };

  // 1. Identify incoming & orphan slugs first so source.yaml can prune stale metadata
  const incomingSlugs = new Set(ir.components.map((c) => c.slug));
  const existingSlugs = listExistingComponentSlugs(root);
  const prunedSlugs: string[] = [];
  if (ir.components.length > 0 && options.pruneOrphans) {
    for (const slug of existingSlugs) {
      if (!incomingSlugs.has(slug)) {
        prunedSlugs.push(slug);
      }
    }
  }

  const existingSource = loadDesignSystemSource(root);
  const nextImplHashes: Record<string, string> = {};
  const nextScaffoldHashes: Record<string, string> = {};
  const preservedSpecSlugs = new Set<string>();

  // 2. design-system/tokens.css
  const existingTokens = readTracked("design-system/tokens.css") ?? "";
  const nextTokens = mergeTokensCss(existingTokens, ir);
  const tokensAssetError = validateAssetUrls(nextTokens);
  if (tokensAssetError !== null) {
    throw new Error(`Refusing to stage design-system/tokens.css: ${tokensAssetError}`);
  }
  if (hasActualTokenValues(ir)) {
    const mergedRootMap = extractRootTokenMap(nextTokens);
    validateTokenReferenceGraph(mergedRootMap, ir.modes ?? {});
  }
  recordWrite("design-system/tokens.css", nextTokens);

  // 3. DESIGN.md
  const existingDesignMd = readTracked("DESIGN.md") ?? "# Design system\n";
  const mergedDesign = mergeDesignMd(existingDesignMd, ir);
  conflicts.push(...mergedDesign.conflicts);
  recordWrite("DESIGN.md", mergedDesign.content);

  const clearManagedOnSourceChange = isComponentSourceReplacement(existingSource, ir);

  // 4. Component bundles
  for (const component of ir.components) {
    const base = `design-system/components/${component.slug}`;
    const specRel = `${base}/spec.yaml`;
    const existingSpecRaw = readTracked(specRel);
    const isUnmodifiedSkeletonSpec =
      existingSpecRaw !== undefined && isUnmodifiedSkeletonFile(specRel, existingSpecRaw);
    const existingSpecOwned =
      existingSpecRaw === undefined ||
      isUnmodifiedSkeletonSpec ||
      existingSource?.managedScaffoldHashes?.[specRel] === sha256Hex(existingSpecRaw);

    // Regenerate a clean contract when switching sources on a generator-owned spec
    // or when connecting an unmodified skeleton component to a library.
    const mergeBaseSpecRaw =
      existingSpecOwned && (clearManagedOnSourceChange || (isUnmodifiedSkeletonSpec && ir.mode === "connected"))
        ? undefined
        : existingSpecRaw;

    const nextSpecYaml = stringify(
      buildComponentSpec(
        component,
        mergeBaseSpecRaw,
        existingSource?.managedTokenRefs?.[component.slug],
        clearManagedOnSourceChange,
        existingSource?.managedVariants?.[component.slug],
      ),
    );

    if (existingSpecRaw !== undefined && !existingSpecOwned) {
      let existingCanonical = existingSpecRaw;
      try {
        existingCanonical = stringify(parse(existingSpecRaw));
      } catch {
        // Keep raw comparison fallback
      }
      if (existingCanonical !== nextSpecYaml) {
        conflicts.push(
          `Preserved locally modified "${specRel}" for "${component.slug}"; reconcile upstream changes manually.`,
        );
      }
      preservedSpecSlugs.add(component.slug);
      preserves.push(specRel);
    } else {
      recordWrite(specRel, nextSpecYaml);
      nextScaffoldHashes[specRel] = sha256Hex(nextSpecYaml);
    }

    const guidelinesRel = `${base}/guidelines.yaml`;
    const guidelinesAbs = path.join(root, guidelinesRel);
    const nextGuidelines = stringify(buildDefaultGuidelines(component));
    if (existsSync(guidelinesAbs)) {
      const existingGuidelines = readFileSync(guidelinesAbs, "utf8");
      const lastManagedHash = existingSource?.managedScaffoldHashes?.[guidelinesRel];
      const isOwnedScaffold =
        (ir.mode === "connected" && isUnmodifiedSkeletonFile(guidelinesRel, existingGuidelines)) ||
        (lastManagedHash !== undefined && sha256Hex(existingGuidelines) === lastManagedHash);
      if (isOwnedScaffold) {
        recordWrite(guidelinesRel, nextGuidelines);
        nextScaffoldHashes[guidelinesRel] = sha256Hex(nextGuidelines);
      } else {
        preserves.push(guidelinesRel);
      }
    } else {
      recordWrite(guidelinesRel, nextGuidelines);
      nextScaffoldHashes[guidelinesRel] = sha256Hex(nextGuidelines);
    }

    const descRel = `${base}/description.md`;
    const descAbs = path.join(root, descRel);
    const nextDescription = buildDefaultDescription(component);
    const descAssetError = validateAssetUrls(nextDescription);
    if (descAssetError !== null) {
      throw new Error(`Refusing to stage ${descRel}: ${descAssetError}`);
    }
    if (existsSync(descAbs)) {
      const existingDesc = readFileSync(descAbs, "utf8");
      const lastManagedHash = existingSource?.managedScaffoldHashes?.[descRel];
      const isOwnedScaffold =
        (ir.mode === "connected" && isUnmodifiedSkeletonFile(descRel, existingDesc)) ||
        (lastManagedHash !== undefined && sha256Hex(existingDesc) === lastManagedHash);
      if (isOwnedScaffold) {
        recordWrite(descRel, nextDescription);
        nextScaffoldHashes[descRel] = sha256Hex(nextDescription);
      } else {
        preserves.push(descRel);
      }
    } else {
      recordWrite(descRel, nextDescription);
      nextScaffoldHashes[descRel] = sha256Hex(nextDescription);
    }

    if (ir.mode === "connected") {
      for (const staleName of ["component.html", "component.css"] as const) {
        const staleRel = `${base}/${staleName}`;
        const staleAbs = path.join(root, staleRel);
        if (existsSync(staleAbs)) {
          const existingImpl = readFileSync(staleAbs, "utf8");
          const lastManagedImplHash = existingSource?.managedImplHashes?.[staleRel];
          const isManagedUnchanged =
            isUnmodifiedSkeletonFile(staleRel, existingImpl) ||
            (lastManagedImplHash !== undefined && sha256Hex(existingImpl) === lastManagedImplHash);
          if (!isManagedUnchanged) {
            throw new Error(
              `Refusing to delete custom implementation file "${staleRel}" during connected import of "${component.slug}". Remove or rename the custom implementation first.`,
            );
          }
          deleteFiles.push(staleRel);
          removals.push(staleRel);
        }
      }
    } else {
      for (const [fileName, rawBody] of [
        ["component.html", component.html],
        ["component.css", component.css],
      ] as const) {
        const implRel = `${base}/${fileName}`;
        const implAbs = path.join(root, implRel);
        if (rawBody === undefined) {
          // When switching sources (e.g. Figma -> Storybook) and the new source omits HTML/CSS,
          // clean up unchanged generator-owned implementation files while preserving local edits.
          if (clearManagedOnSourceChange && existsSync(implAbs)) {
            const existingImpl = readFileSync(implAbs, "utf8");
            const lastManagedImplHash = existingSource?.managedImplHashes?.[implRel];
            if (lastManagedImplHash !== undefined && sha256Hex(existingImpl) === lastManagedImplHash) {
              deleteFiles.push(implRel);
              removals.push(implRel);
            }
          }
          continue;
        }
        const implAssetError = validateAssetUrls(rawBody);
        if (implAssetError !== null) {
          throw new Error(`Refusing to stage ${implRel}: ${implAssetError}`);
        }
        const nextImpl = `${rawBody.trimEnd()}\n`;
        let implOwned = true;
        if (existsSync(implAbs)) {
          const existingImpl = readFileSync(implAbs, "utf8");
          const lastManagedImplHash = existingSource?.managedImplHashes?.[implRel];
          implOwned =
            isUnmodifiedSkeletonFile(implRel, existingImpl) ||
            (lastManagedImplHash !== undefined && sha256Hex(existingImpl) === lastManagedImplHash);
          if (existingImpl !== nextImpl && !implOwned) {
            throw new Error(
              `Refusing to overwrite locally modified "${implRel}" during re-import of "${component.slug}". Revert or remove local edits first.`,
            );
          }
        }
        recordWrite(implRel, nextImpl);
        if (implOwned) {
          nextImplHashes[implRel] = sha256Hex(nextImpl);
        }
      }
    }
  }

  // 5. design-system/source.yaml (written after component loop so hashes are recorded)
  const nextSource = mergeSourceManifest(existingSource, ir, {
    prunedSlugs,
    preservedSpecSlugs,
    deletedFiles: deleteFiles,
    nextImplHashes,
    nextScaffoldHashes,
  });
  recordWrite(SOURCE_MANIFEST_PATH, stringify(nextSource));

  // 5. Orphan handling (only prune when incoming IR carries a components concern)
  if (ir.components.length === 0) {
    if (options.pruneOrphans) {
      notices.push(
        "Skipped --prune-orphans because this import carries tokens only and no components concern.",
      );
    }
  } else {
    if (options.pruneOrphans && ir.incompleteComponentDiscovery) {
      throw new Error(
        "Refusing --prune-orphans because component discovery may be incomplete (e.g. recursion limit, wildcard exports, or missing declarations/runtime files). Pass --components explicitly or re-run without --prune-orphans.",
      );
    }
    for (const slug of existingSlugs) {
      if (incomingSlugs.has(slug)) continue;
      const relDir = `design-system/components/${slug}`;
      if (options.pruneOrphans) {
        assertOwnedBundleDirForPruning(root, relDir, existingSource);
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
            const parsed: unknown = parse(readFileSync(specPath, "utf8"));
            if (
              isRecord(parsed) &&
              typeof parsed["title"] === "string" &&
              parsed["title"].trim().length > 0
            ) {
              title = parsed["title"].trim();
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
    plan: {
      mode: nextSource.mode,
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
    },
    readSnapshot,
  };
}

export function planDesignSystemEmit(
  root: string,
  ir: DesignSystemIR,
  options: EmitOptions = {},
): EmitPlan {
  return planDesignSystemEmitInternal(root, ir, options).plan;
}

function stageWorkspaceForValidation(root: string, plan: EmitPlan): string {
  const stagedRoot = mkdtempSync(path.join(tmpdir(), "ds-emit-stage-"));

  try {
    for (const rel of ["DESIGN.md", "skills/unslop-ui/SKILL.md"] as const) {
      const src = assertSafeRelativePath(root, rel);
      if (lstatOrNull(src) === null) continue;
      const dst = path.join(stagedRoot, rel);
      mkdirSync(path.dirname(dst), { recursive: true });
      cpSync(src, dst, { dereference: false });
    }

    const dsDir = assertSafeRelativePath(root, "design-system");
    if (lstatOrNull(dsDir) !== null) {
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
  } catch (error) {
    rmSync(stagedRoot, { recursive: true, force: true });
    throw error;
  }
}

function collectMissingParentDirs(root: string, relPath: string, createdDirs: string[]): void {
  const segments = path.dirname(relPath).split("/").filter((s) => s.length > 0 && s !== ".");
  let cursor = "";
  for (const segment of segments) {
    cursor = cursor.length > 0 ? `${cursor}/${segment}` : segment;
    const abs = assertSafeRelativePath(root, cursor);
    if (lstatOrNull(abs) === null && !createdDirs.includes(cursor)) {
      createdDirs.push(cursor);
    }
  }
}

function snapshotTargetHashes(
  root: string,
  plan: EmitPlan,
  seedSnapshot?: ReadonlyMap<string, string | null>,
): Map<string, string | null> {
  const snapshot = new Map<string, string | null>(seedSnapshot);
  const recordFile = (relPath: string) => {
    if (snapshot.has(relPath)) return;
    const abs = assertSafeRelativePath(root, relPath);
    const stat = lstatOrNull(abs);
    if (stat === null) {
      snapshot.set(relPath, null);
    } else if (stat.isFile()) {
      snapshot.set(relPath, sha256Hex(readFileSync(abs, "utf8")));
    } else {
      snapshot.set(relPath, `non-file:${stat.mode}`);
    }
  };

  for (const relPath of [...plan.deleteFiles, ...plan.writes.keys()]) {
    recordFile(relPath);
  }
  for (const relDir of plan.deleteDirs) {
    const absDir = assertSafeRelativePath(root, relDir);
    const stat = lstatOrNull(absDir);
    if (stat !== null && stat.isDirectory()) {
      for (const entry of readdirSync(absDir, { withFileTypes: true })) {
        recordFile(`${relDir}/${entry.name}`);
      }
    }
  }
  return snapshot;
}

function assertTargetMatchesSnapshot(
  root: string,
  relPath: string,
  snapshot: ReadonlyMap<string, string | null>,
): void {
  const expectedHash = snapshot.get(relPath);
  if (expectedHash === undefined) {
    throw new Error(`Workspace target "${relPath}" was not snapshotted prior to mutation; aborting --apply.`);
  }
  const abs = assertSafeRelativePath(root, relPath);
  const stat = lstatOrNull(abs);
  const actualHash =
    stat === null
      ? null
      : stat.isFile()
        ? sha256Hex(readFileSync(abs, "utf8"))
        : `non-file:${stat.mode}`;
  if (actualHash !== expectedHash) {
    throw new Error(
      `Workspace file "${relPath}" changed concurrently; aborting --apply.`,
    );
  }
}

function assertSnapshotUnchanged(root: string, snapshot: ReadonlyMap<string, string | null>): void {
  for (const relPath of snapshot.keys()) {
    assertTargetMatchesSnapshot(root, relPath, snapshot);
  }
}

export function applyDesignSystemEmit(
  root: string,
  ir: DesignSystemIR,
  options: EmitOptions = {},
): EmitApplyResult {
  const { plan, readSnapshot } = planDesignSystemEmitInternal(root, ir, options);
  const preValidationSnapshot = snapshotTargetHashes(root, plan, readSnapshot);
  const stagedRoot = stageWorkspaceForValidation(root, plan);
  const backupRoot = mkdtempSync(path.join(tmpdir(), "ds-emit-backup-"));
  let keepBackupOnRestoreFailure = false;

  try {
    const componentFindings = validateDesignSystemComponents(stagedRoot, { repoRoot: root });
    const stagedTokensCss = existsSync(path.join(stagedRoot, "design-system/tokens.css"))
      ? readFileSync(path.join(stagedRoot, "design-system/tokens.css"), "utf8")
      : "";
    const pickFindings = validateDesignPickRecords(root, stagedTokensCss);
    const privatePatterns = loadPrivatePatterns(root);
    const lintFindings = lintRepo(stagedRoot, {
      extraPrivatePatterns: privatePatterns,
    });

    const findings = [...componentFindings, ...pickFindings, ...lintFindings];
    if (findings.length > 0) {
      return { applied: false, plan, findings };
    }

    const backedUpDirFiles = new Map<string, string[]>();
    const backedUpFiles: string[] = [];
    const deletedDirFiles: string[] = [];
    const deletedFiles: string[] = [];
    const writtenOverFiles = new Map<string, string>();
    const createdFiles = new Map<string, string>();
    const createdDirs: string[] = [];

    const existingSourceForApply = loadDesignSystemSource(root);
    for (const relDir of plan.deleteDirs) {
      assertOwnedBundleDirForPruning(root, relDir, existingSourceForApply);
      const target = assertSafeRelativePath(root, relDir);
      const dirStat = lstatOrNull(target);
      if (dirStat !== null && dirStat.isDirectory()) {
        const fileList: string[] = [];
        for (const entry of readdirSync(target, { withFileTypes: true })) {
          const relEntry = `${relDir}/${entry.name}`;
          if (!entry.isFile() || !preValidationSnapshot.has(relEntry)) {
            throw new Error(`Refusing to prune unexpected entry "${relEntry}"`);
          }
          const backup = path.join(backupRoot, relEntry);
          mkdirSync(path.dirname(backup), { recursive: true });
          cpSync(assertSafeRelativePath(root, relEntry), backup, { dereference: false });
          fileList.push(relEntry);
        }
        backedUpDirFiles.set(relDir, fileList);
      }
    }

    for (const relFile of [...plan.deleteFiles, ...plan.writes.keys()]) {
      const target = assertSafeRelativePath(root, relFile);
      if (lstatOrNull(target) !== null && !backedUpFiles.includes(relFile)) {
        const backup = path.join(backupRoot, relFile);
        mkdirSync(path.dirname(backup), { recursive: true });
        cpSync(target, backup, { dereference: false });
        backedUpFiles.push(relFile);
      }
    }

    // Recheck target existence & hashes after backups, right before mutation
    assertSnapshotUnchanged(root, preValidationSnapshot);

    const writeAtomicFile = (target: string, content: string, mode?: number): void => {
      const dir = path.dirname(target);
      mkdirSync(dir, { recursive: true });
      const tmpPath = path.join(dir, `.${path.basename(target)}.${randomBytes(6).toString("hex")}.tmp`);
      try {
        writeFileSync(tmpPath, content, {
          encoding: "utf8",
          flag: "wx",
          ...(mode !== undefined ? { mode } : {}),
        });
        renameSync(tmpPath, target);
      } catch (err) {
        rmSync(tmpPath, { force: true });
        throw err;
      }
    };

    try {
      for (const relDir of plan.deleteDirs) {
        const targetDir = assertSafeRelativePath(root, relDir);
        const dirStat = lstatOrNull(targetDir);
        if (dirStat !== null && dirStat.isDirectory()) {
          assertOwnedBundleDirForPruning(root, relDir, existingSourceForApply);
          const verifiedFiles = backedUpDirFiles.get(relDir) ?? [];
          for (const relEntry of verifiedFiles) {
            assertTargetMatchesSnapshot(root, relEntry, preValidationSnapshot);
            unlinkSync(assertSafeRelativePath(root, relEntry));
            deletedDirFiles.push(relEntry);
          }
          rmdirSync(targetDir);
        }
      }
      for (const relFile of plan.deleteFiles) {
        const target = assertSafeRelativePath(root, relFile);
        if (lstatOrNull(target) !== null) {
          assertTargetMatchesSnapshot(root, relFile, preValidationSnapshot);
          unlinkSync(target);
          deletedFiles.push(relFile);
        }
      }
      for (const [relPath, content] of plan.writes) {
        assertTargetMatchesSnapshot(root, relPath, preValidationSnapshot);
        const target = assertSafeRelativePath(root, relPath);
        const existingStat = lstatOrNull(target);
        const existed = existingStat !== null;
        collectMissingParentDirs(root, relPath, createdDirs);
        writeAtomicFile(target, content, existingStat !== null ? existingStat.mode & 0o777 : undefined);
        const writtenHash = sha256Hex(content);
        if (existed) {
          writtenOverFiles.set(relPath, writtenHash);
        } else {
          createdFiles.set(relPath, writtenHash);
        }
      }
    } catch (commitError) {
      const restoreErrors: string[] = [];

      for (const [relPath, expectedHash] of createdFiles) {
        try {
          const target = assertSafeRelativePath(root, relPath);
          const stat = lstatOrNull(target);
          if (stat === null) continue;
          if (!stat.isFile() || sha256Hex(readFileSync(target, "utf8")) !== expectedHash) {
            restoreErrors.push(`${relPath}: modified concurrently during rollback; refusing to delete`);
            continue;
          }
          unlinkSync(target);
        } catch (err) {
          restoreErrors.push(`${relPath}: ${err instanceof Error ? err.message : String(err)}`);
        }
      }
      for (const relDir of [...createdDirs].reverse()) {
        try {
          rmdirSync(assertSafeRelativePath(root, relDir));
        } catch {
          // Directory may still hold pre-existing files
        }
      }
      for (const relEntry of [...deletedDirFiles, ...deletedFiles]) {
        try {
          const target = assertSafeRelativePath(root, relEntry);
          if (lstatOrNull(target) !== null) {
            restoreErrors.push(`${relEntry}: recreated concurrently during rollback; refusing to overwrite`);
            continue;
          }
          mkdirSync(path.dirname(target), { recursive: true });
          cpSync(path.join(backupRoot, relEntry), target, {
            dereference: false,
            force: false,
            errorOnExist: true,
          });
        } catch (err) {
          restoreErrors.push(`${relEntry}: ${err instanceof Error ? err.message : String(err)}`);
        }
      }
      for (const [relFile, expectedHash] of writtenOverFiles) {
        if (!backedUpFiles.includes(relFile)) continue;
        try {
          const target = assertSafeRelativePath(root, relFile);
          const stat = lstatOrNull(target);
          if (stat !== null && (!stat.isFile() || sha256Hex(readFileSync(target, "utf8")) !== expectedHash)) {
            restoreErrors.push(`${relFile}: modified concurrently during rollback; refusing to overwrite`);
            continue;
          }
          mkdirSync(path.dirname(target), { recursive: true });
          cpSync(path.join(backupRoot, relFile), target, { dereference: false });
        } catch (err) {
          restoreErrors.push(`${relFile}: ${err instanceof Error ? err.message : String(err)}`);
        }
      }

      if (restoreErrors.length > 0) {
        keepBackupOnRestoreFailure = true;
        throw new Error(
          `Commit failed and partial rollback encountered errors (backups retained at ${backupRoot}): ${restoreErrors.join("; ")}`,
        );
      }
      throw commitError;
    }

    return { applied: true, plan, findings: [] };
  } finally {
    rmSync(stagedRoot, { recursive: true, force: true });
    if (!keepBackupOnRestoreFailure) {
      rmSync(backupRoot, { recursive: true, force: true });
    }
  }
}
