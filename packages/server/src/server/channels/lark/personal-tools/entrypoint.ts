import { createServer, type IncomingMessage, type Server } from "node:http";
import { chmod, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { createHash, randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import path from "node:path";
import { z } from "zod";
import { writePrivateFileAtomic } from "../../../private-files.js";

export interface LarkPersonalEntrypointHost {
  authenticate(agentId: string, credential: string): Promise<string>;
  call(caller: string, method: string, params: Record<string, unknown>): Promise<unknown>;
}

const Request = z
  .object({
    agentId: z.string().min(1).max(256).optional(),
    method: z.enum(["list", "accounts", "chats", "contacts", "send", "reply", "receipt"]),
    params: z.record(z.string(), z.unknown()),
  })
  .strict();
const Token = z
  .object({
    token: z.string().regex(/^[a-f0-9]{64}$/u),
    ownerId: z.union([z.uuid(), z.string().regex(/^[a-f0-9]{64}$/u)]).optional(),
  })
  .strict();
const authenticationError =
  "Lark personal authentication failed. Check the native agent identity or token.json; restart the client after token rotation.";
const unavailableError =
  "Lark personal tool unavailable. Check account access and tool parameters; use list to inspect supported tools.";

class RequestError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

// Production bundles do not retain server module paths, so this client uses only Node built-ins.
const client = String.raw`
import { readFile, writeFile, rename, rm } from 'node:fs/promises';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const directory = path.dirname(fileURLToPath(import.meta.url));
const authError = ${JSON.stringify(authenticationError)};
const unavailableError = ${JSON.stringify(unavailableError)};
const usageError = 'Lark personal request invalid. Use: node client.mjs <list|accounts|chats|contacts|send|reply|receipt> [JSON object], --stdio, or --rotate-token.';
class ClientError extends Error {}
class McpError extends ClientError {
  constructor(code, message) { super(message); this.code = code; }
}
function isObject(value) { return value !== null && typeof value === 'object' && !Array.isArray(value); }
function message(error) { return error instanceof ClientError ? error.message : unavailableError; }
function initialize(params) {
  if (!isObject(params) || typeof params.protocolVersion !== 'string' || !params.protocolVersion || !isObject(params.capabilities) || !isObject(params.clientInfo) || typeof params.clientInfo.name !== 'string' || typeof params.clientInfo.version !== 'string') throw new McpError(-32602, 'Lark personal MCP initialize params invalid. Provide a protocolVersion string, object capabilities, and clientInfo with string name/version.');
  const supported = ['2024-11-05', '2025-03-26', '2025-06-18'];
  const protocolVersion = supported.includes(params.protocolVersion) ? params.protocolVersion : '2025-06-18';
  return { protocolVersion, capabilities: { tools: {} }, serverInfo: { name: 'paseo-lark-personal', version: '1' } };
}
async function call(method, params = {}, signal) {
  signal?.throwIfAborted();
  if (!/^(list|accounts|chats|contacts|send|reply|receipt)$/.test(method) || !params || typeof params !== 'object' || Array.isArray(params)) throw new ClientError(usageError);
  let agentId = process.env.PASEO_AGENT_ID;
  let credential = process.env.PASEO_AGENT_IDENTITY;
  if (agentId !== undefined || credential !== undefined) {
    if (!agentId || !credential) throw new ClientError(authError);
  } else {
    try {
      const value = JSON.parse(await readFile(path.join(directory, 'token.json'), 'utf8'));
      if (typeof value.token !== 'string' || !/^[a-f0-9]{64}$/.test(value.token)) throw new Error();
      credential = value.token;
    } catch { throw new ClientError(authError); }
  }
  const endpoint = await readFile(path.join(directory, 'endpoint.json'), 'utf8');
  let url;
  try {
    url = new URL(JSON.parse(endpoint).url);
    if (url.protocol !== 'http:' || url.hostname !== '127.0.0.1' || !url.port || url.pathname !== '/' || url.search || url.hash || url.username || url.password) throw new Error();
  } catch { throw new ClientError('Lark personal endpoint invalid. Start the entrypoint to publish a loopback URL in endpoint.json.'); }
  signal?.throwIfAborted();
  const timeout = AbortSignal.timeout(35000);
  const response = await fetch(url, { method: 'POST', headers: { authorization: 'Bearer ' + credential, 'content-type': 'application/json' }, body: JSON.stringify({ agentId, method, params }), signal: signal ? AbortSignal.any([signal, timeout]) : timeout });
  if (!response.ok) throw new ClientError(response.status === 403 ? authError : unavailableError);
  return (await response.json()).result;
}
async function rotate() {
  const temporary = path.join(directory, '.token.' + randomUUID());
  try {
    const previous = JSON.parse(await readFile(path.join(directory, 'token.json'), 'utf8'));
    if (!isObject(previous) || typeof previous.token !== 'string' || !/^[a-f0-9]{64}$/.test(previous.token)) throw new Error();
    const ownerId = previous.ownerId === undefined ? createHash('sha256').update(previous.token).digest('hex') : previous.ownerId;
    if (typeof ownerId !== 'string' || !/^(?:[a-f0-9]{64}|[a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12})$/i.test(ownerId)) throw new Error();
    await writeFile(temporary, JSON.stringify({ token: randomBytes(32).toString('hex'), ownerId }), { flag: 'wx', mode: 0o600 });
    await rename(temporary, path.join(directory, 'token.json'));
  } catch { throw new ClientError('Lark personal token rotation failed. Check access to token.json.'); }
  finally { await rm(temporary, { force: true }); }
  return { rotated: true };
}
const inflight = new Map();
const maxInflight = 32;
let stopped = false;
function stop() {
  stopped = true;
  for (const entry of inflight.values()) entry.controller.abort();
  process.stdin.destroy();
}
function outputFailed(error) {
  if (stopped) return;
  process.exitCode = error?.code === 'EPIPE' ? 0 : 1;
  if (error?.code !== 'EPIPE') process.stderr.write('Lark personal output unavailable. Check the client stdout pipe.\n');
  stop();
  process.stdout.destroy();
}
process.stdout.on('error', outputFailed);
function output(text) {
  if (stopped) return;
  try { process.stdout.write(text); }
  catch (error) { outputFailed(error); }
}
function result(id, value) {
  if (!stopped) output(JSON.stringify({ jsonrpc: '2.0', id, result: value }) + '\n');
}
function failure(id, error) {
  if (!stopped) output(JSON.stringify({ jsonrpc: '2.0', id, error: { code: error instanceof McpError ? error.code : -32000, message: message(error) } }) + '\n');
}
async function perform(request, signal) {
  if (request.method === 'tools/list') return { tools: await call('list', {}, signal) };
  const name = request.params?.name;
  const args = request.params?.arguments === undefined ? {} : request.params.arguments;
  if (typeof name !== 'string' || !/^lark_personal_(accounts|chats|contacts|send|reply|receipt)$/.test(name) || !isObject(args)) throw new McpError(-32602, 'Lark personal MCP tool invalid. Use tools/list and object arguments.');
  try { return { content: [{ type: 'text', text: JSON.stringify(await call(name.slice('lark_personal_'.length), args, signal)) }] }; }
  catch (error) {
    signal.throwIfAborted();
    return { isError: true, content: [{ type: 'text', text: message(error) }] };
  }
}
function handle(line) {
  let id = null;
  try {
    let request;
    try { request = JSON.parse(line); }
    catch { throw new McpError(-32700, 'Lark personal MCP JSON invalid. Send one JSON-RPC request per line.'); }
    if (!isObject(request) || request.jsonrpc !== '2.0' || typeof request.method !== 'string' || (request.id !== undefined && request.id !== null && typeof request.id !== 'string' && typeof request.id !== 'number')) throw new McpError(-32600, 'Lark personal MCP request invalid. Use JSON-RPC 2.0.');
    if (request.id === undefined) {
      if (request.method === 'notifications/cancelled' && isObject(request.params) && (typeof request.params.requestId === 'string' || typeof request.params.requestId === 'number')) inflight.get(request.params.requestId)?.controller.abort();
      return;
    }
    id = request.id;
    if (inflight.has(id)) throw new McpError(-32600, 'Lark personal MCP request ID already pending. Use a unique ID.');
    if (request.method === 'initialize') return result(id, initialize(request.params));
    if (request.method === 'ping') return result(id, {});
    if (request.method !== 'tools/list' && request.method !== 'tools/call') throw new McpError(-32601, 'Lark personal MCP method unsupported. Use initialize, ping, tools/list or tools/call.');
    if (inflight.size >= maxInflight) throw new McpError(-32000, 'Too many Lark personal MCP requests pending. Limit concurrent tool calls to 32.');
    const controller = new AbortController();
    const task = perform(request, controller.signal).then((value) => {
      controller.signal.throwIfAborted();
      result(id, value);
    }).catch((error) => {
      failure(id, controller.signal.aborted ? new McpError(-32800, 'Lark personal MCP request cancelled. A send may already be delivered; query its receipt before retrying.') : error);
    }).finally(() => inflight.delete(id));
    inflight.set(id, { controller, task });
  } catch (error) {
    failure(id, error);
  }
}
async function* frames() {
  let parts = [];
  let size = 0;
  for await (const chunk of process.stdin) {
    const bytes = Buffer.from(chunk);
    let offset = 0;
    while (offset < bytes.length) {
      const newline = bytes.indexOf(10, offset);
      const end = newline === -1 ? bytes.length : newline;
      const part = bytes.subarray(offset, end);
      size += part.length;
      if (size > 65536) throw new McpError(-32600, 'Lark personal MCP frame too large. Limit each JSON line to 64KB.');
      parts.push(part);
      if (newline === -1) break;
      yield Buffer.concat(parts, size).toString('utf8');
      parts = [];
      size = 0;
      offset = newline + 1;
    }
  }
  if (size) yield Buffer.concat(parts, size).toString('utf8');
}
if (process.argv[2] === '--stdio' && process.argv.length === 3) {
  try {
    for await (const line of frames()) {
      if (stopped) break;
      handle(line);
    }
    await Promise.all([...inflight.values()].map((entry) => entry.task));
  } catch (error) {
    if (!stopped) {
      failure(null, error);
      process.exitCode = 1;
      stop();
    }
  }
} else {
  try {
    let result;
    if (process.argv[2] === '--rotate-token' && process.argv.length === 3) result = await rotate();
    else {
      let params;
      try { params = JSON.parse(process.argv[3] || '{}'); }
      catch { throw new ClientError(usageError); }
      if (process.argv.length > 4) throw new ClientError(usageError);
      result = await call(process.argv[2], params);
    }
    output(JSON.stringify(result) + '\n');
  } catch (error) {
    process.stderr.write(message(error) + '\n');
    process.exitCode = 1;
  }
}
`;

function readBody(request: IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    const parts: Buffer[] = [];
    let size = 0;
    request.on("data", (part: Buffer) => {
      size += part.length;
      if (size > 65536) {
        parts.length = 0;
        reject(
          new RequestError(413, "Lark personal request too large. Limit the JSON body to 64KB."),
        );
      } else {
        parts.push(part);
      }
    });
    request.once("end", () => resolve(Buffer.concat(parts).toString("utf8")));
    request.once("error", reject);
    request.once("aborted", () =>
      reject(new RequestError(400, "Lark personal request interrupted. Retry the request.")),
    );
  });
}

export class LarkPersonalToolEntrypoint {
  readonly clientPath: string;
  private readonly endpointPath: string;
  private readonly tokenPath: string;
  private server: Server | null = null;
  private starting: Promise<void> | null = null;
  private closing: Promise<void> | null = null;
  private readonly abort = new AbortController();
  url: string | null = null;

  constructor(
    home: string,
    private readonly host: LarkPersonalEntrypointHost,
  ) {
    this.clientPath = path.join(home, "channels", "lark-personal-tools", "client.mjs");
    this.endpointPath = path.join(path.dirname(this.clientPath), "endpoint.json");
    this.tokenPath = path.join(path.dirname(this.clientPath), "token.json");
  }

  start(): Promise<void> {
    if (this.abort.signal.aborted)
      return Promise.reject(new Error("Lark personal entrypoint is closed."));
    return (this.starting ??= this.open().catch(async () => {
      this.abort.abort();
      await this.stop().catch(() => {});
      throw new Error(
        "Lark personal entrypoint could not start. Check access to channels/lark-personal-tools and token.json.",
      );
    }));
  }

  private async open(): Promise<void> {
    await mkdir(path.dirname(this.clientPath), { recursive: true, mode: 0o700 });
    await chmod(path.dirname(this.clientPath), 0o700);
    await writeFile(
      this.tokenPath,
      JSON.stringify({ token: randomBytes(32).toString("hex"), ownerId: randomUUID() }),
      {
        flag: "wx",
        mode: 0o600,
      },
    ).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== "EEXIST") throw error;
    });
    await chmod(this.tokenPath, 0o600);
    Token.parse(JSON.parse(await readFile(this.tokenPath, "utf8")));
    this.abort.signal.throwIfAborted();
    const server = createServer((request, response) => {
      void (async () => {
        try {
          if (request.headers.origin !== undefined) {
            throw new RequestError(
              403,
              "Lark personal browser requests are not allowed. Use the CLI or stdio MCP client.",
            );
          }
          if (request.headers.host !== `127.0.0.1:${request.socket.localPort}`) {
            throw new RequestError(
              403,
              "Lark personal requests require the loopback Host from endpoint.json.",
            );
          }
          if (request.url !== "/") {
            throw new RequestError(
              404,
              "Lark personal endpoint not found. Use the URL in endpoint.json.",
            );
          }
          if (request.method !== "POST") {
            throw new RequestError(405, "Lark personal requests require POST with a JSON body.");
          }
          const credential = request.headers.authorization?.match(/^Bearer (\S+)$/u)?.[1];
          if (!credential) throw new RequestError(403, authenticationError);
          const body = await readBody(request);
          let input: z.infer<typeof Request>;
          try {
            input = Request.parse(JSON.parse(body));
          } catch {
            throw new RequestError(
              400,
              "Lark personal request invalid. Use {agentId?, method, params} with a supported method and object params.",
            );
          }
          const caller = await this.authenticate(input.agentId, credential);
          this.abort.signal.throwIfAborted();
          if (response.destroyed) return;
          const result = await this.host.call(caller, input.method, input.params);
          if (response.destroyed) return;
          const output = JSON.stringify({ result });
          response.writeHead(200, { "content-type": "application/json" });
          response.end(output);
        } catch (error) {
          request.resume();
          if (response.destroyed) return;
          const status = error instanceof RequestError ? error.status : 503;
          const message = error instanceof RequestError ? error.message : unavailableError;
          response.writeHead(status, { "content-type": "application/json", connection: "close" });
          response.end(JSON.stringify({ error: message }));
        }
      })();
    });
    server.requestTimeout = 35000;
    this.server = server;
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(0, "127.0.0.1", resolve);
    });
    this.abort.signal.throwIfAborted();
    server.unref();
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("Local listener unavailable");
    const url = `http://127.0.0.1:${address.port}/`;
    await writePrivateFileAtomic(this.clientPath, client);
    this.abort.signal.throwIfAborted();
    await writePrivateFileAtomic(this.endpointPath, JSON.stringify({ url }));
    this.abort.signal.throwIfAborted();
    this.url = url;
  }

  private async authenticate(agentId: string | undefined, credential: string): Promise<string> {
    try {
      if (agentId !== undefined) return await this.host.authenticate(agentId, credential);
      const { token, ownerId } = Token.parse(JSON.parse(await readFile(this.tokenPath, "utf8")));
      const supplied = Buffer.from(credential);
      const expected = Buffer.from(token);
      if (supplied.length !== expected.length || !timingSafeEqual(supplied, expected)) {
        throw new Error("Invalid credential");
      }
      return `external:${ownerId ?? createHash("sha256").update(token).digest("hex")}`;
    } catch {
      throw new RequestError(403, authenticationError);
    }
  }

  close(): Promise<void> {
    this.abort.abort();
    return (this.closing ??= (async () => {
      await this.starting?.catch(() => {});
      await this.stop();
    })());
  }

  private async stop(): Promise<void> {
    const server = this.server;
    this.server = null;
    this.url = null;
    if (server) {
      await new Promise<void>((resolve) => {
        server.close(() => resolve());
        server.closeAllConnections();
      });
    }
    await rm(this.endpointPath, { force: true });
  }
}
