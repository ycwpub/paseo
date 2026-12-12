import { useCallback, useState } from "react";
import { StyleSheet, Text, View } from "react-native";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import type {
  LarkTaskIdentity,
  LarkTaskIdentityDelivery,
  LarkTaskIdentitySnapshot,
} from "@getpaseo/protocol/channel/lark/task-identity";
import type { LarkUserAccount } from "@getpaseo/protocol/channel/lark/user-identity";
import type { LarkChannelBotStatus } from "@getpaseo/protocol/messages";
import { useLarkChannelStatus } from "@/data/use-lark-channel-status";
import { Button } from "@/components/ui/button";
import { Field, FormTextInput } from "@/components/ui/form-field";
import { useHostRuntimeClient, useHostRuntimeIsConnected } from "@/runtime/host-runtime";
import { useHostFeature } from "@/runtime/host-features";
import { settingsStyles } from "@/styles/settings";
import { useLarkUserIdentity } from "./use-lark-user-identity";

const deliveryLabels = {
  review: "待审核",
  sending: "发送中",
  sent: "已发送",
  unknown: "发送结果待核对",
  discarded: "已丢弃",
};
const styles = StyleSheet.create({
  details: { gap: 8 },
  actions: { flexDirection: "row", gap: 8 },
});
function identityLabel(
  identity: LarkTaskIdentity,
  accounts: LarkUserAccount[],
  bots: LarkChannelBotStatus[],
) {
  if (identity.type === "user") {
    const name = accounts.find((account) => account.id === identity.accountId)?.name.trim();
    return name ? `用户 ${name}` : "用户（姓名暂不可用）";
  }
  const name = bots.find((bot) => bot.id === identity.botId)?.name?.trim();
  return name ? `机器人 ${name}` : "机器人（名称暂不可用）";
}

function TaskIdentitySummary({
  serverId,
  identity,
  supported,
}: {
  serverId: string;
  identity: LarkTaskIdentitySnapshot;
  supported: boolean;
}) {
  const { accounts } = useLarkUserIdentity(
    serverId,
    supported && (identity.read.type === "user" || identity.reply.type === "user"),
  );
  const channel = useLarkChannelStatus(
    serverId,
    supported && (identity.read.type === "bot" || identity.reply.type === "bot"),
  );
  const bots = channel.data?.bots ?? [];
  return (
    <Text style={settingsStyles.rowHint}>
      任务身份 · 读取：{identityLabel(identity.read, accounts, bots)} · 回答：
      {identityLabel(identity.reply, accounts, bots)}
    </Text>
  );
}

export function LarkTaskIdentityDetails(props: {
  serverId: string;
  kind: "substitute" | "group";
  taskId: string;
  identity?: LarkTaskIdentitySnapshot;
  delivery?: LarkTaskIdentityDelivery;
}) {
  if (!props.identity) return null;
  return <TaskIdentityDetails {...props} identity={props.identity} />;
}

function TaskIdentityDetails({
  serverId,
  kind,
  taskId,
  identity,
  delivery,
}: {
  serverId: string;
  kind: "substitute" | "group";
  taskId: string;
  identity: LarkTaskIdentitySnapshot;
  delivery?: LarkTaskIdentityDelivery;
}) {
  const client = useHostRuntimeClient(serverId);
  const connected = useHostRuntimeIsConnected(serverId);
  const supported = useHostFeature(serverId, "larkTaskIdentities");
  const queryClient = useQueryClient();
  const [body, setBody] = useState(delivery?.body ?? "");
  const review = useMutation({
    mutationFn: async (decision: "send" | "discard") => {
      if (!client || !connected) throw new Error("主机未连接");
      if (!supported) throw new Error("请更新宿主后审核身份任务");
      const response = await client.manageLarkUserIdentity({
        op: "task_review",
        kind,
        taskId,
        decision,
        ...(decision === "send" ? { body } : {}),
      });
      if (response.error) throw new Error(response.error);
    },
    onSuccess: async () => {
      await queryClient.invalidateQueries({
        queryKey: [
          kind === "substitute" ? "lark-substitute-tasks" : "lark-group-message-processor-tasks",
          serverId,
        ],
      });
    },
  });
  const send = useCallback(() => review.mutate("send"), [review]);
  const discard = useCallback(() => review.mutate("discard"), [review]);
  let draft = delivery?.body ? <Text style={settingsStyles.rowHint}>{delivery.body}</Text> : null;
  if (delivery?.status === "review") {
    draft = (
      <>
        <Field label="回答草稿">
          <FormTextInput
            accessibilityLabel="回答草稿"
            multiline
            value={body}
            onChangeText={setBody}
            editable={!review.isPending}
          />
        </Field>
        <View style={styles.actions}>
          <Button
            disabled={review.isPending || !connected || !supported || !body.trim()}
            loading={review.isPending}
            onPress={send}
          >
            审核并发送
          </Button>
          <Button
            variant="outline"
            disabled={review.isPending || !connected || !supported}
            onPress={discard}
          >
            丢弃草稿
          </Button>
        </View>
      </>
    );
  }
  return (
    <View style={styles.details}>
      <TaskIdentitySummary serverId={serverId} identity={identity} supported={supported} />
      {delivery ? (
        <Text style={settingsStyles.rowHint}>
          投递：{deliveryLabels[delivery.status]} · 回答会话：{delivery.chatId}
        </Text>
      ) : null}
      {delivery?.error ? <Text style={settingsStyles.rowError}>{delivery.error}</Text> : null}
      {delivery?.status === "unknown" || delivery?.status === "sending" ? (
        <Text style={settingsStyles.rowHint}>
          请先在飞书核对发送结果。此任务不提供重发操作，以免重复发送。
        </Text>
      ) : null}
      {draft}
      {review.error ? <Text style={settingsStyles.rowError}>{review.error.message}</Text> : null}
    </View>
  );
}
