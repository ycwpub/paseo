/* oxlint-disable react-perf/jsx-no-new-object-as-prop, react-perf/jsx-no-new-function-as-prop -- Contact rows bind current account configuration and navigation handlers. */
import { useState } from "react";
import { ScrollView, Text, View } from "react-native";
import type {
  LarkWorkbenchConfig,
  LarkWorkbenchContact,
} from "@getpaseo/protocol/channel/lark/workbench-types";
import { Button } from "@/components/ui/button";
import { contactConfigPatch, contactRelationOf, type WorkbenchContactRelation } from "./model";
import { WorkbenchAvatar } from "./people";
import { useWorkbenchStyles } from "./styles";

const relationLabels: Record<WorkbenchContactRelation, string> = {
  followed: "关注",
  contact: "仅联系人",
  blocked: "拉黑",
};
const kindLabels = {
  person: "人",
  group: "群",
  bot: "机器人",
} as const;

export interface WorkbenchContactsProps {
  config: LarkWorkbenchConfig;
  contacts: readonly LarkWorkbenchContact[];
  candidates?: readonly LarkWorkbenchContact[];
  busy?: boolean;
  onConfigure: (patch: Partial<Omit<LarkWorkbenchConfig, "accountId">>) => void;
  onViewMatters: (contact: LarkWorkbenchContact) => void;
  onViewMessages: (contact: LarkWorkbenchContact) => void;
}

export function WorkbenchContacts(props: WorkbenchContactsProps) {
  const styles = useWorkbenchStyles();
  const [adding, setAdding] = useState(false);
  const relations: WorkbenchContactRelation[] = ["followed", "contact", "blocked"];
  const existing = new Set(
    props.contacts.map((contact) => `${contact.accountId}:${contact.kind}:${contact.id}`),
  );
  const candidates = (props.candidates ?? []).filter(
    (contact) => !existing.has(`${contact.accountId}:${contact.kind}:${contact.id}`),
  );
  return (
    <ScrollView testID="workbench-contacts" style={styles.root}>
      <View style={styles.toolbar}>
        <View style={styles.sectionHeader}>
          <View style={{ flex: 1, minWidth: 0, gap: 4 }}>
            <Text style={styles.title}>联系人</Text>
            <Text style={styles.muted}>
              联系人需手动添加；关注联系人的消息展示在列表上方；仅联系人用于查看事项和消息；拉黑后忽略其消息。
            </Text>
          </View>
          <Button
            size="sm"
            variant={adding ? "secondary" : "outline"}
            disabled={props.busy}
            accessibilityLabel={adding ? "收起添加联系人" : "添加联系人"}
            onPress={() => setAdding((value) => !value)}
          >
            {adding ? "收起" : "添加联系人"}
          </Button>
        </View>
        {adding ? (
          <View style={styles.card} testID="workbench-contacts-add">
            <Text style={styles.muted}>
              {candidates.length
                ? "从当前会话、联系人和消息中出现过的人、群、机器人中选择"
                : "当前没有可添加的联系人，请先同步消息或会话目录。"}
            </Text>
            {candidates.length ? (
              <ScrollView style={styles.chooser}>
                {candidates.map((contact) => (
                  <Button
                    key={`${contact.kind}:${contact.id}`}
                    size="sm"
                    variant="ghost"
                    disabled={props.busy}
                    accessibilityLabel={`添加 ${contact.name}`}
                    onPress={() =>
                      props.onConfigure(contactConfigPatch(contact, props.config, "add"))
                    }
                  >
                    添加{kindLabels[contact.kind]} · {contact.name}
                  </Button>
                ))}
              </ScrollView>
            ) : null}
          </View>
        ) : null}
      </View>
      {relations.map((relation) => {
        const entries = props.contacts.filter((contact) => contactRelationOf(contact) === relation);
        const kinds =
          relation === "blocked"
            ? (["group", "bot"] as const)
            : (["person", "group", "bot"] as const);
        return (
          <View
            key={relation}
            style={styles.contactSection}
            testID={`workbench-contacts-${relation}`}
          >
            <Text style={styles.title}>{relationLabels[relation]}</Text>
            {entries.length === 0 ? (
              <Text style={styles.muted}>
                暂无{relationLabels[relation]}联系人
                {relation === "contact" ? "，点击“添加联系人”手动添加" : ""}
              </Text>
            ) : (
              kinds.map((kind) => {
                const kindEntries = entries.filter((contact) => contact.kind === kind);
                if (!kindEntries.length) return null;
                return (
                  <View key={kind} style={styles.contactKindGroup}>
                    <Text style={styles.muted}>{kindLabels[kind]}</Text>
                    {kindEntries.map((contact) => (
                      <View
                        key={`${contact.kind}:${contact.id}`}
                        style={styles.contactRow}
                        testID={`workbench-contact-${contact.kind}-${contact.id}`}
                      >
                        <WorkbenchAvatar name={contact.name} url={contact.avatarUrl} size={36} />
                        <View style={styles.contactBody}>
                          <Text numberOfLines={1} style={styles.text}>
                            {contact.name}
                          </Text>
                          <Text style={styles.muted}>
                            {kindLabels[contact.kind]}
                            {contact.followed ? " · 已关注" : ""}
                            {contact.blocked ? " · 已拉黑" : ""}
                          </Text>
                        </View>
                        <View style={styles.contactActions}>
                          {!contact.blocked ? (
                            <Button
                              size="sm"
                              variant="ghost"
                              accessibilityLabel={`查看 ${contact.name} 的事项`}
                              onPress={() => props.onViewMatters(contact)}
                            >
                              事项
                            </Button>
                          ) : null}
                          <Button
                            size="sm"
                            variant="ghost"
                            accessibilityLabel={`查看 ${contact.name} 的消息`}
                            onPress={() => props.onViewMessages(contact)}
                          >
                            消息
                          </Button>
                          {contact.blocked ? (
                            <Button
                              size="sm"
                              variant="ghost"
                              disabled={props.busy}
                              accessibilityLabel={`取消拉黑 ${contact.name}`}
                              onPress={() =>
                                props.onConfigure(
                                  contactConfigPatch(contact, props.config, "unblock"),
                                )
                              }
                            >
                              取消拉黑
                            </Button>
                          ) : null}
                          {!contact.blocked && contact.followed ? (
                            <>
                              <Button
                                size="sm"
                                variant="ghost"
                                disabled={props.busy}
                                accessibilityLabel={`取消关注 ${contact.name}`}
                                onPress={() =>
                                  props.onConfigure(
                                    contactConfigPatch(contact, props.config, "unfollow"),
                                  )
                                }
                              >
                                取消关注
                              </Button>
                              {contact.kind !== "person" ? (
                                <Button
                                  size="sm"
                                  variant="ghost"
                                  disabled={props.busy}
                                  accessibilityLabel={`拉黑 ${contact.name}`}
                                  onPress={() =>
                                    props.onConfigure(
                                      contactConfigPatch(contact, props.config, "block"),
                                    )
                                  }
                                >
                                  拉黑
                                </Button>
                              ) : null}
                            </>
                          ) : null}
                          <Button
                            size="sm"
                            variant="ghost"
                            disabled={props.busy}
                            accessibilityLabel={`移除联系人 ${contact.name}`}
                            onPress={() =>
                              props.onConfigure(contactConfigPatch(contact, props.config, "remove"))
                            }
                          >
                            移除
                          </Button>
                          {!contact.blocked && !contact.followed ? (
                            <>
                              <Button
                                size="sm"
                                variant="outline"
                                disabled={props.busy}
                                accessibilityLabel={`关注 ${contact.name}`}
                                onPress={() =>
                                  props.onConfigure(
                                    contactConfigPatch(contact, props.config, "follow"),
                                  )
                                }
                              >
                                关注
                              </Button>
                              {contact.kind !== "person" ? (
                                <Button
                                  size="sm"
                                  variant="ghost"
                                  disabled={props.busy}
                                  accessibilityLabel={`拉黑 ${contact.name}`}
                                  onPress={() =>
                                    props.onConfigure(
                                      contactConfigPatch(contact, props.config, "block"),
                                    )
                                  }
                                >
                                  拉黑
                                </Button>
                              ) : null}
                            </>
                          ) : null}
                        </View>
                      </View>
                    ))}
                  </View>
                );
              })
            )}
          </View>
        );
      })}
    </ScrollView>
  );
}
