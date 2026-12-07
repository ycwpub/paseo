import type {
  AlertTaskBusinessProgress,
  AlertTroubleshooterTask,
} from "@getpaseo/protocol/messages";
import path from "node:path";
import { isDeepStrictEqual } from "node:util";
import { pathToFileURL } from "node:url";
import {
  InvestigationResultSchema as BambooResult,
  SopSummaryResultSchema,
} from "./bamboo-agent-artifact-store.js";
import {
  InvestigationResultSchema as ArgosResult,
  ReviewResultSchema as ArgosReview,
} from "./argos-agent-artifact-store.js";
import { BambooReviewResultSchema } from "./bamboo-review-result.js";
import { bambooRunnerAuditSchemas } from "./bamboo-agent-runner.js";
import { argosRunnerAuditSchemas } from "./argos-agent-runner.js";
import { buildBambooTaskRunReport } from "./bamboo-run-report.js";
import { buildArgosTaskRunReport } from "./argos-run-report.js";
import {
  digest,
  object,
  originalProgressArtifacts,
  originalPublicationTitle,
  publishedWikiUrl,
  type JsonObject,
  type ProgressPlugin,
} from "./alert-task-progress-artifacts.js";
import {
  argosEvidenceCategoriesValid,
  notificationVerified,
  recordedNextAction,
  bambooSopPhysicalVerified,
  validationAliasesAgree,
  recordedFinalConsistent,
  bambooRecordedEvidenceValid,
  argosOriginalPreReviewValid,
} from "./alert-task-progress-contracts.js";
import { resolveBambooAlertRunnerPath } from "./bamboo-troubleshooter-document-publisher.js";
import { reviewCoverageBlockers } from "./alert-task-review-contracts.js";

type Phase = AlertTaskBusinessProgress["phases"][number];
const PHASES = [
  "evidence",
  "publish_readback",
  "review",
  "business_writeback",
  "notification",
  "final_verification",
] as const;
type Artifacts = NonNullable<Awaited<ReturnType<typeof originalProgressArtifacts>>>;

function phase(name: Phase["phase"], status: Phase["status"], reason: Phase["reason"]): Phase {
  return { phase: name, status, reason, evidence: [] };
}
function verdict(name: Phase["phase"], success: boolean, reason: Phase["reason"]): Phase {
  return phase(name, success ? "succeeded" : "failed", success ? reason : "recorded_failure");
}
function providedBindingsMatch(value: JsonObject, item: JsonObject) {
  return ["result_id", "rule_id", "record_id", "parent_wiki_token", "target_space_id"].every(
    (key) => value[key] === undefined || value[key] === item[key],
  );
}

async function operation(a: Artifacts, key: string, files: string[]) {
  const entry = a.receipts?.operations[key];
  return (
    entry?.complete === true &&
    Object.keys(entry.hashes).length === files.length &&
    files.every((file) => Object.hasOwn(entry.hashes, file)) &&
    (await a.reader.matches(entry.hashes, files))
  );
}

function publicationTargetMatches(
  plugin: ProgressPlugin,
  a: Artifacts,
  audit: JsonObject,
  result: JsonObject,
  url: string,
) {
  const node = audit.wiki_node_token ?? audit.wiki_token ?? audit.__wiki_node_token;
  const resultUrl = result.feishu_doc_url ?? result.ai_result;
  const title = originalPublicationTitle(a.item, plugin, result);
  if (
    audit.success !== true ||
    !(plugin === "argos"
      ? ["created", "updated"].includes(String(audit.doc_archive_status))
      : audit.doc_archive_status === "succeeded") ||
    !["created", "updated"].includes(String(audit.doc_write_status)) ||
    ["dry_run", "dry_run_skeleton_only", "dryRunSkeletonOnly", "preview"].some((key) =>
      Boolean(audit[key]),
    ) ||
    !["result_id", "rule_id", "record_id", "parent_wiki_token", "target_space_id"].every(
      (key) => audit[key] === a.item[key],
    ) ||
    !title ||
    audit.title !== title ||
    typeof audit.doc_token !== "string" ||
    !audit.doc_token ||
    typeof node !== "string" ||
    !node ||
    url.split("/").at(-1) !== node ||
    resultUrl !== url
  )
    return false;
  return true;
}
function readbackVerified(audit: JsonObject) {
  const markdown = audit.mergedMarkdown ?? audit.merged_markdown;
  if (
    audit.readback_verified !== true ||
    typeof markdown !== "string" ||
    !markdown.trim() ||
    audit.readback_markdown_sha256 !== digest(markdown) ||
    (audit.mergedMarkdown !== undefined &&
      audit.merged_markdown !== undefined &&
      audit.mergedMarkdown !== audit.merged_markdown)
  )
    return false;
  return true;
}
async function publication(
  plugin: ProgressPlugin,
  a: Artifacts,
  audit: JsonObject,
  result: JsonObject,
): Promise<Phase> {
  if (!Object.keys(audit).length)
    return phase("publish_readback", "pending", "artifact_missing_or_invalid");
  if (audit.success === false || audit.doc_archive_status === "failed")
    return phase("publish_readback", "failed", "recorded_failure");
  const url = publishedWikiUrl(audit.feishu_doc_url ?? audit.ai_result);
  if (!url || !publicationTargetMatches(plugin, a, audit, result, url))
    return phase("publish_readback", "unknown", "recorded_binding_mismatch");
  if (!readbackVerified(audit)) return phase("publish_readback", "pending", "readback_unverified");
  if (
    plugin === "argos" &&
    (!(await operation(a, `document:${a.receipts!.round}`, [a.paths.publish])) ||
      !(await operation(a, `published-result:${a.receipts!.round}`, [a.paths.result])))
  )
    return phase("publish_readback", "unknown", "recorded_binding_mismatch");
  const value = phase("publish_readback", "succeeded", "recorded_readback_verified");
  value.evidence.push({ label: "published_document", url });
  return value;
}

function acceptedReviewer(a: Artifacts, value: JsonObject, round: unknown) {
  const accepted = a.agents.filter((agent) => agent.stage === "review" && agent.round === round);
  if (!accepted.length && a.workflow) {
    const host = object(object(object(a.state.agent_receipts)[String(a.item.result_id)]).reviewer);
    if (
      typeof host.agent_id === "string" &&
      host.review_round === round &&
      value.reviewer_agent_id === host.agent_id &&
      host.result_id === a.item.result_id &&
      host.role === "reviewer" &&
      host.claim_scope_sha256 ===
        object(object(object(a.state.claim_binding).items)[String(a.item.result_id)]).sha256
    )
      return host.agent_id;
  }
  if (
    accepted.length !== 1 ||
    (value.reviewer_agent_id !== undefined && value.reviewer_agent_id !== accepted[0]!.agentId) ||
    (value.review_round !== undefined && value.review_round !== round)
  )
    return null;
  return accepted[0]!.agentId;
}
async function hostReviewMatches(
  a: Artifacts,
  value: JsonObject,
  host: JsonObject,
  agentId: string,
  round: unknown,
) {
  const snapshot = object(await a.reader.json(a.paths.snapshot));
  let associated =
    host.state === "completed" &&
    host.delivered === true &&
    host.agent_id === agentId &&
    host.review_round === round &&
    host.review_snapshot_id === value.review_snapshot_id &&
    snapshot.review_snapshot_id === value.review_snapshot_id &&
    snapshot.review_round === round &&
    providedBindingsMatch(snapshot, a.item) &&
    Object.entries(snapshot).every(([key, entry]) => isDeepStrictEqual(value[key], entry)) &&
    value.review_snapshot_id !== undefined;
  if (value.host_receipt !== undefined && !isDeepStrictEqual(value.host_receipt, host))
    associated = false;
  if (
    value.snapshot_sha256 !== undefined &&
    !(await a.reader.matches({ [a.paths.snapshot]: value.snapshot_sha256 }, [a.paths.snapshot]))
  )
    associated = false;
  return associated;
}
function bambooReviewMatches(a: Artifacts, input: JsonObject, agentId: string, round: unknown) {
  return (
    input.version === 1 &&
    input.result_id === a.item.result_id &&
    input.round === round &&
    input.agent_id === agentId &&
    input.output_file === a.paths.review
  );
}
function argosReviewInputMatches(a: Artifacts, input: JsonObject, agentId: string, round: unknown) {
  return (
    input.version === 1 &&
    input.result_id === a.item.result_id &&
    input.round === round &&
    input.output_file === a.paths.review &&
    (input.agent_id === undefined || input.agent_id === agentId)
  );
}
async function reviewAssociated(
  plugin: ProgressPlugin,
  a: Artifacts,
  value: JsonObject,
  input: JsonObject,
  agentId: string,
  round: unknown,
) {
  const host = object(object(object(a.state.agent_receipts)[String(a.item.result_id)]).reviewer);
  let associated: boolean;
  if (
    value.review_snapshot_id !== undefined ||
    value.host_receipt !== undefined ||
    value.snapshot_sha256 !== undefined ||
    Object.keys(host).length
  )
    associated = await hostReviewMatches(a, value, host, agentId, round);
  else if (plugin === "bamboo") associated = bambooReviewMatches(a, input, agentId, round);
  else associated = await operation(a, `review:${round}`, [a.paths.review]);
  if (
    value.evidence_sha256 !== undefined &&
    !(await a.reader.matchesRecorded(value.evidence_sha256, [a.paths.result]))
  )
    associated = false;
  return associated;
}
async function preReviewValidated(plugin: ProgressPlugin, a: Artifacts) {
  if (a.workflow) return canonicalReviewValidated(a);
  const validation = await a.reader.json(a.paths.preReviewValidation);
  if (plugin === "bamboo") {
    const checked = bambooRunnerAuditSchemas.modelValidation.safeParse(validation);
    if (!checked.success || !validationAliasesAgree(checked.data)) return false;
  } else {
    const checked = argosRunnerAuditSchemas.validation.safeParse(validation);
    if (!checked.success || !argosOriginalPreReviewValid(checked.data, String(a.item.result_id)))
      return false;
    if (!(await operation(a, `pre-review:${a.receipts!.round}`, [a.paths.preReviewValidation])))
      return false;
  }
  return true;
}
async function canonicalReviewValidated(a: Artifacts) {
  const model = object(await a.reader.json(a.paths.canonicalModelValidation));
  const report = object(await a.reader.json(a.paths.canonicalReportValidation));
  if (
    model.kind !== "bamboo_model_result_validation" ||
    model.overallValid !== true ||
    report.kind !== "bamboo_report_draft_validation" ||
    report.success !== true ||
    model.result_id !== a.item.result_id ||
    report.result_id !== a.item.result_id
  )
    return false;
  for (const artifact of [model, report]) {
    const hashes = object(artifact.source_sha256);
    if (
      Object.keys(hashes).sort().join(",") !== "model_result,report,work_item" ||
      !(await a.reader.matches(
        {
          [a.paths.result]: hashes.model_result,
          [a.paths.workItems]: hashes.work_item,
          [a.paths.report]: hashes.report,
        },
        [a.paths.result, a.paths.workItems, a.paths.report],
      ))
    )
      return false;
  }
  return true;
}
async function passingReviewGates(
  plugin: ProgressPlugin,
  a: Artifacts,
  input: JsonObject,
  checkedFiles: string[],
  round: unknown,
) {
  if (
    !a.workflow &&
    (reviewCoverageBlockers(a.reviewFiles, checkedFiles).length ||
      !Array.isArray(input.checked_files) ||
      !isDeepStrictEqual(input.checked_files, a.reviewFiles))
  )
    return false;
  if (!(await preReviewValidated(plugin, a))) return false;
  if (plugin !== "argos") return true;
  const operations = [
    [round === 1 ? "investigation" : `rework:${round}`, [a.paths.report, a.paths.sopDraft]],
    ["prepare", [a.paths.prepared]],
    [`published-result:${round}`, [a.paths.result]],
    [`document:${round}`, [a.paths.publish]],
    [`sop:${round}`, [a.paths.sopSummary]],
    [`sop-total:${round}`, [a.paths.totalSop]],
    [`sop-rule:${round}`, [a.paths.sop]],
  ] as const;
  for (const [key, files] of operations) if (!(await operation(a, key, [...files]))) return false;
  return true;
}
async function reviewPhase(plugin: ProgressPlugin, a: Artifacts, raw: unknown): Promise<Phase> {
  const parsed = (plugin === "argos" ? ArgosReview : BambooReviewResultSchema).safeParse(raw);
  if (!parsed.success) return phase("review", "unknown", "artifact_missing_or_invalid");
  const value = object(parsed.data);
  const input = object(await a.reader.json(a.paths.reviewInput));
  const round = value.review_round ?? input.round ?? a.receipts?.round;
  const agentId = acceptedReviewer(a, value, round);
  if (
    !providedBindingsMatch(value, a.item) ||
    !agentId ||
    !(await reviewAssociated(plugin, a, value, input, agentId, round))
  )
    return phase("review", "unknown", "review_binding_unverified");
  // Preserve an evidenced failed verdict even when its gate is no longer available.
  if (!parsed.data.review_passed || parsed.data.blockers.length)
    return phase("review", "failed", "recorded_failure");
  if (plugin === "argos" && !argosReviewInputMatches(a, input, agentId, round))
    return phase("review", "unknown", "review_binding_unverified");
  if (a.receipts && round !== a.receipts.round)
    return phase("review", "unknown", "review_binding_unverified");
  if (!(await passingReviewGates(plugin, a, input, parsed.data.checked_files, round)))
    return phase("review", "unknown", "review_binding_unverified");
  return phase("review", "succeeded", "recorded_review_verified");
}

async function bambooSopVerified(a: Artifacts, result: JsonObject): Promise<boolean | null> {
  const parsed = bambooRunnerAuditSchemas.sop.safeParse(await a.reader.json(a.paths.sop));
  if (!parsed.success || !providedBindingsMatch(object(parsed.data), a.item)) return null;
  const sop = parsed.data;
  if (!sop.success || sop.sop_writeback_status === "failed") return false;
  if (sop.sop_writeback_status !== result.sop_writeback_status) return null;
  if (sop.sop_writeback_status === "succeeded") {
    return bambooSopPhysicalVerified(a.item, object(sop), result) ? true : null;
  }
  const summary = SopSummaryResultSchema.safeParse(await a.reader.json(a.paths.sopSummary));
  return (
    summary.success &&
    summary.data.result_id === a.item.result_id &&
    summary.data.status === "skipped" &&
    summary.data.summary === sop.sop_writeback_reason &&
    result.sop_writeback_reason === sop.sop_writeback_reason
  );
}
async function bambooClosePhases(
  a: Artifacts,
  raw: unknown,
  task: AlertTroubleshooterTask,
): Promise<[Phase, Phase]> {
  const parsed = bambooRunnerAuditSchemas.closeItem.safeParse(raw);
  const missingBusiness = phase("business_writeback", "unknown", "artifact_missing_or_invalid");
  const missingNotification = phase("notification", "unknown", "artifact_missing_or_invalid");
  if (!parsed.success) return [missingBusiness, missingNotification];
  const matches = parsed.data.results.filter(
    (item) => item.result_id === a.item.result_id && item.record_id === a.item.record_id,
  );
  if (matches.length !== 1) return [missingBusiness, missingNotification];
  const item = matches[0]!;
  const result = object(await a.reader.json(a.paths.result));
  const sop = await bambooSopVerified(a, result);
  const audit = object(await a.reader.json(a.paths.publish));
  const url = publishedWikiUrl(audit.feishu_doc_url);
  const business =
    typeof item.base_writeback_status === "string" && sop !== null
      ? verdict(
          "business_writeback",
          parsed.data.business_close.success &&
            item.base_writeback_status === "succeeded" &&
            sop &&
            Boolean(url && publicationTargetMatches("bamboo", a, audit, result, url)),
          "recorded_close_verified",
        )
      : missingBusiness;
  const notification =
    typeof item.card_update_status === "string" &&
    typeof item.notification_writeback_status === "string"
      ? verdict(
          "notification",
          parsed.data.notification_close.success &&
            notificationVerified("bamboo", item, a.item, task.messageId),
          "recorded_close_verified",
        )
      : missingNotification;
  return [business, notification];
}
async function closePhases(
  plugin: ProgressPlugin,
  a: Artifacts,
  raw: unknown,
  task: AlertTroubleshooterTask,
): Promise<[Phase, Phase]> {
  const missing = (): [Phase, Phase] => [
    phase("business_writeback", "unknown", "artifact_missing_or_invalid"),
    phase("notification", "unknown", "artifact_missing_or_invalid"),
  ];
  if (plugin === "bamboo") {
    return bambooClosePhases(a, raw, task);
  }
  const parsed = argosRunnerAuditSchemas.close.safeParse(raw);
  if (!parsed.success || !(await operation(a, "close", [a.paths.close]))) return missing();
  const entries = parsed.data.results.filter((item) => item.result_id === a.item.result_id);
  if (entries.length !== 1 || entries[0]!.record_id !== a.item.record_id) return missing();
  const entry = entries[0]!;
  if (
    [
      "status",
      "doc_archive_status",
      "sop_writeback_status",
      "total_sop_writeback_status",
      "card_update_status",
      "message_reply_status",
    ].some((key) => typeof entry[key] !== "string")
  )
    return missing();
  return [
    verdict(
      "business_writeback",
      entry.status === "succeeded" &&
        entry.doc_archive_status === "succeeded" &&
        entry.sop_writeback_status === "succeeded" &&
        entry.total_sop_writeback_status === "succeeded",
      "recorded_close_verified",
    ),
    verdict(
      "notification",
      notificationVerified(plugin, entry, a.item, task.messageId),
      "recorded_close_verified",
    ),
  ];
}

function closeValidationPassed(plugin: ProgressPlugin, a: Artifacts, validation: unknown) {
  if (plugin === "bamboo") {
    const checked = bambooRunnerAuditSchemas.validation.safeParse(validation);
    const selected = checked.success
      ? checked.data.per_result_close_readiness.filter(
          (item) => item.result_id === a.item.result_id,
        )
      : [];
    if (
      !checked.success ||
      !checked.data.success ||
      selected.length !== 1 ||
      !selected[0]!.ready_for_close ||
      selected[0]!.blockers.length !== 0 ||
      checked.data.close_ready !==
        checked.data.per_result_close_readiness.filter((entry) => entry.ready_for_close).length ||
      checked.data.close_blocked !==
        checked.data.per_result_close_readiness.filter((entry) => !entry.ready_for_close).length
    )
      return false;
  } else {
    const checked = argosRunnerAuditSchemas.validation.safeParse(validation);
    if (!checked.success || !checked.data.success) return false;
    const data = checked.data;
    const selected = data.per_result_close_readiness[String(a.item.result_id)];
    const entries = data.results.filter((entry) => entry.result_id === a.item.result_id);
    return (
      selected?.ready_for_close === true &&
      selected.blockers.length === 0 &&
      data.invalid === 0 &&
      data.total === data.valid &&
      data.total === data.results.length &&
      entries.length === 1 &&
      entries[0]!.valid !== false &&
      entries[0]!.success !== false
    );
  }
  return true;
}
async function closeValidated(plugin: ProgressPlugin, a: Artifacts) {
  return (
    closeValidationPassed(plugin, a, await a.reader.json(a.paths.validation)) &&
    (plugin !== "argos" || (await operation(a, "final-validation", [a.paths.validation])))
  );
}
async function singleCloseBound(a: Artifacts, single: JsonObject, review: JsonObject) {
  const close = object(await a.reader.json(a.paths.close));
  const entries = Array.isArray(close.results) ? close.results.map(object) : [];
  return (
    close.processed === 1 &&
    entries.length === 1 &&
    entries[0]!.result_id === a.item.result_id &&
    entries[0]!.record_id === a.item.record_id &&
    object(entries[0]!.review_audit).valid === true &&
    isDeepStrictEqual(object(entries[0]!.review_audit).review, review) &&
    close.review_round === review.review_round &&
    close.review_snapshot_id === review.review_snapshot_id &&
    close.review_sha256 === single.review_sha256
  );
}
function singleOriginalBindings(
  a: Artifacts,
  single: JsonObject,
  review: JsonObject,
  result: JsonObject,
) {
  return (
    single.kind === "bamboo_single_alert_verification" &&
    single.result_id === a.item.result_id &&
    single.result_dir === a.reader.directory &&
    ["base_token", "table_id", "record_id"].every((key) => single[key] === a.item[key]) &&
    single.ai_result === (result.feishu_doc_url ?? result.ai_result) &&
    single.review_round === review.review_round &&
    single.review_snapshot_id === review.review_snapshot_id &&
    typeof single.ready_to_report_complete === "boolean"
  );
}
async function singleFinal(a: Artifacts): Promise<Phase> {
  const single = object(await a.reader.json(a.paths.singleSummary));
  const review = object(await a.reader.json(a.paths.review));
  const result = object(await a.reader.json(a.paths.result));
  const validation = await a.reader.json(a.paths.validation);
  if (
    !recordedFinalConsistent(single, a.reader.directory, a.item) ||
    !closeValidationPassed("bamboo", a, single.validation) ||
    !isDeepStrictEqual(single.validation, validation) ||
    !singleOriginalBindings(a, single, review, result) ||
    !(await singleCloseBound(a, single, review)) ||
    !(await a.reader.matches(
      { [a.paths.review]: single.review_sha256, [a.paths.close]: single.close_sha256 },
      [a.paths.review, a.paths.close],
    ))
  )
    return phase("final_verification", "unknown", "artifact_missing_or_invalid");
  if (
    object(single.business_close).success !== true ||
    object(single.notification_close).success !== true ||
    object(single.close_review_binding).success !== true ||
    !Array.isArray(single.blockers) ||
    single.blockers.length
  )
    return phase("final_verification", "pending", "prerequisites_unverified");
  return phase(
    "final_verification",
    single.status === "succeeded" && single.ready_to_report_complete ? "succeeded" : "pending",
    single.status === "succeeded" && single.ready_to_report_complete
      ? "recorded_final_verified"
      : "recorded_pending",
  );
}
async function bambooFinal(
  a: Artifacts,
  summary: unknown,
  report: unknown,
): Promise<boolean | null> {
  const s = bambooRunnerAuditSchemas.summary.safeParse(summary);
  const d = bambooRunnerAuditSchemas.summary.safeParse(await a.reader.json(a.paths.drain));
  const r = bambooRunnerAuditSchemas.report.safeParse(report);
  const c = bambooRunnerAuditSchemas.close.safeParse(await a.reader.json(a.paths.closeReady));
  if (!s.success || !d.success || !r.success || !c.success || !r.data.success) return null;
  if (
    ![summary, d.data, report, c.data].every((value) =>
      recordedFinalConsistent(value, a.reader.directory, a.item),
    ) ||
    !(await bambooAggregateCloseBound(a, c.data))
  )
    return false;
  return (
    buildBambooTaskRunReport({
      summary: s.data,
      strictDrain: d.data,
      report: r.data,
      close: c.data,
    }).readyToReportComplete === true
  );
}
async function bambooAggregateCloseBound(a: Artifacts, close: JsonObject) {
  const original = await a.reader.json(a.paths.close);
  const validation = await a.reader.json(a.paths.validation);
  if (
    close.success !== true ||
    close.ready_count !== 1 ||
    close.skipped_count !== 0 ||
    !Array.isArray(close.close_results) ||
    close.close_results.length !== 1 ||
    !isDeepStrictEqual(close.close_results[0], original)
  )
    return false;
  const perResult = object(close.close_results[0]);
  const entries = Array.isArray(perResult.results) ? perResult.results.map(object) : [];
  if (
    perResult.success !== true ||
    object(perResult.business_close).success !== true ||
    object(perResult.notification_close).success !== true ||
    entries.length !== 1 ||
    entries[0]!.result_id !== a.item.result_id ||
    entries[0]!.record_id !== a.item.record_id
  )
    return false;
  if (
    a.workflow ||
    ["kind", "ready_result_ids", "skipped_result_ids", "validation"].some(
      (key) => close[key] !== undefined,
    )
  ) {
    return (
      close.kind === "bamboo_alert_close_ready_work_items" &&
      close.result_dir === a.reader.directory &&
      isDeepStrictEqual(close.ready_result_ids, [a.item.result_id]) &&
      isDeepStrictEqual(close.skipped_result_ids, []) &&
      isDeepStrictEqual(close.validation, validation)
    );
  }
  return true;
}
function argosFinal(
  a: Artifacts,
  summary: unknown,
  report: unknown,
  close: unknown,
): boolean | null {
  const s = argosRunnerAuditSchemas.summary.safeParse(summary);
  const r = argosRunnerAuditSchemas.report.safeParse(report);
  const c = argosRunnerAuditSchemas.close.safeParse(close);
  if (!s.success || !r.success || !c.success || !r.data.success) return null;
  if (
    !c.data.success ||
    c.data.closed !== 1 ||
    c.data.skipped !== 0 ||
    c.data.results.length !== 1 ||
    c.data.results[0]!.result_id !== a.item.result_id ||
    c.data.results[0]!.record_id !== a.item.record_id
  )
    return false;
  if (
    ![summary, report].every((value) => recordedFinalConsistent(value, a.reader.directory, a.item))
  )
    return false;
  return (
    buildArgosTaskRunReport({ summary: s.data, report: r.data, close: c.data })
      .readyToReportComplete === true
  );
}
async function finalPhase(
  plugin: ProgressPlugin,
  a: Artifacts,
  close: unknown,
  prerequisites: Phase[],
): Promise<Phase> {
  if (prerequisites.some((p) => p.status !== "succeeded") || !(await closeValidated(plugin, a)))
    return phase("final_verification", "pending", "prerequisites_unverified");
  if (a.workflow?.mode === "single") return singleFinal(a);
  const summary = await a.reader.json(a.paths.summary);
  const report = await a.reader.json(a.paths.runReport);
  if (
    plugin === "argos" &&
    (!(await operation(a, "close", [a.paths.close])) ||
      !(await operation(a, "summary", [a.paths.summary])) ||
      !(await operation(a, "report", [a.paths.runReport])))
  )
    return phase("final_verification", "unknown", "artifact_missing_or_invalid");
  const ready =
    plugin === "bamboo"
      ? await bambooFinal(a, summary, report)
      : argosFinal(a, summary, report, close);
  if (ready === null) return phase("final_verification", "unknown", "artifact_missing_or_invalid");
  return phase(
    "final_verification",
    ready ? "succeeded" : "pending",
    ready ? "recorded_final_verified" : "recorded_pending",
  );
}

interface BambooWorkflow {
  isAllowedBambooAttributionResult(value: unknown): boolean;
  normalizeAuthoritativeSampleCount(
    input: JsonObject,
    options?: { inspectedAuthority?: unknown; declaredModel?: JsonObject },
  ): JsonObject;
}
function bambooAuthority(workflow: BambooWorkflow, item: JsonObject, result?: JsonObject) {
  const inspect = object(item.inspect_result || item.inspectResult);
  return workflow.normalizeAuthoritativeSampleCount(
    {
      ...object(inspect.result),
      ...inspect,
      ...(item.task_result_num != null ? { base_task_result_num: item.task_result_num } : {}),
      ...(item.taskResultNum != null ? { baseTaskResultNum: item.taskResultNum } : {}),
      cardTaskResultNum:
        item.card_task_result_num ?? item.cardTaskResultNum ?? object(item.extra).task_result_num,
    },
    {
      inspectedAuthority:
        item.sample_count_authority ||
        object(inspect.sample_count_consistency).sample_count_authority,
      declaredModel: result,
    },
  );
}
function originalPreparedInspect(a: Artifacts, prepared: JsonObject) {
  const inspect = object(prepared.inspect_result || prepared.inspectResult);
  const raw = object(
    [inspect.result, inspect.data, inspect].find(
      (value) => value && typeof value === "object" && !Array.isArray(value),
    ),
  );
  const detail = raw !== inspect || raw.id != null;
  const ids = [
    prepared.result_id,
    inspect.resultId,
    ...(raw !== inspect ? [inspect.result_id] : []),
    raw.id,
    raw.resultId,
    ...(!detail ? [raw.result_id] : []),
  ].filter((value) => value != null);
  const rules = [
    prepared.rule_id,
    inspect.rules_id,
    inspect.rule_id,
    raw.rules_id,
    raw.rule_id,
  ].filter((value) => value != null);
  if (
    !Object.keys(inspect).length ||
    !ids.length ||
    ids.some((id) => String(id) !== String(a.item.result_id)) ||
    !a.item.rule_id ||
    !rules.length ||
    rules.some((rule) => String(rule) !== String(a.item.rule_id)) ||
    (detail && raw.result_id != null && raw.id == null) ||
    prepared.requires_material_read === true ||
    inspect.requires_material_read === true
  )
    return null;
  return { inspect, raw };
}
function bambooMaterialSources(item: JsonObject) {
  const sources = object(item.sample_count_authority).sources;
  return Array.isArray(sources)
    ? sources
        .map(object)
        .filter(
          (source) => source.material_file !== undefined || source.material_sha256 !== undefined,
        )
    : [];
}
async function bambooMaterialBound(a: Artifacts, result: JsonObject, hash: string) {
  const materialSources = bambooMaterialSources(result);
  const file = a.paths.canonicalPreparedData;
  if (materialSources.length)
    return (
      materialSources.every(
        (source) =>
          source.material_file ===
            path.relative(a.reader.directory, file).split(path.sep).join("/") &&
          source.material_sha256 === hash,
      ) && (await a.reader.matches({ [file]: hash }, [file]))
    );
  // Normalization can deduplicate tagged sources. The original review then owns the byte binding.
  const review = object(await a.reader.json(a.paths.review));
  const round = review.review_round;
  const agentId = acceptedReviewer(a, review, round);
  const snapshot = object(await a.reader.json(a.paths.snapshot));
  return Boolean(
    agentId &&
    review.review_snapshot_id &&
    (await hostReviewMatches(
      a,
      review,
      object(object(object(a.state.agent_receipts)[String(a.item.result_id)]).reviewer),
      agentId,
      round,
    )) &&
    (await a.reader.matchesRecorded(review.evidence_sha256, [a.paths.result, file], {
      [file]: hash,
    })) &&
    (snapshot.evidence_sha256 === undefined ||
      (await a.reader.matchesRecorded(snapshot.evidence_sha256, [a.paths.result, file], {
        [file]: hash,
      }))),
  );
}
async function bambooPreparedItem(
  a: Artifacts,
  result: JsonObject,
  workflow: BambooWorkflow,
): Promise<JsonObject | null> {
  const bytes = await a.reader.bytes(a.paths.canonicalPreparedData);
  if (!bytes)
    return bambooMaterialSources(a.item).length || bambooMaterialSources(result).length
      ? null
      : a.item;
  let prepared: JsonObject;
  try {
    prepared = object(JSON.parse(bytes.toString("utf8")));
  } catch {
    return null;
  }
  const saved = originalPreparedInspect(a, prepared);
  if (!saved || !(await bambooMaterialBound(a, result, digest(bytes)))) return null;
  const current = bambooAuthority(workflow, a.item);
  const authority = workflow.normalizeAuthoritativeSampleCount(
    { ...saved.raw, ...saved.inspect },
    {
      inspectedAuthority:
        object(saved.inspect.sample_count_consistency).sample_count_authority ||
        object(prepared.work_item).sample_count_authority,
    },
  );
  const sources = [...(Array.isArray(current.sources) ? current.sources : [])];
  for (const source of Array.isArray(authority.sources) ? authority.sources : []) {
    sources.push({
      ...object(source),
      material_file: path
        .relative(a.reader.directory, a.paths.canonicalPreparedData)
        .split(path.sep)
        .join("/"),
      material_sha256: digest(bytes),
    });
  }
  const inspect = object(a.item.inspect_result || a.item.inspectResult);
  return {
    ...a.item,
    inspect_result: Object.keys(inspect).length ? inspect : saved.inspect,
    sample_count_authority: workflow.normalizeAuthoritativeSampleCount(
      {},
      { inspectedAuthority: { sources } },
    ),
  };
}
async function bambooEvidenceAdmissible(a: Artifacts, result: JsonObject) {
  // Load only the producer's pure workflow helpers, never its executable runner.
  const workflow = (await import(
    pathToFileURL(
      path.join(path.dirname(await resolveBambooAlertRunnerPath()), "bamboo-alert-workflow.mjs"),
    ).href
  )) as BambooWorkflow;
  if (!workflow.isAllowedBambooAttributionResult(result.attribution_result)) return false;
  const item = await bambooPreparedItem(a, result, workflow);
  if (!item) return false;
  const authority = bambooAuthority(
    workflow,
    {
      ...item,
      inspect_result:
        item.inspectResult || item.inspect_result || result.inspect_result || result.inspectResult,
    },
    result,
  );
  if (!isDeepStrictEqual(authority, result.sample_count_authority)) return false;
  const file = a.workflow ? a.paths.canonicalModelValidation : a.paths.preReviewValidation;
  const proof = object(await a.reader.json(file));
  const workItemFile = a.workflow ? a.paths.workItems : a.paths.workItem;
  if (!a.workflow && !isDeepStrictEqual(await a.reader.json(workItemFile), a.item)) return false;
  const hashes = object(proof.source_sha256);
  return (
    proof.result_id === a.item.result_id &&
    Object.keys(hashes).sort().join(",") === "model_result,report,work_item" &&
    (await a.reader.matches(
      {
        [a.paths.result]: hashes.model_result,
        [workItemFile]: hashes.work_item,
        [a.paths.report]: hashes.report,
      },
      [a.paths.result, workItemFile, a.paths.report],
    )) &&
    bambooRecordedEvidenceValid(result, proof)
  );
}
async function evidencePhase(
  plugin: ProgressPlugin,
  a: Artifacts,
  task: AlertTroubleshooterTask,
  result: unknown,
): Promise<Phase> {
  const parsed = (plugin === "bamboo" ? BambooResult : ArgosResult).safeParse(result);
  if (
    !parsed.success ||
    parsed.data.result_id !== task.resultId ||
    !providedBindingsMatch(object(result), a.item) ||
    (parsed.data.status === "succeeded" &&
      !(plugin === "argos"
        ? argosEvidenceCategoriesValid(object(result))
        : await bambooEvidenceAdmissible(a, object(result))))
  )
    return phase("evidence", "unknown", "artifact_missing_or_invalid");
  if (
    plugin === "argos" &&
    parsed.data.status === "succeeded" &&
    !(await operation(a, `published-result:${a.receipts!.round}`, [a.paths.result]))
  )
    return phase("evidence", "unknown", "artifact_missing_or_invalid");
  return phase(
    "evidence",
    parsed.data.status === "succeeded" ? "succeeded" : "pending",
    parsed.data.status === "succeeded" ? "recorded_evidence_verified" : "recorded_pending",
  );
}
async function investigationCompleted(
  a: Artifacts,
  task: AlertTroubleshooterTask,
  evidence: Phase,
) {
  const round = a.receipts?.round ?? 1;
  return (
    evidence.status !== "unknown" &&
    (await operation(a, round === 1 ? "investigation" : `rework:${round}`, [
      a.paths.report,
      a.paths.sopDraft,
    ])) &&
    a.agents.some(
      (agent) =>
        agent.stage === "investigation" && agent.round === 1 && agent.agentId === task.agentId,
    )
  );
}
async function localEvidence(a: Artifacts, task: AlertTroubleshooterTask, phases: Phase[]) {
  const localRefs = [
    ["evidence", "investigation_result", a.paths.result],
    ["review", "review_receipt", a.paths.review],
    ["business_writeback", "close_receipt", a.paths.close],
    ["notification", "close_receipt", a.paths.close],
    [
      "final_verification",
      "final_report",
      a.workflow?.mode === "single" ? a.paths.singleSummary : a.paths.runReport,
    ],
  ] as const;
  for (const [name, label, file] of localRefs) {
    const target = phases.find((p) => p.phase === name)!;
    const relativePath = path.relative(task.originalResources!.workspaceCwd!, file);
    if (
      target.status !== "unknown" &&
      task.originalResources?.workspaceId &&
      relativePath &&
      !relativePath.startsWith("..") &&
      !path.isAbsolute(relativePath) &&
      (await a.reader.bytes(file))
    )
      target.evidence.push({
        label,
        workspaceId: task.originalResources.workspaceId,
        relativePath,
      });
  }
}

export async function projectAlertTaskBusinessProgress(
  plugin: ProgressPlugin,
  task: AlertTroubleshooterTask,
): Promise<AlertTaskBusinessProgress> {
  const output: AlertTaskBusinessProgress = {
    taskId: task.id,
    taskExecutionState: task.status,
    agentExecutionState: "unknown",
    phases: PHASES.map((name) => phase(name, "unknown", "original_binding_unknown")),
    blocker: "evidence",
    nextAction: "verify_original_binding",
  };
  try {
    const a = await originalProgressArtifacts(plugin, task);
    if (!a) return output;
    const result = await a.reader.json(a.paths.result);
    const evidence = await evidencePhase(plugin, a, task, result);
    if (await investigationCompleted(a, task, evidence)) output.agentExecutionState = "completed";
    const close = await a.reader.json(a.paths.close);
    const phases: Phase[] = [
      evidence,
      await publication(plugin, a, object(await a.reader.json(a.paths.publish)), object(result)),
      await reviewPhase(plugin, a, await a.reader.json(a.paths.review)),
      ...(await closePhases(plugin, a, close, task)),
    ];
    phases.push(await finalPhase(plugin, a, close, phases));
    output.phases = phases;
    await localEvidence(a, task, phases);
    output.blocker = phases.find((p) => p.status !== "succeeded")?.phase ?? null;
    const summary = object(await a.reader.json(a.paths.summary));
    output.nextAction = output.blocker
      ? (recordedNextAction(a.state.next_action) ??
        recordedNextAction(summary.next_action) ??
        "verify_original_receipts")
      : "none";
    return output;
  } catch {
    return output;
  }
}
