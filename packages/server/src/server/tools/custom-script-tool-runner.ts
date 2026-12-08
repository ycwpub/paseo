import { Ajv, type ErrorObject, type ValidateFunction } from "ajv";
import { execFile, spawn } from "node:child_process";
import { isUtf8 } from "node:buffer";
import { StringDecoder } from "node:string_decoder";
import type {
  ScriptCliToolDefinition,
  ScriptCliToolResult,
} from "@getpaseo/protocol/tools/custom-script-tools";

export interface ScriptToolRunOptions {
  cwd?: string;
  signal?: AbortSignal;
}

interface NamedScriptFlag {
  name: string;
  inline: string | undefined;
  negated: boolean;
}

const MAX_OUTPUT_BYTES = 1024 * 1024;

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function checkReferences(schema: unknown): void {
  if (!isObject(schema)) return;
  for (const keyword of ["$ref", "$dynamicRef", "$recursiveRef"]) {
    const reference = schema[keyword];
    if (typeof reference === "string" && !reference.startsWith("#")) {
      throw new Error(`External schema reference is not allowed: ${reference}`);
    }
  }
  if (schema.$async === true) throw new Error("Async schemas are not supported");
  for (const keyword of [
    "properties",
    "patternProperties",
    "$defs",
    "definitions",
    "dependentSchemas",
    "dependencies",
  ]) {
    const children = schema[keyword];
    if (isObject(children)) Object.values(children).forEach(checkReferences);
  }
  for (const keyword of [
    "additionalProperties",
    "additionalItems",
    "items",
    "contains",
    "propertyNames",
    "not",
    "if",
    "then",
    "else",
    "allOf",
    "anyOf",
    "oneOf",
    "prefixItems",
    "unevaluatedProperties",
    "unevaluatedItems",
  ]) {
    const child = schema[keyword];
    if (Array.isArray(child)) child.forEach(checkReferences);
    else checkReferences(child);
  }
}

function compileSchema(
  schema: Record<string, unknown>,
  useDefaults: boolean,
  label: string,
): ValidateFunction {
  const ajv = new Ajv({
    strict: true,
    allErrors: true,
    validateSchema: true,
    useDefaults,
    coerceTypes: false,
    removeAdditional: false,
  });
  try {
    checkReferences(schema);
    return ajv.compile(schema);
  } catch (error) {
    throw new Error(`${label} is not a valid JSON Schema: ${errorMessage(error)}`, {
      cause: error,
    });
  }
}

export function validateScriptTool(tool: ScriptCliToolDefinition): void {
  const validInputRoot = isObject(tool.inputSchema) && tool.inputSchema.type === "object";
  if (!validInputRoot || !isObject(tool.inputSchema.properties)) {
    throw new Error("inputSchema must have type object and a properties object");
  }
  if (Object.hasOwn(tool.inputSchema.properties, "help")) {
    throw new Error("--help is reserved for CLI help");
  }
  const timeout = tool.timeoutMs ?? 30_000;
  if (!Number.isInteger(timeout) || timeout < 1_000 || timeout > 600_000) {
    throw new Error("timeoutMs must be an integer between 1000 and 600000");
  }
  compileSchema(tool.inputSchema, true, "inputSchema");
  compileSchema(tool.outputSchema, false, "outputSchema");
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export function parseScriptToolArgs(
  tool: ScriptCliToolDefinition,
  argv: readonly string[],
): Record<string, unknown> {
  validateScriptTool(tool);
  const properties = tool.inputSchema.properties;
  if (!isObject(properties)) throw new Error("inputSchema properties must be an object");
  const values = new Map<string, unknown>();
  for (let index = 0; index < argv.length; index++) {
    const flag = argv[index];
    const { name, inline, negated } = parseNamedFlag(flag, properties);
    if (values.has(name)) throw new Error(`Repeated argument: --${name}`);
    const schema = properties[name];
    const type = flagType(schema, tool.inputSchema);
    let value: unknown;
    if (negated) {
      if (type !== "boolean" || inline !== undefined) {
        throw new Error(`Invalid negated argument: ${flag}`);
      }
      value = false;
    } else if (type === "boolean") {
      let raw = inline;
      const next = argv[index + 1];
      if (raw === undefined && next !== undefined && !next.startsWith("--")) {
        raw = next;
        index++;
      }
      if (raw !== undefined && raw !== "true" && raw !== "false") {
        throw new Error(`--${name} must be true or false`);
      }
      value = raw !== "false";
    } else {
      let raw = inline;
      if (raw === undefined) {
        raw = argv[++index];
        if (raw === undefined || raw.startsWith("--")) {
          throw new Error(`Missing value for --${name}`);
        }
      }
      value = parseFlagValue(name, type, raw);
    }
    values.set(name, value);
  }
  const input = Object.fromEntries(values);
  const validate = compileSchema(tool.inputSchema, true, "inputSchema");
  if (!validate(input)) throw new Error(`Invalid input: ${formatErrors(validate.errors)}`);
  return input;
}

function parseNamedFlag(flag: string, properties: Record<string, unknown>): NamedScriptFlag {
  if (!flag.startsWith("--") || flag === "--") {
    throw new Error(`Unexpected positional argument: ${flag}`);
  }
  const equals = flag.indexOf("=");
  let name = flag.slice(2, equals < 0 ? undefined : equals);
  const inline = equals < 0 ? undefined : flag.slice(equals + 1);
  let negated = false;
  if (!Object.hasOwn(properties, name) && name.startsWith("no-")) {
    name = name.slice(3);
    negated = true;
  }
  if (!Object.hasOwn(properties, name)) throw new Error(`Unknown argument: --${name}`);
  return { name, inline, negated };
}

function flagType(schema: unknown, root: Record<string, unknown>): unknown {
  const visited = new Set<unknown>();
  while (isObject(schema) && !visited.has(schema)) {
    if (schema.type !== undefined) return schema.type;
    visited.add(schema);
    const reference = schema.$ref;
    if (typeof reference !== "string" || !reference.startsWith("#/")) return undefined;
    schema = root;
    for (const part of decodeURIComponent(reference.slice(2)).split("/")) {
      if (!isObject(schema)) return undefined;
      const key = part.replace(/~1/g, "/").replace(/~0/g, "~");
      schema = schema[key];
    }
  }
  return undefined;
}

function parseFlagValue(name: string, type: unknown, raw: string): unknown {
  if (type === "string") return raw;
  const acceptsString = Array.isArray(type) && type.includes("string");
  try {
    const value: unknown = JSON.parse(raw);
    let valueType: string = typeof value;
    if (value === null) valueType = "null";
    else if (Array.isArray(value)) valueType = "array";
    if (acceptsString && !type.includes(valueType)) return raw;
    return value;
  } catch {
    if (type === undefined || acceptsString) return raw;
    throw new Error(`--${name} must be valid JSON for type ${String(type)}`);
  }
}

function formatErrors(errors: ErrorObject[] | null | undefined): string {
  return (errors ?? [])
    .map((error) => `${error.instancePath || "/"} ${error.message ?? error.keyword}`)
    .join("; ");
}

function capturedText(chunks: Buffer[]): string {
  const bytes = Buffer.concat(chunks);
  const text = new StringDecoder("utf8").write(bytes);
  if (Buffer.byteLength(text) <= bytes.length) return text;
  // Invalid UTF-8 replacement characters must not expand the capture budget.
  const bounded = Buffer.from(text).subarray(0, bytes.length);
  return new StringDecoder("utf8").write(bounded);
}

function assertJsonValue(value: unknown, ancestors = new Set<unknown>()): void {
  if (value === null || typeof value === "string" || typeof value === "boolean") return;
  if (typeof value === "number" && Number.isFinite(value)) return;
  if (typeof value !== "object") throw new Error("JSON values must be finite and serializable");
  const prototype = Object.getPrototypeOf(value);
  const plain = Array.isArray(value) || prototype === Object.prototype || prototype === null;
  if (!plain || ancestors.has(value)) throw new Error("JSON values must be plain and acyclic");
  ancestors.add(value);
  for (const child of Object.values(value)) assertJsonValue(child, ancestors);
  ancestors.delete(value);
}

export async function runScriptTool(
  tool: ScriptCliToolDefinition,
  input: Record<string, unknown>,
  options: ScriptToolRunOptions = {},
): Promise<ScriptCliToolResult> {
  let serialized: string;
  let validateOutput: ValidateFunction;
  try {
    validateScriptTool(tool);
    if (!isObject(input)) throw new Error("Input must be a JSON object");
    assertJsonValue(input);
    const validatedInput = structuredClone(input);
    const validateInput = compileSchema(tool.inputSchema, true, "inputSchema");
    if (!validateInput(validatedInput)) {
      throw new Error(`Invalid input: ${formatErrors(validateInput.errors)}`);
    }
    assertJsonValue(validatedInput);
    serialized = JSON.stringify(validatedInput);
    validateOutput = compileSchema(tool.outputSchema, false, "outputSchema");
    if (options.signal?.aborted) throw new Error("Script aborted before execution");
  } catch (error) {
    return { stdout: "", stderr: "", exitCode: 2, error: errorMessage(error) };
  }
  return new Promise<ScriptCliToolResult>((resolve) => {
    const stdoutChunks: Buffer[] = [];
    const stderrChunks: Buffer[] = [];
    let startError: string | null = null;
    let failure: string | null = null;
    let capturedBytes = 0;
    let settled = false;
    let terminationFallback: ReturnType<typeof setTimeout> | undefined;
    const interpreter = tool.type === "bash" ? "bash" : "python3";
    const argv = tool.type === "bash" ? ["-c", tool.code] : ["-u", "-c", tool.code];
    const child = spawn(interpreter, argv, {
      cwd: options.cwd,
      env: { ...process.env, PASEO_TOOL_INPUT: serialized },
      stdio: ["pipe", "pipe", "pipe"],
      detached: process.platform !== "win32",
      shell: false,
    });
    function finish(result: ScriptCliToolResult): void {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (terminationFallback) clearTimeout(terminationFallback);
      options.signal?.removeEventListener("abort", onAbort);
      resolve(result);
    }
    function terminate(message: string): void {
      if (failure !== null) return;
      failure = message;
      if (child.pid && process.platform === "win32") {
        execFile("taskkill", ["/pid", String(child.pid), "/T", "/F"], () => child.kill("SIGKILL"));
      } else if (child.pid) {
        try {
          process.kill(-child.pid, "SIGKILL");
        } catch (error) {
          if (!isObject(error) || error.code !== "ESRCH") {
            failure = `${message}; unable to kill process group: ${errorMessage(error)}`;
          }
        }
      }
      // A descendant may detach and retain inherited pipes. Close our pipe ends
      // and bound settlement even when the OS cannot terminate a process.
      child.stdin.destroy();
      child.stdout.destroy();
      child.stderr.destroy();
      terminationFallback = setTimeout(
        () =>
          finish({
            stdout: capturedText(stdoutChunks),
            stderr: capturedText(stderrChunks),
            exitCode: 2,
            error: failure,
          }),
        250,
      );
    }
    // Keep the timer until close: descendants can hold pipes after the interpreter exits.
    const timeout = tool.timeoutMs ?? 30_000;
    const timer = setTimeout(() => terminate(`Script timed out after ${timeout}ms`), timeout);
    function onAbort(): void {
      terminate("Script aborted");
    }
    options.signal?.addEventListener("abort", onAbort, { once: true });
    function capture(chunks: Buffer[], chunk: Buffer): void {
      if (failure !== null) return;
      const remaining = MAX_OUTPUT_BYTES - capturedBytes;
      const kept = chunk.subarray(0, remaining);
      if (kept.length > 0) chunks.push(kept);
      capturedBytes += kept.length;
      if (chunk.length > remaining) {
        terminate(`Script output exceeded the ${MAX_OUTPUT_BYTES} byte limit`);
      }
    }
    child.stdout.on("data", (chunk: Buffer) => capture(stdoutChunks, chunk));
    child.stderr.on("data", (chunk: Buffer) => capture(stderrChunks, chunk));
    child.on("error", (error) => {
      startError = `Unable to start ${interpreter}: ${errorMessage(error)}`;
    });
    child.stdin.on("error", () => {
      // A script can exit without consuming stdin.
    });
    child.on("close", (code) => {
      const stdout = capturedText(stdoutChunks);
      const stderr = capturedText(stderrChunks);
      if (startError || failure) {
        finish({ stdout, stderr, exitCode: 2, error: startError ?? failure });
        return;
      }
      const exitCode = code ?? 2;
      if (exitCode !== 0) {
        finish({ stdout, stderr, exitCode, error: `Script exited with code ${exitCode}` });
        return;
      }
      try {
        if (!isUtf8(Buffer.concat(stdoutChunks))) {
          throw new Error("stdout must contain valid UTF-8 JSON");
        }
        const output: unknown = JSON.parse(stdout.trim());
        assertJsonValue(output);
        if (!validateOutput(output)) {
          throw new Error(`Invalid output: ${formatErrors(validateOutput.errors)}`);
        }
        finish({ output, stdout, stderr, exitCode: 0, error: null });
      } catch (error) {
        finish({ stdout, stderr, exitCode: 2, error: `Invalid output: ${errorMessage(error)}` });
      }
    });
    child.stdin.end(serialized);
  }).catch((error: unknown) => ({
    stdout: "",
    stderr: "",
    exitCode: 2,
    error: `Unable to start interpreter: ${errorMessage(error)}`,
  }));
}
