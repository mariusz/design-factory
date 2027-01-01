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
        importPath: "./tools/design-system/fixtures/library/index.js",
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
      expect(subIr.source.library?.components?.["button"]?.importPath).toBe("@acme/subpaths/button");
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
      expect(localIr.source.library?.components?.["card"]?.importPath).toBe("./ui/dist/index.js");
      expect(localIr.source.library?.components?.["button"]?.importPath).toBe("./ui/dist/button.js");
      expect(localIr.source.tokens).toEqual({ kind: "local", ref: "custom-tokens.css" });

      // 3. Rejects degenerate packageName "."
      expect(() =>
        loadConnectedLibraryDesignSystem({ root: dir, packageName: "." }),
      ).toThrow(/Invalid package name/);

      // 4. Excludes named interface exports, preserves package stylesheet with --tokens, and omits unexported pkg.style
      const strictPkg = path.join(dir, "node_modules/@acme/strict");
      mkdirSync(path.join(strictPkg, "dist"), { recursive: true });
      writeFileSync(
        path.join(strictPkg, "package.json"),
        JSON.stringify({
          name: "@acme/strict",
          version: "1.0.0",
          style: "./dist/private.css",
          exports: {
            ".": { types: "./dist/index.d.ts", import: "./dist/index.js" },
          },
        }),
      );
      writeFileSync(
        path.join(strictPkg, "dist/index.d.ts"),
        `interface ButtonSize { size: string; }\ndeclare const ActionButton: () => void;\nexport { ButtonSize, ActionButton };\n`,
      );
      writeFileSync(path.join(strictPkg, "dist/index.js"), "export const ActionButton = () => {};\n");
      writeFileSync(path.join(strictPkg, "dist/private.css"), ":root { --strict-color: #111111; }\n");

      const strictIr = loadConnectedLibraryDesignSystem({
        root: dir,
        packageName: "@acme/strict",
      });
      expect(strictIr.components.map((c) => c.exportName)).toEqual(["ActionButton"]);
      expect(strictIr.source.library?.stylesheet).toBeUndefined();

      // Passing --tokens preserves public package stylesheet binding
      const subWithTokens = loadConnectedLibraryDesignSystem({
        root: dir,
        packageName: "@acme/subpaths",
        tokensPath: "custom-tokens.css",
        components: ["Button"],
      });
      expect(subWithTokens.source.library?.stylesheet).toBe("@acme/subpaths/styles.css");
      expect(subWithTokens.source.tokens).toEqual({ kind: "local", ref: "custom-tokens.css" });

      // 5. TypeScript extension substitution (./dist/button.js -> ./dist/button.d.ts) and `import type` exclusion
      const jsSubPkg = path.join(dir, "node_modules/@acme/js-sub");
      mkdirSync(path.join(jsSubPkg, "dist"), { recursive: true });
      writeFileSync(
        path.join(jsSubPkg, "package.json"),
        JSON.stringify({
          name: "@acme/js-sub",
          version: "1.0.0",
          exports: {
            "./button": "./dist/button.js",
          },
        }),
      );
      writeFileSync(
        path.join(jsSubPkg, "dist/button.d.ts"),
        `import type { ButtonSize } from "./types.js";\ndeclare const Button: () => void;\nexport { ButtonSize, Button };\n`,
      );
      writeFileSync(path.join(jsSubPkg, "dist/button.js"), "export const Button = () => {};\n");
      const jsSubIr = loadConnectedLibraryDesignSystem({
        root: dir,
        packageName: "@acme/js-sub",
        components: ["Button"],
      });
      expect(jsSubIr.components.map((c) => c.exportName)).toEqual(["Button"]);
      expect(jsSubIr.source.library?.components?.["button"]?.importPath).toBe("@acme/js-sub/button");

      // 6. Strips JSDoc comments, excludes `import type * as Ns` and transitive type-only re-exports, and rejects declaration-only local libraries
      const chainPkg = path.join(dir, "node_modules/@acme/chain");
      mkdirSync(path.join(chainPkg, "dist"), { recursive: true });
      writeFileSync(
        path.join(chainPkg, "package.json"),
        JSON.stringify({ name: "@acme/chain", version: "1.0.0", main: "./dist/index.js", types: "./dist/index.d.ts" }),
      );
      writeFileSync(path.join(chainPkg, "dist/index.js"), "export const RealButton = () => {};\n");
      writeFileSync(path.join(chainPkg, "dist/types.d.mts"), "export interface HiddenSize { px: number; }\n");
      writeFileSync(path.join(chainPkg, "dist/mid.d.mts"), `export { HiddenSize } from "./types.mjs";\n`);
      writeFileSync(
        path.join(chainPkg, "dist/index.d.ts"),
        `/**\n * Example:\n * export declare const FakeExample: () => void;\n */\nimport type * as TypeNs from "./types.mjs";\nimport { HiddenSize } from "./mid.mjs";\nexport declare const RealButton: () => void; interface InlineTheme { c: string; } export{TypeNs,HiddenSize,InlineTheme};\n`,
      );
      const chainIr = loadConnectedLibraryDesignSystem({ root: dir, packageName: "@acme/chain" });
      expect(chainIr.components.map((c) => c.exportName)).toEqual(["RealButton"]);

      const declOnlyLocal = path.join(dir, "decl-only");
      mkdirSync(declOnlyLocal, { recursive: true });
      writeFileSync(path.join(declOnlyLocal, "package.json"), JSON.stringify({ name: "decl-only", types: "index.d.ts" }));
      writeFileSync(path.join(declOnlyLocal, "index.d.ts"), "export declare const Ghost: () => void;\n");
      expect(() =>
        loadConnectedLibraryDesignSystem({ root: dir, libraryPath: "decl-only" }),
      ).toThrow(/no resolvable runtime entry/);

      // 7. Preserves exports & framework when style is an array and resolves Node export fallback arrays
      const arrayExportPkg = path.join(dir, "node_modules/@acme/arr-exports");
      mkdirSync(path.join(arrayExportPkg, "dist"), { recursive: true });
      writeFileSync(
        path.join(arrayExportPkg, "package.json"),
        JSON.stringify({
          name: "@acme/arr-exports",
          version: "1.2.3",
          style: ["./dist/private.css"],
          peerDependencies: { react: "^19.0.0" },
          exports: {
            "./button": [{ types: "./dist/button.d.ts", import: "./dist/button.js" }, "./dist/button.js"],
          },
        }),
      );
      writeFileSync(path.join(arrayExportPkg, "dist/button.d.ts"), "export declare const Button: () => void;\n");
      writeFileSync(path.join(arrayExportPkg, "dist/button.js"), "export const Button = () => {};\n");
      writeFileSync(path.join(arrayExportPkg, "dist/private.css"), ":root { --arr-accent: #1d4ed8; }\n");

      const arrIr = loadConnectedLibraryDesignSystem({ root: dir, packageName: "@acme/arr-exports" });
      expect(arrIr.source.library?.framework).toBe("react");
      expect(arrIr.source.library?.stylesheet).toBeUndefined();
      expect(arrIr.components.map((c) => c.exportName)).toEqual(["Button"]);
      expect(arrIr.source.library?.components?.["button"]?.importPath).toBe("@acme/arr-exports/button");

      // Top-level export array resolves root entry
      const topArrPkg = path.join(dir, "node_modules/@acme/top-arr");
      mkdirSync(path.join(topArrPkg, "dist"), { recursive: true });
      writeFileSync(
        path.join(topArrPkg, "package.json"),
        JSON.stringify({ name: "@acme/top-arr", version: "1.0.0", exports: ["./dist/button.js"] }),
      );
      writeFileSync(path.join(topArrPkg, "dist/button.d.ts"), "export declare const Button: () => void;\n");
      writeFileSync(path.join(topArrPkg, "dist/button.js"), "export const Button = () => {};\n");
      const topArrIr = loadConnectedLibraryDesignSystem({ root: dir, packageName: "@acme/top-arr" });
      expect(topArrIr.components.map((c) => c.exportName)).toEqual(["Button"]);

      // Runtime export without declarations marks discovery incomplete;
      // [null, "./dist/fallback.js"] falls through to the second entry, while { import: null, default: ... } blocks fallback
      const partialPkg = path.join(dir, "node_modules/@acme/partial-types");
      mkdirSync(path.join(partialPkg, "dist"), { recursive: true });
      writeFileSync(
        path.join(partialPkg, "package.json"),
        JSON.stringify({
          name: "@acme/partial-types",
          version: "1.0.0",
          exports: {
            "./card": "./dist/card.js",
            "./button": "./dist/button.js",
            "./fallback": [null, "./dist/fallback.js"],
            "./blocked": { import: null, default: "./dist/blocked.js" },
          },
        }),
      );
      writeFileSync(path.join(partialPkg, "dist/card.d.ts"), "export declare const Card: () => void;\n");
      writeFileSync(path.join(partialPkg, "dist/card.js"), "export const Card = () => {};\n");
      writeFileSync(path.join(partialPkg, "dist/button.js"), "export const Button = () => {};\n");
      writeFileSync(path.join(partialPkg, "dist/fallback.d.ts"), "export declare const Fallback: () => void;\n");
      writeFileSync(path.join(partialPkg, "dist/fallback.js"), "export const Fallback = () => {};\n");
      writeFileSync(path.join(partialPkg, "dist/blocked.d.ts"), "export declare const Blocked: () => void;\n");
      writeFileSync(path.join(partialPkg, "dist/blocked.js"), "export const Blocked = () => {};\n");

      const partialIr = loadConnectedLibraryDesignSystem({ root: dir, packageName: "@acme/partial-types" });
      expect(partialIr.components.map((c) => c.exportName)).toEqual(["Card", "Fallback"]);
      expect(partialIr.incompleteComponentDiscovery).toBe(true);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
