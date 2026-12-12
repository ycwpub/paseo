import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";

export const managedOperation = defineRpc({
  name: "managed.operation",
  input: z.object({ operation: z.enum(["install", "update", "repair"]), confirm: z.literal(true) }),
  output: z.object({ status: z.literal("succeeded"), message: z.string() }),
});
