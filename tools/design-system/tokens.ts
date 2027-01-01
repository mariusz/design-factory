export const TOKEN_NAME_PATTERN = /^--[a-z][\w-]*$/;

export const MODE_NAME_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

const ANY_CSS_CUSTOM_PROP_DEF = /(?<![\w-])(--[A-Za-z0-9_-]+)\s*:\s*([^;{}]+?)(?:\s*;|\s*(?=[}]|$))/g;

const TOKEN_DEF_GLOBAL = /(?<![\w-])(--[a-z][\w-]*)\s*:\s*([^;{}]+?)(?:\s*;|\s*(?=[}]|$))/g;

const TOKEN_REF_GLOBAL = /var\(\s*(--[a-z][\w-]*)\b/g;

const SENSITIVE_QUERY_PARAM_PATTERN =
  /^(?:token|access[_-]?token|id[_-]?token|refresh[_-]?token|key|api[_-]?key|secret|client[_-]?secret|auth|authorization|password|passwd|pwd|sig|signature|x-amz-signature|x-amz-credential|x-amz-security-token|x-goog-signature|x-goog-credential|jwt|bearer|credential|session|session[_-]?id|sas|private[_-]?key)$/i;

const ASSET_URL_PATTERN = /https?:\/\/[^\s"'<>)]+/gi;

export function validateAssetUrls(text: string): string | null {
  for (const match of text.matchAll(ASSET_URL_PATTERN)) {
    const rawUrl = match[0];
    if (rawUrl === undefined) continue;
    const cleaned = rawUrl.replace(/[;,]+$/, "");

    if (/^https?:\/\/[^/\s"'<>)]*@/i.test(cleaned)) {
      return "credential-bearing URL userinfo";
    }

    try {
      const parsed = new URL(cleaned);
      if (parsed.username !== "" || parsed.password !== "") {
        return "credential-bearing URL userinfo";
      }
      for (const key of parsed.searchParams.keys()) {
        if (SENSITIVE_QUERY_PARAM_PATTERN.test(key)) {
          return `sensitive query parameter "${key}" in asset URL`;
        }
      }
    } catch {
      const queryPart = cleaned.split("?")[1]?.split("#")[0];
      if (queryPart !== undefined) {
        for (const pair of queryPart.split("&")) {
          const key = decodeURIComponent(pair.split("=")[0] ?? "");
          if (SENSITIVE_QUERY_PARAM_PATTERN.test(key)) {
            return `sensitive query parameter "${key}" in asset URL`;
          }
        }
      }
    }
  }
  return null;
}

const UNSAFE_TOKEN_VALUE_PATTERNS: readonly { readonly pattern: RegExp; readonly label: string }[] = [
  { pattern: /\0/, label: "NUL byte" },
  { pattern: /[\r\n]/, label: "newline" },
  { pattern: /;/, label: "semicolon" },
  { pattern: /[{}]/, label: "CSS brace" },
  { pattern: /\/\*|\*\//, label: "CSS comment delimiter" },
  { pattern: /@import\b/i, label: "@import directive" },
];

export function stripCssComments(css: string): string {
  return css.replace(/\/\*[\s\S]*?\*\//g, "");
}

export function extractDefinedTokens(tokensCss: string): Set<string> {
  const clean = stripCssComments(tokensCss);
  return new Set(
    [...clean.matchAll(/(?<![\w-])(--[a-z][\w-]*)\s*:/g)].flatMap((match) =>
      match[1] === undefined ? [] : [match[1]],
    ),
  );
}

export function extractReferencedCssTokens(css: string): Set<string> {
  const clean = stripCssComments(css);
  return new Set(
    [...clean.matchAll(TOKEN_REF_GLOBAL)].flatMap((match) =>
      match[1] === undefined ? [] : [match[1]],
    ),
  );
}

function stripNestedBlocks(body: string): string {
  let out = "";
  let depth = 0;
  for (let i = 0; i < body.length; i += 1) {
    const ch = body[i];
    if (ch === "{") {
      depth += 1;
      continue;
    }
    if (ch === "}") {
      depth = Math.max(0, depth - 1);
      continue;
    }
    if (depth === 0) {
      out += ch;
    }
  }
  return out;
}

function collectTopLevelRootBodies(css: string, rootBodies: string[]): void {
  let i = 0;
  let depth = 0;
  let selectorStart = 0;

  while (i < css.length) {
    const ch = css[i];
    if (ch === "{") {
      if (depth === 0) {
        const selector = css.slice(selectorStart, i).trim();
        const blockStart = i + 1;
        depth = 1;
        i += 1;
        while (i < css.length && depth > 0) {
          if (css[i] === "{") depth += 1;
          else if (css[i] === "}") depth -= 1;
          i += 1;
        }
        const blockEnd = i - 1;
        if (blockEnd >= blockStart) {
          const inner = css.slice(blockStart, blockEnd);
          const isTopLevelRoot = selector
            .split(",")
            .some((part) => part.trim() === ":root");
          if (isTopLevelRoot) {
            rootBodies.push(stripNestedBlocks(inner));
          } else if (/^@layer\b/i.test(selector)) {
            collectTopLevelRootBodies(inner, rootBodies);
          }
        }
        selectorStart = i;
        continue;
      }
      depth += 1;
    } else if (ch === "}") {
      depth = Math.max(0, depth - 1);
      if (depth === 0) selectorStart = i + 1;
    } else if (ch === ";" && depth === 0) {
      selectorStart = i + 1;
    }
    i += 1;
  }
}

/**
 * Extracts CSS custom properties scoped to top-level `:root` blocks (including
 * unconditional `@layer` wrappers) so secondary theme blocks (`[data-theme="dark"]`,
 * `@media (...)`) and nested CSS rules inside `:root` do not overwrite defaults.
 * Falls back to bare declarations only when the CSS contains no selector blocks.
 */
export function extractRootTokenMap(
  tokensCss: string,
  options: { readonly includeAnyCase?: boolean } = {},
): Map<string, string> {
  const clean = stripCssComments(tokensCss);
  const rootBodies: string[] = [];
  collectTopLevelRootBodies(clean, rootBodies);

  const hasAnyBlock = clean.includes("{");
  const targets = rootBodies.length > 0 ? rootBodies : hasAnyBlock ? [] : [clean];
  const matcher = options.includeAnyCase ? ANY_CSS_CUSTOM_PROP_DEF : TOKEN_DEF_GLOBAL;
  const raw = new Map<string, string>();

  for (const target of targets) {
    for (const match of target.matchAll(matcher)) {
      const name = match[1];
      const value = match[2];
      if (name === undefined || value === undefined) continue;
      raw.set(name, value.replace(/\s+/g, " ").trim());
    }
  }

  return raw;
}

export function normalizeTokenName(rawName: string): string {
  const trimmed = rawName.trim().replace(/^--+/, "");
  const kebab = trimmed
    .replace(/([a-z0-9])([A-Z])/g, "$1-$2")
    .replace(/[^a-zA-Z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .toLowerCase();

  if (kebab.length === 0) {
    throw new Error(`Token name "${rawName}" cannot be normalized to a CSS custom property`);
  }

  const safeBody = /^[a-z]/.test(kebab) ? kebab : `t-${kebab}`;
  const candidate = `--${safeBody}`;

  if (!TOKEN_NAME_PATTERN.test(candidate)) {
    throw new Error(`Normalized token name "${candidate}" is invalid`);
  }

  return candidate;
}

export function validateModeName(mode: string): boolean {
  return MODE_NAME_PATTERN.test(mode);
}

export function validateTokenValue(value: string): string | null {
  const trimmed = value.trim();
  if (trimmed.length === 0) {
    return "token value must not be empty";
  }

  for (const check of UNSAFE_TOKEN_VALUE_PATTERNS) {
    if (check.pattern.test(trimmed)) {
      return `token value contains disallowed ${check.label}`;
    }
  }

  const assetError = validateAssetUrls(trimmed);
  if (assetError !== null) {
    return `token value contains disallowed ${assetError}`;
  }

  return null;
}

export function normalizeTokenEntries(
  entries: readonly { readonly rawName: string; readonly value: string }[],
): { readonly tokens: Record<string, string>; readonly errors: string[] } {
  const tokens: Record<string, string> = {};
  const origins = new Map<string, string>();
  const rawToNormalized = new Map<string, string>();
  const errors: string[] = [];

  for (const entry of entries) {
    let normalized: string;
    try {
      normalized = normalizeTokenName(entry.rawName);
    } catch (error) {
      errors.push(error instanceof Error ? error.message : String(error));
      continue;
    }

    const valueError = validateTokenValue(entry.value);
    if (valueError !== null) {
      errors.push(`${normalized}: ${valueError}`);
      continue;
    }

    const cleanedValue = entry.value.replace(/\s+/g, " ").trim();
    const existingOrigin = origins.get(normalized);
    if (existingOrigin !== undefined && existingOrigin !== entry.rawName) {
      errors.push(
        `token name collision: "${existingOrigin}" and "${entry.rawName}" both normalize to ${normalized}`,
      );
      continue;
    }

    origins.set(normalized, entry.rawName);
    rawToNormalized.set(entry.rawName.trim(), normalized);
    tokens[normalized] = cleanedValue;
  }

  // Rewrite var(--OriginalName) references when token names were normalized
  for (const [name, value] of Object.entries(tokens)) {
    tokens[name] = value.replace(/var\(\s*(--[A-Za-z0-9_-]+)\b/g, (full, ref: string) => {
      const mapped = rawToNormalized.get(ref);
      return mapped !== undefined ? `var(${mapped}` : full;
    });
  }

  return { tokens, errors };
}
