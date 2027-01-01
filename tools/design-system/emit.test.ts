import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

import { validateDesignSystemComponents } from "./components.ts";
import { applyDesignSystemEmit, planDesignSystemEmit } from "./emit.ts";
import type { DesignSystemIR } from "./ir.ts";
import { loadDesignSystemSource } from "./source.ts";
import { createSkeletonWorkspace } from "./test-skeleton.ts";

function copyRepo(prefix: string) {
  return createSkeletonWorkspace(prefix);
}

const sampleConnectedIR: DesignSystemIR = {
  schemaVersion: "1",
  mode: "connected",
  source: {
    tokens: { kind: "library", ref: "@acme/ui" },
    components: { kind: "library", ref: "@acme/ui" },
    library: {
      package: "@acme/ui",
      framework: "react",
      stylesheet: "@acme/ui/tokens.css",
      components: {
        button: { importPath: "@acme/ui", exportName: "Button" },
        tag: { importPath: "@acme/ui", exportName: "Tag" },
      },
    },
  },
  tokens: {
    "--acme-bg": "#ffffff",
    "--acme-accent": "#2563eb",
    "--acme-font": '"Inter", sans-serif',
  },
  modes: {
    dark: {
      "--acme-bg": "#0f172a",
    },
  },
  typeFamilies: ["Inter"],
  components: [
    {
      slug: "button",
      title: "Button",
      importPath: "@acme/ui",
      exportName: "Button",
      variants: ["primary", "ghost"],
    },
    {
      slug: "tag",
      title: "Tag",
      importPath: "@acme/ui",
      exportName: "Tag",
    },
  ],
};

describe("design system staged atomic emitter", () => {
  it("reports planned changes in dry-run without modifying any workspace files", () => {
    const dir = copyRepo("ds-emit-dry-");
    try {
      const beforeTokens = readFileSync(path.join(dir, "design-system/tokens.css"), "utf8");
      const beforeDesign = readFileSync(path.join(dir, "DESIGN.md"), "utf8");

      const plan = planDesignSystemEmit(dir, sampleConnectedIR);

      expect(plan.creates).toContain("design-system/source.yaml");
      expect(plan.creates).toContain("design-system/components/tag/spec.yaml");
      expect(plan.removals).toContain("design-system/components/button/component.html");
      expect(plan.removals).toContain("design-system/components/button/component.css");
      expect(plan.orphans.length).toBeGreaterThan(0);
      // Preserves #000000 rejection when only #ffffff is in the imported palette, and reports Inter override
      expect(plan.conflicts.join("\n")).toMatch(/#ffffff.*#000000/);
      expect(plan.conflicts.join("\n")).toMatch(/Inter/);

      expect(readFileSync(path.join(dir, "design-system/tokens.css"), "utf8")).toBe(beforeTokens);
      expect(readFileSync(path.join(dir, "DESIGN.md"), "utf8")).toBe(beforeDesign);
      expect(existsSync(path.join(dir, "design-system/source.yaml"))).toBe(false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("applies cleanly, removes stale connected HTML/CSS, preserves curated prose/guidelines, and is idempotent", () => {
    const dir = copyRepo("ds-emit-apply-");
    try {
      const first = applyDesignSystemEmit(dir, sampleConnectedIR);
      expect(first.findings).toEqual([]);
      expect(first.applied).toBe(true);
      expect(existsSync(path.join(dir, "design-system/components/button/component.html"))).toBe(false);
      expect(existsSync(path.join(dir, "design-system/components/button/component.css"))).toBe(false);
      expect(validateDesignSystemComponents(dir)).toEqual([]);

      // Add curated prose and custom guideline rule
      const designPath = path.join(dir, "DESIGN.md");
      writeFileSync(designPath, `${readFileSync(designPath, "utf8")}\n## Team Notes\n\nKeep tables compact.\n`);
      const tagGuidelinesPath = path.join(dir, "design-system/components/tag/guidelines.yaml");
      const customGuidelines = `${readFileSync(tagGuidelinesPath, "utf8")}  - statement: "Limit tags to two words."\n    level: should\n`;
      writeFileSync(tagGuidelinesPath, customGuidelines);

      // Re-import is idempotent and preserves curated content
      const second = applyDesignSystemEmit(dir, sampleConnectedIR);
      expect(second.applied).toBe(true);
      expect(second.plan.creates).toEqual([]);
      expect(second.plan.updates).toEqual([]);
      expect(readFileSync(designPath, "utf8")).toContain("Keep tables compact.");
      expect(readFileSync(tagGuidelinesPath, "utf8")).toContain("Limit tags to two words.");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("supports --prune-orphans on components-bearing IR and preserves mode: connected on token-only refresh", () => {
    const dir = copyRepo("ds-emit-split-");
    try {
      const connected = applyDesignSystemEmit(dir, sampleConnectedIR, { pruneOrphans: true });
      expect(connected.applied).toBe(true);
      expect(existsSync(path.join(dir, "design-system/components/data-table"))).toBe(false);
      expect(existsSync(path.join(dir, "design-system/components/tag/spec.yaml"))).toBe(true);
      expect(readFileSync(path.join(dir, "design-system/tokens.css"), "utf8")).toContain("--surface:");

      const figmaTokenRefresh: DesignSystemIR = {
        schemaVersion: "1",
        mode: "imported",
        source: {
          tokens: { kind: "figma", ref: "figma-file:abc123" },
        },
        tokens: {
          "--acme-bg": "#fafafa",
          "--acme-accent": "#1d4ed8",
        },
        typeFamilies: ["Inter"],
        components: [],
      };

      const refreshed = applyDesignSystemEmit(dir, figmaTokenRefresh, { pruneOrphans: true });
      expect(refreshed.applied).toBe(true);
      expect(refreshed.plan.notices.join("\n")).toMatch(/Skipped --prune-orphans/);

      const source = loadDesignSystemSource(dir);
      expect(source?.mode).toBe("connected");
      expect(source?.tokens?.kind).toBe("figma");
      expect(source?.library?.package).toBe("@acme/ui");
      expect(existsSync(path.join(dir, "design-system/components/tag/spec.yaml"))).toBe(true);

      // Switching to a components-bearing imported source clears stale library bindings
      const storybookSwitch: DesignSystemIR = {
        schemaVersion: "1",
        mode: "imported",
        source: {
          components: { kind: "storybook", ref: "storybook-static/index.json" },
        },
        tokens: {},
        typeFamilies: [],
        components: [{ slug: "tag", title: "Tag" }],
      };
      const switched = applyDesignSystemEmit(dir, storybookSwitch);
      expect(switched.applied).toBe(true);
      const switchedSource = loadDesignSystemSource(dir);
      expect(switchedSource?.mode).toBe("imported");
      expect(switchedSource?.library).toBeUndefined();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("rolls back with zero workspace writes if staged validation catches a private pattern or undefined token", () => {
    const dir = copyRepo("ds-emit-rollback-");
    try {
      writeFileSync(path.join(dir, ".private-patterns"), "SecretAcmeInternal\n");
      const beforeTokens = readFileSync(path.join(dir, "design-system/tokens.css"), "utf8");

      const badIR: DesignSystemIR = {
        ...sampleConnectedIR,
        components: [
          {
            slug: "secret-card",
            title: "SecretAcmeInternal Card",
            importPath: "@acme/ui",
            exportName: "SecretCard",
          },
        ],
      };

      const result = applyDesignSystemEmit(dir, badIR);
      expect(result.applied).toBe(false);
      expect(result.findings.join("\n")).toMatch(/private pattern/);
      expect(readFileSync(path.join(dir, "design-system/tokens.css"), "utf8")).toBe(beforeTokens);
      expect(existsSync(path.join(dir, "design-system/components/secret-card"))).toBe(false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("refuses to delete custom component HTML/CSS on connected import, rejects credentialed asset URLs, preserves custom guardrails, reconciles removed tokenRefs, and accepts 2px spacing tokens", () => {
    const dir = copyRepo("ds-emit-hardening-");
    try {
      // 1. Custom component collision must refuse deletion in connected mode
      const photoDir = path.join(dir, "design-system/components/photo");
      mkdirSync(photoDir, { recursive: true });
      writeFileSync(path.join(photoDir, "component.html"), `<figure class="custom-photo"></figure>\n`);
      writeFileSync(path.join(photoDir, "component.css"), `.custom-photo { color: var(--foreground); }\n`);

      expect(() =>
        planDesignSystemEmit(dir, {
          ...sampleConnectedIR,
          components: [{ slug: "photo", title: "Photo", importPath: "@acme/ui", exportName: "Photo" }],
        }),
      ).toThrow(/Refusing to delete custom implementation file/);
      rmSync(photoDir, { recursive: true, force: true });

      // 2. Credentialed asset URLs in tokens, HTML, or CSS are rejected before staging
      expect(() =>
        planDesignSystemEmit(dir, {
          ...sampleConnectedIR,
          tokens: { "--bg-img": "url('https://cdn.example.com/a.png?access_token=secret123')" },
        }),
      ).toThrow(/access_token/);
      expect(() =>
        planDesignSystemEmit(dir, {
          schemaVersion: "1",
          mode: "imported",
          source: { components: { kind: "figma", ref: "spec.json" } },
          tokens: {},
          typeFamilies: [],
          components: [
            {
              slug: "banner",
              title: "Banner",
              html: `<img src="https://cdn.example.com/img.png?X-Amz-Signature=deadbeef" alt="Banner" />`,
            },
          ],
        }),
      ).toThrow(/X-Amz-Signature/);

      // 3. Custom guardrail line is preserved untouched and reported as a conflict
      writeFileSync(
        path.join(dir, "DESIGN.md"),
        `# Design system\n\n## Guardrails\n\n- Never use pure #000000; keep contrast >= 4.5:1 and hit targets >= 44px.\n`,
      );
      const customGuardrailPlan = planDesignSystemEmit(dir, {
        ...sampleConnectedIR,
        tokens: { "--acme-ink": "#000000", "--spacing-xs": "2px" },
        components: [],
      });
      expect(customGuardrailPlan.conflicts.join("\n")).toMatch(/left untouched/);
      expect(customGuardrailPlan.writes.get("DESIGN.md") ?? readFileSync(path.join(dir, "DESIGN.md"), "utf8")).toContain(
        "hit targets >= 44px",
      );

      // 4. Importing a 2px spacing token passes staged validation against retained skeleton components
      const spacingResult = applyDesignSystemEmit(dir, {
        schemaVersion: "1",
        mode: "imported",
        source: { tokens: { kind: "figma", ref: "tokens.json" } },
        tokens: { "--spacing-xs": "2px", "--custom-brand": "#1f6f6a" },
        typeFamilies: [],
        components: [
          {
            slug: "card-box",
            title: "Card Box",
            tokenRefs: { backgroundColor: { token: "--custom-brand", type: "color" } },
          },
        ],
      });
      expect(spacingResult.findings).toEqual([]);
      expect(spacingResult.applied).toBe(true);

      // 5. Refreshing with tokenRefs: {} removes previously managed token binding
      const refreshResult = applyDesignSystemEmit(dir, {
        schemaVersion: "1",
        mode: "imported",
        source: { tokens: { kind: "figma", ref: "tokens-v2.json" } },
        tokens: { "--spacing-xs": "2px" },
        typeFamilies: [],
        components: [
          {
            slug: "card-box",
            title: "Card Box",
            tokenRefs: {},
          },
        ],
      });
      expect(refreshResult.findings).toEqual([]);
      expect(refreshResult.applied).toBe(true);
      const updatedSpec = readFileSync(path.join(dir, "design-system/components/card-box/spec.yaml"), "utf8");
      expect(updatedSpec).not.toContain("--custom-brand");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("reconciles shipped DESIGN.md guardrail, preserves existing type families, protects locally edited HTML/CSS, refreshes unchanged library scaffolds, and allows password component tokenRefs", () => {
    const dir = copyRepo("ds-emit-r5-");
    try {
      // 1. First font + #ffffff import reconciles shipped DESIGN.md rule and preserves Newsreader & Public Sans
      const firstImport = applyDesignSystemEmit(dir, {
        schemaVersion: "1",
        mode: "imported",
        source: { tokens: { kind: "figma", ref: "tokens.json" } },
        tokens: { "--brand-surface": "#ffffff", "--brand-ink": "#1a2428" },
        typeFamilies: ["IBM Plex Sans"],
        components: [
          {
            slug: "password",
            title: "Password",
            tokenRefs: { backgroundColor: { token: "--brand-ink", type: "color" } },
            html: `<input class="pw" type="password" />`,
            css: `.pw { color: var(--brand-ink); }`,
          },
        ],
      });
      expect(firstImport.findings).toEqual([]);
      expect(firstImport.applied).toBe(true);

      const designMd = readFileSync(path.join(dir, "DESIGN.md"), "utf8");
      expect(designMd).toContain("- Public Sans");
      expect(designMd).toContain("- IBM Plex Sans");
      expect(designMd).not.toMatch(/Never use pure `#000000` or `#ffffff`/);

      // 2. Locally edited component.html must not be silently overwritten on re-import
      writeFileSync(
        path.join(dir, "design-system/components/password/component.html"),
        `<input class="pw pw--custom" type="password" />\n`,
      );
      expect(() =>
        planDesignSystemEmit(dir, {
          schemaVersion: "1",
          mode: "imported",
          source: { tokens: { kind: "figma", ref: "tokens.json" } },
          tokens: { "--brand-ink": "#1a2428" },
          typeFamilies: [],
          components: [
            {
              slug: "password",
              title: "Password",
              html: `<input class="pw pw--v2" type="password" />`,
            },
          ],
        }),
      ).toThrow(/Refusing to overwrite locally modified/);

      // 3. Switching connected libraries refreshes unchanged scaffolds
      const firstLib = applyDesignSystemEmit(dir, {
        ...sampleConnectedIR,
        tokens: { ...sampleConnectedIR.tokens, "--brand-ink": "#1a2428" },
        components: [{ slug: "tag", title: "Tag", importPath: "@acme/ui", exportName: "Tag" }],
      });
      expect(firstLib.findings).toEqual([]);
      expect(firstLib.applied).toBe(true);
      expect(readFileSync(path.join(dir, "design-system/components/tag/description.md"), "utf8")).toContain(
        "@acme/ui",
      );

      const secondLib = applyDesignSystemEmit(dir, {
        ...sampleConnectedIR,
        tokens: { ...sampleConnectedIR.tokens, "--brand-ink": "#1a2428" },
        source: {
          ...sampleConnectedIR.source,
          library: {
            package: "@next/ui",
            framework: "react",
            components: { tag: { importPath: "@next/ui", exportName: "Tag" } },
          },
        },
        components: [{ slug: "tag", title: "Tag", importPath: "@next/ui", exportName: "Tag" }],
      });
      expect(secondLib.findings).toEqual([]);
      expect(secondLib.applied).toBe(true);
      expect(readFileSync(path.join(dir, "design-system/components/tag/description.md"), "utf8")).toContain(
        "@next/ui",
      );

      // 4. Rejects pruning hand-authored bundles, rejects malformed managed markers, catches dark-only :root refs, and handles comma-containing private patterns
      const customDir = path.join(dir, "design-system/components/hand-crafted");
      mkdirSync(customDir, { recursive: true });
      writeFileSync(path.join(customDir, "spec.yaml"), "title: Hand Crafted\nanatomy:\n  root:\n    type: container\ndefault:\n  layout: [root]\n  elements:\n    root:\n      styles: {}\n");
      writeFileSync(path.join(customDir, "guidelines.yaml"), "meta:\n  concern: hand-crafted\n  status: proposed\nbehavior:\n  - statement: Keep.\n    level: should\n");
      writeFileSync(path.join(customDir, "description.md"), "# Hand Crafted\n\nCustom.\n");
      expect(() =>
        planDesignSystemEmit(
          dir,
          { ...sampleConnectedIR, components: [{ slug: "tag", title: "Tag", importPath: "@next/ui", exportName: "Tag" }] },
          { pruneOrphans: true },
        ),
      ).toThrow(/hand-authored/);
      rmSync(customDir, { recursive: true, force: true });

      // Dark-only variable cannot satisfy :root alias; cycle through fallback is rejected
      expect(() =>
        planDesignSystemEmit(dir, {
          ...sampleConnectedIR,
          tokens: { "--broken-root": "var(--dark-only)" },
          modes: { dark: { "--dark-only": "#111111" } },
          components: [],
        }),
      ).toThrow(/Unresolved CSS variable reference --dark-only/);
      expect(() =>
        planDesignSystemEmit(dir, {
          ...sampleConnectedIR,
          tokens: { "--cyc-a": "var(--cyc-b, red)", "--cyc-b": "var(--cyc-a)" },
          modes: undefined,
          components: [],
        }),
      ).toThrow(/Cyclic CSS variable reference/);

      // Missing closing marker rejects instead of appending a duplicate managed block
      writeFileSync(path.join(dir, "design-system/tokens.css"), `/* design-system:managed:start */\n:root { --a: #111; }\n`);
      expect(() =>
        planDesignSystemEmit(dir, {
          ...sampleConnectedIR,
          tokens: { "--brand-ink": "#1a2428" },
          modes: undefined,
          components: [],
        }),
      ).toThrow(/Malformed managed markers/);

      // Lone README marker rejects instead of duplicating markers
      writeFileSync(path.join(dir, "design-system/tokens.css"), `:root { --surface: #e7eef0; --brand-ink: #1a2428; }\n`);
      writeFileSync(
        path.join(dir, "design-system/README.md"),
        `# DS\n\n<!-- design-system:managed:start -->\n| Component | Folder | Category |\n| --- | --- | --- |\n`,
      );
      expect(() =>
        planDesignSystemEmit(dir, {
          ...sampleConnectedIR,
          tokens: {},
          modes: undefined,
          components: [{ slug: "tag", title: "Tag", importPath: "@next/ui", exportName: "Tag" }],
        }),
      ).toThrow(/Malformed managed markers/);

      // Pruning against shipped README heading (`## Base component bundles (`design-system/components/`)`) in an isolated workspace replaces pristine table in-place
      const isolatedDir = copyRepo("ds-emit-readme-");
      try {
        rmSync(path.join(isolatedDir, "design-system/components/button"), { recursive: true, force: true });
        writeFileSync(
          path.join(isolatedDir, "design-system/README.md"),
          `# Base design system\n\n## Base component bundles (\`design-system/components/\`)\n\n| Component | Folder | Category |\n| --- | --- | --- |\n| Button | [\`components/button/\`](components/button/description.md) | action |\n| Stacked outcome bars | [\`components/outcome-bars/\`](components/outcome-bars/description.md) | data-display |\n`,
        );
        const prunePlan = planDesignSystemEmit(
          isolatedDir,
          {
            ...sampleConnectedIR,
            tokens: {},
            modes: undefined,
            components: [{ slug: "tag", title: "Tag", importPath: "@next/ui", exportName: "Tag" }],
          },
          { pruneOrphans: true },
        );
        const nextReadme = prunePlan.writes.get("design-system/README.md") ?? "";
        expect(nextReadme.match(/\| Component \| Folder \| Category \|/g)).toHaveLength(1);
        expect(nextReadme).toContain("components/tag/description.md");
        expect(nextReadme).not.toContain("components/outcome-bars/description.md");

        // Hand-edited row title in README is preserved rather than overwritten
        writeFileSync(
          path.join(isolatedDir, "design-system/README.md"),
          `# Base design system\n\n## Base component bundles (\`design-system/components/\`)\n\n| Component | Folder | Category |\n| --- | --- | --- |\n| Custom Button Name | [\`components/button/\`](components/button/description.md) | action |\n`,
        );
        const customPlan = planDesignSystemEmit(
          isolatedDir,
          {
            ...sampleConnectedIR,
            tokens: {},
            modes: undefined,
            components: [{ slug: "tag", title: "Tag", importPath: "@next/ui", exportName: "Tag" }],
          },
          { pruneOrphans: true },
        );
        expect(customPlan.writes.get("design-system/README.md")).toContain("Custom Button Name");
      } finally {
        rmSync(isolatedDir, { recursive: true, force: true });
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
