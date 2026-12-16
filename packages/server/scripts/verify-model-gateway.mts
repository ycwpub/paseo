import { createServer, type ServerResponse } from "node:http";
import { spawn } from "node:child_process";
import { mkdtemp, open, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {
  installGatewayPython,
  installLiteLLM,
  writeGatewayConfiguration,
} from "../src/server/model-gateway/installer.js";
import { GatewayAutostart } from "../src/server/model-gateway/autostart.js";
import { ArkConnectionSchema, type WireApi } from "@getpaseo/protocol/ark-models";
import { arkGatewayRoutes } from "../src/server/ark/ark-model-gateway.js";

const directory =
  process.env.MODEL_GATEWAY_TEST_DIRECTORY ??
  (await mkdtemp(path.join(os.tmpdir(), "independent-litellm-")));
console.log("Independent test directory:", directory);
const runtime = process.env.MODEL_GATEWAY_TEST_DIRECTORY
  ? undefined
  : await installGatewayPython(directory);
if (runtime) await installLiteLLM(runtime);
const python = runtime?.python ?? path.join(directory, "venv/bin/python");
const text = "PASEO_MODEL_CONNECTION_OK";
const toolName = "gateway_echo";
const nativeRoute = (wire: WireApi) => (wire === "chat_completions" ? "chat/completions" : wire);

function nativeResponse(wire: WireApi, model: string, tool: boolean) {
  if (wire === "responses")
    return {
      id: "resp_test",
      object: "response",
      created_at: 1234567890,
      status: "completed",
      model,
      output: tool
        ? [
            {
              type: "function_call",
              id: "fc_test",
              call_id: "call_test",
              name: toolName,
              arguments: "{}",
              status: "completed",
            },
          ]
        : [
            {
              type: "message",
              id: "msg_test",
              role: "assistant",
              status: "completed",
              content: [{ type: "output_text", text, annotations: [] }],
            },
          ],
      usage: { input_tokens: 5, output_tokens: 5, total_tokens: 10 },
    };
  if (wire === "messages")
    return {
      id: "msg_test",
      type: "message",
      role: "assistant",
      model,
      stop_reason: tool ? "tool_use" : "end_turn",
      content: tool
        ? [{ type: "tool_use", id: "call_test", name: toolName, input: {} }]
        : [{ type: "text", text }],
      usage: { input_tokens: 5, output_tokens: 5 },
    };
  return {
    id: "chatcmpl-test",
    object: "chat.completion",
    created: 1234567890,
    model,
    choices: [
      {
        index: 0,
        finish_reason: tool ? "tool_calls" : "stop",
        message: tool
          ? {
              role: "assistant",
              content: null,
              tool_calls: [
                {
                  id: "call_test",
                  type: "function",
                  function: { name: toolName, arguments: "{}" },
                },
              ],
            }
          : { role: "assistant", content: text },
      },
    ],
    usage: { prompt_tokens: 5, completion_tokens: 5, total_tokens: 10 },
  };
}
function streamChat(res: ServerResponse, model: string) {
  res.setHeader("content-type", "text/event-stream");
  for (const delta of [{ role: "assistant", content: "" }, { content: text }, {}]) {
    res.write(
      "data: " +
        JSON.stringify({
          id: "chatcmpl-stream",
          object: "chat.completion.chunk",
          created: 1234567890,
          model,
          choices: [{ index: 0, delta, finish_reason: Object.keys(delta).length ? null : "stop" }],
        }) +
        "\n\n",
    );
  }
  res.end("data: [DONE]\n\n");
}
async function unusedPort() {
  const server = createServer();
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = (server.address() as { port: number }).port;
  await new Promise<void>((resolve) => server.close(() => resolve()));
  return port;
}

async function waitHealthy(gatewayPort: number, exited: () => boolean = () => false) {
  for (let attempt = 0; attempt < 90; attempt++) {
    try {
      const response = await fetch(`http://127.0.0.1:${gatewayPort}/health/liveliness`, {
        signal: AbortSignal.timeout(2000),
      });
      if (response.ok) return;
    } catch {
      /* Startup. */
    }
    if (exited()) throw new Error("Python gateway exited during startup");
    await new Promise((r) => setTimeout(r, 1000));
  }
  throw new Error("Gateway health timeout");
}

function requestTools(route: string) {
  const parameters = { type: "object", properties: {} };
  if (route === "messages")
    return [{ name: toolName, description: "Echo", input_schema: parameters }];
  if (route === "responses")
    return [{ type: "function", name: toolName, description: "Echo", parameters }];
  return [{ type: "function", function: { name: toolName, description: "Echo", parameters } }];
}
async function testRoutes(gatewayPort: number, token: string, wire: WireApi) {
  for (const route of ["chat/completions", "responses", "messages"]) {
    for (const tool of [false, true]) {
      const request = {
        model: "ark-independent/test-model",
        ...(route === "responses"
          ? { input: "hello" }
          : { messages: [{ role: "user", content: "hello" }], max_tokens: 64 }),
        ...(tool ? { tools: requestTools(route) } : {}),
      };
      const response = await fetch(`http://127.0.0.1:${gatewayPort}/v1/${route}`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: "Bearer " + token,
          "x-api-key": token,
          "anthropic-version": "2023-06-01",
        },
        body: JSON.stringify(request),
        signal: AbortSignal.timeout(30000),
      });
      const body = await response.text();
      if (!response.ok || !body.includes(tool ? toolName : text))
        throw new Error(
          `Gateway ${wire} → ${route} ${tool ? "tools" : "text"} failed: ${response.status} ${body.slice(0, 1200)}`,
        );
      console.log("PASS", wire, "→", route, tool ? "tool call" : "text");
    }
    if (wire === "chat_completions") {
      const response = await fetch(`http://127.0.0.1:${gatewayPort}/v1/${route}`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: "Bearer " + token,
          "x-api-key": token,
          "anthropic-version": "2023-06-01",
        },
        signal: AbortSignal.timeout(30000),
        body: JSON.stringify({
          model: "ark-independent/test-model",
          stream: true,
          ...(route === "responses"
            ? { input: "hello" }
            : { messages: [{ role: "user", content: "hello" }], max_tokens: 64 }),
        }),
      });
      const body = await response.text();
      if (!response.ok || !body.includes(text))
        throw new Error(`Stream failed for ${route}: ${response.status}`);
      console.log("PASS", wire, "→", route, "stream");
    }
  }
}
async function verify(wire: WireApi) {
  const calls: string[] = [];
  const upstream = createServer((req, res) => {
    if (req.method === "GET") {
      res.end(JSON.stringify({ object: "list", data: [] }));
      return;
    }
    let body = "";
    req.on("data", (chunk) => {
      body += chunk;
    });
    req.on("end", () => {
      if (req.url !== "/v1/" + nativeRoute(wire)) {
        res.writeHead(404);
        res.end(JSON.stringify({ error: { message: "Unsupported upstream route: " + req.url } }));
        return;
      }
      const input = JSON.parse(body || "{}");
      calls.push(req.url);
      if (input.stream && wire === "chat_completions") {
        streamChat(res, input.model);
        return;
      }
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify(nativeResponse(wire, input.model, !!input.tools?.length)));
    });
  });
  await new Promise<void>((resolve) => upstream.listen(0, "127.0.0.1", resolve));
  const port = (upstream.address() as { port: number }).port;
  const gatewayPort = await unusedPort();
  await writeGatewayConfiguration(
    directory,
    gatewayPort,
    await arkGatewayRoutes(
      ArkConnectionSchema.parse({
        id: "ark-independent",
        api_key: "TEST_GATEWAY_KEY",
        base_url: `http://127.0.0.1:${port}/v1`,
        wire_api: wire,
        endpoint: "test-model",
        agents: ["claude", "codex"],
      }),
      undefined,
      async () => ({ status: "found", value: "mock-upstream-secret" }),
    ),
  );
  const logfile = await open(path.join(directory, "test-service.log"), "w");
  const testHome = await mkdtemp(path.join(os.tmpdir(), "gateway-login-test-"));
  const autostart = new GatewayAutostart(
    directory,
    testHome,
    "dev.model-gateway.verify." + process.pid + "." + wire,
  );
  const useAutostart = process.env.MODEL_GATEWAY_TEST_AUTOSTART === "1";
  const child = useAutostart
    ? undefined
    : spawn(python, [path.join(directory, "runner.py")], {
        cwd: directory,
        env: { PATH: "/usr/bin:/bin", HOME: testHome },
        stdio: ["ignore", logfile.fd, logfile.fd],
      });
  try {
    if (useAutostart) {
      await autostart.register();
      await autostart.start();
    }
    const token = JSON.parse(
      await readFile(path.join(directory, "credentials.json"), "utf8"),
    ).gatewayToken;
    await waitHealthy(gatewayPort, () => !!child && child.exitCode !== null);
    console.log(
      "Healthy independent gateway:",
      wire,
      useAutostart ? "launchd" : "minimal environment",
    );
    await testRoutes(gatewayPort, token, wire);
    if (!calls.length) throw new Error("No upstream requests");
    if (useAutostart) {
      if (!(await autostart.running())) throw new Error("Independent login service is not running");
      const unitFile = await readFile(autostart.unitFile, "utf8");
      if (/Paseo.app|\.paseo|node/.test(unitFile))
        throw new Error("Login service depends on Paseo");
      console.log("PASS independent login service with RunAtLoad and KeepAlive");
      if (process.env.MODEL_GATEWAY_TEST_RESTART === "1") {
        await autostart.stop();
        if (await autostart.running()) throw new Error("Gateway did not stop");
        await autostart.start();
        await waitHealthy(gatewayPort);
        await testRoutes(gatewayPort, token, wire);
        console.log("PASS same-label independent LaunchAgent stop and restart");
      }
    }
  } finally {
    if (useAutostart) await autostart.stop();
    if (child) {
      child.kill("SIGTERM");
      await new Promise((r) => {
        child.once("exit", r);
        setTimeout(() => {
          child.kill("SIGKILL");
          r(null);
        }, 8000).unref();
      });
    }
    await logfile.close();
    await new Promise<void>((r) => upstream.close(() => r()));
    await rm(testHome, { recursive: true, force: true });
  }
}
for (const wire of ["chat_completions", "responses", "messages"] as const) {
  if (process.env.MODEL_GATEWAY_TEST_WIRE_API && process.env.MODEL_GATEWAY_TEST_WIRE_API !== wire)
    continue;
  await verify(wire);
}
console.log("All independent gateway checks passed; temporary login service removed.");
