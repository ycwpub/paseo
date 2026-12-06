import type { TFunction } from "i18next";
import { currentAddProjectHost, type AddProjectFlowState } from "./model";

/** Only locally identified failures are translated; host messages remain verbatim. */
export function addProjectProblem(state: AddProjectFlowState, t: TFunction): string | null {
  const { submission } = state;
  if (submission.status === "failed" && submission.tab === state.tab) {
    return submission.localError
      ? t(`addProjectFlow.errors.${submission.localError}`)
      : submission.message;
  }
  const host = currentAddProjectHost(state);
  return host?.online === false ? t("addProjectFlow.offline", { host: host.label }) : null;
}
