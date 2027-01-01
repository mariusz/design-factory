import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { parse } from "yaml";
import { z } from "zod";

export const SOURCE_MANIFEST_PATH = "design-system/source.yaml";

const FORBIDDEN_SECRET_KEYS = new Set([
  "token",
  "apikey",
  "api_key",
  "secret",
  "password",
  "passwd",
  "authorization",
  "bearer",
  "cookie",
  "credentials",
]);

const ABSOLUTE_HOST_PATH_PATTERN = /^(?:\/|[a-zA-Z]:[\\/]|\\\\|file:\/\/)/;

const COMPONENT_SLUG_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

const URI_SCHEME_PATTERN = /^[a-z][a-z0-9+.-]*:\/\//i;

function isHttpUrl(value: string): boolean {
  return /^https?:\/\//i.test(value);
}

function isAuthorityUri(value: string): boolean {
  return URI_SCHEME_PATTERN.test(value);
}

export function sanitizeProvenanceUrl(rawUrl: string): string {
  const parsed = new URL(rawUrl);
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new Error(`Unsupported URL scheme "${parsed.protocol}"; expected http: or https:`);
  }
  parsed.username = "";
  parsed.password = "";
  parsed.search = "";
  parsed.hash = "";
  return parsed.toString().replace(/\/$/, "");
}

function containsBasicAuthCredential(value: string): boolean {
  for (const match of value.matchAll(/\bbasic\s+([^\s]+)/gi)) {
    const token = match[1];
    if (token === undefined) continue;
    if (token.includes(":")) return true;
    if (token.length >= 4 && token.length % 4 === 0 && /^[A-Za-z0-9+/]+={0,2}$/.test(token)) {
      const decoded = Buffer.from(token, "base64").toString("utf8");
      if (/^[^\0-\x1f\x7f:]+:[^\0-\x1f\x7f]*$/.test(decoded)) {
        return true;
      }
    }
  }
  return false;
}

function validateSafeProvenanceString(value: string, ctx: z.RefinementCtx, fieldPath: string): void {
  if (/[\0\r\n]/.test(value)) {
    ctx.addIssue({
      code: "custom",
      message: `${fieldPath} must be a single-line string without control characters`,
    });
    return;
  }

  if (
    /\bauthorization\s*:/i.test(value) ||
    /\bbearer\s+\S+/i.test(value) ||
    containsBasicAuthCredential(value) ||
    /(?:^|[\s;])(?:x-figma-token|api[_-]?key|access[_-]?token|secret|password)\s*[:=]/i.test(value)
  ) {
    ctx.addIssue({
      code: "custom",
      message: `${fieldPath} must not contain credential or authorization header values`,
    });
    return;
  }

  if (isAuthorityUri(value)) {
    if (!isHttpUrl(value)) {
      ctx.addIssue({
        code: "custom",
        message: `${fieldPath} must use http:// or https:// when specifying a URL`,
      });
      return;
    }
    try {
      const parsed = new URL(value);
      if (parsed.username !== "" || parsed.password !== "") {
        ctx.addIssue({
          code: "custom",
          message: `${fieldPath} must not contain embedded URL credentials`,
        });
      }
      if (parsed.search !== "" || parsed.hash !== "") {
        ctx.addIssue({
          code: "custom",
          message: `${fieldPath} must not contain URL query parameters or fragments`,
        });
      }
    } catch {
      ctx.addIssue({
        code: "custom",
        message: `${fieldPath} is not a valid URL`,
      });
    }
    return;
  }

  if (ABSOLUTE_HOST_PATH_PATTERN.test(value)) {
    ctx.addIssue({
      code: "custom",
      message: `${fieldPath} must not be an absolute host path`,
    });
  }

  if (value.includes("..")) {
    ctx.addIssue({
      code: "custom",
      message: `${fieldPath} must not contain path traversal (..)`,
    });
  }

  if (value.includes("?") || value.includes("#")) {
    ctx.addIssue({
      code: "custom",
      message: `${fieldPath} must not contain query parameters or fragments`,
    });
  }
}

function assertNoForbiddenSecretKeys(
  value: unknown,
  ctx: z.RefinementCtx,
  currentPath: readonly (string | number)[] = [],
  seen: Set<object> = new Set(),
): void {
  if (value === null || typeof value !== "object") return;
  if (seen.has(value)) return;
  seen.add(value);

  if (Array.isArray(value)) {
    value.forEach((item, index) => assertNoForbiddenSecretKeys(item, ctx, [...currentPath, index], seen));
    return;
  }

  const isSlugMap =
    (currentPath.length === 2 && currentPath[0] === "library" && currentPath[1] === "components") ||
    (currentPath.length === 1 &&
      (currentPath[0] === "managedTokenRefs" ||
        currentPath[0] === "managedVariants" ||
        currentPath[0] === "storybookSlugs" ||
        currentPath[0] === "managedImplHashes" ||
        currentPath[0] === "managedScaffoldHashes"));

  for (const [key, child] of Object.entries(value)) {
    if (!isSlugMap && FORBIDDEN_SECRET_KEYS.has(key.toLowerCase())) {
      ctx.addIssue({
        code: "custom",
        path: [...currentPath, key],
        message: `credential-like key "${key}" is forbidden in ${SOURCE_MANIFEST_PATH}`,
      });
    }
    assertNoForbiddenSecretKeys(child, ctx, [...currentPath, key], seen);
  }
}

const safeRefSchema = z
  .string()
  .trim()
  .min(1)
  .superRefine((value, ctx) => validateSafeProvenanceString(value, ctx, "ref"));

const safeRepoPathSchema = z
  .string()
  .trim()
  .min(1)
  .superRefine((value, ctx) => {
    if (isAuthorityUri(value)) {
      ctx.addIssue({ code: "custom", message: "path must be repo-relative, not a URL" });
      return;
    }
    validateSafeProvenanceString(value, ctx, "path");
  });

const safeFigmaModeSchema = z
  .string()
  .trim()
  .min(1)
  .superRefine((value, ctx) => validateSafeProvenanceString(value, ctx, "figmaMode"));

const safeUpdatedAtSchema = z
  .string()
  .trim()
  .min(1)
  .superRefine((value, ctx) => validateSafeProvenanceString(value, ctx, "updatedAt"));

export const sourceProvenanceSchema = z
  .object({
    kind: z.enum(["local", "figma", "storybook", "library"]),
    ref: safeRefSchema.optional(),
    figmaMode: safeFigmaModeSchema.optional(),
    updatedAt: safeUpdatedAtSchema.optional(),
  })
  .strict();

const libraryComponentBindingSchema = z
  .object({
    importPath: z
      .string()
      .trim()
      .min(1)
      .superRefine((value, ctx) => {
        if (
          isAuthorityUri(value) ||
          ABSOLUTE_HOST_PATH_PATTERN.test(value) ||
          value.includes("..") ||
          value.includes("?") ||
          value.includes("#") ||
          /[\0\r\n]/.test(value) ||
          /<!--|-->/.test(value)
        ) {
          ctx.addIssue({
            code: "custom",
            message: "importPath must be a package specifier or safe repo-relative path",
          });
        }
      }),
    exportName: z
      .string()
      .trim()
      .min(1)
      .superRefine((value, ctx) => {
        if (/[\0\r\n]/.test(value) || /<!--|-->/.test(value)) {
          ctx.addIssue({
            code: "custom",
            message: "exportName must be a single-line identifier without HTML comment delimiters",
          });
        }
      }),
  })
  .strict();

export const NPM_PACKAGE_NAME_PATTERN =
  /^(?:@[a-z0-9-~][a-z0-9-._~]*\/)?[a-z0-9-~][a-z0-9-._~]*$/;

const safePackageNameSchema = z
  .string()
  .trim()
  .min(1)
  .superRefine((value, ctx) => {
    if (
      isAuthorityUri(value) ||
      ABSOLUTE_HOST_PATH_PATTERN.test(value) ||
      value.includes("..") ||
      value === "." ||
      !NPM_PACKAGE_NAME_PATTERN.test(value) ||
      /[\0\r\n]/.test(value) ||
      /<!--|-->/.test(value)
    ) {
      ctx.addIssue({
        code: "custom",
        message: "package must be a valid npm package name, not a relative, absolute, or traversal path",
      });
    }
  });

export const libraryBindingSchema = z
  .object({
    package: safePackageNameSchema.optional(),
    version: z.string().trim().min(1).optional(),
    path: safeRepoPathSchema.optional(),
    framework: z.string().trim().min(1).optional(),
    stylesheet: safeRefSchema.optional(),
    components: z
      .record(z.string().regex(COMPONENT_SLUG_PATTERN), libraryComponentBindingSchema)
      .optional(),
  })
  .strict()
  .superRefine((value, ctx) => {
    if (value.package === undefined && value.path === undefined) {
      ctx.addIssue({
        code: "custom",
        message: "library binding must specify either package or path",
      });
    }
  });

export const STORYBOOK_TITLE_KEY_PATTERN =
  /^[a-z0-9]+(?:-[a-z0-9]+)*(?:\/[a-z0-9]+(?:-[a-z0-9]+)*)*$/;

export const designSystemSourceSchema = z
  .object({
    schemaVersion: z.literal("1"),
    mode: z.enum(["local", "imported", "connected"]),
    tokens: sourceProvenanceSchema.optional(),
    components: sourceProvenanceSchema.optional(),
    library: libraryBindingSchema.optional(),
    managedTokenRefs: z
      .record(z.string().regex(COMPONENT_SLUG_PATTERN), z.array(z.string().trim().min(1)))
      .optional(),
    managedVariants: z
      .record(z.string().regex(COMPONENT_SLUG_PATTERN), z.array(z.string().trim().min(1)))
      .optional(),
    storybookSlugs: z
      .record(z.string().regex(STORYBOOK_TITLE_KEY_PATTERN), z.string().regex(COMPONENT_SLUG_PATTERN))
      .optional(),
    managedImplHashes: z
      .record(z.string().trim().min(1), z.string().regex(/^[a-f0-9]{64}$/))
      .optional(),
    managedScaffoldHashes: z
      .record(z.string().trim().min(1), z.string().regex(/^[a-f0-9]{64}$/))
      .optional(),
  })
  .strict()
  .superRefine((value, ctx) => {
    if (value.mode === "connected" && value.library === undefined) {
      ctx.addIssue({
        code: "custom",
        path: ["library"],
        message: "library binding is required when mode is connected",
      });
    }
  });

export type DesignSystemMode = "local" | "imported" | "connected";
export type SourceProvenance = z.infer<typeof sourceProvenanceSchema>;
export type LibraryBinding = z.infer<typeof libraryBindingSchema>;
export type DesignSystemSource = z.infer<typeof designSystemSourceSchema>;

export function parseDesignSystemSource(rawYaml: string): DesignSystemSource {
  const parsed: unknown = parse(rawYaml);

  const secretCheck = z
    .unknown()
    .superRefine((val, ctx) => assertNoForbiddenSecretKeys(val, ctx))
    .safeParse(parsed);

  if (!secretCheck.success) {
    const detail = secretCheck.error.issues
      .map((issue) => `${issue.path.join(".") || "source"}: ${issue.message}`)
      .join("; ");
    throw new Error(`Invalid ${SOURCE_MANIFEST_PATH}: ${detail}`);
  }

  const result = designSystemSourceSchema.safeParse(parsed);
  if (!result.success) {
    const detail = result.error.issues
      .map((issue) => `${issue.path.join(".") || "source"}: ${issue.message}`)
      .join("; ");
    throw new Error(`Invalid ${SOURCE_MANIFEST_PATH}: ${detail}`);
  }

  return result.data;
}

export function loadDesignSystemSource(root: string): DesignSystemSource | null {
  const manifestPath = path.join(root, SOURCE_MANIFEST_PATH);
  if (!existsSync(manifestPath)) return null;
  return parseDesignSystemSource(readFileSync(manifestPath, "utf8"));
}

export function isLocalSkeletonMode(root: string): boolean {
  const source = loadDesignSystemSource(root);
  return source === null || source.mode === "local";
}
