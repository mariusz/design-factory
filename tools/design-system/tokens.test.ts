import { describe, expect, it } from "vitest";

import {
  extractDefinedTokens,
  extractFontFamiliesFromTokenMap,
  extractReferencedCssTokens,
  extractRootTokenMap,
  normalizeTokenEntries,
  normalizeTokenName,
  validateAssetUrls,
  validateCssTokenReferences,
  validateModeName,
  validateTokenValue,
} from "./tokens.ts";

describe("design system token utilities", () => {
  it("parses :root tokens without letting [data-theme] or @media dark overrides clobber them", () => {
    const css = `
      @charset "utf-8";
      @layer tokens;

      :root {
        --surface: #f4f6f8;
        --foreground: #121619;
      }

      [data-theme="dark"] {
        --surface: #0b0e11;
        --foreground: #edf2f7;
      }

      @media (prefers-color-scheme: dark) {
        :root {
          --surface: #090b0d;
        }
      }
    `;

    const rootMap = extractRootTokenMap(css);
    expect(rootMap.get("--surface")).toBe("#f4f6f8");
    expect(rootMap.get("--foreground")).toBe("#121619");
    expect(extractDefinedTokens(css)).toEqual(new Set(["--surface", "--foreground"]));
  });

  it("extracts referenced CSS custom properties while ignoring comments", () => {
    const css = `
      /* var(--commented-out) */
      .btn {
        background: var(--accent);
        color: var(--accent-foreground);
      }
    `;
    expect(extractReferencedCssTokens(css)).toEqual(new Set(["--accent", "--accent-foreground"]));
  });

  it("normalizes Figma, DTCG, and mixed-case CSS names into lowercase kebab-case tokens", () => {
    expect(normalizeTokenName("Color/Bg/Primary")).toBe("--color-bg-primary");
    expect(normalizeTokenName("--PrimaryBlue")).toBe("--primary-blue");
    expect(normalizeTokenName("spacing.1.5")).toBe("--spacing-1-5");
    expect(normalizeTokenName("100")).toBe("--t-100");
  });

  it("detects normalization collisions and unsafe token values", () => {
    const { tokens, errors } = normalizeTokenEntries([
      { rawName: "Color/Bg", value: "#f0f4f8" },
      { rawName: "color.bg", value: "#e0e4e8" },
      { rawName: "accent", value: "#1f6f6a; } body { display: none" },
      { rawName: "evil", value: "@import url(https://example.com)" },
      { rawName: "comment-break", value: "#fff /* end */" },
    ]);

    expect(tokens).toEqual({ "--color-bg": "#f0f4f8" });
    expect(errors.join("\n")).toMatch(/collision/);
    expect(errors.join("\n")).toMatch(/semicolon/);
    expect(errors.join("\n")).toMatch(/@import/);
    expect(errors.join("\n")).toMatch(/CSS comment delimiter/);
  });

  it("parses minified :root CSS across multiple blocks without trailing semicolons, ignores nested rules, rewrites var() refs, and rejects newlines/NUL", () => {
    const minified = `:root{--ColorPrimary:#fff;--ColorAlias:var(--ColorPrimary);&.dark{--ColorPrimary:#000}}:root{--b:#123456}[data-theme="dark"]{--b:#000}`;
    const rootMap = extractRootTokenMap(minified, { includeAnyCase: true });
    expect(rootMap.get("--ColorPrimary")).toBe("#fff");
    expect(rootMap.get("--b")).toBe("#123456");

    const normalized = normalizeTokenEntries(
      [...rootMap.entries()].map(([rawName, value]) => ({ rawName, value })),
    );
    expect(normalized.errors).toEqual([]);
    expect(normalized.tokens["--color-primary"]).toBe("#fff");
    expect(normalized.tokens["--color-alias"]).toBe("var(--color-primary)");

    expect(validateTokenValue("#fff\n--spoofed: #000")).toMatch(/newline/);
    expect(validateTokenValue("#fff\0hidden")).toMatch(/NUL byte/);
    expect(validateTokenValue("url(https://user:pass@cdn.example.com/font.woff2)")).toMatch(/credential-bearing/);

    const layered = `@layer tokens { :root { --a: #111; } } [data-theme="dark"] { --a: #999; }`;
    expect(extractRootTokenMap(layered).get("--a")).toBe("#111");
  });

  it("validates mode names as lowercase kebab-case slugs", () => {
    expect(validateModeName("dark")).toBe(true);
    expect(validateModeName("high-contrast")).toBe(true);
    expect(validateModeName('dark"] { color: red }')).toBe(false);
    expect(validateModeName("DarkMode")).toBe(false);
    expect(validateTokenValue("1rem")).toBeNull();
    expect(validateTokenValue("")).toMatch(/empty/);

    // HTML &amp;-encoded presigned URLs, relative CSS asset URLs, malformed percent-encoding, and quoted semicolons
    expect(
      validateAssetUrls(
        `<img src="https://bucket.s3.amazonaws.com/hero.png?w=100&amp;X-Amz-Signature=deadbeef" />`,
      ),
    ).toMatch(/X-Amz-Signature/);
    expect(validateAssetUrls(`background: url(/assets/bg.png?access_token=secret123);`)).toMatch(
      /access_token/,
    );
    expect(validateAssetUrls(`![img](https://cdn.example.com/a.png?sig=abc)`)).toMatch(/sig/);
    expect(validateAssetUrls(`https://example.com:bad/?%ZZ=1`)).toBeNull();

    const dataUriCss = `:root { --icon: url("data:image/svg+xml;utf8,<svg></svg>"); }`;
    const parsedData = extractRootTokenMap(dataUriCss);
    expect(parsedData.get("--icon")).toContain(";utf8,");
    expect(validateTokenValue(parsedData.get("--icon") ?? "")).toMatch(/semicolon/);

    // Round 6: parens/spaces in quoted CSS url(), unquoted HTML attrs, leading-zero entities, file:// paths, nested CSS next token
    expect(
      validateAssetUrls(`background: url("https://cdn.example/hero(2).png?sig=REDACTED");`),
    ).toMatch(/sig/);
    expect(
      validateAssetUrls(`background: url("/brand assets/bg.png?access_token=secret123");`),
    ).toMatch(/access_token/);
    expect(validateAssetUrls(`<img src=/assets/logo.png?token=secret123>`)).toMatch(/token/);
    expect(
      validateAssetUrls(`<img src="https://cdn.example/a.png?w=1&#038;sig=abc" />`),
    ).toMatch(/sig/);
    expect(validateAssetUrls(`background: url("file:///Users/alice/brand/logo.svg");`)).toMatch(
      /local filesystem/,
    );
    expect(validateAssetUrls(`background: url("/assets/logo.svg");`)).toBeNull();

    const nestedWithTrailingRoot = `:root { --a: #111; &.dark { --a: #000; } --b: #222; }`;
    const nestedMap = extractRootTokenMap(nestedWithTrailingRoot);
    expect(nestedMap.get("--a")).toBe("#111");
    expect(nestedMap.get("--b")).toBe("#222");

    // Round 7: image-set(), unquoted src with =/&, quoted braces before :root, VAR() cycles & quoted "var(--x)"
    expect(
      validateAssetUrls(`background-image: image-set("hero.png?signature=abc" 1x, "hero@2x.png" 2x);`),
    ).toMatch(/signature/);
    expect(
      validateAssetUrls(`background-image: -webkit-image-set('hero.png?token=xyz' 1x);`),
    ).toMatch(/token/);
    expect(validateAssetUrls(`<img src=img/logo.png?w=2&token=dummy>`)).toMatch(/token/);
    expect(validateAssetUrls(`<img srcset=img/a.png?w=1&sig=deadbeef>`)).toMatch(/sig/);

    const quotedBraceBeforeRoot = `.code::before { content: "{"; } :root { --glyph: "}"; --brand: #1d4ed8; }`;
    const quotedBraceMap = extractRootTokenMap(quotedBraceBeforeRoot);
    expect(quotedBraceMap.get("--brand")).toBe("#1d4ed8");

    expect(() =>
      validateCssTokenReferences(new Map([["--a", "VAR(--b)"], ["--b", "VAR(--a)"]]), ":root"),
    ).toThrow(/Cyclic CSS variable reference/);
    expect(() =>
      validateCssTokenReferences(new Map([["--btn", "var(--ColorMissing)"]]), ":root"),
    ).toThrow(/Unresolved CSS variable reference --ColorMissing/);
    expect(() =>
      validateCssTokenReferences(new Map([["--label", '"var(--not-a-ref)"']]), ":root"),
    ).not.toThrow();
    expect(
      extractFontFamiliesFromTokenMap({
        "--font-body": '"Inter Tight", sans-serif',
        "--font-weight-bold": "bold",
        "--font-size-fluid": "clamp(1rem, 2vw, 1.5rem)",
        "--font-display": 'var(--missing, var(--font-base, "Inter")), sans-serif',
        "--font-heading": 'var(--missing, "Font (Pro)"), sans-serif',
        "--brand-typeface": '"Plus Jakarta Sans"',
        "--secondary": "var(--brand-typeface), Georgia",
        "--font-text": "var(--secondary), var(--brand-typeface)",
      }),
    ).toEqual(["Font (Pro)", "Georgia", "Inter", "Inter Tight", "Plus Jakarta Sans"]);

    expect(
      validateAssetUrls(`![Logo](https://cdn.example.com/Logo(2).png?sig=dummy)`),
    ).toMatch(/sig/);

    // Rejects unbalanced delimiters/quotes and bounds font alias expansion
    expect(validateTokenValue("calc(1px + 2px")).toMatch(/unclosed delimiter/);
    expect(validateTokenValue("1px)")).toMatch(/unmatched/);
    expect(validateTokenValue('"unterminated')).toMatch(/unterminated quoted string/);
    expect(validateTokenValue("1px \\")).toMatch(/dangling escape/);
    expect(validateTokenValue("1px \\\\")).toBeNull();
    const chain: Record<string, string> = { "--f0": "Inter" };
    for (let i = 1; i <= 12; i += 1) {
      chain[`--f${i}`] = `var(--f${i - 1}), var(--f${i - 1})`;
    }
    chain["--font-body"] = "var(--f12)";
    expect(extractFontFamiliesFromTokenMap(chain)).toEqual(["Inter"]);
  });
});
