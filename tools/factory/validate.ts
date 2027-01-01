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

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function readJson(filePath: string): JsonSchema {
  const parsed: unknown = JSON.parse(readFileSync(filePath, "utf8"));
  if (!isPlainRecord(parsed)) {
    throw new Error(`Expected JSON object in ${filePath}`);
  }
  return parsed;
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
      if (isPlainRecord(item) && typeof item["stage"] === "string") {
        targets.push(item["stage"]);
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
  const rawStages = scope["stages"];
  const stagesObj = isPlainRecord(rawStages) ? rawStages : undefined;

  const declaredStages = new Set(stagesObj ? Object.keys(stagesObj) : []);

  const rawStart = scope["start"];
  if (isPlainRecord(rawStart)) {
    const startTo = rawStart["to"];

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
    if (!isPlainRecord(stageValue)) continue;

    const stagePath = `${scopePath}.stages.${stageName}`;

    for (const target of extractTransitionTargets(stageValue["to"])) {
      if (target !== "end" && !declaredStages.has(target)) {
        findings.push(
          `${stagePath}.to target "${target}" is not "end" or a declared stage in ${scopePath}.stages`,
        );
      }
    }

    if (isPlainRecord(stageValue["stages"])) {
      validateBlueprintScope(stageValue, stagePath, findings);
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
  if (!isPlainRecord(stage)) return;

  const prompt = stage["prompt"];

  if (isPlainRecord(prompt)) {
    const file = prompt["file"];

    if (typeof file === "string") files.push(file);
  }

  const nested = stage["stages"];

  if (isPlainRecord(nested)) {
    for (const child of Object.values(nested)) {
      collectStagePromptFiles(child, files);
    }
  }
}

function collectStageWorkers(stage: unknown, workers: string[]) {
  if (!isPlainRecord(stage)) return;

  if (typeof stage["worker"] === "string") workers.push(stage["worker"]);

  const nested = stage["stages"];

  if (isPlainRecord(nested)) {
    for (const child of Object.values(nested)) {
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

  const factoryRecord: Record<string, unknown> = isPlainRecord(factory) ? factory : {};
  const rawBlueprint = factoryRecord["blueprint"];
  const blueprint = isPlainRecord(rawBlueprint) ? rawBlueprint : undefined;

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
      const data: unknown = parse(frontmatter) ?? {};

      if (validateWorker !== undefined && !validateWorker(data)) {
        findings.push(
          ...formatAjvErrors(validateWorker.errors).map((item) => `workers/${name}/worker.md: ${item}`),
        );
      }

      if (body.trim().length === 0) {
        findings.push(`workers/${name}/worker.md has an empty prompt`);
      }

      const dataRecord = isPlainRecord(data) ? data : undefined;
      const role = dataRecord?.["workerRole"];

      if (role === "foreman") foremen.push(name);

      if (blueprint !== undefined && dataRecord !== undefined && "spawnableBy" in dataRecord) {
        findings.push(`workers/${name}/worker.md must not declare spawnableBy when a blueprint exists`);
      }

      const runner = dataRecord?.["runner"];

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

  const blueprintWorker = blueprint?.["worker"];
  if (typeof blueprintWorker === "string" && !foremen.includes(blueprintWorker)) {
    findings.push(`blueprint.worker ${blueprintWorker} must be the foreman`);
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

  const rawDefaults = factoryRecord["workerDefaults"];
  const defaults = isPlainRecord(rawDefaults) ? rawDefaults : undefined;
  const defaultRunner = defaults?.["runner"];

  if (typeof defaultRunner === "string" && !isValidRunner(root, defaultRunner)) {
    findings.push(`workerDefaults.runner ${defaultRunner} has no runners/${defaultRunner}.yaml`);
  }

  if (blueprint !== undefined) {
    validateBlueprintScope(blueprint, "blueprint", findings);
  }

  const blueprintStages = blueprint?.["stages"];
  if (isPlainRecord(blueprintStages)) {
    const promptFiles: string[] = [];
    const stageWorkers: string[] = [];

    if (typeof blueprintWorker === "string") stageWorkers.push(blueprintWorker);

    for (const stage of Object.values(blueprintStages)) {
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
