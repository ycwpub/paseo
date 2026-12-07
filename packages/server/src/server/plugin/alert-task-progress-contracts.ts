import type { AlertTaskBusinessProgress } from "@getpaseo/protocol/messages";
import { isDeepStrictEqual } from "node:util";
import type { ArgosResultDirectoryValidation } from "./argos-agent-runner.js";
import { argosPreReviewBlockers } from "./alert-task-review-contracts.js";
import {
  digest,
  object,
  publishedWikiUrl,
  type JsonObject,
  type ProgressPlugin,
} from "./alert-task-progress-values.js";

export function argosOriginalPreReviewValid(
  validation: ArgosResultDirectoryValidation,
  resultId: string,
) {
  const entries = validation.results;
  const selected = validation.per_result_close_readiness[resultId];
  if (
    validation.kind !== "argos_alarm_validate_result_dir" ||
    validation.total !== 1 ||
    entries.length !== 1 ||
    entries[0]!.result_id !== resultId ||
    entries[0]!.result_file_seen !== true ||
    Object.keys(validation.per_result_close_readiness).length !== 1 ||
    !selected ||
    argosPreReviewBlockers(validation, resultId).length
  )
    return false;
  const entry = entries[0]!;
  const missingReview = isDeepStrictEqual(selected.blockers, ["missing_review_audit"]);
  const valid = !missingReview;
  const agreement = [
    [validation.success, valid],
    [validation.valid, Number(valid)],
    [validation.invalid, Number(!valid)],
    [entry.overall_valid, valid],
    [selected.ready_for_close, valid],
  ];
  if (
    !agreement.every(([actual, expected]) => actual === expected) ||
    !isDeepStrictEqual(entry.close_readiness, selected) ||
    !Array.isArray(entry.blockers)
  )
    return false;
  return (
    isDeepStrictEqual(
      entry.blockers.map((blocker) => object(blocker).code),
      selected.blockers,
    ) &&
    (valid || object(entry.blockers[0]).severity === "hard_fail") &&
    (entry.valid === undefined || entry.valid === valid) &&
    (entry.success === undefined || entry.success === valid)
  );
}

export function bambooSopPhysicalVerified(item: JsonObject, audit: JsonObject, result: JsonObject) {
  const root = publishedWikiUrl(item.troubleshooting_sop_doc);
  const url = publishedWikiUrl(audit.sop_doc_url);
  const name = item.task_name ?? item.taskName;
  const targetSpace = item.sop_target_space_id;
  if (
    ["dry_run", "preview", "dry_run_skeleton_only", "dryRunSkeletonOnly"].some((key) =>
      Boolean(audit[key]),
    )
  )
    return false;
  if (
    !root ||
    !url ||
    typeof name !== "string" ||
    !name.trim() ||
    (audit.rule_id ?? object(audit.sop_update_summary).rule_id) !== item.rule_id ||
    audit.troubleshooting_sop_doc !== root ||
    audit.sop_title !== `${item.rule_id}:${name.trim()}排查sop`
  )
    return false;
  const physical = [
    [audit.sop_doc_archive_status, "succeeded"],
    [audit.sop_parent_wiki_token, root.split("/").at(-1)],
    [audit.sop_wiki_node_token, url.split("/").at(-1)],
    [url, result.sop_doc_url ?? result.rule_sop_doc_url],
    [audit.sop_revision_contract, undefined],
    [Boolean(item.sop_revision_review_required), false],
  ];
  return (
    physical.every(([actual, expected]) => actual === expected) &&
    ["created", "updated"].includes(String(audit.sop_doc_write_status)) &&
    typeof audit.sop_doc_token === "string" &&
    Boolean(audit.sop_doc_token.trim()) &&
    typeof audit.sop_target_space_id === "string" &&
    Boolean(audit.sop_target_space_id.trim()) &&
    (targetSpace === undefined || targetSpace === audit.sop_target_space_id)
  );
}
export function validationAliasesAgree(value: unknown): boolean {
  const record = object(value);
  return (
    (record.overallValid === true || record.overall_valid === true) &&
    (record.overallValid === undefined || record.overallValid === true) &&
    (record.overall_valid === undefined || record.overall_valid === true)
  );
}
export function recordedFinalConsistent(value: unknown, directory: string, item: JsonObject) {
  const record = object(value);
  const layers = [
    record,
    object(record.final_drain),
    object(record.business_close),
    object(record.notification_close),
  ];
  if (record.result_dir !== undefined && record.result_dir !== directory) return false;
  if (
    ["result_id", "record_id", "base_token", "table_id"].some(
      (key) => record[key] !== undefined && record[key] !== item[key],
    )
  )
    return false;
  return layers.every(
    (layer) =>
      layer.success !== false &&
      layer.ready_to_report_complete !== false &&
      ["blockers", "unfinished_records"].every(
        (key) => layer[key] === undefined || (Array.isArray(layer[key]) && layer[key].length === 0),
      ),
  );
}

function stableJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableJson).join(",")}]`;
  if (value && typeof value === "object") {
    const record = object(value);
    return `{${Object.keys(record)
      .filter((key) => record[key] !== undefined)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${stableJson(record[key])}`)
      .join(",")}}`;
  }
  return JSON.stringify(value);
}
export function originalClaimHash(item: JsonObject) {
  const extra = object(item.extra);
  const rawDetail =
    item.alarm_record_detail_id ??
    item.alarmRecordDetailId ??
    object(item.fields).alarm_record_detail_id ??
    extra.alarm_record_detail_id ??
    extra.alarm_detail_id;
  const detail =
    typeof rawDetail === "number" || typeof rawDetail === "string" ? String(rawDetail).trim() : "";
  return digest(
    stableJson({
      result_id: item.result_id,
      rule_id: item.rule_id,
      record_id: item.record_id,
      base_token: item.base_token,
      table_id: item.table_id,
      parent_wiki_token: item.parent_wiki_token,
      target_space_id: item.target_space_id,
      alarm_record_detail_id: /^[1-9]\d*$/u.test(detail) ? detail : "",
      message_id: sourceMessageId(item),
      ai_session_id: item.ai_session_id,
      processing_started_at: item.processing_started_at,
      claim_writeback_status: item.claim_writeback_status,
    }),
  );
}
export function sourceMessageId(item: JsonObject): string {
  const extra = object(item.extra);
  return (
    [item.message_id, item.messageId, extra.message_id, extra.source_message_id]
      .find((value): value is string => typeof value === "string" && Boolean(value.trim()))
      ?.trim() ?? ""
  );
}
function category(value: unknown): string {
  if (typeof value !== "string") return "";
  const text = value
    .trim()
    .toLowerCase()
    .replace(/[\s-]+/gu, "_");
  for (const [pattern, name] of [
    [/argos|rca/u, "argos_rca"],
    [/metric|grafana|监控|指标/u, "metric"],
    [/log|日志/u, "log"],
    [/trace|链路/u, "trace"],
    [/change|deploy|发布|变更/u, "change"],
    [/dependency|acl|downstream|下游|依赖/u, "dependency"],
    [/config|配置/u, "config"],
  ] as const)
    if (pattern.test(text)) return name;
  return text;
}
export function argosEvidenceCategoriesValid(result: JsonObject): boolean {
  // Fixed producer attribution set; importing the executable runner is not admissible here.
  if (
    ![
      "[有效告警]消费积压-机房波动",
      "[有效告警]消费积压-消费能力不足",
      "[有效告警]上游流量波动",
      "[有效告警]下游依赖异常",
      "[无效告警]规则不合理",
      "[无效告警]通知频次不合理",
      "[待确认]证据不足",
      "[失败]排查基础设施失败",
    ].includes(String(result.attribution_result ?? "").trim())
  )
    return false;
  const raw = Array.isArray(result.evidence_items)
    ? result.evidence_items
    : result.investigation_evidence;
  if (!Array.isArray(raw)) return false;
  const categories = new Set(
    raw
      .map(object)
      .filter(
        (item) =>
          Boolean(String(item.source || item.tool || item.type || "").trim()) &&
          Boolean(
            String(
              item.summary ||
                item.evidence ||
                item.current_state ||
                item.snapshot_state ||
                item.detail ||
                "",
            ).trim(),
          ),
      )
      .map((item) => category(item.category || item.type || item.source || item.tool))
      .filter(Boolean),
  );
  if ((!categories.has("argos_rca") && !categories.has("metric")) || categories.size < 2)
    return false;
  const attribution = String(result.attribution_result ?? "").toLowerCase();
  return (
    (!/下游|dependency|依赖|acl|authorization|auth/u.test(attribution) ||
      ["dependency", "log", "trace"].some((name) => categories.has(name))) &&
    (!/消费积压|consumer|lag/u.test(attribution) ||
      ["metric", "log"].some((name) => categories.has(name)))
  );
}

function bambooRecordedProofMatches(result: JsonObject, validation: JsonObject) {
  const l2 = object(validation.l2Semantics);
  const proof = object(l2.investigationEvidence);
  const authority = object(l2.sampleCountAuthority);
  if (
    validation.kind !== "bamboo_model_result_validation" ||
    validation.version !== "hardened.v1" ||
    !validationAliasesAgree(validation) ||
    l2.valid !== true ||
    proof.valid !== true ||
    !isDeepStrictEqual(authority, result.sample_count_authority) ||
    (l2.investigation_evidence !== undefined &&
      !isDeepStrictEqual(l2.investigation_evidence, proof)) ||
    (l2.sample_count_authority !== undefined &&
      !isDeepStrictEqual(l2.sample_count_authority, authority)) ||
    [l2, proof].some((layer) =>
      ["hardFailCodes", "hard_fail_codes"].some(
        (key) => layer[key] !== undefined && (!Array.isArray(layer[key]) || layer[key].length > 0),
      ),
    )
  )
    return false;
  return true;
}
function bambooPointCheckValid(value: unknown) {
  const check = object(value);
  const fields = [
    ["object_type", "objectType", "entity_type", "entityType", "biz_type", "bizType"],
    ["object_id", "objectId", "entity_id", "entityId", "biz_id", "bizId"],
    ["tool", "rpc", "command", "query_tool", "queryTool", "psm"],
    [
      "current_state",
      "currentState",
      "current_status",
      "currentStatus",
      "online_state",
      "onlineState",
    ],
    [
      "snapshot_state",
      "snapshotState",
      "snapshot_status",
      "snapshotStatus",
      "bamboo_state",
      "bambooState",
    ],
    ["evidence", "result", "observation", "conclusion"],
  ].map((keys) =>
    keys.map((key) => check[key]).find((field) => field !== null && field !== undefined),
  );
  const meaningful = (field: unknown) =>
    field !== null && field !== undefined && Boolean(String(field).trim());
  return fields.slice(0, 3).every(meaningful) && fields.slice(3).some(meaningful);
}
export function bambooRecordedEvidenceValid(result: JsonObject, validation: JsonObject) {
  if (!bambooRecordedProofMatches(result, validation)) return false;
  const l2 = object(validation.l2Semantics);
  const proof = object(l2.investigationEvidence);
  const checks = Array.isArray(result.sample_checks) ? result.sample_checks : [];
  const authority = object(l2.sampleCountAuthority);
  const effective =
    Number(authority.authoritativeSamples) > 0 ||
    (Array.isArray(authority.positiveSources) && authority.positiveSources.length > 0);
  if (!checks.every(bambooPointCheckValid) || (effective && checks.length === 0)) return false;
  const ruleText = [
    result.ai_summary || result.summary,
    result.rule_evidence,
    result.ruleEvidence,
    result.sql_summary,
    result.sqlSummary,
    result.task_sql,
    result.taskSql,
    result.diff_reason,
    result.diffReason,
  ]
    .filter(Boolean)
    .map(String)
    .join("\n");
  const items = Array.isArray(result.evidence_items) ? result.evidence_items : [];
  const rule =
    /SQL|规则|rule_id|task_sql|diff_reason|false_reason|TQS-\d+|NoPrivilegeException|Table not found|表不存在|字段不存在|权限|样本字段|create_date|after_sale|ledger|settle/iu.test(
      ruleText,
    ) || items.some((item) => /rule|sql|bamboo|sample|规则|样本/iu.test(JSON.stringify(item)));
  return (
    !effective ||
    (rule &&
      object(proof.evidenceCategories).hasRuleEvidence === true &&
      object(proof.evidenceCategories).hasOnlineEvidence === true &&
      object(proof.sampleChecks).valid === true &&
      object(proof.sampleGroupCoverage).valid === true)
  );
}

const UNSUPPORTED_ARGOS_CARD =
  "Argos card update is unsupported without a controlled update-card interface; generic messages.patch can only update cards sent by the same app.";
export function notificationVerified(
  plugin: ProgressPlugin,
  item: JsonObject,
  source: JsonObject,
  taskMessageId: string | null,
) {
  const messageRequired = Boolean(taskMessageId || sourceMessageId(source));
  const message =
    item.message_reply_status === "succeeded" ||
    (!messageRequired &&
      item.message_reply_status === "skipped" &&
      (plugin === "bamboo"
        ? item.message_reply_required === false
        : item.message_reply_reason === "extra.message_id empty"));
  if (plugin === "bamboo")
    return (
      message &&
      item.notification_writeback_status === "succeeded" &&
      (item.card_update_status === "succeeded" ||
        (item.card_update_status === "not_required" &&
          typeof item.card_update_reason === "string" &&
          Boolean(item.card_update_reason.trim())))
    );
  const preflight = object(item.notification_preflight);
  const attribution = object(preflight.attribution);
  const card =
    item.card_update_status === "succeeded" ||
    (item.card_update_status === "skipped" &&
      item.card_update_reason === UNSUPPORTED_ARGOS_CARD &&
      item.notification_complete === true &&
      object(preflight.card).required === false &&
      (attribution.required === false ||
        (attribution.required === true && item.attribution_writeback_status === "succeeded")));
  return card && message;
}

const ACTIONS = [
  "dispatch_required",
  "inspect_host_agent",
  "publish_required",
  "publication_required",
  "merge_published_result_required",
  "review_required",
  "business_rework_required",
  "result_ready_to_close",
  "close_repair_required",
  "notification_repair_required",
  "verify_single_alert_required",
  "final_drain_required",
  "scope_confirmation_required",
  "handoff_required",
] as const;
export function recordedNextAction(value: unknown): AlertTaskBusinessProgress["nextAction"] | null {
  return ACTIONS.find((action) => action === value) ?? null;
}
