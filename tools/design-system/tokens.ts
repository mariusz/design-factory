export const TOKEN_NAME_PATTERN = /^--[a-z][\w-]*$/;

export const MODE_NAME_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

const TOKEN_DEF_GLOBAL = /(?<![\w-])(--[a-z][\w-]*)\s*:\s*([^;{}]+?)(?:\s*;|\s*(?=[}]|$))/g;

const TOKEN_REF_GLOBAL = /var\(\s*(--[a-z][\w-]*)\b/g;

const UNSAFE_TOKEN_VALUE_PATTERNS: readonly { readonly pattern: RegExp; readonly label: string }[] = [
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

/**
 * Extracts CSS custom properties scoped to top-level `:root` blocks so
 * secondary theme blocks (`[data-theme="dark"]`, `@media (...)`) do not
 * overwrite default light-mode values. Falls back to flat extraction when
 * no top-level `:root` block is present.
 */
export function extractRootTokenMap(tokensCss: string): Map<string, string> {
  const clean = stripCssComments(tokensCss);
  const rootBodies: string[] = [];

  let i = 0;
  let depth = 0;
  let selectorStart = 0;

  while (i < clean.length) {
    const ch = clean[i];
    if (ch === "{") {
      if (depth === 0) {
        const selector = clean.slice(selectorStart, i).trim();
        const isTopLevelRoot = selector
          .split(",")
          .some((part) => part.trim() === ":root");
        const blockStart = i + 1;
        depth = 1;
        i += 1;
        while (i < clean.length && depth > 0) {
          if (clean[i] === "{") depth += 1;
          else if (clean[i] === "}") depth -= 1;
          i += 1;
        }
        const blockEnd = i - 1;
        if (isTopLevelRoot && blockEnd >= blockStart) {
          rootBodies.push(clean.slice(blockStart, blockEnd));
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

  const targets = rootBodies.length > 0 ? rootBodies : [clean];
  const raw = new Map<string, string>();

  for (const target of targets) {
    for (const match of target.matchAll(TOKEN_DEF_GLOBAL)) {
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

  return null;
}

export function normalizeTokenEntries(
  entries: readonly { readonly rawName: string; readonly value: string }[],
): { readonly tokens: Record<string, string>; readonly errors: string[] } {
  const tokens: Record<string, string> = {};
  const origins = new Map<string, string>();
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
    tokens[normalized] = cleanedValue;
  }

  return { tokens, errors };
}
