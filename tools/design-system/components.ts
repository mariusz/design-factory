#!/usr/bin/env node
import { existsSync, readdirSync, readFileSync, realpathSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { validateDocument } from "@directededges/specs-schema-core";
import { parse } from "yaml";

import { frameLintFindings, loadFrameLintSources, parseInspectFrame } from "../canvas/frame-lint.ts";
import { isRecord } from "./ir.ts";
import { loadDesignSystemSource } from "./source.ts";
import { extractReferencedCssTokens, extractRootTokenMap } from "./tokens.ts";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");

const SLUG_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

const CORE_REQUIRED_FILES = ["spec.yaml", "guidelines.yaml", "description.md"] as const;

const LOCAL_REQUIRED_FILES = [
  "component.html",
  "component.css",
  ...CORE_REQUIRED_FILES,
] as const;

const COMPONENT_GUIDELINE_SECTIONS = [
  "anatomy",
  "props",
  "styles",
  "slotComposition",
  "events",
  "accessibility",
  "behavior",
  "motion",
  "layout",
  "overrides",
  "naming",
] as const;

export type SpectacularComponentSpec = {
  readonly title: string;
  readonly anatomy: Readonly<Record<string, { readonly type: unknown; readonly instanceOf?: unknown }>>;
  readonly props?: Readonly<Record<string, unknown>>;
  readonly default: Readonly<Record<string, unknown>>;
  readonly variants?: readonly Readonly<Record<string, unknown>>[];
  readonly [key: string]: unknown;
};

export type SpectacularGuidelinesDoc = {
  readonly meta?: {
    readonly concern?: string;
    readonly status?: string;
  };
  readonly [section: string]: unknown;
};

export type DesignSystemComponent = {
  readonly slug: string;
  readonly dir: string;
  readonly html?: string;
  readonly css?: string;
  readonly spec: SpectacularComponentSpec;
  readonly guidelines: SpectacularGuidelinesDoc;
  readonly description: string;
};

export type ValidateComponentsOptions = {
  readonly repoRoot?: string;
};

function isAnatomyMap(
  value: unknown,
): value is Readonly<Record<string, { readonly type: unknown; readonly instanceOf?: unknown }>> {
  if (!isRecord(value)) return false;
  return Object.values(value).every((item) => isRecord(item) && "type" in item);
}

function isSpectacularComponentSpec(value: unknown): value is SpectacularComponentSpec {
  if (!isRecord(value)) return false;
  const props = value["props"];
  const variants = value["variants"];
  return (
    typeof value["title"] === "string" &&
    isAnatomyMap(value["anatomy"]) &&
    isRecord(value["default"]) &&
    (props === undefined || isRecord(props)) &&
    (variants === undefined || (Array.isArray(variants) && variants.every((item) => isRecord(item))))
  );
}

function isSpectacularGuidelinesDoc(value: unknown): value is SpectacularGuidelinesDoc {
  if (!isRecord(value)) return false;
  const meta = value["meta"];
  if (meta !== undefined) {
    if (!isRecord(meta)) return false;
    if (meta["concern"] !== undefined && typeof meta["concern"] !== "string") return false;
    if (meta["status"] !== undefined && typeof meta["status"] !== "string") return false;
  }
  return true;
}

function extractRefTargets(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const targets: string[] = [];
  for (const item of value) {
    if (isRecord(item) && typeof item["to"] === "string") {
      targets.push(item["to"]);
    }
  }
  return targets;
}

function extractGuidelineSectionRefs(value: unknown): {
  readonly count: number;
  readonly alternativeTargets: readonly string[];
  readonly checkTargets: readonly string[];
} | undefined {
  if (!Array.isArray(value)) return undefined;
  const alternativeTargets: string[] = [];
  const checkTargets: string[] = [];
  for (const item of value) {
    if (!isRecord(item)) continue;
    alternativeTargets.push(...extractRefTargets(item["alternatives"]));
    checkTargets.push(...extractRefTargets(item["checks"]));
  }
  return { count: value.length, alternativeTargets, checkTargets };
}

function existsContainedTarget(baseDir: string, relativePath: string): boolean {
  const candidate = path.resolve(baseDir, relativePath);
  if (!existsSync(candidate)) return false;
  try {
    const realBase = realpathSync(baseDir);
    const realCandidate = realpathSync(candidate);
    return realCandidate !== realBase && realCandidate.startsWith(`${realBase}${path.sep}`);
  } catch {
    return false;
  }
}

function collectSpecTokens(value: unknown, tokens: Set<string>): void {
  if (Array.isArray(value)) {
    for (const item of value) collectSpecTokens(item, tokens);
    return;
  }
  if (!isRecord(value)) return;

  if (typeof value["$token"] === "string") {
    tokens.add(value["$token"]);
  }
  for (const child of Object.values(value)) {
    collectSpecTokens(child, tokens);
  }
}

function collectSpecInstanceRefs(spec: SpectacularComponentSpec): string[] {
  const refs: string[] = [];
  for (const item of Object.values(spec.anatomy)) {
    if (typeof item.instanceOf === "string") {
      refs.push(item.instanceOf);
    }
  }
  return refs;
}

function listComponentSlugs(root: string): string[] {
  const dir = path.join(root, "design-system/components");
  if (!existsSync(dir)) return [];

  return readdirSync(dir, { withFileTypes: true })
    .filter((entry) => !entry.name.startsWith(".") && !entry.isSymbolicLink() && entry.isDirectory())
    .map((entry) => entry.name)
    .sort();
}

export function loadDesignSystemComponents(root: string = ROOT): DesignSystemComponent[] {
  const source = loadDesignSystemSource(root);
  const relaxedMarkup = source?.mode === "connected" || source?.mode === "imported";
  const components: DesignSystemComponent[] = [];

  for (const slug of listComponentSlugs(root)) {
    const dir = path.join(root, "design-system/components", slug);
    const htmlPath = path.join(dir, "component.html");
    const cssPath = path.join(dir, "component.css");
    const html = existsSync(htmlPath)
      ? readFileSync(htmlPath, "utf8")
      : relaxedMarkup
        ? undefined
        : readFileSync(htmlPath, "utf8");
    const css = existsSync(cssPath)
      ? readFileSync(cssPath, "utf8")
      : relaxedMarkup
        ? undefined
        : readFileSync(cssPath, "utf8");
    const rawSpec = readFileSync(path.join(dir, "spec.yaml"), "utf8");
    const rawGuidelines = readFileSync(path.join(dir, "guidelines.yaml"), "utf8");
    const description = readFileSync(path.join(dir, "description.md"), "utf8");

    const parsedSpec: unknown = parse(rawSpec);
    const specResult = validateDocument(parsedSpec, "component");
    if (!specResult.valid) {
      const detail = specResult.violations
        .map((v) => `${v.rule} at ${v.path}: ${v.message}`)
        .join("; ");
      throw new Error(`Invalid spec.yaml for ${slug}: ${detail}`);
    }

    const parsedGuidelines: unknown = parse(rawGuidelines);
    const guidelinesResult = validateDocument(parsedGuidelines, "guidelines");
    if (!guidelinesResult.valid) {
      const detail = guidelinesResult.violations
        .map((v) => `${v.rule} at ${v.path}: ${v.message}`)
        .join("; ");
      throw new Error(`Invalid guidelines.yaml for ${slug}: ${detail}`);
    }

    if (!isSpectacularComponentSpec(parsedSpec)) {
      throw new Error(`Invalid spec.yaml for ${slug}: unexpected document shape`);
    }
    if (!isSpectacularGuidelinesDoc(parsedGuidelines)) {
      throw new Error(`Invalid guidelines.yaml for ${slug}: unexpected document shape`);
    }

    components.push({
      slug,
      dir,
      ...(html !== undefined ? { html } : {}),
      ...(css !== undefined ? { css } : {}),
      spec: parsedSpec,
      guidelines: parsedGuidelines,
      description,
    });
  }

  return components;
}

export function validateDesignSystemComponents(
  root: string = ROOT,
  options: ValidateComponentsOptions = {},
): string[] {
  const findings: string[] = [];
  const checkRoot = options.repoRoot ?? root;

  let relaxedMarkup = false;
  try {
    const source = loadDesignSystemSource(root);
    relaxedMarkup = source?.mode === "connected" || source?.mode === "imported";
  } catch (error) {
    findings.push(error instanceof Error ? error.message : String(error));
  }

  const slugs = listComponentSlugs(root);

  if (slugs.length === 0) {
    return [...findings, "design-system/components: no component bundles found"];
  }

  const slugSet = new Set(slugs);
  const tokensCss = readFileSync(path.join(root, "design-system/tokens.css"), "utf8");
  const validTokens = new Set(extractRootTokenMap(tokensCss).keys());
  const lintSources = loadFrameLintSources(root);
  const syntheticInspect = parseInspectFrame(
    JSON.stringify({
      design: {
        colors: [],
        backgrounds: [],
        fonts: [...lintSources.allowedFamilies],
        fontSizes: [],
        radii: [],
        shadows: [],
        cssVariables: {},
      },
    }),
  );

  const requiredFiles = relaxedMarkup ? CORE_REQUIRED_FILES : LOCAL_REQUIRED_FILES;

  for (const slug of slugs) {
    const prefix = `design-system/components/${slug}`;
    const dir = path.join(root, prefix);

    if (!SLUG_PATTERN.test(slug)) {
      findings.push(`${prefix}: directory name must be lowercase kebab-case`);
    }

    if (existsSync(path.join(dir, "rules.yaml"))) {
      findings.push(`${prefix}: legacy rules.yaml found; use spec.yaml and guidelines.yaml`);
    }

    let missingRequired = false;
    for (const fileName of requiredFiles) {
      const filePath = path.join(dir, fileName);
      if (!existsSync(filePath)) {
        findings.push(`${prefix}: missing required file ${fileName}`);
        missingRequired = true;
      } else if (readFileSync(filePath, "utf8").trim().length === 0) {
        findings.push(`${prefix}/${fileName}: file must not be empty`);
        missingRequired = true;
      }
    }

    if (missingRequired) continue;

    const htmlPath = path.join(dir, "component.html");
    const cssPath = path.join(dir, "component.css");
    const hasHtml = existsSync(htmlPath);
    const hasCss = existsSync(cssPath);
    const html = hasHtml ? readFileSync(htmlPath, "utf8") : undefined;
    const css = hasCss ? readFileSync(cssPath, "utf8") : undefined;

    if (html !== undefined && html.trim().length === 0) {
      findings.push(`${prefix}/component.html: file must not be empty`);
    }
    if (css !== undefined && css.trim().length === 0) {
      findings.push(`${prefix}/component.css: file must not be empty`);
    }

    const description = readFileSync(path.join(dir, "description.md"), "utf8");
    const rawSpec = readFileSync(path.join(dir, "spec.yaml"), "utf8");
    const rawGuidelines = readFileSync(path.join(dir, "guidelines.yaml"), "utf8");

    if (!/^#\s+\S+/m.test(description)) {
      findings.push(`${prefix}/description.md: must start with a markdown heading`);
    }

    let parsedSpec: unknown;
    try {
      parsedSpec = parse(rawSpec);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      findings.push(`${prefix}/spec.yaml: YAML parse error (${message})`);
      parsedSpec = undefined;
    }

    if (parsedSpec !== undefined) {
      const specResult = validateDocument(parsedSpec, "component");
      for (const violation of specResult.violations) {
        findings.push(
          `${prefix}/spec.yaml: ${violation.rule} at ${violation.path}: ${violation.message}`,
        );
      }

      if (specResult.valid) {
        if (!isSpectacularComponentSpec(parsedSpec)) {
          findings.push(`${prefix}/spec.yaml: unexpected component spec structure`);
        } else {
          const spec = parsedSpec;
          const specTokens = new Set<string>();
          collectSpecTokens(spec, specTokens);

          if (!relaxedMarkup && specTokens.size === 0) {
            findings.push(`${prefix}/spec.yaml: must reference at least one design token from design-system/tokens.css`);
          }

          for (const token of specTokens) {
            if (!validTokens.has(token)) {
              findings.push(`${prefix}/spec.yaml: token ${token} is not defined in design-system/tokens.css`);
            }
          }

          for (const ref of collectSpecInstanceRefs(spec)) {
            if (!slugSet.has(ref)) {
              findings.push(`${prefix}/spec.yaml: instanceOf "${ref}" does not match a known component`);
            }
          }
        }
      }
    }

    let parsedGuidelines: unknown;
    try {
      parsedGuidelines = parse(rawGuidelines);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      findings.push(`${prefix}/guidelines.yaml: YAML parse error (${message})`);
      parsedGuidelines = undefined;
    }

    if (parsedGuidelines !== undefined) {
      const guidelinesResult = validateDocument(parsedGuidelines, "guidelines");
      for (const violation of guidelinesResult.violations) {
        findings.push(
          `${prefix}/guidelines.yaml: ${violation.rule} at ${violation.path}: ${violation.message}`,
        );
      }

      if (guidelinesResult.valid) {
        if (!isSpectacularGuidelinesDoc(parsedGuidelines)) {
          findings.push(`${prefix}/guidelines.yaml: unexpected guidelines structure`);
        } else {
          const guidelines = parsedGuidelines;
          const concern = guidelines.meta?.concern;
          if (concern !== slug) {
            findings.push(
              `${prefix}/guidelines.yaml: meta.concern (${concern ?? "missing"}) must match folder slug (${slug})`,
            );
          }

          let entryCount = 0;
          for (const section of COMPONENT_GUIDELINE_SECTIONS) {
            const sectionRefs = extractGuidelineSectionRefs(guidelines[section]);
            if (sectionRefs === undefined) continue;
            entryCount += sectionRefs.count;

            for (const altTo of sectionRefs.alternativeTargets) {
              if (!slugSet.has(altTo)) {
                findings.push(
                  `${prefix}/guidelines.yaml: alternative "${altTo}" does not match a known component`,
                );
              }
            }
            for (const checkTo of sectionRefs.checkTargets) {
              if (path.isAbsolute(checkTo) || checkTo.includes("\\") || checkTo.includes("\0")) {
                findings.push(
                  `${prefix}/guidelines.yaml: check target "${checkTo}" must be a safe repo-relative path`,
                );
                continue;
              }
              const normalizedTarget = path.posix.normalize(checkTo.replace(/^\.\//, ""));
              if (normalizedTarget === "." || normalizedTarget === ".." || normalizedTarget.startsWith("../")) {
                findings.push(
                  `${prefix}/guidelines.yaml: check target "${checkTo}" must stay inside the repository`,
                );
                continue;
              }
              const isStagedTarget =
                normalizedTarget === "DESIGN.md" ||
                normalizedTarget.startsWith("design-system/");
              const existsInTarget = isStagedTarget
                ? existsContainedTarget(root, normalizedTarget)
                : existsContainedTarget(root, normalizedTarget) ||
                  existsContainedTarget(checkRoot, normalizedTarget);
              if (!existsInTarget) {
                findings.push(
                  `${prefix}/guidelines.yaml: check target "${checkTo}" does not exist in the repository`,
                );
              }
            }
          }

          if (entryCount === 0) {
            findings.push(`${prefix}/guidelines.yaml: must define at least one guideline rule`);
          }
        }
      }
    }

    if (css !== undefined && css.trim().length > 0) {
      const cssTokens = extractReferencedCssTokens(css);
      if (cssTokens.size === 0) {
        findings.push(`${prefix}/component.css: must consume at least one token from design-system/tokens.css`);
      }
      for (const token of cssTokens) {
        if (!validTokens.has(token)) {
          findings.push(`${prefix}/component.css: token ${token} is not defined in design-system/tokens.css`);
        }
      }

      const rawHexes = [...css.matchAll(/#[0-9a-f]{3,8}\b/gi)].map((m) => m[0]);
      if (rawHexes.length > 0) {
        findings.push(`${prefix}/component.css: contains raw hex color(s): ${rawHexes.join(", ")}`);
      }
    }

    if ((html !== undefined && html.trim().length > 0) || (css !== undefined && css.trim().length > 0)) {
      const styleBlock = css !== undefined ? `<style>${css}</style>` : "";
      const bodyMarkup = html ?? "";
      const lintFindings = frameLintFindings({
        html: `<!doctype html><html lang="en"><head>${styleBlock}</head><body>${bodyMarkup}</body></html>`,
        inspect: syntheticInspect,
        sources: lintSources,
      });
      for (const item of lintFindings) {
        findings.push(`${prefix}: frame-lint ${item.rule}: ${item.message}`);
      }
    }
  }

  return findings;
}

function main() {
  const findings = validateDesignSystemComponents(ROOT);

  if (findings.length > 0) {
    for (const finding of findings) console.error(finding);
    process.exit(1);
  }
}

const entry = process.argv[1];
const isMain =
  entry !== undefined && realpathSync(entry) === realpathSync(fileURLToPath(import.meta.url));

if (isMain) {
  main();
}
