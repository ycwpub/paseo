import { createHash, randomBytes } from "node:crypto";
import { constants } from "node:fs";
import { lstat, open, realpath, type FileHandle } from "node:fs/promises";
import path from "node:path";
import { lookup } from "node:dns/promises";
import { request } from "node:https";
import { isIP } from "node:net";
import {
  ExtensionManifestSchema,
  type ExtensionManifest,
  type ExtensionPoint,
} from "../../../../protocol/src/extension-compatibility.js";

export const contributionNamespaces: Record<ExtensionPoint, string> = {
  connectors: "connector",
  channels: "channel",
  ui: "ui",
  secret_providers: "secrets",
  cloud_hosts: "cloud",
  disk_offload: "offload",
  code_intelligence: "code_intel",
  voice: "voice",
  speech: "speech",
  transcription: "transcription",
  computer: "computer",
  shortcuts: "shortcut",
  widgets: "widget",
  iphone: "iphone",
  agent_sources: "agentsrc",
  usage: "usage",
  quota: "quota",
};
export const contributionVersions = Object.fromEntries(
  Object.keys(contributionNamespaces).map((point) => [
    point,
    point === "connectors" || point === "usage" ? 2 : 1,
  ]),
) as Record<ExtensionPoint, number>;
export interface ExtensionContext {
  token: string;
  principal: string;
  runId: string;
  contribution: string;
}
export interface FileGrant {
  root: string;
  path: string;
  contribution: string;
  write: boolean;
}
export interface NetworkGrant {
  contribution: string;
  origin: string;
  methods: Array<"GET" | "POST">;
}
interface BoundFile {
  path: string;
  contribution: string;
  write: boolean;
  handle: FileHandle;
  tail: Promise<unknown>;
}
interface Grant {
  manifest: ExtensionManifest;
  principal: string;
  runId: string;
  files: BoundFile[];
  network: NetworkGrant[];
  abort: AbortController;
  onRevoke?: () => void;
}

function denied(): never {
  throw new Error("Extension authority denied");
}
export function validateContributions(manifest: ExtensionManifest): void {
  ExtensionManifestSchema.parse(manifest);
  for (const c of manifest.contributes) {
    if (c.version !== contributionVersions[c.point] && !(c.point === "ui" && c.version === 15))
      throw new Error(`Unsupported contribution version: ${c.point}:${c.version}`);
    if (c.methods.some((m) => !m.startsWith(`${contributionNamespaces[c.point]}.`)))
      throw new Error("Contribution namespace denied");
  }
}
function validateBoundPath(relative: string, maxBytes: number): void {
  if (!Number.isSafeInteger(maxBytes) || maxBytes < 1 || maxBytes > 16 * 1024 * 1024) denied();
  if (
    !relative ||
    path.isAbsolute(relative) ||
    relative.split(/[\\/]/).some((p) => !p || p === "." || p === "..")
  )
    denied();
}
/** Paths are pinned before the child starts; extensions never create host files or resolve arbitrary directories. */
export async function openBoundFile(
  root: string,
  relative: string,
  write = false,
  maxBytes = 1024 * 1024,
): Promise<FileHandle> {
  validateBoundPath(relative, maxBytes);
  const base = await realpath(root);
  let current = base;
  for (const component of relative.split("/")) {
    current = path.join(current, component);
    if ((await lstat(current)).isSymbolicLink()) denied();
  }
  if ((await realpath(current)) !== current || !current.startsWith(`${base}${path.sep}`)) denied();
  const before = await lstat(current);
  if (!before.isFile() || before.nlink !== 1 || before.size > maxBytes) denied();
  const handle = await open(
    current,
    (write ? constants.O_RDWR : constants.O_RDONLY) | constants.O_NOFOLLOW | constants.O_NONBLOCK,
  );
  try {
    const after = await handle.stat();
    if (
      after.dev !== before.dev ||
      after.ino !== before.ino ||
      after.nlink !== 1 ||
      !after.isFile() ||
      (await realpath(current)) !== current
    )
      denied();
    return handle;
  } catch (error) {
    await handle.close();
    throw error;
  }
}

export class ExtensionAuthority {
  private readonly grants = new Map<string, Grant>();
  private readonly events: Array<{ hash: string; event: string; at: number }> = [];
  async issue(input: {
    manifest: ExtensionManifest;
    principal: string;
    runId: string;
    files: FileGrant[];
    network: NetworkGrant[];
    onRevoke?: () => void;
  }): Promise<string> {
    validateContributions(input.manifest);
    if (
      !input.principal ||
      !input.runId ||
      input.principal.length > 128 ||
      input.runId.length > 128 ||
      this.grants.size >= 256 ||
      input.files.length > 64 ||
      input.network.length > 64
    )
      denied();
    const contributions = new Set(input.manifest.contributes.map((c) => `${c.point}:${c.id}`));
    const files: BoundFile[] = [];
    try {
      for (const grant of input.files) {
        if (
          !contributions.has(grant.contribution) ||
          files.some((f) => f.path === grant.path && f.contribution === grant.contribution)
        )
          denied();
        files.push({
          ...grant,
          handle: await openBoundFile(grant.root, grant.path, grant.write),
          tail: Promise.resolve(),
        });
      }
      for (const grant of input.network) {
        const url = new URL(grant.origin);
        if (
          !contributions.has(grant.contribution) ||
          url.protocol !== "https:" ||
          url.origin !== grant.origin ||
          url.username ||
          url.password ||
          !grant.methods.length ||
          grant.methods.some((m) => m !== "GET" && m !== "POST")
        )
          denied();
      }
      const token = randomBytes(32).toString("base64url");
      this.grants.set(token, {
        ...input,
        manifest: structuredClone(input.manifest),
        files,
        network: structuredClone(input.network),
        abort: new AbortController(),
      });
      this.record(token, "issue");
      return token;
    } catch (error) {
      await Promise.allSettled(files.map((f) => f.handle.close()));
      throw error;
    }
  }
  check(context: ExtensionContext, method?: string): Grant {
    const grant = this.grants.get(context.token);
    if (
      !grant ||
      grant.abort.signal.aborted ||
      grant.principal !== context.principal ||
      grant.runId !== context.runId
    )
      denied();
    const c = grant.manifest.contributes.find(
      (item) => `${item.point}:${item.id}` === context.contribution,
    );
    if (!c || (method && !c.methods.includes(method))) denied();
    return grant;
  }
  async read(context: ExtensionContext, relative: string): Promise<string> {
    return this.fileOperation(context, relative, false, async (file) => {
      const stat = await file.handle.stat();
      if (stat.size > 1024 * 1024) denied();
      const bytes = Buffer.alloc(stat.size);
      const result = await file.handle.read(bytes, 0, bytes.length, 0);
      this.check(context);
      return bytes.subarray(0, result.bytesRead).toString("utf8");
    });
  }
  async write(context: ExtensionContext, relative: string, text: string): Promise<void> {
    if (typeof text !== "string" || Buffer.byteLength(text) > 1024 * 1024) denied();
    return this.fileOperation(context, relative, true, async (file) => {
      const bytes = Buffer.from(text);
      // Serialize operations on each pinned descriptor. Revoke prevents queued operations, not completed effects.
      let offset = 0;
      while (offset < bytes.length) {
        this.check(context);
        const r = await file.handle.write(bytes, offset, bytes.length - offset, offset);
        if (!r.bytesWritten) throw new Error("File write stalled");
        offset += r.bytesWritten;
      }
      this.check(context);
      await file.handle.truncate(bytes.length);
      await file.handle.sync();
    });
  }
  private async fileOperation<T>(
    context: ExtensionContext,
    relative: string,
    write: boolean,
    op: (file: BoundFile) => Promise<T>,
  ): Promise<T> {
    const grant = this.check(context);
    const file = grant.files.find(
      (f) => f.path === relative && f.contribution === context.contribution && (!write || f.write),
    );
    if (!file) denied();
    const pending = file.tail.then(() => {
      this.check(context);
      return op(file);
    });
    file.tail = pending.catch(() => {});
    return pending;
  }
  async fetch(
    context: ExtensionContext,
    target: string,
    method: "GET" | "POST",
    body?: string,
  ): Promise<string> {
    const grant = this.check(context);
    const url = new URL(target);
    if (
      !grant.network.some(
        (g) =>
          g.contribution === context.contribution &&
          g.origin === url.origin &&
          g.methods.includes(method),
      )
    )
      denied();
    const bytes = await publicHttps(url, {
      method,
      body,
      signal: grant.abort.signal,
    });
    this.check(context);
    return bytes.toString("utf8");
  }
  revoke(token: string): void {
    const grant = this.grants.get(token);
    if (!grant) return;
    this.grants.delete(token);
    grant.abort.abort();
    this.record(token, "revoke");
    grant.onRevoke?.();
    for (const file of grant.files)
      void file.tail.finally(() => file.handle.close()).catch(() => {});
  }
  async close(): Promise<void> {
    const grants = [...this.grants.values()];
    for (const token of this.grants.keys()) this.revoke(token);
    await Promise.allSettled(
      grants.flatMap((g) => g.files.map((f) => f.tail.then(() => f.handle.close()))),
    );
  }
  audit() {
    return this.events.map((e) => ({ ...e }));
  }
  private record(token: string, event: string) {
    this.events.push({
      hash: createHash("sha256").update(token).digest("hex"),
      event,
      at: Date.now(),
    });
    if (this.events.length > 1000) this.events.shift();
  }
}

export function publicAddress(address: string): boolean {
  if (isIP(address) === 6)
    return /^2[0-9a-f]{3}:/i.test(address) && !/^2001:(?:db8|0):/i.test(address);
  const [a, b] = address.split(".").map(Number);
  if (/^(?:198\.51\.100\.|203\.0\.113\.|192\.88\.99\.)/.test(address)) return false;
  return (
    isIP(address) === 4 &&
    ![0, 10, 127, 169].includes(a!) &&
    a! < 224 &&
    !(a === 172 && b! >= 16 && b! <= 31) &&
    !(a === 192 && (b === 168 || b === 0)) &&
    !(a === 100 && b! >= 64 && b! <= 127) &&
    !(a === 198 && (b === 18 || b === 19))
  );
}
/** No redirects, caller credentials, proxy environment, or DNS re-resolution after validation. */
export async function publicHttps(
  url: URL,
  options: {
    method?: "GET" | "POST";
    body?: string;
    signal?: AbortSignal;
    maxBytes?: number;
  } = {},
): Promise<Buffer> {
  if (
    url.protocol !== "https:" ||
    url.username ||
    url.password ||
    (options.body && Buffer.byteLength(options.body) > 1024 * 1024)
  )
    denied();
  const host = url.hostname.replace(/^\[|\]$/g, "");
  const addresses = await resolvePublicHost(host);
  if (!addresses.length || addresses.some((a) => !publicAddress(a.address)))
    throw new Error("Private network denied");
  const pinned = addresses[0]!;
  return new Promise((resolve, reject) => {
    const req = request(
      url,
      {
        method: options.method ?? "GET",
        signal: options.signal,
        lookup: (_hostname, _opts, cb) => cb(null, pinned.address, pinned.family),
      },
      (res) => {
        if ((res.statusCode ?? 500) < 200 || (res.statusCode ?? 500) >= 300) {
          res.destroy();
          reject(new Error(`HTTPS status ${res.statusCode}; redirects denied`));
          return;
        }
        const chunks: Buffer[] = [];
        let size = 0;
        res.on("data", (chunk: Buffer) => {
          size += chunk.length;
          if (size > (options.maxBytes ?? 1024 * 1024)) {
            res.destroy(new Error("Response exceeds bounds"));
          } else chunks.push(chunk);
        });
        res.on("error", reject);
        res.on("end", () => resolve(Buffer.concat(chunks)));
      },
    );
    req.setTimeout(10000, () => req.destroy(new Error("HTTPS deadline")));
    req.on("error", reject);
    req.end(options.body);
  });
}
export async function resolvePublicHost(host: string) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const addresses = await Promise.race([
      lookup(host, { all: true }),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error("DNS deadline")), 3000);
      }),
    ]);
    if (!addresses.length || addresses.some((a) => !publicAddress(a.address)))
      throw new Error("Private network denied");
    return addresses;
  } finally {
    if (timer) clearTimeout(timer);
  }
}
