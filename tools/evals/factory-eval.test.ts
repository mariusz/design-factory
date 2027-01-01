import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

import { formatEvalScorecard, runFactoryEvals } from "./factory-eval.ts";

const root = fileURLToPath(new URL("../..", import.meta.url));

describe("factory proof-of-concept evals", () => {
  it("passes every end-to-end eval on the dashboard screen and design system", () => {
    const report = runFactoryEvals(root);

    expect(report.total).toBe(7);
    for (const result of report.results) {
      expect(result.passed, `${result.id}: ${result.details.join("; ")}`).toBe(true);
    }
    expect(report.allPassed).toBe(true);

    const scorecard = formatEvalScorecard(report);
    expect(scorecard).toContain("Score: 7/7 passed");
  });
});
