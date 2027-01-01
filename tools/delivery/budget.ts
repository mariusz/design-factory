export type VerifyFailure = "defect" | "stale" | "empty" | "infra";

export type DeliveryEvent =
  | { readonly type: "review_ready" }
  | { readonly type: "review_changes" }
  | { readonly type: "verify_pass" }
  | { readonly type: "verify_fail"; readonly reason: VerifyFailure }
  | { readonly type: "repair_done" }
  | { readonly type: "frame_changed_after_approval" }
  | { readonly type: "human_revise" }
  | { readonly type: "human_pick" }
  | { readonly type: "ship_done" };

export type DeliveryStage =
  | "human-pick"
  | "implement"
  | "review"
  | "verify"
  | "repair"
  | "ship"
  | "stopped"
  | "shipped";

export type DeliveryState = {
  readonly stage: DeliveryStage;
  readonly repairsUsed: number;
  readonly stopReason: string | null;
};

const REPAIR_BUDGET = 1;

export function startDelivery(): DeliveryState {
  return { stage: "human-pick", repairsUsed: 0, stopReason: null };
}

function stop(state: DeliveryState, reason: string): DeliveryState {
  return { ...state, stage: "stopped", stopReason: reason };
}

function goRepair(state: DeliveryState): DeliveryState {
  if (state.repairsUsed >= REPAIR_BUDGET) {
    return stop(state, "second failure after the one allowed repair");
  }

  return { ...state, stage: "repair", repairsUsed: state.repairsUsed + 1, stopReason: null };
}

export function applyDeliveryEvent(state: DeliveryState, event: DeliveryEvent): DeliveryState {
  if (state.stage === "shipped") {
    return state;
  }

  if (state.stage === "stopped") {
    return stop(state, state.stopReason ?? "run already finished");
  }

  switch (event.type) {
    case "human_revise":
      return { stage: "human-pick", repairsUsed: state.repairsUsed, stopReason: null };
    case "human_pick":
      if (state.stage !== "human-pick") {
        return stop(state, "pick is only valid at the human gate");
      }

      return { ...state, stage: "implement", stopReason: null };
    case "frame_changed_after_approval":
      return { stage: "human-pick", repairsUsed: state.repairsUsed, stopReason: null };
    case "review_ready":
      if (state.stage !== "review" && state.stage !== "implement" && state.stage !== "repair") {
        return stop(state, "review_ready is out of order");
      }

      return { ...state, stage: "verify", stopReason: null };
    case "review_changes":
      if (state.stage !== "review" && state.stage !== "implement" && state.stage !== "repair") {
        return stop(state, "review_changes is out of order");
      }

      return goRepair({ ...state, stage: "review" });
    case "verify_pass":
      if (state.stage !== "verify") return stop(state, "verify_pass is out of order");

      return { ...state, stage: "ship", stopReason: null };
    case "verify_fail":
      if (state.stage !== "verify") return stop(state, "verify_fail is out of order");

      switch (event.reason) {
        case "stale":
          return stop(state, "stale evidence");
        case "empty":
          return stop(state, "empty evidence");
        case "infra":
          return stop(state, "infrastructure failure");
        case "defect":
          return goRepair(state);
        default: {
          const exhaustive: never = event.reason;

          return stop(state, `unknown verify failure ${String(exhaustive)}`);
        }
      }
    case "repair_done":
      if (state.stage !== "repair") return stop(state, "repair_done is out of order");

      return { ...state, stage: "review", stopReason: null };
    case "ship_done":
      if (state.stage !== "ship") return stop(state, "ship_done is out of order");

      return { ...state, stage: "shipped", stopReason: null };
    default: {
      const exhaustive: never = event;

      return stop(state, `unknown event ${String(exhaustive)}`);
    }
  }
}

export function runDelivery(events: readonly DeliveryEvent[]) {
  return events.reduce(applyDeliveryEvent, startDelivery());
}
