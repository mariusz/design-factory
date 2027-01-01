import { describe, expect, it } from "vitest";

import { parseDesignSystemSource, sanitizeProvenanceUrl } from "./source.ts";

describe("design-system/source.yaml schema", () => {
  it("accepts valid local, imported, and split-source connected manifests", () => {
    const connected = parseDesignSystemSource(`
schemaVersion: "1"
mode: connected
tokens:
  kind: figma
  ref: figma-file:abc123
  figmaMode: light
components:
  kind: library
  ref: "@acme/ui"
library:
  package: "@acme/ui"
  version: "2.1.0"
  framework: react
  stylesheet: "@acme/ui/tokens.css"
  components:
    button:
      importPath: "@acme/ui"
      exportName: Button
`);

    expect(connected.mode).toBe("connected");
    expect(connected.tokens?.kind).toBe("figma");
    expect(connected.library?.components?.["button"]?.exportName).toBe("Button");

    const local = parseDesignSystemSource(`
schemaVersion: "1"
mode: local
`);
    expect(local.mode).toBe("local");
  });

  it("rejects absolute host paths and path traversal", () => {
    expect(() =>
      parseDesignSystemSource(`
schemaVersion: "1"
mode: connected
library:
  path: /Users/alice/work/ui-kit
`),
    ).toThrow(/absolute host path/);

    expect(() =>
      parseDesignSystemSource(`
schemaVersion: "1"
mode: connected
library:
  path: ../../outside/ui-kit
`),
    ).toThrow(/path traversal/);
  });

  it("rejects credential-like keys and credential- or query-bearing URLs", () => {
    expect(() =>
      parseDesignSystemSource(`
schemaVersion: "1"
mode: imported
token: secret-value
`),
    ).toThrow(/credential-like key/);

    expect(() =>
      parseDesignSystemSource(`
schemaVersion: "1"
mode: imported
components:
  kind: storybook
  ref: https://user:pass@storybook.example.com/app
`),
    ).toThrow(/embedded URL credentials/);

    expect(() =>
      parseDesignSystemSource(`
schemaVersion: "1"
mode: imported
components:
  kind: storybook
  ref: https://storybook.example.com/app?token=abc123
`),
    ).toThrow(/query parameters/);
  });

  it("strips credentials, query strings, and hashes in sanitizeProvenanceUrl", () => {
    expect(
      sanitizeProvenanceUrl("https://user:pass@storybook.example.com/ui/?token=secret#docs"),
    ).toBe("https://storybook.example.com/ui");
    expect(() => sanitizeProvenanceUrl("ftp://example.com/tokens")).toThrow(/Unsupported URL scheme/);
  });

  it("allows component slugs named token or password under library.components while rejecting non-HTTP URLs", () => {
    const valid = parseDesignSystemSource(`
schemaVersion: "1"
mode: connected
library:
  package: "@acme/ui"
  components:
    token:
      importPath: "@acme/ui"
      exportName: Token
    password:
      importPath: "@acme/ui"
      exportName: Password
`);
    expect(valid.library?.components?.["token"]?.exportName).toBe("Token");
    expect(valid.library?.components?.["password"]?.exportName).toBe("Password");

    expect(() =>
      parseDesignSystemSource(`
schemaVersion: "1"
mode: imported
components:
  kind: storybook
  ref: git+https://user:pass@github.com/org/repo?token=secret
`),
    ).toThrow(/http:\/\/ or https:\/\//);

    // Allows benign filenames like "Basic Component Tokens.json" while rejecting RFC 7617 Basic auth and URL+header injection
    const benign = parseDesignSystemSource(`
schemaVersion: "1"
mode: imported
tokens:
  kind: figma
  ref: "Basic Component Tokens.json"
`);
    expect(benign.tokens?.ref).toBe("Basic Component Tokens.json");

    expect(() =>
      parseDesignSystemSource(`
schemaVersion: "1"
mode: imported
tokens:
  kind: figma
  ref: "Basic YTpi"
`),
    ).toThrow(/credential/);

    expect(() =>
      parseDesignSystemSource(`
schemaVersion: "1"
mode: imported
tokens:
  kind: figma
  ref: "https://example.com/tokens\\nAuthorization: Bearer secret"
`),
    ).toThrow(/control characters|credential/);
  });
});
