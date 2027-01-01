import { existsSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { z } from "zod";

import { type DesignSystemIR, type IRComponent, parseDesignSystemIR } from "../ir.ts";
import { sanitizeProvenanceUrl } from "../source.ts";
import { extractRootTokenMap, normalizeTokenEntries } from "../tokens.ts";
import { parseFigmaPayloadToIR } from "./figma.ts";

export type StorybookAdapterOptions = {
  readonly storybookDir?: string;
  readonly storybookUrl?: string;
  readonly tokensPath?: string;
  readonly root?: string;
  readonly fetchImpl?: typeof fetch;
};

const storyEntrySchema = z
  .object({
    id: z.string().min(1),
    name: z.string().min(1),
    title: z.string().min(1),
    importPath: z.string().optional(),
    type: z.enum(["story", "docs"]).optional(),
    tags: z.array(z.string()).optional(),
  })
  .passthrough();

const indexV5Schema = z
  .object({
    v: z.number(),
    entries: z.record(z.string(), storyEntrySchema),
  })
  .passthrough();

const storiesLegacySchema = z
  .object({
    v: z.number().optional(),
    stories: z.record(z.string(), storyEntrySchema),
  })
  .passthrough();

const GENERIC_FONTS = new Set([
  "sans-serif",
  "serif",
  "monospace",
  "system-ui",
  "ui-sans-serif",
  "ui-serif",
  "ui-monospace",
]);

function sanitizeStoryImportPath(rawPath: string | undefined): string | undefined {
  if (rawPath === undefined) return undefined;
  const trimmed = rawPath.trim();
  if (
    trimmed.length === 0 ||
    /^[a-z][a-z0-9+.-]*:\/\//i.test(trimmed) ||
    /^(?:\/|[a-zA-Z]:[\\/]|\\\\)/.test(trimmed) ||
    trimmed.includes("..") ||
    /[\0\r\n]/.test(trimmed) ||
    /<!--|-->/.test(trimmed)
  ) {
    return undefined;
  }
  return trimmed;
}

function slugifySegment(value: string): string {
  const slug = value
    .replace(/([a-z0-9])([A-Z])/g, "$1-$2")
    .replace(/[^a-zA-Z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .toLowerCase();
  return slug.length > 0 ? slug : "component";
}

function parseStoryTitle(title: string): {
  readonly fullKey: string;
  readonly leafSlug: string;
  readonly fullSlug: string;
  readonly displayTitle: string;
  readonly category?: string;
} {
  const segments = title
    .split("/")
    .map((part) => part.trim())
    .filter((part) => part.length > 0);

  const displayTitle = segments[segments.length - 1] ?? title.trim();
  const category = segments.length > 1 ? segments[0]?.toLowerCase() : undefined;
  const leafSlug = slugifySegment(displayTitle);
  const fullSlug = slugifySegment(segments.join("-"));

  return {
    fullKey: segments.map((s) => s.toLowerCase()).join("/"),
    leafSlug,
    fullSlug,
    displayTitle,
    ...(category !== undefined ? { category } : {}),
  };
}

function extractFamiliesFromTokens(tokens: Readonly<Record<string, string>>): string[] {
  const families = new Set<string>();
  for (const [name, value] of Object.entries(tokens)) {
    if (!name.includes("font")) continue;
    for (const part of value.split(",")) {
      const cleaned = part.replace(/["']/g, "").trim();
      if (cleaned.length > 0 && !cleaned.startsWith("var(") && !GENERIC_FONTS.has(cleaned.toLowerCase()) && !/^[\d.]/.test(cleaned)) {
        families.add(cleaned);
      }
    }
  }
  return [...families].sort();
}

function loadTokensFromFile(tokensPath: string): {
  readonly tokens: Record<string, string>;
  readonly modes?: Record<string, Record<string, string>>;
  readonly typeFamilies: string[];
} {
  const raw = readFileSync(tokensPath, "utf8");
  if (tokensPath.endsWith(".json")) {
    const ir = parseFigmaPayloadToIR(JSON.parse(raw));
    return {
      tokens: ir.tokens,
      ...(ir.modes !== undefined ? { modes: ir.modes } : {}),
      typeFamilies: ir.typeFamilies,
    };
  }

  const rootMap = extractRootTokenMap(raw, { includeAnyCase: true });
  const entries = [...rootMap.entries()].map(([rawName, value]) => ({ rawName, value }));
  const normalized = normalizeTokenEntries(entries);
  if (normalized.errors.length > 0) {
    throw new Error(`Storybook token CSS normalization failed: ${normalized.errors.join("; ")}`);
  }

  return {
    tokens: normalized.tokens,
    typeFamilies: extractFamiliesFromTokens(normalized.tokens),
  };
}

function parseManifestEntries(rawManifest: unknown): readonly z.infer<typeof storyEntrySchema>[] {
  const v5 = indexV5Schema.safeParse(rawManifest);
  if (v5.success) {
    return Object.values(v5.data.entries);
  }

  const legacy = storiesLegacySchema.safeParse(rawManifest);
  if (legacy.success) {
    return Object.values(legacy.data.stories);
  }

  throw new Error("Unrecognized Storybook manifest; expected index.json (v5 entries) or stories.json (stories)");
}

function resolveLocalManifest(storybookDir: string): { readonly manifestPath: string; readonly searchDir: string } {
  if (existsSync(storybookDir) && statSync(storybookDir).isFile()) {
    return { manifestPath: storybookDir, searchDir: path.dirname(storybookDir) };
  }

  const candidates = [
    path.join(storybookDir, "index.json"),
    path.join(storybookDir, "storybook-static", "index.json"),
    path.join(storybookDir, "stories.json"),
    path.join(storybookDir, "storybook-static", "stories.json"),
  ];

  for (const candidate of candidates) {
    if (existsSync(candidate) && statSync(candidate).isFile()) {
      return { manifestPath: candidate, searchDir: path.dirname(candidate) };
    }
  }

  throw new Error(
    `No Storybook index.json or stories.json found in "${storybookDir}". Run "npx storybook index" in your Storybook project or pass a built storybook-static directory.`,
  );
}

function safeRefForPath(targetPath: string, root?: string): string {
  if (root !== undefined) {
    const rel = path.relative(path.resolve(root), path.resolve(targetPath));
    if (rel !== "" && !rel.startsWith("..") && !path.isAbsolute(rel)) {
      return rel.split(path.sep).join("/");
    }
  }
  return path.basename(targetPath);
}

export async function loadStorybookDesignSystem(
  options: StorybookAdapterOptions,
): Promise<DesignSystemIR> {
  let rawManifest: unknown;
  let componentRef: string;
  let discoveredTokensPath = options.tokensPath;

  if (options.storybookDir !== undefined) {
    const { manifestPath, searchDir } = resolveLocalManifest(options.storybookDir);
    rawManifest = JSON.parse(readFileSync(manifestPath, "utf8"));
    componentRef = safeRefForPath(manifestPath, options.root);

    if (discoveredTokensPath === undefined) {
      const candidateTokens = path.join(searchDir, "tokens.css");
      if (existsSync(candidateTokens)) {
        discoveredTokensPath = candidateTokens;
      }
    }
  } else if (options.storybookUrl !== undefined) {
    const cleanBase = sanitizeProvenanceUrl(options.storybookUrl);
    componentRef = cleanBase;
    const fetchFn = options.fetchImpl ?? fetch;

    const rawParsed = new URL(options.storybookUrl);
    const authHeader =
      rawParsed.username !== "" || rawParsed.password !== ""
        ? `Basic ${Buffer.from(`${decodeURIComponent(rawParsed.username)}:${decodeURIComponent(rawParsed.password)}`).toString("base64")}`
        : undefined;

    const buildManifestUrl = (fileName: "index.json" | "stories.json") => {
      const parsed = new URL(options.storybookUrl!);
      parsed.username = "";
      parsed.password = "";
      parsed.pathname = `${parsed.pathname.replace(/\/+$/, "")}/${fileName}`;
      parsed.hash = "";
      return parsed.toString();
    };

    const fetchManifest = async (fileName: "index.json" | "stories.json") => {
      try {
        return await fetchFn(
          buildManifestUrl(fileName),
          authHeader !== undefined ? { headers: { Authorization: authHeader } } : undefined,
        );
      } catch {
        throw new Error(
          `Network error fetching Storybook manifest from ${cleanBase}. Run "npx storybook index" locally and pass --storybook-dir <dir> instead.`,
        );
      }
    };

    let response = await fetchManifest("index.json");
    if (response.status === 404) {
      response = await fetchManifest("stories.json");
    }

    if (!response.ok) {
      throw new Error(
        `Failed to fetch Storybook manifest from ${cleanBase} (HTTP ${response.status}). Run "npx storybook index" locally and pass --storybook-dir <dir> instead.`,
      );
    }

    rawManifest = await response.json();
  } else {
    throw new Error("Storybook source requires either --storybook-dir <dir> or --storybook-url <url>");
  }

  const entries = parseManifestEntries(rawManifest);
  const groupedByFullTitle = new Map<
    string,
    {
      readonly leafSlug: string;
      readonly fullSlug: string;
      readonly title: string;
      readonly category?: string;
      readonly variants: Set<string>;
      readonly importPath?: string;
    }
  >();

  for (const entry of entries) {
    if (entry.type === "docs" || entry.tags?.includes("docs-only")) continue;

    const parsed = parseStoryTitle(entry.title);
    const existing = groupedByFullTitle.get(parsed.fullKey);
    if (existing !== undefined) {
      existing.variants.add(entry.name);
      continue;
    }

    const safeImport = sanitizeStoryImportPath(entry.importPath);
    groupedByFullTitle.set(parsed.fullKey, {
      leafSlug: parsed.leafSlug,
      fullSlug: parsed.fullSlug,
      title: parsed.displayTitle,
      ...(parsed.category !== undefined ? { category: parsed.category } : {}),
      variants: new Set([entry.name]),
      ...(safeImport !== undefined ? { importPath: safeImport } : {}),
    });
  }

  // Use clean leafSlug when unique, and disambiguate with fullSlug when leaf names collide
  const leafCounts = new Map<string, number>();
  for (const data of groupedByFullTitle.values()) {
    leafCounts.set(data.leafSlug, (leafCounts.get(data.leafSlug) ?? 0) + 1);
  }

  const components: IRComponent[] = [...groupedByFullTitle.values()]
    .map((data) => {
      const slug = (leafCounts.get(data.leafSlug) ?? 0) > 1 ? data.fullSlug : data.leafSlug;
      return {
        slug,
        title: data.title,
        ...(data.category !== undefined ? { category: data.category } : {}),
        variants: [...data.variants].sort(),
        description:
          data.importPath !== undefined
            ? `Storybook component sourced from \`${data.importPath}\`.`
            : `Storybook component imported from ${componentRef}.`,
      };
    })
    .sort((a, b) => a.slug.localeCompare(b.slug));

  const warnings: string[] = [];
  let tokens: Record<string, string> = {};
  let modes: Record<string, Record<string, string>> | undefined;
  let typeFamilies: string[] = [];
  let tokensRef: string | undefined;

  if (discoveredTokensPath !== undefined) {
    const loaded = loadTokensFromFile(discoveredTokensPath);
    tokens = loaded.tokens;
    modes = loaded.modes;
    typeFamilies = loaded.typeFamilies;
    tokensRef = safeRefForPath(discoveredTokensPath, options.root);
  } else {
    warnings.push(
      "No --tokens CSS or JSON file was provided or discovered for Storybook; existing tokens.css values will be preserved.",
    );
  }

  if (components.length === 0 && Object.keys(tokens).length === 0) {
    throw new Error(
      `Storybook manifest at ${componentRef} contained no component stories and no tokens were provided. Pass a Storybook with non-docs stories or provide --tokens <css-or-json>.`,
    );
  }

  return parseDesignSystemIR({
    schemaVersion: "1",
    mode: "imported",
    source: {
      ...(tokensRef !== undefined ? { tokens: { kind: "storybook", ref: tokensRef } } : {}),
      ...(components.length > 0 ? { components: { kind: "storybook", ref: componentRef } } : {}),
    },
    tokens,
    ...(modes !== undefined ? { modes } : {}),
    typeFamilies,
    components,
    ...(warnings.length > 0 ? { warnings } : {}),
  });
}
