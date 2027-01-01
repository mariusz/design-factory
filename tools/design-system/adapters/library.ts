import { existsSync, readFileSync, realpathSync, statSync } from "node:fs";
import path from "node:path";

import { type DesignSystemIR, type IRComponent, parseDesignSystemIR } from "../ir.ts";
import { extractRootTokenMap, normalizeTokenEntries } from "../tokens.ts";
import { parseFigmaPayloadToIR } from "./figma.ts";

export type LibraryAdapterOptions = {
  readonly root: string;
  readonly packageName?: string;
  readonly libraryPath?: string;
  readonly tokensPath?: string;
  readonly components?: readonly string[];
  readonly componentsOnly?: boolean;
};

type PackageJsonShape = {
  readonly name?: string;
  readonly version?: string;
  readonly style?: string;
  readonly types?: string;
  readonly typings?: string;
  readonly main?: string;
  readonly module?: string;
  readonly exports?: unknown;
  readonly peerDependencies?: Record<string, string>;
  readonly dependencies?: Record<string, string>;
};

const GENERIC_FONTS = new Set([
  "sans-serif",
  "serif",
  "monospace",
  "system-ui",
  "ui-sans-serif",
  "ui-serif",
  "ui-monospace",
]);

function assertContainedPath(root: string, candidate: string, label: string): string {
  if (path.isAbsolute(candidate) || candidate.includes("..")) {
    throw new Error(`${label} must be a repo-relative path without traversal (..): ${candidate}`);
  }
  const full = path.resolve(root, candidate);
  const realRoot = realpathSync(root);
  if (!existsSync(full)) {
    throw new Error(`${label} does not exist: ${candidate}`);
  }
  const realFull = realpathSync(full);
  if (realFull !== realRoot && !realFull.startsWith(`${realRoot}${path.sep}`)) {
    throw new Error(`${label} escapes workspace root: ${candidate}`);
  }
  return realFull;
}

function detectFramework(pkg: PackageJsonShape): string {
  const deps = { ...pkg.dependencies, ...pkg.peerDependencies };
  if ("react" in deps) return "react";
  if ("vue" in deps) return "vue";
  if ("svelte" in deps) return "svelte";
  if ("solid-js" in deps) return "solid";
  if ("lit" in deps) return "lit";
  return "web";
}

function resolveContainedPackageFile(pkgDir: string, relPath: string): string | undefined {
  if (path.isAbsolute(relPath) || relPath.includes("..")) return undefined;
  const candidate = path.resolve(pkgDir, relPath);
  if (!existsSync(candidate) || !statSync(candidate).isFile()) return undefined;
  const realPkg = realpathSync(pkgDir);
  const realCandidate = realpathSync(candidate);
  if (!realCandidate.startsWith(`${realPkg}${path.sep}`)) return undefined;
  return realCandidate;
}

function discoverStylesheetEntry(
  pkgDir: string,
  pkg: PackageJsonShape,
): { readonly filePath: string; readonly publicSubpath: string } | undefined {
  // Prefer public exports CSS subpaths over internal pkg.style paths
  if (pkg.exports !== null && typeof pkg.exports === "object" && !Array.isArray(pkg.exports)) {
    for (const [subpath, target] of Object.entries(pkg.exports as Record<string, unknown>)) {
      if (subpath.startsWith("./") && subpath.endsWith(".css") && typeof target === "string") {
        const resolved = resolveContainedPackageFile(pkgDir, target);
        if (resolved !== undefined) {
          return { filePath: resolved, publicSubpath: subpath.slice(2) };
        }
      }
    }
  }

  if (typeof pkg.style === "string") {
    const resolved = resolveContainedPackageFile(pkgDir, pkg.style);
    if (resolved !== undefined) {
      return { filePath: resolved, publicSubpath: pkg.style.replace(/^\.\//, "") };
    }
  }

  for (const fallback of ["tokens.css", "dist/tokens.css", "styles.css", "dist/styles.css"]) {
    const resolved = resolveContainedPackageFile(pkgDir, fallback);
    if (resolved !== undefined) {
      return { filePath: resolved, publicSubpath: fallback };
    }
  }

  return undefined;
}

type DiscoveredTypeEntry = {
  readonly filePath: string;
  readonly subpath?: string;
};

function collectExportTypes(
  pkgDir: string,
  target: unknown,
  subpath: string | undefined,
  byFile: Map<string, DiscoveredTypeEntry>,
  depth = 0,
): void {
  if (depth > 4 || target === null || target === undefined) return;
  if (typeof target === "string") {
    if (target.endsWith(".d.ts") || target.endsWith(".d.mts") || target.endsWith(".d.cts")) {
      const resolved = resolveContainedPackageFile(pkgDir, target);
      if (resolved !== undefined && !byFile.has(resolved)) {
        byFile.set(resolved, { filePath: resolved, ...(subpath !== undefined ? { subpath } : {}) });
      }
    }
    return;
  }
  if (typeof target === "object" && !Array.isArray(target)) {
    for (const [key, value] of Object.entries(target as Record<string, unknown>)) {
      if (key === "types" && typeof value === "string") {
        const resolved = resolveContainedPackageFile(pkgDir, value);
        if (resolved !== undefined && !byFile.has(resolved)) {
          byFile.set(resolved, { filePath: resolved, ...(subpath !== undefined ? { subpath } : {}) });
        }
      } else if (typeof value === "object" && value !== null) {
        collectExportTypes(pkgDir, value, subpath, byFile, depth + 1);
      }
    }
  }
}

function discoverTypeEntries(pkgDir: string, pkg: PackageJsonShape): DiscoveredTypeEntry[] {
  const byFile = new Map<string, DiscoveredTypeEntry>();

  for (const field of [pkg.types, pkg.typings]) {
    if (typeof field === "string") {
      const resolved = resolveContainedPackageFile(pkgDir, field);
      if (resolved !== undefined) byFile.set(resolved, { filePath: resolved });
    }
  }

  if (pkg.exports !== null && typeof pkg.exports === "object" && !Array.isArray(pkg.exports)) {
    const entries = Object.entries(pkg.exports as Record<string, unknown>);
    const hasSubpathKeys = entries.some(([k]) => k === "." || k.startsWith("./"));

    if (!hasSubpathKeys) {
      // Top-level conditional exports map (e.g. { "types": "./dist/index.d.ts", "import": ... }) -> root subpath
      collectExportTypes(pkgDir, pkg.exports, undefined, byFile);
    } else {
      for (const [exportKey, target] of entries) {
        if (exportKey !== "." && !exportKey.startsWith("./")) continue;
        const subpath = exportKey === "." ? undefined : exportKey.slice(2);
        collectExportTypes(pkgDir, target, subpath, byFile);
      }
    }
  }

  if (byFile.size === 0) {
    for (const fallback of ["index.d.ts", "dist/index.d.ts"]) {
      const resolved = resolveContainedPackageFile(pkgDir, fallback);
      if (resolved !== undefined) byFile.set(resolved, { filePath: resolved });
    }
  }

  return [...byFile.values()];
}

function resolveRelativeDts(fromFile: string, specifier: string, pkgDir: string): string | undefined {
  if (!specifier.startsWith(".")) return undefined;
  const base = path.resolve(path.dirname(fromFile), specifier);
  const strippedJs = base.replace(/\.[cm]?js$/, "");
  const candidates = [
    `${strippedJs}.d.ts`,
    `${base}.d.ts`,
    path.join(base, "index.d.ts"),
    ...(base.endsWith(".d.ts") ? [base] : []),
  ];
  const realPkg = realpathSync(pkgDir);
  for (const candidate of candidates) {
    if (!existsSync(candidate) || !statSync(candidate).isFile()) continue;
    const realCandidate = realpathSync(candidate);
    if (realCandidate.startsWith(`${realPkg}${path.sep}`)) {
      return realCandidate;
    }
  }
  return undefined;
}

function isPascalCaseComponentSymbol(symbol: string): boolean {
  if (!/^[A-Z][A-Za-z0-9]*$/.test(symbol)) return false;
  if (/^(?:Props|Options|Config|Context|Theme|Variant|Tokens?)$/.test(symbol)) return false;
  if (/(?:Props|Options|Event|Config|Params|Context)$/.test(symbol)) return false;
  return true;
}

function scanDtsFile(
  filePath: string,
  pkgDir: string,
  depth: number,
  visited: Set<string>,
  symbols: Set<string>,
): void {
  if (depth > 2 || visited.has(filePath)) return;
  visited.add(filePath);

  const text = readFileSync(filePath, "utf8");

  // Direct value exports: export declare const/function/class Button
  for (const match of text.matchAll(
    /\bexport\s+(?:declare\s+)?(?:const|function|class|var|let)\s+([A-Z][A-Za-z0-9]*)\b/g,
  )) {
    const name = match[1];
    if (name !== undefined && isPascalCaseComponentSymbol(name)) {
      symbols.add(name);
    }
  }

  // Named value re-exports: export { Button, Card as PanelCard } from "./..." (excluding `export type { ... }`)
  for (const match of text.matchAll(
    /\bexport\s+(?!type\b)\{([^}]+)\}(?:\s*from\s*["']([^"']+)["'])?/g,
  )) {
    const body = match[1];
    if (body === undefined) continue;
    for (const part of body.split(",")) {
      const cleaned = part.trim();
      if (cleaned.length === 0 || cleaned.startsWith("type ")) continue;
      const aliasParts = cleaned.split(/\s+as\s+/);
      const exported = (aliasParts[1] ?? aliasParts[0] ?? "").trim();
      if (isPascalCaseComponentSymbol(exported)) {
        symbols.add(exported);
      }
    }
  }

  // Barrel re-exports: export * from "./components"
  for (const match of text.matchAll(/\bexport\s+\*\s+from\s+["']([^"']+)["']/g)) {
    const specifier = match[1];
    if (specifier === undefined) continue;
    const resolved = resolveRelativeDts(filePath, specifier, pkgDir);
    if (resolved !== undefined) {
      scanDtsFile(resolved, pkgDir, depth + 1, visited, symbols);
    }
  }
}

function symbolToSlug(symbol: string): string {
  return symbol
    .replace(/([a-z0-9])([A-Z])/g, "$1-$2")
    .replace(/[^a-zA-Z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .toLowerCase();
}

function symbolToTitle(symbol: string): string {
  return symbol
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/[-_]+/g, " ")
    .trim();
}

function extractFamiliesFromTokens(tokens: Readonly<Record<string, string>>): string[] {
  const families = new Set<string>();
  for (const [name, value] of Object.entries(tokens)) {
    if (!name.includes("font")) continue;
    for (const part of value.split(",")) {
      const cleaned = part.replace(/["']/g, "").trim();
      if (
        cleaned.length > 0 &&
        !cleaned.startsWith("var(") &&
        !GENERIC_FONTS.has(cleaned.toLowerCase()) &&
        !/^[\d.]/.test(cleaned)
      ) {
        families.add(cleaned);
      }
    }
  }
  return [...families].sort();
}

export function loadConnectedLibraryDesignSystem(options: LibraryAdapterOptions): DesignSystemIR {
  let pkgDir: string;
  let importSpecifier: string;
  let libraryPackage: string | undefined;
  let libraryRepoPath: string | undefined;

  if (options.packageName !== undefined) {
    if (options.packageName.includes("..")) {
      throw new Error(`Invalid package name: ${options.packageName}`);
    }
    const candidate = path.join(options.root, "node_modules", ...options.packageName.split("/"));
    if (!existsSync(candidate)) {
      throw new Error(
        `Package "${options.packageName}" is not installed in node_modules. Install it first (for example: npm install ${options.packageName}) and re-run setup.`,
      );
    }
    pkgDir = realpathSync(candidate);
    importSpecifier = options.packageName;
    libraryPackage = options.packageName;
  } else if (options.libraryPath !== undefined) {
    pkgDir = assertContainedPath(options.root, options.libraryPath, "--library-path");
    libraryRepoPath = options.libraryPath.replace(/^\.\//, "").replace(/\/$/, "");
    importSpecifier = `./${libraryRepoPath}`;
  } else {
    throw new Error("Library source requires either --package <name> or --library-path <repo-relative-dir>");
  }

  const pkgJsonPath = resolveContainedPackageFile(pkgDir, "package.json");
  const pkg: PackageJsonShape =
    pkgJsonPath !== undefined
      ? (JSON.parse(readFileSync(pkgJsonPath, "utf8")) as PackageJsonShape)
      : {};

  if (libraryPackage === undefined && typeof pkg.name === "string" && pkg.name.trim().length > 0) {
    importSpecifier = pkg.name.trim();
  }

  const framework = detectFramework(pkg);
  const discoveredStylesheet = discoverStylesheetEntry(pkgDir, pkg);

  let tokens: Record<string, string> = {};
  let modes: Record<string, Record<string, string>> | undefined;
  let typeFamilies: string[] = [];
  let stylesheetRef: string | undefined;

  if (!options.componentsOnly) {
    let tokenFilePath: string | undefined;
    if (options.tokensPath !== undefined) {
      tokenFilePath = assertContainedPath(options.root, options.tokensPath, "--tokens");
      stylesheetRef = options.tokensPath.replace(/^\.\//, "");
    } else if (discoveredStylesheet !== undefined) {
      tokenFilePath = discoveredStylesheet.filePath;
      stylesheetRef =
        libraryPackage !== undefined
          ? `${libraryPackage}/${discoveredStylesheet.publicSubpath}`
          : `${libraryRepoPath}/${discoveredStylesheet.publicSubpath}`;
    }

    if (tokenFilePath !== undefined) {
      const raw = readFileSync(tokenFilePath, "utf8");
      if (tokenFilePath.endsWith(".json")) {
        const parsed = parseFigmaPayloadToIR(JSON.parse(raw));
        tokens = parsed.tokens;
        modes = parsed.modes;
        typeFamilies = parsed.typeFamilies;
      } else {
        const rootMap = extractRootTokenMap(raw, { includeAnyCase: true });
        const normalized = normalizeTokenEntries(
          [...rootMap.entries()].map(([rawName, value]) => ({ rawName, value })),
        );
        if (normalized.errors.length > 0) {
          throw new Error(`Library token CSS normalization failed: ${normalized.errors.join("; ")}`);
        }
        tokens = normalized.tokens;
        typeFamilies = extractFamiliesFromTokens(tokens);
      }
    }
  } else if (discoveredStylesheet !== undefined) {
    stylesheetRef =
      libraryPackage !== undefined
        ? `${libraryPackage}/${discoveredStylesheet.publicSubpath}`
        : `${libraryRepoPath}/${discoveredStylesheet.publicSubpath}`;
  }

  const componentImports = new Map<string, string>();
  if (options.components !== undefined && options.components.length > 0) {
    for (const symbol of options.components) {
      const trimmed = symbol.trim();
      if (trimmed.length > 0) componentImports.set(trimmed, importSpecifier);
    }
  } else {
    for (const entry of discoverTypeEntries(pkgDir, pkg)) {
      const entrySymbols = new Set<string>();
      scanDtsFile(entry.filePath, pkgDir, 0, new Set(), entrySymbols);
      const entryImportPath =
        entry.subpath !== undefined ? `${importSpecifier}/${entry.subpath}` : importSpecifier;
      for (const symbol of entrySymbols) {
        if (!componentImports.has(symbol)) {
          componentImports.set(symbol, entryImportPath);
        }
      }
    }
  }

  if (componentImports.size === 0) {
    throw new Error(
      `No component exports could be discovered in "${libraryPackage ?? libraryRepoPath}". Pass --components Button,Card,... explicitly to declare the connected components.`,
    );
  }

  const libraryComponents: Record<string, { importPath: string; exportName: string }> = {};
  const components: IRComponent[] = [];

  for (const [symbol, resolvedImport] of [...componentImports.entries()].sort(([a], [b]) =>
    a.localeCompare(b),
  )) {
    const slug = symbolToSlug(symbol);
    libraryComponents[slug] = {
      importPath: resolvedImport,
      exportName: symbol,
    };
    components.push({
      slug,
      title: symbolToTitle(symbol),
      importPath: resolvedImport,
      exportName: symbol,
    });
  }

  const ref = libraryPackage ?? libraryRepoPath ?? importSpecifier;

  return parseDesignSystemIR({
    schemaVersion: "1",
    mode: "connected",
    source: {
      ...(!options.componentsOnly && Object.keys(tokens).length > 0
        ? { tokens: { kind: "library", ref } }
        : {}),
      components: { kind: "library", ref },
      library: {
        ...(libraryPackage !== undefined ? { package: libraryPackage } : {}),
        ...(typeof pkg.version === "string" ? { version: pkg.version } : {}),
        ...(libraryRepoPath !== undefined ? { path: libraryRepoPath } : {}),
        framework,
        ...(stylesheetRef !== undefined ? { stylesheet: stylesheetRef } : {}),
        components: libraryComponents,
      },
    },
    tokens,
    ...(modes !== undefined ? { modes } : {}),
    typeFamilies,
    components,
  });
}
