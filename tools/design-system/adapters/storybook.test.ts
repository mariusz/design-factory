import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

import { validateDesignSystemComponents } from "../components.ts";
import { applyDesignSystemEmit } from "../emit.ts";
import { createSkeletonWorkspace } from "../test-skeleton.ts";
import { loadStorybookDesignSystem } from "./storybook.ts";

const root = fileURLToPath(new URL("../../..", import.meta.url));
const sbFixtureDir = path.join(root, "tools/design-system/fixtures/storybook");

function copyRepo(prefix: string) {
  return createSkeletonWorkspace(prefix);
}

describe("Storybook design system adapter", () => {
  it("parses Storybook 8 index.json and auto-discovered tokens.css and emits a valid workspace", async () => {
    const dir = copyRepo("ds-sb-apply-");
    try {
      const ir = await loadStorybookDesignSystem({ storybookDir: sbFixtureDir, root: dir });

      expect(ir.components.map((c) => c.slug)).toEqual(["alert-banner", "button"]);
      const button = ir.components.find((c) => c.slug === "button");
      expect(button?.variants).toEqual(["Ghost", "Primary"]);
      expect(ir.tokens["--sb-accent"]).toBe("#0f766e");
      expect(ir.typeFamilies).toEqual(["IBM Plex Sans"]);

      const result = applyDesignSystemEmit(dir, ir);
      expect(result.findings).toEqual([]);
      expect(result.applied).toBe(true);
      expect(validateDesignSystemComponents(dir)).toEqual([]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("parses legacy Storybook stories.json directly", async () => {
    const dir = copyRepo("ds-sb-legacy-");
    try {
      const ir = await loadStorybookDesignSystem({
        storybookDir: path.join(sbFixtureDir, "stories.json"),
        root: dir,
      });
      expect(ir.components.map((c) => c.slug)).toEqual(["button"]);
      expect(ir.components[0]?.variants).toEqual(["Danger", "Primary"]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("fetches from an HTTPS live URL with env auth, rejects embedded URL credentials/SSRF/insecure HTTP, and rejects empty manifests", async () => {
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
      storybookUrl: "https://features.example.com/ui/?ignored=1#docs",
      env: {
        STORYBOOK_TOKEN: "sb_env_token",
        STORYBOOK_AUTH_ORIGIN: "https://features.example.com",
      },
      fetchImpl: mockOk,
    });

    expect(fetchedUrls).toEqual(["https://features.example.com/ui/index.json"]);
    expect(authHeaders[0]).toBe("Bearer sb_env_token");
    expect(ir.source.components?.ref).toBe("https://features.example.com/ui");
    expect(ir.tokens).toEqual({});
    expect(ir.warnings?.join("\n")).toMatch(/No --tokens/);

    await expect(
      loadStorybookDesignSystem({
        storybookUrl: "https://other.example.com/ui",
        env: {
          STORYBOOK_TOKEN: "sb_env_token",
          STORYBOOK_AUTH_ORIGIN: "https://features.example.com",
        },
        fetchImpl: mockOk,
      }),
    ).rejects.toThrow(/STORYBOOK_AUTH_ORIGIN/);

    await expect(
      loadStorybookDesignSystem({
        storybookUrl: "https://[::ffff:169.254.169.254]/ui",
        fetchImpl: mockOk,
      }),
    ).rejects.toThrow(/private or reserved/);

    await expect(
      loadStorybookDesignSystem({
        storybookUrl: "https://user:pass@storybook.example.com/ui",
        fetchImpl: mockOk,
      }),
    ).rejects.toThrow(/Refusing embedded credentials/);

    await expect(
      loadStorybookDesignSystem({
        storybookUrl: "http://storybook.example.com/ui",
        fetchImpl: mockOk,
      }),
    ).rejects.toThrow(/Refusing insecure HTTP/);

    await expect(
      loadStorybookDesignSystem({
        storybookUrl: "https://169.254.169.254/latest",
        fetchImpl: mockOk,
      }),
    ).rejects.toThrow(/private or reserved/);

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
        storybookUrl: "https://storybook.example.com/ui",
        fetchImpl: mock401,
      }),
    ).rejects.toThrow(/npx storybook index/);

    const mockNetworkError: typeof fetch = async () => {
      throw new TypeError("fetch failed: ECONNREFUSED");
    };
    await expect(
      loadStorybookDesignSystem({
        storybookUrl: "https://storybook.example.com/ui",
        fetchImpl: mockNetworkError,
      }),
    ).rejects.toThrow(/^Network error fetching Storybook manifest from https:\/\/storybook\.example\.com\/ui\./);

    await expect(
      loadStorybookDesignSystem({
        storybookUrl: "https://metadata.google.internal./ui",
        fetchImpl: mockOk,
      }),
    ).rejects.toThrow(/private or reserved/);
  });

  it("persists title-to-slug mappings so adding a colliding leaf title does not rename existing components", async () => {
    const dir = copyRepo("ds-sb-slugs-");
    try {
      const sbDir = path.join(dir, "sb-out");
      mkdirSync(sbDir, { recursive: true });
      writeFileSync(
        path.join(sbDir, "index.json"),
        JSON.stringify({
          v: 5,
          entries: {
            "actions-chip--default": { id: "actions-chip--default", name: "Default", title: "Actions/Chip", type: "story" },
          },
        }),
      );

      const firstIr = await loadStorybookDesignSystem({ storybookDir: sbDir, root: dir });
      expect(firstIr.components.map((c) => c.slug)).toEqual(["chip"]);
      const firstApply = applyDesignSystemEmit(dir, firstIr);
      expect(firstApply.applied).toBe(true);

      // Now add Filters/Chip: Actions/Chip must stay "chip" and Filters/Chip becomes "filters-chip"
      writeFileSync(
        path.join(sbDir, "index.json"),
        JSON.stringify({
          v: 5,
          entries: {
            "actions-chip--default": { id: "actions-chip--default", name: "Default", title: "Actions/Chip", type: "story" },
            "filters-chip--default": { id: "filters-chip--default", name: "Default", title: "Filters/Chip", type: "story" },
          },
        }),
      );

      const secondIr = await loadStorybookDesignSystem({ storybookDir: sbDir, root: dir });
      expect(secondIr.components.map((c) => c.slug)).toEqual(["chip", "filters-chip"]);

      // Omitting Actions/Chip without pruning still reserves "chip" so Filters/Chip never hijacks it
      writeFileSync(
        path.join(sbDir, "index.json"),
        JSON.stringify({
          v: 5,
          entries: {
            "filters-chip--default": { id: "filters-chip--default", name: "Default", title: "Filters/Chip", type: "story" },
          },
        }),
      );
      const thirdIr = await loadStorybookDesignSystem({ storybookDir: sbDir, root: dir });
      expect(thirdIr.components.map((c) => c.slug)).toEqual(["filters-chip"]);

      // Explicit theme-only --tokens CSS with zero :root/mode tokens fails clearly
      const emptyTokens = path.join(dir, "theme-only.css");
      writeFileSync(emptyTokens, `[data-theme="dark"] { --only-dark: #111; }\n`);
      await expect(
        loadStorybookDesignSystem({ storybookDir: sbDir, tokensPath: emptyTokens, root: dir }),
      ).rejects.toThrow(/yielded no :root or mode tokens/);

      // Distinct exact titles ("Forms/TextField" vs "Forms/Text Field") must not merge or hijack slugs across re-imports
      writeFileSync(
        path.join(sbDir, "index.json"),
        JSON.stringify({
          v: 5,
          entries: {
            "forms-textfield--a": { id: "forms-textfield--a", name: "Default", title: "Forms/TextField", type: "story" },
          },
        }),
      );
      const tfFirst = await loadStorybookDesignSystem({ storybookDir: sbDir, root: dir });
      expect(tfFirst.components.map((c) => c.slug)).toEqual(["text-field"]);
      expect(applyDesignSystemEmit(dir, tfFirst).applied).toBe(true);

      writeFileSync(
        path.join(sbDir, "index.json"),
        JSON.stringify({
          v: 5,
          entries: {
            "forms-textfield--a": { id: "forms-textfield--a", name: "Default", title: "Forms/TextField", type: "story" },
            "forms-text-field--b": { id: "forms-text-field--b", name: "Default", title: "Forms/Text Field", type: "story" },
          },
        }),
      );
      const tfSecond = await loadStorybookDesignSystem({ storybookDir: sbDir, root: dir });
      const byTitle = new Map(tfSecond.components.map((c) => [c.title, c.slug]));
      expect(byTitle.get("TextField")).toBe("text-field");
      expect(byTitle.get("Text Field")).not.toBe("text-field");

      // Rejects NAT64 / IPv4-translated / 6to4 IPv6 SSRF addresses
      await expect(
        loadStorybookDesignSystem({ storybookUrl: "https://[64:ff9b::169.254.169.254]/", root: dir }),
      ).rejects.toThrow(/private or reserved/);
      await expect(
        loadStorybookDesignSystem({ storybookUrl: "https://[2002:a9fe:a9fe::1]/", root: dir }),
      ).rejects.toThrow(/private or reserved/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
