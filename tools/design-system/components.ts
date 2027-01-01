#!/usr/bin/env node
import { existsSync, readdirSync, readFileSync, realpathSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parse } from "yaml";
import { z } from "zod";

import { frameLintFindings, loadFrameLintSources, parseInspectFrame } from "../canvas/frame-lint.ts";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");

const SLUG_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const CLASS_PATTERN = /^\.[a-z][a-z0-9_-]*$/;
const TOKEN_PATTERN = /^--[a-z][\w-]*$/;

const REQUIRED_FILES = ["component.html", "component.css", "rules.yaml", "description.md"] as const;

const componentRulesSchema = z
  .object({
    name: z.string().trim().regex(SLUG_PATTERN, "must be a lowercase kebab-case slug"),
    title: z.string().trim().min(1),
    category: z.enum(["action", "status", "data-display", "input", "feedback", "navigation", "layout"]),
    classes: z.array(z.string().trim().regex(CLASS_PATTERN)).min(1),
    tokens: z.array(z.string().trim().regex(TOKEN_PATTERN)).min(1),
    whenToUse: z.array(z.string().trim().min(1)).min(1),
    whenNotToUse: z.array(z.string().trim().min(1)).min(1),
  })
  .strict();

export type ComponentRules = z.infer<typeof componentRulesSchema>;

export type DesignSystemComponent = {
  readonly slug: string;
  readonly dir: string;
  readonly html: string;
  readonly css: string;
  readonly rules: ComponentRules;
  readonly description: string;
};

function definedTokens(tokensCss: string): Set<string> {
  return new Set(
    [...tokensCss.matchAll(/(?<![\w-])(--[a-z][\w-]*)\s*:/g)].flatMap((match) =>
      match[1] === undefined ? [] : [match[1]],
    ),
  );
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
    const rawRules = readFileSync(path.join(dir, "rules.yaml"), "utf8");
    const description = readFileSync(path.join(dir, "description.md"), "utf8");
    const rules = componentRulesSchema.parse(parse(rawRules));

    components.push({ slug, dir, html, css, rules, description });
  }

  return components;
}

export function validateDesignSystemComponents(root: string = ROOT): string[] {
  const findings: string[] = [];
  const slugs = listComponentSlugs(root);

  if (slugs.length === 0) {
    return ["design-system/components: no component bundles found"];
  }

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
    const rawRules = readFileSync(path.join(dir, "rules.yaml"), "utf8");

    if (!/^#\s+\S+/m.test(description)) {
      findings.push(`${prefix}/description.md: must start with a markdown heading`);
    }

    let parsedYaml: unknown;
    try {
      parsedYaml = parse(rawRules);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      findings.push(`${prefix}/rules.yaml: YAML parse error (${message})`);
      continue;
    }

    const parsed = componentRulesSchema.safeParse(parsedYaml);
    if (!parsed.success) {
      for (const issue of parsed.error.issues) {
        findings.push(`${prefix}/rules.yaml: ${issue.path.join(".") || "rules"}: ${issue.message}`);
      }
      continue;
    }

    const rules = parsed.data;

    if (rules.name !== slug) {
      findings.push(`${prefix}/rules.yaml: name (${rules.name}) must match folder slug (${slug})`);
    }

    for (const token of rules.tokens) {
      if (!validTokens.has(token)) {
        findings.push(`${prefix}/rules.yaml: token ${token} is not defined in tokens.css`);
      }
      if (!css.includes(`var(${token})`)) {
        findings.push(`${prefix}/component.css: declared token ${token} is not referenced`);
      }
    }

    for (const cls of rules.classes) {
      const bare = cls.slice(1);
      if (!css.includes(cls)) {
        findings.push(`${prefix}/component.css: declared class ${cls} is missing`);
      }
      if (!html.includes(bare)) {
        findings.push(`${prefix}/component.html: declared class ${cls} is not demonstrated`);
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
