import { readFileSync } from "node:fs";
import path from "node:path";
import { z } from "zod";

import { type DesignSystemIR, isRecord, parseDesignSystemIR } from "../ir.ts";
import {
  extractFontFamiliesFromTokenMap,
  normalizeTokenEntries,
  normalizeTokenName,
  validateCssTokenReferences,
  validateModeName,
} from "../tokens.ts";

export type FigmaAdapterOptions = {
  readonly inputPath?: string;
  readonly fileKey?: string;
  readonly figmaMode?: string;
  readonly root?: string;
  readonly env?: NodeJS.ProcessEnv;
  readonly fetchImpl?: typeof fetch;
};

type RawTokenEntry = {
  readonly rawName: string;
  readonly value: string;
};

const MAX_DTCG_DEPTH = 32;
const MAX_DTCG_TOKENS = 5000;
const MAX_REMOTE_JSON_BYTES = 10 * 1024 * 1024;
const REMOTE_FETCH_TIMEOUT_MS = 15_000;

async function readBoundedJsonResponse(response: Response, label: string): Promise<unknown> {
  const contentLength = response.headers.get("content-length");
  if (contentLength !== null && Number(contentLength) > MAX_REMOTE_JSON_BYTES) {
    throw new Error(`${label} response exceeds maximum allowed size (${MAX_REMOTE_JSON_BYTES} bytes)`);
  }

  const reader = response.body?.getReader();
  if (reader === undefined) {
    const text = await response.text();
    if (Buffer.byteLength(text, "utf8") > MAX_REMOTE_JSON_BYTES) {
      throw new Error(`${label} response exceeds maximum allowed size (${MAX_REMOTE_JSON_BYTES} bytes)`);
    }
    return JSON.parse(text);
  }

  const chunks: Uint8Array[] = [];
  let total = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > MAX_REMOTE_JSON_BYTES) {
      await reader.cancel();
      throw new Error(`${label} response exceeds maximum allowed size (${MAX_REMOTE_JSON_BYTES} bytes)`);
    }
    chunks.push(value);
  }

  return JSON.parse(Buffer.concat(chunks).toString("utf8"));
}

const FONT_KEY_HINT = /font[-_ /]?family|font[-_/ ](?:display|body|sans|serif|mono)/i;

const GENERIC_FONT_NAMES = new Set([
  "sans-serif",
  "serif",
  "monospace",
  "system-ui",
  "ui-sans-serif",
  "ui-serif",
  "ui-monospace",
  "cursive",
  "fantasy",
]);

function extractFamiliesFromFontValue(value: string): string[] {
  return value
    .split(",")
    .map((part) => part.replace(/["']/g, "").trim())
    .filter((part) => part.length > 0 && !part.startsWith("var(") && !GENERIC_FONT_NAMES.has(part.toLowerCase()));
}

function rgbaToCss(color: { r: number; g: number; b: number; a?: number }): string {
  const toByte = (v: number) => Math.max(0, Math.min(255, Math.round(v * 255)));
  const r = toByte(color.r);
  const g = toByte(color.g);
  const b = toByte(color.b);
  const a = color.a ?? 1;

  if (a >= 0.999) {
    const hex = (n: number) => n.toString(16).padStart(2, "0");
    return `#${hex(r)}${hex(g)}${hex(b)}`;
  }

  return `rgba(${r}, ${g}, ${b}, ${Number(a.toFixed(3))})`;
}

function isFigmaFontFamilyVariable(
  variable: {
    readonly name: string;
    readonly resolvedType?: string | undefined;
    readonly scopes?: readonly string[] | undefined;
  },
): boolean {
  if (variable.resolvedType !== undefined && variable.resolvedType !== "STRING") {
    return false;
  }
  if (variable.scopes?.includes("FONT_FAMILY")) {
    return true;
  }
  return FONT_KEY_HINT.test(variable.name);
}

function formatDtcgShadow(
  value: unknown,
  tokenPath: string,
  exactPathMap: ReadonlyMap<string, string>,
): string {
  if (typeof value === "string") {
    const aliasMatch = /^\{([^}]+)\}$/.exec(value.trim());
    if (aliasMatch?.[1] !== undefined) {
      return resolveDtcgAlias(aliasMatch[1], tokenPath, exactPathMap);
    }
    throw new Error(`Unsupported DTCG shadow value at "${tokenPath}" (type: string)`);
  }
  if (!isRecord(value)) {
    throw new Error(`Unsupported DTCG shadow value at "${tokenPath}" (type: ${typeof value})`);
  }
  const rawOffsetX = value["offsetX"];
  const rawOffsetY = value["offsetY"];
  const rawBlur = value["blur"];
  const rawColor = value["color"];
  if (rawOffsetX === undefined || rawOffsetY === undefined || rawBlur === undefined || rawColor === undefined) {
    throw new Error(`Incomplete DTCG shadow object at "${tokenPath}"`);
  }
  const offsetX = formatDtcgValue(rawOffsetX, "dimension", `${tokenPath}.offsetX`, exactPathMap);
  const offsetY = formatDtcgValue(rawOffsetY, "dimension", `${tokenPath}.offsetY`, exactPathMap);
  const blur = formatDtcgValue(rawBlur, "dimension", `${tokenPath}.blur`, exactPathMap);
  const rawSpread = value["spread"];
  const spread =
    rawSpread !== undefined
      ? formatDtcgValue(rawSpread, "dimension", `${tokenPath}.spread`, exactPathMap)
      : undefined;
  const color = formatDtcgValue(rawColor, "color", `${tokenPath}.color`, exactPathMap);
  const parts = [
    ...(value["inset"] === true ? ["inset"] : []),
    offsetX,
    offsetY,
    blur,
    ...(spread !== undefined ? [spread] : []),
    color,
  ];
  return parts.join(" ");
}

function resolveDtcgAlias(
  rawAliasPath: string,
  referencingPath: string,
  exactPathMap: ReadonlyMap<string, string>,
): string {
  const trimmed = rawAliasPath.trim();
  const exactTarget = exactPathMap.get(trimmed);
  if (exactTarget === undefined) {
    throw new Error(`Unresolved DTCG alias "{${trimmed}}" referenced by "${referencingPath}"`);
  }
  return `var(${exactTarget})`;
}

function formatDtcgValue(
  value: unknown,
  tokenType: string | undefined,
  tokenPath: string,
  exactPathMap: ReadonlyMap<string, string>,
): string {
  if (typeof value === "string") {
    const aliasMatch = /^\{([^}]+)\}$/.exec(value.trim());
    if (aliasMatch?.[1] !== undefined) {
      return resolveDtcgAlias(aliasMatch[1], tokenPath, exactPathMap);
    }
    return value.trim();
  }

  if (typeof value === "number") {
    return tokenType === "dimension" ? `${value}px` : String(value);
  }

  if (Array.isArray(value)) {
    if (tokenType === "cubicBezier") {
      if (value.length !== 4 || !value.every((n) => typeof n === "number" && Number.isFinite(n))) {
        throw new Error(`Unsupported DTCG cubicBezier value at "${tokenPath}"`);
      }
      return `cubic-bezier(${value.join(", ")})`;
    }
    if (tokenType === "shadow") {
      if (value.length === 0) {
        throw new Error(`Unsupported empty DTCG shadow array at "${tokenPath}"`);
      }
      return value
        .map((item, idx) => formatDtcgShadow(item, `${tokenPath}[${idx}]`, exactPathMap))
        .join(", ");
    }
    if (tokenType === "fontFamily" || value.every((item) => typeof item === "string")) {
      if (!value.every((item) => typeof item === "string")) {
        throw new Error(`Unsupported DTCG fontFamily array at "${tokenPath}"`);
      }
      return value
        .map((item) => (item.includes(" ") ? `"${item}"` : item))
        .join(", ");
    }
    throw new Error(
      `Unsupported DTCG array value at "${tokenPath}" (type: ${tokenType ?? "array"})`,
    );
  }

  if (isRecord(value)) {
    if (
      tokenType === "shadow" ||
      ("offsetX" in value && "offsetY" in value && "blur" in value && "color" in value)
    ) {
      return formatDtcgShadow(value, tokenPath, exactPathMap);
    }
    const dimValue = value["value"];
    const dimUnit = value["unit"];
    if (typeof dimValue === "number" && typeof dimUnit === "string") {
      return `${dimValue}${dimUnit}`;
    }
    // W3C DTCG 2025.10 Color object: { colorSpace, components: [c1, c2, c3], alpha?, hex? }
    const components = value["components"];
    if (Array.isArray(components) && components.length >= 3) {
      const [c1, c2, c3] = components;
      const rawAlpha = value["alpha"];
      const alpha = typeof rawAlpha === "number" ? rawAlpha : 1;
      const rawColorSpace = value["colorSpace"];
      const colorSpace = typeof rawColorSpace === "string" ? rawColorSpace.toLowerCase() : "srgb";
      const isChannel = (v: unknown): v is number | "none" => typeof v === "number" || v === "none";

      if (isChannel(c1) && isChannel(c2) && isChannel(c3)) {
        const alphaSuffix = alpha < 0.999 ? ` / ${Number(alpha.toFixed(3))}` : "";
        const rawHex = value["hex"];
        if (colorSpace === "srgb") {
          if (typeof c1 === "number" && typeof c2 === "number" && typeof c3 === "number") {
            if (alpha < 0.999) {
              return rgbaToCss({ r: c1, g: c2, b: c3, a: alpha });
            }
            return typeof rawHex === "string" ? rawHex : rgbaToCss({ r: c1, g: c2, b: c3, a: alpha });
          }
          return `color(srgb ${c1} ${c2} ${c3}${alphaSuffix})`;
        }
        if (colorSpace === "oklch" || colorSpace === "oklab" || colorSpace === "lab" || colorSpace === "lch") {
          return `${colorSpace}(${c1} ${c2} ${c3}${alphaSuffix})`;
        }
        if (colorSpace === "display-p3" || colorSpace === "a98-rgb" || colorSpace === "prophoto-rgb" || colorSpace === "rec2020" || colorSpace === "srgb-linear") {
          return `color(${colorSpace} ${c1} ${c2} ${c3}${alphaSuffix})`;
        }
        if (colorSpace === "hsl") {
          const s = typeof c2 === "number" ? `${c2}%` : c2;
          const l = typeof c3 === "number" ? `${c3}%` : c3;
          return `hsl(${c1} ${s} ${l}${alphaSuffix})`;
        }
        if (alpha >= 0.999 && typeof rawHex === "string") {
          return rawHex;
        }
        throw new Error(`Unsupported DTCG colorSpace "${colorSpace}" at "${tokenPath}"`);
      }
    }
    if (typeof value["hex"] === "string") {
      return value["hex"];
    }
  }

  throw new Error(
    `Unsupported DTCG token $value at "${tokenPath}" (type: ${tokenType ?? typeof value})`,
  );
}

type RawDtcgNode = {
  readonly rawName: string;
  readonly exactPath: string;
  readonly isGroupRoot: boolean;
  readonly tokenType: string | undefined;
  readonly rawValue: unknown;
};

function collectDtcgRawNodes(
  node: Record<string, unknown>,
  prefix: readonly string[],
  inheritedType: string | undefined,
  nodes: RawDtcgNode[],
  isGroupRoot = false,
  depth = 0,
): void {
  if (depth > MAX_DTCG_DEPTH) {
    throw new Error(`DTCG token tree exceeds maximum nesting depth (${MAX_DTCG_DEPTH})`);
  }
  const groupType = typeof node["$type"] === "string" ? node["$type"] : inheritedType;

  if ("$value" in node) {
    if (nodes.length >= MAX_DTCG_TOKENS) {
      throw new Error(`DTCG token count exceeds maximum supported limit (${MAX_DTCG_TOKENS})`);
    }
    const rawName = prefix.join(".");
    const exactPath = isGroupRoot ? `${rawName}.$root` : rawName;
    nodes.push({
      rawName,
      exactPath,
      isGroupRoot,
      tokenType: groupType,
      rawValue: node["$value"],
    });
    return;
  }

  for (const [key, child] of Object.entries(node)) {
    if (key === "$root" && isRecord(child)) {
      collectDtcgRawNodes(
        child,
        prefix,
        groupType,
        nodes,
        true,
        depth + 1,
      );
      continue;
    }
    if (key.startsWith("$")) continue;
    if (isRecord(child)) {
      collectDtcgRawNodes(
        child,
        [...prefix, key],
        groupType,
        nodes,
        false,
        depth + 1,
      );
    }
  }
}

function collectDtcgTokens(
  rootNode: Record<string, unknown>,
  entries: RawTokenEntry[],
  fontFamilies: Set<string>,
): void {
  const rawNodes: RawDtcgNode[] = [];
  collectDtcgRawNodes(rootNode, [], undefined, rawNodes);

  // Build exact, case-sensitive DTCG path -> normalized CSS custom property map before resolving aliases
  const exactPathMap = new Map<string, string>();
  for (const item of rawNodes) {
    const cssName = normalizeTokenName(item.rawName);
    exactPathMap.set(item.exactPath, cssName);
    if (item.isGroupRoot) {
      // W3C DTCG allows referencing a group's $root via either {group.$root} or {group}
      exactPathMap.set(item.rawName, cssName);
    }
  }

  for (const item of rawNodes) {
    const formatted = formatDtcgValue(item.rawValue, item.tokenType, item.exactPath, exactPathMap);
    entries.push({ rawName: item.rawName, value: formatted });

    if (
      item.tokenType === "fontFamily" ||
      (item.tokenType === undefined && FONT_KEY_HINT.test(item.rawName))
    ) {
      for (const family of extractFamiliesFromFontValue(formatted)) {
        fontFamilies.add(family);
      }
    }
  }
}

const figmaVariableSchema = z.object({
  id: z.string().optional(),
  name: z.string().min(1),
  resolvedType: z.string().optional(),
  scopes: z.array(z.string()).optional(),
  variableCollectionId: z.string().min(1),
  valuesByMode: z.record(z.string(), z.unknown()),
});

const figmaCollectionSchema = z.object({
  id: z.string().optional(),
  name: z.string().min(1),
  defaultModeId: z.string().min(1),
  modes: z.array(
    z.object({
      modeId: z.string().min(1),
      name: z.string().min(1),
    }),
  ),
});

const figmaVariablesPayloadSchema = z.object({
  meta: z.object({
    variables: z.record(z.string(), figmaVariableSchema),
    variableCollections: z.record(z.string(), figmaCollectionSchema),
  }),
});

function containsDtcgValue(value: unknown, depth = 0): boolean {
  if (depth > MAX_DTCG_DEPTH || !isRecord(value)) return false;
  if ("$value" in value) return true;
  for (const child of Object.values(value)) {
    if (containsDtcgValue(child, depth + 1)) return true;
  }
  return false;
}

function hasFigmaVariablesEnvelope(payload: unknown): boolean {
  if (!isRecord(payload)) return false;
  const meta = payload["meta"];
  return isRecord(meta) && ("variables" in meta || "variableCollections" in meta);
}

const DIMENSION_FLOAT_SCOPES = new Set([
  "WIDTH_HEIGHT",
  "GAP",
  "CORNER_RADIUS",
  "STROKE_FLOAT",
  "FONT_SIZE",
  "LETTER_SPACING",
  "PARAGRAPH_SPACING",
  "PARAGRAPH_INDENT",
]);
const UNITLESS_FLOAT_SCOPES = new Set(["OPACITY", "FONT_WEIGHT"]);
const UNITLESS_FLOAT_NAME_HINT =
  /(?:^|[-_/ ])(?:opacity|weight|z[-_ ]?index|line[-_ ]?height|scale|ratio|order)(?:$|[-_/ ])/i;

function isUnitlessFloatVariable(variableName: string, scopes?: readonly string[]): boolean {
  const hasDimensionScope =
    scopes !== undefined && scopes.some((s) => DIMENSION_FLOAT_SCOPES.has(s));
  return (
    !hasDimensionScope &&
    ((scopes !== undefined && scopes.some((s) => UNITLESS_FLOAT_SCOPES.has(s))) ||
      UNITLESS_FLOAT_NAME_HINT.test(variableName))
  );
}

function formatFigmaVariableValue(
  rawValue: unknown,
  resolvedType: string | undefined,
  idToTokenName: ReadonlyMap<string, string>,
  variableName: string,
  scopes?: readonly string[],
  resolveNumericAlias?: (aliasId: string) => number | undefined,
): string {
  if (isRecord(rawValue)) {
    if (rawValue["type"] === "VARIABLE_ALIAS" && typeof rawValue["id"] === "string") {
      const target = idToTokenName.get(rawValue["id"]);
      if (target === undefined) {
        throw new Error(`Unresolved Figma variable alias target id "${rawValue["id"]}"`);
      }
      // When a unitless-scoped variable (e.g. FONT_WEIGHT / OPACITY) aliases an unrestricted numeric
      // variable that would emit as px, emit the unitless numeric value directly.
      if (resolvedType === "FLOAT" && isUnitlessFloatVariable(variableName, scopes) && resolveNumericAlias !== undefined) {
        const numeric = resolveNumericAlias(rawValue["id"]);
        if (numeric !== undefined) {
          return String(numeric);
        }
      }
      return `var(${target})`;
    }
    const r = rawValue["r"];
    const g = rawValue["g"];
    const b = rawValue["b"];
    const a = rawValue["a"];
    if (typeof r === "number" && typeof g === "number" && typeof b === "number") {
      if (a !== undefined && (typeof a !== "number" || !Number.isFinite(a))) {
        throw new Error(`Invalid Figma color alpha for "${variableName}"`);
      }
      return rgbaToCss(typeof a === "number" ? { r, g, b, a } : { r, g, b });
    }
  }

  if (typeof rawValue === "number") {
    if (resolvedType === "FLOAT") {
      const hasDimensionScope =
        scopes !== undefined && scopes.some((s) => DIMENSION_FLOAT_SCOPES.has(s));
      const isUnitless =
        !hasDimensionScope &&
        ((scopes !== undefined && scopes.some((s) => UNITLESS_FLOAT_SCOPES.has(s))) ||
          UNITLESS_FLOAT_NAME_HINT.test(variableName));
      return isUnitless ? String(rawValue) : `${rawValue}px`;
    }
    return String(rawValue);
  }

  if (typeof rawValue === "string") {
    return rawValue.trim();
  }

  if (typeof rawValue === "boolean") {
    return rawValue ? "1" : "0";
  }

  throw new Error(
    `Unsupported Figma variable value for "${variableName}" (type: ${resolvedType ?? typeof rawValue})`,
  );
}

function validateNormalizedAliasGraph(
  tokens: Readonly<Record<string, string>>,
  label: string,
  allowExternalBase?: Readonly<Record<string, string>>,
): void {
  const scopeMap = new Map<string, string>();
  for (const [k, v] of Object.entries(allowExternalBase ?? {})) {
    scopeMap.set(k, v);
  }
  for (const [k, v] of Object.entries(tokens)) {
    scopeMap.set(k, v);
  }
  validateCssTokenReferences(scopeMap, label);
}

function normalizeModeSlug(name: string): string {
  const slug = name
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  if (!validateModeName(slug)) {
    throw new Error(`Figma mode "${name}" cannot be normalized to a valid mode slug`);
  }
  return slug;
}

export function parseFigmaPayloadToIR(
  payload: unknown,
  options: { readonly ref?: string; readonly figmaMode?: string } = {},
): DesignSystemIR {
  // 1. Canonical DesignSystemIR emitted by an agent from Figma MCP
  if (
    isRecord(payload) &&
    payload["schemaVersion"] === "1" &&
    "tokens" in payload &&
    "components" in payload
  ) {
    if (options.figmaMode !== undefined) {
      throw new Error(
        `--figma-mode "${options.figmaMode}" is only supported for Figma Variables REST API JSON; canonical DesignSystemIR payloads already declare their root tokens and modes.`,
      );
    }
    const parsed = parseDesignSystemIR(payload);
    const hasTokens =
      Object.keys(parsed.tokens).length > 0 ||
      Object.values(parsed.modes ?? {}).some((m) => Object.keys(m).length > 0);
    const hasComponents = parsed.components.length > 0;
    if (!hasTokens && !hasComponents) {
      throw new Error(
        "Canonical DesignSystemIR payload contains no tokens, populated modes, or components.",
      );
    }
    const nextSource = {
      ...parsed.source,
      ...(hasTokens && parsed.source.tokens === undefined
        ? {
            tokens: {
              kind: "figma" as const,
              ...(options.ref !== undefined ? { ref: options.ref } : {}),
            },
          }
        : {}),
      ...(hasComponents && parsed.source.components === undefined
        ? {
            components: {
              kind: "figma" as const,
              ...(options.ref !== undefined ? { ref: options.ref } : {}),
            },
          }
        : {}),
    };
    return parseDesignSystemIR({
      ...parsed,
      source: nextSource,
    });
  }

  // 2. Figma Variables REST API JSON
  if (hasFigmaVariablesEnvelope(payload)) {
    const parsedFigma = figmaVariablesPayloadSchema.safeParse(payload);
    const hasDtcg = containsDtcgValue(payload);
    if (parsedFigma.success && hasDtcg) {
      throw new Error(
        "Ambiguous Figma payload: contains both a Figma Variables REST envelope and W3C DTCG $value tokens",
      );
    }
    if (!parsedFigma.success && !hasDtcg) {
      const detail = parsedFigma.error.issues
        .map((issue) => `${issue.path.join(".") || "payload"}: ${issue.message}`)
        .join("; ");
      throw new Error(`Invalid Figma Variables JSON: ${detail}`);
    }
    if (parsedFigma.success) {
    const { variables, variableCollections } = parsedFigma.data.meta;
    const collectionById = new Map(Object.entries(variableCollections));
    const idToTokenName = new Map<string, string>();
    const seenNormalizedByCollection = new Map<string, { readonly name: string; readonly collectionId: string }>();

    const variableById = new Map<string, (typeof variables)[string]>();
    for (const [id, variable] of Object.entries(variables)) {
      const effectiveId = variable.id ?? id;
      if (variableById.has(effectiveId)) {
        throw new Error(`Duplicate Figma variable id "${effectiveId}"`);
      }
      variableById.set(effectiveId, variable);
      const normalized = normalizeTokenName(variable.name);
      const existing = seenNormalizedByCollection.get(normalized);
      if (existing !== undefined) {
        throw new Error(
          `Duplicate Figma variable "${variable.name}" collides with "${existing.name}" (both normalize to ${normalized})`,
        );
      }
      seenNormalizedByCollection.set(normalized, {
        name: variable.name,
        collectionId: variable.variableCollectionId,
      });
      idToTokenName.set(effectiveId, normalized);
    }

    const defaultEntries: RawTokenEntry[] = [];
    const secondaryModeEntries = new Map<string, RawTokenEntry[]>();
    const fontFamilies = new Set<string>();
    const fontTokenNames = new Set<string>();
    const requestedMode = options.figmaMode?.trim().toLowerCase();
    const availableModes = new Set<string>();
    let matchedRequestedMode = false;

    for (const collection of collectionById.values()) {
      const seenModeIds = new Set<string>();
      const seenModeSlugs = new Map<string, string>();
      for (const mode of collection.modes) {
        if (seenModeIds.has(mode.modeId)) {
          throw new Error(
            `Duplicate Figma modeId "${mode.modeId}" in collection "${collection.name}"`,
          );
        }
        seenModeIds.add(mode.modeId);
        availableModes.add(mode.name);
        if (requestedMode !== undefined && mode.name.toLowerCase() === requestedMode) {
          matchedRequestedMode = true;
        }
        const slug = normalizeModeSlug(mode.name);
        const existingModeName = seenModeSlugs.get(slug);
        if (existingModeName !== undefined) {
          throw new Error(
            `Duplicate Figma mode slug "${slug}" in collection "${collection.name}" ("${existingModeName}" and "${mode.name}")`,
          );
        }
        seenModeSlugs.set(slug, mode.name);
      }
      if (!seenModeIds.has(collection.defaultModeId)) {
        throw new Error(
          `Figma collection "${collection.name}" defaultModeId "${collection.defaultModeId}" is not declared in its modes`,
        );
      }
    }

    if (requestedMode !== undefined && !matchedRequestedMode) {
      throw new Error(
        `Requested --figma-mode "${options.figmaMode}" was not found in Figma collections. Available modes: ${[...availableModes].join(", ") || "none"}`,
      );
    }

    const readModeValue = (valuesByMode: Record<string, unknown>, modeId: string): unknown =>
      Object.hasOwn(valuesByMode, modeId) ? valuesByMode[modeId] : undefined;

    const resolveStringAliasForMode = (
      rawVal: unknown,
      preferredModeId: string,
      preferredModeName: string,
      visited = new Set<string>(),
    ): string | undefined => {
      if (typeof rawVal === "string") return rawVal.trim();
      if (isRecord(rawVal)) {
        if (rawVal["type"] === "VARIABLE_ALIAS" && typeof rawVal["id"] === "string" && !visited.has(rawVal["id"])) {
          const aliasId = rawVal["id"];
          visited.add(aliasId);
          const targetVar = variableById.get(aliasId);
          if (targetVar === undefined) return undefined;
          const targetCol = collectionById.get(targetVar.variableCollectionId);
          const namedModeId = targetCol?.modes.find(
            (m) => m.name.toLowerCase() === preferredModeName.toLowerCase(),
          )?.modeId;
          const targetVal =
            readModeValue(targetVar.valuesByMode, preferredModeId) ??
            (namedModeId !== undefined ? readModeValue(targetVar.valuesByMode, namedModeId) : undefined) ??
            (targetCol !== undefined ? readModeValue(targetVar.valuesByMode, targetCol.defaultModeId) : undefined) ??
            Object.values(targetVar.valuesByMode)[0];
          return resolveStringAliasForMode(targetVal, preferredModeId, preferredModeName, visited);
        }
      }
      return undefined;
    };

    const resolveNumericAliasForMode = (
      aliasId: string,
      preferredModeId: string,
      preferredModeName: string,
      visited = new Set<string>(),
    ): number | undefined => {
      if (visited.has(aliasId)) return undefined;
      visited.add(aliasId);
      const targetVar = variableById.get(aliasId);
      if (targetVar === undefined || targetVar.resolvedType !== "FLOAT") return undefined;
      // Only inline when the target itself would emit px (not already unitless)
      if (isUnitlessFloatVariable(targetVar.name, targetVar.scopes)) return undefined;
      const targetCol = variableCollections[targetVar.variableCollectionId];
      const namedModeId = targetCol?.modes.find(
        (m) => m.name.toLowerCase() === preferredModeName.toLowerCase(),
      )?.modeId;
      const targetVal =
        readModeValue(targetVar.valuesByMode, preferredModeId) ??
        (namedModeId !== undefined ? readModeValue(targetVar.valuesByMode, namedModeId) : undefined) ??
        (targetCol !== undefined ? readModeValue(targetVar.valuesByMode, targetCol.defaultModeId) : undefined) ??
        Object.values(targetVar.valuesByMode)[0];
      if (typeof targetVal === "number") return targetVal;
      if (isRecord(targetVal) && targetVal["type"] === "VARIABLE_ALIAS" && typeof targetVal["id"] === "string") {
        return resolveNumericAliasForMode(targetVal["id"], preferredModeId, preferredModeName, visited);
      }
      return undefined;
    };

    for (const variable of Object.values(variables)) {
      const collection = collectionById.get(variable.variableCollectionId);
      if (collection === undefined) {
        throw new Error(
          `Figma variable "${variable.name}" references missing collection "${variable.variableCollectionId}"`,
        );
      }

      const declaredModeIds = new Set(collection.modes.map((m) => m.modeId));
      const modeKeys = Object.keys(variable.valuesByMode);
      if (modeKeys.length === 0) {
        throw new Error(
          `Figma variable "${variable.name}" has an empty valuesByMode map`,
        );
      }
      for (const modeId of modeKeys) {
        if (!declaredModeIds.has(modeId)) {
          throw new Error(
            `Figma variable "${variable.name}" has value for undeclared mode "${modeId}" in collection "${collection.name}"`,
          );
        }
      }

      const selectedDefaultMode =
        requestedMode !== undefined
          ? (collection.modes.find((m) => m.name.toLowerCase() === requestedMode) ??
            collection.modes.find((m) => m.modeId === collection.defaultModeId) ??
            collection.modes[0])
          : (collection.modes.find((m) => m.modeId === collection.defaultModeId) ??
            collection.modes[0]);

      if (selectedDefaultMode === undefined) {
        throw new Error(`Figma collection "${collection.name}" defines no modes`);
      }

      const defaultRaw = readModeValue(variable.valuesByMode, selectedDefaultMode.modeId);
      if (defaultRaw !== undefined) {
        const formatted = formatFigmaVariableValue(
          defaultRaw,
          variable.resolvedType,
          idToTokenName,
          variable.name,
          variable.scopes,
          (id) => resolveNumericAliasForMode(id, selectedDefaultMode.modeId, selectedDefaultMode.name),
        );
        defaultEntries.push({ rawName: variable.name, value: formatted });
        if (isFigmaFontFamilyVariable(variable)) {
          fontTokenNames.add(normalizeTokenName(variable.name));
          const resolvedFont =
            resolveStringAliasForMode(defaultRaw, selectedDefaultMode.modeId, selectedDefaultMode.name) ??
            formatted;
          for (const family of extractFamiliesFromFontValue(resolvedFont)) {
            fontFamilies.add(family);
          }
        }
      }

      for (const mode of collection.modes) {
        if (mode.modeId === selectedDefaultMode.modeId) continue;
        const modeVal = readModeValue(variable.valuesByMode, mode.modeId);
        if (modeVal === undefined) continue;
        const modeSlug = normalizeModeSlug(mode.name);
        const formatted = formatFigmaVariableValue(
          modeVal,
          variable.resolvedType,
          idToTokenName,
          variable.name,
          variable.scopes,
          (id) => resolveNumericAliasForMode(id, mode.modeId, mode.name),
        );
        if (isFigmaFontFamilyVariable(variable)) {
          fontTokenNames.add(normalizeTokenName(variable.name));
          const resolvedFont =
            resolveStringAliasForMode(modeVal, mode.modeId, mode.name) ?? formatted;
          for (const family of extractFamiliesFromFontValue(resolvedFont)) {
            fontFamilies.add(family);
          }
        }
        const bucket = secondaryModeEntries.get(modeSlug) ?? [];
        bucket.push({ rawName: variable.name, value: formatted });
        secondaryModeEntries.set(modeSlug, bucket);
      }
    }

    const normalizedDefault = normalizeTokenEntries(defaultEntries);
    if (normalizedDefault.errors.length > 0) {
      throw new Error(`Figma token normalization failed: ${normalizedDefault.errors.join("; ")}`);
    }
    validateNormalizedAliasGraph(normalizedDefault.tokens, "Figma default mode");

    const modes: Record<string, Record<string, string>> = {};
    for (const [modeSlug, entries] of secondaryModeEntries) {
      const normalizedMode = normalizeTokenEntries(entries);
      if (normalizedMode.errors.length > 0) {
        throw new Error(
          `Figma mode "${modeSlug}" token normalization failed: ${normalizedMode.errors.join("; ")}`,
        );
      }
      if (Object.keys(normalizedMode.tokens).length > 0) {
        validateNormalizedAliasGraph(
          normalizedMode.tokens,
          `Figma mode "${modeSlug}"`,
          normalizedDefault.tokens,
        );
        modes[modeSlug] = normalizedMode.tokens;
      }
    }

    if (Object.keys(normalizedDefault.tokens).length === 0 && Object.keys(modes).length === 0) {
      throw new Error("No Figma variables could be extracted from the provided payload");
    }

    // Resolve any remaining font-family aliases against the final emitted root and per-mode maps
    // (including FONT_FAMILY-scoped variables with unconventional names)
    const addThemeFontFamilies = (themeTokens: Readonly<Record<string, string>>) => {
      for (const family of extractFontFamiliesFromTokenMap(themeTokens)) {
        fontFamilies.add(family);
      }
      if (fontTokenNames.size > 0) {
        const scopedMap: Record<string, string> = { ...themeTokens };
        for (const tokenName of fontTokenNames) {
          const val = themeTokens[tokenName];
          if (val !== undefined) {
            scopedMap[`--font-family-${tokenName.slice(2)}`] = val;
          }
        }
        for (const family of extractFontFamiliesFromTokenMap(scopedMap)) {
          fontFamilies.add(family);
        }
      }
    };

    addThemeFontFamilies(normalizedDefault.tokens);
    for (const modeMap of Object.values(modes)) {
      addThemeFontFamilies({ ...normalizedDefault.tokens, ...modeMap });
    }

    return parseDesignSystemIR({
      schemaVersion: "1",
      mode: "imported",
      source: {
        tokens: {
          kind: "figma",
          ...(options.ref !== undefined ? { ref: options.ref } : {}),
          ...(options.figmaMode !== undefined ? { figmaMode: options.figmaMode } : {}),
        },
      },
      tokens: normalizedDefault.tokens,
      ...(Object.keys(modes).length > 0 ? { modes } : {}),
      typeFamilies: [...fontFamilies].sort(),
      components: [],
    });
    }
  }

  // 3. W3C DTCG JSON
  if (isRecord(payload)) {
    if (options.figmaMode !== undefined) {
      throw new Error(
        `--figma-mode "${options.figmaMode}" is only supported for Figma Variables REST API JSON; W3C DTCG JSON files do not contain Figma collection modes.`,
      );
    }
    const entries: RawTokenEntry[] = [];
    const fontFamilies = new Set<string>();
    collectDtcgTokens(payload, entries, fontFamilies);

    if (entries.length === 0) {
      throw new Error("No W3C DTCG tokens ($value) or Figma variables found in input JSON");
    }

    const normalized = normalizeTokenEntries(entries);
    if (normalized.errors.length > 0) {
      throw new Error(`DTCG token normalization failed: ${normalized.errors.join("; ")}`);
    }
    validateNormalizedAliasGraph(normalized.tokens, "DTCG");

    for (const family of extractFontFamiliesFromTokenMap(normalized.tokens)) {
      fontFamilies.add(family);
    }

    return parseDesignSystemIR({
      schemaVersion: "1",
      mode: "imported",
      source: {
        tokens: {
          kind: "figma",
          ...(options.ref !== undefined ? { ref: options.ref } : {}),
        },
      },
      tokens: normalized.tokens,
      typeFamilies: [...fontFamilies].sort(),
      components: [],
    });
  }

  throw new Error("Unrecognized Figma JSON input; expected W3C DTCG JSON, Figma Variables JSON, or DesignSystemIR JSON");
}

function safeRefForInputFile(inputPath: string, root?: string): string {
  if (root !== undefined) {
    const rel = path.relative(path.resolve(root), path.resolve(inputPath));
    if (rel !== "" && !rel.startsWith("..") && !path.isAbsolute(rel)) {
      return rel.split(path.sep).join("/");
    }
  }
  return path.basename(inputPath);
}

export async function loadFigmaDesignSystem(options: FigmaAdapterOptions): Promise<DesignSystemIR> {
  if (options.inputPath !== undefined) {
    const raw = readFileSync(options.inputPath, "utf8");
    const parsed: unknown = JSON.parse(raw);
    return parseFigmaPayloadToIR(parsed, {
      ref: safeRefForInputFile(options.inputPath, options.root),
      ...(options.figmaMode !== undefined ? { figmaMode: options.figmaMode } : {}),
    });
  }

  if (options.fileKey !== undefined) {
    if (!/^[A-Za-z0-9_-]+$/.test(options.fileKey)) {
      throw new Error(
        `Invalid --file-key "${options.fileKey}". Expected an alphanumeric Figma file key (letters, digits, hyphens, underscores).`,
      );
    }
    const env = options.env ?? process.env;
    const token = env["FIGMA_TOKEN"]?.trim();
    if (!token) {
      throw new Error(
        "FIGMA_TOKEN environment variable is required for live Figma REST API fetches. Alternatively, extract variables via Figma MCP or export W3C DTCG / Figma Variables JSON and pass --input <file.json>.",
      );
    }

    const fetchFn = options.fetchImpl ?? fetch;
    const url = `https://api.figma.com/v1/files/${encodeURIComponent(options.fileKey)}/variables/local`;
    const response = await fetchFn(url, {
      redirect: "error",
      signal: AbortSignal.timeout(REMOTE_FETCH_TIMEOUT_MS),
      headers: {
        "X-Figma-Token": token,
      },
    });

    if (response.status === 403) {
      throw new Error(
        "Figma Variables REST API returned 403 Forbidden (Figma restricts GET /variables/local to Enterprise plans). Use a connected Figma MCP server in your agent runtime or export W3C DTCG / Figma Variables JSON from Figma and pass --input <file.json>.",
      );
    }

    if (response.status === 401) {
      throw new Error(
        "Figma API returned 401 Unauthorized. Check FIGMA_TOKEN or fall back to Figma MCP / exported DTCG JSON (--input).",
      );
    }

    if (response.status === 429) {
      throw new Error(
        "Figma API returned 429 Too Many Requests. Retry later or export DTCG JSON locally and pass --input <file.json>.",
      );
    }

    if (!response.ok) {
      throw new Error(`Figma API request failed with HTTP ${response.status}`);
    }

    const payload = await readBoundedJsonResponse(response, "Figma API");
    return parseFigmaPayloadToIR(payload, {
      ref: `figma-file:${options.fileKey}`,
      ...(options.figmaMode !== undefined ? { figmaMode: options.figmaMode } : {}),
    });
  }

  throw new Error("Figma source requires either --input <file.json> or --file-key <figmaFileKey>");
}
