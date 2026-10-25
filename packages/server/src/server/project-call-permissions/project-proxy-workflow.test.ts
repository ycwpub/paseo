import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { resolveWorkflowCommandEnvironment } from "../workflow/command-environment.js";

describe.skipIf(process.platform === "win32")("Workflow observation credentials", () => {
  it("does not retain another Project proxy credential in login-shell startup", async () => {
    const directory = await mkdtemp(path.join(tmpdir(), "paseo-observation-login-"));
    const shell = path.join(directory, "login-shell");
    await writeFile(
      shell,
      '#!/bin/sh\nprintf "__PASEO_WORKFLOW_ENVIRONMENT__\\0"\nexport SEEN_PROXY="$HTTP_PROXY"\nenv -0\n',
      { mode: 0o700 },
    );
    try {
      for (const token of ["abcdefghijklmnop", "ponmlkjihgfedcba"]) {
        const proxy = `http://paseo:${token}@127.0.0.1:43123`;
        const result = await resolveWorkflowCommandEnvironment(
          { inherit: "login-shell", variables: { HTTP_PROXY: "http://incorrect" } },
          {
            baseEnvironment: { SHELL: shell, PATH: "/usr/bin:/bin" },
            networkEnvironment: { HTTP_PROXY: proxy },
          },
        );
        expect(result.env.HTTP_PROXY).toBe(proxy);
        expect(result.env.SEEN_PROXY).toBe(proxy);
      }
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });
});
