import { describe, expect, it } from "vitest";
import {
  buildSavePayload,
  createDefaultFormState,
  createEmptyRoute,
  createEmptyTarget,
  formFromStatus,
  moveDraft,
  validateForm,
} from "./model-aggregator-form";
import type { ModelAggregatorStatus } from "@getpaseo/protocol/model-aggregator";

function validForm() {
  const form = createDefaultFormState();
  const target = createEmptyTarget();
  target.id = "t1";
  target.name = "Ferry";
  target.baseUrl = "http://127.0.0.1:8790/v1";
  target.authKind = "none";
  target.secretRef = "target-t1-key";
  const route = createEmptyRoute("t1");
  route.id = "r1";
  route.match = "prefix";
  route.pattern = "ferry-";
  route.priority = "100";
  form.targets = [target];
  form.routes = [route];
  form.defaultTargetId = "t1";
  return form;
}

describe("aggregator form model", () => {
  it("builds a valid config and only includes freshly typed secrets", () => {
    const form = validForm();
    form.targets[0]!.authKind = "bearer";
    form.targets[0]!.secretInput = "sk-secret";
    const { config, secrets } = buildSavePayload(form);
    expect(config.port).toBe(8791);
    expect(config.targets[0]!.auth).toEqual({ type: "bearer", secretRef: "target-t1-key" });
    expect(config.routes[0]).toMatchObject({ pattern: "ferry-", priority: 100, targetId: "t1" });
    expect(secrets).toEqual({ "target-t1-key": "sk-secret" });
  });

  it("omits secrets when the input is blank so stored keys survive", () => {
    const form = validForm();
    form.targets[0]!.authKind = "bearer";
    form.targets[0]!.secretConfigured = true;
    const { secrets } = buildSavePayload(form);
    expect(secrets).toEqual({});
  });

  it("validates loopback host, port range, urls and references", () => {
    const form = validForm();
    expect(validateForm(form)).toEqual([]);
    form.host = "0.0.0.0";
    form.port = "80";
    form.targets[0]!.baseUrl = "not-a-url";
    form.routes[0]!.targetId = "missing";
    form.routes[0]!.match = "wildcard";
    form.routes[0]!.pattern = "abc";
    const fields = validateForm(form).map((i) => i.field);
    expect(fields).toContain("host");
    expect(fields).toContain("port");
    expect(fields).toContain("target:t1");
    expect(fields).toContain("route:r1");
  });

  it("requires a wildcard pattern to contain a star", () => {
    const form = validForm();
    form.routes[0]!.match = "wildcard";
    form.routes[0]!.pattern = "ep-*";
    expect(validateForm(form).some((i) => i.field === "route:r1")).toBe(false);
  });

  it("moves drafts within bounds", () => {
    expect(moveDraft([1, 2, 3], 0, -1)).toEqual([1, 2, 3]);
    expect(moveDraft([1, 2, 3], 0, 1)).toEqual([2, 1, 3]);
    expect(moveDraft([1, 2, 3], 2, 1)).toEqual([1, 2, 3]);
  });

  it("round-trips a sanitized status into editable drafts without secrets", () => {
    const status = {
      config: {
        version: 1,
        name: "agg",
        host: "127.0.0.1",
        port: 8791,
        autostart: true,
        defaultTargetId: "t1",
        maxBodyBytes: 1024,
        targets: [
          {
            id: "t1",
            name: "Ark",
            baseUrl: "https://ark.example/api/v3",
            auth: { type: "bearer", secretRef: "ref" },
          },
        ],
        routes: [
          {
            id: "r1",
            name: "",
            match: "exact",
            pattern: "m",
            priority: 1,
            targetId: "t1",
            enabled: true,
          },
        ],
      },
      targets: [
        {
          id: "t1",
          name: "Ark",
          baseUrl: "https://ark.example/api/v3",
          auth: { type: "bearer", secretRef: "ref" },
          secretConfigured: true,
        },
      ],
    } as unknown as ModelAggregatorStatus;
    const form = formFromStatus(status);
    expect(form.targets[0]!.secretConfigured).toBe(true);
    expect(form.targets[0]!.secretInput).toBe("");
    expect(form.routes[0]!.priority).toBe("1");
  });
});
