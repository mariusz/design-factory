import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

import { splitFrontmatter } from "./frontmatter.ts";
import { validateFactory } from "./validate.ts";

const root = fileURLToPath(new URL("../..", import.meta.url));

function copyFactoryFixture(prefix = "factory-") {
  const directory = mkdtempSync(path.join(tmpdir(), prefix));

  cpSync(root, directory, {
    recursive: true,
    filter: (source) => !source.includes(`${path.sep}node_modules`),
  });

  return directory;
}

describe("factory validation", () => {
  it("accepts the committed factory files against the Open Factory schemas", () => {
    expect(validateFactory(root)).toEqual([]);
  });

  it("rejects a factory.yaml that drops schemaVersion", () => {
    const directory = copyFactoryFixture("factory-");
    const factoryPath = path.join(directory, "factory.yaml");
    const original = readFileSync(factoryPath, "utf8");

    writeFileSync(factoryPath, original.replace(/schemaVersion: "0.2.0"\n/, ""));

    expect(validateFactory(directory).join("\n")).toMatch(/schemaVersion|factory.yaml/);
  });

  it("rejects a runner that omits the Linux image", () => {
    const directory = copyFactoryFixture("factory-runner-");

    writeFileSync(
      path.join(directory, "runners/linux-gui.yaml"),
      "description: broken\nplatform:\n  os: linux\n",
    );

    expect(validateFactory(directory).join("\n")).toMatch(/linux-gui|platform|linux/);
  });

  it("rejects a dangling stage transition target", () => {
    const directory = copyFactoryFixture("factory-dangling-");
    const factoryPath = path.join(directory, "factory.yaml");
    const original = readFileSync(factoryPath, "utf8");

    writeFileSync(factoryPath, original.replace("stage: handoff", "stage: handof"));

    expect(validateFactory(directory).join("\n")).toMatch(/handof/);
  });

  it("rejects start.to targeting end", () => {
    const directory = copyFactoryFixture("factory-start-end-");
    const factoryPath = path.join(directory, "factory.yaml");
    const original = readFileSync(factoryPath, "utf8");

    writeFileSync(factoryPath, original.replace("to: design-round", "to: end"));

    expect(validateFactory(directory).join("\n")).toMatch(/start\.to.*end/);
  });

  it("rejects a worker declaring spawnableBy when a blueprint exists", () => {
    const directory = copyFactoryFixture("factory-spawnable-");
    const writerPath = path.join(directory, "workers/writer/worker.md");
    const original = readFileSync(writerPath, "utf8");

    writeFileSync(writerPath, original.replace("mcpServers: {}", "mcpServers: {}\nspawnableBy: [foreman]"));

    expect(validateFactory(directory).join("\n")).toMatch(/spawnableBy/);
  });

  it("rejects zero foremen and two foremen", () => {
    const zeroDir = copyFactoryFixture("factory-zero-foreman-");
    const zeroForemanPath = path.join(zeroDir, "workers/foreman/worker.md");

    writeFileSync(
      zeroForemanPath,
      readFileSync(zeroForemanPath, "utf8").replace("workerRole: foreman", "workerRole: implement"),
    );

    expect(validateFactory(zeroDir).join("\n")).toMatch(/expected exactly one foreman, found 0/);

    const twoDir = copyFactoryFixture("factory-two-foremen-");
    const twoWriterPath = path.join(twoDir, "workers/writer/worker.md");

    writeFileSync(
      twoWriterPath,
      readFileSync(twoWriterPath, "utf8").replace("workerRole: implement", "workerRole: foreman"),
    );

    expect(validateFactory(twoDir).join("\n")).toMatch(/expected exactly one foreman, found 2/);
  });

  it("rejects missing or parent-traversal stage prompt files", () => {
    const missingDir = copyFactoryFixture("factory-missing-prompt-");

    rmSync(path.join(missingDir, "stages/design-round.md"));
    expect(validateFactory(missingDir).join("\n")).toMatch(/stages\/design-round\.md/);

    const traversalDir = copyFactoryFixture("factory-traversal-prompt-");
    const factoryPath = path.join(traversalDir, "factory.yaml");

    writeFileSync(
      factoryPath,
      readFileSync(factoryPath, "utf8").replace(
        "file: stages/design-round.md",
        "file: ../stages/design-round.md",
      ),
    );

    expect(validateFactory(traversalDir).join("\n")).toMatch(/\.\.\/stages\/design-round\.md/);
  });

  it("rejects path-traversal runner, unknown runner, and unknown stage worker", () => {
    const traversalDir = copyFactoryFixture("factory-traversal-runner-");
    const writerPath = path.join(traversalDir, "workers/writer/worker.md");

    writeFileSync(
      writerPath,
      readFileSync(writerPath, "utf8").replace("runner: linux-standard", "runner: ../factory"),
    );
    expect(validateFactory(traversalDir).join("\n")).toMatch(/\.\.\/factory/);

    const unknownRunnerDir = copyFactoryFixture("factory-unknown-runner-");
    const factoryPath = path.join(unknownRunnerDir, "factory.yaml");

    writeFileSync(
      factoryPath,
      readFileSync(factoryPath, "utf8").replace("runner: linux-standard", "runner: missing-runner"),
    );
    expect(validateFactory(unknownRunnerDir).join("\n")).toMatch(/missing-runner/);

    const unknownWorkerDir = copyFactoryFixture("factory-unknown-worker-");
    const unknownWorkerFactoryPath = path.join(unknownWorkerDir, "factory.yaml");

    writeFileSync(
      unknownWorkerFactoryPath,
      readFileSync(unknownWorkerFactoryPath, "utf8").replace("worker: designer", "worker: ghost"),
    );
    expect(validateFactory(unknownWorkerDir).join("\n")).toMatch(/blueprint worker ghost/);
  });

  it("rejects an empty worker prompt body", () => {
    const directory = copyFactoryFixture("factory-empty-body-");
    const writerPath = path.join(directory, "workers/writer/worker.md");

    writeFileSync(
      writerPath,
      [
        "---",
        "description: Implements the picked frame.",
        "workerRole: implement",
        "runner: linux-standard",
        "mcpServers: {}",
        "---",
        "   ",
      ].join("\n"),
    );

    expect(validateFactory(directory).join("\n")).toMatch(/empty prompt/);
  });
});

describe("splitFrontmatter", () => {
  it("accepts empty frontmatter cleanly", () => {
    expect(splitFrontmatter("---\n---\nBody")).toEqual({
      frontmatter: "",
      body: "Body",
    });
  });

  it("accepts closing fence at EOF", () => {
    expect(splitFrontmatter("---\nkey: val\n---")).toEqual({
      frontmatter: "key: val",
      body: "",
    });
  });

  it("rejects missing opening or closing fences", () => {
    expect(() => splitFrontmatter("key: val\n---\nBody")).toThrow(/must start with/);
    expect(() => splitFrontmatter("---\nkey: val\nBody")).toThrow(/missing the closing/);
  });
});
