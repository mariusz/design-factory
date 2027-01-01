import { describe, expect, it } from "vitest";

import { runDelivery } from "./budget.ts";

describe("delivery repair budget", () => {
  it("ships after a clean review and verification", () => {
    expect(
      runDelivery([
        { type: "human_pick" },
        { type: "review_ready" },
        { type: "verify_pass" },
        { type: "ship_done" },
      ]),
    ).toEqual({ stage: "shipped", repairsUsed: 0, stopReason: null });
  });

  it("allows one repair after a review failure, then ships", () => {
    expect(
      runDelivery([
        { type: "human_pick" },
        { type: "review_changes" },
        { type: "repair_done" },
        { type: "review_ready" },
        { type: "verify_pass" },
        { type: "ship_done" },
      ]),
    ).toEqual({ stage: "shipped", repairsUsed: 1, stopReason: null });
  });

  it("stops on a second failure after the one repair", () => {
    const state = runDelivery([
      { type: "human_pick" },
      { type: "review_changes" },
      { type: "repair_done" },
      { type: "review_ready" },
      { type: "verify_fail", reason: "defect" },
    ]);

    expect(state.stage).toBe("stopped");
    expect(state.repairsUsed).toBe(1);
    expect(state.stopReason).toMatch(/second failure/);
  });

  it("stops on stale, empty, or infrastructure verification failure without spending a repair", () => {
    for (const reason of ["stale", "empty", "infra"] as const) {
      const state = runDelivery([
        { type: "human_pick" },
        { type: "review_ready" },
        { type: "verify_fail", reason },
      ]);

      expect(state.stage).toBe("stopped");
      expect(state.repairsUsed).toBe(0);
    }
  });

  it("returns to the human gate when the approved frame changes, without counting a repair", () => {
    const state = runDelivery([
      { type: "human_pick" },
      { type: "review_ready" },
      { type: "frame_changed_after_approval" },
    ]);

    expect(state).toEqual({ stage: "human-pick", repairsUsed: 0, stopReason: null });
  });

  it("preserves shipped state when late events arrive after ship_done", () => {
    const state = runDelivery([
      { type: "human_pick" },
      { type: "review_ready" },
      { type: "verify_pass" },
      { type: "ship_done" },
      { type: "human_revise" },
      { type: "verify_fail", reason: "infra" },
      { type: "frame_changed_after_approval" },
    ]);

    expect(state).toEqual({ stage: "shipped", repairsUsed: 0, stopReason: null });
  });

  it("allows one repair after a verify defect, then ships", () => {
    const state = runDelivery([
      { type: "human_pick" },
      { type: "review_ready" },
      { type: "verify_fail", reason: "defect" },
      { type: "repair_done" },
      { type: "review_ready" },
      { type: "verify_pass" },
      { type: "ship_done" },
    ]);

    expect(state).toEqual({ stage: "shipped", repairsUsed: 1, stopReason: null });
  });

  it("returns to human-pick on human_revise", () => {
    const state = runDelivery([
      { type: "human_pick" },
      { type: "review_ready" },
      { type: "human_revise" },
    ]);

    expect(state).toEqual({ stage: "human-pick", repairsUsed: 0, stopReason: null });
  });

  it("stops on out-of-order events", () => {
    expect(runDelivery([{ type: "review_ready" }])).toMatchObject({
      stage: "stopped",
      stopReason: "review_ready is out of order",
    });

    expect(
      runDelivery([
        { type: "human_pick" },
        { type: "review_changes" },
        { type: "repair_done" },
        { type: "verify_pass" },
      ]),
    ).toMatchObject({
      stage: "stopped",
      stopReason: "verify_pass is out of order",
    });

    expect(
      runDelivery([{ type: "human_pick" }, { type: "review_ready" }, { type: "repair_done" }]),
    ).toMatchObject({
      stage: "stopped",
      stopReason: "repair_done is out of order",
    });

    expect(
      runDelivery([{ type: "human_pick" }, { type: "review_ready" }, { type: "ship_done" }]),
    ).toMatchObject({
      stage: "stopped",
      stopReason: "ship_done is out of order",
    });
  });
});
