import type {
  AskToolRequest,
  RacpInputRequest,
  RacpItemSummary,
  RacpPermissionMode,
  RacpPlanningState,
  RacpSessionStatus,
  RacpTurn,
} from "@pi-desktop/shared";
import type { Principal } from "./ports.js";

export type TurnRecord = RacpTurn & {
  /** A queued input consumed by another turn cannot be canceled retroactively. */
  deliveredIntoTurnId?: string;
  /** This input is being delivered or awaits its durable transcript acknowledgement. */
  deliveryPending?: boolean;
  /** Runtime accepted promoted input; queue removal awaits transcript durability. */
  deliveryObserved?: boolean;
  /** Target turn has ended the user message; persistence acknowledgement may follow. */
  deliveryFinished?: boolean;
  deliveryTurnId?: string;
  /** The runtime's own turn id when it differs from the RACP id (queued turns). */
  runtimeTurnId?: string;
  principalSubject?: string;
  /** Caller allowed to deliver this promoted input into the active turn. */
  priorityPrincipal?: Pick<Principal, "subject" | "pairedDevice">;
};

/** What the Agent Host keeps in memory for one session it has seen. */
export type SessionState = {
  id: string;
  revision: number;
  status: RacpSessionStatus;
  planningState: RacpPlanningState;
  permissionMode: RacpPermissionMode;
  activeTurnId?: string;
  turns: Map<string, TurnRecord>;
  activeItems: Map<string, RacpItemSummary>;
  pendingInputs: Map<string, { request: RacpInputRequest; original: AskToolRequest }>;
  /** True while at least one remote subscriber is attached. */
  remoteSubscribers: number;
};

export function createSessionState(id: string): SessionState {
  return {
    id,
    revision: 0,
    status: "idle",
    planningState: "inactive",
    permissionMode: "ask",
    turns: new Map(),
    activeItems: new Map(),
    pendingInputs: new Map(),
    remoteSubscribers: 0,
  };
}
