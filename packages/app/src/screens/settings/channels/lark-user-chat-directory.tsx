/* oxlint-disable react-perf/jsx-no-new-function-as-prop -- Per-row copy actions bind the current chat. */
import { useEffect, useRef, useState } from "react";
import { Text, View } from "react-native";
import * as Clipboard from "expo-clipboard";
import type {
  LarkUserChat,
  LarkUserIdentityAction,
  LarkUserIdentityResponse,
} from "@getpaseo/protocol/channel/lark/user-identity";
import { Button } from "@/components/ui/button";
import { Field, FormTextInput } from "@/components/ui/form-field";
import { settingsStyles } from "@/styles/settings";
import { personalLayout } from "./lark-user-identity-layout";

const timeHint = "YYYY-MM-DD HH:mm，按本机时区；留空不限制这一端。";
function timeValue(value: string, label: string): string | undefined {
  if (!value.trim()) return undefined;
  const text = value.trim();
  if (!/^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}$/.test(text))
    throw new Error(`${label}格式无效，请使用 YYYY-MM-DD HH:mm。`);
  const date = new Date(text.replace(" ", "T"));
  const pad = (n: number) => String(n).padStart(2, "0");
  if (
    !Number.isFinite(date.getTime()) ||
    `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}` !==
      text.replace(" ", "T")
  )
    throw new Error(`${label}不是有效的本地日期时间。`);
  return date.toISOString();
}

export function LarkUserChatDirectory({
  accountId,
  accountName,
  request,
  connected,
  onLoaded,
  onBack,
}: {
  accountId: string;
  accountName: string;
  request: (action: LarkUserIdentityAction) => Promise<LarkUserIdentityResponse>;
  connected: boolean;
  onLoaded: (chats: LarkUserChat[]) => void;
  onBack: () => void;
}) {
  const [start, setStart] = useState("");
  const [end, setEnd] = useState("");
  const [search, setSearch] = useState("");
  const [result, setResult] = useState<LarkUserIdentityResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [copyStatus, setCopyStatus] = useState<string | null>(null);
  const revision = useRef(0);
  useEffect(
    () => () => {
      revision.current++;
    },
    [],
  );
  const invalidate = () => {
    revision.current++;
    setLoading(false);
    setResult(null);
    setError(null);
  };
  async function load() {
    const current = ++revision.current;
    setLoading(true);
    setError(null);
    setResult(null);
    setCopyStatus(null);
    try {
      const startTime = timeValue(start, "开始时间"),
        endTime = timeValue(end, "结束时间");
      if (startTime && endTime && Date.parse(startTime) > Date.parse(endTime))
        throw new Error("开始时间必须早于或等于结束时间。");
      const response = await request({ op: "chats", accountId, startTime, endTime });
      if (revision.current !== current) return;
      if (response.error) throw new Error(response.error);
      if (
        !response.chatQuery?.complete ||
        response.chatQuery.startTime !== startTime ||
        response.chatQuery.endTime !== endTime
      )
        throw new Error("当前 daemon 未确认完整的时间范围查询，请更新 daemon 后重试。");
      setResult(response);
      onLoaded(response.chats ?? []);
    } catch (reason) {
      if (revision.current === current)
        setError(reason instanceof Error ? reason.message : "会话读取失败");
    } finally {
      if (revision.current === current) setLoading(false);
    }
  }
  async function copy(chat: LarkUserChat) {
    try {
      if ((await Clipboard.setStringAsync(chat.id)) === false) throw new Error("copy failed");
      setCopyStatus(`已复制 ${chat.name} 的会话 ID`);
    } catch {
      setCopyStatus("复制失败，可长按会话 ID 手动复制。");
    }
  }
  const query = search.trim().toLocaleLowerCase();
  const chats = (result?.chats ?? []).filter((chat) =>
    chat.name.toLocaleLowerCase().includes(query),
  );
  return (
    <View style={personalLayout.editor} testID="lark-personal-chat-directory">
      <Text style={settingsStyles.rowTitle}>个人会话列表</Text>
      <Text style={settingsStyles.rowHint}>
        账号：{accountName}。按会话最后活跃时间读取私聊与群聊；结果来自飞书当前可访问的会话列表。
      </Text>
      <Button variant="outline" onPress={onBack}>
        返回替身配置
      </Button>
      <Field label="开始时间" hint={timeHint}>
        <FormTextInput
          accessibilityLabel="开始时间"
          value={start}
          onChangeText={(value) => {
            invalidate();
            setStart(value);
          }}
          placeholder="YYYY-MM-DD HH:mm"
        />
      </Field>
      <Field label="结束时间" hint={timeHint}>
        <FormTextInput
          accessibilityLabel="结束时间"
          value={end}
          onChangeText={(value) => {
            invalidate();
            setEnd(value);
          }}
          placeholder="YYYY-MM-DD HH:mm"
        />
      </Field>
      <Button onPress={load} loading={loading} disabled={!connected || loading}>
        读取会话
      </Button>
      <Field label="按名称搜索" hint="搜索已读取的私聊用户名称或群名称。">
        <FormTextInput
          accessibilityLabel="按名称搜索"
          value={search}
          onChangeText={setSearch}
          clearable
        />
      </Field>
      {loading ? <Text style={settingsStyles.rowHint}>正在读取个人会话…</Text> : null}
      {error ? <Text style={settingsStyles.rowError}>{error}</Text> : null}
      {copyStatus ? <Text style={settingsStyles.rowHint}>{copyStatus}</Text> : null}
      {result ? (
        <>
          <Text style={settingsStyles.rowHint}>
            共 {result.chats?.length ?? 0} 个会话，显示 {chats.length} 个
          </Text>
          {result.chatQuery?.missingTimeCount ? (
            <Text style={settingsStyles.rowHint}>
              另有 {result.chatQuery.missingTimeCount} 个会话缺少活跃时间，未计入时间范围结果。
            </Text>
          ) : null}
          {(result.chats ?? []).some(
            (chat) => chat.type === "private" && chat.nameResolved === false,
          ) ? (
            <Text style={settingsStyles.rowHint}>
              部分私聊未读取到对方姓名，可使用会话 ID；请稍后重试。
            </Text>
          ) : null}
          {!chats.length ? (
            <Text style={settingsStyles.rowHint}>
              {query ? "没有匹配名称的会话。" : "指定范围内没有可读取的会话。"}
            </Text>
          ) : null}
          {chats.map((chat) => (
            <View key={chat.id} style={settingsStyles.card}>
              <View style={personalLayout.account}>
                <Text style={settingsStyles.rowTitle}>
                  {chat.name || (chat.type === "private" ? "未读取到对方姓名" : "未命名群聊")}
                </Text>
                <Text style={settingsStyles.rowHint}>
                  {chat.type === "private" ? "私聊" : "群聊"}
                  {chat.type === "group" ? ` · ${chat.memberCount} 人` : ""}
                </Text>
                <Text selectable style={settingsStyles.rowHint}>
                  会话 ID：{chat.id}
                </Text>
                <Text style={settingsStyles.rowHint}>
                  最后活跃：
                  {chat.updatedAt ? new Date(chat.updatedAt).toLocaleString() : "时间未知"}
                </Text>
                <Button
                  variant="outline"
                  size="sm"
                  accessibilityLabel={`复制${chat.name}的会话 ID`}
                  onPress={() => copy(chat)}
                >
                  复制会话 ID
                </Button>
              </View>
            </View>
          ))}
        </>
      ) : null}
      {!result && !loading && !error ? (
        <Text style={settingsStyles.rowHint}>
          选择时间范围后点击「读取会话」，两端留空读取所有可访问会话。
        </Text>
      ) : null}
    </View>
  );
}
