import { readFileSync, rmSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

import { frameLintFindings, loadFrameLintSources } from "../../canvas/frame-lint.ts";
import { validateDesignSystemComponents } from "../components.ts";
import { applyDesignSystemEmit } from "../emit.ts";
import { createSkeletonWorkspace } from "../test-skeleton.ts";
import { loadFigmaDesignSystem, parseFigmaPayloadToIR } from "./figma.ts";

const root = fileURLToPath(new URL("../../..", import.meta.url));
const dtcgFixture = path.join(root, "tools/design-system/fixtures/figma/dtcg-tokens.json");
const variablesFixture = path.join(root, "tools/design-system/fixtures/figma/variables-api.json");

function copyRepo(prefix: string) {
  return createSkeletonWorkspace(prefix);
}

describe("Figma design system adapter", () => {
  it("parses W3C DTCG JSON with aliases and font families and emits a valid workspace", async () => {
    const ir = await loadFigmaDesignSystem({ inputPath: dtcgFixture, root });

    expect(ir.tokens["--color-brand-primary"]).toBe("#1d4ed8");
    expect(ir.tokens["--color-action-bg"]).toBe("var(--color-brand-primary)");
    expect(ir.tokens["--spacing-md"]).toBe("16px");
    expect(ir.typeFamilies).toEqual(["IBM Plex Sans", "Inter"]);

    const dir = copyRepo("ds-figma-dtcg-");
    try {
      const result = applyDesignSystemEmit(dir, ir);
      expect(result.findings).toEqual([]);
      expect(result.applied).toBe(true);
      expect(validateDesignSystemComponents(dir)).toEqual([]);

      const sources = loadFrameLintSources(dir);
      expect(
        frameLintFindings({
          html: `<style>body { font-family: var(--typography-font-family-body); background: var(--color-brand-surface); }</style><p>Workspace ready.</p>`,
          inspect: { design: { fonts: ["Inter, sans-serif"], backgrounds: ["#ffffff"] } },
          sources,
        }),
      ).toEqual([]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("parses Figma Variables REST API JSON with Light/Dark modes and variable aliases", async () => {
    const ir = await loadFigmaDesignSystem({ inputPath: variablesFixture, root });

    expect(ir.tokens["--color-surface-canvas"]).toBe("#f7fafc");
    expect(ir.tokens["--color-surface-card"]).toBe("var(--color-surface-canvas)");
    expect(ir.tokens["--radius-default"]).toBe("8px");
    expect(ir.modes?.dark?.["--color-surface-canvas"]).toBe("#0f1724");
    expect(ir.typeFamilies).toEqual(["Plus Jakarta Sans"]);

    const mockEmpty: typeof fetch = async () =>
      new Response(JSON.stringify({ meta: { variables: {}, variableCollections: {} } }), { status: 200 });
    await expect(
      loadFigmaDesignSystem({
        fileKey: "empty123",
        env: { FIGMA_TOKEN: "figd_test" },
        fetchImpl: mockEmpty,
      }),
    ).rejects.toThrow(/No Figma variables could be extracted/);

    await expect(
      loadFigmaDesignSystem({ inputPath: variablesFixture, figmaMode: "NonExistent", root }),
    ).rejects.toThrow(/was not found in Figma collections/);
  });

  it("handles live REST API 403 Enterprise gate and missing FIGMA_TOKEN cleanly", async () => {
    await expect(
      loadFigmaDesignSystem({ fileKey: "abc123", env: {} }),
    ).rejects.toThrow(/FIGMA_TOKEN/);

    const mock403: typeof fetch = async () =>
      new Response(JSON.stringify({ err: "Enterprise required" }), { status: 403 });

    await expect(
      loadFigmaDesignSystem({
        fileKey: "abc123",
        env: { FIGMA_TOKEN: "figd_test" },
        fetchImpl: mock403,
      }),
    ).rejects.toThrow(/403 Forbidden.*Enterprise.*Figma MCP.*DTCG/i);

    const mock200: typeof fetch = async () =>
      new Response(readFileSync(variablesFixture, "utf8"), { status: 200 });

    const liveIr = await loadFigmaDesignSystem({
      fileKey: "abc123",
      env: { FIGMA_TOKEN: "figd_test" },
      fetchImpl: mock200,
    });
    expect(liveIr.source.tokens?.ref).toBe("figma-file:abc123");
  });

  it("handles DTCG $root aliases vs sibling root, canonical IR source provenance, secondary mode fonts, and duplicate mode slugs", () => {
    const dtcg = parseFigmaPayloadToIR(
      {
        color: {
          brand: {
            $root: { $type: "color", $value: "#1d4ed8" },
            root: { $type: "color", $value: "#1e3a8a" },
          },
          action: {
            primary: { $type: "color", $value: "{color.brand.$root}" },
            deep: { $type: "color", $value: "{color.brand.root}" },
          },
          accent: {
            $type: "color",
            $value: { colorSpace: "oklch", components: [0.62, "none", 240], alpha: 0.8 },
          },
        },
      },
      { ref: "dtcg.json" },
    );

    expect(dtcg.tokens["--color-brand"]).toBe("#1d4ed8");
    expect(dtcg.tokens["--color-brand-root"]).toBe("#1e3a8a");
    expect(dtcg.tokens["--color-action-primary"]).toBe("var(--color-brand)");
    expect(dtcg.tokens["--color-action-deep"]).toBe("var(--color-brand-root)");
    expect(dtcg.tokens["--color-accent"]).toBe("oklch(0.62 none 240 / 0.8)");

    // Canonical IR with source: {} records the input ref for tokens
    const canonical = parseFigmaPayloadToIR(
      {
        schemaVersion: "1",
        mode: "imported",
        source: {},
        tokens: { "--brand-ink": "#111827" },
        typeFamilies: [],
        components: [],
      },
      { ref: "figma-mcp.json" },
    );
    expect(canonical.source.tokens).toEqual({ kind: "figma", ref: "figma-mcp.json" });

    // Secondary mode fonts are collected into typeFamilies
    const multiMode = parseFigmaPayloadToIR({
      meta: {
        variableCollections: {
          col1: {
            name: "Typography",
            defaultModeId: "m1",
            modes: [
              { modeId: "m1", name: "Default" },
              { modeId: "m2", name: "JP" },
            ],
          },
        },
        variables: {
          v1: {
            name: "font/family/body",
            resolvedType: "STRING",
            variableCollectionId: "col1",
            valuesByMode: {
              m1: "IBM Plex Sans, sans-serif",
              m2: "Noto Sans JP, sans-serif",
            },
          },
        },
      },
    });
    expect(multiMode.typeFamilies).toEqual(["IBM Plex Sans", "Noto Sans JP"]);

    // Duplicate mode slugs within the same collection are rejected
    expect(() =>
      parseFigmaPayloadToIR({
        meta: {
          variableCollections: {
            col1: {
              name: "Theme",
              defaultModeId: "m1",
              modes: [
                { modeId: "m1", name: "Dark" },
                { modeId: "m2", name: "Dark!" },
              ],
            },
          },
          variables: {
            v1: {
              name: "color/bg",
              resolvedType: "COLOR",
              variableCollectionId: "col1",
              valuesByMode: { m1: { r: 0, g: 0, b: 0 }, m2: { r: 1, g: 1, b: 1 } },
            },
          },
        },
      }),
    ).toThrow(/Duplicate Figma mode slug/);
  });
});
