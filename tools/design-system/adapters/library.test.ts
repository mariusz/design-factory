import { cpSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

import { lintRepo } from "../../lint.ts";
import { validateDesignSystemComponents } from "../components.ts";
import { applyDesignSystemEmit } from "../emit.ts";
import { loadDesignSystemSource } from "../source.ts";
import { loadConnectedLibraryDesignSystem } from "./library.ts";

const root = fileURLToPath(new URL("../../..", import.meta.url));

function copyRepo(prefix: string) {
  const dir = mkdtempSync(path.join(tmpdir(), prefix));
  cpSync(root, dir, {
    recursive: true,
    filter: (source) => !source.includes(`${path.sep}node_modules`) && !source.includes(`${path.sep}.git`),
  });
  return dir;
}

describe("Connected library design system adapter", () => {
  it("discovers barrel-exported PascalCase components, filters hooks/types, and emits valid connected bundles", () => {
    const dir = copyRepo("ds-lib-apply-");
    try {
      const ir = loadConnectedLibraryDesignSystem({
        root: dir,
        libraryPath: "tools/design-system/fixtures/library",
      });

      expect(ir.mode).toBe("connected");
      expect(ir.source.library?.framework).toBe("react");
      expect(ir.components.map((c) => c.slug)).toEqual(["button", "status-pill"]);
      expect(ir.tokens["--lib-accent"]).toBe("#2563eb");
      expect(ir.typeFamilies).toEqual(["Geist"]);

      const result = applyDesignSystemEmit(dir, ir);
      expect(result.findings).toEqual([]);
      expect(result.applied).toBe(true);
      expect(existsSync(path.join(dir, "design-system/components/status-pill/component.html"))).toBe(false);
      expect(existsSync(path.join(dir, "design-system/components/button/component.html"))).toBe(false);
      expect(validateDesignSystemComponents(dir)).toEqual([]);
      expect(lintRepo(dir)).toEqual([]);

      const source = loadDesignSystemSource(dir);
      expect(source?.mode).toBe("connected");
      expect(source?.library?.components?.["status-pill"]).toEqual({
        importPath: "./tools/design-system/fixtures/library",
        exportName: "StatusPill",
      });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("rejects missing npm packages, path traversal, and empty component discovery", () => {
    expect(() =>
      loadConnectedLibraryDesignSystem({ root, packageName: "@missing/design-system" }),
    ).toThrow(/not installed in node_modules.*npm install/i);

    expect(() =>
      loadConnectedLibraryDesignSystem({ root, libraryPath: "../../outside" }),
    ).toThrow(/traversal/);

    const dir = copyRepo("ds-lib-empty-");
    try {
      const emptyLib = path.join(dir, "empty-lib");
      mkdirSync(emptyLib, { recursive: true });
      writeFileSync(path.join(emptyLib, "package.json"), JSON.stringify({ name: "empty-lib" }));
      writeFileSync(path.join(emptyLib, "index.d.ts"), "export declare function useHelper(): void;\n");

      expect(() =>
        loadConnectedLibraryDesignSystem({ root: dir, libraryPath: "empty-lib" }),
      ).toThrow(/--components/);

      // package.json traversal entries must be ignored instead of escaping pkgDir
      const traversalLib = path.join(dir, "traversal-lib");
      mkdirSync(traversalLib, { recursive: true });
      writeFileSync(
        path.join(traversalLib, "package.json"),
        JSON.stringify({ name: "traversal-lib", style: "../../tokens.css", types: "../../index.d.ts" }),
      );
      expect(() =>
        loadConnectedLibraryDesignSystem({ root: dir, libraryPath: "traversal-lib" }),
      ).toThrow(/--components/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("supports --components-only split-source composition without overwriting prior tokens", () => {
    const dir = copyRepo("ds-lib-split-");
    try {
      const ir = loadConnectedLibraryDesignSystem({
        root: dir,
        libraryPath: "tools/design-system/fixtures/library",
        componentsOnly: true,
      });

      expect(ir.tokens).toEqual({});
      expect(ir.source.tokens).toBeUndefined();
      expect(ir.components.map((c) => c.slug)).toEqual(["button", "status-pill"]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
