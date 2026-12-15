import { expect, it } from "vitest";
import { manageProcess } from "./process-management-client.js";

it("returns typed results and throws server failures without masking them", async () => {
  const result = { processes: [], capabilities: { platform: "darwin", autoStart: true } };
  expect(
    await manageProcess(
      {
        requestProcessManagement: async (action) => {
          expect(action).toEqual({ type: "list" });
          return { requestId: "r", result, error: null };
        },
      },
      { type: "list" },
    ),
  ).toEqual(result);
  await expect(
    manageProcess(
      {
        requestProcessManagement: async () => ({
          requestId: "r",
          result: null,
          error: "Port conflict",
        }),
      },
      { type: "start", id: "http" },
    ),
  ).rejects.toThrow("Port conflict");
  await expect(
    manageProcess(
      { requestProcessManagement: async () => ({ requestId: "r", result: null, error: null }) },
      { type: "list" },
    ),
  ).rejects.toThrow("Missing process management result");
});
