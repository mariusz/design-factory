import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

import { frameLintFindings, loadFrameLintSources, parseInspectFrame } from "./frame-lint.ts";
import { isLocalSkeletonMode } from "../design-system/source.ts";

const root = fileURLToPath(new URL("../..", import.meta.url));
const localSkeleton = isLocalSkeletonMode(root);

const fixture = (name: string) => path.join(root, "tools/canvas/fixtures/frame-lint", name);

const sources = loadFrameLintSources(root);

const lint = (htmlName: string, inspectName: string) =>
  frameLintFindings({
    html: readFileSync(fixture(htmlName), "utf8"),
    inspect: parseInspectFrame(readFileSync(fixture(inspectName), "utf8")),
    sources,
  });

describe("frame lint", () => {
  it.runIf(localSkeleton)("reports nothing on the clean fixture", () => {
    expect(lint("clean.html", "clean.inspect.json")).toEqual([]);
  });

  it.runIf(localSkeleton)("reports unslop, DESIGN.md and token findings on the slop fixture", () => {
    const findings = lint("slop.html", "slop.inspect.json");
    const text = findings.map((finding) => finding.message).join("\n");

    expect(findings.length).toBeGreaterThan(0);
    expect(text).toMatch(/Inter/);
    expect(text).toMatch(/gradient|#000000|#ffffff/i);
    expect(text).toMatch(/uppercase|eyebrow/i);
    expect(text).toMatch(/border-left|stripe/i);
    expect(text).toMatch(/--surface|--radius|--accent/);
    expect(text).not.toMatch(/overlap/);
  });

  it("reads search needles from the unslop-ui skill", () => {
    expect(sources.unslopMd).toMatch(/`Inter`/);
    expect(sources.unslopMd).toMatch(/`linear-gradient`/);
  });

  it.runIf(localSkeleton)("reads rejected looks from DESIGN.md", () => {
    expect(sources.designMd).toMatch(/#000000/);
    expect(sources.designMd).toMatch(/gradient text/);
  });

  it("rejects inspect JSON that is not an inspect_frame result", () => {
    expect(() => parseInspectFrame('{"nope":true}')).toThrow(/inspect/);
  });

  it.runIf(localSkeleton)("does not match Inter inside pointer, interface, or interactive", () => {
    const cleanHtml = `
      <!doctype html>
      <html>
        <head>
          <style>
            button { cursor: pointer; font-family: var(--font-body); }
          </style>
        </head>
        <body>
          <p>An interactive interface for workshop notes.</p>
        </body>
      </html>
    `;
    expect(
      frameLintFindings({
        html: cleanHtml,
        inspect: { design: {} },
        sources,
      }),
    ).toEqual([]);

    const interHtml = `
      <!doctype html>
      <html>
        <head>
          <style>
            body { font-family: Inter, sans-serif; }
          </style>
        </head>
        <body><p>Hello</p></body>
      </html>
    `;
    const interFindings = frameLintFindings({
      html: interHtml,
      inspect: { design: {} },
      sources,
    });
    expect(interFindings.map((f) => f.message).join("\n")).toMatch(/Inter/);
  });

  it.runIf(localSkeleton)("parses inline font-family without a trailing semicolon cleanly", () => {
    const html = `<p style="font-family: 'Public Sans', sans-serif">Hello</p>`;
    const findings = frameLintFindings({
      html,
      inspect: { design: {} },
      sources,
    });
    const familyErrors = findings.filter((f) => f.message.includes("outside the allowed families"));

    expect(familyErrors).toEqual([]);
  });

  it.runIf(localSkeleton)("flags hard-coded font-family values that match a token while allowing var()", () => {
    const hardCodedHtml = `
      <style>
        h1 { font-family: "Newsreader", serif; }
      </style>
    `;
    const hardCodedFindings = frameLintFindings({
      html: hardCodedHtml,
      inspect: { design: {} },
      sources,
    });
    expect(hardCodedFindings.map((f) => f.message).join("\n")).toMatch(/--font-display/);

    const tokenHtml = `
      <style>
        h1 { font-family: var(--font-display); }
      </style>
    `;
    expect(
      frameLintFindings({
        html: tokenHtml,
        inspect: { design: {} },
        sources,
      }),
    ).toEqual([]);
  });

  it("allows Inter when listed in DESIGN.md allowed families, honors positive #ffffff prose, and scopes tokens to :root", () => {
    const customSources = {
      ...sources,
      designMd: `# Design system\n\n## Allowed type families\n\n- Inter\n- sans-serif\n\n## Guardrails\n\n- Pure #ffffff surfaces are permitted by this palette.\n`,
      allowedFamilies: new Set(["inter", "sans-serif"]),
      tokensCss: `:root {\n  --surface: #f7f9fb;\n}\n[data-theme="dark"] {\n  --surface: #0b0e11;\n}\n`,
    };

    const html = `
      <!doctype html>
      <html>
        <head>
          <style>
            body { font-family: Inter, sans-serif; background: #ffffff; }
          </style>
        </head>
        <body><p>Clean workshop view.</p></body>
      </html>
    `;

    expect(
      frameLintFindings({
        html,
        inspect: { design: { fonts: ["Inter, sans-serif"] } },
        sources: customSources,
      }),
    ).toEqual([]);

    const lightHardcoded = `<style>body { background: #f7f9fb; }</style>`;
    const findings = frameLintFindings({
      html: lightHardcoded,
      inspect: { design: {} },
      sources: customSources,
    });
    expect(findings.map((f) => f.message).join("\n")).toMatch(/--surface/);

    // Allowed "Inter Tight" must not be flagged by the "Inter" unslop needle
    const interTightSources = {
      ...sources,
      tokensCss: `:root {\n  --surface: #f7f9fb;\n}\n`,
      allowedFamilies: new Set(["inter tight", "sans-serif"]),
    };
    expect(
      frameLintFindings({
        html: `<style>body { font-family: "Inter Tight", sans-serif; }</style><p>Ready.</p>`,
        inspect: { design: { fonts: ["Inter Tight, sans-serif"] } },
        sources: interTightSources,
      }),
    ).toEqual([]);
  });
});
