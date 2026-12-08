import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, test } from "vitest";

import {
  claudeFamilyForkBinary,
  claudeFamilyForkUnsupportedReason,
  deriveSeedDataDir,
  isClaudeFamilyForkProvider,
  resolveClaudeFamilyForkBinary,
  resolveClaudeFamilyForkConfigDir,
  resolveGeniusConfigDir,
  resolveRelayConfigDir,
} from "./claude-family-forks.js";

function makeTempDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function writeExecutable(dir: string, name: string): string {
  fs.mkdirSync(dir, { recursive: true });
  const filePath = path.join(dir, name);
  fs.writeFileSync(filePath, "#!/bin/sh\nexit 0\n");
  fs.chmodSync(filePath, 0o755);
  return filePath;
}

const originalPath = process.env.PATH;
const originalHome = process.env.HOME;
const originalRelayConfigDir = process.env.RELAY_CONFIG_DIR;

afterEach(() => {
  if (originalPath === undefined) {
    delete process.env.PATH;
  } else {
    process.env.PATH = originalPath;
  }
  if (originalHome === undefined) {
    delete process.env.HOME;
  } else {
    process.env.HOME = originalHome;
  }
  if (originalRelayConfigDir === undefined) {
    delete process.env.RELAY_CONFIG_DIR;
  } else {
    process.env.RELAY_CONFIG_DIR = originalRelayConfigDir;
  }
});

describe("claude-family-forks provider detection", () => {
  test("recognizes seed, relay, and genius only", () => {
    expect(isClaudeFamilyForkProvider("seed")).toBe(true);
    expect(isClaudeFamilyForkProvider("relay")).toBe(true);
    expect(isClaudeFamilyForkProvider("genius")).toBe(true);
    expect(isClaudeFamilyForkProvider("claude")).toBe(false);
    expect(isClaudeFamilyForkProvider("aiden-claude")).toBe(false);
    expect(isClaudeFamilyForkProvider(undefined)).toBe(false);
  });

  test("maps each fork to its native binary name", () => {
    expect(claudeFamilyForkBinary("seed")).toBe("seed");
    expect(claudeFamilyForkBinary("relay")).toBe("relay");
    expect(claudeFamilyForkBinary("genius")).toBe("genius");
  });

  test("marks only genius as unsupported", () => {
    expect(claudeFamilyForkUnsupportedReason("seed")).toBeNull();
    expect(claudeFamilyForkUnsupportedReason("relay")).toBeNull();
    expect(claudeFamilyForkUnsupportedReason("genius")).toContain("--append-system-prompt");
  });
});

describe("claude-family-forks config dir", () => {
  test("derives the seed data dir two levels above the resolved binary", async () => {
    const root = makeTempDir("paseo-seed-root-");
    const bin = writeExecutable(path.join(root, "bin"), "seed");

    await expect(deriveSeedDataDir(bin)).resolves.toBe(
      path.join(fs.realpathSync(root), ".claude-runtime"),
    );
  });

  test("resolves seed symlinks before deriving the data dir", async () => {
    const root = makeTempDir("paseo-seed-root-");
    const bin = writeExecutable(path.join(root, "bin"), "seed");
    const linkDir = makeTempDir("paseo-seed-link-");
    const link = path.join(linkDir, "seed");
    fs.symlinkSync(bin, link);

    await expect(deriveSeedDataDir(link)).resolves.toBe(
      path.join(fs.realpathSync(root), ".claude-runtime"),
    );
  });

  test("falls back to ~/.claude-runtime when the seed binary cannot be resolved", async () => {
    process.env.HOME = "/home/seed-user";
    await expect(deriveSeedDataDir("/does/not/exist/seed")).resolves.toBe(
      "/home/seed-user/.claude-runtime",
    );
  });

  test("resolves the relay config dir from RELAY_CONFIG_DIR or ~/.relay", async () => {
    delete process.env.RELAY_CONFIG_DIR;
    process.env.HOME = "/home/relay-user";
    expect(resolveRelayConfigDir()).toBe("/home/relay-user/.relay");

    process.env.RELAY_CONFIG_DIR = "/custom/relay";
    expect(resolveRelayConfigDir()).toBe("/custom/relay");
  });

  test("falls back to ~/.relay for empty or whitespace-only RELAY_CONFIG_DIR", async () => {
    process.env.HOME = "/home/relay-user";

    process.env.RELAY_CONFIG_DIR = "";
    expect(resolveRelayConfigDir()).toBe("/home/relay-user/.relay");

    process.env.RELAY_CONFIG_DIR = "   \t";
    expect(resolveRelayConfigDir()).toBe("/home/relay-user/.relay");
  });

  test("resolves the genius config dir to ~/.genius", async () => {
    process.env.HOME = "/home/genius-user";
    expect(resolveGeniusConfigDir()).toBe("/home/genius-user/.genius");
  });

  test("dispatches fork config dir resolution by provider", async () => {
    const root = makeTempDir("paseo-seed-root-");
    const bin = writeExecutable(path.join(root, "bin"), "seed");
    process.env.HOME = "/home/user";
    process.env.RELAY_CONFIG_DIR = "/custom/relay";

    await expect(resolveClaudeFamilyForkConfigDir("seed", bin)).resolves.toBe(
      path.join(fs.realpathSync(root), ".claude-runtime"),
    );
    await expect(resolveClaudeFamilyForkConfigDir("relay", bin)).resolves.toBe("/custom/relay");
    await expect(resolveClaudeFamilyForkConfigDir("genius", bin)).resolves.toBe(
      "/home/user/.genius",
    );
  });
});

describe("claude-family-forks binary resolution", () => {
  test("resolves a fork binary through PATH", async () => {
    const dir = makeTempDir("paseo-fork-bin-");
    const bin = writeExecutable(dir, "seed");
    process.env.PATH = `${dir}${path.delimiter}${process.env.PATH ?? ""}`;

    await expect(resolveClaudeFamilyForkBinary(undefined, "seed")).resolves.toBe(bin);
  });

  test("reports the fork binary name when it is not installed", async () => {
    const dir = makeTempDir("paseo-empty-path-");
    process.env.PATH = dir;

    await expect(resolveClaudeFamilyForkBinary(undefined, "relay")).rejects.toThrow(
      /relay binary not found/,
    );
  });

  test("honors an explicit command override", async () => {
    const dir = makeTempDir("paseo-fork-override-");
    const bin = writeExecutable(dir, "custom-seed");

    await expect(
      resolveClaudeFamilyForkBinary({ command: { mode: "replace", argv: [bin] } }, "seed"),
    ).resolves.toBe(bin);
  });
});
