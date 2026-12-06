import { createHmac, randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import { link, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import { ensurePrivateFileAsync } from "../private-files.js";
import { ensurePrivateDirectoryAsync } from "../private-directory.js";

const IdentitySchema = z.object({
  version: z.literal(1),
  agentId: z.string().min(1).max(256),
  nonce: z.string().uuid(),
});
const PREFIX = "agent_v1";
const INVALID = "Agent local identity credential is missing or invalid";

function keyPath(paseoHome: string): string {
  return path.join(paseoHome, "agent-local-identity", "signing-key");
}

async function readKey(paseoHome: string): Promise<Buffer> {
  const key = await readFile(keyPath(paseoHome));
  if (key.length !== 32) throw new Error(INVALID);
  return key;
}

async function signingKey(paseoHome: string): Promise<Buffer> {
  const file = keyPath(paseoHome);
  await ensurePrivateDirectoryAsync(path.dirname(file));
  const temporary = `${file}.${randomUUID()}`;
  try {
    // Publish a fully written key exclusively, so concurrent launches never read a partial key.
    await writeFile(temporary, randomBytes(32), { flag: "wx", mode: 0o600 });
    await link(temporary, file);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST")
      throw new Error(INVALID, { cause: error });
  } finally {
    await rm(temporary, { force: true });
  }
  await ensurePrivateFileAsync(file);
  return readKey(paseoHome);
}

function sign(key: Buffer, payload: string): Buffer {
  return createHmac("sha256", key).update(`${PREFIX}.${payload}`).digest();
}

/**
 * Bearer proof for trusted local processes, not OS isolation: the same Unix user
 * can read the key or another process's credential. Never expose it in prompts,
 * agent records, or logs. Invocation records separately enforce expiry.
 */
export async function issueAgentLocalIdentityCredential(
  paseoHome: string,
  agentId: string,
): Promise<string> {
  const identity = IdentitySchema.parse({ version: 1, agentId, nonce: randomUUID() });
  const payload = Buffer.from(JSON.stringify(identity)).toString("base64url");
  return `${PREFIX}.${payload}.${sign(await signingKey(paseoHome), payload).toString("base64url")}`;
}

export async function validateAgentLocalIdentityCredential(input: {
  paseoHome: string;
  agentId: string;
  agentIdentityCredential?: string;
}): Promise<void> {
  try {
    const token = input.agentIdentityCredential;
    if (!token || token.length > 2048) throw new Error(INVALID);
    const match = /^agent_v1\.([A-Za-z0-9_-]+)\.([A-Za-z0-9_-]{43})$/u.exec(token);
    if (!match) throw new Error(INVALID);
    const payload = match[1]!;
    const signature = Buffer.from(match[2]!, "base64url");
    const expected = sign(await readKey(input.paseoHome), payload);
    if (
      signature.toString("base64url") !== match[2] ||
      signature.length !== expected.length ||
      !timingSafeEqual(signature, expected)
    )
      throw new Error(INVALID);
    const identity = IdentitySchema.parse(
      JSON.parse(Buffer.from(payload, "base64url").toString("utf8")),
    );
    if (identity.agentId !== input.agentId) throw new Error(INVALID);
  } catch {
    throw new Error(INVALID);
  }
}
