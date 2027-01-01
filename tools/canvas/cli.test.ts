import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

import { isLocalSkeletonMode } from "../design-system/source.ts";

const root = fileURLToPath(new URL("../..", import.meta.url));
const localSkeleton = isLocalSkeletonMode(root);

const run = (script: string, args: string[]) =>
  spawnSync(process.execPath, ["--experimental-strip-types", script, ...args], {
    cwd: root,
    encoding: "utf8",
  });

describe("canvas CLIs", () => {
  it.runIf(localSkeleton)("exits 0 on the clean frame and 1 on the slop frame", () => {
    const clean = run("tools/canvas/frame-lint.ts", [
      "--html",
      "tools/canvas/fixtures/frame-lint/clean.html",
      "--inspect",
      "tools/canvas/fixtures/frame-lint/clean.inspect.json",
    ]);
    const slop = run("tools/canvas/frame-lint.ts", [
      "--html",
      "tools/canvas/fixtures/frame-lint/slop.html",
      "--inspect",
      "tools/canvas/fixtures/frame-lint/slop.inspect.json",
    ]);

    expect(clean.status).toBe(0);
    expect(slop.status).toBe(1);
    expect(slop.stdout).toMatch(/Inter/);
  });

  it.runIf(localSkeleton)("exits 0 on the example pick and 1 on the malformed pick", () => {
    const example = run("tools/canvas/design-pick.ts", ["specs/design-picks/example.yaml"]);
    const malformed = run("tools/canvas/design-pick.ts", [
      "tools/canvas/fixtures/design-picks/malformed.yaml",
    ]);

    expect(example.status).toBe(0);
    expect(malformed.status).toBe(1);
    expect(malformed.stderr).toMatch(/draft|approvalStatus/);
  });
});
