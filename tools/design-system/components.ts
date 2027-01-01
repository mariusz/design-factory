#!/usr/bin/env node
import { existsSync, readdirSync, readFileSync, realpathSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { validateDocument } from "@directededges/specs-schema-core";
import { parse } from "yaml";

import { frameLintFindings, loadFrameLintSources, parseInspectFrame } from "../canvas/frame-lint.ts";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");

const SLUG_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

const REQUIRED_FILES = [
  "component.html",
  "component.css",
  "spec.yaml",
  "guidelines.yaml",
  "description.md",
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

type GuidelineReference = {
  readonly to?: string;
  readonly href?: string;
};

type GuidelineEntry = {
  readonly statement: string;
  readonly level: string;
  readonly alternatives?: readonly GuidelineReference[];
  readonly instead?: string;
  readonly checkedBy?: string;
  readonly checks?: readonly GuidelineReference[];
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
  readonly html: string;
  readonly css: string;
  readonly spec: SpectacularComponentSpec;
  readonly guidelines: SpectacularGuidelinesDoc;
  readonly description: string;
};

function definedTokens(tokensCss: string): Set<string> {
  return new Set(
    [...tokensCss.matchAll(/(?<![\w-])(--[a-z][\w-]*)\s*:/g)].flatMap((match) =>
      match[1] === undefined ? [] : [match[1]],
    ),
  );
}

function referencedCssTokens(css: string): Set<string> {
  return new Set(
    [...css.matchAll(/var\(\s*(--[a-z][\w-]*)\b/g)].flatMap((match) =>
      match[1] === undefined ? [] : [match[1]],
    ),
  );
}

function collectSpecTokens(value: unknown, tokens: Set<string>): void {
  if (Array.isArray(value)) {
    for (const item of value) collectSpecTokens(item, tokens);
    return;
  }
  if (value === null || typeof value !== "object") return;

  const record = value as Record<string, unknown>;
  if (typeof record.$token === "string") {
    tokens.add(record.$token);
  }
  for (const child of Object.values(record)) {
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
  const components: DesignSystemComponent[] = [];

  for (const slug of listComponentSlugs(root)) {
    const dir = path.join(root, "design-system/components", slug);
    const html = readFileSync(path.join(dir, "component.html"), "utf8");
    const css = readFileSync(path.join(dir, "component.css"), "utf8");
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

    components.push({
      slug,
      dir,
      html,
      css,
      spec: parsedSpec as SpectacularComponentSpec,
      guidelines: parsedGuidelines as SpectacularGuidelinesDoc,
      description,
    });
  }

  return components;
}

export function validateDesignSystemComponents(root: string = ROOT): string[] {
  const findings: string[] = [];
  const slugs = listComponentSlugs(root);

  if (slugs.length === 0) {
    return ["design-system/components: no component bundles found"];
  }

  const slugSet = new Set(slugs);
  const tokensCss = readFileSync(path.join(root, "tokens.css"), "utf8");
  const validTokens = definedTokens(tokensCss);
  const lintSources = loadFrameLintSources(root);
  const syntheticInspect = parseInspectFrame(
    JSON.stringify({
      design: {
        colors: [],
        backgrounds: [],
        fonts: ['"Public Sans", sans-serif', '"Newsreader", serif'],
        fontSizes: [],
        radii: [],
        shadows: [],
        cssVariables: {},
      },
    }),
  );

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
    for (const fileName of REQUIRED_FILES) {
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

    const html = readFileSync(path.join(dir, "component.html"), "utf8");
    const css = readFileSync(path.join(dir, "component.css"), "utf8");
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
        const spec = parsedSpec as SpectacularComponentSpec;
        const specTokens = new Set<string>();
        collectSpecTokens(spec, specTokens);

        if (specTokens.size === 0) {
          findings.push(`${prefix}/spec.yaml: must reference at least one design token from tokens.css`);
        }

        for (const token of specTokens) {
          if (!validTokens.has(token)) {
            findings.push(`${prefix}/spec.yaml: token ${token} is not defined in tokens.css`);
          }
        }

        for (const ref of collectSpecInstanceRefs(spec)) {
          if (!slugSet.has(ref)) {
            findings.push(`${prefix}/spec.yaml: instanceOf "${ref}" does not match a known component`);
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
        const guidelines = parsedGuidelines as SpectacularGuidelinesDoc;
        const concern = guidelines.meta?.concern;
        if (concern !== slug) {
          findings.push(
            `${prefix}/guidelines.yaml: meta.concern (${concern ?? "missing"}) must match folder slug (${slug})`,
          );
        }

        let entryCount = 0;
        for (const section of COMPONENT_GUIDELINE_SECTIONS) {
          const entries = guidelines[section] as readonly GuidelineEntry[] | undefined;
          if (!Array.isArray(entries)) continue;
          entryCount += entries.length;

          for (const entry of entries) {
            for (const alt of entry.alternatives ?? []) {
              if (alt.to !== undefined && !slugSet.has(alt.to)) {
                findings.push(
                  `${prefix}/guidelines.yaml: alternative "${alt.to}" does not match a known component`,
                );
              }
            }
            for (const check of entry.checks ?? []) {
              if (check.to !== undefined && !existsSync(path.join(root, check.to))) {
                findings.push(
                  `${prefix}/guidelines.yaml: check target "${check.to}" does not exist in the repository`,
                );
              }
            }
          }
        }

        if (entryCount === 0) {
          findings.push(`${prefix}/guidelines.yaml: must define at least one guideline rule`);
        }
      }
    }

    const cssTokens = referencedCssTokens(css);
    if (cssTokens.size === 0) {
      findings.push(`${prefix}/component.css: must consume at least one token from tokens.css`);
    }
    for (const token of cssTokens) {
      if (!validTokens.has(token)) {
        findings.push(`${prefix}/component.css: token ${token} is not defined in tokens.css`);
      }
    }

    const rawHexes = [...css.matchAll(/#[0-9a-f]{3,8}\b/gi)].map((m) => m[0]);
    if (rawHexes.length > 0) {
      findings.push(`${prefix}/component.css: contains raw hex color(s): ${rawHexes.join(", ")}`);
    }

    const lintFindings = frameLintFindings({
      html: `<!doctype html><html lang="en"><head><style>${css}</style></head><body>${html}</body></html>`,
      inspect: syntheticInspect,
      sources: lintSources,
    });
    for (const item of lintFindings) {
      findings.push(`${prefix}: frame-lint ${item.rule}: ${item.message}`);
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
