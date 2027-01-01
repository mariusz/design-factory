import { execFileSync } from "node:child_process";
import {
  existsSync,
  mkdtempSync,
  mkdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

import {
  lintRepo,
  listLintFiles,
  loadExamplePatterns,
  loadPrivatePatterns,
  trackedFilesContainingPatterns,
} from "./lint.ts";

const root = fileURLToPath(new URL("..", import.meta.url));

describe("repo lint", () => {
  it("finds no vendor branding or private patterns in the committed tree", () => {
    expect(lintRepo(root)).toEqual([]);
  });

  it("scans tools/lint.ts instead of skipping it", () => {
    expect(listLintFiles(root)).toContain("tools/lint.ts");

    const source = readFileSync(path.join(root, "tools/lint.ts"), "utf8");

    expect(source).not.toMatch(/relative === ["']tools\/lint\.ts["']/);
    expect(source).not.toMatch(/skip.*lint\.ts/i);
  });

  it("fails when a private-pattern entry appears in a tracked file", () => {
    const patterns = [...loadExamplePatterns(root), ...loadPrivatePatterns(root)];

    expect(patterns.length).toBeGreaterThan(0);
    expect(trackedFilesContainingPatterns(root, patterns)).toEqual([]);
  });

  it("fails when lint.ts itself contains a loaded private pattern", () => {
    const directory = mkdtempSync(path.join(tmpdir(), "lint-self-"));
    const marker = "PRIVACY_SWEEP_MARKER_7f3a";

    mkdirSync(path.join(directory, "tools"));
    writeFileSync(path.join(directory, ".private-patterns"), `${marker}\n`);
    writeFileSync(path.join(directory, "tools/lint.ts"), `export const leak = "${marker}";\n`);

    expect(listLintFiles(directory)).toContain("tools/lint.ts");
    expect(lintRepo(directory).join("\n")).toMatch(/tools\/lint\.ts/);
  });

  it("reads private patterns from the environment when the file is absent", () => {
    const directory = mkdtempSync(path.join(tmpdir(), "lint-env-"));
    const marker = "PRIVACY_ENV_MARKER_91bc";

    writeFileSync(path.join(directory, "note.txt"), `contains ${marker}\n`);

    expect(lintRepo(directory, { env: { PRIVATE_PATTERNS: marker } }).join("\n")).toMatch(
      /note\.txt/,
    );
  });

  it("keeps example placeholders out of every other tracked file", () => {
    const tracked = execFileSync("git", ["ls-files"], { cwd: root, encoding: "utf8" })
      .split("\n")
      .filter(
        (file) =>
          file.length > 0 &&
          file !== ".private-patterns.example" &&
          existsSync(path.join(root, file)),
      );

    for (const pattern of loadExamplePatterns(root)) {
      for (const file of tracked) {
        expect(readFileSync(path.join(root, file), "utf8")).not.toContain(pattern);
      }
    }
  });

  it("reports a hit when a tracked file contains a private-pattern entry", () => {
    const directory = mkdtempSync(path.join(tmpdir(), "lint-tracked-hit-"));
    const marker = "PRIVACY_TRACKED_MARKER_4a2c";

    execFileSync("git", ["init"], { cwd: directory });
    writeFileSync(path.join(directory, "leaked.txt"), `secret ${marker} value\n`);
    execFileSync("git", ["add", "leaked.txt"], { cwd: directory });

    expect(trackedFilesContainingPatterns(directory, [marker])).toEqual([
      "leaked.txt: contains a private-pattern entry",
    ]);
  });

  it("fails when .private-patterns is tracked by git", () => {
    const directory = mkdtempSync(path.join(tmpdir(), "lint-tracked-patterns-"));

    execFileSync("git", ["init"], { cwd: directory });
    writeFileSync(path.join(directory, ".private-patterns"), "SECRET_ENTRY\n");
    execFileSync("git", ["add", "-f", ".private-patterns"], { cwd: directory });

    expect(trackedFilesContainingPatterns(directory, ["SECRET_ENTRY"])).toEqual([
      ".private-patterns: must not be tracked by git",
    ]);
  });

  it("skips unstaged deleted tracked files without throwing ENOENT", () => {
    const directory = mkdtempSync(path.join(tmpdir(), "lint-deleted-tracked-"));
    const marker = "PRIVACY_DELETED_MARKER_8e1f";

    execFileSync("git", ["init"], { cwd: directory });
    writeFileSync(path.join(directory, "gone.txt"), "clean\n");
    execFileSync("git", ["add", "gone.txt"], { cwd: directory });
    rmSync(path.join(directory, "gone.txt"));

    expect(trackedFilesContainingPatterns(directory, [marker])).toEqual([]);
  });

  it("allows copying .private-patterns.example to .private-patterns while still checking vendor rules", () => {
    const directory = mkdtempSync(path.join(tmpdir(), "lint-example-copy-"));
    const exampleContent = "PRIVACY_EXAMPLE_MARKER_3d9b\n";

    writeFileSync(path.join(directory, ".private-patterns.example"), exampleContent);
    writeFileSync(path.join(directory, ".private-patterns"), exampleContent);

    expect(lintRepo(directory)).toEqual([]);

    const vendor = ["Anthro", "pic"].join("");
    writeFileSync(
      path.join(directory, ".private-patterns.example"),
      `${exampleContent}${vendor}\n`,
    );

    expect(lintRepo(directory)).toEqual([".private-patterns.example: contains vendor name"]);
  });

  it("detects vendor harness name, vendor name, and vendor harness slug", () => {
    const directory = mkdtempSync(path.join(tmpdir(), "lint-vendor-"));
    const harness = ["Cla", "ude"].join("");
    const vendor = ["Anthro", "pic"].join("");
    const harnessSlug = ["cla", "ude", "-code"].join("");

    writeFileSync(path.join(directory, "harness.txt"), `Uses ${harness} here\n`);
    writeFileSync(path.join(directory, "vendor.txt"), `Built by ${vendor}\n`);
    writeFileSync(path.join(directory, "slug.txt"), `Run ${harnessSlug} now\n`);

    expect(lintRepo(directory)).toEqual([
      "harness.txt: contains vendor harness name",
      "slug.txt: contains vendor harness name",
      "slug.txt: contains vendor harness slug",
      "vendor.txt: contains vendor name",
    ]);
  });

  it("skips broken symlinks and directory symlink cycles", () => {
    const directory = mkdtempSync(path.join(tmpdir(), "lint-symlinks-"));

    mkdirSync(path.join(directory, "sub"));
    writeFileSync(path.join(directory, "sub/ok.txt"), "clean\n");
    symlinkSync(path.join(directory, "missing-target"), path.join(directory, "broken-link"));
    symlinkSync(directory, path.join(directory, "sub/cycle"));

    expect(listLintFiles(directory)).toEqual(["sub/ok.txt"]);
    expect(lintRepo(directory)).toEqual([]);
  });
});
