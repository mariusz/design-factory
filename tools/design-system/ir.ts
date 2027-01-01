import { z } from "zod";

import {
  libraryBindingSchema,
  sourceProvenanceSchema,
  STORYBOOK_TITLE_KEY_PATTERN,
} from "./source.ts";
import {
  MODE_NAME_PATTERN,
  TOKEN_NAME_PATTERN,
  validateAssetUrls,
  validateTokenValue,
} from "./tokens.ts";

const COMPONENT_SLUG_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

export function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

const HTML_COMMENT_DELIMITER_PATTERN = /<!--|-->/;

const safeMarkdownTextSchema = z
  .string()
  .trim()
  .min(1)
  .superRefine((value, ctx) => {
    if (value.includes("\0")) {
      ctx.addIssue({
        code: "custom",
        message: "text must not contain NUL bytes",
      });
    }
    if (HTML_COMMENT_DELIMITER_PATTERN.test(value)) {
      ctx.addIssue({
        code: "custom",
        message: "text must not contain HTML comment delimiters (<!-- or -->)",
      });
    }
    const assetError = validateAssetUrls(value);
    if (assetError !== null) {
      ctx.addIssue({
        code: "custom",
        message: `text contains disallowed ${assetError}`,
      });
    }
  });

const safeSingleLineMarkdownSchema = safeMarkdownTextSchema.superRefine((value, ctx) => {
  if (/[\r\n]/.test(value)) {
    ctx.addIssue({
      code: "custom",
      message: "single-line field must not contain newlines",
    });
  }
});

const UNSAFE_HTML_PATTERN =
  /<\s*(?:script|iframe|object|embed|applet|base|meta)\b|\bon[a-z]+\s*=|javascript\s*:/i;

const safeRawHtmlSchema = z
  .string()
  .trim()
  .min(1)
  .superRefine((value, ctx) => {
    if (value.includes("\0")) {
      ctx.addIssue({ code: "custom", message: "html must not contain NUL bytes" });
    }
    if (UNSAFE_HTML_PATTERN.test(value)) {
      ctx.addIssue({
        code: "custom",
        message: "html must not contain active script tags, event handlers, or executable URLs",
      });
    }
    const assetError = validateAssetUrls(value);
    if (assetError !== null) {
      ctx.addIssue({ code: "custom", message: `html contains disallowed ${assetError}` });
    }
  });

const safeRawCssSchema = z
  .string()
  .trim()
  .min(1)
  .superRefine((value, ctx) => {
    if (value.includes("\0")) {
      ctx.addIssue({ code: "custom", message: "css must not contain NUL bytes" });
    }
    if (/@import\b/i.test(value) || /expression\s*\(/i.test(value)) {
      ctx.addIssue({
        code: "custom",
        message: "css must not contain @import or legacy expression() directives",
      });
    }
    const assetError = validateAssetUrls(value);
    if (assetError !== null) {
      ctx.addIssue({ code: "custom", message: `css contains disallowed ${assetError}` });
    }
  });

const safeTokenValueSchema = z
  .string()
  .trim()
  .min(1)
  .superRefine((value, ctx) => {
    const error = validateTokenValue(value);
    if (error !== null) {
      ctx.addIssue({ code: "custom", message: error });
    }
  });

const tokenRecordSchema = z.record(z.string().regex(TOKEN_NAME_PATTERN), safeTokenValueSchema);

const tokenRefSchema = z
  .object({
    token: z.string().regex(TOKEN_NAME_PATTERN),
    type: z.enum(["color", "dimension", "string"]),
  })
  .strict();

const safeImportSpecifierSchema = z
  .string()
  .trim()
  .min(1)
  .superRefine((value, ctx) => {
    if (
      /^[a-z][a-z0-9+.-]*:\/\//i.test(value) ||
      /^(?:\/|[a-zA-Z]:[\\/]|\\\\|file:\/\/)/.test(value) ||
      value.includes("..") ||
      value.includes("?") ||
      value.includes("#")
    ) {
      ctx.addIssue({
        code: "custom",
        message: "importPath must be a package specifier or safe repo-relative path",
      });
    }
    if (HTML_COMMENT_DELIMITER_PATTERN.test(value) || /[\0\r\n]/.test(value)) {
      ctx.addIssue({
        code: "custom",
        message: "importPath must not contain HTML comment delimiters, NUL bytes, or newlines",
      });
    }
  });

const irComponentSchema = z
  .object({
    slug: z.string().regex(COMPONENT_SLUG_PATTERN),
    title: safeSingleLineMarkdownSchema,
    description: safeMarkdownTextSchema.optional(),
    category: safeSingleLineMarkdownSchema.optional(),
    role: safeSingleLineMarkdownSchema.optional(),
    variants: z.array(safeSingleLineMarkdownSchema).optional(),
    tokenRefs: z.record(z.string().trim().min(1), tokenRefSchema).optional(),
    html: safeRawHtmlSchema.optional(),
    css: safeRawCssSchema.optional(),
    importPath: safeImportSpecifierSchema.optional(),
    exportName: safeSingleLineMarkdownSchema.optional(),
  })
  .strict();

const sourceBlockSchema = z
  .object({
    tokens: sourceProvenanceSchema.optional(),
    components: sourceProvenanceSchema.optional(),
    library: libraryBindingSchema.optional(),
    storybookSlugs: z
      .record(z.string().regex(STORYBOOK_TITLE_KEY_PATTERN), z.string().regex(COMPONENT_SLUG_PATTERN))
      .optional(),
  })
  .strict();

export const designSystemIRSchema = z
  .object({
    schemaVersion: z.literal("1"),
    mode: z.enum(["imported", "connected"]),
    source: sourceBlockSchema,
    tokens: tokenRecordSchema,
    modes: z.record(z.string().regex(MODE_NAME_PATTERN), tokenRecordSchema).optional(),
    typeFamilies: z.array(safeSingleLineMarkdownSchema),
    components: z.array(irComponentSchema),
    incompleteComponentDiscovery: z.boolean().optional(),
    warnings: z.array(z.string().trim().min(1)).optional(),
  })
  .strict()
  .superRefine((value, ctx) => {
    const seenSlugs = new Set<string>();
    for (const [index, component] of value.components.entries()) {
      if (seenSlugs.has(component.slug)) {
        ctx.addIssue({
          code: "custom",
          path: ["components", index, "slug"],
          message: `duplicate component slug "${component.slug}"`,
        });
      }
      seenSlugs.add(component.slug);
    }

    if (value.mode === "connected") {
      if (value.source.library === undefined) {
        ctx.addIssue({
          code: "custom",
          path: ["source", "library"],
          message: "source.library is required when IR mode is connected",
        });
      } else {
        const boundComponents = value.source.library.components ?? {};
        for (const [index, component] of value.components.entries()) {
          if (!Object.hasOwn(boundComponents, component.slug)) {
            ctx.addIssue({
              code: "custom",
              path: ["components", index, "slug"],
              message: `connected component "${component.slug}" must have a binding in source.library.components`,
            });
          }
        }
      }
    }
  });

export type IRComponent = z.infer<typeof irComponentSchema>;
export type DesignSystemIR = z.infer<typeof designSystemIRSchema>;

export function parseDesignSystemIR(input: unknown): DesignSystemIR {
  const result = designSystemIRSchema.safeParse(input);
  if (!result.success) {
    const detail = result.error.issues
      .map((issue) => `${issue.path.join(".") || "ir"}: ${issue.message}`)
      .join("; ");
    throw new Error(`Invalid DesignSystemIR: ${detail}`);
  }
  return result.data;
}
