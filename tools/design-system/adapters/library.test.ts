import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

import { lintRepo } from "../../lint.ts";
import { validateDesignSystemComponents } from "../components.ts";
import { applyDesignSystemEmit } from "../emit.ts";
import { loadDesignSystemSource } from "../source.ts";
import { createSkeletonWorkspace } from "../test-skeleton.ts";
import { loadConnectedLibraryDesignSystem } from "./library.ts";

const root = fileURLToPath(new URL("../../..", import.meta.url));

function copyRepo(prefix: string) {
  return createSkeletonWorkspace(prefix, { includeLibraryFixture: true });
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

  it("preserves root + subpath exports, resolves local files and conditional CSS exports, validates subpath-only --components, and records local --tokens provenance", () => {
    const dir = copyRepo("ds-lib-exports-");
    try {
      // 1. Subpath-only npm package: rejects unknown root --components, binds known subpath component
      const subPkg = path.join(dir, "node_modules/@acme/subpaths");
      mkdirSync(path.join(subPkg, "dist"), { recursive: true });
      writeFileSync(
        path.join(subPkg, "package.json"),
        JSON.stringify({
          name: "@acme/subpaths",
          version: "1.0.0",
          exports: {
            "./button": { types: "./dist/button.d.ts", import: "./dist/button.js" },
            "./styles.css": { import: "./dist/theme.css", default: "./dist/theme.css" },
          },
        }),
      );
      writeFileSync(path.join(subPkg, "dist/button.d.ts"), "export declare const Button: () => void;\n");
      writeFileSync(path.join(subPkg, "dist/button.js"), "export const Button = () => {};\n");
      writeFileSync(path.join(subPkg, "dist/theme.css"), ":root { --acme-sub: #123456; }\n");

      const subIr = loadConnectedLibraryDesignSystem({
        root: dir,
        packageName: "@acme/subpaths",
        components: ["Button"],
      });
      expect(subIr.source.library?.components?.button?.importPath).toBe("@acme/subpaths/button");
      expect(subIr.source.library?.stylesheet).toBe("@acme/subpaths/styles.css");

      expect(() =>
        loadConnectedLibraryDesignSystem({
          root: dir,
          packageName: "@acme/subpaths",
          components: ["MissingWidget"],
        }),
      ).toThrow(/does not export a root entry/);

      // 2. Local library resolves actual runtime files + records explicit --tokens as local provenance
      const localUi = path.join(dir, "ui");
      mkdirSync(path.join(localUi, "dist"), { recursive: true });
      writeFileSync(
        path.join(localUi, "package.json"),
        JSON.stringify({
          name: "local-ui",
          types: "./dist/index.d.ts",
          exports: {
            ".": { import: "./dist/index.js" },
            "./button": { types: "./dist/button.d.ts", import: "./dist/button.js" },
          },
        }),
      );
      writeFileSync(path.join(localUi, "dist/index.d.ts"), "export declare const Card: () => void;\n");
      writeFileSync(path.join(localUi, "dist/index.js"), "export const Card = () => {};\n");
      writeFileSync(path.join(localUi, "dist/button.d.ts"), "export declare const Button: () => void;\n");
      writeFileSync(path.join(localUi, "dist/button.js"), "export const Button = () => {};\n");
      writeFileSync(path.join(dir, "custom-tokens.css"), ":root { --local-brand: #2563eb; }\n");

      const localIr = loadConnectedLibraryDesignSystem({
        root: dir,
        libraryPath: "ui",
        tokensPath: "custom-tokens.css",
      });
      expect(localIr.source.library?.components?.card?.importPath).toBe("./ui/dist/index.js");
      expect(localIr.source.library?.components?.button?.importPath).toBe("./ui/dist/button.js");
      expect(localIr.source.tokens).toEqual({ kind: "local", ref: "custom-tokens.css" });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
