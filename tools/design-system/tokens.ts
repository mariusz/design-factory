export const TOKEN_NAME_PATTERN = /^--[a-z][\w-]*$/;

export const MODE_NAME_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

const SENSITIVE_QUERY_PARAM_PATTERN =
  /^(?:token|access[_-]?token|id[_-]?token|refresh[_-]?token|key|api[_-]?key|secret|client[_-]?secret|auth|authorization|password|passwd|pwd|sig|signature|x-amz-signature|x-amz-credential|x-amz-security-token|x-goog-signature|x-goog-credential|jwt|bearer|credential|session|session[_-]?id|sas|private[_-]?key)$/i;

const ABSOLUTE_ASSET_URL_PATTERN = /(?:https?|file):\/\/[^\s"'<>)]+/gi;
const LOCAL_PATH_ASSET_PATTERN = /^(?:file:\/\/|[a-zA-Z]:[\\/]|\\\\)/i;
const RELATIVE_ASSET_REF_PATTERNS: readonly RegExp[] = [
  /url\(\s*"([^"]+)"\s*\)/gi,
  /url\(\s*'([^']+)'\s*\)/gi,
  /url\(\s*([^)'"\s]+)\s*\)/gi,
  /\b(?:src|href|poster)\s*=\s*(?:"([^"]+)"|'([^']+)'|([^\s"'<>`]+))/gi,
  /\bsrcset\s*=\s*(?:"([^"]+)"|'([^']+)'|([^\s"'<>`]+))/gi,
];

function extractMarkdownLinkUrls(text: string): string[] {
  const urls: string[] = [];
  let i = 0;
  while (i < text.length) {
    const idx = text.indexOf("](", i);
    if (idx === -1) break;
    let cursor = idx + 2;
    while (cursor < text.length && /\s/.test(text[cursor] ?? "")) cursor += 1;

    if (text[cursor] === "<") {
      const closeAngle = text.indexOf(">", cursor + 1);
      if (closeAngle !== -1) {
        const candidate = text.slice(cursor + 1, closeAngle).trim();
        if (candidate.length > 0) urls.push(candidate);
        i = closeAngle + 1;
        continue;
      }
    }

    const start = cursor;
    let depth = 1;
    while (cursor < text.length && depth > 0) {
      const ch = text[cursor] ?? "";
      if (ch === "\\" && cursor + 1 < text.length) {
        cursor += 2;
        continue;
      }
      if (ch === "(") {
        depth += 1;
      } else if (ch === ")") {
        depth -= 1;
        if (depth === 0) break;
      } else if (/\s/.test(ch)) {
        break;
      }
      cursor += 1;
    }

    const candidate = text.slice(start, cursor).trim();
    if (candidate.length > 0) urls.push(candidate);
    i = cursor + 1;
  }

  // Also inspect single-line and multiline CommonMark reference-link definitions:
  // `[label]: /path?sig=abc` or `[label]:\n  /path?sig=abc` or `[label]: <...>`
  for (const match of text.matchAll(/^[ \t]{0,3}\[[^\]]+\]:[ \t]*(?:\r?\n[ \t]*)?(?:<([^>\r\n]+)>|([^\s<>]+))/gm)) {
    const candidate = (match[1] ?? match[2] ?? "").trim();
    if (candidate.length > 0) urls.push(candidate);
  }
  return urls;
}

function extractImageSetUrls(text: string): string[] {
  const urls: string[] = [];
  const lower = text.toLowerCase();
  let i = 0;

  while (i < text.length) {
    const stdIdx = lower.indexOf("image-set(", i);
    const wkIdx = lower.indexOf("-webkit-image-set(", i);
    let start = -1;
    let openOffset = 0;
    if (stdIdx !== -1 && (wkIdx === -1 || stdIdx < wkIdx)) {
      start = stdIdx;
      openOffset = "image-set(".length;
    } else if (wkIdx !== -1) {
      start = wkIdx;
      openOffset = "-webkit-image-set(".length;
    }
    if (start === -1) break;

    let cursor = start + openOffset;
    let depth = 1;
    let quote: '"' | "'" | null = null;
    while (cursor < text.length && depth > 0) {
      const ch = text[cursor] ?? "";
      if (quote !== null) {
        if (ch === "\\" && cursor + 1 < text.length) {
          cursor += 2;
          continue;
        }
        if (ch === quote) quote = null;
        cursor += 1;
        continue;
      }
      if (ch === '"' || ch === "'") quote = ch;
      else if (ch === "(") depth += 1;
      else if (ch === ")") depth -= 1;
      cursor += 1;
    }

    const body = text.slice(start + openOffset, depth === 0 ? cursor - 1 : cursor);
    for (const m of body.matchAll(/"([^"]+)"|'([^']+)'/g)) {
      const candidate = m[1] ?? m[2];
      if (candidate !== undefined) urls.push(candidate);
    }
    i = cursor;
  }

  return urls;
}

function decodeHtmlUrlEntities(raw: string): string {
  return raw
    .replace(/&amp;|&#0*38;|&#x0*26;/gi, "&")
    .replace(/&#0*61;|&#x0*3d;/gi, "=")
    .replace(/&#0*63;|&#x0*3f;/gi, "?");
}

function safeDecodeUriComponent(raw: string): string {
  try {
    return decodeURIComponent(raw);
  } catch {
    return raw;
  }
}

function decodeCssEscapes(raw: string): string {
  return raw.replace(/\\([0-9a-fA-F]{1,6})\s?|\\([^\r\n])/g, (_full, hex: string | undefined, ch: string | undefined) => {
    if (hex !== undefined) {
      const code = parseInt(hex, 16);
      if (Number.isFinite(code) && code > 0 && code <= 0x10ffff) {
        return String.fromCodePoint(code);
      }
    }
    return ch ?? "";
  });
}

function inspectAssetCandidate(rawCandidate: string): string | null {
  const cleaned = decodeHtmlUrlEntities(decodeCssEscapes(rawCandidate.trim())).replace(/[;,]+$/, "");
  if (cleaned.length === 0 || cleaned.startsWith("data:") || cleaned.startsWith("#")) {
    return null;
  }

  if (LOCAL_PATH_ASSET_PATTERN.test(cleaned)) {
    return "local filesystem asset path";
  }

  if (/^https?:\/\/[^/\s"'<>)]*@/i.test(cleaned)) {
    return "credential-bearing URL userinfo";
  }

  try {
    const parsed = /^https?:\/\//i.test(cleaned)
      ? new URL(cleaned)
      : new URL(cleaned, "https://relative.invalid/");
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
        const key = safeDecodeUriComponent(pair.split("=")[0] ?? "");
        if (SENSITIVE_QUERY_PARAM_PATTERN.test(key)) {
          return `sensitive query parameter "${key}" in asset URL`;
        }
      }
    }
  }

  return null;
}

export function validateAssetUrls(text: string): string | null {
  for (const match of text.matchAll(ABSOLUTE_ASSET_URL_PATTERN)) {
    const rawUrl = match[0];
    if (rawUrl === undefined) continue;
    const error = inspectAssetCandidate(rawUrl);
    if (error !== null) return error;
  }

  for (const pattern of RELATIVE_ASSET_REF_PATTERNS) {
    for (const match of text.matchAll(pattern)) {
      const captured = match[1] ?? match[2] ?? match[3];
      if (captured === undefined) continue;
      // srcset may contain comma-separated "url descriptor" entries
      const candidates = pattern.source.includes("srcset")
        ? captured.split(",").map((entry) => entry.trim().split(/\s+/)[0] ?? "")
        : [captured];
      for (const candidate of candidates) {
        const error = inspectAssetCandidate(candidate);
        if (error !== null) return error;
      }
    }
  }

  for (const candidate of extractImageSetUrls(text)) {
    const error = inspectAssetCandidate(candidate);
    if (error !== null) return error;
  }

  for (const candidate of extractMarkdownLinkUrls(text)) {
    const error = inspectAssetCandidate(candidate);
    if (error !== null) return error;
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
  const refs: string[] = [];
  collectAllVarNamesRecursive(clean, refs);
  return new Set(refs);
}

function stripNestedBlocks(body: string): string {
  const out: string[] = [];
  let current = "";
  let depth = 0;
  let quote: '"' | "'" | null = null;
  let parenDepth = 0;

  for (let i = 0; i < body.length; i += 1) {
    const ch = body[i] ?? "";
    if (quote !== null) {
      if (depth === 0) current += ch;
      if (ch === "\\" && i + 1 < body.length) {
        i += 1;
        if (depth === 0) current += body[i] ?? "";
      } else if (ch === quote) {
        quote = null;
      }
      continue;
    }

    if (ch === '"' || ch === "'") {
      quote = ch;
      if (depth === 0) current += ch;
      continue;
    }

    if (depth === 0) {
      if (ch === "(") {
        parenDepth += 1;
        current += ch;
        continue;
      }
      if (ch === ")") {
        parenDepth = Math.max(0, parenDepth - 1);
        current += ch;
        continue;
      }
      if (ch === "{") {
        // Discard nested selector prelude and enter nested block
        current = "";
        parenDepth = 0;
        depth = 1;
        continue;
      }
      if (ch === ";" && parenDepth === 0) {
        out.push(`${current};`);
        current = "";
        continue;
      }
      current += ch;
    } else {
      if (ch === "{") {
        depth += 1;
      } else if (ch === "}") {
        depth -= 1;
      }
    }
  }

  if (current.trim().length > 0) {
    out.push(current);
  }
  return out.join("\n");
}

function collectTopLevelRootBodies(css: string, rootBodies: string[]): void {
  let i = 0;
  let depth = 0;
  let selectorStart = 0;
  let quote: '"' | "'" | null = null;

  while (i < css.length) {
    const ch = css[i] ?? "";
    if (quote !== null) {
      if (ch === "\\" && i + 1 < css.length) {
        i += 2;
        continue;
      }
      if (ch === quote) quote = null;
      i += 1;
      continue;
    }

    if (ch === '"' || ch === "'") {
      quote = ch;
      i += 1;
      continue;
    }

    if (ch === "{") {
      if (depth === 0) {
        const selector = css.slice(selectorStart, i).trim();
        const blockStart = i + 1;
        depth = 1;
        i += 1;
        let innerQuote: '"' | "'" | null = null;
        while (i < css.length && depth > 0) {
          const innerCh = css[i] ?? "";
          if (innerQuote !== null) {
            if (innerCh === "\\" && i + 1 < css.length) {
              i += 2;
              continue;
            }
            if (innerCh === innerQuote) innerQuote = null;
            i += 1;
            continue;
          }
          if (innerCh === '"' || innerCh === "'") {
            innerQuote = innerCh;
          } else if (innerCh === "{") {
            depth += 1;
          } else if (innerCh === "}") {
            depth -= 1;
          }
          i += 1;
        }
        if (depth > 0) {
          throw new Error("Unterminated CSS block in tokens.css");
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

function splitCssDeclarations(body: string): string[] {
  const declarations: string[] = [];
  let current = "";
  let quote: '"' | "'" | null = null;
  let parenDepth = 0;

  for (let i = 0; i < body.length; i += 1) {
    const ch = body[i] ?? "";
    if (quote !== null) {
      current += ch;
      if (ch === "\\" && i + 1 < body.length) {
        i += 1;
        current += body[i] ?? "";
      } else if (ch === quote) {
        quote = null;
      }
      continue;
    }

    if (ch === '"' || ch === "'") {
      quote = ch;
      current += ch;
      continue;
    }
    if (ch === "(") {
      parenDepth += 1;
      current += ch;
      continue;
    }
    if (ch === ")") {
      parenDepth = Math.max(0, parenDepth - 1);
      current += ch;
      continue;
    }
    if (ch === ";" && parenDepth === 0) {
      const trimmed = current.trim();
      if (trimmed.length > 0) declarations.push(trimmed);
      current = "";
      continue;
    }
    current += ch;
  }

  const tail = current.trim();
  if (tail.length > 0) declarations.push(tail);
  return declarations;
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
  const namePattern = options.includeAnyCase ? /^(--[A-Za-z0-9_-]+)$/ : TOKEN_NAME_PATTERN;
  const raw = new Map<string, string>();

  for (const target of targets) {
    for (const decl of splitCssDeclarations(target)) {
      const colonIdx = decl.indexOf(":");
      if (colonIdx === -1) continue;
      const name = decl.slice(0, colonIdx).trim();
      const value = decl.slice(colonIdx + 1).replace(/\s+/g, " ").trim();
      if (!namePattern.test(name) || value.length === 0) continue;
      raw.set(name, value);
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

function validateBalancedTokenSyntax(value: string): string | null {
  const stack: string[] = [];
  let quote: '"' | "'" | null = null;

  for (let i = 0; i < value.length; i += 1) {
    const ch = value[i] ?? "";
    if (quote !== null) {
      if (ch === "\\" && i + 1 < value.length) {
        i += 1;
        continue;
      }
      if (ch === quote) quote = null;
      continue;
    }
    if (ch === "\\") {
      if (i + 1 >= value.length) {
        return "token value has a dangling escape backslash";
      }
      i += 1;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
    } else if (ch === "(") {
      stack.push(")");
    } else if (ch === "[") {
      stack.push("]");
    } else if (ch === "{") {
      stack.push("}");
    } else if (ch === ")" || ch === "]" || ch === "}") {
      if (stack.pop() !== ch) {
        return `token value has unmatched "${ch}"`;
      }
    }
  }

  if (quote !== null) {
    return "token value has an unterminated quoted string";
  }
  if (stack.length > 0) {
    return `token value has an unclosed delimiter (expected "${stack[stack.length - 1]}")`;
  }
  return null;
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

  const balanceError = validateBalancedTokenSyntax(trimmed);
  if (balanceError !== null) {
    return balanceError;
  }

  const assetError = validateAssetUrls(trimmed);
  if (assetError !== null) {
    return `token value contains disallowed ${assetError}`;
  }

  const varSyntaxError = validateVarSyntax(trimmed);
  if (varSyntaxError !== null) {
    return varSyntaxError;
  }

  return null;
}

type ScannedVarCall = {
  readonly start: number;
  readonly end: number;
  readonly rawName: string;
  readonly fallback?: string;
};

function scanTopLevelVarCalls(
  expr: string,
  options: { readonly strict?: boolean } = {},
): ScannedVarCall[] {
  const results: ScannedVarCall[] = [];
  const lower = expr.toLowerCase();
  let i = 0;
  let quote: '"' | "'" | null = null;

  while (i < expr.length) {
    const ch = expr[i] ?? "";
    if (quote !== null) {
      if (ch === "\\" && i + 1 < expr.length) {
        i += 2;
        continue;
      }
      if (ch === quote) quote = null;
      i += 1;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      i += 1;
      continue;
    }

    const prev = i > 0 ? (expr[i - 1] ?? "") : "";
    if (lower.startsWith("var(", i) && !/[\w-]/.test(prev)) {
      let cursor = i + 4;
      let depth = 1;
      let innerQuote: '"' | "'" | null = null;
      let commaIdx = -1;

      while (cursor < expr.length && depth > 0) {
        const innerCh = expr[cursor] ?? "";
        if (innerQuote !== null) {
          if (innerCh === "\\" && cursor + 1 < expr.length) {
            cursor += 2;
            continue;
          }
          if (innerCh === innerQuote) innerQuote = null;
          cursor += 1;
          continue;
        }
        if (innerCh === '"' || innerCh === "'") {
          innerQuote = innerCh;
        } else if (innerCh === "(") {
          depth += 1;
        } else if (innerCh === ")") {
          depth -= 1;
          if (depth === 0) break;
        } else if (innerCh === "," && depth === 1 && commaIdx === -1) {
          commaIdx = cursor;
        }
        cursor += 1;
      }

      if (depth !== 0) {
        if (options.strict) {
          throw new Error(`Unbalanced var() call in "${expr}"`);
        }
        i += 4;
        continue;
      }

      const rawName = (commaIdx === -1 ? expr.slice(i + 4, cursor) : expr.slice(i + 4, commaIdx)).trim();
      const fallback = commaIdx === -1 ? undefined : expr.slice(commaIdx + 1, cursor);
      if (!ANY_CUSTOM_PROP_NAME.test(rawName)) {
        if (options.strict) {
          throw new Error(`Invalid var() custom property argument "${rawName}"`);
        }
        i = cursor + 1;
        continue;
      }

      results.push({
        start: i,
        end: cursor + 1,
        rawName,
        ...(fallback !== undefined ? { fallback } : {}),
      });
      i = cursor + 1;
      continue;
    }

    i += 1;
  }

  return results;
}

function validateVarSyntax(expr: string): string | null {
  try {
    const calls = scanTopLevelVarCalls(expr, { strict: true });
    for (const call of calls) {
      if (call.fallback !== undefined) {
        const nestedErr = validateVarSyntax(call.fallback);
        if (nestedErr !== null) return nestedErr;
      }
    }
    return null;
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
}

function rewriteVarReferencesInValue(
  expr: string,
  rawToNormalized: ReadonlyMap<string, string>,
): string {
  const calls = scanTopLevelVarCalls(expr);
  if (calls.length === 0) return expr;

  let out = "";
  let cursor = 0;
  for (const call of calls) {
    out += expr.slice(cursor, call.start);
    const mapped = rawToNormalized.get(call.rawName) ?? call.rawName;
    if (call.fallback === undefined) {
      out += `var(${mapped})`;
    } else {
      out += `var(${mapped},${rewriteVarReferencesInValue(call.fallback, rawToNormalized)})`;
    }
    cursor = call.end;
  }
  out += expr.slice(cursor);
  return out;
}

export function normalizeTokenEntries(
  entries: readonly { readonly rawName: string; readonly value: string }[],
): { readonly tokens: Record<string, string>; readonly errors: string[] } {
  const tokens: Record<string, string> = {};
  const origins = new Map<string, string>();
  const rawToNormalized = new Map<string, string>();
  const rawNamesSet = new Set<string>();
  const errors: string[] = [];

  for (const entry of entries) {
    rawNamesSet.add(entry.rawName.trim());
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

  // Detect normalization collisions where a renamed token (e.g. --BrandFace -> --brand-face)
  // would unexpectedly capture an existing reference to an undefined --brand-face
  for (const [name, value] of Object.entries(tokens)) {
    const referenced: string[] = [];
    collectAllVarNamesRecursive(value, referenced);
    for (const ref of referenced) {
      if (!rawNamesSet.has(ref) && Object.hasOwn(tokens, ref)) {
        const origin = origins.get(ref);
        if (origin !== undefined && origin.trim().startsWith("--") && origin.trim() !== ref) {
          errors.push(
            `token normalization collision: "${origin}" normalizes to ${ref}, colliding with existing reference ${ref} in ${name}`,
          );
        }
      }
    }
  }

  // Rewrite actual var(--OriginalName) references (quote-aware, case-insensitive var(), including nested fallbacks)
  for (const [name, value] of Object.entries(tokens)) {
    tokens[name] = rewriteVarReferencesInValue(value, rawToNormalized);
  }

  return { tokens, errors };
}

const ANY_CUSTOM_PROP_NAME = /^--[\w-]+$/;

function parseTopLevelVarCalls(
  expr: string,
  strict = false,
): { readonly name: string; readonly fallback?: string }[] {
  return scanTopLevelVarCalls(expr, { strict }).map((call) => ({
    name: call.rawName,
    ...(call.fallback !== undefined ? { fallback: call.fallback.trim() } : {}),
  }));
}

function collectAllVarNamesRecursive(expr: string, out: string[]): void {
  for (const call of parseTopLevelVarCalls(expr)) {
    out.push(call.name);
    if (call.fallback !== undefined) {
      collectAllVarNamesRecursive(call.fallback, out);
    }
  }
}

const GENERIC_AND_KEYWORD_FONTS = new Set([
  "sans-serif",
  "serif",
  "monospace",
  "system-ui",
  "ui-sans-serif",
  "ui-serif",
  "ui-monospace",
  "cursive",
  "fantasy",
  "emoji",
  "math",
  "fangsong",
  "inherit",
  "initial",
  "unset",
  "revert",
  "normal",
  "bold",
  "bolder",
  "lighter",
  "italic",
  "oblique",
  "antialiased",
  "subpixel-antialiased",
  "grayscale",
  "auto",
  "none",
  "optimizelegibility",
  "optimizespeed",
  "geometricprecision",
]);

const FONT_FAMILY_TOKEN_PATTERN =
  /(?:^|-)font-(?:family(?:-[a-z0-9-]+)?|display|body|sans|serif|mono|heading|text|code)$/i;

const NON_FAMILY_FONT_TOKEN_PATTERN =
  /font-(?:size|weight|style|variant|stretch|feature|optical|kerning|synthesis|color|tracking|smoothing)|line-height|letter-spacing/i;

const MAX_FONT_ALIAS_DEPTH = 16;
const MAX_FONT_RESOLVED_LENGTH = 2048;
const MAX_FONT_EXPANSION_STEPS_PER_TOKEN = 200;

export function extractFontFamiliesFromTokenMap(
  tokens: Readonly<Record<string, string>>,
): string[] {
  const truncateAtCommaBoundary = (text: string): string => {
    if (text.length <= MAX_FONT_RESOLVED_LENGTH) return text;
    const sliced = text.slice(0, MAX_FONT_RESOLVED_LENGTH);
    const lastComma = sliced.lastIndexOf(",");
    return lastComma >= 0 ? sliced.slice(0, lastComma) : "";
  };

  const resolveFontValue = (
    val: string,
    memo: Map<string, string>,
    budget: { steps: number },
    visited: ReadonlySet<string> = new Set(),
    remainingDepth = MAX_FONT_ALIAS_DEPTH,
  ): string => {
    if (
      remainingDepth <= 0 ||
      val.length > MAX_FONT_RESOLVED_LENGTH ||
      budget.steps >= MAX_FONT_EXPANSION_STEPS_PER_TOKEN
    ) {
      return truncateAtCommaBoundary(val);
    }
    const calls = scanTopLevelVarCalls(val);
    if (calls.length === 0) return val;

    let out = "";
    let cursor = 0;
    for (const call of calls) {
      out += val.slice(cursor, call.start);
      if (
        out.length > MAX_FONT_RESOLVED_LENGTH ||
        budget.steps >= MAX_FONT_EXPANSION_STEPS_PER_TOKEN
      ) {
        return truncateAtCommaBoundary(out);
      }
      if (visited.has(call.rawName)) {
        out += val.slice(call.start, call.end);
      } else {
        const nextDepth = remainingDepth - 1;
        const cacheKey = `${call.rawName}@${nextDepth}`;
        const cached = memo.get(cacheKey);
        if (cached !== undefined) {
          out += cached;
        } else {
          budget.steps += 1;
          const target = Object.hasOwn(tokens, call.rawName) ? tokens[call.rawName] : undefined;
          if (target !== undefined) {
            const nextVisited = new Set(visited);
            nextVisited.add(call.rawName);
            const resolved = resolveFontValue(target, memo, budget, nextVisited, nextDepth);
            if (budget.steps < MAX_FONT_EXPANSION_STEPS_PER_TOKEN) {
              memo.set(cacheKey, resolved);
            }
            out += resolved;
          } else if (call.fallback !== undefined) {
            out += resolveFontValue(call.fallback.trim(), memo, budget, visited, nextDepth);
          } else {
            out += val.slice(call.start, call.end);
          }
        }
      }
      if (out.length > MAX_FONT_RESOLVED_LENGTH) {
        return truncateAtCommaBoundary(out);
      }
      cursor = call.end;
    }
    out += val.slice(cursor);
    return truncateAtCommaBoundary(out);
  };

  const families = new Set<string>();
  for (const [name, rawValue] of Object.entries(tokens)) {
    if (!FONT_FAMILY_TOKEN_PATTERN.test(name) || NON_FAMILY_FONT_TOKEN_PATTERN.test(name)) {
      continue;
    }
    const value = resolveFontValue(rawValue, new Map(), { steps: 0 });
    if (/\b(?:clamp|calc|min|max|var|minmax|fit-content)\s*\(/i.test(value)) {
      continue;
    }
    for (const part of value.split(",")) {
      const trimmedPart = part.trim();
      const wasQuoted =
        (trimmedPart.startsWith('"') && trimmedPart.endsWith('"')) ||
        (trimmedPart.startsWith("'") && trimmedPart.endsWith("'"));
      const cleaned = trimmedPart.replace(/^["']|["']$/g, "").trim();
      if (
        cleaned.length === 0 ||
        GENERIC_AND_KEYWORD_FONTS.has(cleaned.toLowerCase()) ||
        /^#/.test(cleaned) ||
        /^[-+]?[\d.]/.test(cleaned) ||
        (!wasQuoted && /[()]/.test(cleaned))
      ) {
        continue;
      }
      families.add(cleaned);
    }
  }
  return [...families].sort();
}

/**
 * Validates CSS custom property references in a single theme scope:
 * - Unresolved refs fail unless a fallback is present, in which case only the used fallback is checked.
 * - Cycle detection follows CSS Variables Level 1 §3 by including all var() edges (even with fallbacks).
 */
export function validateCssTokenReferences(
  scopeMap: ReadonlyMap<string, string>,
  label: string,
): void {
  const checkResolution = (owner: string, expr: string) => {
    for (const call of parseTopLevelVarCalls(expr, true)) {
      if (scopeMap.has(call.name)) {
        continue;
      }
      if (call.fallback !== undefined) {
        checkResolution(owner, call.fallback);
        continue;
      }
      throw new Error(`Unresolved CSS variable reference ${call.name} in ${label} token ${owner}`);
    }
  };

  for (const [name, value] of scopeMap) {
    checkResolution(name, value);
  }

  const visiting = new Set<string>();
  const visited = new Set<string>();
  const dfs = (node: string, stack: string[]) => {
    if (visited.has(node)) return;
    if (visiting.has(node)) {
      const cycleStart = stack.indexOf(node);
      throw new Error(
        `Cyclic CSS variable reference in ${label}: ${[...stack.slice(cycleStart), node].join(" -> ")}`,
      );
    }
    visiting.add(node);
    const val = scopeMap.get(node);
    if (val !== undefined) {
      const refs: string[] = [];
      collectAllVarNamesRecursive(val, refs);
      for (const ref of refs) {
        if (scopeMap.has(ref)) {
          dfs(ref, [...stack, node]);
        }
      }
    }
    visiting.delete(node);
    visited.add(node);
  };

  for (const key of scopeMap.keys()) {
    dfs(key, []);
  }
}
