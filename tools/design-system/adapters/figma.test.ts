import { cpSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

import { frameLintFindings, loadFrameLintSources } from "../../canvas/frame-lint.ts";
import { validateDesignSystemComponents } from "../components.ts";
import { applyDesignSystemEmit } from "../emit.ts";
import { loadFigmaDesignSystem } from "./figma.ts";

const root = fileURLToPath(new URL("../../..", import.meta.url));
const dtcgFixture = path.join(root, "tools/design-system/fixtures/figma/dtcg-tokens.json");
const variablesFixture = path.join(root, "tools/design-system/fixtures/figma/variables-api.json");

function copyRepo(prefix: string) {
  const dir = mkdtempSync(path.join(tmpdir(), prefix));
  cpSync(root, dir, {
    recursive: true,
    filter: (source) => !source.includes(`${path.sep}node_modules`) && !source.includes(`${path.sep}.git`),
  });
  return dir;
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
});
