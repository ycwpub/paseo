import { i18n } from "@/i18n/i18next";
import type { TFunction } from "i18next";
import type { AgentOptionControl } from "@getpaseo/protocol/agent-types";

interface ControlLabelInput {
  id: string;
  label?: string | null;
}

const modeLabels: Readonly<Record<string, string>> = {
  plan: "plan",
  planmode: "planMode",
  default: "default",
  defaultpermissions: "defaultPermissions",
  alwaysask: "alwaysAsk",
  ask: "ask",
  acceptedits: "acceptEdits",
  acceptfileedits: "acceptFileEdits",
  auto: "auto",
  automode: "autoMode",
  autoreview: "autoReview",
  bypass: "bypass",
  bypasspermissions: "bypassPermissions",
  dontask: "dontAsk",
  fullaccess: "fullAccess",
  agent: "agent",
  build: "build",
  allowall: "allowAll",
  writeapproval: "writeApproval",
  readonly: "readOnly",
  autonomous: "autonomous",
  chat: "chat",
  code: "code",
  edit: "edit",
  loadtest: "loadTest",
  approvaltest: "approvalTest",
};

const thinkingLabels: Readonly<Record<string, string>> = {
  off: "off",
  none: "none",
  disabled: "disabled",
  enabled: "enabled",
  on: "on",
  minimal: "minimal",
  low: "low",
  medium: "medium",
  high: "high",
  xhigh: "extraHigh",
  extrahigh: "extraHigh",
  max: "max",
  auto: "auto",
  default: "default",
  think: "think",
  thinkhard: "thinkHard",
};

const featureLabels: Readonly<Record<string, string>> = {
  fast: "fast",
  fastmode: "fastMode",
  speed: "speed",
  normal: "normal",
  standard: "standard",
  default: "default",
  plan: "plan",
  agent: "agent",
  autoaccept: "autoAccept",
  websearch: "webSearch",
  on: "on",
  off: "off",
  enabled: "enabled",
  disabled: "disabled",
};

const featureTooltips: Readonly<Record<string, string>> = {
  "Toggle fast mode": "toggleFast",
  "Toggle plan mode": "togglePlan",
  "Select speed": "selectSpeed",
  "Auto accept permission prompts": "autoAccept",
  "Select Copilot agent": "selectCopilotAgent",
  "Select Cursor fast mode": "selectCursorFast",
  "Use a Copilot custom agent profile": "copilotProfile",
};

const controlDescriptions: Readonly<Record<string, string>> = {
  "Edit files and run commands with Codex's default approval flow.": "codexDefault",
  "Same workspace-write permissions as Default, but eligible `on-request` approvals are routed through the auto-reviewer subagent.":
    "codexAutoReview",
  "Edit files, run commands, and access the network without additional prompts.": "fullAccess",
  "Choose processing speed. Faster tiers increase usage.": "speed",
  "Switch Codex into planning-only collaboration mode": "codexPlan",
};

export function formatAgentControlDescription(
  text: string | undefined,
  t: TFunction = i18n.t,
): string | undefined {
  if (text === undefined) return undefined;
  const key = controlDescriptions[text];
  return key ? t(`agentControls.runtimeDescriptions.${key}`) : text;
}

function translateControlLabel(
  rawLabel: string,
  labels: Readonly<Record<string, string>>,
  t: TFunction,
): string {
  const compactLabel = rawLabel.replace(/[\s_-]+/g, "").toLowerCase();
  const key = labels[compactLabel];
  return key ? t(`agentControls.runtimeLabels.${key}`) : rawLabel;
}

export function formatAgentModeLabel(mode: ControlLabelInput, t: TFunction = i18n.t): string {
  const rawLabel = (mode.label ?? mode.id).trim();
  return translateControlLabel(rawLabel, modeLabels, t);
}

export function formatThinkingOptionLabel(
  option: ControlLabelInput,
  t: TFunction = i18n.t,
): string {
  const rawLabel = (option.label ?? option.id).trim();
  // Some providers append an effort budget. Translate the level, not the budget.
  const detailedLevel = /^(xhigh|extra[\s_-]+high)(\s+\([^)]*\))$/i.exec(rawLabel);
  if (detailedLevel) {
    return `${t("agentControls.runtimeLabels.extraHigh")}${detailedLevel[2]}`;
  }
  return translateControlLabel(rawLabel, thinkingLabels, t);
}

function translateFeatureText(text: string | undefined, t: TFunction): string | undefined {
  if (text === undefined) return undefined;
  const key = featureTooltips[text];
  return key ? t(`agentControls.runtimeTooltips.${key}`) : text;
}

export function formatAgentOptionControl(
  control: AgentOptionControl,
  t: TFunction = i18n.t,
): AgentOptionControl {
  const translated = {
    label: translateControlLabel(control.label, featureLabels, t),
    tooltip: translateFeatureText(control.tooltip, t),
    description: formatAgentControlDescription(translateFeatureText(control.description, t), t),
  };
  if (control.type === "toggle") return { ...control, ...translated };
  return {
    ...control,
    ...translated,
    choices: control.choices.map((choice) => ({
      ...choice,
      label: translateControlLabel(choice.label, featureLabels, t),
    })),
  };
}
