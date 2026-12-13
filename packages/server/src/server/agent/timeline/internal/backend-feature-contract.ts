import type { MaybePromise, TimelineScope as BackendTimelineScope } from "./backend.js";
import type { ProjectedTimelineRow } from "../../timeline-projection.js";
import type { AgentTurnChangesSnapshot } from "../../agent-sdk-types.js";
export type TimelineTurnChanges = AgentTurnChangesSnapshot;

declare module "./backend.js" {
  interface AgentTimelineBackend {
    stampTurnChanges(
      scope: BackendTimelineScope,
      turnChanges: AgentTurnChangesSnapshot,
      options?: { turnId?: string },
    ): MaybePromise<ProjectedTimelineRow | null>;
    /** Visible message text only, without restoring a provider session. Missing scopes return []. */
    readSearchTexts(scope: BackendTimelineScope): MaybePromise<string[]>;
  }
}
