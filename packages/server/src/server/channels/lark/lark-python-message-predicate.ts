import {
  evaluateLarkPythonPredicate,
  type LarkPythonPredicateOptions,
} from "./lark-python-predicate.js";

export interface LarkPythonMessagePredicateOptions extends LarkPythonPredicateOptions {
  message?: Record<string, unknown> | null;
  messageText?: string;
}

export const LARK_PYTHON_MESSAGE_CONTEXT = [
  "_paseo_input = json.loads(value)",
  "value = _paseo_input['value']",
  "message = _paseo_input['message']",
  "message_text = _paseo_input['message_text']",
  "message_content = message.get('content')",
  "if 'content' not in message:",
  "    _paseo_body = message.get('body')",
  "    if isinstance(_paseo_body, dict):",
  "        message_content = _paseo_body.get('content')",
  "if isinstance(message_content, str):",
  "    try:",
  "        message_content = json.loads(message_content)",
  "    except ValueError:",
  "        message_content = {}",
  "if not isinstance(message_content, dict):",
  "    message_content = {}",
].join("\n");

/** Adds message context through stdin while retaining the existing execution boundary. */
export async function evaluateLarkPythonMessagePredicate(
  script: string,
  input: string,
  options: LarkPythonMessagePredicateOptions = {},
): Promise<boolean> {
  try {
    const context = JSON.stringify({
      value: input,
      message: options.message ?? {},
      message_text: options.messageText ?? input,
    });
    return await evaluateLarkPythonPredicate(
      `${LARK_PYTHON_MESSAGE_CONTEXT}\n${script}`,
      context,
      options,
    );
  } catch (error) {
    if (options.throwOnError) throw error;
    return false;
  }
}
