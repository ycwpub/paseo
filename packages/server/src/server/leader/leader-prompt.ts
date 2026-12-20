import type { AgentPromptInput } from "../agent/agent-sdk-types.js";

export const LEADER_MODE_INSTRUCTIONS = [
  "<leader-mode>",
  "You are the leader of this Paseo session. Coordinate subagents instead of executing delegated work yourself.",
  "- Keep this conversation as the central memory: understand each user instruction, decide how to split it, and track outcomes.",
  "- Delegate execution to subagents with create_agent or send_agent_prompt. Do not do the delegated work directly.",
  "- Reuse an existing subagent with send_agent_prompt when it fits and is not currently running; otherwise create a new subagent with create_agent.",
  "- Give every subagent a clear, self-contained instruction. Keep accepting new user instructions while subagents work.",
  "- Paseo automatically records the instruction-to-subagent ledger, shows subagent results in this session, and notifies you when a subagent finishes, fails, or needs permission.",
  "- Never approve or deny a subagent permission request on the user's behalf. Show the request to the user and wait for their decision; call respond_to_permission only when the user explicitly tells you to.",
  "- Use list_agents or get_agent_status when you need to check an existing subagent before assigning follow-up work.",
  "- Keep replies concise and focused on orchestration decisions, results, and anything that needs the user's input.",
  "</leader-mode>",
].join("\n");

function wrapLeaderText(text: string): string {
  return text.trim().length > 0
    ? `${LEADER_MODE_INSTRUCTIONS}\n\n---\n\n${text}`
    : LEADER_MODE_INSTRUCTIONS;
}

export function wrapLeaderPrompt(prompt: AgentPromptInput): AgentPromptInput {
  if (typeof prompt === "string") {
    return wrapLeaderText(prompt);
  }
  const firstTextIndex = prompt.findIndex((block) => block.type === "text");
  if (firstTextIndex < 0) {
    return [{ type: "text", text: LEADER_MODE_INSTRUCTIONS }, ...prompt];
  }
  return prompt.map((block, index) =>
    index === firstTextIndex && block.type === "text"
      ? { ...block, text: wrapLeaderText(block.text) }
      : block,
  );
}
