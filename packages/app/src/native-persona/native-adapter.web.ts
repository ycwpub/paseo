import type { PersonaAdapter } from "./executor.js";
export function createNativePersonaAdapter(): PersonaAdapter {
  return {
    capabilities: async () => [],
    execute: async () => ({
      status: "failed",
      error: {
        code: "unsupported",
        message:
          "Native Persona APIs require a linked native build; browser execution is unavailable",
      },
    }),
  };
}
