import { describe, expect, it, vi } from "vitest";
import type { ConnectionState, DaemonClient } from "@getpaseo/client/internal/daemon-client";
import { DaemonHelloRejectedError } from "@getpaseo/client/internal/daemon-client";
import { connectAndProbe } from "@/utils/test-daemon-connection";
import { openPairScan } from "@/hosts/add-host/internal/pair-scan-model";
import { HostRuntimeStore } from "./host-runtime";

vi.mock("@/runtime/frame-codecs", () => ({ createAppFrameCodecs: () => [] }));
vi.mock("@/desktop/browser/automation/handler", () => ({
  mountBrowserAutomationDaemonClientHandler: () => () => {},
}));
vi.mock("@/plugins/timeline", () => ({
  createInstalledTimelineTransform: () => (item: unknown) => item,
}));
vi.mock("@/attachments/service", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/attachments/service")>()),
  garbageCollectAttachments: async () => undefined,
}));

const LINK = "relay://relay.example:443/srv_pair?key=AAAA&ssl=true";
const APPROVAL =
  "\u65e0\u6743\u9650\uff0c\u8054\u7cfb\u670d\u52a1\u7aef\u901a\u8fc7\u8fde\u63a5\u7533\u8bf7";

class PairingProbe {
  state: ConnectionState = { status: "awaiting_approval", message: APPROVAL };
  listeners = new Set<(state: ConnectionState) => void>();
  helloRejection: DaemonClient["helloRejection"] = null;
  lastError: string | null = APPROVAL;
  close = vi.fn(async () => this.emit({ status: "disposed" }));
  connect = vi.fn(async () => {
    throw new Error(APPROVAL);
  });
  getLastServerInfoMessage() {
    return this.state.status === "connected"
      ? { serverId: "srv_pair", hostname: "paired-host" }
      : null;
  }
  subscribeConnectionStatus(listener: (state: ConnectionState) => void) {
    this.listeners.add(listener);
    listener(this.state);
    return () => this.listeners.delete(listener);
  }
  emit(state: ConnectionState) {
    this.state = state;
    for (const listener of this.listeners) listener(state);
  }
}

function createPairing() {
  const probe = new PairingProbe();
  const values = new Map<string, string>();
  const connect = vi.fn(() =>
    connectAndProbe({ url: "ws://unused", clientId: "pairing-test" }, 1000, {
      createClient: () => probe,
    }).then((result) => ({ ...result, client: result.client as unknown as DaemonClient })),
  );
  const store = new HostRuntimeStore({
    storage: {
      getItem: async (key) => values.get(key) ?? null,
      setItem: async (key, value) => {
        values.set(key, value);
      },
      removeItem: async (key) => {
        values.delete(key);
      },
    },
    deps: {
      createClient: () => {
        throw new Error("Pairing must retain its probe");
      },
      connectToDaemon: connect,
      getClientId: async () => "pairing-test",
    },
  });
  // Registry insertion is real; background controllers are outside this pairing test.
  vi.spyOn(store, "syncHosts").mockImplementation(() => {});
  const confirmations: number[] = [];
  store.subscribeHostConfirmation(() => {
    const request = store.getPendingHostConfirmation();
    if (request) {
      confirmations.push(request.id);
      store.answerHostConfirmation(request.id, true);
    }
  });
  return { store, probe, connect, values, confirmations };
}

async function waiting(probe: PairingProbe) {
  await vi.waitFor(() => expect(probe.listeners.size).toBe(1));
}

describe("actual add-host pairing approval", () => {
  it("keeps the public link submit pending until its original probe is approved", async () => {
    const { store, probe, connect } = createPairing();
    let outcome: unknown;
    const submit = store
      .beginLinkPairing()
      .submit(LINK)
      .then(
        (result) => {
          outcome = result;
          return result;
        },
        (error) => {
          outcome = error;
        },
      );
    await vi.waitFor(() => expect(connect).toHaveBeenCalledOnce());
    await Promise.resolve();
    expect(outcome).toBeUndefined();
    await waiting(probe);
    expect(store.getHosts()).toEqual([]);
    expect(probe.close).not.toHaveBeenCalled();
    probe.emit({ status: "connected" });
    await submit;
    expect(outcome).toMatchObject({
      status: "connected",
      serverId: "srv_pair",
      hostname: "paired-host",
    });
    expect(store.getHosts()).toHaveLength(1);
    expect(probe.close).toHaveBeenCalledOnce();
    expect(probe.listeners.size).toBe(0);
    expect(connect).toHaveBeenCalledOnce();
  });

  it("aborts a pending link probe and ignores a late approval", async () => {
    const { store, probe } = createPairing();
    const abort = new AbortController();
    const progress = vi.fn();
    const submit = store.beginLinkPairing().submit(LINK, undefined, {
      signal: abort.signal,
      onAwaitingApproval: progress,
    });
    await waiting(probe);
    abort.abort();
    await expect(submit).resolves.toEqual({ status: "cancelled" });
    expect(progress).toHaveBeenCalled();
    expect(probe.close).toHaveBeenCalledOnce();
    expect(probe.listeners.size).toBe(0);
    probe.emit({ status: "connected" });
    expect(store.getHosts()).toEqual([]);
  });

  it("closes a probe that finishes connecting after abort without inserting a host", async () => {
    const { store, probe, connect } = createPairing();
    let finish!: () => void;
    connect.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = () =>
            resolve({
              client: probe as unknown as DaemonClient,
              serverId: "srv_pair",
              hostname: "paired-host",
            });
        }),
    );
    const abort = new AbortController();
    const submit = store.beginLinkPairing().submit(LINK, undefined, { signal: abort.signal });
    await vi.waitFor(() => expect(connect).toHaveBeenCalledOnce());
    abort.abort();
    finish();
    await expect(submit).resolves.toEqual({ status: "cancelled" });
    expect(probe.close).toHaveBeenCalledOnce();
    expect(store.getHosts()).toEqual([]);
  });

  it("rechecks abort after asynchronous probe cleanup before insertion", async () => {
    const { store, probe } = createPairing();
    let finishClose!: () => void;
    probe.close.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finishClose = resolve;
        }),
    );
    const abort = new AbortController();
    const submit = store.beginLinkPairing().submit(LINK, undefined, { signal: abort.signal });
    await waiting(probe);
    probe.emit({ status: "connected" });
    await vi.waitFor(() => expect(probe.close).toHaveBeenCalledOnce());
    abort.abort();
    finishClose();
    await expect(submit).resolves.toEqual({ status: "cancelled" });
    expect(store.getHosts()).toEqual([]);
  });

  it("retains structured hello rejection after a pending probe disconnects", async () => {
    const { store, probe } = createPairing();
    const submit = store.beginLinkPairing().submit(LINK);
    const failure = submit.catch((error: unknown) => error);
    await waiting(probe);
    probe.helloRejection = { reason: "client_update_required", accepts: [], message: "Update app" };
    probe.emit({ status: "disconnected", reason: "Update app" });
    expect(await failure).toMatchObject({ rejection: probe.helloRejection });
    expect(probe.close).toHaveBeenCalledOnce();
    expect(probe.listeners.size).toBe(0);
    expect(store.getHosts()).toEqual([]);
  });

  it("retains password retry approval and stores the password verbatim", async () => {
    const { store, probe, connect, confirmations } = createPairing();
    connect.mockRejectedValueOnce(
      new DaemonHelloRejectedError({
        reason: "password_expired",
        accepts: ["password"],
      }),
    );
    const outcome = await store.importConnectionLink(LINK, "hostRoot");
    if (outcome.status !== "password_required") throw new Error("Expected password_required");
    const retry = outcome.pairing.submit(LINK, " secret ");
    await waiting(probe);
    probe.emit({ status: "connected" });
    await expect(retry).resolves.toMatchObject({ status: "connected" });
    expect(confirmations).toHaveLength(1);
    expect(store.getHosts()[0]?.password).toBe(" secret ");
  });

  it("does not convert non-password refusals into a password prompt", async () => {
    const { store, connect } = createPairing();
    const refusal = new DaemonHelloRejectedError({
      reason: "pairing_required",
      accepts: ["invite"],
    });
    connect.mockRejectedValueOnce(refusal);
    await expect(store.importConnectionLink(LINK, "hostRoot")).rejects.toBe(refusal);
  });

  it("cancels before probing when the signal is already aborted", async () => {
    const { store, connect, confirmations } = createPairing();
    const abort = new AbortController();
    abort.abort();
    await expect(
      store.beginLinkPairing().submit(LINK, undefined, { signal: abort.signal }),
    ).resolves.toEqual({ status: "cancelled" });
    expect(connect).not.toHaveBeenCalled();
    expect(confirmations).toEqual([]);
  });

  it("ends only the confirmation owned by the aborted submit", async () => {
    // A separate store leaves confirmations unanswered, like the real confirmation UI.
    const pendingStore = new HostRuntimeStore({
      storage: { getItem: async () => null, setItem: async () => {}, removeItem: async () => {} },
    });
    const abort = new AbortController();
    const submit = pendingStore
      .beginLinkPairing()
      .submit(LINK, undefined, { signal: abort.signal });
    await vi.waitFor(() => expect(pendingStore.getPendingHostConfirmation()).not.toBeNull());
    abort.abort();
    await expect(submit).resolves.toEqual({ status: "cancelled" });
    expect(pendingStore.getPendingHostConfirmation()).toBeNull();
    expect(pendingStore.getHosts()).toEqual([]);
  });
});

describe("actual scanner runtime chain", () => {
  it("approves and saves a scanned host once, despite repeated camera frames", async () => {
    const { store, probe, connect } = createPairing();
    const onConnected = vi.fn();
    const scan = openPairScan({
      importConnectionLink: (link, options) =>
        store.importConnectionLink(link, "hostRoot", options),
      onConnected,
    });
    scan.scan(LINK);
    scan.scan(LINK);
    await waiting(probe);
    expect(scan.getState().status).toBe("awaitingApproval");
    probe.emit({ status: "connected" });
    await vi.waitFor(() => expect(scan.getState().status).toBe("connected"));
    expect(store.getHosts()).toHaveLength(1);
    expect(onConnected).toHaveBeenCalledExactlyOnceWith("srv_pair");
    expect(connect).toHaveBeenCalledOnce();
    scan.close();
  });

  it("disposes the scanned pending probe on close and rejects late insertion/navigation", async () => {
    const { store, probe } = createPairing();
    const onConnected = vi.fn();
    const scan = openPairScan({
      importConnectionLink: (link, options) =>
        store.importConnectionLink(link, "hostRoot", options),
      onConnected,
    });
    scan.scan(LINK);
    await waiting(probe);
    scan.close();
    await vi.waitFor(() => expect(probe.close).toHaveBeenCalledOnce());
    probe.emit({ status: "connected" });
    expect(probe.listeners.size).toBe(0);
    expect(store.getHosts()).toEqual([]);
    expect(onConnected).not.toHaveBeenCalled();
  });
});
