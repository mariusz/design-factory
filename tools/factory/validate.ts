#!/usr/bin/env node
import { existsSync, readdirSync, readFileSync, realpathSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Ajv2020 } from "ajv/dist/2020.js";
import { parse } from "yaml";

import { splitFrontmatter } from "./frontmatter.ts";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");

const SCHEMA_DIR = path.join(ROOT, "vendor/open-factory-spec/schemas");

type JsonSchema = Record<string, unknown>;

function readJson(filePath: string): JsonSchema {
  return JSON.parse(readFileSync(filePath, "utf8")) as JsonSchema;
}

function loadAjv() {
  const ajv = new Ajv2020({
    allErrors: true,
    strict: false,
    validateSchema: false,
  });

  for (const fileName of readdirSync(SCHEMA_DIR)) {
    if (!fileName.endsWith(".schema.json")) continue;

    ajv.addSchema(readJson(path.join(SCHEMA_DIR, fileName)), fileName);
  }

  return ajv;
}

function formatAjvErrors(errors: { instancePath?: string; message?: string }[] | null | undefined) {
  return (errors ?? []).map((error) => `${error.instancePath || "/"} ${error.message ?? "invalid"}`);
}

const RUNNER_NAME_PATTERN = /^[a-z0-9][a-z0-9-]*$/;

function isInsideDirectory(baseRealPath: string, targetRealPath: string): boolean {
  const relative = path.relative(baseRealPath, targetRealPath);

  return relative !== "" && !relative.startsWith("..") && !path.isAbsolute(relative);
}

function isContainedRegularFile(baseDir: string, candidatePath: string): boolean {
  try {
    const baseReal = realpathSync(baseDir);
    const targetReal = realpathSync(candidatePath);

    return isInsideDirectory(baseReal, targetReal) && statSync(targetReal).isFile();
  } catch {
    return false;
  }
}

function isValidRunner(root: string, runner: string): boolean {
  if (!RUNNER_NAME_PATTERN.test(runner)) return false;

  const runnersDir = path.join(root, "runners");

  return isContainedRegularFile(runnersDir, path.join(runnersDir, `${runner}.yaml`));
}

function extractTransitionTargets(to: unknown): string[] {
  if (typeof to === "string") return [to];

  if (Array.isArray(to)) {
    const targets: string[] = [];

    for (const item of to) {
      if (
        item !== null &&
        typeof item === "object" &&
        typeof (item as { stage?: unknown }).stage === "string"
      ) {
        targets.push((item as { stage: string }).stage);
      }
    }

    return targets;
  }

  return [];
}

function validateBlueprintScope(
  scope: Record<string, unknown>,
  scopePath: string,
  findings: string[],
) {
  const stagesObj =
    scope.stages !== null && typeof scope.stages === "object" && !Array.isArray(scope.stages)
      ? (scope.stages as Record<string, unknown>)
      : undefined;

  const declaredStages = new Set(stagesObj ? Object.keys(stagesObj) : []);

  if (scope.start !== null && typeof scope.start === "object") {
    const startTo = (scope.start as { to?: unknown }).to;

    for (const target of extractTransitionTargets(startTo)) {
      if (target === "end" || !declaredStages.has(target)) {
        findings.push(
          `${scopePath}.start.to target "${target}" must be a declared stage in ${scopePath}.stages`,
        );
      }
    }
  }

  if (stagesObj === undefined) return;

  for (const [stageName, stageValue] of Object.entries(stagesObj)) {
    if (stageValue === null || typeof stageValue !== "object") continue;

    const stageRecord = stageValue as Record<string, unknown>;
    const stagePath = `${scopePath}.stages.${stageName}`;

    for (const target of extractTransitionTargets(stageRecord.to)) {
      if (target !== "end" && !declaredStages.has(target)) {
        findings.push(
          `${stagePath}.to target "${target}" is not "end" or a declared stage in ${scopePath}.stages`,
        );
      }
    }

    if (stageRecord.stages !== null && typeof stageRecord.stages === "object") {
      validateBlueprintScope(stageRecord, stagePath, findings);
    }
  }
}

function listWorkerDirs(root: string) {
  const workersRoot = path.join(root, "workers");

  if (!existsSync(workersRoot)) return [];

  return readdirSync(workersRoot).filter((name) =>
    statSync(path.join(workersRoot, name)).isDirectory(),
  );
}

function collectStagePromptFiles(stage: unknown, files: string[]) {
  if (stage === null || typeof stage !== "object") return;

  const record = stage as Record<string, unknown>;
  const prompt = record.prompt;

  if (prompt !== null && typeof prompt === "object" && "file" in prompt) {
    const file = (prompt as { file?: unknown }).file;

    if (typeof file === "string") files.push(file);
  }

  const nested = record.stages;

  if (nested !== null && typeof nested === "object") {
    for (const child of Object.values(nested as Record<string, unknown>)) {
      collectStagePromptFiles(child, files);
    }
  }
}

function collectStageWorkers(stage: unknown, workers: string[]) {
  if (stage === null || typeof stage !== "object") return;

  const record = stage as Record<string, unknown>;

  if (typeof record.worker === "string") workers.push(record.worker);

  const nested = record.stages;

  if (nested !== null && typeof nested === "object") {
    for (const child of Object.values(nested as Record<string, unknown>)) {
      collectStageWorkers(child, workers);
    }
  }
}

export function validateFactory(root: string) {
  const findings: string[] = [];
  const ajv = loadAjv();
  const factoryPath = path.join(root, "factory.yaml");

  if (!existsSync(factoryPath)) {
    return ["factory.yaml is missing"];
  }

  let factory: unknown;

  try {
    factory = parse(readFileSync(factoryPath, "utf8"));
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);

    return [`factory.yaml could not be parsed (${message})`];
  }

  const validateFactoryDoc = ajv.getSchema("factory.schema.json");

  if (validateFactoryDoc === undefined) {
    return ["factory.schema.json is not loaded"];
  }

  if (!validateFactoryDoc(factory)) {
    findings.push(...formatAjvErrors(validateFactoryDoc.errors).map((item) => `factory.yaml: ${item}`));
  }

  const factoryRecord = factory !== null && typeof factory === "object" ? (factory as Record<string, unknown>) : {};
  const blueprint =
    factoryRecord.blueprint !== null && typeof factoryRecord.blueprint === "object"
      ? (factoryRecord.blueprint as Record<string, unknown>)
      : undefined;

  const workerDirs = listWorkerDirs(root);
  const validateWorker = ajv.getSchema("worker.schema.json");
  const foremen: string[] = [];

  if (validateWorker === undefined) {
    findings.push("worker.schema.json is not loaded");
  }

  for (const name of workerDirs) {
    const workerPath = path.join(root, "workers", name, "worker.md");

    if (!existsSync(workerPath)) {
      findings.push(`workers/${name}/worker.md is missing`);
      continue;
    }

    try {
      const { frontmatter, body } = splitFrontmatter(readFileSync(workerPath, "utf8"));
      const data = parse(frontmatter) ?? {};

      if (validateWorker !== undefined && !validateWorker(data)) {
        findings.push(
          ...formatAjvErrors(validateWorker.errors).map((item) => `workers/${name}/worker.md: ${item}`),
        );
      }

      if (body.trim().length === 0) {
        findings.push(`workers/${name}/worker.md has an empty prompt`);
      }

      const role =
        data !== null && typeof data === "object" ? (data as { workerRole?: unknown }).workerRole : undefined;

      if (role === "foreman") foremen.push(name);

      if (blueprint !== undefined && data !== null && typeof data === "object" && "spawnableBy" in data) {
        findings.push(`workers/${name}/worker.md must not declare spawnableBy when a blueprint exists`);
      }

      const runner =
        data !== null && typeof data === "object" ? (data as { runner?: unknown }).runner : undefined;

      if (typeof runner === "string" && !isValidRunner(root, runner)) {
        findings.push(`workers/${name}/worker.md runner ${runner} has no runners/${runner}.yaml`);
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);

      findings.push(`workers/${name}/worker.md: ${message}`);
    }
  }

  if (foremen.length !== 1) {
    findings.push(`expected exactly one foreman, found ${foremen.length}`);
  }

  if (blueprint !== undefined && typeof blueprint.worker === "string" && !foremen.includes(blueprint.worker)) {
    findings.push(`blueprint.worker ${blueprint.worker} must be the foreman`);
  }

  const runnersRoot = path.join(root, "runners");
  const validateRunner = ajv.getSchema("runner.schema.json");

  if (existsSync(runnersRoot)) {
    for (const fileName of readdirSync(runnersRoot).filter((name) => name.endsWith(".yaml"))) {
      try {
        const data = parse(readFileSync(path.join(runnersRoot, fileName), "utf8"));

        if (validateRunner !== undefined && !validateRunner(data)) {
          findings.push(
            ...formatAjvErrors(validateRunner.errors).map((item) => `runners/${fileName}: ${item}`),
          );
        }
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);

        findings.push(`runners/${fileName}: ${message}`);
      }
    }
  }

  const defaults =
    factoryRecord.workerDefaults !== null && typeof factoryRecord.workerDefaults === "object"
      ? (factoryRecord.workerDefaults as { runner?: unknown })
      : undefined;

  if (typeof defaults?.runner === "string" && !isValidRunner(root, defaults.runner)) {
    findings.push(`workerDefaults.runner ${defaults.runner} has no runners/${defaults.runner}.yaml`);
  }

  if (blueprint !== undefined) {
    validateBlueprintScope(blueprint, "blueprint", findings);
  }

  if (blueprint?.stages !== null && typeof blueprint?.stages === "object") {
    const promptFiles: string[] = [];
    const stageWorkers: string[] = [];

    if (typeof blueprint.worker === "string") stageWorkers.push(blueprint.worker);

    for (const stage of Object.values(blueprint.stages as Record<string, unknown>)) {
      collectStagePromptFiles(stage, promptFiles);
      collectStageWorkers(stage, stageWorkers);
    }

    for (const file of promptFiles) {
      if (
        file.includes("..") ||
        path.isAbsolute(file) ||
        !isContainedRegularFile(root, path.join(root, file))
      ) {
        findings.push(`blueprint prompt file ${file} is missing`);
      }
    }

    for (const worker of stageWorkers) {
      if (!workerDirs.includes(worker)) {
        findings.push(`blueprint worker ${worker} has no workers/${worker}/worker.md`);
      }
    }
  }

  return findings;
}

function main() {
  const findings = validateFactory(ROOT);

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
