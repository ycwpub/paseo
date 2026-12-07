import { expect, it } from "vitest";
import { DaemonResourceRpcClient, type FeatureRpcRequest } from "./daemon-resource-rpc-client.js";

it("correlates task inspection with its dotted response without fallback requests", async () => {
  const requests: Parameters<FeatureRpcRequest>[0][] = [];
  const transport: FeatureRpcRequest = async (request) => {
    requests.push(request);
    return { requestId: "r", inspection: null, error: null };
  };
  const client = new DaemonResourceRpcClient(transport);
  expect("inspectAlertTroubleshooterTask" in client).toBe(true);
  await client.inspectAlertTroubleshooterTask({
    pluginId: "plugin",
    appId: "app",
    projectId: "project",
    taskId: "task",
    validateResource: true,
  });
  expect(requests).toEqual([
    {
      message: {
        type: "plugin.alert_troubleshooter.task.inspect.request",
        pluginId: "plugin",
        appId: "app",
        projectId: "project",
        taskId: "task",
        validateResource: true,
      },
      responseType: "plugin.alert_troubleshooter.task.inspect.response",
      timeout: 40_000,
    },
  ]);
});
