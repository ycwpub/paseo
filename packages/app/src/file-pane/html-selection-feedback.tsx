import type { ReactNode } from "react";

export interface HtmlFeedbackContext {
  serverId: string;
  workspaceId: string;
  sessionKey: string | null;
  path: string;
  revision: number;
  active: boolean;
}

export function HtmlSelectionFeedback(_props: {
  html: string;
  context: HtmlFeedbackContext;
  conversationPicker?: ReactNode;
}) {
  return null;
}
