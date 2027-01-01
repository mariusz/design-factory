import { readFileSync } from "node:fs";
import path from "node:path";

import { type DesignSystemIR, parseDesignSystemIR } from "../ir.ts";
import { normalizeTokenEntries, normalizeTokenName, validateModeName } from "../tokens.ts";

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

function formatDtcgValue(value: unknown, tokenType?: string): string {
  if (typeof value === "string") {
    const aliasMatch = /^\{([^}]+)\}$/.exec(value.trim());
    if (aliasMatch?.[1] !== undefined) {
      return `var(${normalizeTokenName(aliasMatch[1])})`;
    }
    return value.trim();
  }

  if (typeof value === "number") {
    return tokenType === "dimension" ? `${value}px` : String(value);
  }

  if (Array.isArray(value)) {
    return value.map((item) => (typeof item === "string" && item.includes(" ") ? `"${item}"` : String(item))).join(", ");
  }

  if (value !== null && typeof value === "object") {
    const record = value as Record<string, unknown>;
    if (typeof record.value === "number" && typeof record.unit === "string") {
      return `${record.value}${record.unit}`;
    }
    // W3C DTCG 2025.10 Color object: { colorSpace, components: [r, g, b], alpha?, hex? }
    if (Array.isArray(record.components) && record.components.length >= 3) {
      const [r, g, b] = record.components;
      const alpha = typeof record.alpha === "number" ? record.alpha : 1;
      if (typeof r === "number" && typeof g === "number" && typeof b === "number") {
        if (alpha < 0.999) {
          return rgbaToCss({ r, g, b, a: alpha });
        }
        if (typeof record.hex === "string") {
          return record.hex;
        }
        return rgbaToCss({ r, g, b, a: alpha });
      }
    }
    if (typeof record.hex === "string") {
      return record.hex;
    }
  }

  throw new Error(`Unsupported DTCG token $value: ${JSON.stringify(value)}`);
}

function collectDtcgTokens(
  node: Record<string, unknown>,
  prefix: readonly string[],
  inheritedType: string | undefined,
  entries: RawTokenEntry[],
  fontFamilies: Set<string>,
): void {
  const groupType = typeof node.$type === "string" ? node.$type : inheritedType;

  if ("$value" in node) {
    const rawName = prefix.join(".");
    const formatted = formatDtcgValue(node.$value, groupType);
    entries.push({ rawName, value: formatted });

    if (groupType === "fontFamily" || FONT_KEY_HINT.test(rawName)) {
      for (const family of extractFamiliesFromFontValue(formatted)) {
        fontFamilies.add(family);
      }
    }
    return;
  }

  for (const [key, child] of Object.entries(node)) {
    if (key.startsWith("$")) continue;
    if (child !== null && typeof child === "object" && !Array.isArray(child)) {
      collectDtcgTokens(
        child as Record<string, unknown>,
        [...prefix, key],
        groupType,
        entries,
        fontFamilies,
      );
    }
  }
}

function isFigmaVariablesPayload(payload: unknown): payload is {
  meta: {
    variables: Record<
      string,
      {
        id?: string;
        name: string;
        resolvedType?: string;
        scopes?: readonly string[];
        variableCollectionId: string;
        valuesByMode: Record<string, unknown>;
      }
    >;
    variableCollections: Record<
      string,
      {
        id?: string;
        name: string;
        defaultModeId: string;
        modes: readonly { modeId: string; name: string }[];
      }
    >;
  };
} {
  if (payload === null || typeof payload !== "object") return false;
  const meta = (payload as { meta?: unknown }).meta;
  if (meta === null || typeof meta !== "object") return false;
  const record = meta as Record<string, unknown>;
  return (
    record.variables !== null &&
    typeof record.variables === "object" &&
    record.variableCollections !== null &&
    typeof record.variableCollections === "object"
  );
}

const UNITLESS_FLOAT_SCOPES = new Set(["OPACITY", "FONT_WEIGHT"]);
const UNITLESS_FLOAT_NAME_HINT = /(?:opacity|weight|z[-_ ]?index|line[-_ ]?height|scale|ratio|order)/i;

function formatFigmaVariableValue(
  rawValue: unknown,
  resolvedType: string | undefined,
  idToTokenName: ReadonlyMap<string, string>,
  variableName: string,
  scopes?: readonly string[],
): string {
  if (rawValue !== null && typeof rawValue === "object") {
    const obj = rawValue as Record<string, unknown>;
    if (obj.type === "VARIABLE_ALIAS" && typeof obj.id === "string") {
      const target = idToTokenName.get(obj.id);
      if (target === undefined) {
        throw new Error(`Unresolved Figma variable alias target id "${obj.id}"`);
      }
      return `var(${target})`;
    }
    if (typeof obj.r === "number" && typeof obj.g === "number" && typeof obj.b === "number") {
      return rgbaToCss(obj as { r: number; g: number; b: number; a?: number });
    }
  }

  if (typeof rawValue === "number") {
    if (resolvedType === "FLOAT") {
      const isUnitless =
        (scopes !== undefined && scopes.some((s) => UNITLESS_FLOAT_SCOPES.has(s))) ||
        UNITLESS_FLOAT_NAME_HINT.test(variableName);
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

  throw new Error(`Unsupported Figma variable value: ${JSON.stringify(rawValue)}`);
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
    payload !== null &&
    typeof payload === "object" &&
    (payload as { schemaVersion?: unknown }).schemaVersion === "1" &&
    "tokens" in payload &&
    "components" in payload
  ) {
    return parseDesignSystemIR(payload);
  }

  // 2. Figma Variables REST API JSON
  if (isFigmaVariablesPayload(payload)) {
    const { variables, variableCollections } = payload.meta;
    const idToTokenName = new Map<string, string>();
    const seenNormalizedByCollection = new Map<string, { readonly name: string; readonly collectionId: string }>();

    for (const [id, variable] of Object.entries(variables)) {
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
      idToTokenName.set(variable.id ?? id, normalized);
    }

    const defaultEntries: RawTokenEntry[] = [];
    const secondaryModeEntries = new Map<string, RawTokenEntry[]>();
    const fontFamilies = new Set<string>();
    const requestedMode = options.figmaMode?.trim().toLowerCase();
    const availableModes = new Set<string>();
    let matchedRequestedMode = false;

    for (const collection of Object.values(variableCollections)) {
      for (const mode of collection.modes) {
        availableModes.add(mode.name);
        if (requestedMode !== undefined && mode.name.toLowerCase() === requestedMode) {
          matchedRequestedMode = true;
        }
      }
    }

    if (requestedMode !== undefined && !matchedRequestedMode) {
      throw new Error(
        `Requested --figma-mode "${options.figmaMode}" was not found in Figma collections. Available modes: ${[...availableModes].join(", ") || "none"}`,
      );
    }

    for (const variable of Object.values(variables)) {
      const collection = variableCollections[variable.variableCollectionId];
      if (collection === undefined) continue;

      const selectedDefaultMode =
        requestedMode !== undefined
          ? (collection.modes.find((m) => m.name.toLowerCase() === requestedMode) ??
            collection.modes.find((m) => m.modeId === collection.defaultModeId) ??
            collection.modes[0])
          : (collection.modes.find((m) => m.modeId === collection.defaultModeId) ??
            collection.modes[0]);

      if (selectedDefaultMode === undefined) continue;

      const defaultRaw = variable.valuesByMode[selectedDefaultMode.modeId];
      if (defaultRaw !== undefined) {
        const formatted = formatFigmaVariableValue(
          defaultRaw,
          variable.resolvedType,
          idToTokenName,
          variable.name,
          variable.scopes,
        );
        defaultEntries.push({ rawName: variable.name, value: formatted });
        if (FONT_KEY_HINT.test(variable.name)) {
          for (const family of extractFamiliesFromFontValue(formatted)) {
            fontFamilies.add(family);
          }
        }
      }

      for (const mode of collection.modes) {
        if (mode.modeId === selectedDefaultMode.modeId) continue;
        const modeVal = variable.valuesByMode[mode.modeId];
        if (modeVal === undefined) continue;
        const modeSlug = normalizeModeSlug(mode.name);
        const formatted = formatFigmaVariableValue(
          modeVal,
          variable.resolvedType,
          idToTokenName,
          variable.name,
          variable.scopes,
        );
        const bucket = secondaryModeEntries.get(modeSlug) ?? [];
        bucket.push({ rawName: variable.name, value: formatted });
        secondaryModeEntries.set(modeSlug, bucket);
      }
    }

    const normalizedDefault = normalizeTokenEntries(defaultEntries);
    if (normalizedDefault.errors.length > 0) {
      throw new Error(`Figma token normalization failed: ${normalizedDefault.errors.join("; ")}`);
    }

    const modes: Record<string, Record<string, string>> = {};
    for (const [modeSlug, entries] of secondaryModeEntries) {
      const normalizedMode = normalizeTokenEntries(entries);
      if (normalizedMode.errors.length > 0) {
        throw new Error(
          `Figma mode "${modeSlug}" token normalization failed: ${normalizedMode.errors.join("; ")}`,
        );
      }
      if (Object.keys(normalizedMode.tokens).length > 0) {
        modes[modeSlug] = normalizedMode.tokens;
      }
    }

    if (Object.keys(normalizedDefault.tokens).length === 0 && Object.keys(modes).length === 0) {
      throw new Error("No Figma variables could be extracted from the provided payload");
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

  // 3. W3C DTCG JSON
  if (payload !== null && typeof payload === "object" && !Array.isArray(payload)) {
    const entries: RawTokenEntry[] = [];
    const fontFamilies = new Set<string>();
    collectDtcgTokens(payload as Record<string, unknown>, [], undefined, entries, fontFamilies);

    if (entries.length === 0) {
      throw new Error("No W3C DTCG tokens ($value) or Figma variables found in input JSON");
    }

    const normalized = normalizeTokenEntries(entries);
    if (normalized.errors.length > 0) {
      throw new Error(`DTCG token normalization failed: ${normalized.errors.join("; ")}`);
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
    const env = options.env ?? process.env;
    const token = env.FIGMA_TOKEN?.trim();
    if (!token) {
      throw new Error(
        "FIGMA_TOKEN environment variable is required for live Figma REST API fetches. Alternatively, extract variables via Figma MCP or export W3C DTCG / Figma Variables JSON and pass --input <file.json>.",
      );
    }

    const fetchFn = options.fetchImpl ?? fetch;
    const url = `https://api.figma.com/v1/files/${encodeURIComponent(options.fileKey)}/variables/local`;
    const response = await fetchFn(url, {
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

    const payload: unknown = await response.json();
    return parseFigmaPayloadToIR(payload, {
      ref: `figma-file:${options.fileKey}`,
      ...(options.figmaMode !== undefined ? { figmaMode: options.figmaMode } : {}),
    });
  }

  throw new Error("Figma source requires either --input <file.json> or --file-key <figmaFileKey>");
}
