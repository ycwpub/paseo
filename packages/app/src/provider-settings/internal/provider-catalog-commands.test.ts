import { expect, it } from "vitest";
import { getAcpProviderCatalog } from "@/hooks/use-acp-provider-catalog";

it.each([
  { id: "atomcode", command: ["atomcode", "acp"] },
  { id: "minimax", command: ["mcode", "acp"] },
])("uses the installed $id ACP command", ({ id, command }) => {
  expect(getAcpProviderCatalog().find((entry) => entry.id === id)?.command).toEqual(command);
});
