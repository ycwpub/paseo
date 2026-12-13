import { servePersonaProgram } from "../program.js";
servePersonaProgram({
  id: "example",
  version: "1.0.0",
  manifest: { manifest_version: 1, id: "example", name: "Example", version: "1.0.0" },
  ui: { home: () => ({ sections: [{ items: [{ type: "text", text: "Example" }] }] }) },
});
