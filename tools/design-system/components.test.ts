import { cpSync, mkdtempSync, readFileSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

import { loadDesignSystemComponents, validateDesignSystemComponents } from "./components.ts";

const root = fileURLToPath(new URL("../..", import.meta.url));

function copyRepo(prefix: string) {
  const dir = mkdtempSync(path.join(tmpdir(), prefix));
  cpSync(root, dir, {
    recursive: true,
    filter: (source) => !source.includes(`${path.sep}node_modules`) && !source.includes(`${path.sep}.git`),
  });
  return dir;
}

describe("design system component bundles", () => {
  it("loads and validates every committed component bundle (html + css + spec.yaml + guidelines.yaml + description.md)", () => {
    const components = loadDesignSystemComponents(root);
    expect(components.length).toBe(8);
    expect(components.map((c) => c.slug)).toContain("button");
    expect(components.map((c) => c.slug)).toContain("data-table");
    expect(validateDesignSystemComponents(root)).toEqual([]);
  });

  it("rejects a component missing description.md or containing legacy rules.yaml", () => {
    const dir = copyRepo("ds-comp-missing-");
    try {
      unlinkSync(path.join(dir, "design-system/components/button/description.md"));
      writeFileSync(path.join(dir, "design-system/components/badge/rules.yaml"), "name: badge\n");
      const output = validateDesignSystemComponents(dir).join("\n");
      expect(output).toMatch(/missing required file description\.md/);
      expect(output).toMatch(/legacy rules\.yaml/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("rejects a Spectacular spec.yaml with an undefined token or DSPEC rule violation", () => {
    const dir = copyRepo("ds-comp-spec-");
    try {
      const specPath = path.join(dir, "design-system/components/badge/spec.yaml");
      const raw = readFileSync(specPath, "utf8");

      writeFileSync(specPath, raw.replace("$token: --muted", "$token: --not-in-tokens"));
      expect(validateDesignSystemComponents(dir).join("\n")).toMatch(/--not-in-tokens.*not defined/);

      writeFileSync(specPath, raw.replace("#/props/label", "#/props/missingProp"));
      expect(validateDesignSystemComponents(dir).join("\n")).toMatch(/DSPEC-02/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("rejects a guidelines.yaml with schema errors, wrong concern, or missing check path", () => {
    const dir = copyRepo("ds-comp-guidelines-");
    try {
      const guidelinesPath = path.join(dir, "design-system/components/badge/guidelines.yaml");
      const raw = readFileSync(guidelinesPath, "utf8");

      writeFileSync(guidelinesPath, raw.replace("concern: badge", "concern: wrong-slug"));
      expect(validateDesignSystemComponents(dir).join("\n")).toMatch(/meta\.concern.*must match/);

      writeFileSync(guidelinesPath, raw.replace("level: must-not", "level: forbidden"));
      expect(validateDesignSystemComponents(dir).join("\n")).toMatch(/guidelines\.yaml: schema/);

      writeFileSync(
        guidelinesPath,
        raw.replace("tools/canvas/frame-lint.ts", "tools/does-not-exist.ts"),
      );
      expect(validateDesignSystemComponents(dir).join("\n")).toMatch(/does not exist/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("rejects raw hex colors or undefined tokens in component.css and slop in component.html", () => {
    const dir = copyRepo("ds-comp-slop-");
    try {
      const cssPath = path.join(dir, "design-system/components/notice/component.css");
      const rawCss = readFileSync(cssPath, "utf8");
      writeFileSync(cssPath, `${rawCss}\n.ds-notice { color: #000000; border-color: var(--ghost-token); }\n`);
      const cssFindings = validateDesignSystemComponents(dir).join("\n");
      expect(cssFindings).toMatch(/raw hex color/);
      expect(cssFindings).toMatch(/--ghost-token.*not defined/);

      const htmlPath = path.join(dir, "design-system/components/button/component.html");
      writeFileSync(htmlPath, `<button class="ds-btn">Submit</button>\n`);
      expect(validateDesignSystemComponents(dir).join("\n")).toMatch(/frame-lint|Submit/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
