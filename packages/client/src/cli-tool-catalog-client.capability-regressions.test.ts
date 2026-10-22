import { expect, test } from "vitest";
import { DaemonClient, type DaemonTransport } from "./daemon-client";

test("lists the Host catalog through a correlated session request", async () => {
  let receive: (data: unknown) => void = () => {};
  let open: () => void = () => {};
  const sent: unknown[] = [];
  const transport: DaemonTransport = {
    send(data) {
      if (typeof data !== "string") return;
      const frame = JSON.parse(data);
      if (frame.type === "ping") receive(JSON.stringify({ type: "pong" }));
      else sent.push(frame);
    },
    close() {},
    onMessage(handler) {
      receive = handler;
      return () => {};
    },
    onOpen(handler) {
      open = handler;
      return () => {};
    },
    onClose: () => () => {},
    onError: () => () => {},
  };
  const client = new DaemonClient({
    url: "ws://test",
    clientId: "clsk_tools_test",
    reconnect: { enabled: false },
    transportFactory: () => transport,
  });
  try {
    const connected = client.connect();
    open();
    receive(
      JSON.stringify({
        type: "session",
        message: {
          type: "status",
          payload: {
            status: "server_info",
            serverId: "tools-host",
            features: { cliToolCatalog: true },
          },
        },
      }),
    );
    await connected;
    sent.length = 0;
    const result = client.listCliTools({ requestId: "tools-request" });
    expect(sent[0]).toEqual({
      type: "session",
      message: {
        type: "cli_tools.list.request",
        requestId: "tools-request",
      },
    });
    receive(
      JSON.stringify({
        type: "session",
        message: {
          type: "cli_tools.list.response",
          payload: {
            requestId: "tools-request",
            tools: [],
            configPath: "/tmp/host/tools.json",
            configError: "invalid JSON",
            error: null,
          },
        },
      }),
    );
    await expect(result).resolves.toMatchObject({
      configPath: "/tmp/host/tools.json",
      configError: "invalid JSON",
    });
  } finally {
    await client.close();
  }
});
