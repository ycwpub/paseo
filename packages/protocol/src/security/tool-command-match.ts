export type ToolCommandMatchMode = "strict" | "loose";

interface ParsedToolCommand {
  executable: string;
  positionals: string[];
  optionCounts: Map<string, number>;
}

const COMMON_BOOLEAN_OPTIONS = new Set([
  "--debug",
  "--dry-run",
  "--force",
  "--help",
  "--json",
  "--no-auto-upgrade",
  "--quiet",
  "--verbose",
  "--version",
  "-h",
  "-q",
  "-v",
]);

function isOptionToken(token: string): boolean {
  return token.length > 1 && token.startsWith("-");
}

function splitInlineOption(token: string): { name: string; value: string } | null {
  const separator = token.indexOf("=");
  if (separator <= 0) return null;
  return {
    name: token.slice(0, separator),
    value: token.slice(separator + 1),
  };
}

function isBooleanOption(token: string): boolean {
  const normalized = token.toLowerCase();
  return COMMON_BOOLEAN_OPTIONS.has(normalized) || normalized.replace(/^-+/u, "").startsWith("no-");
}

function optionKey(name: string, value: string | null): string {
  return `${name}\u0000${value ?? ""}`;
}

function incrementOption(options: Map<string, number>, name: string, value: string | null): void {
  const key = optionKey(name, value);
  options.set(key, (options.get(key) ?? 0) + 1);
}

export function tokenizeToolCommand(command: string): string[] | null {
  const tokens: string[] = [];
  let current = "";
  let quote: "'" | '"' | null = null;
  let escaping = false;
  let tokenStarted = false;

  for (const character of command.trim()) {
    if (escaping) {
      current += character;
      escaping = false;
      tokenStarted = true;
      continue;
    }
    if (character === "\\" && quote !== "'") {
      escaping = true;
      tokenStarted = true;
      continue;
    }
    if (quote) {
      if (character === quote) quote = null;
      else current += character;
      tokenStarted = true;
      continue;
    }
    if (character === "'" || character === '"') {
      quote = character;
      tokenStarted = true;
      continue;
    }
    if (/\s/u.test(character)) {
      if (tokenStarted) {
        tokens.push(current);
        current = "";
        tokenStarted = false;
      }
      continue;
    }
    current += character;
    tokenStarted = true;
  }

  if (quote || escaping) return null;
  if (tokenStarted) tokens.push(current);
  return tokens;
}

export function extractToolCommandHierarchy(command: string): string[] {
  const tokens = tokenizeToolCommand(command);
  const executable = tokens?.[0];
  if (!tokens || !executable) return [];
  let index = 1;
  while (index < tokens.length) {
    const token = tokens[index];
    if (!token || !isOptionToken(token)) break;
    if (splitInlineOption(token) || isBooleanOption(token)) {
      index += 1;
      continue;
    }
    const next = tokens[index + 1];
    index += next && !isOptionToken(next) ? 2 : 1;
  }

  const hierarchy = [executable];
  const commandPath = [executable];
  for (; index < tokens.length; index += 1) {
    const token = tokens[index];
    if (!token || isOptionToken(token)) break;
    commandPath.push(token);
    hierarchy.push(commandPath.join(" "));
  }
  return hierarchy;
}

function inferExpectedValueOptions(tokens: readonly string[]): Set<string> {
  const valueOptions = new Set<string>();
  for (let index = 1; index < tokens.length; index += 1) {
    const token = tokens[index];
    if (!token || !isOptionToken(token) || splitInlineOption(token) || isBooleanOption(token)) {
      continue;
    }
    const next = tokens[index + 1];
    if (next && !isOptionToken(next)) {
      valueOptions.add(token);
      index += 1;
    }
  }
  return valueOptions;
}

function inferExpectedPositionals(
  tokens: readonly string[],
  valueOptions: ReadonlySet<string>,
): string[] {
  const positionals: string[] = [];
  for (let index = 1; index < tokens.length; index += 1) {
    const token = tokens[index];
    if (!token) continue;
    if (!isOptionToken(token)) {
      positionals.push(token);
      continue;
    }
    if (splitInlineOption(token)) continue;
    if (valueOptions.has(token) && tokens[index + 1] && !isOptionToken(tokens[index + 1]!)) {
      index += 1;
    }
  }
  return positionals;
}

function parseToolCommand(
  tokens: readonly string[],
  valueOptions: ReadonlySet<string>,
  expectedPositionals: readonly string[],
): ParsedToolCommand | null {
  const executable = tokens[0];
  if (!executable) return null;
  const positionals: string[] = [];
  const optionCounts = new Map<string, number>();

  for (let index = 1; index < tokens.length; index += 1) {
    const token = tokens[index];
    if (!token) continue;
    if (!isOptionToken(token)) {
      positionals.push(token);
      continue;
    }
    const inline = splitInlineOption(token);
    if (inline) {
      incrementOption(optionCounts, inline.name, inline.value);
      continue;
    }
    const next = tokens[index + 1];
    const nextExpectedPositional = expectedPositionals[positionals.length];
    const shouldConsumeValue =
      Boolean(next && !isOptionToken(next)) &&
      (valueOptions.has(token) || (!isBooleanOption(token) && next !== nextExpectedPositional));
    if (shouldConsumeValue) {
      incrementOption(optionCounts, token, next ?? null);
      index += 1;
    } else {
      incrementOption(optionCounts, token, null);
    }
  }

  return { executable, positionals, optionCounts };
}

function equalStrings(left: readonly string[], right: readonly string[]): boolean {
  return left.length === right.length && left.every((value, index) => value === right[index]);
}

function startsWithStrings(actual: readonly string[], expected: readonly string[]): boolean {
  return (
    expected.length <= actual.length && expected.every((value, index) => actual[index] === value)
  );
}

function optionCountsContain(
  actual: ReadonlyMap<string, number>,
  expected: ReadonlyMap<string, number>,
): boolean {
  for (const [key, count] of expected) {
    if ((actual.get(key) ?? 0) < count) return false;
  }
  return true;
}

function optionCountsEqual(
  left: ReadonlyMap<string, number>,
  right: ReadonlyMap<string, number>,
): boolean {
  return left.size === right.size && optionCountsContain(left, right);
}

export function toolCommandMatches(
  expectedCommand: string,
  actualCommand: string,
  mode: ToolCommandMatchMode,
): boolean {
  const expectedTokens = tokenizeToolCommand(expectedCommand);
  const actualTokens = tokenizeToolCommand(actualCommand);
  if (!expectedTokens || !actualTokens) return false;
  const valueOptions = inferExpectedValueOptions(expectedTokens);
  const expectedPositionals = inferExpectedPositionals(expectedTokens, valueOptions);
  const expected = parseToolCommand(expectedTokens, valueOptions, expectedPositionals);
  const actual = parseToolCommand(actualTokens, valueOptions, expectedPositionals);
  if (!expected || !actual || expected.executable !== actual.executable) return false;

  if (mode === "strict") {
    return (
      equalStrings(actual.positionals, expected.positionals) &&
      optionCountsEqual(actual.optionCounts, expected.optionCounts)
    );
  }
  return (
    startsWithStrings(actual.positionals, expected.positionals) &&
    optionCountsContain(actual.optionCounts, expected.optionCounts)
  );
}
