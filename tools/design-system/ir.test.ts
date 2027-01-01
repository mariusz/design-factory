import { describe, expect, it } from "vitest";

import { parseDesignSystemIR } from "./ir.ts";

describe("DesignSystemIR schema", () => {
  it("accepts valid imported and connected IR payloads", () => {
    const ir = parseDesignSystemIR({
      schemaVersion: "1",
      mode: "connected",
      source: {
        tokens: { kind: "figma", ref: "figma-file:xyz" },
        components: { kind: "library", ref: "@acme/ui" },
        library: {
          package: "@acme/ui",
          components: {
            button: { importPath: "@acme/ui", exportName: "Button" },
          },
        },
      },
      tokens: {
        "--brand-bg": "#ffffff",
        "--brand-accent": "#2563eb",
      },
      modes: {
        dark: {
          "--brand-bg": "#0f172a",
        },
      },
      typeFamilies: ["Inter"],
      components: [
        {
          slug: "button",
          title: "Button",
          importPath: "@acme/ui",
          exportName: "Button",
          variants: ["primary", "secondary"],
        },
      ],
    });

    expect(ir.mode).toBe("connected");
    expect(ir.components).toHaveLength(1);
  });

  it("rejects duplicate slugs, invalid token values, and HTML comment delimiters", () => {
    expect(() =>
      parseDesignSystemIR({
        schemaVersion: "1",
        mode: "imported",
        source: {},
        tokens: { "--ok": "#123456" },
        typeFamilies: [],
        components: [
          { slug: "card", title: "Card" },
          { slug: "card", title: "Card Duplicate" },
        ],
      }),
    ).toThrow(/duplicate component slug/);

    expect(() =>
      parseDesignSystemIR({
        schemaVersion: "1",
        mode: "imported",
        source: {},
        tokens: { "--evil": "#fff; } body { color: red" },
        typeFamilies: [],
        components: [],
      }),
    ).toThrow(/semicolon/);

    expect(() =>
      parseDesignSystemIR({
        schemaVersion: "1",
        mode: "imported",
        source: {},
        tokens: { "--ok": "#123456" },
        typeFamilies: ["Inter --> breakout"],
        components: [],
      }),
    ).toThrow(/HTML comment delimiters/);

    expect(() =>
      parseDesignSystemIR({
        schemaVersion: "1",
        mode: "imported",
        source: {},
        tokens: { "--ok": "#123456" },
        typeFamilies: ["Inter\n## Injected Heading"],
        components: [],
      }),
    ).toThrow(/newlines/);

    expect(() =>
      parseDesignSystemIR({
        schemaVersion: "1",
        mode: "imported",
        source: {},
        tokens: { "--ok": "#123456" },
        typeFamilies: [],
        components: [{ slug: "card", title: "Card", html: "<script>alert(1)</script>" }],
      }),
    ).toThrow(/active script tags/);
  });
});
