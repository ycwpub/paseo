export class WecomTaskPermissionError extends Error {
  constructor() {
    super(
      "Task permissions must inherit the bot or use the same provider and mode. To change permissions, edit the bot.",
    );
  }
}

export class WecomRuleDiagnosticError extends Error {
  constructor(
    code: string,
    readonly nodeId: string,
    readonly reason: string,
  ) {
    super(code);
  }
}

/** Retain only known failure categories, never Python stderr or an AI response. */
export function wecomRuleDiagnostic(error: unknown, nodeId: string): WecomRuleDiagnosticError {
  if (error instanceof WecomRuleDiagnosticError) return error;
  let failure = error;
  for (let depth = 0; failure instanceof Error && depth < 20; depth++) {
    const match = /^Rule tree node ([^:\n]+):/.exec(failure.message);
    if (match) nodeId = match[1]!;
    if (!(failure.cause instanceof Error)) break;
    failure = failure.cause;
  }
  const message = failure instanceof Error ? failure.message : "";
  let code = "wecom_rule_failed";
  let reason = "Rule evaluation failed";
  if (message === "wecom_rule_non_boolean") {
    code = "wecom_rule_non_boolean";
    reason = "AI rule must return true or false";
  } else if (message.startsWith("Python rule failed:")) {
    code = "wecom_rule_python_failed";
    reason = "Python rule failed";
    if (
      message.includes("python rule must assign a bool to result") ||
      message.endsWith("invalid boolean output")
    ) {
      code = "wecom_rule_non_boolean";
      reason = "Python rule must assign a bool to result";
    } else if (message.includes("timed out or terminated")) {
      code = "wecom_rule_python_timeout";
      reason = "Python rule timed out or terminated";
    } else {
      const kind =
        /^Python rule failed: (SyntaxError|IndentationError|NameError|TypeError|KeyError|ValueError|AttributeError|IndexError|ZeroDivisionError|ImportError|ModuleNotFoundError|RuntimeError):/.exec(
          message,
        )?.[1];
      if (kind) reason = `Python ${kind}`;
    }
  } else if (message.startsWith("Invalid regular expression:")) {
    code = "wecom_rule_invalid_regex";
    reason = "Invalid regular expression";
  } else if (message === "wecom_rule_permission_denied") {
    code = message;
    reason = "AI rules cannot use tools";
  }
  return new WecomRuleDiagnosticError(code, nodeId, reason);
}

export function wecomAutomationError(error: unknown, secret: string | null): string {
  if (error instanceof WecomTaskPermissionError) return error.message;
  if (error instanceof WecomRuleDiagnosticError) {
    const redacted = secret ? error.nodeId.replaceAll(secret, "redacted") : error.nodeId;
    const nodeId = redacted.replace(/[^A-Za-z0-9_-]/g, "_").slice(0, 100) || "unknown";
    return `${error.message}: node=${nodeId}; reason=${error.reason}`;
  }
  return error instanceof Error && /^wecom_[a-z0-9_]+$/.test(error.message)
    ? error.message
    : "wecom_task_failed";
}
