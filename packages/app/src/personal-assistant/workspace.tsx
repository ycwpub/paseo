/* oxlint-disable react-perf/jsx-no-new-function-as-prop, react-perf/jsx-no-new-object-as-prop -- Section selection binds each option to a non-memoized navigation button. */
import { useState } from "react";
import { ScrollView, View } from "react-native";
import { PersonaProvider, usePersona } from "./context";
import type { Capabilities, PersonaTransport } from "./rpc";
import { Button, Row, Text, styles } from "./ui";
import { Tasks, type PersonaConversation } from "./tasks";
import { Inbox } from "./inbox";
import { Knowledge } from "./knowledge";
import { Domains } from "./domains";
import { Connectors } from "./connectors";
import { Media } from "./media";
import { PersonaDevices } from "@/device-tools/persona-devices";
import { Extensions } from "./extensions";
import { Mesh } from "./mesh";
import { Experience } from "./experience";
const sections = [
  ["tasks", "主助手"],
  ["inbox", "收件箱"],
  ["knowledge", "知识"],
  ["domains", "领域"],
  ["connectors", "来源"],
  ["media", "录音与回顾"],
  ["devices", "设备"],
  ["extensions", "扩展"],
  ["mesh", "运行资源"],
  ["experience", "体验与分享"],
] as const;
export function PersonaWorkspace({
  client,
  capabilities,
  openAgent,
  openConversation,
  goHome,
  conversations = [],
  serverId,
}: {
  client: PersonaTransport;
  capabilities: Capabilities;
  openAgent(id: string): void;
  openConversation?: () => void;
  goHome?: () => void;
  conversations?: PersonaConversation[];
  serverId?: string;
}) {
  return (
    <PersonaProvider
      client={client}
      capabilities={capabilities}
      openAgent={openAgent}
      serverId={serverId}
    >
      <WorkspaceContent
        openConversation={openConversation}
        goHome={goHome}
        conversations={conversations}
      />
    </PersonaProvider>
  );
}
function WorkspaceContent({
  openConversation,
  goHome,
  conversations,
}: {
  openConversation?: () => void;
  goHome?: () => void;
  conversations: PersonaConversation[];
}) {
  const [section, setSection] = useState("tasks");
  const { refresh } = usePersona();
  return (
    <View style={styles.screen}>
      <ScrollView>
        <View style={styles.content}>
          <Text accessibilityRole="header" style={styles.text}>
            Persona 个人助手
          </Text>
          <Row>
            {goHome && <Button onPress={goHome}>返回工作区</Button>}
            <Button onPress={refresh}>刷新主机数据</Button>
          </Row>
          <Row>
            {sections.map(([id, label]) => (
              <Button
                key={id}
                variant={section === id ? "secondary" : "ghost"}
                accessibilityState={{ selected: section === id }}
                onPress={() => setSection(id)}
              >
                {label}
              </Button>
            ))}
          </Row>
          <View key={section} style={styles.stack}>
            {section === "tasks" && (
              <Tasks openConversation={openConversation} conversations={conversations} />
            )}
            {section === "inbox" && <Inbox />}
            {section === "knowledge" && <Knowledge />}
            {section === "domains" && <Domains />}
            {section === "connectors" && <Connectors />}
            {section === "media" && <Media />}
            {section === "devices" && <PersonaDevices />}
            {section === "extensions" && <Extensions />}
            {section === "mesh" && <Mesh />}
            {section === "experience" && <Experience />}
          </View>
        </View>
      </ScrollView>
    </View>
  );
}
