import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { z } from "zod";
import { createExternalProcessEnv } from "../paseo-env.js";
import { createStringCommandShellEnv } from "../../utils/string-command-shell.js";
import {
  BambooAlertMetadataError,
  isPositiveBambooId,
  normalizeBambooTaskName,
  normalizeBambooTaskTime,
  parseBambooResultUrl,
  type BambooAlertRecordData,
} from "./bamboo-alert-record-contract.js";
import { parseBambooExtra } from "./bamboo-attribution-record.js";
export type BambooResultReader = (resultId: string) => Promise<unknown>;

interface BambooResultCommand {
  args: string[];
  cwd: string;
  env: NodeJS.ProcessEnv;
  timeoutMs: number;
}

interface BambooResultCommandOptions {
  cwd?: string;
  env?: NodeJS.ProcessEnv;
  executeCommand?: (input: BambooResultCommand) => Promise<string>;
}

const execFileAsync = promisify(execFile);

async function executeBambooResultCommand(input: BambooResultCommand): Promise<string> {
  const { stdout } = await execFileAsync("bamboo", input.args, {
    cwd: input.cwd,
    env: input.env,
    encoding: "utf8",
    timeout: input.timeoutMs,
    maxBuffer: 8 * 1024 * 1024,
  });
  return stdout;
}

export async function fetchPublicBambooResult(
  resultId: string,
  options: BambooResultCommandOptions = {},
): Promise<unknown> {
  if (!isPositiveBambooId(resultId)) {
    throw new BambooAlertMetadataError("SINGLE_ALERT_SCOPE_INVALID", "Invalid Bamboo result ID");
  }
  const executeCommand = options.executeCommand ?? executeBambooResultCommand;
  const env = createStringCommandShellEnv(createExternalProcessEnv(process.env, options.env ?? {}));
  const stdout = await executeCommand({
    args: ["rules", "result", "--id", resultId, "--json"],
    cwd: options.cwd ?? process.cwd(),
    env,
    timeoutMs: 30_000,
  });
  return JSON.parse(stdout);
}

const ResultObjectSchema = z.record(z.string(), z.unknown());

function resultObject(payload: unknown): Record<string, unknown> {
  const parsed = ResultObjectSchema.safeParse(payload);
  if (!parsed.success) {
    throw new BambooAlertMetadataError("SINGLE_ALERT_METADATA_REQUIRED", "Malformed Bamboo result");
  }
  const result = parsed.data;
  const failedIdentity = result.ok !== undefined && result.ok !== true;
  const failedHttp =
    result.status !== undefined &&
    (typeof result.status !== "number" || result.status < 200 || result.status >= 300);
  const successfulCode = result.code === 0 || (result.code === 1 && result.msg === "success");
  const failedCode = result.code !== undefined && !successfulCode;
  const failed = failedIdentity || failedHttp || failedCode;
  if (failed) {
    throw new BambooAlertMetadataError(
      "SINGLE_ALERT_METADATA_REQUIRED",
      "Bamboo result lookup failed",
    );
  }
  return result.data === undefined ? result : resultObject(result.data);
}

function metadataText(value: unknown): string {
  if (typeof value === "string") return value.trim();
  if (typeof value === "number" && Number.isSafeInteger(value)) return String(value);
  return "";
}

interface BambooResultUrlInput {
  record: BambooAlertRecordData;
  result: Record<string, unknown>;
  ruleId: string;
}

function bambooResultUrl({ record, result, ruleId }: BambooResultUrlInput): string {
  const urlValue =
    record.bambooUrl ||
    metadataText(result.bamboo_url) ||
    `https://bamboo.bytedance.net/result-manage/${ruleId}?id=${record.resultId}`;
  const scope = parseBambooResultUrl(urlValue);
  if (scope.resultId !== record.resultId || (scope.ruleId && scope.ruleId !== ruleId)) {
    throw new BambooAlertMetadataError("SINGLE_ALERT_SCOPE_INVALID", "Bamboo result URL mismatch");
  }
  const ruleType = metadataText(result.rule_type);
  if (ruleType && !scope.url.searchParams.has("rule_type")) {
    scope.url.searchParams.set("rule_type", ruleType);
  }
  return scope.url.href;
}

export function enrichBambooAlertRecord(
  record: BambooAlertRecordData,
  payload: unknown,
): BambooAlertRecordData {
  const result = resultObject(payload);
  const returnedId = metadataText(result.id);
  const ruleId = metadataText(result.rules_id ?? result.rule_id ?? record.taskId);
  const conflictingRuleAliases =
    result.rules_id !== undefined &&
    result.rule_id !== undefined &&
    metadataText(result.rules_id) !== metadataText(result.rule_id);
  const wrongResult = result.id !== undefined && returnedId !== record.resultId;
  const wrongRule = Boolean(record.taskId) && ruleId !== record.taskId;
  if (wrongResult || wrongRule || conflictingRuleAliases) {
    throw new BambooAlertMetadataError(
      "SINGLE_ALERT_SCOPE_INVALID",
      "Bamboo result or rule mismatch",
    );
  }
  const title =
    record.taskName || metadataText(result.task_name ?? result.taskName ?? result.uniq_rulesname);
  const taskName = normalizeBambooTaskName(title);
  const taskTime = normalizeBambooTaskTime(
    result.task_time ?? result.taskTime ?? result.check_time ?? record.taskTime,
  );
  if (!isPositiveBambooId(ruleId) || !taskName || !taskTime) {
    throw new BambooAlertMetadataError(
      "SINGLE_ALERT_METADATA_REQUIRED",
      "Authoritative rule_id, task_name and task_time are required",
    );
  }
  const bambooUrl = bambooResultUrl({ record, result, ruleId });
  return {
    ...record,
    taskId: ruleId,
    taskName,
    taskTime,
    bambooUrl,
    extra: JSON.stringify({
      ...parseBambooExtra(record.extra),
      bamboo_check_time: taskTime,
      rule_id: ruleId,
      rules_id: ruleId,
    }),
  };
}
