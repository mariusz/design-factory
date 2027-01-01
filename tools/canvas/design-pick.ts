#!/usr/bin/env node
import { existsSync, readdirSync, readFileSync, realpathSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parse } from "yaml";
import { z } from "zod";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");

const TASK_SLUG = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

const TOKEN_NAME = /^--[a-z][\w-]*$/;

const PICK_STATUSES = ["approved", "done"] as const;

const pickRecordSchema = z
  .object({
    canvasId: z.string().trim().min(1),
    frameId: z.string().trim().min(1),
    frameVersion: z.union([z.string().trim().min(1), z.number()]),
    approvalStatus: z.string().trim().min(1),
    spec: z.string().trim().min(1),
    tokens: z.array(z.string().trim().min(1)).min(1),
    pickedWords: z.string().trim().min(1),
  })
  .strict();

const loosePickSchema = z
  .object({
    canvasId: z.string().optional(),
    frameId: z.string().optional(),
    frameVersion: z.union([z.string(), z.number()]).optional(),
    approvalStatus: z.string().optional(),
    spec: z.string().optional(),
    tokens: z.array(z.string()).optional(),
    pickedWords: z.string().optional(),
  })
  .strict();

type DesignPickContext = {
  readonly fileName: string;
  readonly root: string;
  readonly tokensCss: string;
};

const definedTokens = (tokensCss: string) =>
  new Set(
    [...tokensCss.matchAll(/(?<![\w-])(--[a-z][\w-]*)\s*:/g)].flatMap((match) =>
      match[1] === undefined ? [] : [match[1]],
    ),
  );

const isPickStatus = (value: string) => PICK_STATUSES.some((status) => status === value);

function parsePickYaml(text: string) {
  return loosePickSchema.safeParse(parse(text));
}

function designPickFindings(record: z.infer<typeof loosePickSchema>, context: DesignPickContext) {
  const findings: string[] = [];
  const slug = context.fileName.replace(/\.yaml$/, "");

  if (!context.fileName.endsWith(".yaml") || !TASK_SLUG.test(slug)) {
    findings.push(`file name must be a task slug ending in .yaml, got ${context.fileName}`);
  }

  const parsed = pickRecordSchema.safeParse(record);

  if (!parsed.success) {
    for (const issue of parsed.error.issues) {
      const field = issue.path.join(".") || "record";

      findings.push(`${field}: ${issue.message}`);
    }
  }

  const approvalStatus = record.approvalStatus ?? "";
  const spec = record.spec ?? "";
  const tokens = record.tokens ?? [];

  if (approvalStatus && !isPickStatus(approvalStatus)) {
    findings.push(`approvalStatus: ${approvalStatus} is not a pick; use approved or done`);
  }

  if (spec) {
    if (!spec.startsWith("specs/") || spec.includes("..")) {
      findings.push(`spec: ${spec} must be a path under specs/`);
    } else {
      const specsRoot = path.join(context.root, "specs");
      const target = path.join(context.root, spec);

      if (!existsSync(target)) {
        findings.push(`spec: ${spec} does not exist`);
      } else if (!statSync(target).isFile()) {
        findings.push(`spec: ${spec} must be a file under specs/`);
      } else {
        const realSpecs = realpathSync(specsRoot);
        const realTarget = realpathSync(target);

        if (!realTarget.startsWith(`${realSpecs}${path.sep}`)) {
          findings.push(`spec: ${spec} must resolve inside specs/`);
        }
      }
    }
  }

  const defined = definedTokens(context.tokensCss);

  for (const token of tokens) {
    if (!TOKEN_NAME.test(token)) {
      findings.push(`tokens: ${token} is not a CSS custom property name`);
    } else if (!defined.has(token)) {
      findings.push(`tokens: ${token} is not defined in tokens.css`);
    }
  }

  return findings;
}

export function validateDesignPickFile(
  filePath: string,
  context: { readonly root: string; readonly tokensCss: string },
) {
  const fileName = path.basename(filePath);

  let text: string;

  try {
    text = readFileSync(filePath, "utf8");
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);

    return [`${fileName}: could not be read (${message})`];
  }

  let parsedYaml: ReturnType<typeof parsePickYaml>;

  try {
    parsedYaml = parsePickYaml(text);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);

    return [`${fileName}: YAML could not be parsed (${message})`];
  }

  if (!parsedYaml.success) {
    return parsedYaml.error.issues.map((issue) => {
      const field = issue.path.join(".") || "record";

      return `${fileName}: ${field}: ${issue.message}`;
    });
  }

  return designPickFindings(parsedYaml.data, { ...context, fileName }).map(
    (finding) => `${fileName}: ${finding}`,
  );
}

export function validateDesignPickRecords(root: string, tokensCss: string) {
  const directory = path.join(root, "specs/design-picks");

  if (!existsSync(directory)) return [];

  return readdirSync(directory, { withFileTypes: true })
    .filter((entry) => entry.isFile() && !entry.name.startsWith("."))
    .flatMap((entry) =>
      validateDesignPickFile(path.join(directory, entry.name), { root, tokensCss }),
    );
}

function usage() {
  console.error("Usage: node tools/canvas/design-pick.ts <file.yaml> | --all");
}

function main() {
  const tokensCss = readFileSync(path.join(ROOT, "tokens.css"), "utf8");
  const argument = process.argv[2];

  if (argument === undefined) {
    usage();

    process.exit(2);
  }

  const findings =
    argument === "--all"
      ? validateDesignPickRecords(ROOT, tokensCss)
      : validateDesignPickFile(path.resolve(argument), { root: ROOT, tokensCss });

  if (findings.length > 0) {
    for (const finding of findings) console.error(finding);

    process.exit(1);
  }
}

const entry = process.argv[1];

const isMain =
  entry !== undefined && realpathSync(entry) === realpathSync(fileURLToPath(import.meta.url));

if (isMain) {
  main();
}
