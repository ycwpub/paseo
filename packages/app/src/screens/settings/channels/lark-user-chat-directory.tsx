/* oxlint-disable react-perf/jsx-no-new-function-as-prop -- Per-row copy actions bind the current chat. */
import { useState } from "react";
import { Text, View } from "react-native";
import * as Clipboard from "expo-clipboard";
import type {
  LarkUserChat,
  LarkUserIdentityAction,
  LarkUserIdentityResponse,
  LarkUserChatProgress,
} from "@getpaseo/protocol/channel/lark/user-identity";
import { Button } from "@/components/ui/button";
import { Field, FormTextInput } from "@/components/ui/form-field";
import { settingsStyles } from "@/styles/settings";
import { personalLayout } from "./lark-user-identity-layout";
import { useLarkChatDirectory } from "./use-lark-chat-directory";

const timeHint = "YYYY-MM-DD HH:mm，按本机时区；留空不限制这一端。";
export function larkChatDirectoryProgressLabel(progress: LarkUserChatProgress | null) {
  if (!progress) return "正在建立会话读取任务…";
  switch (progress.stage) {
    case "feed":
      return `正在读取目录：${progress.pages} 页，已发现 ${progress.discovered} 个会话。`;
    case "details":
      return `正在读取会话详情：${progress.processed} / ${progress.total}。`;
    case "names":
      return `已读取会话目录，正在补查私聊姓名：${progress.processed} / ${progress.total}；姓名补查最多等待 15 秒。`;
    case "complete":
      return "会话读取完成。";
    case "cancelled":
      return "已取消本次读取。";
  }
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
  const [copyStatus, setCopyStatus] = useState<string | null>(null);
  const [pageIndex, setPageIndex] = useState(0);
  const directory = useLarkChatDirectory({ accountId, connected, start, end, request, onLoaded });
  const {
    result,
    loadedChats,
    missingTimeCount,
    hasUnresolvedNames,
    loading,
    error,
    progress,
    notice,
    cancel,
  } = directory;
  function invalidate() {
    directory.invalidate();
    setPageIndex(0);
  }
  function load() {
    setPageIndex(0);
    setCopyStatus(null);
    return directory.load();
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
  const chats = loadedChats.filter((chat) => chat.name.toLocaleLowerCase().includes(query));
  const pageCount = Math.max(1, Math.ceil(chats.length / 100));
  const currentPage = Math.min(pageIndex, pageCount - 1);
  const visibleChats = chats.slice(currentPage * 100, (currentPage + 1) * 100);
  return (
    <View style={personalLayout.editor} testID="lark-personal-chat-directory">
      <Text style={settingsStyles.rowTitle}>个人会话列表</Text>
      <Text style={settingsStyles.rowHint}>
        账号：{accountName}。按会话最后活跃时间读取私聊与群聊；结果来自飞书当前可访问的会话列表。
      </Text>
      <Button
        variant="outline"
        onPress={() => {
          invalidate();
          onBack();
        }}
      >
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
      {loading ? (
        <Button variant="outline" onPress={cancel}>
          取消读取
        </Button>
      ) : null}
      <Field label="按名称搜索" hint="搜索已读取的私聊用户名称或群名称。">
        <FormTextInput
          accessibilityLabel="按名称搜索"
          value={search}
          onChangeText={(value) => {
            setSearch(value);
            setPageIndex(0);
          }}
          clearable
        />
      </Field>
      {loading ? (
        <Text style={settingsStyles.rowHint}>{larkChatDirectoryProgressLabel(progress)}</Text>
      ) : null}
      {notice ? <Text style={settingsStyles.rowHint}>{notice}</Text> : null}
      {error ? <Text style={settingsStyles.rowError}>{error}</Text> : null}
      {copyStatus ? <Text style={settingsStyles.rowHint}>{copyStatus}</Text> : null}
      {result ? (
        <>
          <Text style={settingsStyles.rowHint}>
            共 {loadedChats.length} 个会话，显示 {chats.length} 个
          </Text>
          {missingTimeCount ? (
            <Text style={settingsStyles.rowHint}>
              另有 {missingTimeCount} 个会话缺少活跃时间，未计入时间范围结果。
            </Text>
          ) : null}
          {hasUnresolvedNames ? (
            <Text style={settingsStyles.rowHint}>
              部分私聊未读取到对方姓名，可使用会话 ID；再次读取会复用已查到的姓名。
            </Text>
          ) : null}
          {!chats.length ? (
            <Text style={settingsStyles.rowHint}>
              {query ? "没有匹配名称的会话。" : "指定范围内没有可读取的会话。"}
            </Text>
          ) : null}
          {chats.length > 100 ? (
            <View style={personalLayout.account}>
              <Text style={settingsStyles.rowHint}>
                第 {currentPage + 1} / {pageCount} 页，每页最多 100 个会话；名称搜索覆盖全部结果。
              </Text>
              <Button
                variant="outline"
                disabled={currentPage === 0}
                onPress={() => setPageIndex(currentPage - 1)}
              >
                上一页
              </Button>
              <Button
                variant="outline"
                disabled={currentPage + 1 >= pageCount}
                onPress={() => setPageIndex(currentPage + 1)}
              >
                下一页
              </Button>
            </View>
          ) : null}
          {visibleChats.map((chat) => (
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
