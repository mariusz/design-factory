import { existsSync, readFileSync, realpathSync, statSync } from "node:fs";
import path from "node:path";

import { type DesignSystemIR, type IRComponent, isRecord, parseDesignSystemIR } from "../ir.ts";
import { NPM_PACKAGE_NAME_PATTERN } from "../source.ts";
import {
  extractFontFamiliesFromTokenMap,
  extractRootTokenMap,
  normalizeTokenEntries,
} from "../tokens.ts";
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
  readonly version?: string;
  readonly style?: string;
  readonly types?: string;
  readonly typings?: string;
  readonly main?: string;
  readonly module?: string;
  readonly exports?: unknown;
  readonly peerDependencies?: Readonly<Record<string, unknown>>;
  readonly dependencies?: Readonly<Record<string, unknown>>;
};

function parsePackageJson(raw: unknown, pkgJsonPath: string): PackageJsonShape {
  if (!isRecord(raw)) {
    throw new Error(`Invalid package.json at "${pkgJsonPath}": expected a JSON object`);
  }
  const style =
    typeof raw["style"] === "string"
      ? raw["style"]
      : Array.isArray(raw["style"]) && typeof raw["style"][0] === "string"
        ? raw["style"][0]
        : undefined;
  return {
    ...(typeof raw["version"] === "string" ? { version: raw["version"] } : {}),
    ...(style !== undefined ? { style } : {}),
    ...(typeof raw["types"] === "string" ? { types: raw["types"] } : {}),
    ...(typeof raw["typings"] === "string" ? { typings: raw["typings"] } : {}),
    ...(typeof raw["main"] === "string" ? { main: raw["main"] } : {}),
    ...(typeof raw["module"] === "string" ? { module: raw["module"] } : {}),
    ...("exports" in raw ? { exports: raw["exports"] } : {}),
    ...(isRecord(raw["peerDependencies"]) ? { peerDependencies: raw["peerDependencies"] } : {}),
    ...(isRecord(raw["dependencies"]) ? { dependencies: raw["dependencies"] } : {}),
  };
}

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

function hasDepKey(pkg: PackageJsonShape, key: string): boolean {
  return (
    (pkg.dependencies !== undefined && Object.hasOwn(pkg.dependencies, key)) ||
    (pkg.peerDependencies !== undefined && Object.hasOwn(pkg.peerDependencies, key))
  );
}

function detectFramework(pkg: PackageJsonShape): string {
  if (hasDepKey(pkg, "react")) return "react";
  if (hasDepKey(pkg, "vue")) return "vue";
  if (hasDepKey(pkg, "svelte")) return "svelte";
  if (hasDepKey(pkg, "solid-js")) return "solid";
  if (hasDepKey(pkg, "lit")) return "lit";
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

const APPLICABLE_EXPORT_CONDITIONS = new Set(["import", "node", "default", "require"]);

function selectNodeExportTarget(target: unknown, depth = 0): { readonly selected: unknown; readonly truncated: boolean } {
  if (depth > 4) return { selected: null, truncated: true };
  if (target === null || target === undefined) return { selected: null, truncated: false };
  if (typeof target === "string") {
    return { selected: target.startsWith("./") ? target : null, truncated: false };
  }
  if (Array.isArray(target)) {
    for (const candidate of target) {
      // In Node's package exports fallback arrays, null is skipped in favor of subsequent valid entries
      if (candidate === null) continue;
      const res = selectNodeExportTarget(candidate, depth + 1);
      if (res.truncated || res.selected !== null) return res;
    }
    return { selected: null, truncated: false };
  }
  if (isRecord(target)) {
    return { selected: target, truncated: false };
  }
  return { selected: null, truncated: false };
}

function extractConditionalExportFile(
  pkgDir: string,
  target: unknown,
  predicate: (file: string) => boolean,
  preferredKeys: readonly string[] = ["style", "import", "node", "default", "require"],
  depth = 0,
): string | undefined {
  if (depth > 4 || target === null || target === undefined) return undefined;
  if (typeof target === "string") {
    if (!predicate(target)) return undefined;
    return resolveContainedPackageFile(pkgDir, target);
  }
  if (Array.isArray(target)) {
    const { selected } = selectNodeExportTarget(target, depth + 1);
    if (selected === null) return undefined;
    return extractConditionalExportFile(pkgDir, selected, predicate, preferredKeys, depth + 1);
  }
  if (isRecord(target)) {
    const allowed = new Set(preferredKeys);
    for (const [key, value] of Object.entries(target)) {
      if (!allowed.has(key)) continue;
      const found = extractConditionalExportFile(pkgDir, value, predicate, preferredKeys, depth + 1);
      if (found !== undefined) return found;
    }
  }
  return undefined;
}

function discoverStylesheetEntry(
  pkgDir: string,
  pkg: PackageJsonShape,
  isNpmPackage: boolean,
): {
  readonly filePath: string;
  readonly publicSubpath?: string;
  readonly pkgRelPath: string;
} | undefined {
  const realPkg = realpathSync(pkgDir);
  const toPkgRel = (resolved: string) => path.relative(realPkg, resolved).split(path.sep).join("/");
  const hasExportMap = pkg.exports !== null && pkg.exports !== undefined;

  // Prefer public exports CSS subpaths (string or conditional object) over internal pkg.style paths
  if (hasExportMap && isRecord(pkg.exports)) {
    for (const [subpath, target] of Object.entries(pkg.exports)) {
      if (subpath.startsWith("./") && subpath.endsWith(".css")) {
        const resolved = extractConditionalExportFile(pkgDir, target, (f) => f.endsWith(".css"));
        if (resolved !== undefined) {
          return {
            filePath: resolved,
            publicSubpath: subpath.slice(2),
            pkgRelPath: toPkgRel(resolved),
          };
        }
      }
    }
  }

  // When an npm package defines an exports map without a public CSS export,
  // we may still read pkg.style / fallback CSS on disk for tokens, but must NOT
  // publish an unexported internal path as a public package stylesheet import.
  const canPublishDirectPath = !isNpmPackage || !hasExportMap;

  if (typeof pkg.style === "string") {
    const resolved = resolveContainedPackageFile(pkgDir, pkg.style);
    if (resolved !== undefined) {
      const pkgRelPath = toPkgRel(resolved);
      return {
        filePath: resolved,
        ...(canPublishDirectPath ? { publicSubpath: pkgRelPath } : {}),
        pkgRelPath,
      };
    }
  }

  for (const fallback of ["tokens.css", "dist/tokens.css", "styles.css", "dist/styles.css"]) {
    const resolved = resolveContainedPackageFile(pkgDir, fallback);
    if (resolved !== undefined) {
      const pkgRelPath = toPkgRel(resolved);
      return {
        filePath: resolved,
        ...(canPublishDirectPath ? { publicSubpath: fallback } : {}),
        pkgRelPath,
      };
    }
  }

  return undefined;
}

type DiscoveredTypeEntry = {
  readonly filePath: string;
  readonly subpath?: string;
  readonly runtimePkgRelPath?: string;
};

const RUNTIME_FILE_PATTERN = /\.(?:[cm]?js|[cm]?ts|tsx|jsx)$/;
const DECLARATION_FILE_PATTERN = /\.d\.[cm]?ts$/;

function isRuntimeFilePath(filePath: string): boolean {
  return RUNTIME_FILE_PATTERN.test(filePath) && !DECLARATION_FILE_PATTERN.test(filePath);
}

function resolveRuntimeRelForExport(
  pkgDir: string,
  target: unknown,
  fallbackDtsPath?: string,
): string | undefined {
  const realPkg = realpathSync(pkgDir);
  const runtimeFile = extractConditionalExportFile(
    pkgDir,
    target,
    isRuntimeFilePath,
    ["import", "default", "require"],
  );
  if (runtimeFile !== undefined) {
    return path.relative(realPkg, runtimeFile).split(path.sep).join("/");
  }
  if (fallbackDtsPath !== undefined) {
    const stem = fallbackDtsPath.replace(/\.d\.[cm]?ts$/, "");
    for (const ext of [".js", ".mjs", ".cjs", ".ts", ".tsx", ".jsx"]) {
      const candidate = `${stem}${ext}`;
      if (!existsSync(candidate) || !statSync(candidate).isFile()) continue;
      const realCandidate = realpathSync(candidate);
      if (realCandidate.startsWith(`${realPkg}${path.sep}`)) {
        return path.relative(realPkg, realCandidate).split(path.sep).join("/");
      }
    }
  }
  return undefined;
}

function resolveDtsFromTargetString(pkgDir: string, target: string): string | undefined {
  if (target.endsWith(".d.ts") || target.endsWith(".d.mts") || target.endsWith(".d.cts")) {
    return resolveContainedPackageFile(pkgDir, target);
  }
  // Apply TypeScript extension substitution for exported JS targets (e.g. ./dist/button.js -> ./dist/button.d.ts)
  const jsMatch = /^(.*)\.(m|c)?js$/.exec(target);
  if (jsMatch?.[1] !== undefined) {
    const stem = jsMatch[1];
    const extPrefix = jsMatch[2] ?? "";
    const candidates = [
      `${stem}.d.${extPrefix}ts`,
      `${stem}.d.ts`,
    ];
    for (const candidate of candidates) {
      const resolved = resolveContainedPackageFile(pkgDir, candidate);
      if (resolved !== undefined) return resolved;
    }
  }
  return undefined;
}

function collectExportTypes(
  pkgDir: string,
  target: unknown,
  subpath: string | undefined,
  byFile: Map<string, DiscoveredTypeEntry>,
  state: { incomplete: boolean },
  rootTarget: unknown = target,
  depth = 0,
): boolean {
  if (depth > 4) {
    state.incomplete = true;
    return false;
  }
  if (target === null || target === undefined) return false;
  if (typeof target === "string") {
    const resolved = resolveDtsFromTargetString(pkgDir, target);
    const runtimePkgRelPath = resolveRuntimeRelForExport(pkgDir, rootTarget);
    if (resolved !== undefined) {
      if (!byFile.has(resolved)) {
        byFile.set(resolved, {
          filePath: resolved,
          ...(subpath !== undefined ? { subpath } : {}),
          ...(runtimePkgRelPath !== undefined ? { runtimePkgRelPath } : {}),
        });
      }
      if (runtimePkgRelPath === undefined) {
        state.incomplete = true;
      }
      return true;
    }
    if (isRuntimeFilePath(target)) {
      state.incomplete = true;
      return true;
    }
    return false;
  }
  if (Array.isArray(target)) {
    // Select the first valid Node export target before checking filesystem declarations
    const { selected, truncated } = selectNodeExportTarget(target, depth + 1);
    if (truncated) {
      state.incomplete = true;
      return false;
    }
    if (selected === null) return false;
    return collectExportTypes(pkgDir, selected, subpath, byFile, state, selected, depth + 1);
  }
  if (isRecord(target)) {
    // Prefer explicit "types" paired with the selected runtime condition; never mix CJS-only types into ESM
    if (typeof target["types"] === "string") {
      const resolved = resolveContainedPackageFile(pkgDir, target["types"]);
      if (resolved !== undefined) {
        const runtimePkgRelPath = resolveRuntimeRelForExport(pkgDir, rootTarget);
        if (!byFile.has(resolved)) {
          byFile.set(resolved, {
            filePath: resolved,
            ...(subpath !== undefined ? { subpath } : {}),
            ...(runtimePkgRelPath !== undefined ? { runtimePkgRelPath } : {}),
          });
        }
        if (runtimePkgRelPath === undefined) {
          state.incomplete = true;
        }
        return true;
      }
    }
    // Evaluate applicable Node conditions in declaration order (per Node ESM resolution spec)
    let sawUnsupportedCondition = false;
    for (const [key, value] of Object.entries(target)) {
      if (key === "types") continue;
      if (!APPLICABLE_EXPORT_CONDITIONS.has(key)) {
        sawUnsupportedCondition = true;
        continue;
      }
      if (value === null) {
        // An applicable condition explicitly mapped to null blocks fallback to later conditions
        return true;
      }
      let matched = false;
      if (typeof value === "object" && value !== null) {
        matched = collectExportTypes(pkgDir, value, subpath, byFile, state, value, depth + 1);
      } else if (typeof value === "string") {
        matched = collectExportTypes(pkgDir, value, subpath, byFile, state, value, depth + 1);
      }
      if (matched) return true;
    }
    if (sawUnsupportedCondition) {
      state.incomplete = true;
    }
  }
  return false;
}

function discoverTypeEntries(
  pkgDir: string,
  pkg: PackageJsonShape,
  isNpmPackage: boolean,
): {
  readonly entries: DiscoveredTypeEntry[];
  readonly hasRootExport: boolean;
  readonly rootRuntimePkgRelPath?: string;
  readonly incomplete: boolean;
} {
  const byFile = new Map<string, DiscoveredTypeEntry>();
  const state = { incomplete: false };
  let hasRootExport = true;
  let rootExportTarget: unknown = undefined;

  // Inspect public package.json exports first so subpath-only packages preserve their public subpaths
  if (pkg.exports !== null && pkg.exports !== undefined) {
    if (typeof pkg.exports === "string" || Array.isArray(pkg.exports)) {
      hasRootExport = true;
      rootExportTarget = pkg.exports;
      collectExportTypes(pkgDir, pkg.exports, undefined, byFile, state, pkg.exports);
    } else if (isRecord(pkg.exports)) {
      const entries = Object.entries(pkg.exports);
      const hasSubpathKeys = entries.some(([k]) => k === "." || k.startsWith("./"));

      if (!hasSubpathKeys) {
        hasRootExport = true;
        rootExportTarget = pkg.exports;
        collectExportTypes(pkgDir, pkg.exports, undefined, byFile, state, pkg.exports);
      } else {
        hasRootExport = entries.some(([k]) => k === ".");
        for (const [exportKey, target] of entries) {
          if (exportKey.includes("*")) {
            state.incomplete = true;
            continue;
          }
          if (exportKey !== "." && !exportKey.startsWith("./")) continue;
          if (exportKey === ".") rootExportTarget = target;
          const subpath = exportKey === "." ? undefined : exportKey.slice(2);
          collectExportTypes(pkgDir, target, subpath, byFile, state, target);
        }
      }
    }
  }

  const hasExplicitExports = pkg.exports !== null && pkg.exports !== undefined;
  const hasRootTypeEntry = [...byFile.values()].some((entry) => entry.subpath === undefined);
  const realPkg = realpathSync(pkgDir);
  const rootRuntimeCandidates = isNpmPackage
    ? [pkg.module, pkg.main, "index.js"]
    : [pkg.module, pkg.main, "index.js", "dist/index.js"];
  const fallbackRootRuntime = hasExplicitExports
    ? resolveRuntimeRelForExport(pkgDir, rootExportTarget)
    : (() => {
        for (const field of rootRuntimeCandidates) {
          if (typeof field !== "string" || !isRuntimeFilePath(field)) continue;
          const resolved = resolveContainedPackageFile(pkgDir, field);
          if (resolved !== undefined) {
            return path.relative(realPkg, resolved).split(path.sep).join("/");
          }
        }
        return undefined;
      })();

  if (hasExplicitExports && hasRootExport && fallbackRootRuntime === undefined) {
    hasRootExport = false;
  }

  if (hasRootExport && !hasRootTypeEntry) {
    for (const field of [pkg.types, pkg.typings, "index.d.ts", "dist/index.d.ts"]) {
      if (typeof field !== "string") continue;
      const resolved = resolveContainedPackageFile(pkgDir, field);
      if (resolved !== undefined && !byFile.has(resolved)) {
        const runtimePkgRelPath =
          fallbackRootRuntime ??
          (hasExplicitExports || isNpmPackage ? undefined : resolveRuntimeRelForExport(pkgDir, undefined, resolved));
        byFile.set(resolved, {
          filePath: resolved,
          ...(runtimePkgRelPath !== undefined ? { runtimePkgRelPath } : {}),
        });
        break;
      }
    }
  }

  return {
    entries: [...byFile.values()],
    hasRootExport,
    ...(fallbackRootRuntime !== undefined ? { rootRuntimePkgRelPath: fallbackRootRuntime } : {}),
    incomplete: state.incomplete,
  };
}

function resolveRelativeDts(fromFile: string, specifier: string, pkgDir: string): string | undefined {
  if (!specifier.startsWith(".")) return undefined;
  const base = path.resolve(path.dirname(fromFile), specifier);
  const jsMatch = /^(.*)\.(m|c)?js$/.exec(base);
  const stripped = jsMatch?.[1] ?? base;
  const extPrefix = jsMatch?.[2] ?? "";
  const candidates = [
    ...(extPrefix.length > 0 ? [`${stripped}.d.${extPrefix}ts`] : []),
    `${stripped}.d.ts`,
    `${stripped}.d.mts`,
    `${stripped}.d.cts`,
    `${base}.d.ts`,
    `${base}.d.mts`,
    `${base}.d.cts`,
    path.join(base, "index.d.ts"),
    path.join(base, "index.d.mts"),
    path.join(base, "index.d.cts"),
    ...(base.endsWith(".d.ts") || base.endsWith(".d.mts") || base.endsWith(".d.cts") ? [base] : []),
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

function stripTsComments(source: string): string {
  let out = "";
  let i = 0;
  let quote: '"' | "'" | "`" | null = null;

  while (i < source.length) {
    const ch = source[i] ?? "";
    const next = source[i + 1] ?? "";

    if (quote !== null) {
      out += ch;
      if (ch === "\\" && i + 1 < source.length) {
        out += next;
        i += 2;
        continue;
      }
      if (ch === quote) quote = null;
      i += 1;
      continue;
    }

    if (ch === '"' || ch === "'" || ch === "`") {
      quote = ch;
      out += ch;
      i += 1;
      continue;
    }

    if (ch === "/" && next === "/") {
      i += 2;
      while (i < source.length && source[i] !== "\n") i += 1;
      continue;
    }

    if (ch === "/" && next === "*") {
      i += 2;
      while (i < source.length && !(source[i] === "*" && source[i + 1] === "/")) {
        if (source[i] === "\n") out += "\n";
        i += 1;
      }
      i += 2;
      continue;
    }

    out += ch;
    i += 1;
  }

  return out;
}

function isPascalCaseComponentSymbol(symbol: string): boolean {
  if (!/^[A-Z][A-Za-z0-9]*$/.test(symbol)) return false;
  if (/^(?:Props|Options|Config|Context|Theme|Variant|Tokens?)$/.test(symbol)) return false;
  if (/(?:Props|Options|Event|Config|Params|Context)$/.test(symbol)) return false;
  return true;
}

function classifyDtsDeclarations(text: string): {
  readonly valueNames: Set<string>;
  readonly typeOnlyNames: Set<string>;
  readonly importedValues: Map<string, { readonly specifier: string; readonly importedName: string }>;
} {
  const clean = stripTsComments(text);
  const topLevel = stripBraceBlocksForTopLevel(clean);
  const valueNames = new Set<string>();
  const typeOnlyNames = new Set<string>();
  const importedValues = new Map<string, { readonly specifier: string; readonly importedName: string }>();

  for (const match of topLevel.matchAll(
    /(?:^|[;\n}])\s*(?:export\s+)?(?:declare\s+)?(?:const|function|class|var|let|enum)\s+([A-Z][A-Za-z0-9]*)\b/g,
  )) {
    if (match[1] !== undefined) valueNames.add(match[1]);
  }
  for (const match of topLevel.matchAll(
    /(?:^|[;\n}])\s*(?:export\s+)?(?:declare\s+)?(?:interface|type)\s+([A-Z][A-Za-z0-9]*)\b/g,
  )) {
    if (match[1] !== undefined && !valueNames.has(match[1])) {
      typeOnlyNames.add(match[1]);
    }
  }
  // Track `import type * as Ns from "..."`
  for (const match of clean.matchAll(
    /(?:^|[;\n}])\s*import\s+type\s+\*\s+as\s+([A-Z][A-Za-z0-9]*)\s+from\s*["'][^"']+["']/g,
  )) {
    if (match[1] !== undefined && !valueNames.has(match[1])) {
      typeOnlyNames.add(match[1]);
    }
  }
  // Track `import type { A, B as C }` and `import type DefaultType`
  for (const match of clean.matchAll(
    /(?:^|[;\n}])\s*import\s+type\s+(?:([A-Z][A-Za-z0-9]*)\s*(?:,\s*)?)?(?:\{([^}]+)\})?\s*from\s*["'][^"']+["']/g,
  )) {
    if (match[1] !== undefined && !valueNames.has(match[1])) {
      typeOnlyNames.add(match[1]);
    }
    if (match[2] !== undefined) {
      for (const part of match[2].split(",")) {
        const cleaned = part.trim();
        if (cleaned.length === 0) continue;
        const aliasParts = cleaned.split(/\s+as\s+/);
        const local = (aliasParts[1] ?? aliasParts[0] ?? "").trim();
        if (/^[A-Z][A-Za-z0-9]*$/.test(local) && !valueNames.has(local)) {
          typeOnlyNames.add(local);
        }
      }
    }
  }
  // Track inline type specifiers and non-type named imports in `import { type Foo, Bar as Baz } from "..."`
  for (const match of clean.matchAll(
    /(?:^|[;\n}])\s*import\s+(?!type\b)(?:[A-Za-z0-9_$]+\s*,\s*)?\{([^}]+)\}\s*from\s*["']([^"']+)["']/g,
  )) {
    const body = match[1];
    const specifier = match[2];
    if (body === undefined || specifier === undefined) continue;
    for (const part of body.split(",")) {
      const cleaned = part.trim();
      if (cleaned.length === 0) continue;
      if (cleaned.startsWith("type ")) {
        const inner = cleaned.slice("type ".length).trim();
        const aliasParts = inner.split(/\s+as\s+/);
        const local = (aliasParts[1] ?? aliasParts[0] ?? "").trim();
        if (/^[A-Z][A-Za-z0-9]*$/.test(local) && !valueNames.has(local)) {
          typeOnlyNames.add(local);
        }
      } else {
        const aliasParts = cleaned.split(/\s+as\s+/);
        const importedName = (aliasParts[0] ?? "").trim();
        const local = (aliasParts[1] ?? aliasParts[0] ?? "").trim();
        if (/^[A-Z][A-Za-z0-9]*$/.test(local) && !valueNames.has(local)) {
          importedValues.set(local, { specifier, importedName });
        }
      }
    }
  }
  return { valueNames, typeOnlyNames, importedValues };
}

function isExportedSymbolTypeOnly(
  filePath: string,
  symbolName: string,
  pkgDir: string,
  visited = new Set<string>(),
  depth = 0,
): boolean {
  if (depth > 4) return false;
  const visitKey = `${filePath}:${symbolName}`;
  if (visited.has(visitKey)) return false;
  visited.add(visitKey);

  const text = stripTsComments(readFileSync(filePath, "utf8"));
  const { valueNames, typeOnlyNames, importedValues } = classifyDtsDeclarations(text);

  if (valueNames.has(symbolName)) return false;
  if (typeOnlyNames.has(symbolName)) return true;

  const imported = importedValues.get(symbolName);
  if (imported !== undefined) {
    const resolved = resolveRelativeDts(filePath, imported.specifier, pkgDir);
    if (resolved !== undefined) {
      return isExportedSymbolTypeOnly(resolved, imported.importedName, pkgDir, visited, depth + 1);
    }
  }

  for (const match of text.matchAll(
    /\bexport\s*(type\s+)?\{([^}]+)\}(?:\s*from\s*["']([^"']+)["'])?/g,
  )) {
    const isExportType = match[1] !== undefined;
    const body = match[2];
    const fromSpec = match[3];
    if (body === undefined) continue;
    for (const part of body.split(",")) {
      const cleaned = part.trim();
      if (cleaned.length === 0) continue;
      const inlineType = cleaned.startsWith("type ");
      const inner = inlineType ? cleaned.slice("type ".length).trim() : cleaned;
      const aliasParts = inner.split(/\s+as\s+/);
      const localName = (aliasParts[0] ?? "").trim();
      const exportedName = (aliasParts[1] ?? aliasParts[0] ?? "").trim();
      if (exportedName !== symbolName) continue;
      if (isExportType || inlineType) return true;
      if (fromSpec !== undefined) {
        const resolved = resolveRelativeDts(filePath, fromSpec, pkgDir);
        if (resolved !== undefined) {
          return isExportedSymbolTypeOnly(resolved, localName, pkgDir, visited, depth + 1);
        }
      } else {
        if (typeOnlyNames.has(localName) && !valueNames.has(localName)) return true;
        const localImported = importedValues.get(localName);
        if (localImported !== undefined) {
          const resolved = resolveRelativeDts(filePath, localImported.specifier, pkgDir);
          if (resolved !== undefined) {
            return isExportedSymbolTypeOnly(
              resolved,
              localImported.importedName,
              pkgDir,
              visited,
              depth + 1,
            );
          }
        }
      }
    }
  }

  for (const match of text.matchAll(/\bexport\s+\*\s+from\s+["']([^"']+)["']/g)) {
    const specifier = match[1];
    if (specifier === undefined) continue;
    const resolved = resolveRelativeDts(filePath, specifier, pkgDir);
    if (resolved !== undefined && isExportedSymbolTypeOnly(resolved, symbolName, pkgDir, visited, depth + 1)) {
      return true;
    }
  }

  return false;
}

function stripBraceBlocksForTopLevel(source: string): string {
  let out = "";
  let depth = 0;
  let quote: '"' | "'" | "`" | null = null;
  for (let i = 0; i < source.length; i += 1) {
    const ch = source[i] ?? "";
    if (quote !== null) {
      if (depth === 0) out += ch;
      if (ch === "\\" && i + 1 < source.length) {
        i += 1;
        if (depth === 0) out += source[i] ?? "";
      } else if (ch === quote) {
        quote = null;
      }
      continue;
    }
    if (ch === '"' || ch === "'" || ch === "`") {
      quote = ch;
      if (depth === 0) out += ch;
      continue;
    }
    if (ch === "{") {
      depth += 1;
      if (depth === 1) out += "{";
      continue;
    }
    if (ch === "}") {
      depth = Math.max(0, depth - 1);
      if (depth === 0) out += "}";
      continue;
    }
    if (depth === 0) {
      out += ch;
    } else if (ch === "\n") {
      out += "\n";
    }
  }
  return out;
}

function extractTopLevelExportClauses(source: string): { readonly body: string; readonly fromSpecifier?: string }[] {
  const clauses: { readonly body: string; readonly fromSpecifier?: string }[] = [];
  let i = 0;
  let depth = 0;
  let quote: '"' | "'" | "`" | null = null;

  while (i < source.length) {
    const ch = source[i] ?? "";
    if (quote !== null) {
      if (ch === "\\" && i + 1 < source.length) {
        i += 2;
        continue;
      }
      if (ch === quote) quote = null;
      i += 1;
      continue;
    }
    if (ch === '"' || ch === "'" || ch === "`") {
      quote = ch;
      i += 1;
      continue;
    }

    if (depth === 0 && source.startsWith("export", i)) {
      const prev = i > 0 ? (source[i - 1] ?? "") : "";
      const next = source[i + 6] ?? "";
      if (!/[\w$]/.test(prev) && (next === "{" || /\s/.test(next))) {
        const tail = source.slice(i);
        const match = /^export\s*\{([^}]+)\}(?:\s*from\s*["']([^"']+)["'])?/.exec(tail);
        if (match?.[1] !== undefined) {
          clauses.push({
            body: match[1],
            ...(match[2] !== undefined ? { fromSpecifier: match[2] } : {}),
          });
          i += match[0].length;
          continue;
        }
      }
    }

    if (ch === "{") depth += 1;
    else if (ch === "}") depth = Math.max(0, depth - 1);
    i += 1;
  }

  return clauses;
}

function scanDtsFile(
  filePath: string,
  pkgDir: string,
  depth: number,
  visited: Set<string>,
  symbols: Set<string>,
  state: { truncated: boolean },
): void {
  if (depth > 2) {
    state.truncated = true;
    return;
  }
  if (visited.has(filePath)) return;
  visited.add(filePath);

  const text = stripTsComments(readFileSync(filePath, "utf8"));
  const topLevel = stripBraceBlocksForTopLevel(text);
  const { valueNames, typeOnlyNames, importedValues } = classifyDtsDeclarations(text);

  // Direct top-level value exports regardless of line formatting (excludes namespace/module members)
  for (const match of topLevel.matchAll(
    /(?:^|[;\n}])\s*export\s+(?:declare\s+)?(?:const|function|class|var|let)\s+([A-Z][A-Za-z0-9]*)\b/g,
  )) {
    const name = match[1];
    if (name !== undefined && isPascalCaseComponentSymbol(name)) {
      symbols.add(name);
    }
  }

  // Named top-level value re-exports only (excludes `declare module` / nested namespace blocks)
  for (const { body, fromSpecifier } of extractTopLevelExportClauses(text)) {
    const resolvedTarget =
      fromSpecifier !== undefined ? resolveRelativeDts(filePath, fromSpecifier, pkgDir) : undefined;

    for (const part of body.split(",")) {
      const cleaned = part.trim();
      if (cleaned.length === 0 || cleaned.startsWith("type ")) continue;
      const aliasParts = cleaned.split(/\s+as\s+/);
      const localName = (aliasParts[0] ?? "").trim();
      const exported = (aliasParts[1] ?? aliasParts[0] ?? "").trim();
      if (!isPascalCaseComponentSymbol(exported)) continue;

      if (fromSpecifier === undefined) {
        if (typeOnlyNames.has(localName) && !valueNames.has(localName)) continue;
        const imported = importedValues.get(localName);
        if (imported !== undefined) {
          const importedFile = resolveRelativeDts(filePath, imported.specifier, pkgDir);
          if (
            importedFile !== undefined &&
            isExportedSymbolTypeOnly(importedFile, imported.importedName, pkgDir)
          ) {
            continue;
          }
        }
      } else if (
        resolvedTarget !== undefined &&
        isExportedSymbolTypeOnly(resolvedTarget, localName, pkgDir)
      ) {
        continue;
      }

      symbols.add(exported);
    }
  }

  // Barrel re-exports: export * from "./components"
  for (const match of topLevel.matchAll(/(?:^|[;\n}])\s*export\s+\*\s+from\s+["']([^"']+)["']/g)) {
    const specifier = match[1];
    if (specifier === undefined) continue;
    const resolved = resolveRelativeDts(filePath, specifier, pkgDir);
    if (resolved !== undefined) {
      scanDtsFile(resolved, pkgDir, depth + 1, visited, symbols, state);
    } else {
      state.truncated = true;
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

export function loadConnectedLibraryDesignSystem(options: LibraryAdapterOptions): DesignSystemIR {
  let pkgDir: string;
  let libraryPackage: string | undefined;
  let libraryRepoPath: string | undefined;

  if (options.packageName !== undefined) {
    if (
      options.packageName === "." ||
      options.packageName.includes("..") ||
      !NPM_PACKAGE_NAME_PATTERN.test(options.packageName)
    ) {
      throw new Error(`Invalid package name: ${options.packageName}`);
    }
    const candidate = path.join(options.root, "node_modules", ...options.packageName.split("/"));
    if (!existsSync(candidate)) {
      throw new Error(
        `Package "${options.packageName}" is not installed in node_modules. Install it first (for example: npm install ${options.packageName}) and re-run setup.`,
      );
    }
    pkgDir = realpathSync(candidate);
    libraryPackage = options.packageName;
  } else if (options.libraryPath !== undefined) {
    pkgDir = assertContainedPath(options.root, options.libraryPath, "--library-path");
    libraryRepoPath = options.libraryPath.replace(/^\.\//, "").replace(/\/$/, "");
  } else {
    throw new Error("Library source requires either --package <name> or --library-path <repo-relative-dir>");
  }

  const pkgJsonPath = resolveContainedPackageFile(pkgDir, "package.json");
  const pkg: PackageJsonShape =
    pkgJsonPath !== undefined
      ? parsePackageJson(JSON.parse(readFileSync(pkgJsonPath, "utf8")), pkgJsonPath)
      : {};

  const framework = detectFramework(pkg);
  const discoveredStylesheet = discoverStylesheetEntry(pkgDir, pkg, libraryPackage !== undefined);

  let tokens: Record<string, string> = {};
  let modes: Record<string, Record<string, string>> | undefined;
  let typeFamilies: string[] = [];

  // Resolve package stylesheet independently of explicit --tokens override so component styles are never dropped
  const stylesheetRef: string | undefined =
    discoveredStylesheet !== undefined
      ? libraryPackage !== undefined
        ? discoveredStylesheet.publicSubpath !== undefined
          ? `${libraryPackage}/${discoveredStylesheet.publicSubpath}`
          : undefined
        : `${libraryRepoPath}/${discoveredStylesheet.pkgRelPath}`
      : undefined;

  if (!options.componentsOnly) {
    let tokenFilePath: string | undefined;
    if (options.tokensPath !== undefined) {
      tokenFilePath = assertContainedPath(options.root, options.tokensPath, "--tokens");
    } else if (discoveredStylesheet !== undefined) {
      tokenFilePath = discoveredStylesheet.filePath;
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
        typeFamilies = extractFontFamiliesFromTokenMap(tokens);
      }

      const hasModes = Object.values(modes ?? {}).some((m) => Object.keys(m).length > 0);
      if (options.tokensPath !== undefined && Object.keys(tokens).length === 0 && !hasModes) {
        throw new Error(
          `Explicit --tokens file "${options.tokensPath}" yielded no :root or mode tokens.`,
        );
      }
    }
  }

  const discovery = discoverTypeEntries(pkgDir, pkg, libraryPackage !== undefined);
  const discoveredImports = new Map<string, string>();
  const scanState = { truncated: false };

  for (const entry of discovery.entries) {
    const entrySymbols = new Set<string>();
    scanDtsFile(entry.filePath, pkgDir, 0, new Set(), entrySymbols, scanState);

    // Require a resolvable runtime target for every entry (both npm packages and local libraries)
    if (entry.runtimePkgRelPath === undefined) {
      if (entrySymbols.size > 0) {
        if (libraryRepoPath !== undefined) {
          throw new Error(
            `Local library "${libraryRepoPath}" has declaration files but no resolvable runtime entry file (.js/.mjs/.cjs/.ts/.tsx/.jsx) for exported components.`,
          );
        }
        scanState.truncated = true;
      }
      continue;
    }

    const entryImportPath =
      libraryPackage !== undefined
        ? entry.subpath !== undefined
          ? `${libraryPackage}/${entry.subpath}`
          : libraryPackage
        : `./${libraryRepoPath}/${entry.runtimePkgRelPath}`;

    for (const symbol of entrySymbols) {
      if (!discoveredImports.has(symbol)) {
        discoveredImports.set(symbol, entryImportPath);
      }
    }
  }

  const componentImports = new Map<string, string>();
  if (options.components !== undefined && options.components.length > 0) {
    const rootFallbackImport =
      discovery.rootRuntimePkgRelPath === undefined
        ? undefined
        : libraryPackage !== undefined
          ? libraryPackage
          : `./${libraryRepoPath}/${discovery.rootRuntimePkgRelPath}`;

    for (const symbol of options.components) {
      const trimmed = symbol.trim();
      if (trimmed.length === 0) continue;
      const discovered = discoveredImports.get(trimmed);
      if (discovered !== undefined) {
        componentImports.set(trimmed, discovered);
      } else if (discovery.hasRootExport && rootFallbackImport !== undefined) {
        componentImports.set(trimmed, rootFallbackImport);
      } else if (!discovery.hasRootExport) {
        throw new Error(
          `Component "${trimmed}" was not found in any public export subpath of "${libraryPackage ?? libraryRepoPath}", and the package does not export a root entry ".".`,
        );
      } else {
        throw new Error(
          `Library "${libraryPackage ?? libraryRepoPath}" has no resolvable runtime entry file for component "${trimmed}".`,
        );
      }
    }
  } else {
    for (const [symbol, resolvedImport] of discoveredImports) {
      componentImports.set(symbol, resolvedImport);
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

  const ref = libraryPackage ?? libraryRepoPath ?? "";
  const hasTokenData =
    Object.keys(tokens).length > 0 ||
    Object.values(modes ?? {}).some((modeMap) => Object.keys(modeMap).length > 0);
  const tokensSource =
    !options.componentsOnly && hasTokenData
      ? options.tokensPath !== undefined
        ? { kind: "local" as const, ref: options.tokensPath.replace(/^\.\//, "") }
        : { kind: "library" as const, ref }
      : undefined;

  const isExplicitList = options.components !== undefined && options.components.length > 0;

  return parseDesignSystemIR({
    schemaVersion: "1",
    mode: "connected",
    source: {
      ...(tokensSource !== undefined ? { tokens: tokensSource } : {}),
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
    ...(!isExplicitList && (scanState.truncated || discovery.incomplete)
      ? { incompleteComponentDiscovery: true }
      : {}),
  });
}
