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
  it("loads and validates every committed component bundle (html + css + rules.yaml + description.md)", () => {
    const components = loadDesignSystemComponents(root);
    expect(components.length).toBe(8);
    expect(components.map((c) => c.slug)).toContain("button");
    expect(components.map((c) => c.slug)).toContain("data-table");
    expect(validateDesignSystemComponents(root)).toEqual([]);
  });

  it("rejects a component missing description.md", () => {
    const dir = copyRepo("ds-comp-missing-");
    try {
      unlinkSync(path.join(dir, "design-system/components/button/description.md"));
      expect(validateDesignSystemComponents(dir).join("\n")).toMatch(/missing required file description\.md/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("rejects a component whose rules.yaml omits whenNotToUse or names an undefined token", () => {
    const dir = copyRepo("ds-comp-rules-");
    try {
      const rulesPath = path.join(dir, "design-system/components/badge/rules.yaml");
      const raw = readFileSync(rulesPath, "utf8");
      writeFileSync(rulesPath, raw.replace("- --muted", "- --not-in-tokens"));
      expect(validateDesignSystemComponents(dir).join("\n")).toMatch(/--not-in-tokens.*not defined/);

      writeFileSync(rulesPath, raw.replace(/whenNotToUse:[\s\S]*$/, ""));
      expect(validateDesignSystemComponents(dir).join("\n")).toMatch(/whenNotToUse/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("rejects raw hex colors in component.css and slop in component.html", () => {
    const dir = copyRepo("ds-comp-slop-");
    try {
      const cssPath = path.join(dir, "design-system/components/notice/component.css");
      writeFileSync(cssPath, `${readFileSync(cssPath, "utf8")}\n.ds-notice { color: #000000; }\n`);
      expect(validateDesignSystemComponents(dir).join("\n")).toMatch(/raw hex color/);

      const htmlPath = path.join(dir, "design-system/components/button/component.html");
      writeFileSync(htmlPath, `<button class="ds-btn">Submit</button>\n`);
      expect(validateDesignSystemComponents(dir).join("\n")).toMatch(/frame-lint|Submit/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
