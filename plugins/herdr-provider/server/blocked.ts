import type { ProviderPermissionAction } from "@getpaseo/plugin/server/provider";

export interface BlockedChoice {
  action: ProviderPermissionAction;
  navigation: string[];
  commit: string[];
}

export function cleanScreen(screen: string): string {
  const escape = String.fromCharCode(27);
  const ansi = new RegExp(`${escape}\\[[0-9;?]*[ -/]*[@-~]`, "g");
  return screen.replace(ansi, "").replace(/\r\n?/g, "\n").trimEnd();
}

function cursorMenu(lines: string[]) {
  const cursor = /^([ \t]*)[>\u276f\u203a\u25b8\u25b6]\s+(.+)$/;
  const selected = lines.findLastIndex((line) => cursor.test(line));
  if (selected < 0) return [];
  const match = lines[selected]!.match(cursor)!;
  const indent = match[1]!.length;
  const sibling = (line: string) =>
    line.trim().length > 0 &&
    !/^(?:enter|press|esc|use\s+arrow)/i.test(line.trim()) &&
    (line.match(/^[ \t]*/)?.[0].length ?? 0) >= indent + 2;
  let start = selected;
  let end = selected;
  while (start > 0 && sibling(lines[start - 1]!)) start--;
  while (end + 1 < lines.length && sibling(lines[end + 1]!)) end++;
  if (end === start) return [];
  return lines.slice(start, end + 1).map((line, index) => ({
    selected: start + index === selected,
    label: start + index === selected ? match[2]!.trim() : line.trim(),
    number: index + 1,
  }));
}

export function blockedChoices(screen: string): BlockedChoice[] {
  const lines = cleanScreen(screen).split("\n").slice(-28);
  const groups: { selected: boolean; label: string; number: number }[][] = [];
  let group: (typeof groups)[number] = [];
  for (const line of lines) {
    const option = line.match(/^\s*([>\u276f\u203a\u25b8\u25b6])?\s*(\d+)[.)]\s+(.+)$/);
    if (!option) {
      if (group.length) groups.push(group);
      group = [];
      continue;
    }
    const number = Number(option[2]);
    if (group.length && number !== group.at(-1)!.number + 1) {
      groups.push(group);
      group = [];
    }
    group.push({
      selected: Boolean(option[1]),
      label: option[3]!.trim(),
      number,
    });
  }
  if (group.length) groups.push(group);
  const menu = groups.toReversed().find((items) => items.length >= 2) ?? cursorMenu(lines);
  // Never guess the cursor position or approve an unrecognized native prompt.
  if (menu && menu.filter((item) => item.selected).length === 1) {
    const current = menu.findIndex((item) => item.selected);
    return menu.map((item, index) => ({
      action: {
        id: `option-${index}`,
        label: item.label,
        behavior: /\b(?:no|exit|quit|deny|reject|cancel|abort|decline|skip|later|not now)\b/i.test(
          item.label,
        )
          ? "deny"
          : "allow",
      },
      navigation: Array.from({ length: Math.abs(index - current) }, () =>
        index < current ? "up" : "down",
      ),
      commit: ["enter"],
    }));
  }
  if (/[[(](?:y\/n|yes\/no)[\])]/i.test(lines.slice(-6).join("\n")))
    return [
      {
        action: { id: "yes", label: "Yes", behavior: "allow" },
        navigation: [],
        commit: ["y", "enter"],
      },
      {
        action: { id: "no", label: "No", behavior: "deny" },
        navigation: [],
        commit: ["n", "enter"],
      },
    ];
  return [];
}
