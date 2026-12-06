import { expect, test } from "vitest";
import {
  installWorkspaceTerminalActivity,
  WorkspaceActivityOperations,
} from "./workspace-activity-operations.js";
import { installProjectTerminalNetworkBoundary } from "./project-call-permissions/project-terminal-network-boundary.js";
import type { DaemonTerminalManager } from "../terminal/worker-terminal-manager.js";

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

test("terminal network preparation holds activity until launch completes", async () => {
  const operations = new WorkspaceActivityOperations();
  const preparing = deferred();
  const release = deferred();
  let launched = false;
  let archived = false;
  const manager = {
    createTerminal: async (_options: Parameters<DaemonTerminalManager["createTerminal"]>[0]) => {
      launched = true;
      return null;
    },
  };
  installProjectTerminalNetworkBoundary({
    manager,
    enforcer: {
      prepareExecutionEnvironment: async () => {
        preparing.resolve();
        await release.promise;
        return {};
      },
    },
  });
  installWorkspaceTerminalActivity(
    manager as unknown as DaemonTerminalManager,
    operations.run.bind(operations),
  );
  const creation = manager.createTerminal({ cwd: "/tmp", workspaceId: "ws" });
  await preparing.promise;
  await operations.autoArchive(
    "ws",
    async () => {
      archived = true;
    },
    async () => {},
  );
  expect(archived).toBe(false);
  expect(launched).toBe(false);
  release.resolve();
  await creation;
  expect(launched).toBe(true);
});

test("a pending resource creation prevents automatic archive", async () => {
  const operations = new WorkspaceActivityOperations();
  const parked = deferred();
  let archived = false;
  const creation = operations.run("ws", () => parked.promise);
  await operations.autoArchive(
    "ws",
    async () => {
      archived = true;
    },
    async () => {},
  );
  expect(archived).toBe(false);
  parked.resolve();
  await creation;
});

test.each(["pin", "agent", "terminal", "service", "browser"])(
  "a concurrent %s cancels archive and waits for recovery before joining",
  async () => {
    const operations = new WorkspaceActivityOperations();
    const started = deferred();
    const parked = deferred();
    let active = true;
    const order: string[] = [];
    const archive = operations.autoArchive(
      "ws",
      async (signal) => {
        started.resolve();
        await parked.promise;
        expect(signal.aborted).toBe(true);
        active = false; // Simulate a record write which already crossed its checkpoint.
        order.push("archive");
      },
      async () => {
        active = true;
        order.push("recover");
      },
    );
    await started.promise;
    const activity = operations.run("ws", async () => {
      expect(active).toBe(true);
      order.push("join");
    });
    expect(order).toEqual([]);
    parked.resolve();
    await Promise.all([archive, activity]);
    expect(order).toEqual(["archive", "recover", "join"]);
  },
);

test("nested service/terminal and recovery registry mutations do not deadlock", async () => {
  const operations = new WorkspaceActivityOperations();
  const values: string[] = [];
  await operations.run("ws", () =>
    operations.run("ws", async () => {
      values.push("terminal");
    }),
  );
  const started = deferred();
  const parked = deferred();
  const archive = operations.autoArchive(
    "ws",
    async () => {
      started.resolve();
      await parked.promise;
    },
    () =>
      operations.run("ws", async () => {
        values.push("registry");
      }),
  );
  await started.promise;
  const activity = operations.run("ws", async () => {});
  parked.resolve();
  await Promise.all([archive, activity]);
  expect(values).toEqual(["terminal", "registry"]);
});

test("a detached callback from an expired activity context cannot bypass archive protection", async () => {
  const operations = new WorkspaceActivityOperations();
  const detached = deferred();
  let lateActivity!: Promise<void>;
  let joined = false;
  const join = async () => {
    joined = true;
  };
  await operations.run("ws", async () => {
    lateActivity = detached.promise.then(() => operations.run("ws", join));
  });
  const started = deferred();
  const parked = deferred();
  const archive = operations.autoArchive(
    "ws",
    async () => {
      started.resolve();
      await parked.promise;
    },
    async () => {},
  );
  await started.promise;
  detached.resolve();
  await Promise.resolve();
  await Promise.resolve();
  expect(joined).toBe(false);
  parked.resolve();
  await Promise.all([archive, lateActivity]);
  expect(joined).toBe(true);
});

test("recovery failures keep concurrent resources from starting in an archived workspace", async () => {
  const operations = new WorkspaceActivityOperations();
  const started = deferred();
  const parked = deferred();
  let joined = false;
  const archive = operations.autoArchive(
    "ws",
    async () => {
      started.resolve();
      await parked.promise;
    },
    async () => {
      throw new Error("disk unavailable");
    },
  );
  await started.promise;
  const activity = operations.run("ws", async () => {
    joined = true;
  });
  const archiveFailure = expect(archive).rejects.toThrow("disk unavailable");
  const activityFailure = expect(activity).rejects.toThrow("disk unavailable");
  parked.resolve();
  await Promise.all([archiveFailure, activityFailure]);
  expect(joined).toBe(false);
});

test("sibling activity does not prevent archive and a rejected creation releases its hold", async () => {
  const operations = new WorkspaceActivityOperations();
  await expect(
    operations.run("ws", async () => {
      throw new Error("failed");
    }),
  ).rejects.toThrow("failed");
  const parked = deferred();
  const sibling = operations.run("sibling", () => parked.promise);
  let archived = false;
  await operations.autoArchive(
    "ws",
    async () => {
      archived = true;
    },
    async () => {},
  );
  expect(archived).toBe(true);
  parked.resolve();
  await sibling;
});

test("an archive failure still recovers before releasing a concurrent creator", async () => {
  const operations = new WorkspaceActivityOperations();
  const started = deferred();
  const parked = deferred();
  let recovered = false;
  const archive = operations.autoArchive(
    "ws",
    async () => {
      started.resolve();
      await parked.promise;
      throw new Error("archive failed");
    },
    async () => {
      recovered = true;
    },
  );
  await started.promise;
  const joined = operations.run("ws", async () => {
    expect(recovered).toBe(true);
  });
  parked.resolve();
  await expect(archive).rejects.toThrow("archive failed");
  await joined;
});
