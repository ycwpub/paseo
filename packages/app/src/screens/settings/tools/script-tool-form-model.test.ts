import { spawnSync } from "node:child_process";
import { describe, expect, it, vi } from "vitest";
import {
  openScriptToolForm,
  SCRIPT_TOOL_TEMPLATES,
  type ScriptToolGateway,
} from "./script-tool-form-model";

const tool = {
  id: "echo_input",
  name: "Echo",
  description: "Echo JSON",
  type: "python" as const,
  code: "import json, sys\nprint(json.dumps(json.load(sys.stdin)))",
  inputSchema: { type: "object", properties: {} },
  outputSchema: { type: "object" },
  timeoutMs: 4000,
};

function gateway() {
  return {
    inspectCliTool: vi.fn<ScriptToolGateway["inspectCliTool"]>(async () => ({
      tool,
      version: "v1",
      error: null,
    })),
    saveCliTool: vi.fn<ScriptToolGateway["saveCliTool"]>(async (saved) => ({
      tool: saved,
      version: "v2",
      error: null,
    })),
    deleteCliTool: vi.fn<ScriptToolGateway["deleteCliTool"]>(async (id) => ({ id, error: null })),
    runCliTool: vi.fn<ScriptToolGateway["runCliTool"]>(async () => ({
      output: { ok: true },
      stdout: '{"ok":true}',
      stderr: "log",
      exitCode: 0,
      error: null,
    })),
  } satisfies ScriptToolGateway;
}

function create(g = gateway()) {
  const form = openScriptToolForm({
    serverId: "host-a",
    gateway: g,
    connected: true,
    supported: true,
  });
  form.setField("id", "echo_input");
  form.setField("description", "Echo JSON");
  return { form, g };
}

describe("script tool form", () => {
  it("creates with a null version and enables testing only after save", async () => {
    const { form, g } = create();
    expect(form.getState().canSave).toBe(true);
    expect(form.getState().canRun).toBe(false);
    await form.run();
    expect(g.runCliTool).not.toHaveBeenCalled();
    await form.save();
    expect(g.saveCliTool).toHaveBeenCalledWith(
      expect.objectContaining({ id: "echo_input", type: "bash" }),
      null,
    );
    expect(form.getState().canRun).toBe(true);
    form.setField("id", "renamed");
    expect(form.getState().fields.id).toBe("echo_input");
  });

  it("inspects each fresh edit, seeds every field, and uses its version for save/delete", async () => {
    const g = gateway();
    const form = openScriptToolForm({
      serverId: "host-a",
      id: tool.id,
      gateway: g,
      connected: true,
      supported: true,
    });
    expect(form.getState().canSave).toBe(false);
    await form.load();
    expect(form.getState().fields).toMatchObject({
      id: tool.id,
      name: tool.name,
      type: "python",
      code: tool.code,
      timeoutMs: "4000",
    });
    form.setField("id", "other");
    form.setField("code", "changed");
    await form.save();
    expect(g.saveCliTool).toHaveBeenCalledWith(
      expect.objectContaining({ id: tool.id, code: "changed" }),
      "v1",
    );
    await form.delete();
    expect(g.deleteCliTool).toHaveBeenCalledWith(tool.id, "v2");
    expect(create().form.getState().fields.code).toBe(SCRIPT_TOOL_TEMPLATES.bash);
  });

  it("keeps failed-save drafts and the original version through refresh/reconnect", async () => {
    const g = gateway();
    g.saveCliTool.mockResolvedValue({ tool: null, version: null, error: "Version conflict" });
    const form = openScriptToolForm({
      serverId: "host-a",
      id: tool.id,
      gateway: g,
      connected: true,
      supported: true,
    });
    await form.load();
    form.setField("code", "draft");
    await form.save();
    form.applyRuntime({ gateway: g, connected: false, supported: true });
    expect(form.getState().canSave).toBe(false);
    form.applyRuntime({ gateway: g, connected: true, supported: true });
    await form.load();
    expect(g.inspectCliTool).toHaveBeenCalledOnce();
    expect(form.getState().fields.code).toBe("draft");
    expect(form.getState().version).toBe("v1");
    expect(form.getState().error).toBe("Version conflict");
  });

  it("runs by saved id and parsed test input even with invalid unsaved code/schema", async () => {
    const { form, g } = create();
    await form.save();
    form.setField("code", "unsaved");
    form.setField("inputSchema", "{bad");
    form.setTestInput('{"message":"hello"}');
    expect(form.getState().dirty).toBe(true);
    expect(form.getState().canSave).toBe(false);
    expect(form.getState().canRun).toBe(true);
    await form.run();
    expect(g.runCliTool).toHaveBeenCalledWith("echo_input", { message: "hello" });
    expect(form.getState().result).toMatchObject({
      output: { ok: true },
      stderr: "log",
      exitCode: 0,
    });
    form.setTestInput("[]");
    expect(form.getState().canRun).toBe(false);
  });

  it.each([
    ["id", "Upper", "invalidId"],
    ["description", "", "required"],
    ["code", "", "required"],
    ["inputSchema", "[]", "schemaObject"],
    ["inputSchema", '{"type":"string"}', "inputObject"],
    ["outputSchema", "{", "invalidJson"],
    ["timeoutMs", "999", "invalidTimeout"],
  ] as const)("validates %s locally before calling the host", async (field, value, error) => {
    const { form, g } = create();
    form.setField(field, value);
    expect(form.getState().errors[field]).toBe(error);
    await form.save();
    expect(g.saveCliTool).not.toHaveBeenCalled();
  });

  it("blocks transient operations when disconnected or unsupported", async () => {
    const { form, g } = create();
    form.applyRuntime({ gateway: g, connected: false, supported: true });
    await form.save();
    await form.run();
    await form.delete();
    expect(g.saveCliTool).not.toHaveBeenCalled();
    form.applyRuntime({ gateway: g, connected: true, supported: false });
    expect(form.getState().canSave).toBe(false);
  });

  it("can retry an inspect error after reconnecting without allowing a blank overwrite", async () => {
    const g = gateway();
    g.inspectCliTool.mockRejectedValueOnce(new Error("Read failed"));
    const form = openScriptToolForm({
      serverId: "host-a",
      id: tool.id,
      gateway: g,
      connected: false,
      supported: true,
    });
    await form.load();
    expect(g.inspectCliTool).not.toHaveBeenCalled();
    form.applyRuntime({ gateway: g, connected: true, supported: true });
    await form.load();
    expect(form.getState().resolution).toBe("error");
    expect(form.getState().canSave).toBe(false);
    await form.load();
    expect(form.getState().resolution).toBe("complete");
    expect(form.getState().fields.code).toBe(tool.code);
  });

  it("retains structured run errors and a draft after a failed delete", async () => {
    const { form, g } = create();
    await form.save();
    g.runCliTool.mockResolvedValue({
      output: null,
      stdout: "null",
      stderr: "failure log",
      exitCode: 7,
      error: "Invalid output",
    });
    await form.run();
    expect(form.getState().result).toMatchObject({
      output: null,
      stderr: "failure log",
      exitCode: 7,
      error: "Invalid output",
    });
    form.setField("code", "draft");
    g.deleteCliTool.mockResolvedValue({ id: tool.id, error: "Version conflict" });
    expect(await form.delete()).toBe(false);
    expect(form.getState().fields.code).toBe("draft");
    expect(form.getState().version).toBe("v2");
  });

  it("retains in-flight edits after a successful save and blocks duplicate submissions", async () => {
    const { form, g } = create();
    let finish!: (value: Awaited<ReturnType<ScriptToolGateway["saveCliTool"]>>) => void;
    g.saveCliTool.mockImplementation(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    const saving = form.save();
    await form.save();
    form.setField("code", "new draft");
    finish({
      tool: { ...tool, type: "bash", code: SCRIPT_TOOL_TEMPLATES.bash },
      version: "v2",
      error: null,
    });
    await saving;
    expect(g.saveCliTool).toHaveBeenCalledOnce();
    expect(form.getState().fields.code).toBe("new draft");
    expect(form.getState().dirty).toBe(true);
  });

  it("locks a new tool's identity during save and unlocks it after a failed creation", async () => {
    const { form, g } = create();
    let finish!: (value: Awaited<ReturnType<ScriptToolGateway["saveCliTool"]>>) => void;
    g.saveCliTool.mockImplementation(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    const saving = form.save();
    expect(form.getState().idLocked).toBe(true);
    form.setField("id", "other");
    expect(form.getState().fields.id).toBe("echo_input");
    finish({ tool: null, version: null, error: "Duplicate tool" });
    await saving;
    expect(form.getState().idLocked).toBe(false);
    form.setField("id", "other");
    expect(form.getState().fields.id).toBe("other");
  });

  it("ignores late inspect results after closing or switching hosts", async () => {
    const g = gateway();
    let finish!: (value: Awaited<ReturnType<ScriptToolGateway["inspectCliTool"]>>) => void;
    g.inspectCliTool.mockImplementation(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    const form = openScriptToolForm({
      serverId: "host-a",
      id: tool.id,
      gateway: g,
      connected: true,
      supported: true,
    });
    const loading = form.load();
    const listener = vi.fn();
    form.subscribe(listener);
    form.close();
    finish({ tool, version: "v1", error: null });
    await loading;
    expect(listener).not.toHaveBeenCalled();
  });

  it.each(["bash", "python"] as const)("provides an executable %s stdin JSON template", (type) => {
    const result = spawnSync(
      type === "bash" ? "bash" : "python3",
      ["-c", SCRIPT_TOOL_TEMPLATES[type]],
      { input: '{"message":"hello"}', encoding: "utf8" },
    );
    expect(result.status).toBe(0);
    expect(JSON.parse(result.stdout)).toEqual({ message: "hello" });
  });
});
