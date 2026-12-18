import { promises as fs } from "node:fs";
import path from "node:path";
import { randomBytes } from "node:crypto";
import { ModelSourceCacheSchema, type ModelSourceCache } from "@getpaseo/protocol/model-sources";

const CACHE_DIR = "model-sources";
const PRIVATE_FILE_MODE = 0o600;
const PRIVATE_DIR_MODE = 0o700;

export function modelSourceCachePath(
  paseoHome: string,
  providerId: string,
  sourceId: string,
): string {
  return path.join(paseoHome, CACHE_DIR, providerId, `${sourceId}.json`);
}

export async function readModelSourceCache(
  paseoHome: string,
  providerId: string,
  sourceId: string,
): Promise<ModelSourceCache | null> {
  const filePath = modelSourceCachePath(paseoHome, providerId, sourceId);
  try {
    const raw = await fs.readFile(filePath, "utf8");
    const parsed = ModelSourceCacheSchema.safeParse(JSON.parse(raw));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

export async function writeModelSourceCache(
  paseoHome: string,
  cache: ModelSourceCache,
): Promise<void> {
  const filePath = modelSourceCachePath(paseoHome, cache.providerId, cache.sourceId);
  const directory = path.dirname(filePath);
  await fs.mkdir(directory, { recursive: true, mode: PRIVATE_DIR_MODE });
  const tempPath = `${filePath}.${process.pid}.${randomBytes(6).toString("hex")}.tmp`;
  await fs.writeFile(tempPath, `${JSON.stringify(cache, null, 2)}\n`, {
    encoding: "utf8",
    mode: PRIVATE_FILE_MODE,
  });
  try {
    await fs.rename(tempPath, filePath);
  } catch (error) {
    await fs.rm(tempPath, { force: true }).catch(() => undefined);
    throw error;
  }
}
