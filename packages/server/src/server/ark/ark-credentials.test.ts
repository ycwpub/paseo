import { expect, test } from "vitest";
import { resolveArkCredential } from "./ark-credentials.js";

test("resolves a referenced environment variable without shell fallback", async () => {
  const result = await resolveArkCredential("EXAMPLE_KEY", {
    env: { EXAMPLE_KEY: "private-value" },
    readShell: async () => {
      throw new Error("should not run");
    },
  });
  expect(result).toEqual({ status: "found", source: "environment", value: "private-value" });
});
test("reads a missing variable from the host login shell", async () => {
  expect(
    await resolveArkCredential("EXAMPLE_KEY", { env: {}, readShell: async () => "shell-value" }),
  ).toEqual({ status: "found", source: "login-shell", value: "shell-value" });
});
test("reports empty, missing and unreadable credentials separately", async () => {
  expect((await resolveArkCredential("EXAMPLE_KEY", { env: { EXAMPLE_KEY: "" } })).status).toBe(
    "empty",
  );
  expect(
    (await resolveArkCredential("EXAMPLE_KEY", { env: {}, readShell: async () => undefined }))
      .status,
  ).toBe("missing");
  expect(
    (
      await resolveArkCredential("EXAMPLE_KEY", {
        env: {},
        readShell: async () => {
          throw new Error("private-error");
        },
      })
    ).status,
  ).toBe("unreadable");
});
test("rejects shell expressions instead of executing them", async () => {
  await expect(resolveArkCredential("KEY; touch /tmp/invalid")).rejects.toThrow(
    "environment variable",
  );
});
