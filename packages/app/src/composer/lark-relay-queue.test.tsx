// @vitest-environment jsdom
import React from "react";
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { LarkChannelStatus, SessionOutboundMessage } from "@getpaseo/protocol/messages";
import { afterEach, expect, test, vi } from "vitest";
import { mountFeatureServerDataPushRouter } from "@/data/feature-push-router";
import { LarkRelayQueueView } from "./lark-relay-queue";
import { useLarkRelayQueueActions } from "./use-lark-relay-queue-actions";

(globalThis as typeof globalThis & { React: typeof React }).React = React;

function TestLarkRelayQueue({ serverId, agentId }: { serverId: string; agentId: string }) {
  const queue = useLarkRelayQueueActions({
    serverId,
    agentId,
    text: "",
    attachments: [],
    currentDraftAttachments: [],
    disabled: false,
    otherEditActive: false,
    setText: noop,
    setAttachments: noop,
    suppressWorkspaceAttachments: noop,
    resetWorkspaceAttachmentSuppression: noop,
    focusInput: noop,
  });
  return <LarkRelayQueueView queue={queue} />;
}

function noop() {}

const runtime = vi.hoisted(() => ({
  client: { getLarkChannelStatus: vi.fn(), sendMessage: vi.fn() },
  connected: true,
  supported: true,
}));
vi.mock("@/runtime/host-runtime", () => ({
  useHostRuntimeClient: () => runtime.client,
  useHostRuntimeIsConnected: () => runtime.connected,
}));
vi.mock("@/stores/session-store", () => ({
  useSessionStore: (select: (state: unknown) => unknown) =>
    select({
      sessions: {
        host: { serverInfo: { features: { larkChannel: runtime.supported } } },
      },
    }),
}));
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  runtime.connected = true;
  runtime.supported = true;
});

function status(): LarkChannelStatus {
  return {
    enabled: true,
    connectionStatus: "connected",
    error: null,
    appId: null,
    hasAppSecret: true,
    hasEncryptKey: false,
    hasVerificationToken: false,
    domain: "feishu",
    target: { kind: "workspace", cwd: null, workspaceId: null },
    substitute: { enabled: false, openId: null, name: null },
    bot: null,
    pendingPairings: [],
    authorizedUsers: [],
    activeBotId: null,
    bots: [],
    queuedMessages: [
      {
        agentId: "agent",
        botId: "bot",
        messageId: "om_b",
        text: "Second forwarded question",
        createdAt: "2026-12-02T08:00:00.000Z",
      },
      {
        agentId: "other",
        botId: "bot",
        messageId: "om_other",
        text: "Another agent's question",
        createdAt: "2026-12-02T08:00:01.000Z",
      },
    ],
  };
}

test("shows the server queue on mount and removes a dispatched relay after a status push", async () => {
  const snapshot = status();
  runtime.client.getLarkChannelStatus.mockResolvedValue({ status: snapshot, error: null });
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const handlers = new Map<string, (message: never) => void>();
  const unmountRouter = mountFeatureServerDataPushRouter({
    queryClient,
    serverId: "host",
    client: {
      on: (type, handler) => {
        handlers.set(type, handler as (message: never) => void);
        return () => handlers.delete(type);
      },
    },
  });
  render(
    <QueryClientProvider client={queryClient}>
      <TestLarkRelayQueue serverId="host" agentId="agent" />
    </QueryClientProvider>,
  );
  await screen.findByText("Second forwarded question");
  expect(screen.queryByText("Another agent's question")).toBeNull();
  expect(screen.getByText("Lark · Queued")).toBeTruthy();
  expect(screen.queryByRole("button")).toBeNull();
  expect(runtime.client.sendMessage).not.toHaveBeenCalled();

  act(() => {
    const message: SessionOutboundMessage = {
      type: "channel.lark.status_changed",
      payload: { status: { ...snapshot, queuedMessages: [] } },
    };
    handlers.get(message.type)?.(message as never);
  });
  await waitFor(() => expect(screen.queryByText("Second forwarded question")).toBeNull());
  expect(runtime.client.sendMessage).not.toHaveBeenCalled();
  unmountRouter();
  queryClient.clear();
});

test("accepts an older status without a relay queue", async () => {
  const snapshot = status();
  delete snapshot.queuedMessages;
  runtime.client.getLarkChannelStatus.mockResolvedValue({ status: snapshot, error: null });
  const queryClient = new QueryClient();
  render(
    <QueryClientProvider client={queryClient}>
      <TestLarkRelayQueue serverId="host" agentId="agent" />
    </QueryClientProvider>,
  );
  await waitFor(() => expect(runtime.client.getLarkChannelStatus).toHaveBeenCalled());
  expect(screen.queryByTestId("composer-lark-relay-queue")).toBeNull();
  queryClient.clear();
});

test("does not request Lark status when the host has no Lark channel capability", () => {
  runtime.supported = false;
  const queryClient = new QueryClient();
  render(
    <QueryClientProvider client={queryClient}>
      <TestLarkRelayQueue serverId="host" agentId="agent" />
    </QueryClientProvider>,
  );
  expect(runtime.client.getLarkChannelStatus).not.toHaveBeenCalled();
  expect(screen.queryByTestId("composer-lark-relay-queue")).toBeNull();
  queryClient.clear();
});

test("refreshes a cached queue after reconnecting or reopening the conversation", async () => {
  const snapshot = status();
  runtime.client.getLarkChannelStatus.mockResolvedValue({ status: snapshot, error: null });
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const composer = () => (
    <QueryClientProvider client={queryClient}>
      <TestLarkRelayQueue serverId="host" agentId="agent" />
    </QueryClientProvider>
  );
  const first = render(composer());
  await screen.findByText("Second forwarded question");

  runtime.connected = false;
  first.rerender(composer());
  runtime.client.getLarkChannelStatus.mockResolvedValue({
    status: { ...snapshot, queuedMessages: [] },
    error: null,
  });
  runtime.connected = true;
  first.rerender(composer());
  await waitFor(() => expect(screen.queryByText("Second forwarded question")).toBeNull());

  first.unmount();
  runtime.client.getLarkChannelStatus.mockResolvedValue({ status: snapshot, error: null });
  render(composer());
  await screen.findByText("Second forwarded question");
  expect(runtime.client.sendMessage).not.toHaveBeenCalled();
  queryClient.clear();
});
