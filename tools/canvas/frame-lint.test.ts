import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

import { frameLintFindings, loadFrameLintSources, parseInspectFrame } from "./frame-lint.ts";

const root = fileURLToPath(new URL("../..", import.meta.url));

const fixture = (name: string) => path.join(root, "tools/canvas/fixtures/frame-lint", name);

const sources = loadFrameLintSources(root);

const lint = (htmlName: string, inspectName: string) =>
  frameLintFindings({
    html: readFileSync(fixture(htmlName), "utf8"),
    inspect: parseInspectFrame(readFileSync(fixture(inspectName), "utf8")),
    sources,
  });

describe("frame lint", () => {
  it("reports nothing on the clean fixture", () => {
    expect(lint("clean.html", "clean.inspect.json")).toEqual([]);
  });

  it("reports unslop, DESIGN.md and token findings on the slop fixture", () => {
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

  it("reads rejected looks from DESIGN.md", () => {
    expect(sources.designMd).toMatch(/#000000/);
    expect(sources.designMd).toMatch(/gradient text/);
  });

  it("rejects inspect JSON that is not an inspect_frame result", () => {
    expect(() => parseInspectFrame('{"nope":true}')).toThrow(/inspect/);
  });

  it("does not match Inter inside pointer, interface, or interactive", () => {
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

  it("parses inline font-family without a trailing semicolon cleanly", () => {
    const html = `<p style="font-family: 'Public Sans', sans-serif">Hello</p>`;
    const findings = frameLintFindings({
      html,
      inspect: { design: {} },
      sources,
    });
    const familyErrors = findings.filter((f) => f.message.includes("outside the allowed families"));

    expect(familyErrors).toEqual([]);
  });

  it("flags hard-coded font-family values that match a token while allowing var()", () => {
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
});
