import { createServer, type Server } from "node:http";
import { rm } from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import { writePrivateFileAtomic } from "../../../private-files.js";
import type { LarkSessionGroupTools } from "./group-tools.js";

const Request = z
  .object({
    agentId: z.string().min(1).max(256),
    invocationId: z.string().min(1).max(256).optional(),
    method: z.enum(["list", "members", "peers", "history", "wait", "send", "reply"]),
    params: z.record(z.string(), z.unknown()).default({}),
  })
  .strict();
const Page = z
  .object({
    limit: z.number().int().min(1).max(50).optional(),
    cursor: z.string().max(8192).optional(),
  })
  .strict();
const Send = z
  .object({ text: z.string().min(1).max(16000), requestId: z.string().min(1).max(256) })
  .strict();
const schemas = {
  members: z.object({}).strict(),
  peers: z.object({}).strict(),
  history: Page,
  wait: Page.extend({ timeoutMs: z.number().int().min(0).max(30000).optional() }),
  send: Send,
  reply: Send.extend({ messageId: z.string().min(1).max(256) }),
};
const manifest = Object.entries(schemas).map(([method, schema]) => ({
  name: `lark_group_${method}`,
  description: `Current authorized Lark session: ${method}. No caller-selected bot or chat.`,
  inputSchema: z.toJSONSchema(schema),
}));

export interface LarkGroupEntrypointHost {
  /** Validate the native agent bearer against readLarkInvocationContext, then return only the latest turn. */
  current(
    agentId: string,
    credential: string,
    requestedInvocation?: string,
  ): Promise<{ invocationId: string; tools: LarkSessionGroupTools }>;
}

// Self-contained because production CLI bundles do not retain server-module paths.
const client = String.raw`
import { readFile } from 'node:fs/promises';
import { createInterface } from 'node:readline';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
async function call(method, params = {}) {
  const { url } = JSON.parse(await readFile(path.join(path.dirname(fileURLToPath(import.meta.url)), 'endpoint.json'), 'utf8'));
  const agentId = process.env.PASEO_AGENT_ID;
  const credential = process.env.PASEO_AGENT_IDENTITY;
  if (!agentId || !credential) throw new Error('Native agent identity is required');
  const response = await fetch(url, { method: 'POST', headers: { authorization: 'Bearer ' + credential }, body: JSON.stringify({ agentId, method, params }), signal: AbortSignal.timeout(35000) });
  const value = await response.json();
  if (!response.ok) throw new Error('Lark group tool denied or unavailable');
  return value.result;
}
if (process.argv[2] !== '--stdio') {
  try { process.stdout.write(JSON.stringify(await call(process.argv[2], JSON.parse(process.argv[3] || '{}'))) + '\n'); }
  catch { process.stderr.write('Lark group tool denied or unavailable\n'); process.exitCode = 1; }
} else {
  const lines = createInterface({ input: process.stdin, crlfDelay: Infinity });
  for await (const line of lines) {
    let request;
    try {
      request = JSON.parse(line);
      if (request.id === undefined) continue;
      let result;
      if (request.method === 'initialize') result = { protocolVersion: request.params?.protocolVersion || '2024-11-05', capabilities: { tools: {} }, serverInfo: { name: 'paseo-lark-group', version: '1' } };
      else if (request.method === 'ping') result = {};
      else if (request.method === 'tools/list') result = { tools: await call('list') };
      else if (request.method === 'tools/call' && /^lark_group_(members|peers|history|wait|send|reply)$/.test(request.params?.name || '')) result = { content: [{ type: 'text', text: JSON.stringify(await call(request.params.name.slice(11), request.params.arguments || {})) }] };
      else throw new Error('Unsupported method');
      process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: request.id, result }) + '\n');
    } catch {
      process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: request?.id ?? null, error: { code: -32602, message: 'Lark group tool denied or unavailable' } }) + '\n');
    }
  }
}
`;

export class LarkGroupToolEntrypoint {
  readonly clientPath: string;
  private readonly endpointPath: string;
  private server: Server | null = null;
  private readonly abort = new AbortController();
  private readonly requests = new Set<Promise<void>>();
  private starting: Promise<void> | null = null;
  url: string | null = null;
  constructor(
    home: string,
    private readonly host: LarkGroupEntrypointHost,
  ) {
    this.clientPath = path.join(home, "channels", "lark-group-tools", "client.mjs");
    this.endpointPath = path.join(path.dirname(this.clientPath), "endpoint.json");
  }
  start(): Promise<void> {
    return (this.starting ??= this.open());
  }
  private async open() {
    this.abort.signal.throwIfAborted();
    const server = createServer((request, response) => {
      const work = (async () => {
        try {
          if (request.method !== "POST" || request.url !== "/" || request.headers.origin)
            throw new Error("Invalid request");
          const credential = request.headers.authorization?.match(/^Bearer (\S+)$/u)?.[1];
          if (!credential) throw new Error("Missing identity");
          const parts: Buffer[] = [];
          let size = 0;
          for await (const part of request) {
            const bytes = Buffer.from(part);
            size += bytes.length;
            if (size > 65536) throw new Error("Request too large");
            parts.push(bytes);
          }
          this.abort.signal.throwIfAborted();
          const input = Request.parse(JSON.parse(Buffer.concat(parts).toString("utf8")));
          const { tools, invocationId } = await this.host.current(
            input.agentId,
            credential,
            input.invocationId,
          );
          let result: unknown;
          switch (input.method) {
            case "list":
              z.object({}).strict().parse(input.params);
              await tools.members(input.agentId, invocationId);
              result = manifest;
              break;
            case "members":
              schemas.members.parse(input.params);
              result = await tools.members(input.agentId, invocationId);
              break;
            case "peers":
              schemas.peers.parse(input.params);
              result = await tools.peers(input.agentId, invocationId);
              break;
            case "history":
              result = await tools.history(
                input.agentId,
                invocationId,
                schemas.history.parse(input.params),
              );
              break;
            case "wait":
              result = await tools.wait(input.agentId, invocationId, {
                ...schemas.wait.parse(input.params),
                signal: this.abort.signal,
              });
              break;
            case "send":
              result = await tools.send(
                input.agentId,
                invocationId,
                schemas.send.parse(input.params),
              );
              break;
            case "reply":
              result = await tools.reply(
                input.agentId,
                invocationId,
                schemas.reply.parse(input.params),
              );
              break;
          }
          response.writeHead(200, { "content-type": "application/json" });
          response.end(JSON.stringify({ result }));
        } catch {
          response.writeHead(403, { "content-type": "application/json" });
          response.end(JSON.stringify({ error: "Lark group tool denied or unavailable" }));
        }
      })();
      this.requests.add(work);
      void work.finally(() => this.requests.delete(work));
    });
    server.requestTimeout = 35000;
    this.server = server;
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(0, "127.0.0.1", resolve);
    });
    server.unref();
    const address = server.address();
    if (!address || typeof address === "string")
      throw new Error("Local group listener unavailable");
    this.url = `http://127.0.0.1:${address.port}/`;
    try {
      await writePrivateFileAtomic(this.clientPath, client);
      await writePrivateFileAtomic(this.endpointPath, JSON.stringify({ url: this.url }));
    } catch (error) {
      await this.close();
      throw error;
    }
  }
  launch(supportsMcp: boolean) {
    return supportsMcp && this.url
      ? { type: "stdio" as const, command: process.execPath, args: [this.clientPath, "--stdio"] }
      : null;
  }
  async close(): Promise<void> {
    this.abort.abort();
    const server = this.server;
    this.server = null;
    this.url = null;
    if (server) {
      const closed = new Promise<void>((resolve) => server.close(() => resolve()));
      server.closeAllConnections();
      await Promise.allSettled(this.requests);
      await closed;
    }
    await rm(this.endpointPath, { force: true });
  }
}
