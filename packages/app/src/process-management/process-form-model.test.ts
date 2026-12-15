import { describe, expect, it } from "vitest";
import { openProcessForm } from "./process-form-model";

function validForm() {
  const model = openProcessForm();
  model.setField("name", "本地 API");
  model.setField("command", "npm run start");
  model.setField("cwd", "/tmp/service");
  model.setField("port", "18791");
  return model;
}

describe("process form", () => {
  it("supports direct executable arguments and environment references", () => {
    const model = validForm();
    model.setField("command", "");
    model.setField("executable", "/usr/bin/node");
    model.setField("args", '["server.js", "--port", "18791"]');
    model.setField("env", '{"API_KEY":"SERVICE_API_KEY"}');
    expect(model.getConfig()).toMatchObject({
      executable: "/usr/bin/node",
      args: ["server.js", "--port", "18791"],
      env: { API_KEY: "SERVICE_API_KEY" },
    });
    model.setField("env", '{"API_KEY":"actual-secret-value"}');
    expect(model.getState().canSave).toBe(false);
    model.setField("env", "{}");
    model.setField("args", "[1]");
    expect(model.getState().canSave).toBe(false);
  });

  it("requires command, directory and an integer TCP port", () => {
    const model = validForm();
    expect(model.getState().canSave).toBe(true);
    for (const port of ["", "0", "65536", "1.5", "12x", "-1"]) {
      model.setField("port", port);
      expect(model.getState().canSave).toBe(false);
      expect(model.getState().errors.port).toBeTruthy();
    }
  });

  it("creates config without activating startup or recovery by default", () => {
    expect(validForm().getConfig()).toMatchObject({
      name: "本地 API",
      command: "npm run start",
      cwd: "/tmp/service",
      port: 18791,
      autoStart: false,
      autoRestart: false,
      kind: "command",
    });
  });

  it("starts an independent blank form after editing", () => {
    const edit = openProcessForm({ ...validForm().getConfig(), id: "svc-1" });
    edit.setField("name", "修改名称");
    expect(edit.getConfig().id).toBe("svc-1");
    expect(openProcessForm().getState().fields.name).toBe("");
  });

  it("treats a user-supplied Ferry command as an ordinary process", () => {
    const model = validForm();
    model.setField("name", "Ferry");
    model.setField("command", "ferry start --port 8790");
    model.setField("port", "8790");
    expect(model.getConfig()).toMatchObject({
      name: "Ferry",
      port: 8790,
      kind: "command",
      autoStart: false,
    });
    model.setField("autoRestart", true);
    expect(model.getConfig().autoStart).toBe(false);
    expect(model.getConfig().autoRestart).toBe(true);
  });

  it("retains advanced fields when editing an existing config", () => {
    const config = {
      ...validForm().getConfig(),
      id: "svc-2",
      healthUrl: "http://127.0.0.1:18791/health",
      stopCommand: "service stop",
      statusCommand: "service status",
      startupTimeoutMs: 12000,
      stopTimeoutMs: 4000,
      autoRestart: true,
    };
    const model = openProcessForm(config);
    model.setField("name", "新名称");
    expect(model.getConfig()).toMatchObject({ ...config, name: "新名称" });
  });

  it("rejects credential URLs and non-HTTP health probes", () => {
    const model = validForm();
    for (const healthUrl of ["file:///tmp/key", "http://user:pass@localhost:18791/", "invalid"]) {
      model.setField("healthUrl", healthUrl);
      expect(model.getState().canSave).toBe(false);
    }
    model.setField("healthUrl", "http://127.0.0.1:18791/health");
    expect(model.getState().canSave).toBe(true);
  });

  it("publishes updates without reconstructing user input", () => {
    const model = validForm();
    let updates = 0;
    const unsubscribe = model.subscribe(() => updates++);
    model.setField("name", "保留输入");
    model.setField("autoStart", true);
    expect(model.getState().fields.name).toBe("保留输入");
    expect(updates).toBe(2);
    unsubscribe();
    model.setField("name", "仍可编辑");
    expect(updates).toBe(2);
  });
});
