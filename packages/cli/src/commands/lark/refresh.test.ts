import { beforeEach, describe, expect, it, vi } from "vitest";

const refreshLarkSubstituteModes = vi.fn(async () => ({
  requestId: "req-1",
  modes: [{ id: "mode-1" }, { id: "mode-2" }],
  error: null,
}));
const close = vi.fn(async () => undefined);

vi.mock("../../utils/client.js", () => ({
  buildDaemonConnectionCommandError: vi.fn(({ error }: { error: unknown }) => error),
  connectToDaemon: vi.fn(async () => ({
    refreshLarkSubstituteModes,
    close,
  })),
}));

import { createLarkRefreshCommand, runLarkRefreshCommand } from "./refresh.js";

beforeEach(() => {
  vi.clearAllMocks();
});

describe("lark refresh command", () => {
  it("registers the refresh subcommand", () => {
    expect(createLarkRefreshCommand().name()).toBe("refresh");
  });

  it("refreshes substitute modes from storage and returns the mode count", async () => {
    const result = await runLarkRefreshCommand({}, {} as never);

    expect(refreshLarkSubstituteModes).toHaveBeenCalledOnce();
    expect(result.data).toEqual({ modes: 2 });
    expect(close).toHaveBeenCalledOnce();
  });

  it("surfaces the server rejection and still closes the daemon connection", async () => {
    refreshLarkSubstituteModes.mockResolvedValueOnce({
      requestId: "req-2",
      modes: [],
      error: "配置文件解析失败",
    });

    await expect(runLarkRefreshCommand({}, {} as never)).rejects.toMatchObject({
      code: "LARK_REFRESH_FAILED",
      message: "配置文件解析失败",
    });
    expect(close).toHaveBeenCalledOnce();
  });
});
