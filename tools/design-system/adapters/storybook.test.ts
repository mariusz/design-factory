import { cpSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

import { validateDesignSystemComponents } from "../components.ts";
import { applyDesignSystemEmit } from "../emit.ts";
import { loadStorybookDesignSystem } from "./storybook.ts";

const root = fileURLToPath(new URL("../../..", import.meta.url));
const sbFixtureDir = path.join(root, "tools/design-system/fixtures/storybook");

function copyRepo(prefix: string) {
  const dir = mkdtempSync(path.join(tmpdir(), prefix));
  cpSync(root, dir, {
    recursive: true,
    filter: (source) => !source.includes(`${path.sep}node_modules`) && !source.includes(`${path.sep}.git`),
  });
  return dir;
}

describe("Storybook design system adapter", () => {
  it("parses Storybook 8 index.json and auto-discovered tokens.css and emits a valid workspace", async () => {
    const ir = await loadStorybookDesignSystem({ storybookDir: sbFixtureDir, root });

    expect(ir.components.map((c) => c.slug)).toEqual(["alert-banner", "button"]);
    const button = ir.components.find((c) => c.slug === "button");
    expect(button?.variants).toEqual(["Ghost", "Primary"]);
    expect(ir.tokens["--sb-accent"]).toBe("#0f766e");
    expect(ir.typeFamilies).toEqual(["IBM Plex Sans"]);

    const dir = copyRepo("ds-sb-apply-");
    try {
      const result = applyDesignSystemEmit(dir, ir);
      expect(result.findings).toEqual([]);
      expect(result.applied).toBe(true);
      expect(validateDesignSystemComponents(dir)).toEqual([]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("parses legacy Storybook stories.json directly", async () => {
    const ir = await loadStorybookDesignSystem({
      storybookDir: path.join(sbFixtureDir, "stories.json"),
      root,
    });
    expect(ir.components.map((c) => c.slug)).toEqual(["button"]);
    expect(ir.components[0]?.variants).toEqual(["Danger", "Primary"]);
  });

  it("fetches from a live URL using WHATWG-valid Request URLs, forwards Basic auth via header, strips provenance credentials, and rejects empty manifests", async () => {
    const indexText = readFileSync(path.join(sbFixtureDir, "index.json"), "utf8");
    const fetchedUrls: string[] = [];
    const authHeaders: (string | null)[] = [];
    const mockOk: typeof fetch = async (input, init) => {
      const req = new Request(input, init);
      fetchedUrls.push(req.url);
      authHeaders.push(req.headers.get("authorization"));
      return new Response(indexText, { status: 200 });
    };

    const ir = await loadStorybookDesignSystem({
      storybookUrl: "https://user:pass@storybook.example.com/ui/?token=secret#docs",
      fetchImpl: mockOk,
    });

    expect(fetchedUrls).toEqual(["https://storybook.example.com/ui/index.json?token=secret"]);
    expect(authHeaders[0]).toMatch(/^Basic /);
    expect(ir.source.components?.ref).toBe("https://storybook.example.com/ui");
    expect(ir.tokens).toEqual({});
    expect(ir.warnings?.join("\n")).toMatch(/No --tokens/);

    const mockDocsOnly: typeof fetch = async () =>
      new Response(
        JSON.stringify({
          v: 5,
          entries: {
            "intro--docs": { id: "intro--docs", name: "Docs", title: "Intro", type: "docs" },
          },
        }),
        { status: 200 },
      );
    await expect(
      loadStorybookDesignSystem({
        storybookUrl: "https://storybook.example.com/ui",
        fetchImpl: mockDocsOnly,
      }),
    ).rejects.toThrow(/no component stories and no tokens/);

    const mock401: typeof fetch = async () => new Response("Unauthorized", { status: 401 });
    await expect(
      loadStorybookDesignSystem({
        storybookUrl: "https://user:pass@storybook.example.com/ui?token=secret",
        fetchImpl: mock401,
      }),
    ).rejects.toThrow(/npx storybook index/);

    const mockNetworkError: typeof fetch = async () => {
      throw new TypeError("fetch failed: ECONNREFUSED https://user:pass@storybook.example.com");
    };
    await expect(
      loadStorybookDesignSystem({
        storybookUrl: "https://user:pass@storybook.example.com/ui?token=secret",
        fetchImpl: mockNetworkError,
      }),
    ).rejects.toThrow(/^Network error fetching Storybook manifest from https:\/\/storybook\.example\.com\/ui\./);
  });
});
