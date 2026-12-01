import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vitest";
import { assertDoubaoAuditInactive } from "./audit-boundary.js";
import { createProjectToolAuditLaunchContext } from "../../../project-call-permissions/project-tool-audit-bridge.js";
import { readProjectConfigForProject } from "../../../project/project-config-storage.js";

describe("Doubao audit boundary", () => {
  it("accepts an inactive daemon bridge and refuses policies enabled after creation", async () => {
    const root = await mkdtemp(join(tmpdir(), "doubao-audit-"));
    try {
      const context = createProjectToolAuditLaunchContext({
        paseoHome: root,
        projectId: "project-test",
        provider: "doubao",
        rootPath: root,
        agentId: "agent-test",
        cwd: root,
        hookCliPath: "paseo",
      });
      expect(() => assertDoubaoAuditInactive(context)).not.toThrow();
      await writeFile(
        join(root, "config.json"),
        JSON.stringify({
          daemon: { toolAudit: { enabled: true, rules: [] } },
        }),
      );
      expect(() => assertDoubaoAuditInactive(context)).toThrow(/enabled/);
      await writeFile(join(root, "config.json"), "{}");
      const project = readProjectConfigForProject({
        paseoHome: root,
        project: { projectId: "project-test", rootPath: root },
      });
      if (!project.ok) throw new Error(project.error.code);
      await mkdir(dirname(project.configPath), { recursive: true });
      await writeFile(
        project.configPath,
        JSON.stringify({
          project: { permissions: { toolAudit: { enabled: true, rules: [] } } },
        }),
      );
      expect(() => assertDoubaoAuditInactive(context)).toThrow(/enabled/);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
  it("rejects a supplied audit requirement whose policy cannot be verified", () => {
    expect(() =>
      assertDoubaoAuditInactive({
        projectToolAuditor: { audit: async () => ({ allowed: false, reason: "denied" }) },
      }),
    ).toThrow(/auditing/);
    expect(() =>
      assertDoubaoAuditInactive({
        projectToolAuditHook: { command: "audit", timeoutSec: 10 },
        env: { PASEO_PROJECT_TOOL_AUDIT_CONTEXT: "invalid" },
      }),
    ).toThrow();
  });
});
