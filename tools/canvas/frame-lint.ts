#!/usr/bin/env node
import { readFileSync, realpathSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { z } from "zod";

import { extractRootTokenMap } from "../design-system/tokens.ts";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");

const SKIP_LENGTHS = new Set(["0", "0px", "0rem", "1px", "100%"]);

const inspectSchema = z
  .object({
    design: z
      .object({
        colors: z.array(z.string()).optional(),
        backgrounds: z.array(z.string()).optional(),
        fonts: z.array(z.string()).optional(),
        fontSizes: z.array(z.string()).optional(),
        radii: z.array(z.string()).optional(),
        shadows: z.array(z.string()).optional(),
        cssVariables: z.record(z.string(), z.string()).optional(),
      })
      .passthrough(),
  })
  .passthrough();

type FrameLintFinding = {
  readonly rule: string;
  readonly source: string;
  readonly message: string;
};

type FrameLintSources = {
  readonly designMd: string;
  readonly unslopMd: string;
  readonly tokensCss: string;
  readonly unslopNeedles: readonly string[];
  readonly allowedFamilies: ReadonlySet<string>;
};

type InspectFrame = z.infer<typeof inspectSchema>;

const BACKTICK = /`([^`]+)`/g;

function unslopSearchNeedles(skillMarkdown: string) {
  const section = skillMarkdown.split("## Quick searches")[1]?.split("## ")[0] ?? "";
  const needles: string[] = [];

  for (const line of section.split("\n")) {
    if (!line.startsWith("|") || line.includes("Looking for") || line.includes("---")) continue;

    const cells = line.split("|").map((cell) => cell.trim());
    const search = cells[2] ?? "";

    if (/every distinct|then count|then compare|near an index|without `tabular-nums`/.test(search)) {
      continue;
    }

    for (const [, needle = ""] of search.matchAll(BACKTICK)) {
      if (needle.length === 0) continue;

      needles.push(needle);
    }

    if (search.includes("`Inter`") || /\bInter\b/.test(search)) needles.push("Inter");

    if (/\blucide\b/i.test(search)) needles.push("lucide");
  }

  return [...new Set(needles)];
}

export function allowedTypeFamilies(designMd: string) {
  const section = designMd.split("## Allowed type families")[1]?.split("## ")[0] ?? "";
  const families = new Set<string>();

  for (const line of section.split("\n")) {
    const match = /^\s*[-*]\s+(.+)$/.exec(line);

    if (match?.[1] === undefined) continue;

    families.add(match[1].replace(/["']/g, "").trim().toLowerCase());
  }

  return families;
}

export function loadFrameLintSources(root: string) {
  const designMd = readFileSync(path.join(root, "DESIGN.md"), "utf8");
  const unslopMd = readFileSync(path.join(root, "skills/unslop-ui/SKILL.md"), "utf8");
  const tokensCss = readFileSync(path.join(root, "design-system/tokens.css"), "utf8");

  return {
    designMd,
    unslopMd,
    tokensCss,
    unslopNeedles: unslopSearchNeedles(unslopMd),
    allowedFamilies: allowedTypeFamilies(designMd),
  } satisfies FrameLintSources;
}

export function parseInspectFrame(text: string) {
  const parsed = inspectSchema.safeParse(JSON.parse(text));

  if (!parsed.success) {
    throw new Error("inspect JSON is not an inspect_frame result");
  }

  return parsed.data;
}

function remToPx(value: string) {
  const match = /^(-?[\d.]+)rem$/.exec(value.trim());
  const amount = match?.[1];

  return amount === undefined ? value.trim() : `${Number(amount) * 16}px`;
}

function normalizeColor(value: string) {
  return value.replace(/\s+/g, " ").trim().toLowerCase();
}

function normalizeFontFamily(value: string) {
  return value
    .split(",")
    .map((part) => part.replace(/["']/g, "").replace(/\s+/g, " ").trim().toLowerCase())
    .filter((part) => part.length > 0)
    .join(", ");
}

function escapeRegExp(value: string) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function needlePattern(needle: string) {
  const start = /^\w/.test(needle) ? "\\b" : "";
  const end = /\w$/.test(needle) ? "\\b" : "";

  return new RegExp(`${start}${escapeRegExp(needle)}${end}`, "i");
}

function extractFontFamilies(html: string) {
  const declarations: string[] = [];

  for (const styleBlock of html.matchAll(/<style\b[^>]*>([\s\S]*?)<\/style>/gi)) {
    const body = styleBlock[1];

    if (body === undefined) continue;

    for (const match of body.matchAll(/font-family:\s*([^;}{]+)/gi)) {
      if (match[1] !== undefined) declarations.push(match[1].trim());
    }
  }

  for (const attr of html.matchAll(/\bstyle\s*=\s*(?:"([^"]*)"|'([^']*)')/gi)) {
    const value = attr[1] ?? attr[2];

    if (value === undefined) continue;

    for (const match of value.matchAll(/font-family:\s*([^;]+)/gi)) {
      if (match[1] !== undefined) declarations.push(match[1].trim());
    }
  }

  return declarations;
}

function tokenIndex(tokensCss: string) {
  const raw = extractRootTokenMap(tokensCss);

  const resolved = new Map<string, string>();

  const MAX_RESOLVED_LENGTH = 2048;
  const MAX_RESOLVE_DEPTH = 16;
  const MAX_RESOLVE_STEPS_PER_TOKEN = 200;

  const resolveValue = (
    name: string,
    seen: Set<string>,
    memoByDepth: Map<string, string>,
    budget: { steps: number },
    remainingDepth = MAX_RESOLVE_DEPTH,
  ): string => {
    const value = raw.get(name) ?? "";
    // Literal tokens (no var() references) never consume resolution budget
    if (!value.includes("var(")) {
      if (remainingDepth === MAX_RESOLVE_DEPTH) {
        resolved.set(name, value);
      }
      return value;
    }

    const cacheKey = `${name}@${remainingDepth}`;
    const cached = memoByDepth.get(cacheKey);
    if (cached !== undefined) {
      if (remainingDepth === MAX_RESOLVE_DEPTH) {
        resolved.set(name, cached);
      }
      return cached;
    }

    if (seen.has(name) || remainingDepth <= 0 || budget.steps >= MAX_RESOLVE_STEPS_PER_TOKEN) {
      return value;
    }

    budget.steps += 1;
    const nextSeen = new Set(seen);
    nextSeen.add(name);

    let replaced = "";
    let cursor = 0;

    for (const match of value.matchAll(/var\(\s*(--[\w-]+)\s*\)/g)) {
      const inner = match[1];
      const matchIndex = match.index ?? 0;

      if (inner === undefined) continue;

      replaced += value.slice(cursor, matchIndex);
      const expansion = resolveValue(inner, nextSeen, memoByDepth, budget, remainingDepth - 1);
      if (replaced.length + expansion.length > MAX_RESOLVED_LENGTH) {
        replaced = (replaced + expansion).slice(0, MAX_RESOLVED_LENGTH);
        cursor = value.length;
        break;
      }
      replaced += expansion;
      cursor = matchIndex + match[0].length;
    }

    if (cursor < value.length) {
      replaced += value.slice(cursor);
    }

    if (replaced.length > MAX_RESOLVED_LENGTH) {
      replaced = replaced.slice(0, MAX_RESOLVED_LENGTH);
    }

    if (budget.steps < MAX_RESOLVE_STEPS_PER_TOKEN) {
      memoByDepth.set(cacheKey, replaced);
    }
    if (remainingDepth === MAX_RESOLVE_DEPTH) {
      resolved.set(name, replaced);
    }

    return replaced;
  };

  for (const name of raw.keys()) resolveValue(name, new Set(), new Map(), { steps: 0 });

  const byValue = new Map<string, string[]>();

  const remember = (value: string, token: string) => {
    const key = value.toLowerCase();
    const list = byValue.get(key) ?? [];

    if (!list.includes(token)) list.push(token);

    byValue.set(key, list);
  };

  for (const [name, value] of resolved) {
    remember(value, name);

    remember(remToPx(value), name);

    remember(normalizeFontFamily(value), name);
  }

  return { raw, resolved, byValue };
}

function haystack(html: string, inspect: InspectFrame) {
  return `${html}\n${JSON.stringify(inspect)}`;
}

function familyNames(stack: string) {
  return stack
    .split(",")
    .map((part) => part.replace(/["']/g, "").trim().toLowerCase())
    .filter((part) => part.length > 0);
}

function finding(rule: string, source: string, message: string) {
  return { rule, source, message } satisfies FrameLintFinding;
}

function guardrailSectionsText(designMd: string) {
  const sections: string[] = [];
  for (const heading of ["## Guardrails", "## Rejected looks"]) {
    const part = designMd.split(heading)[1];
    if (part !== undefined) {
      sections.push(part.split(/\n##\s+/)[0] ?? part);
    }
  }
  return sections.length > 0 ? sections.join("\n") : designMd;
}

export function designRejectsHex(designMd: string, hex: string) {
  const needle = hex.toLowerCase();
  const negative = /\b(?:never|no|avoid|reject(?:ed)?|forbid(?:den)?|disallow(?:ed)?|don't|do not)\b/i;

  for (const line of guardrailSectionsText(designMd).split("\n")) {
    if (line.toLowerCase().includes(needle) && negative.test(line)) {
      return true;
    }
  }

  return false;
}

export function frameLintFindings(input: {
  readonly html: string;
  readonly inspect: InspectFrame;
  readonly sources: FrameLintSources;
}) {
  const inspect = input.inspect;
  const findings: FrameLintFinding[] = [];
  const text = haystack(input.html, inspect);

  for (const needle of input.sources.unslopNeedles) {
    if (needle === "·" || needle === "•" || needle === "/" || needle === "|") continue;

    if (input.sources.allowedFamilies.has(needle.toLowerCase())) continue;

    if (needle === "01" || needle === "02") {
      if (new RegExp(`(?:^|[^\\d])${needle}(?:\\s*//|\\s*</)`, "m").test(input.html)) {
        findings.push(finding("unslop", "skills/unslop-ui/SKILL.md", `false step marker ${needle}`));
      }

      continue;
    }

    if (needle.toLowerCase() === "inter") {
      const allFamilies = [
        ...extractFontFamilies(input.html),
        ...(inspect.design.fonts ?? []),
      ].flatMap((decl) =>
        decl.split(",").map((part) => part.replace(/["']/g, "").trim().toLowerCase()),
      );
      if (allFamilies.includes("inter")) {
        findings.push(
          finding("unslop", "skills/unslop-ui/SKILL.md", `matched unslop needle ${needle}`),
        );
      }
      continue;
    }

    if (needlePattern(needle).test(text)) {
      findings.push(
        finding("unslop", "skills/unslop-ui/SKILL.md", `matched unslop needle ${needle}`),
      );
    }
  }

  if (
    designRejectsHex(input.sources.designMd, "#000000") &&
    /#000000\b|#000\b|rgb\(\s*0\s*,\s*0\s*,\s*0\s*\)/i.test(text)
  ) {
    findings.push(finding("design", "DESIGN.md", "pure #000000 is rejected"));
  }

  if (
    designRejectsHex(input.sources.designMd, "#ffffff") &&
    /#ffffff\b|#fff\b|rgb\(\s*255\s*,\s*255\s*,\s*255\s*\)/i.test(text)
  ) {
    findings.push(finding("design", "DESIGN.md", "pure #ffffff is rejected"));
  }

  if (
    input.sources.designMd.toLowerCase().includes("gradient text") &&
    /background-clip:\s*text/i.test(input.html)
  ) {
    findings.push(finding("design", "DESIGN.md", "gradient text is rejected"));
  }

  if (input.sources.designMd.toLowerCase().includes("side stripe")) {
    const stripe = /border-left:\s*([2-9]|\d{2,})px/i.exec(input.html);

    if (stripe) {
      findings.push(finding("design", "DESIGN.md", `thick side stripe (${stripe[0]})`));
    }
  }

  if (input.sources.designMd.toLowerCase().includes("uppercase")) {
    if (/text-transform:\s*uppercase/i.test(input.html) && /\/\/|eyebrow/i.test(input.html)) {
      findings.push(finding("design", "DESIGN.md", "uppercase eyebrow is rejected"));
    }
  }

  const htmlFonts = extractFontFamilies(input.html);
  const fonts = [...(inspect.design.fonts ?? []), ...htmlFonts];

  for (const stack of fonts) {
    for (const family of familyNames(stack)) {
      if (family.startsWith("var(")) continue;

      if (!input.sources.allowedFamilies.has(family)) {
        findings.push(
          finding("design", "DESIGN.md", `type family ${family} is outside the allowed families`),
        );
      }
    }
  }

  const tokens = tokenIndex(input.sources.tokensCss);

  for (const rawFont of htmlFonts) {
    const normalizedRaw = rawFont.replace(/\s+/g, " ").trim();

    if (/^var\(/i.test(normalizedRaw)) continue;

    const keys = [normalizedRaw.toLowerCase(), normalizeFontFamily(normalizedRaw)];
    const matched = keys.flatMap((key) => tokens.byValue.get(key) ?? []);

    if (matched.length > 0) {
      findings.push(
        finding(
          "token",
          "design-system/tokens.css",
          `hard-coded ${normalizedRaw} matches ${[...new Set(matched)].join(", ")}`,
        ),
      );
    }
  }

  const literals = [
    ...input.html.matchAll(/#(?:[0-9a-f]{3,8})\b/gi),
    ...input.html.matchAll(/oklch\([^)]+\)/gi),
    ...input.html.matchAll(/rgba?\([^)]+\)/gi),
    ...input.html.matchAll(/(?<![\w-])-?(?:\d*\.)?\d+(?:px|rem)\b/g),
  ].flatMap((match) => (match[0] === undefined ? [] : [match[0]]));

  for (const literal of literals) {
    if (SKIP_LENGTHS.has(literal.toLowerCase())) continue;

    const keys = [normalizeColor(literal), remToPx(literal).toLowerCase()];
    const matched = keys.flatMap((key) => tokens.byValue.get(key) ?? []);

    if (matched.length > 0) {
      findings.push(
        finding(
          "token",
          "design-system/tokens.css",
          `hard-coded ${literal} matches ${[...new Set(matched)].join(", ")}`,
        ),
      );
    }
  }

  const unique = new Map<string, FrameLintFinding>();

  for (const item of findings) unique.set(`${item.rule}:${item.message}`, item);

  return [...unique.values()];
}

function usage() {
  console.error(
    "Usage: node tools/canvas/frame-lint.ts --html <frame.html> --inspect <inspect.json>",
  );
}

function main() {
  const { values } = parseArgs({
    options: {
      html: { type: "string" },
      inspect: { type: "string" },
    },
  });

  if (!values.html || !values.inspect) {
    usage();

    process.exit(2);
  }

  let html: string;
  let inspect: InspectFrame;

  try {
    html = readFileSync(values.html, "utf8");

    inspect = parseInspectFrame(readFileSync(values.inspect, "utf8"));
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);

    console.error(message);

    process.exit(2);
  }

  const findings = frameLintFindings({
    html,
    inspect,
    sources: loadFrameLintSources(ROOT),
  });

  if (findings.length === 0) return;

  for (const item of findings) {
    console.log(`${item.rule}\t${item.source}\t${item.message}`);
  }

  process.exit(1);
}

const entry = process.argv[1];

const isMain =
  entry !== undefined && realpathSync(entry) === realpathSync(fileURLToPath(import.meta.url));

if (isMain) {
  main();
}
