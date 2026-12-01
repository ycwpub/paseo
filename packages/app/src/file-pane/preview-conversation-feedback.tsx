import React, { useCallback, useMemo, useState } from "react";
import type { WorkspaceTab } from "@/workspace-tabs/model";
import { HtmlSelectionFeedback, type HtmlFeedbackContext } from "./html-selection-feedback";
import { previewSessionTarget } from "./preview-session-target";

export function PreviewConversationFeedback({
  html,
  context,
  tabs,
}: {
  html: string;
  context: HtmlFeedbackContext;
  tabs: readonly WorkspaceTab[];
}) {
  const [pickedTabId, setPickedTabId] = useState("");
  const onPick = useCallback(
    (event: React.ChangeEvent<HTMLSelectElement>) => setPickedTabId(event.target.value),
    [],
  );
  const pickedSession = previewSessionTarget(tabs, pickedTabId, null);
  const sessionKey = context.sessionKey ?? pickedSession;
  const feedbackContext = useMemo(() => ({ ...context, sessionKey }), [context, sessionKey]);
  const picker = useMemo(
    () =>
      context.sessionKey ? null : (
        <select aria-label="反馈对话" value={pickedSession ? pickedTabId : ""} onChange={onPick}>
          <option value="">请选择当前 Workspace 的对话</option>
          {tabs.map((tab) => {
            const target = tab.target.kind === "agent" ? tab.target.agentId : null;
            if (!target && tab.target.kind !== "draft") return null;
            return (
              <option key={tab.tabId} value={tab.tabId}>
                {tab.target.kind === "draft" ? "新对话" : "对话"}: {target ?? tab.tabId}
              </option>
            );
          })}
        </select>
      ),
    [context.sessionKey, pickedSession, pickedTabId, onPick, tabs],
  );
  return (
    <HtmlSelectionFeedback html={html} context={feedbackContext} conversationPicker={picker} />
  );
}
