#!/usr/bin/env node
import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, realpathSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

const SKIP_DIRS_ANYWHERE = new Set([".git", "node_modules"]);
const SKIP_ROOT_BUILD_DIRS = new Set(["coverage", "dist"]);

const PATTERN_FILE = ".private-patterns";

const PATTERN_EXAMPLE = ".private-patterns.example";

type LintRule = {
  readonly pattern: RegExp;
  readonly label: string;
};

function vendorRules(): LintRule[] {
  const harness = ["Cla", "ude"].join("");
  const vendor = ["Anthro", "pic"].join("");
  const harnessSlug = ["cla", "ude", "-code"].join("");

  return [
    { pattern: new RegExp(`\\b${harness}\\b`, "i"), label: "vendor harness name" },
    { pattern: new RegExp(`\\b${vendor}\\b`, "i"), label: "vendor name" },
    { pattern: new RegExp(harnessSlug, "i"), label: "vendor harness slug" },
  ];
}

function parsePatternLines(text: string) {
  return text
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line.length > 0 && !line.startsWith("#"));
}

export function loadPrivatePatterns(root: string, env: NodeJS.ProcessEnv = process.env) {
  const patterns: string[] = [];
  const filePath = path.join(root, PATTERN_FILE);

  if (existsSync(filePath)) {
    patterns.push(...parsePatternLines(readFileSync(filePath, "utf8")));
  }

  const fromEnv = env["PRIVATE_PATTERNS"];

  if (fromEnv !== undefined && fromEnv.trim().length > 0) {
    patterns.push(...parsePatternLines(fromEnv.replaceAll(",", "\n")));
  }

  return [...new Set(patterns)];
}

export function loadExamplePatterns(root: string) {
  const filePath = path.join(root, PATTERN_EXAMPLE);

  if (!existsSync(filePath)) return [];

  return parsePatternLines(readFileSync(filePath, "utf8"));
}

function walk(directory: string, root: string, files: string[]) {
  const isRoot = directory === root;
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    if (
      SKIP_DIRS_ANYWHERE.has(entry.name) ||
      (isRoot && SKIP_ROOT_BUILD_DIRS.has(entry.name)) ||
      entry.isSymbolicLink()
    ) {
      continue;
    }

    const full = path.join(directory, entry.name);

    if (entry.isDirectory()) {
      walk(full, root, files);
      continue;
    }

    if (entry.isFile()) {
      files.push(full);
    }
  }
}

export function listLintFiles(root: string) {
  const files: string[] = [];

  walk(root, root, files);

  return files.map((file) => path.relative(root, file)).sort();
}

function isBinary(buffer: Buffer) {
  return buffer.includes(0);
}

function escapeRegExp(value: string) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

export function lintRepo(
  root: string,
  options: {
    readonly env?: NodeJS.ProcessEnv;
    readonly extraPrivatePatterns?: readonly string[];
  } = {},
) {
  const findings: string[] = [];
  const files = listLintFiles(root);
  const baseRules = vendorRules();
  const combinedPrivate = [
    ...new Set([...loadPrivatePatterns(root, options.env), ...(options.extraPrivatePatterns ?? [])]),
  ];
  const privateRules = combinedPrivate.map((literal) => ({
    pattern: new RegExp(escapeRegExp(literal), "i"),
    label: "private pattern",
  }));

  for (const relative of files) {
    if (relative === PATTERN_FILE) continue;

    const buffer = readFileSync(path.join(root, relative));

    if (isBinary(buffer)) continue;

    const text = buffer.toString("utf8");
    const rules = relative === PATTERN_EXAMPLE ? baseRules : [...baseRules, ...privateRules];

    for (const rule of rules) {
      if (rule.pattern.test(text)) {
        findings.push(`${relative}: contains ${rule.label}`);
      }
    }
  }

  return findings;
}

export function trackedFilesContainingPatterns(root: string, patterns: readonly string[]) {
  const tracked = execFileSync("git", ["ls-files", "-z"], {
    cwd: root,
    encoding: "utf8",
  })
    .split("\0")
    .filter((file) => file.length > 0);

  const hits: string[] = [];

  for (const relative of tracked) {
    if (relative === PATTERN_FILE) {
      hits.push(`${PATTERN_FILE}: must not be tracked by git`);
      continue;
    }

    if (relative === PATTERN_EXAMPLE) continue;

    const fullPath = path.join(root, relative);

    if (!existsSync(fullPath)) continue;

    const buffer = readFileSync(fullPath);

    if (isBinary(buffer)) continue;

    const text = buffer.toString("utf8");

    for (const pattern of patterns) {
      if (text.toLowerCase().includes(pattern.toLowerCase())) {
        hits.push(`${relative}: contains a private-pattern entry`);
      }
    }
  }

  return hits;
}

function main() {
  const findings = [
    ...lintRepo(ROOT),
    ...trackedFilesContainingPatterns(ROOT, [
      ...loadExamplePatterns(ROOT),
      ...loadPrivatePatterns(ROOT),
    ]),
  ];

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
