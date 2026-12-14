import { Readable, Writable } from "node:stream";
import { AgentSideConnection, ndJsonStream } from "@agentclientprotocol/sdk";

const selection = JSON.parse(process.env.PASEO_ARK_AGENT_MODEL);
let model = "ep-first";
const options = () => [
  {
    id: "model",
    name: "Model",
    category: "model",
    type: "select",
    currentValue: model,
    options: ["ep-first", "ep-SECOND", "ep-THIRD"].map((value) => ({ value, name: value })),
  },
];
const stream = ndJsonStream(Writable.toWeb(process.stdout), Readable.toWeb(process.stdin));
export const agentConnection = new AgentSideConnection(
  (connection) => ({
    async initialize() {
      return { protocolVersion: 1, agentCapabilities: {} };
    },
    async newSession() {
      setTimeout(
        () =>
          void connection.sessionUpdate({
            sessionId: "native-acp",
            update: { sessionUpdate: "available_commands_update", availableCommands: [] },
          }),
        0,
      );
      return { sessionId: "native-acp", configOptions: options() };
    },
    async setSessionConfigOption({ value }) {
      if (value !== selection.endpoint) throw new Error("Wrong native ACP model");
      model = value;
      return { configOptions: options() };
    },
    async prompt() {
      const response = await fetch(process.env.PASEO_FIXTURE_PROXY_URL + "/responses", {
        method: "POST",
        headers: {
          authorization: "Bearer " + process.env.PASEO_FIXTURE_PROXY_TOKEN,
          "content-type": "application/json",
        },
        body: JSON.stringify({ model, input: "native ACP hello" }),
      });
      if (!response.ok) throw new Error("Native ACP upstream failed");
      return { stopReason: "end_turn" };
    },
    async authenticate() {
      return {};
    },
    async cancel() {},
  }),
  stream,
);
