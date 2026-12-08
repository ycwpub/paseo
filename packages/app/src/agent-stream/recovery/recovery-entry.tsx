import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Text, View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { PressHighlight } from "@/components/ui/press-highlight";
import { COMPACT_CONTENT_WIDTH } from "@/constants/layout";
import type { RecoveryAction, RecoveryModel, RecoveryRestoration } from "@getpaseo/client";
import { useHostFeature } from "@/runtime/host-features";
import { useRecoveryBinding, type RecoveryBinding } from "./use-recovery-binding";

const labels = { wait: "继续等待", once: "一次性换模型", fixed: "固定模型" };
const statuses = {
  offered: "可选择",
  intent: "操作已记录，原生接受待确认",
  waiting: "继续等待中",
  accepted: "原生已接受",
  expired: "操作已过期",
  unknown: "结果未知，请手动核对",
  error: "操作失败",
};
const restorations = {
  pending: "恢复待确认",
  restored: "原模型已恢复",
  failed: "原模型恢复失败",
  lost: "恢复所有权已失效",
};
interface Receipt {
  action: RecoveryAction | null;
  operationId?: string | null;
  restoration?: RecoveryRestoration | null;
}
const finalizationError = "后续处理未完成，请手动核对；不会重复执行";
const restorationError = "恢复核验出现异常，请手动核对";
function publicAction(action: RecoveryAction): RecoveryAction {
  return {
    actionId: action.actionId,
    agentId: action.agentId,
    runtimeGeneration: action.runtimeGeneration,
    turnId: action.turnId,
    pendingToken: action.pendingToken,
    requestVersion: action.requestVersion,
    kind: action.kind,
    modelId: action.modelId,
    policy: { ...action.policy },
    expiresAt: action.expiresAt,
    status: action.status,
    ...(action.nativeTurnId ? { nativeTurnId: action.nativeTurnId } : {}),
    ...(action.error ? { error: finalizationError } : {}),
  };
}
function publicReceipt(result: Receipt): Receipt {
  return {
    action: result.action ? publicAction(result.action) : null,
    operationId: result.operationId,
    ...(result.restoration !== undefined
      ? {
          restoration: result.restoration
            ? {
                status: result.restoration.status,
                ...(result.restoration.error ? { error: restorationError } : {}),
              }
            : null,
        }
      : {}),
  };
}
interface Attempt {
  actionId: string;
  scope: string;
  expiresAt: number;
}
// Only a bounded ambiguity marker is cached. Durable operation truth belongs to the host.
const attempts = new WeakMap<object, Map<string, Attempt>>();
function attemptMap(binding: RecoveryBinding) {
  let map = attempts.get(binding.client);
  if (!map) {
    map = new Map();
    attempts.set(binding.client, map);
  }
  for (const [key, value] of map) if (Date.now() >= value.expiresAt) map.delete(key);
  return map;
}
const scope = (binding: RecoveryBinding) => JSON.stringify([binding.serverId, binding.agentId]);
const attemptKey = (binding: RecoveryBinding, actionId: string) =>
  JSON.stringify([binding.serverId, binding.agentId, actionId]);
function latestAttempt(binding: RecoveryBinding) {
  return [...attemptMap(binding).values()].findLast((attempt) => attempt.scope === scope(binding));
}
const requestOptions = (signal: AbortSignal) => ({ signal, timeout: 5000 });
interface RecoveryView {
  owner: string;
  actions: RecoveryAction[];
  models: RecoveryModel[];
  receipt: Receipt | null;
  attemptedId: string | null;
  ambiguous: boolean;
}
function validateReceipt(result: Receipt & { error?: unknown }, agentId: string, actionId: string) {
  if (result.error) throw new Error("Invalid receipt");
  if (result.action && (result.action.actionId !== actionId || result.action.agentId !== agentId))
    throw new Error("Invalid receipt");
}
function receiptView(owner: string, actionId: string, result: Receipt): RecoveryView {
  return {
    owner,
    actions: [],
    models: [],
    receipt: publicReceipt(result),
    attemptedId: actionId,
    ambiguous: !result.action,
  };
}
function isNewRequest(action: RecoveryAction, prior: RecoveryAction) {
  return (
    action.runtimeGeneration !== prior.runtimeGeneration ||
    action.turnId !== prior.turnId ||
    action.pendingToken !== prior.pendingToken ||
    action.requestVersion !== prior.requestVersion
  );
}
function isTerminal(result: Receipt) {
  const status = result.action?.status;
  return (
    status === "expired" ||
    status === "error" ||
    (status === "accepted" && result.restoration?.status !== "pending")
  );
}
function prepareAttempt(
  binding: RecoveryBinding,
  current: RecoveryView,
  selected: string | null,
  reconcile: boolean,
  allowOffers: boolean,
): string | null {
  const map = attemptMap(binding);
  if (reconcile) {
    if (!current.attemptedId) return null;
    return map.get(attemptKey(binding, current.attemptedId))?.actionId ?? null;
  }
  const action = current.actions.find((item) => item.actionId === selected);
  if (!allowOffers || !action || action.expiresAt <= Date.now()) return null;
  if (current.attemptedId || map.has(attemptKey(binding, action.actionId)) || map.size >= 128)
    return null;
  map.set(attemptKey(binding, action.actionId), {
    actionId: action.actionId,
    scope: scope(binding),
    expiresAt: Date.now() + 30 * 60_000,
  });
  return action.actionId;
}

export function RecoveryEntry({
  source,
  allowOffers,
}: {
  source?: { serverId: string; agentId: string };
  allowOffers: boolean;
}) {
  const supported = useHostFeature(source?.serverId, "confirmedRecovery");
  if (!supported || !source) return null;
  return <CurrentRecoveryEntry {...source} allowOffers={allowOffers} />;
}

function CurrentRecoveryEntry({
  serverId,
  agentId,
  allowOffers,
}: {
  serverId: string;
  agentId: string;
  allowOffers: boolean;
}) {
  const binding = useRecoveryBinding(serverId, agentId);
  const [view, setView] = useState<RecoveryView | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const operation = useRef<AbortController | null>(null);
  const readRevision = useRef(0);
  const refresh = useRef<() => void>(() => {});
  const current = binding && view?.owner === binding.key && binding.isCurrent() ? view : null;

  useEffect(() => {
    if (!binding) return;
    const controller = new AbortController();
    const abort = () => {
      controller.abort();
      operation.current?.abort();
      operation.current = null;
      readRevision.current++;
    };
    const ownerSignal = binding.signal;
    ownerSignal.addEventListener("abort", abort);
    let timer: ReturnType<typeof setTimeout> | undefined;
    const owns = () => binding.isCurrent() && !controller.signal.aborted;
    const marker = latestAttempt(binding);
    setView({
      owner: binding.key,
      actions: [],
      models: [],
      receipt: null,
      attemptedId: marker?.actionId ?? null,
      ambiguous: Boolean(marker),
    });
    setSelected(null);
    setBusy(false);
    let reading = false;
    const presentOffers = (offered: RecoveryAction[], models: RecoveryModel[]) => {
      const actions = offered
        .filter(
          (action) =>
            action.agentId === agentId &&
            action.status === "offered" &&
            action.expiresAt > Date.now() &&
            (action.kind === "wait" || models.some((model) => model.id === action.modelId)),
        )
        .map(publicAction);
      setView({
        owner: binding.key,
        actions,
        models,
        receipt: null,
        attemptedId: null,
        ambiguous: false,
      });
    };
    const readOffers = async (readOwns: () => boolean, prior?: RecoveryAction) => {
      if (!allowOffers || !readOwns()) return false;
      const offered = await binding.client.listAgentRecoveryActions(
        agentId,
        requestOptions(controller.signal),
      );
      if (!readOwns()) return false;
      if (offered.error) throw new Error("Offer unavailable");
      const fresh = prior
        ? offered.actions.filter((action) => isNewRequest(action, prior))
        : offered.actions;
      if (!fresh.length) {
        if (!prior) presentOffers([], []);
        return !prior;
      }
      if (!readOwns()) return false;
      const catalog = await binding.client.getAgentRecoveryModels(
        agentId,
        requestOptions(controller.signal),
      );
      if (!readOwns()) return false;
      if (catalog.error) throw new Error("Catalog unavailable");
      presentOffers(fresh, catalog.models);
      return true;
    };
    const readAttempt = async (attempted: Attempt, readOwns: () => boolean) => {
      if (!readOwns()) return false;
      const result = await binding.client.getAgentRecoveryAction(
        agentId,
        attempted.actionId,
        requestOptions(controller.signal),
      );
      if (!readOwns()) return false;
      validateReceipt(result, agentId, attempted.actionId);
      setView(receiptView(binding.key, attempted.actionId, result));
      if (!result.action || result.action.status === "unknown") return false;
      if (await readOffers(readOwns, result.action)) return readOwns();
      if (!readOwns()) return false;
      if (isTerminal(result)) return allowOffers;
      if (!readOwns()) return false;
      const observed = await binding.client.waitForAgentRecoveryAction(
        agentId,
        attempted.actionId,
        { ...requestOptions(controller.signal), timeoutMs: 1000 },
      );
      if (!readOwns()) return false;
      validateReceipt(observed, agentId, attempted.actionId);
      setView(receiptView(binding.key, attempted.actionId, observed));
      return Boolean(observed.action && observed.action.status !== "unknown");
    };
    const read = async () => {
      if (!owns() || reading) return;
      if (operation.current) {
        timer = setTimeout(() => {
          void read();
        }, 1500);
        return;
      }
      const revision = readRevision.current;
      const readOwns = () => owns() && revision === readRevision.current;
      reading = true;
      clearTimeout(timer);
      timer = undefined;
      let poll = false;
      try {
        const attempted = latestAttempt(binding);
        if (!readOwns()) return;
        poll = attempted ? await readAttempt(attempted, readOwns) : await readOffers(readOwns);
        if (!readOwns()) return;
      } catch {
        if (!readOwns()) return;
        setView((previous) =>
          previous?.owner === binding.key
            ? { ...previous, actions: [], ambiguous: Boolean(previous.attemptedId) }
            : previous,
        );
        poll = !latestAttempt(binding);
      } finally {
        reading = false;
        if (owns() && revision !== readRevision.current && !timer)
          timer = setTimeout(() => {
            void read();
          }, 1500);
      }
      if (owns() && poll)
        timer = setTimeout(() => {
          void read();
        }, 1500);
    };
    refresh.current = () => {
      clearTimeout(timer);
      timer = setTimeout(() => {
        void read();
      }, 1500);
    };
    void read();
    return () => {
      abort();
      ownerSignal.removeEventListener("abort", abort);
      clearTimeout(timer);
      refresh.current = () => {};
    };
  }, [binding, agentId, allowOffers]);

  const execute = useCallback(
    async (reconcile: boolean) => {
      if (!binding?.isCurrent() || !current || busy || operation.current) return;
      const actionId = prepareAttempt(binding, current, selected, reconcile, allowOffers);
      if (!actionId) return;
      const controller = new AbortController();
      operation.current = controller;
      readRevision.current++;
      const abort = () => controller.abort();
      binding.signal.addEventListener("abort", abort);
      const owns = () => binding.isCurrent() && !controller.signal.aborted;
      setBusy(true);
      setView({ ...current, actions: [], attemptedId: actionId, ambiguous: false });
      try {
        if (!owns()) return;
        const result = reconcile
          ? await binding.client.reconcileAgentRecoveryAction(
              agentId,
              actionId,
              requestOptions(controller.signal),
            )
          : await binding.client.confirmAgentRecoveryAction(
              agentId,
              actionId,
              requestOptions(controller.signal),
            );
        if (!owns()) return;
        validateReceipt(result, agentId, actionId);
        setView({
          ...current,
          actions: [],
          receipt: publicReceipt(result),
          attemptedId: actionId,
          ambiguous: !result.action,
        });
        if (
          result.action?.status !== "unknown" &&
          result.action?.status !== "expired" &&
          result.action?.status !== "error"
        )
          refresh.current();
      } catch {
        if (owns())
          setView({
            ...current,
            actions: [],
            receipt: null,
            attemptedId: actionId,
            ambiguous: true,
          });
      } finally {
        binding.signal.removeEventListener("abort", abort);
        if (operation.current === controller) operation.current = null;
        if (owns()) setBusy(false);
      }
    },
    [binding, current, busy, selected, allowOffers, agentId],
  );
  const confirm = useCallback(() => {
    void execute(false);
  }, [execute]);
  const reconcile = useCallback(() => {
    void execute(true);
  }, [execute]);
  if (!current) return null;
  return (
    <RecoveryPanel
      current={current}
      selected={selected}
      setSelected={setSelected}
      busy={busy}
      allowOffers={allowOffers}
      confirm={confirm}
      reconcile={reconcile}
    />
  );
}
const effects = {
  once: "仅本次更换，永久配置不变；结束后单独核验恢复",
  fixed: "固定选择将持久保存到模型配置",
  wait: "继续等待不更改模型配置",
};
const kinds = ["wait", "once", "fixed"] as const;
function statusText(current: RecoveryView) {
  if (current.receipt?.action) return statuses[current.receipt.action.status];
  if (current.ambiguous) return "请求结果未确认，请手动核对";
  if (current.attemptedId) return "请求处理中，尚无原生接受证明";
  return "可选择";
}
function RecoveryChoice({
  action,
  models,
  selected,
  setSelected,
}: {
  action: RecoveryAction;
  models: RecoveryModel[];
  selected: string | null;
  setSelected: (id: string) => void;
}) {
  const choose = useCallback(() => setSelected(action.actionId), [setSelected, action.actionId]);
  const checked = selected === action.actionId;
  const state = useMemo(() => ({ checked }), [checked]);
  const model = models.find((item) => item.id === action.modelId);
  return (
    <PressHighlight accessibilityRole="radio" accessibilityState={state} onPress={choose}>
      <Text style={styles.text}>
        {action.modelId ? `${model?.label} (${action.modelId})` : "保留当前模型"}
        {` · 原配置：${action.policy.modelId ?? "Provider 默认"} · ${action.policy.source}`}
      </Text>
    </PressHighlight>
  );
}
function RecoveryChoiceGroup({
  kind,
  choices,
  models,
  selected,
  setSelected,
}: {
  kind: RecoveryAction["kind"];
  choices: RecoveryAction[];
  models: RecoveryModel[];
  selected: string | null;
  setSelected: (id: string) => void;
}) {
  const available = choices.filter((action) => action.kind === kind);
  const first = available[0]?.actionId;
  const choose = useCallback(() => {
    if (first) setSelected(first);
  }, [first, setSelected]);
  if (!available.length) return null;
  return (
    <View>
      <PressHighlight accessibilityRole="button" onPress={choose}>
        <Text style={styles.text}>{labels[kind]}</Text>
      </PressHighlight>
      {available.map((action) => (
        <RecoveryChoice
          key={action.actionId}
          action={action}
          models={models}
          selected={selected}
          setSelected={setSelected}
        />
      ))}
    </View>
  );
}
function incompleteFinalization(action: RecoveryAction | null | undefined) {
  return action?.status === "accepted" && Boolean(action.error);
}
function needsReconciliation(current: RecoveryView) {
  return (
    current.ambiguous ||
    current.receipt?.action?.status === "unknown" ||
    incompleteFinalization(current.receipt?.action) ||
    Boolean(current.receipt?.restoration?.error)
  );
}
function RecoveryReceipt({ current }: { current: RecoveryView }) {
  const action = current.receipt?.action;
  const restoration = current.receipt?.restoration;
  return (
    <>
      <Text style={styles.text} accessibilityLiveRegion="polite">
        {statusText(current)}
      </Text>
      {incompleteFinalization(action) ? <Text style={styles.text}>{finalizationError}</Text> : null}
      {action ? (
        <Text style={styles.text}>
          {`${labels[action.kind]} · ${action.modelId ?? "保留当前模型"} · 原配置：${action.policy.modelId ?? "Provider 默认"} · ${action.policy.source}`}
        </Text>
      ) : null}
      {restoration ? <Text style={styles.text}>{restorations[restoration.status]}</Text> : null}
      {restoration?.error ? <Text style={styles.text}>{restorationError}</Text> : null}
    </>
  );
}
function RecoveryPanel({
  current,
  selected,
  setSelected,
  busy,
  allowOffers,
  confirm,
  reconcile,
}: {
  current: RecoveryView;
  selected: string | null;
  setSelected: (id: string) => void;
  busy: boolean;
  allowOffers: boolean;
  confirm: () => void;
  reconcile: () => void;
}) {
  if (!current || (!current.actions.length && !current.attemptedId)) return null;
  const choices = allowOffers ? current.actions : [];
  const chosen = choices.find((action) => action.actionId === selected);
  const manual = needsReconciliation(current);
  return (
    <View style={styles.panel} testID="agent-recovery">
      {choices.length > 0 ? (
        <>
          <Text style={styles.text}>当前运行恢复：请选择后确认</Text>
          {kinds.map((kind) => (
            <RecoveryChoiceGroup
              key={kind}
              kind={kind}
              choices={choices}
              models={current.models}
              selected={selected}
              setSelected={setSelected}
            />
          ))}
          <Text style={styles.text}>{effects[chosen?.kind ?? "wait"]}</Text>
          <PressHighlight accessibilityRole="button" disabled={!chosen || busy} onPress={confirm}>
            <Text style={styles.text}>确认恢复操作</Text>
          </PressHighlight>
        </>
      ) : null}
      <RecoveryReceipt current={current} />
      {manual ? (
        <PressHighlight accessibilityRole="button" disabled={busy} onPress={reconcile}>
          <Text style={styles.text}>手动核对</Text>
        </PressHighlight>
      ) : null}
    </View>
  );
}
const styles = StyleSheet.create((theme) => ({
  panel: {
    gap: theme.spacing[2],
    paddingBottom: theme.spacing[4],
    paddingHorizontal: theme.spacing[2],
    width: "100%",
    maxWidth: COMPACT_CONTENT_WIDTH,
    alignSelf: "center",
  },
  text: { color: theme.colors.foreground, fontSize: theme.fontSize.sm },
}));
