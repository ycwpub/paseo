import { expect, it, vi } from "vitest";
import type { ModelGatewayAction, ModelGatewayStatus } from "@getpaseo/protocol/model-gateway";
import { openModelGatewayForm } from "./model-gateway-form";

const paths = { python: "/python", venv: "/venv", litellm: "/site-packages" };
const status: ModelGatewayStatus = {
  stage: "absent",
  providerIds: [],
  running: false,
  supported: true,
  directory: "/gateway",
};
const inspected: ModelGatewayStatus = {
  ...status,
  installation: {
    paths,
    pythonVersion: "3.12.12",
    canInstall: true,
    confirmationId: "checked",
    items: [
      {
        component: "python",
        operation: "reuse",
        path: paths.python,
        version: "3.12.12",
      },
    ],
  },
};
function setup(result = inspected) {
  const request = vi.fn(async (_action: ModelGatewayAction) => result);
  const form = openModelGatewayForm({
    request,
    canManage: true,
    canInstall: true,
  });
  return { form, request };
}
it("checks blank inputs using host defaults without installing and confirms the resolved plan", async () => {
  const { form, request } = setup();
  await form.confirm();
  expect(request).not.toHaveBeenCalled();
  await form.check();
  expect(request.mock.calls).toEqual([[{ type: "inspect", port: 4000 }]]);
  expect(form.getState()).toMatchObject({
    paths,
    installation: inspected.installation,
    canConfirm: true,
  });
  await form.confirm();
  expect(request).toHaveBeenLastCalledWith({
    type: "install",
    port: 4000,
    paths,
    confirmationId: "checked",
  });
  expect(form.getState().canConfirm).toBe(false);
});
it.each(["python", "venv", "litellm", "port"] as const)(
  "invalidates confirmation when %s changes",
  async (field) => {
    const { form, request } = setup();
    await form.check();
    if (field === "port") form.setPort("4600");
    else form.setPath(field, "~/my environment");
    await form.confirm();
    expect(request).toHaveBeenCalledTimes(1);
    expect(form.getState()).toMatchObject({
      installation: null,
      canConfirm: false,
    });
    await form.check();
    const expectedPaths = { ...paths };
    if (field !== "port") expectedPaths[field] = "~/my environment";
    expect(request).toHaveBeenLastCalledWith({
      type: "inspect",
      port: field === "port" ? 4600 : 4000,
      paths: expectedPaths,
    });
  },
);
it("cancels without installing and requires a new check", async () => {
  const { form, request } = setup();
  await form.check();
  form.cancel();
  await form.confirm();
  expect(request).toHaveBeenCalledTimes(1);
  expect(form.getState()).toMatchObject({
    installation: null,
    paths,
    canConfirm: false,
  });
});
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}
it.each(["edit", "cancel", "close", "connection"])(
  "ignores an inspect response after %s",
  async (intent) => {
    const { form, request } = setup();
    const pending = deferred<ModelGatewayStatus>();
    request.mockReturnValueOnce(pending.promise);
    const checking = form.check();
    if (intent === "edit") form.setPath("python", "~/edited");
    if (intent === "cancel") form.cancel();
    if (intent === "close") form.close();
    if (intent === "connection")
      form.applyConnection({
        request: async () => status,
        canManage: true,
        canInstall: true,
      });
    pending.resolve(inspected);
    await checking;
    expect(form.getState().installation).toBeNull();
    expect(form.getState().canConfirm).toBe(false);
    if (intent === "edit") expect(form.getState().paths.python).toBe("~/edited");
  },
);
it("keeps the newer check when a canceled inspect completes later", async () => {
  const { form, request } = setup();
  const pending = deferred<ModelGatewayStatus>();
  request.mockReturnValueOnce(pending.promise);
  const old = form.check();
  form.cancel();
  form.setPath("python", "~/new");
  await form.check();
  pending.resolve({
    ...inspected,
    installation: { ...inspected.installation!, confirmationId: "stale" },
  });
  await old;
  expect(form.getState().installation?.confirmationId).toBe("checked");
  expect(form.getState().paths.python).toBe("~/new");
});
it("polls service status without replacing input, the plan, logs, or an action error", async () => {
  const { form, request } = setup();
  request.mockResolvedValueOnce({ ...status, port: 4500 });
  await form.poll();
  expect(form.getState().port).toBe("4500");
  form.setPort("4600");
  form.setPath("python", "~/custom");
  await form.check();
  const plan = form.getState().installation;
  request.mockResolvedValueOnce({
    ...status,
    port: 4700,
    installation: { ...inspected.installation!, confirmationId: "poll" },
  });
  await form.poll();
  expect(form.getState()).toMatchObject({
    port: "4600",
    paths: { python: "~/custom" },
    installation: plan,
  });
  request.mockResolvedValueOnce({ ...status, logs: "service logs" });
  await form.run({ type: "logs" });
  request.mockRejectedValueOnce(new Error("start failed"));
  await form.run({ type: "start" });
  await form.poll();
  expect(form.getState()).toMatchObject({
    error: "start failed",
    status: { logs: "service logs" },
  });
  form.cancel();
  await form.poll();
  expect(form.getState().installation).toBeNull();
});
it("does not seed a saved port over an edit made before the first poll finishes", async () => {
  const { form, request } = setup();
  const pending = deferred<ModelGatewayStatus>();
  request.mockReturnValueOnce(pending.promise);
  const polling = form.poll();
  form.setPort("4600");
  pending.resolve({ ...status, port: 4500 });
  await polling;
  expect(form.getState().port).toBe("4600");
});
it.each(["", "1023", "65536", "4.5", "Infinity"])(
  "rejects invalid port %s before checking",
  async (port) => {
    const { form, request } = setup();
    form.setPort(port);
    await form.check();
    expect(request).not.toHaveBeenCalled();
    expect(form.getState()).toMatchObject({
      canCheck: false,
      portError: "端口必须是 1024–65535 的整数",
    });
  },
);
it.each([
  {
    ...inspected,
    installation: { ...inspected.installation!, canInstall: false },
  },
  {
    ...inspected,
    installation: { ...inspected.installation!, confirmationId: undefined },
  },
  status,
])("never installs an unconfirmed or invalid inspection", async (result) => {
  const { form, request } = setup(result);
  await form.check();
  await form.confirm();
  expect(request.mock.calls.map(([action]) => action.type)).toEqual(["inspect"]);
  expect(form.getState().canConfirm).toBe(false);
});
it("blocks duplicate installs, keeps final actions, and consumes confirmation on failure", async () => {
  const { form, request } = setup();
  await form.check();
  const pending = deferred<ModelGatewayStatus>();
  request.mockReturnValueOnce(pending.promise);
  const installing = form.confirm();
  await form.confirm();
  form.setPath("python", "/ignored-during-install");
  expect(request).toHaveBeenCalledTimes(2);
  expect(form.getState()).toMatchObject({ busy: "install", paths });
  pending.resolve({ ...inspected, stage: "python" });
  await installing;
  expect(form.getState()).toMatchObject({
    disabled: true,
    installation: inspected.installation,
    canConfirm: false,
  });
  request.mockResolvedValueOnce({ ...status, stage: "ready" });
  await form.poll();
  await form.check();
  request.mockRejectedValueOnce(new Error("plan expired; check again"));
  await form.confirm();
  await form.confirm();
  expect(form.getState()).toMatchObject({
    busy: null,
    canConfirm: false,
    error: "plan expired; check again",
  });
  expect(request.mock.calls.map(([action]) => action.type)).toEqual([
    "inspect",
    "install",
    "status",
    "inspect",
    "install",
  ]);
});
it("preserves old-host service actions without sending inspect or install", async () => {
  const request = vi.fn(async (_action: ModelGatewayAction) => status);
  const form = openModelGatewayForm({
    request,
    canManage: true,
    canInstall: false,
  });
  await form.check();
  await form.confirm();
  await form.run({ type: "start" });
  expect(request.mock.calls).toEqual([[{ type: "start" }]]);
});
it("refreshes final installation versions without replacing an unconfirmed plan or restoring an invalidated one", async () => {
  const { form, request } = setup();
  await form.check();
  const completed = {
    ...inspected,
    stage: "ready" as const,
    installation: { ...inspected.installation!, pythonVersion: "3.12.13" },
  };
  request.mockResolvedValueOnce(completed);
  await form.poll();
  expect(form.getState().installation?.pythonVersion).toBe("3.12.12");
  await form.confirm();
  request.mockResolvedValueOnce(completed);
  await form.poll();
  expect(form.getState().installation?.pythonVersion).toBe("3.12.13");
  expect(form.getState().canConfirm).toBe(false);
  form.setPath("python", "~/next");
  request.mockResolvedValueOnce(completed);
  await form.poll();
  expect(form.getState().installation).toBeNull();
});
it("treats whitespace-only inputs as blank defaults", async () => {
  const { form, request } = setup();
  form.setPath("python", "   ");
  await form.check();
  expect(request).toHaveBeenCalledWith({ type: "inspect", port: 4000 });
  expect(form.getState().paths).toEqual(paths);
});
it("shows host paths before checking and omits untouched defaults from inspection", async () => {
  const request = vi.fn(async (action: ModelGatewayAction) =>
    action.type === "status" ? { ...status, paths } : inspected,
  );
  const form = openModelGatewayForm({ request, canManage: true, canInstall: true });
  await form.poll();
  expect(form.getState().paths).toEqual(paths);
  await form.check();
  expect(request).toHaveBeenLastCalledWith({ type: "inspect", port: 4000 });
  expect(form.getState().paths).toEqual(paths);
});
it("seeds host paths without overwriting earlier edits", async () => {
  const request = vi.fn(async (action: ModelGatewayAction) =>
    action.type === "status" ? { ...status, paths } : inspected,
  );
  const form = openModelGatewayForm({ request, canManage: true, canInstall: true });
  form.setPath("python", "~/edited");
  await form.poll();
  expect(form.getState().paths).toEqual({ ...paths, python: "~/edited" });
  await form.check();
  expect(request).toHaveBeenLastCalledWith({
    type: "inspect",
    port: 4000,
    paths: { python: "~/edited" },
  });
  expect(form.getState().paths).toEqual({ ...paths, python: "~/edited" });
});
it("diagnoses the current port and paths, then clears stale checks when inputs change", async () => {
  const { form, request } = setup();
  const checks = [
    { id: "python", label: "Python", status: "pass" as const, message: "Python 3.12.12" },
    { id: "pip", label: "pip", status: "fail" as const, message: "venv 缺少 pip" },
  ];
  request.mockResolvedValueOnce({ ...status, checks });
  form.setPath("python", "~/custom python");
  await form.diagnose();
  expect(request).toHaveBeenLastCalledWith({
    type: "diagnose",
    port: 4000,
    paths: { python: "~/custom python" },
  });
  expect(form.getState().checks).toEqual(checks);
  form.setPort("4600");
  expect(form.getState().checks).toBeNull();
});
it("does not diagnose an invalid port", async () => {
  const { form, request } = setup();
  form.setPort("80");
  await form.diagnose();
  expect(request).not.toHaveBeenCalled();
});
